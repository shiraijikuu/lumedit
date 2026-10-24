// 渲染侧「原生像素 AI」客户端：所有重推理在主进程（onnxruntime-node + sharp）完成，
// 渲染进程只负责把当前位图（dataURL）与操作描述发过去、收进度/可取消、把返回字节解码成 ImageBitmap。
// 与旧的 web Worker（aiClient）并存：6 个功能（含智能蒙版 EfficientSAM）在 AI 档均走原生 onnxruntime-node，
// web Worker 仅作为纯净档/回退保留。

export type NativeFeature =
  | 'masking'
  | 'portrait-matting'
  | 'denoise'
  | 'super-res'
  | 'inpaint'
  | 'sharpen'
  | 'depth'
  | 'subject'
  | 'face-parsing';

export interface NativeOpDTO {
  feature: NativeFeature;
  /** 0..1 */
  strength?: number;
  /** super-res：1=同尺寸增强，2/4=放大 */
  scale?: 1 | 2 | 4;
  /** denoise 处理长边 */
  longEdge?: number;
  /** portrait 背景 */
  background?: 'transparent' | 'white' | 'black' | 'blur';
  /** inpaint 涂抹蒙版 dataURL（白=要移除），与输入同尺寸 */
  maskDataUrl?: string;
  /** masking 点提示（输入位图的像素坐标，label 1=前景 0=背景），最多 6 个 */
  points?: Array<{ x: number; y: number; label: 1 | 0 }>;
}

export interface NativeProgress {
  phase: 'load' | 'process' | 'tile';
  feature: string;
  ratio: number;
  message?: string;
}

export interface NativeBitmapResult {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  channels: number;
  mime: string;
  score?: number;
}

/** 智能蒙版点提示（输入位图的像素坐标） */
export interface NativeSegmentationPoint {
  x: number;
  y: number;
  label: 1 | 0;
}
export interface NativeSegmentationResult {
  /** 1024² 单通道遮罩（0..255，白=选中） */
  mask: Uint8ClampedArray;
  size: number;
  score: number;
  /** face-parsing：人脸几何与覆盖率（其余 feature 为 undefined） */
  face?: {
    /** 紧致人脸框，归一化 0..1（x, y, w, h，y 轴向下） */
    rect?: [number, number, number, number];
    skin: number;
    fine: number;
    face: number;
    cropped: boolean;
    /** 人脸框来源：yunet=检测模型，centroid=质心估框兜底，none=未定位 */
    detector: 'yunet' | 'centroid' | 'none';
    /** YuNet 检测置信度（0..1） */
    detectScore?: number;
    /** 人脸占画幅宽度比例（0..1） */
    faceWidthRatio?: number;
    /** 5 关键点，归一化 0..1：右眼/左眼/鼻尖/右嘴角/左嘴角 */
    landmarks?: number[];
  };
}

export class NativeAiCancelled extends Error {
  constructor() {
    super('CANCELLED');
    this.name = 'NativeAiCancelled';
  }
}

async function dataUrlToArrayBuffer(dataUrl: string): Promise<ArrayBuffer> {
  const blob = await (await fetch(dataUrl)).blob();
  return await blob.arrayBuffer();
}

/**
 * 顺序执行一组原生像素 AI 操作，返回最终位图。
 * 输入为「几何后、调色前」的正向 PNG dataURL（captureAtStage('geometry')），
 * 与 AiStage 在管线中的位置同空间，结果位图交给 AiStage 显示 / 导出。
 */
export async function runNativePixel(
  inputDataUrl: string,
  ops: NativeOpDTO[],
  onProgress?: (p: NativeProgress) => void
): Promise<NativeBitmapResult> {
  const api = window.api?.aiNative;
  if (!api) throw new Error('原生 AI 运行时不可用（window.api.aiNative 缺失）');

  const requestId = `nai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const off = api.onProgress((ev) => {
    if (ev.requestId === requestId) {
      onProgress?.({ phase: ev.phase, feature: ev.feature, ratio: ev.ratio, message: ev.message });
    }
  });

  try {
    const input = await dataUrlToArrayBuffer(inputDataUrl);
    const ipcOps: Parameters<typeof api.process>[0]['ops'] = [];
    for (const op of ops) {
      const dto: Parameters<typeof api.process>[0]['ops'][number] = { feature: op.feature };
      if (op.strength != null) dto.strength = op.strength;
      if (op.scale != null) dto.scale = op.scale;
      if (op.longEdge != null) dto.longEdge = op.longEdge;
      if (op.background != null) dto.background = op.background;
      if (op.maskDataUrl) dto.mask = await dataUrlToArrayBuffer(op.maskDataUrl);
      if (op.points) dto.points = op.points;
      ipcOps.push(dto);
    }

    const res = await api.process({ requestId, input, ops: ipcOps });
    if (!('ok' in res) || !res.ok) {
      const msg = (res as { error?: string }).error ?? '原生 AI 失败';
      if (msg.includes('CANCELLED')) throw new NativeAiCancelled();
      throw new Error(msg);
    }
    const blob = new Blob([res.buffer], { type: res.mime || 'image/png' });
    const bitmap = await createImageBitmap(blob);
    return { bitmap, width: res.width, height: res.height, channels: res.channels, mime: res.mime, score: res.score };
  } finally {
    off();
  }
}

/**
 * 智能蒙版（EfficientSAM，原生 DirectML）：输入「几何后、调色前」正向 PNG dataURL + 点提示，
 * 返回 1024² 单通道软遮罩（白=选中）。点坐标为输入位图的像素坐标，最多 6 个。
 * 走原生通道是因为 web Worker 在本机回退单线程 WASM 时整模型编码器会卡死数分钟；DML 实测约 3s。
 */
export async function runNativeSegmentation(
  inputDataUrl: string,
  points: NativeSegmentationPoint[],
  onProgress?: (p: NativeProgress) => void
): Promise<NativeSegmentationResult> {
  const api = window.api?.aiNative;
  if (!api) throw new Error('原生 AI 运行时不可用（window.api.aiNative 缺失）');

  const requestId = `seg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const off = api.onProgress((ev) => {
    if (ev.requestId === requestId) {
      onProgress?.({ phase: ev.phase, feature: ev.feature, ratio: ev.ratio, message: ev.message });
    }
  });

  try {
    const input = await dataUrlToArrayBuffer(inputDataUrl);
    const pts = points.slice(0, 6).map((p) => ({ x: p.x, y: p.y, label: p.label }));
    const res = await api.process({ requestId, input, ops: [{ feature: 'masking', points: pts }] });
    if (!('ok' in res) || !res.ok) {
      const msg = (res as { error?: string }).error ?? '智能蒙版失败';
      if (msg.includes('CANCELLED')) throw new NativeAiCancelled();
      throw new Error(msg);
    }
    const size = res.width || 1024;
    const blob = new Blob([res.buffer], { type: res.mime || 'image/png' });
    const bitmap = await createImageBitmap(blob);
    // 灰度 PNG → 取 R 通道为遮罩
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法创建遮罩解码画布');
    ctx.drawImage(bitmap, 0, 0, size, size);
    bitmap.close();
    const rgba = ctx.getImageData(0, 0, size, size).data;
    const mask = new Uint8ClampedArray(size * size);
    for (let i = 0; i < size * size; i++) mask[i] = rgba[i * 4];
    return { mask, size, score: typeof res.score === 'number' ? res.score : 0 };
  } finally {
    off();
  }
}

/**
 * 无提示 AI 蒙版（depth 深度 / subject 主体）：输入几何后正向 PNG dataURL，
 * 返回 1024² 单通道遮罩（白=选中）。深度近景=白；主体=显著前景。
 */
export async function runNativeMask(
  feature: 'depth' | 'subject' | 'face-parsing',
  inputDataUrl: string,
  onProgress?: (p: NativeProgress) => void
): Promise<NativeSegmentationResult> {
  const api = window.api?.aiNative;
  if (!api) throw new Error('原生 AI 运行时不可用（window.api.aiNative 缺失）');
  const requestId = `mask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const off = api.onProgress((ev) => {
    if (ev.requestId === requestId) onProgress?.({ phase: ev.phase as NativeProgress['phase'], feature: ev.feature, ratio: ev.ratio, message: ev.message });
  });
  try {
    const input = await dataUrlToArrayBuffer(inputDataUrl);
    const res = await api.process({ requestId, input, ops: [{ feature }] });
    if (!('ok' in res) || !res.ok) {
      const msg = (res as { error?: string }).error ?? 'AI 蒙版失败';
      if (msg.includes('CANCELLED')) throw new NativeAiCancelled();
      throw new Error(msg);
    }
    const size = res.width || 1024;
    const blob = new Blob([res.buffer], { type: res.mime || 'image/png' });
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法创建遮罩解码画布');
    ctx.drawImage(bitmap, 0, 0, size, size);
    bitmap.close();
    const rgba = ctx.getImageData(0, 0, size, size).data;
    const mask = new Uint8ClampedArray(size * size);
    for (let i = 0; i < size * size; i++) mask[i] = rgba[i * 4];
    return {
      mask,
      size,
      score: typeof res.score === 'number' ? res.score : 0,
      face: res.face,
    };
  } finally {
    off();
  }
}

/** 请求取消当前原生 AI（主进程在分块/操作间检查令牌） */
export function cancelNativePixel(): Promise<{ ok: boolean }> | null {
  return window.api?.aiNative?.cancel() ?? null;
}

/** 探测原生后端与可用功能（主进程 onnxruntime-node） */
export async function probeNative(): Promise<{ available: boolean; backend: string; features: string[] }> {
  try {
    const api = window.api?.aiNative;
    if (!api) return { available: false, backend: 'unavailable', features: [] };
    const r = await api.features();
    return { available: true, backend: r.backend, features: r.features };
  } catch {
    return { available: false, backend: 'unavailable', features: [] };
  }
}
