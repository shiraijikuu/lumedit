// 生成式移除（MI-GAN）的浏览器内实现。
//
// 为什么要有这一份：原生实现在 electron/aiNative/nativeAi.ts，走 onnxruntime-node + sharp，
// 而纯净版不打包原生运行时（体积与授权口径考虑），于是 migan-inpaint.onnx 随包却没有执行路径。
// 本文件用 Canvas + ort-web 复刻同一套流程，让纯净版也能用「内容识别填充」。
//
// 与原生实现逐步骤对齐（改一边就要改另一边）：
//   蒙版二值化 → 全幅膨胀 r=2 → 8 邻域连通域 → 取面积前 4 → 每块单独裁 ROI 填 512 推理
//   → 洞外环带色彩匹配 → 膨胀洞高斯羽化 sigma=10 → 按强度软贴回
//
// 模型约定（实测读自 migan-inpaint.onnx）：
//   image uint8 [1,3,512,512] 原图 ROI
//   mask  uint8 [1,1,512,512] 黑=要填的洞、白=保留（与 UI 的白=涂抹相反，喂模型前反相）
//   result uint8 [1,3,512,512]

import { aiClient } from './aiClient';
import type { RunInputs, RunOutputs } from './ortRuntime';
import { getFeature } from './registry';
import { dilateMaskU8, gaussianBlurMaskU8, labelComponents } from './inpaintOps';

/** 模型输入边长 */
const CROP = 512;
/** 单个物体最多处理的连通域数 */
const MAX_ROIS = 4;

export interface InpaintWebOptions {
  /** 原图（已做方向校正） */
  image: ImageBitmap | HTMLImageElement | HTMLCanvasElement;
  /** 涂抹蒙版，白=要移除；尺寸与 image 不一致时会被拉伸 */
  mask: ImageBitmap | HTMLImageElement | HTMLCanvasElement;
  /** 0..1，控制贴回强度 */
  strength?: number;
  onProgress?: (ratio: number) => void;
  /**
   * 自定义推理入口（测试用）。不传则走 aiClient（内部用 AI Worker）。
   * 冒烟页面起不了模块 Worker（file:// 下解析失败），只能同线程跑 ORT —— 注入它就能真测。
   */
  runner?: { modelKey: string; run: (inputs: RunInputs) => Promise<RunOutputs> };
}

type AnyImage = ImageBitmap | HTMLImageElement | HTMLCanvasElement;

function makeCanvas(w: number, h: number): OffscreenCanvas {
  return new OffscreenCanvas(w, h);
}

function ctx2d(c: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) throw new Error('无法创建 2D 上下文');
  return g as OffscreenCanvasRenderingContext2D;
}

/** 把任意图像源画到指定尺寸的画布，返回 RGBA 像素 */
function toRgba(src: AnyImage, w: number, h: number): Uint8ClampedArray {
  const c = makeCanvas(w, h);
  const g = ctx2d(c);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src as CanvasImageSource, 0, 0, w, h);
  return g.getImageData(0, 0, w, h).data;
}

function imageSize(src: AnyImage): { width: number; height: number } {
  const w = (src as ImageBitmap).width ?? (src as HTMLImageElement).width;
  const h = (src as ImageBitmap).height ?? (src as HTMLImageElement).height;
  return { width: w, height: h };
}

/** 缩放一个数尺寸（最近邻或双线性）。单通道掩膜用灰度 RGBA 承载，取回 R 通道。 */
async function scalePlane(
  plane: Uint8ClampedArray,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
  nearest: boolean
): Promise<Uint8ClampedArray> {
  const src = makeCanvas(sw, sh);
  const sg = ctx2d(src);
  sg.putImageData(new ImageData(plane, sw, sh), 0, 0);
  const dst = makeCanvas(dw, dh);
  const dg = ctx2d(dst);
  dg.imageSmoothingEnabled = !nearest;
  dg.imageSmoothingQuality = nearest ? 'low' : 'high';
  dg.drawImage(src, 0, 0, dw, dh);
  return dg.getImageData(0, 0, dw, dh).data;
}

/** 取单通道灰度 → RGBA（供缩放用） */
function grayToRgba(plane: Uint8Array): Uint8ClampedArray {
  const out = new Uint8ClampedArray(plane.length * 4);
  for (let i = 0; i < plane.length; i++) {
    out[i * 4] = plane[i];
    out[i * 4 + 1] = plane[i];
    out[i * 4 + 2] = plane[i];
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** RGB 三平面 → RGBA（供缩放用） */
function rgbPlanesToRgba(r: Uint8Array, g: Uint8Array, b: Uint8Array): Uint8ClampedArray {
  const n = r.length;
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = r[i];
    out[i * 4 + 1] = g[i];
    out[i * 4 + 2] = b[i];
    out[i * 4 + 3] = 255;
  }
  return out;
}

export async function runInpaintWeb(opts: InpaintWebOptions): Promise<ImageBitmap> {
  const strength = Math.max(0, Math.min(1, opts.strength ?? 1));
  const { width: W, height: H } = imageSize(opts.image);
  if (W < 2 || H < 2) throw new Error('图像尺寸过小');

  const orig = toRgba(opts.image, W, H);
  const maskRgba = toRgba(opts.mask, W, H);

  // 蒙版二值化：只取 RGB 亮度（白=洞），不计 alpha（canvas 蒙版 alpha 恒 255）
  const bin = new Uint8Array(W * H);
  let holeCount = 0;
  for (let p = 0; p < W * H; p++) {
    const i = p * 4;
    const v = Math.max(maskRgba[i], maskRgba[i + 1], maskRgba[i + 2]);
    if (v > 128) {
      bin[p] = 255;
      holeCount++;
    }
  }
  if (holeCount < 4) {
    // 没有涂抹：原样返回
    const c = makeCanvas(W, H);
    ctx2d(c).putImageData(new ImageData(orig, W, H), 0, 0);
    return createImageBitmap(c);
  }

  const feature = getFeature('inpaint');
  if (!feature) throw new Error('未登记 inpaint 模型');
  const spec = feature.models.find((m) => m.role === 'single') ?? feature.models[0];
  const modelKey = opts.runner?.modelKey ?? aiClient.keyFor(feature, spec);
  // 已加载过就不再走 ensureFeature（它会去问下载状态）。冒烟里是直接喂字节预加载的
  if (!opts.runner && !aiClient.isLoaded(modelKey)) {
    await aiClient.ensureFeature('inpaint', (p) =>
      opts.onProgress?.(p.phase === 'load' ? 0.1 : p.ratio ?? 0)
    );
  }

  // 全幅小幅膨胀，合并同一物体笔画间的缝隙
  const merged = dilateMaskU8(bin, W, H, 2);
  const comp = labelComponents(merged, W, H);
  const ids = Array.from({ length: comp.count }, (_, i) => i + 1)
    .sort((a, b) => comp.areas[b] - comp.areas[a])
    .slice(0, MAX_ROIS);

  const minDim = Math.min(W, H);
  const finalRgba = new Uint8ClampedArray(orig);
  const plane = CROP * CROP;
  let done = 0;

  for (const id of ids) {
    const box = comp.boxes[id];
    const bw = box[2] - box[0] + 1;
    const bh = box[3] - box[1] + 1;
    // ROI 边长：物体最长边 *2.2 留上下文，对齐 32，夹到 [256, 短边]
    let srcSize = Math.ceil((Math.max(bw, bh) * 2.2) / 32) * 32;
    srcSize = Math.max(256, Math.min(minDim, srcSize));
    srcSize = Math.min(srcSize, W, H);
    let left = Math.round((box[0] + box[2]) / 2 - srcSize / 2);
    let top = Math.round((box[1] + box[3]) / 2 - srcSize / 2);
    left = Math.min(left, box[0]);
    left = Math.max(left, box[2] - srcSize + 1);
    top = Math.min(top, box[1]);
    top = Math.max(top, box[3] - srcSize + 1);
    left = Math.max(0, Math.min(W - srcSize, left));
    top = Math.max(0, Math.min(H - srcSize, top));

    // ROI 内该物体的硬蒙版 + 原图区域
    const roiHard = new Uint8Array(srcSize * srcSize);
    for (let yy = 0; yy < srcSize; yy++) {
      for (let xx = 0; xx < srcSize; xx++) {
        if (comp.labels[(top + yy) * W + (left + xx)] === id) roiHard[yy * srcSize + xx] = 255;
      }
    }
    const regionRgba = new Uint8ClampedArray(srcSize * srcSize * 4);
    for (let yy = 0; yy < srcSize; yy++) {
      const src = ((top + yy) * W + left) * 4;
      regionRgba.set(orig.subarray(src, src + srcSize * 4), yy * srcSize * 4);
    }

    // 缩到 512：图像双线性、蒙版 nearest 保硬边
    const img512Rgba = await scalePlane(regionRgba, srcSize, srcSize, CROP, CROP, false);
    const hardRgba = await scalePlane(grayToRgba(roiHard), srcSize, srcSize, CROP, CROP, true);
    const hard512 = new Uint8Array(plane);
    for (let p = 0; p < plane; p++) hard512[p] = hardRgba[p * 4];
    // 膨胀 ~6px@512：涂不满的边缘也交给模型重绘，是消除残影的关键
    const dil512 = dilateMaskU8(hard512, CROP, CROP, 6);

    const imgNchw = new Uint8Array(3 * plane);
    const maskNchw = new Uint8Array(plane);
    for (let p = 0; p < plane; p++) {
      imgNchw[p] = img512Rgba[p * 4];
      imgNchw[plane + p] = img512Rgba[p * 4 + 1];
      imgNchw[2 * plane + p] = img512Rgba[p * 4 + 2];
      // 模型约定：黑=洞、白=保留；UI 白=洞 → 反相
      maskNchw[p] = 255 - dil512[p];
    }

    const feeds: RunInputs = {
      image: { dims: [1, 3, CROP, CROP], type: 'uint8', buffer: imgNchw.buffer as ArrayBuffer },
      mask: { dims: [1, 1, CROP, CROP], type: 'uint8', buffer: maskNchw.buffer as ArrayBuffer },
    };
    const outputs = opts.runner
      ? await opts.runner.run(feeds)
      : await aiClient.run(modelKey, feeds);
    const resT = outputs.result;
    if (!resT) throw new Error('MI-GAN：缺少输出张量 result');
    const res = new Uint8Array(resT.buffer as ArrayBuffer);

    // 环带色彩匹配：用洞外像素估模型输出相对原图的 RGB 增益，校正整体偏色
    const sumRef = [0, 0, 0];
    const sumOut = [0, 0, 0];
    let ctxN = 0;
    for (let p = 0; p < plane; p++) {
      if (dil512[p] !== 0) continue;
      ctxN++;
      for (let c = 0; c < 3; c++) {
        sumRef[c] += img512Rgba[p * 4 + c];
        sumOut[c] += res[c * plane + p];
      }
    }
    const resR = new Uint8Array(plane);
    const resG = new Uint8Array(plane);
    const resB = new Uint8Array(plane);
    for (let p = 0; p < plane; p++) {
      for (let c = 0; c < 3; c++) {
        const raw = res[c * plane + p];
        if (ctxN > 64) {
          const gain = Math.max(0.85, Math.min(1.18, sumRef[c] / (sumOut[c] || 1)));
          const v = Math.round(raw * gain);
          (c === 0 ? resR : c === 1 ? resG : resB)[p] = Math.max(0, Math.min(255, v));
        } else {
          (c === 0 ? resR : c === 1 ? resG : resB)[p] = raw;
        }
      }
    }

    // 软 alpha：膨胀洞高斯羽化后缩回 ROI，平滑过渡消除硬贴片感
    const soft512 = gaussianBlurMaskU8(dil512, CROP, CROP, 10);
    const outRgba = await scalePlane(
      rgbPlanesToRgba(resR, resG, resB),
      CROP,
      CROP,
      srcSize,
      srcSize,
      false
    );
    const alphaRgba = await scalePlane(grayToRgba(soft512), CROP, CROP, srcSize, srcSize, false);

    for (let yy = 0; yy < srcSize; yy++) {
      for (let xx = 0; xx < srcSize; xx++) {
        const lp = yy * srcSize + xx;
        const a = Math.max(0, Math.min(1, (alphaRgba[lp * 4] / 255) * strength));
        if (a <= 0.003) continue;
        const gp = ((top + yy) * W + (left + xx)) * 4;
        finalRgba[gp] = Math.round(finalRgba[gp] * (1 - a) + outRgba[lp * 4] * a);
        finalRgba[gp + 1] = Math.round(finalRgba[gp + 1] * (1 - a) + outRgba[lp * 4 + 1] * a);
        finalRgba[gp + 2] = Math.round(finalRgba[gp + 2] * (1 - a) + outRgba[lp * 4 + 2] * a);
      }
    }

    done++;
    opts.onProgress?.(0.15 + 0.75 * (done / ids.length));
  }

  const out = makeCanvas(W, H);
  ctx2d(out).putImageData(new ImageData(finalRgba, W, H), 0, 0);
  return createImageBitmap(out);
}
