// ============================================================
// 参考图追色（Sample-based Color Match）
//
// 对标像素蛋糕「AI 样片追色 / 氛围迁移」的纯本地实现：导入一张参考图，
// 把当前照片的整体色调（影调分布 + 色偏）推向参考图，不需要任何模型、
// 不联网，两张图都不出本机。
//
// 算法：Reinhard 等人的经典色彩迁移——在 CIELab 空间把当前图的
// L/a/b 均值与标准差对齐到参考图（均值定基调、标准差定反差与彩度），
// 这是一个逐颜色的确定性映射，因此可以**预计算成 33³ 3D LUT** 交给
// 现有 LutStage：预览、批量、导出全链路一致，还能复用 LUT 强度滑条。
//
// 与直方图匹配相比：统计迁移只对齐一阶/二阶矩，不会把参考图的构图
// 细节搬过来，也不会产生色带断层，适合"整组客片统一调性"这一诉求。
// ============================================================

import type { LutData } from '../render/lut/lutTypes';

export interface LabStats {
  mean: [number, number, number];
  std: [number, number, number];
  /** 参与统计的像素数（用于 UI 提示与除零保护） */
  count: number;
}

const D65: [number, number, number] = [0.95047, 1.0, 1.08883];
const DELTA = 6 / 29;
const DELTA3 = DELTA * DELTA * DELTA;

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgb(v: number): number {
  const c = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, c * 255));
}

function labF(t: number): number {
  return t > DELTA3 ? Math.cbrt(t) : t / (3 * DELTA * DELTA) + 4 / 29;
}

function labFInv(t: number): number {
  const t3 = t * t * t;
  return t3 > DELTA3 ? t3 : 3 * DELTA * DELTA * (t - 4 / 29);
}

/** sRGB(0-255) → CIELab（D65） */
export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / D65[0];
  const y = (0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb) / D65[1];
  const z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / D65[2];
  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIELab → sRGB(0-255)（越界按色域裁剪） */
export function labToRgb(L: number, a: number, bb: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - bb / 200;
  const x = labFInv(fx) * D65[0];
  const y = labFInv(fy) * D65[1];
  const z = labFInv(fz) * D65[2];
  const lr = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const lg = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const lb = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  return [linearToSrgb(lr), linearToSrgb(lg), linearToSrgb(lb)];
}

/** 降采样到最长边 maxEdge 后取像素（统计用，不需要全分辨率） */
async function downsamplePixels(source: ImageBitmap, maxEdge = 256): Promise<Uint8ClampedArray> {
  const scale = Math.min(1, maxEdge / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('[colorMatch] 2d context failed');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h).data;
}

/**
 * 统计一段 RGBA 像素的 Lab 均值与标准差。
 * 极端纯黑/纯白像素会拉偏标准差，用亮度分位做一次软裁剪（保留 1%~99%）。
 * 与位图解耦，便于 Node 侧用真实图片做端到端验证。
 */
export function labStatsFromPixels(data: Uint8ClampedArray): LabStats {
  const n = data.length / 4;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    lum[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const sorted = Float32Array.from(lum).sort();
  const lo = sorted[Math.min(n - 1, Math.floor(n * 0.01))];
  const hi = sorted[Math.max(0, Math.floor(n * 0.99))];

  let sL = 0;
  let sA = 0;
  let sB = 0;
  let count = 0;
  const labs: Array<[number, number, number]> = [];
  for (let i = 0; i < n; i++) {
    if (lum[i] < lo || lum[i] > hi) continue;
    const lab = rgbToLab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    labs.push(lab);
    sL += lab[0];
    sA += lab[1];
    sB += lab[2];
    count++;
  }
  if (count === 0) return { mean: [0, 0, 0], std: [1, 1, 1], count: 0 };
  const mean: [number, number, number] = [sL / count, sA / count, sB / count];
  let vL = 0;
  let vA = 0;
  let vB = 0;
  for (const lab of labs) {
    vL += (lab[0] - mean[0]) ** 2;
    vA += (lab[1] - mean[1]) ** 2;
    vB += (lab[2] - mean[2]) ** 2;
  }
  const std: [number, number, number] = [
    Math.sqrt(vL / count),
    Math.sqrt(vA / count),
    Math.sqrt(vB / count),
  ];
  return { mean, std, count };
}

/** 统计位图的 Lab 均值与标准差（内部降采样到 256 加速） */
export async function analyzeLabStats(source: ImageBitmap): Promise<LabStats> {
  return labStatsFromPixels(await downsamplePixels(source, 256));
}

/** 标准差保护下限：纯色图（std→0）不能被无限放大，否则噪点被拉爆 */
const MIN_STD = 0.5;

/**
 * 生成「当前图 → 参考图」的追色 LUT。
 * @param strength 0~1，0 = 恒等（不改动），1 = 完全对齐参考图的 Lab 分布
 */
export function buildColorMatchLut(
  src: LabStats,
  ref: LabStats,
  strength: number,
  size = 33
): LutData {
  const k = Math.max(0, Math.min(1, strength));
  const data = new Uint8ClampedArray(size * size * size * 3);
  const ratio: [number, number, number] = [1, 1, 1];
  for (let c = 0; c < 3; c++) {
    const s = Math.max(MIN_STD, src.std[c]);
    const r = Math.max(MIN_STD, ref.std[c]);
    // 反差倍率限幅 + 开方收敛：参考图反差极大时不把当前图拉成硬调
    ratio[c] = Math.max(0.5, Math.min(2, Math.pow(r / s, 0.7)));
  }
  // 基调位移限幅：参考图整体亮得多/暗得多时只跟一部分，
  // 否则中间调会被整体推到高光/暗部截断（实测未限幅会把中灰直接推成纯白）
  const target: [number, number, number] = [0, 0, 0];
  const LIMITS: [number, number, number] = [15, 20, 20];
  for (let c = 0; c < 3; c++) {
    const shift = ref.mean[c] - src.mean[c];
    target[c] = src.mean[c] + Math.max(-LIMITS[c], Math.min(LIMITS[c], shift));
  }
  let o = 0;
  for (let bi = 0; bi < size; bi++) {
    const b = (bi * 255) / (size - 1);
    for (let gi = 0; gi < size; gi++) {
      const g = (gi * 255) / (size - 1);
      for (let ri = 0; ri < size; ri++) {
        const r = (ri * 255) / (size - 1);
        const lab = rgbToLab(r, g, b);
        const out: [number, number, number] = [0, 0, 0];
        for (let c = 0; c < 3; c++) {
          const shifted = (lab[c] - src.mean[c]) * ratio[c] + target[c];
          out[c] = lab[c] + k * (shifted - lab[c]);
        }
        out[0] = Math.max(0, Math.min(100, out[0]));
        out[1] = Math.max(-128, Math.min(127, out[1]));
        out[2] = Math.max(-128, Math.min(127, out[2]));
        const rgb = labToRgb(out[0], out[1], out[2]);
        data[o++] = rgb[0];
        data[o++] = rgb[1];
        data[o++] = rgb[2];
      }
    }
  }
  return { size, data };
}

/** 三线性采样一个 LUT（红色变化最快，与 .cube 排列一致） */
export function sampleLut(lut: LutData, r: number, g: number, b: number): [number, number, number] {
  const n = lut.size;
  const max = n - 1;
  const fr = Math.max(0, Math.min(max, (r / 255) * max));
  const fg = Math.max(0, Math.min(max, (g / 255) * max));
  const fb = Math.max(0, Math.min(max, (b / 255) * max));
  const r0 = Math.floor(fr);
  const g0 = Math.floor(fg);
  const b0 = Math.floor(fb);
  const r1 = Math.min(max, r0 + 1);
  const g1 = Math.min(max, g0 + 1);
  const b1 = Math.min(max, b0 + 1);
  const tr = fr - r0;
  const tg = fg - g0;
  const tb = fb - b0;
  const idx = (ri: number, gi: number, bi: number, c: number): number =>
    ((bi * n + gi) * n + ri) * 3 + c;
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const c00 = lut.data[idx(r0, g0, b0, c)] * (1 - tr) + lut.data[idx(r1, g0, b0, c)] * tr;
    const c10 = lut.data[idx(r0, g1, b0, c)] * (1 - tr) + lut.data[idx(r1, g1, b0, c)] * tr;
    const c01 = lut.data[idx(r0, g0, b1, c)] * (1 - tr) + lut.data[idx(r1, g0, b1, c)] * tr;
    const c11 = lut.data[idx(r0, g1, b1, c)] * (1 - tr) + lut.data[idx(r1, g1, b1, c)] * tr;
    const c0 = c00 * (1 - tg) + c10 * tg;
    const c1 = c01 * (1 - tg) + c11 * tg;
    out[c] = c0 * (1 - tb) + c1 * tb;
  }
  return out;
}

/**
 * 串联两个 LUT：先走 first，再走 second，输出一个新的同尺寸 LUT。
 * 用于「追色 + 用户已有 LUT」共存时不丢掉任何一边。
 */
export function chainLuts(first: LutData, second: LutData): LutData {
  const size = Math.min(first.size, second.size);
  const data = new Uint8ClampedArray(size * size * size * 3);
  let o = 0;
  for (let bi = 0; bi < size; bi++) {
    const b = (bi * 255) / (size - 1);
    for (let gi = 0; gi < size; gi++) {
      const g = (gi * 255) / (size - 1);
      for (let ri = 0; ri < size; ri++) {
        const r = (ri * 255) / (size - 1);
        const mid = sampleLut(first, r, g, b);
        const out = sampleLut(second, mid[0], mid[1], mid[2]);
        data[o++] = out[0];
        data[o++] = out[1];
        data[o++] = out[2];
      }
    }
  }
  return { size, data };
}
