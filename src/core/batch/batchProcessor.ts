// P1 批量处理调度：串行队列（单 Worker、控内存）+ 分阶段进度 + 失败汇总 + 可取消
//
// 内存策略（关键）：队列里只存「路径」，不存任何图片字节。处理到某一张时才通过
// readBuffer 按需读取该张字节，默认处理器随即把同一份 buffer transfer 给导出 Worker
// （主线程零拷贝、立即释放）。因此无论批量多少张，常驻内存都只与「单张」相关，
// 不再随批数量线性增长（旧实现会在列表常驻全部字节、开跑时再整批 slice 一份）。
import type { EditParams } from '@/types/EditParams';
import type { ImageMeta } from '../image/imageLoader';
import { decodeForPreview } from '../image/imageLoader';
import { runExport } from '../export/exporter';
import type { ExportFormat, ExportRequest, ExportResponse } from '../export/exportWorker';
import type { LutData } from '../render/lut/lutTypes';

export interface BatchSourceItem {
  path: string;
  name: string;
}

/** 单张处理的入参：处理到该张时才读出的字节（同一份会被默认处理器 transfer 给 Worker） */
export interface BatchProcessArgs {
  path: string;
  name: string;
  buffer: ArrayBuffer;
  index: number;
  token: CancelToken;
}

/** 单张处理函数：默认解析各自 EXIF 后走 Worker 导出；测试可注入假实现以隔离 WebGL/Worker */
export type BatchProcessItem = (args: BatchProcessArgs) => Promise<ExportResponse>;

export interface BatchOptions {
  items: BatchSourceItem[];
  /** 按路径读取一张原图字节；串行调用，处理到该张时才读一次 */
  readBuffer: (path: string, name: string) => Promise<ArrayBuffer>;
  /** 可覆盖单张处理（仅测试用），默认走真实 EXIF 解析 + Worker 导出 */
  processItem?: BatchProcessItem;
  params: EditParams;
  lut: LutData | null;
  format: ExportFormat;
  quality: number;
  keepExif: boolean;
  stripGps: boolean;
  scale: number;
  outputDir: string;
  suffix: string;
  writeFile: (absPath: string, bytes: Uint8Array) => Promise<void>;
  onItemStart?: (name: string, index: number) => void;
  /** 每张结束（成功或失败）后触发；index = 刚结束的条目下标 */
  onProgress?: (done: number, total: number, index: number) => void;
  /** 单张失败即时上报（按索引，避免不同目录同名文件混淆） */
  onItemError?: (index: number, error: string) => void;
  /** 取消探测：批量循环与导出内部（水印合成前后）都会轮询 */
  isCancelled?: () => boolean;
}

export interface BatchFailure {
  name: string;
  index: number;
  error: string;
}

export interface BatchResult {
  done: number;
  failed: BatchFailure[];
  cancelled: boolean;
}

export class CancelToken {
  cancelled = false;
  cancel(): void {
    this.cancelled = true;
  }
}

function stripExt(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

const EXT: Record<ExportFormat, string> = {
  jpeg: '.jpg',
  png: '.png',
  png16: '.png',
  webp: '.webp',
  tiff: '.tif',
};

/** 默认单张处理：各自解析 EXIF/方向（参数相同、元数据不同），同一份 buffer 交 Worker transfer 导出 */
function makeDefaultProcessItem(opts: BatchOptions): BatchProcessItem {
  return async ({ buffer, name, token }) => {
    const decoded = await decodeForPreview(buffer, name);
    const meta: ImageMeta = decoded.meta;
    decoded.bitmap.close();
    const req: Omit<ExportRequest, 'jobId'> = {
      buffer, // decodeForPreview 只读不 transfer；此处交给 Worker 一次性转移，无需再 slice
      meta,
      params: opts.params,
      lut: opts.lut,
      format: opts.format,
      quality: opts.quality,
      keepExif: opts.keepExif,
      stripGps: opts.stripGps,
      scale: opts.scale,
    };
    return runExport(req, { isCancelled: () => token.cancelled });
  };
}

export async function runBatch(
  opts: BatchOptions,
  token: CancelToken
): Promise<BatchResult> {
  const failed: BatchFailure[] = [];
  let done = 0;
  const usedNames = new Set<string>();
  const processItem = opts.processItem ?? makeDefaultProcessItem(opts);

  for (let i = 0; i < opts.items.length; i++) {
    if (token.cancelled) return { done, failed, cancelled: true };
    const item = opts.items[i];
    opts.onItemStart?.(item.name, i);

    try {
      // 处理到该张才读字节：读完即用，默认路径随 Worker transfer 立刻释放，不跨张持有
      const buffer = await opts.readBuffer(item.path, item.name);

      const resp = await processItem({ path: item.path, name: item.name, buffer, index: i, token });
      // 取消发生在导出内部（如水印合成）：不计为失败，直接整体返回
      if (token.cancelled) return { done, failed, cancelled: true };
      if (!resp.ok || !resp.bytes) throw new Error(resp.error || '导出失败');

      // 文件名：原名 + 后缀，重名自动编号
      let base = `${stripExt(item.name)}${opts.suffix}`;
      let candidate = base + EXT[opts.format];
      let n = 1;
      while (usedNames.has(candidate.toLowerCase())) {
        candidate = `${base} (${n++})${EXT[opts.format]}`;
      }
      usedNames.add(candidate.toLowerCase());
      const absPath = `${opts.outputDir}/${candidate}`;
      await opts.writeFile(absPath, resp.bytes);
      done++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failed.push({ name: item.name, index: i, error: msg });
      opts.onItemError?.(i, msg);
    } finally {
      // 取消后的收尾不再推进进度条，避免把未完成条目标成已完成
      if (!token.cancelled) opts.onProgress?.(i + 1, opts.items.length, i);
    }
  }
  return { done, failed, cancelled: token.cancelled };
}
