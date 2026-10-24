// 主线程图像预处理：ImageBitmap → 拉伸到 size×size 的 NCHW float32 张量。
// 两个已接入模型都直接拉伸（不保持比例）到 1024×1024。
import { AI_MODEL_SIZE } from './types';

export interface NormalizeOpts {
  /** true 时做 ImageNet 均值方差归一化（BiRefNet）；false 仅 /255（EfficientSAM） */
  normalize: boolean;
}

const IMAGENET_MEAN = [0.485, 0.456, 0.406];
const IMAGENET_STD = [0.229, 0.224, 0.225];

let sharedCanvas: HTMLCanvasElement | null = null;

/** 把 bitmap 拉伸绘制到 size×size，返回 RGBA 字节 */
export function drawSquareRgba(bitmap: ImageBitmap, size = AI_MODEL_SIZE): Uint8ClampedArray {
  if (!sharedCanvas) sharedCanvas = document.createElement('canvas');
  sharedCanvas.width = size;
  sharedCanvas.height = size;
  const ctx = sharedCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('AI 预处理：2D 上下文不可用');
  ctx.drawImage(bitmap, 0, 0, size, size);
  return ctx.getImageData(0, 0, size, size).data;
}

/** RGBA（size²×4）→ NCHW RGB float32（3×size×size） */
export function rgbaToNchw(
  rgba: Uint8ClampedArray,
  size: number,
  opts: NormalizeOpts
): Float32Array {
  const n = size * size;
  const out = new Float32Array(3 * n);
  for (let p = 0; p < n; p++) {
    for (let c = 0; c < 3; c++) {
      let v = rgba[p * 4 + c] / 255;
      if (opts.normalize) v = (v - IMAGENET_MEAN[c]) / IMAGENET_STD[c];
      out[c * n + p] = v;
    }
  }
  return out;
}

/** 一步到位：bitmap → NCHW 张量数据 */
export function bitmapToNchw(
  bitmap: ImageBitmap,
  opts: NormalizeOpts,
  size = AI_MODEL_SIZE
): Float32Array {
  return rgbaToNchw(drawSquareRgba(bitmap, size), size, opts);
}
