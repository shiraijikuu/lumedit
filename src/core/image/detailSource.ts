// ============================================================
// 按需高清源（Detail-on-demand）
//
// 背景：导入时为保证交互流畅，预览位图统一降采样到长边 2000
// （imageLoader.PREVIEW_MAX_EDGE）。这带来一个直接后果——把画面放大到
// 100% 以上时，WebGL 输入纹理只有 2000px，放大看到的只是插值模糊，
// RAW 尤其明显（传感器 6000+ 像素被压到 2000）。
//
// 方案：分级解码。视口真正需要多少像素，就从源字节解码出对应级别的
// 位图（createImageBitmap 的 resize 选项在浏览器解码线程完成缩放，
// 不占主线程），喂给渲染器替换输入纹理。整图语义不变——几何裁剪、
// 渐变、蒙版等全部按归一化坐标工作，因此所有 Stage 无需任何改动。
//
// 内存保护：输入纹理与管线中间纹理都会随分辨率线性增长，因此设置
// 像素预算与硬上限（8192），超出时自动停在可承受的级别。
// ============================================================

import { extractRawPreview } from './rawExtractor';
import type { ImageMeta } from './imageLoader';
import type { RawInputController, RawInputFrame, RawViewport } from '../render/rawInput';

/** 分级档位：与需求像素比对后取「刚好够用」的一档 */
export const DETAIL_LEVELS = [2000, 4096, 8192] as const;

/**
 * 高清级像素预算（输入纹理像素总数上限），防止显存 / 内存爆掉。
 *
 * 依据是实测而非估算：test/smoke/smoke.ts 的 [render memory] 用真实管线跑全效果，
 * 测出中间纹理峰值为 16 B/px（同一时刻最多 2 张全分辨率 RGBA16F），并作为回归断言固化。
 * 据此 33MP 全画幅（7008×4672 = 32.7MP）的峰值为：
 *   中间纹理 32.7MP × 16 B ≈ 500MB + 输入纹理 32.7MP × 4 B ≈ 125MB ≈ 625MB。
 * 旧值 24MP 来自「liveCount × 32MB」的粗略估算，会把 33MP 传感器限到 6001px
 * （损失 14.7% 线性分辨率），放大到 100% 时看到的细节比相机/PS 少一截。
 */
const PIXEL_BUDGET = 33_000_000;
/** 纹理长边硬上限（WebGL 常见 MAX_TEXTURE_SIZE 为 16384，留足余量） */
const HARD_EDGE_CAP = 8192;
/** 缓存的高清位图数量上限（每张约 全像素×4 字节） */
const CACHE_LIMIT = 2;

interface DetailConfig {
  bytes: Uint8Array;
  mime: string;
  fullW: number;
  fullH: number;
  /** RAW 未解拜耳：源字节不能直接解码，需先抽出内嵌 JPEG */
  extractEmbedded: boolean;
  fileName: string;
}

let config: DetailConfig | null = null;
/** Borrowed controller: its renderer owns GPU lifetime. RAW never enters the JPEG tier cache. */
let rawDetail: RawInputController | null = null;

export function configureRawDetailSource(controller: RawInputController): void {
  dropCache(); generation += 1; config = null; rawDetail = controller;
}

export async function acquireRawDetailViewport(viewport: RawViewport, scale: number): Promise<RawInputFrame | null> {
  const controller = rawDetail, gen = generation;
  if (!controller) return null;
  const frame = await controller.requestViewport(viewport, scale);
  if (controller !== rawDetail || gen !== generation) {
    if (frame.kind === 'float') frame.release();
    return null;
  }
  return frame;
}
/** 级别（长边）→ 已解码位图；位图由本模块持有，调用方使用前自行克隆 */
const cache = new Map<number, ImageBitmap>();
/** 配置代次：换图后旧解码结果一律作废 */
let generation = 0;

function sniffMime(b: Uint8Array): string {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return 'image/png';
  }
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    return 'image/webp';
  }
  // GIF / BMP / AVIF 较少见，交给浏览器嗅探（空 type 时 Chromium 按内容识别）
  return '';
}

function dropCache(): void {
  for (const bmp of cache.values()) bmp.close();
  cache.clear();
}

/**
 * 换图 / RAW 升级后重新配置源。必须释放旧缓存位图，否则多张大图常驻内存。
 * @param buffer 源字节（普通图为原始文件；RAW 已解拜耳时为全分辨率 PNG；RAW 未解拜耳时为 RAW 容器）
 */
export function configureDetailSource(
  buffer: ArrayBuffer | null,
  meta: ImageMeta | null,
  fileName?: string
): void {
  dropCache();
  generation += 1;
  config = null;
  rawDetail = null;
  if (!buffer || !meta || meta.origWidth <= 0 || meta.origHeight <= 0) return;
  const bytes = new Uint8Array(buffer);
  config = {
    bytes,
    mime: sniffMime(bytes),
    fullW: meta.origWidth,
    fullH: meta.origHeight,
    extractEmbedded: meta.sourceFormat === 'raw' && meta.rawDemosaiced !== true,
    fileName: fileName ?? '',
  };
}

/** 当前源可提供的最大长边（已计入像素预算与硬上限） */
export function detailMaxEdge(): number {
  if (!config) return 0;
  const { fullW, fullH } = config;
  let edge = Math.max(fullW, fullH);
  const total = fullW * fullH;
  if (total > PIXEL_BUDGET) {
    edge = Math.floor(edge * Math.sqrt(PIXEL_BUDGET / total));
  }
  return Math.max(1, Math.min(edge, HARD_EDGE_CAP));
}

/** 可用档位（升序），含「源上限」这一档 */
export function detailLevels(): number[] {
  const max = detailMaxEdge();
  if (!max) return [];
  const set = new Set<number>();
  for (const lv of DETAIL_LEVELS) if (lv <= max) set.add(lv);
  set.add(max);
  return [...set].sort((a, b) => a - b);
}

/** 按需求像素挑选「刚好够用」的档位 */
export function pickDetailLevel(needEdge: number): number {
  const levels = detailLevels();
  if (levels.length === 0) return 0;
  for (const lv of levels) if (lv >= needEdge) return lv;
  return levels[levels.length - 1];
}

function trimCache(): void {
  while (cache.size > CACHE_LIMIT) {
    const first = cache.keys().next();
    if (first.done) break;
    const bmp = cache.get(first.value);
    cache.delete(first.value);
    bmp?.close();
  }
}

async function decodeAtEdge(edge: number): Promise<ImageBitmap> {
  const cfg = config;
  if (!cfg) throw new Error('[detail] source not configured');
  let bytes: Uint8Array = cfg.bytes;
  let mime = cfg.mime;
  if (cfg.extractEmbedded) {
    // RAW 未解拜耳：源字节是相机容器，先抽内嵌全尺寸 JPEG 再解码
    const raw = extractRawPreview(cfg.bytes, cfg.fileName);
    if (!raw) throw new Error('[detail] RAW 内嵌预览不可用');
    bytes = raw.jpeg;
    mime = 'image/jpeg';
  }
  const blob = new Blob([bytes.slice().buffer], { type: mime });
  const longest = Math.max(cfg.fullW, cfg.fullH);
  const scale = Math.min(1, edge / longest);
  const w = Math.max(1, Math.round(cfg.fullW * scale));
  const h = Math.max(1, Math.round(cfg.fullH * scale));
  // resize 在浏览器解码线程完成，主线程只等结果；quality high 保证缩放大图不发虚
  return createImageBitmap(blob, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
}

export interface DetailResult {
  bitmap: ImageBitmap;
  edge: number;
  generation: number;
}

/**
 * 取得不低于 edge 的高清位图。命中缓存直接复用；否则按档位解码。
 * 返回的位图由本模块持有（缓存），调用方需自存一份克隆再喂渲染器。
 * 换图（generation 变化）后返回的结果必须丢弃。
 */
export async function acquireDetail(needEdge: number): Promise<DetailResult | null> {
  if (!config) return null;
  const gen = generation;
  const level = pickDetailLevel(needEdge);
  if (!level) return null;
  const hit = cache.get(level);
  if (hit) return { bitmap: hit, edge: level, generation: gen };
  const bmp = await decodeAtEdge(level);
  if (gen !== generation) {
    // 解码期间换了图：立刻释放，不能污染新图的缓存
    bmp.close();
    return null;
  }
  cache.set(level, bmp);
  trimCache();
  return { bitmap: bmp, edge: level, generation: gen };
}

/** 当前缓存中最大的可用长边（0 表示尚无高清缓存） */
export function cachedMaxEdge(): number {
  let m = 0;
  for (const k of cache.keys()) m = Math.max(m, k);
  return m;
}

/** 关闭图片 / 卸载时彻底释放 */
export function releaseDetailSource(): void {
  dropCache();
  config = null;
  rawDetail = null;
  generation += 1;
}
