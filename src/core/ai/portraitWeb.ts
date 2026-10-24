// 人像背景处理的浏览器内实现（背景虚化）。
//
// 为什么要有这一份：原生实现走 onnxruntime-node + sharp，纯净版不随包原生运行时，
// 而「人像背景虚化」在纯净版是四道门全过的（授权 allowed、模型随包、有浏览器内
// BiRefNet 适配器），界面会给入口，点了却必然失败——比不给入口更糟。
// 这里用浏览器内抠图蒙版 + Canvas 合成补齐：模糊整图当背景，按蒙版把人贴回去。
//
// 只做虚化。透明 / 白底 / 黑底属于「导出抠图」，形态不同（要出 alpha 或换底色），
// 见 runPortraitCutoutWeb。

import { aiClient } from './aiClient';
import { gaussianBlurMaskU8 } from './inpaintOps';

export interface PortraitBlurWebOptions {
  /** 原图（已做方向校正） */
  image: ImageBitmap | HTMLImageElement | HTMLCanvasElement;
  /**
   * 预取的抠图蒙版（模型输出空间，size×size，0..255，255=人物）。
   * 不传则现场跑 BiRefNet——冒烟里模块 Worker 起不来，靠传这个来测合成逻辑。
   */
  mask?: Uint8ClampedArray;
  maskSize?: number;
  /** 0..1，同时决定虚化半径与蒙版羽化程度 */
  strength?: number;
  onProgress?: (ratio: number) => void;
}

type AnyImage = ImageBitmap | HTMLImageElement | HTMLCanvasElement;

function makeCanvas(w: number, h: number): OffscreenCanvas {
  return new OffscreenCanvas(w, h);
}

function ctx2d(c: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const g = c.getContext('2d');
  if (!g) throw new Error('无法创建 2D 上下文');
  return g as OffscreenCanvasRenderingContext2D;
}

function imageSize(src: AnyImage): { width: number; height: number } {
  return {
    width: (src as ImageBitmap).width ?? (src as HTMLImageElement).width,
    height: (src as ImageBitmap).height ?? (src as HTMLImageElement).height,
  };
}

/** 把蒙版平面缩放到目标尺寸，必要时羽化边缘（BiRefNet 输出已够软，这里只微调） */
function maskToAlpha(
  mask: Uint8ClampedArray,
  size: number,
  w: number,
  h: number,
  featherPx: number
): ImageData {
  // 蒙版是 Uint8ClampedArray（ImageData 的原生形态），羽化算子用的是 Uint8Array，
  // 两者在 TS 里带不同的类型标记，这里显式转一次
  const raw = new Uint8Array(mask.buffer as ArrayBuffer, mask.byteOffset, mask.length);
  const plane = featherPx > 0.5 ? gaussianBlurMaskU8(raw, size, size, Math.max(0.5, featherPx / 4)) : raw;
  // 单通道灰度要先铺成 RGBA 才能进 ImageData（长度必须是 4×w×h）
  const gray = new Uint8ClampedArray(plane.length * 4);
  for (let i = 0; i < plane.length; i++) {
    gray[i * 4] = plane[i];
    gray[i * 4 + 1] = plane[i];
    gray[i * 4 + 2] = plane[i];
    gray[i * 4 + 3] = 255;
  }
  // 先按模型空间画一次，再靠 drawImage 缩放到目标尺寸（双线性，边缘不会出现台阶）
  const src = makeCanvas(size, size);
  ctx2d(src).putImageData(new ImageData(gray, size, size), 0, 0);
  const dst = makeCanvas(w, h);
  const dg = ctx2d(dst);
  dg.imageSmoothingEnabled = true;
  dg.imageSmoothingQuality = 'high';
  dg.drawImage(src, 0, 0, w, h);
  const px = dg.getImageData(0, 0, w, h);
  // 灰度写进 alpha：白=人物保留
  const d = px.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i + 3] = d[i];
    d[i] = 255;
    d[i + 1] = 255;
    d[i + 2] = 255;
  }
  return px;
}

/**
 * 背景虚化：整图高斯模糊当背景，按人像蒙版把清晰的人贴回去。
 * 与原生实现的差异只有模糊手段（原生用 sharp 的 blur，这里用 Canvas 的 filter）。
 */
export async function runPortraitBlurWeb(opts: PortraitBlurWebOptions): Promise<ImageBitmap> {
  const strength = Math.max(0, Math.min(1, opts.strength ?? 0.9));
  const { width: W, height: H } = imageSize(opts.image);
  if (W < 2 || H < 2) throw new Error('图像尺寸过小');
  opts.onProgress?.(0.05);

  let mask = opts.mask;
  let size = opts.maskSize ?? 0;
  if (!mask) {
    const bmp =
      opts.image instanceof ImageBitmap
        ? opts.image
        : await createImageBitmap(opts.image as CanvasImageSource);
    const seg = await aiClient.runSegmentation('portrait-matting', bmp);
    mask = seg.mask;
    size = seg.size;
    if (bmp !== opts.image) bmp.close();
  }
  if (!mask || size <= 0) throw new Error('人像抠图蒙版获取失败');
  opts.onProgress?.(0.6);

  // 虚化半径按短边比例给：strength=1 时约短边 4%，与常见「背景虚化」观感相当
  const radius = Math.max(1, Math.round(Math.min(W, H) * 0.04 * strength));
  const feather = Math.max(1, Math.round(Math.min(W, H) * 0.006));

  // ① 背景：整图模糊
  const bg = makeCanvas(W, H);
  const bgCtx = ctx2d(bg);
  bgCtx.filter = `blur(${radius}px)`;
  bgCtx.drawImage(opts.image as CanvasImageSource, 0, 0, W, H);
  bgCtx.filter = 'none';

  // ② 前景：原图按蒙版抠出
  const fg = makeCanvas(W, H);
  const fgCtx = ctx2d(fg);
  fgCtx.drawImage(opts.image as CanvasImageSource, 0, 0, W, H);
  fgCtx.globalCompositeOperation = 'destination-in';
  const alphaCanvas = makeCanvas(W, H);
  ctx2d(alphaCanvas).putImageData(maskToAlpha(mask, size, W, H, feather), 0, 0);
  fgCtx.drawImage(alphaCanvas, 0, 0);
  fgCtx.globalCompositeOperation = 'source-over';

  // ③ 合成
  const out = makeCanvas(W, H);
  const octx = ctx2d(out);
  octx.drawImage(bg, 0, 0);
  octx.drawImage(fg, 0, 0);
  opts.onProgress?.(1);
  return createImageBitmap(out);
}

/**
 * 导出抠图：透明 / 白底 / 黑底。与虚化的区别是不做模糊，直接按蒙版换掉背景。
 * 透明底保留 alpha，纯色底先铺色再贴人。
 */
export async function runPortraitCutoutWeb(
  opts: PortraitBlurWebOptions & { background: 'transparent' | 'white' | 'black' }
): Promise<ImageBitmap> {
  const { width: W, height: H } = imageSize(opts.image);
  if (W < 2 || H < 2) throw new Error('图像尺寸过小');

  let mask = opts.mask;
  let size = opts.maskSize ?? 0;
  if (!mask) {
    const bmp =
      opts.image instanceof ImageBitmap
        ? opts.image
        : await createImageBitmap(opts.image as CanvasImageSource);
    const seg = await aiClient.runSegmentation('portrait-matting', bmp);
    mask = seg.mask;
    size = seg.size;
    if (bmp !== opts.image) bmp.close();
  }
  if (!mask || size <= 0) throw new Error('人像抠图蒙版获取失败');

  const feather = Math.max(1, Math.round(Math.min(W, H) * 0.004));
  const fg = makeCanvas(W, H);
  const fgCtx = ctx2d(fg);
  fgCtx.drawImage(opts.image as CanvasImageSource, 0, 0, W, H);
  fgCtx.globalCompositeOperation = 'destination-in';
  const alphaCanvas = makeCanvas(W, H);
  ctx2d(alphaCanvas).putImageData(maskToAlpha(mask, size, W, H, feather), 0, 0);
  fgCtx.drawImage(alphaCanvas, 0, 0);
  fgCtx.globalCompositeOperation = 'source-over';

  const out = makeCanvas(W, H);
  const octx = ctx2d(out);
  if (opts.background !== 'transparent') {
    octx.fillStyle = opts.background === 'white' ? '#ffffff' : '#000000';
    octx.fillRect(0, 0, W, H);
  }
  octx.drawImage(fg, 0, 0);
  return createImageBitmap(out);
}
