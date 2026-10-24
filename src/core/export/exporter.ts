// 导出编排：Worker 用 WebGL2 渲染「调色后无水印」中间位图（无损 PNG），
// 回到主线程后按需调用 camera-watermark 离屏窗口合成水印，再缩放、编码最终格式并回注 EXIF。
// 单 Worker 串行队列（避免多个 WebGL2 上下文）。
import type { ExportFormat, ExportRequest, ExportResponse } from './exportWorker';
import { rewriteTiffExif } from '../metadata/exifRewriter';
import { injectExif } from '../metadata/metadataInject';
import { collectAiMasks } from '../ai/aiMaskStore';
import { runNativePixel, probeNative, NativeAiCancelled } from '../ai/nativeClient';
import type { NativeOpDTO, NativeProgress } from '../ai/nativeClient';
import { runInpaintWeb } from '../ai/inpaintWeb';
import { runPortraitBlurWeb, runPortraitCutoutWeb } from '../ai/portraitWeb';
import { encodeTiff } from './tiffCodec';
import { runRawExport } from './rawExport';
import { renderRawExportFloat } from './rawExportGpu';

let worker: Worker | null = null;
const legacySource = { mode: 'legacy-8-bit', reason: 'legacy-bitmap-input' } as const;
let jobSeq = 1;
const pending = new Map<number, (resp: ExportResponse) => void>();

/** 原生 AI（主进程 onnxruntime-node）可用性，探测一次后缓存 */
let nativeProbe: boolean | null = null;
async function nativePixelAvailable(): Promise<boolean> {
  if (nativeProbe === null) {
    try {
      const r = await probeNative();
      nativeProbe = r.available && r.features.length > 0;
    } catch {
      nativeProbe = false;
    }
  }
  return nativeProbe;
}

async function decodeDataUrl(url: string): Promise<ImageBitmap> {
  const blob = await (await fetch(url)).blob();
  return createImageBitmap(blob);
}

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./exportWorker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<ExportResponse>) => {
    const resolve = pending.get(e.data.jobId);
    if (resolve) {
      pending.delete(e.data.jobId);
      resolve(e.data);
    }
  };
  worker.onerror = (e) => {
    console.error('[exporter] worker error', e);
    for (const [id, resolve] of pending) {
      resolve({ jobId: id, ok: false, error: e.message || '导出线程崩溃' });
    }
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

function renderInWorker(req: Omit<ExportRequest, 'jobId'>): Promise<ExportResponse> {
  const w = ensureWorker();
  const jobId = jobSeq++;
  return new Promise((resolve) => {
    pending.set(jobId, resolve);
    const full: ExportRequest = { ...req, jobId };
    // 主图与各叠加图层缓冲一并转移，避免结构化克隆拷贝
    const transfer: Transferable[] = [full.buffer];
    if (full.blendBuffers) {
      for (const buf of Object.values(full.blendBuffers)) transfer.push(buf);
    }
    if (full.aiMasks) {
      for (const buf of Object.values(full.aiMasks)) transfer.push(buf);
    }
    if (full.aiResultBuffer) transfer.push(full.aiResultBuffer);
    w.postMessage(full, transfer);
  });
}

async function bitmapToPngDataUrl(bmp: ImageBitmap, w: number, h: number): Promise<string> {
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  const blob = await c.convertToBlob({ type: 'image/png' });
  return await new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result as string);
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

function mimeOf(format: ExportFormat): string {
  if (format === 'png') return 'image/png';
  if (format === 'webp') return 'image/webp';
  if (format === 'tiff') return 'image/tiff';
  return 'image/jpeg';
}

export interface ExportRunOptions {
  /** Bounded opaque-ID reader; defaults to the main-process authorized cache API. */
  rawTileReader?: (entryId: string, tileId: string) => Promise<Uint8Array>;
  rawForceCpu?: boolean;
  /** 取消探测：长耗时步骤（Worker 渲染、原生 AI、水印离屏合成）之后轮询，命中立即放弃 */
  isCancelled?: () => boolean;
  /** 原生像素 AI 进度（分块/分阶段），回传 UI */
  onNativeProgress?: (p: NativeProgress) => void;
}

function cancelledResponse(): ExportResponse {
  return { jobId: -1, ok: false, error: '已取消' };
}

async function bitmapToEncoded(
  bmp: ImageBitmap,
  w: number,
  h: number,
  mime: string,
  quality: number
): Promise<ArrayBuffer> {
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  const blob = await c.convertToBlob({ type: mime, quality: mime === 'image/png' ? undefined : quality });
  return await blob.arrayBuffer();
}

function rawBytesToBitmap(bytes: Uint8Array, w: number, h: number): Promise<ImageBitmap> {
  const size = w * h * 4;
  if (bytes.byteLength < size) throw new Error('像素数据不完整');
  const rgba = new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, size);
  return createImageBitmap(new ImageData(rgba, w, h));
}

/**
 * 含原生像素 AI 的两阶段导出：
 *  ① Worker 只跑几何 → 全分辨率「几何后、调色前」位图；
 *  ② 主进程 onnxruntime-node 顺序跑降噪/移除/虚化/锐化/超分（可能放大 2×/4×）；
 *  ③ Worker 以 AI 结果为输入，从基础调色跑到输出（含 LUT/多重叠加/智能蒙版局部），不含水印。
 * 与预览的 AiStage 位置（geometry 之后、adjust 之前）严格同构，保证所见即所得。
 */
async function renderWithNative(
  req: Omit<ExportRequest, 'jobId'>,
  blendBuffers: Record<string, ArrayBuffer>,
  aiMasks: Record<string, ArrayBuffer>,
  opts?: ExportRunOptions
): Promise<ExportResponse> {
  const check = (): boolean => !!opts?.isCancelled?.();

  // ① 几何阶段（不传叠加/蒙版，其字节留给 ③ 转移）
  const g = await renderInWorker({
    ...req,
    stage: 'geometry-only',
    blendBuffers: undefined,
    aiMasks: undefined,
    nativePixel: undefined,
  });
  if (check()) return cancelledResponse();
  if (!g.ok || !g.bytes || !g.width || !g.height) {
    return { jobId: -1, ok: false, error: g.error || '几何阶段渲染失败' };
  }
  const gbmp = g.raw
    ? await rawBytesToBitmap(g.bytes, g.width, g.height)
    : await createImageBitmap(new Blob([g.bytes], { type: 'image/png' }));
  const geoDataUrl = await bitmapToPngDataUrl(gbmp, g.width, g.height);
  gbmp.close();
  if (check()) return cancelledResponse();

  // ② 原生像素 AI（inpaint 挂上涂抹蒙版 dataURL）
  const np = req.nativePixel!;
  const ops: NativeOpDTO[] = np.ops.map((o) =>
    o.feature === 'inpaint' && np.inpaintMaskDataUrl ? { ...o, maskDataUrl: np.inpaintMaskDataUrl } : o
  );
  let res: Awaited<ReturnType<typeof runNativePixel>>;
  if (await nativePixelAvailable()) {
    try {
      res = await runNativePixel(geoDataUrl, ops, opts?.onNativeProgress);
    } catch (err) {
      if (err instanceof NativeAiCancelled) return cancelledResponse();
      throw err;
    }
  } else {
    // 纯净档不随包原生运行时：inpaint 改走浏览器内实现。
    // 其余像素能力在纯净档本就不可用（门禁已拦），这里不再产生 op，
    // 因此走到这个分支时要么只有 inpaint，要么一个都没有。
    const inpaint = ops.find((o) => o.feature === 'inpaint');
    const portrait = ops.find((o) => o.feature === 'portrait-matting');
    if (portrait && !inpaint) {
      // 人像：虚化背景或换底，同样按蒙版在浏览器内合成
      const src = await decodeDataUrl(geoDataUrl);
      const bg = String(portrait.background ?? 'blur');
      const common = { image: src, strength: portrait.strength ?? 0.9 };
      const out =
        bg === 'blur'
          ? await runPortraitBlurWeb(common)
          : await runPortraitCutoutWeb({
              ...common,
              background: bg === 'white' ? 'white' : 'black',
            });
      src.close();
      res = { bitmap: out, width: out.width, height: out.height, channels: 3, mime: 'image/jpeg' };
    } else if (inpaint && np.inpaintMaskDataUrl) {
      const [ib, mb] = await Promise.all([
        decodeDataUrl(geoDataUrl),
        decodeDataUrl(np.inpaintMaskDataUrl),
      ]);
      const out = await runInpaintWeb({
        image: ib,
        mask: mb,
        strength: inpaint.strength ?? 1,
        onProgress: (r) => opts?.onNativeProgress?.({ phase: 'process', feature: 'inpaint', ratio: r }),
      });
      ib.close();
      mb.close();
      res = {
        bitmap: out,
        width: out.width,
        height: out.height,
        channels: 3,
        mime: 'image/jpeg',
      };
    } else {
      // 没有可跑的 AI：几何结果直接往下走（后续调色/水印照常）
      const passthrough = await decodeDataUrl(geoDataUrl);
      res = {
        bitmap: passthrough,
        width: passthrough.width,
        height: passthrough.height,
        channels: 3,
        mime: 'image/jpeg',
      };
    }
  }
  if (check()) {
    res.bitmap.close();
    return cancelledResponse();
  }
  const mime = res.channels === 4 ? 'image/png' : res.mime || 'image/jpeg';
  const aiResultBuffer = await bitmapToEncoded(res.bitmap, res.width, res.height, mime, 0.95);
  res.bitmap.close();
  if (check()) return cancelledResponse();

  // ③ AI 之后跑调色组（buffer 占位，post-ai 不使用原图字节）
  return renderInWorker({
    ...req,
    stage: 'post-ai',
    buffer: new ArrayBuffer(4),
    aiResultBuffer,
    aiResultMime: mime,
    blendBuffers,
    aiMasks,
    nativePixel: undefined,
    format: 'png',
  });
}

export async function runExport(
  req: Omit<ExportRequest, 'jobId'>,
  opts?: ExportRunOptions
): Promise<ExportResponse> {
  const check = (): boolean => !!opts?.isCancelled?.();
  if (req.rawSource) {
    const result = await runRawExport(req, {
      readTile: opts?.rawTileReader ?? ((entryId, tileId) => window.api.readRawTile(entryId, tileId)),
      isCancelled: opts?.isCancelled,
      renderFloat: opts?.rawForceCpu ? undefined : renderRawExportFloat,
    });
    if (result.ok && result.bytes && req.keepExif && req.meta.tiff) {
      const tiff = rewriteTiffExif(req.meta.tiff, req.stripGps, { width: result.width!, height: result.height! });
      if (tiff) result.bytes = injectExif('png', result.bytes, tiff);
    }
    return result;
  }
  // 0) 多重叠加图层：主线程按路径读好图片字节，随任务交给 Worker 的 BlendStage（缺失层跳过）
  const blendBuffers: Record<string, ArrayBuffer> = {};
  const bp = req.params.blend;
  if (bp?.enabled) {
    for (const layer of bp.layers) {
      if (layer.visible && layer.imagePath && !blendBuffers[layer.id]) {
        try {
          blendBuffers[layer.id] = await window.api.readBuffer(layer.imagePath);
        } catch {
          /* 图层文件缺失/不可读：跳过，与预览端行为一致 */
        }
      }
    }
  }
  // 0.5) AI 蒙版（type='ai' 的局部调整）：按 aiSource 收集 1024² 掩膜交给 Worker，保证导出与预览一致
  const aiMasks: Record<string, ArrayBuffer> = {};
  const aiKeys = (req.params.gradations ?? [])
    .filter((g) => g.enabled && g.type === 'ai' && g.aiSource)
    .map((g) => g.aiSource);
  // AI 重照明深度位图同样按 key 收集交给 Worker
  const relightDepthKey = req.params.relight?.enabled ? req.params.relight.depthSource : undefined;
  if (relightDepthKey) aiKeys.push(relightDepthKey);
  const faceLabelKey = req.params.faceRefine?.enabled ? req.params.faceRefine.faceSource : undefined;
  if (faceLabelKey) aiKeys.push(faceLabelKey);
  if (aiKeys.length) {
    const collected = collectAiMasks(aiKeys);
    for (const [key, m] of Object.entries(collected)) {
      aiMasks[key] = m.buffer.slice(m.byteOffset, m.byteOffset + m.byteLength);
    }
  }
  const needNative = !!req.nativePixel?.ops.length;
  // 原生像素 AI 输出为 8bit，16bit PNG 不与之组合（UI 已互斥，此处兜底按 8bit PNG 出口）
  const outFormat: ExportFormat = needNative && req.format === 'png16' ? 'png' : req.format;
  // HDR（PQ/HLG）：编码值需 16bit 承载，强制走 16bit PNG 读回（旁路水印/缩放/8bit 编码）
  const hdrOn = req.params.output?.hdr !== undefined && req.params.output.hdr !== 'off';
  const workerReq: Omit<ExportRequest, 'jobId'> = hdrOn ? { ...req, format: 'png16' } : req;

  // 1) 中间位图：含原生像素 AI 走两阶段，否则 Worker 一次跑完整调色管线（无水印）
  const inter = needNative
    ? await renderWithNative(workerReq, blendBuffers, aiMasks, opts)
    : await renderInWorker({ ...workerReq, blendBuffers, aiMasks });
  if (check()) return cancelledResponse();
  if (!inter.ok || !inter.bytes || !inter.width || !inter.height) {
    return { jobId: -1, ok: false, error: inter.error || '中间位图渲染失败' };
  }

  // 16bit PNG：Worker 已产出最终文件（浮点读回 + 手写编码）。
  // 水印 / 缩放 / 8bit canvas 编码都会降到 8bit，这里全部旁路，仅按 PNG 容器回注 EXIF。
  if (!needNative && workerReq.format === 'png16') {
    let bytes16 = inter.bytes;
    if (req.keepExif && req.meta.tiff) {
      const tiff = rewriteTiffExif(req.meta.tiff, req.stripGps, { width: inter.width, height: inter.height });
      if (tiff) bytes16 = injectExif('png', bytes16, tiff);
    }
    return { jobId: -1, ok: true, bytes: bytes16, width: inter.width, height: inter.height, source: legacySource };
  }

  let bmp: ImageBitmap;
  if (inter.raw) {
    const size = inter.width * inter.height * 4;
    if (inter.bytes.byteLength < size) {
      return { jobId: -1, ok: false, error: '导出像素数据不完整' };
    }
    const rgba = new Uint8ClampedArray(inter.bytes.buffer, inter.bytes.byteOffset, size);
    bmp = await createImageBitmap(new ImageData(rgba, inter.width, inter.height));
  } else {
    bmp = await createImageBitmap(new Blob([inter.bytes], { type: 'image/png' }));
  }
  if (check()) {
    bmp.close();
    return cancelledResponse();
  }
  let W = inter.width;
  let H = inter.height;

  // 2) 缩放（水印之前完成，保证水印按最终尺寸排版）
  if (req.scale > 0 && req.scale < 1) {
    W = Math.max(1, Math.round(W * req.scale));
    H = Math.max(1, Math.round(H * req.scale));
  }

  // 2.5) 最终超分放大（2×/4×）。调色已在常规分辨率跑完，这里才放大，放大结果只经后续一次
  //      水印合成 + 2D 编码，不再回 WebGL 调色管线——否则在 44MP（RGBA16F≈358MB/张）上跑
  //      7+ stage 会瞬间分配多张全分辨率纹理而 OOM。水印放在放大之后，文字边缘更清晰。
  const finalUpscale = req.nativePixel?.finalUpscale;
  if (finalUpscale) {
    if (check()) {
      bmp.close();
      return cancelledResponse();
    }
    const upInputDataUrl = await bitmapToPngDataUrl(bmp, W, H);
    bmp.close();
    let up: Awaited<ReturnType<typeof runNativePixel>>;
    try {
      up = await runNativePixel(
        upInputDataUrl,
        // 2× 限 1536 输入（x4 后缩回，约 3072 长边，tile 少、显存稳）；4× 用 2048（约 8192 长边）
        [{ feature: 'super-res', scale: finalUpscale, longEdge: finalUpscale === 4 ? 2048 : 1536, strength: 1 }],
        opts?.onNativeProgress
      );
    } catch (err) {
      if (err instanceof NativeAiCancelled) return cancelledResponse();
      throw err;
    }
    bmp = up.bitmap;
    W = up.width;
    H = up.height;
    if (check()) {
      bmp.close();
      return cancelledResponse();
    }
  }

  // 3) camera-watermark 离屏全分辨率合成（管线最后一步，最长可达 120s，取消必须在此把关）
  const wm = req.params.watermark;
  if (wm?.enabled && wm.cwmState) {
    if (check()) {
      bmp.close();
      return cancelledResponse();
    }
    const baseDataUrl = await bitmapToPngDataUrl(bmp, W, H);
    bmp.close();
    const composed = await window.api.composeCwm({
      baseDataUrl,
      state: wm.cwmState,
      meta: wm.cwmMeta ?? {},
      format: 'image/png',
      quality: 1,
    });
    if (check()) return cancelledResponse();
    bmp = await createImageBitmap(new Blob([composed.buffer], { type: 'image/png' }));
    W = composed.width;
    H = composed.height;
  }

  // 4) 最终格式编码（JPEG 黑底，防旋转透明区域）
  const oc = new OffscreenCanvas(W, H);
  const c2 = oc.getContext('2d');
  if (!c2) return { jobId: -1, ok: false, error: '最终编码画布不可用' };
  if (outFormat === 'jpeg') {
    c2.fillStyle = '#000';
    c2.fillRect(0, 0, W, H);
  }
  c2.imageSmoothingEnabled = true;
  c2.imageSmoothingQuality = 'high';
  c2.drawImage(bmp, 0, 0, W, H);
  bmp.close();

  // 5) EXIF：尺寸以最终输出为准。TIFF 必须在编码时就内嵌（编码后回注要重写
  //    整张图的条带偏移，代价太大），其余格式是编码后按容器注入。
  const exifBlock =
    req.keepExif && req.meta.tiff
      ? rewriteTiffExif(req.meta.tiff, req.stripGps, { width: W, height: H })
      : null;

  if (outFormat === 'tiff') {
    // 自写编码器（纯 TS）：纯净版没打包 sharp，走原生会让「AI 档能导出、纯净版不能」
    const img = c2.getImageData(0, 0, W, H);
    const enc = await encodeTiff(img.data, W, H, exifBlock ?? undefined);
    return { jobId: -1, ok: true, bytes: enc.bytes, width: W, height: H, source: legacySource };
  }

  const mime = mimeOf(outFormat);
  const finalBlob = await oc.convertToBlob({
    type: mime,
    quality: outFormat === 'png' || outFormat === 'png16' ? undefined : req.quality,
  });
  let bytes = new Uint8Array(await finalBlob.arrayBuffer());

  if (exifBlock) {
    // 走到这里 outFormat 只可能是 jpeg/png/webp（png16 在前面旁路、含原生 AI 时已降级 png）
    const injectFmt = outFormat === 'jpeg' ? 'jpeg' : outFormat === 'webp' ? 'webp' : 'png';
    bytes = injectExif(injectFmt, bytes, exifBlock);
  }

  return { jobId: -1, ok: true, bytes, width: W, height: H, source: legacySource };
}

/**
 * 人像抠图导出：先按当前编辑（几何/调色/LUT/局部，不含水印）渲染全分辨率 PNG，
 * 再把 1024² 人像 alpha 双线性放大到全分辨率，以 destination-in 合成透明背景 PNG。
 * mask 为顶部原点单通道 alpha（BiRefNet 输出），与几何后编辑图同空间对齐。
 */
export async function exportPortraitCutout(
  req: Omit<ExportRequest, 'jobId'>,
  mask: Uint8ClampedArray,
  opts?: ExportRunOptions
): Promise<ExportResponse> {
  if (req.rawSource) return { jobId: -1, ok: false, errorCode: 'raw-operation-incompatible',
    error: '人像抠图合成暂不支持高位深 RAW；请明确切换到兼容来源。' };
  const check = (): boolean => !!opts?.isCancelled?.();
  // 透明抠图不叠加水印（cwm 合成为不透明整图，会破坏透明通道）
  const cutReq: Omit<ExportRequest, 'jobId'> = {
    ...req,
    format: 'png',
    params: { ...req.params, watermark: undefined },
  };
  const inter = await runExport(cutReq, opts);
  if (check()) return cancelledResponse();
  if (!inter.ok || !inter.bytes || !inter.width || !inter.height) return inter;

  const W = inter.width;
  const H = inter.height;
  const size = Math.round(Math.sqrt(mask.length));
  if (!size || size * size !== mask.length) {
    return { jobId: -1, ok: false, error: '人像掩膜尺寸非法' };
  }

  const bmp = await createImageBitmap(new Blob([inter.bytes], { type: 'image/png' }));
  // 1024 alpha 画布（白色不透明像素，透明度=mask）
  const mc = new OffscreenCanvas(size, size);
  const mctx = mc.getContext('2d');
  if (!mctx) {
    bmp.close();
    return { jobId: -1, ok: false, error: '掩膜画布不可用' };
  }
  const img = mctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    img.data[o] = 255;
    img.data[o + 1] = 255;
    img.data[o + 2] = 255;
    img.data[o + 3] = mask[i];
  }
  mctx.putImageData(img, 0, 0);

  const oc = new OffscreenCanvas(W, H);
  const ctx = oc.getContext('2d');
  if (!ctx) {
    bmp.close();
    return { jobId: -1, ok: false, error: '合成画布不可用' };
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, W, H);
  bmp.close();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mc, 0, 0, W, H);

  const blob = await oc.convertToBlob({ type: 'image/png' });
  let bytes = new Uint8Array(await blob.arrayBuffer());
  if (req.keepExif && req.meta.tiff) {
    const tiff = rewriteTiffExif(req.meta.tiff, req.stripGps, { width: W, height: H });
    if (tiff) bytes = injectExif('png', bytes, tiff);
  }
  return { jobId: -1, ok: true, bytes, width: W, height: H, source: legacySource };
}
