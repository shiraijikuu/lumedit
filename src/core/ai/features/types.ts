// AI 特征适配器：把「通用 ORT run」封装成具体能力的前后处理。
// 预处理在主线程用 2D Canvas 完成（1024² 仅十几毫秒），耗时推理仍在 Worker；
// 后处理为纯函数，输出模型输入空间（1024²）的单通道掩膜，由渲染/导出侧按需映射。
import type { RunInputs, RunOutputs } from '../ortRuntime';
import type { AiFeatureId } from '@/types/EditParams';

/** 两个已接入模型的输入边长（均为拉伸到 1024×1024） */
export const AI_MODEL_SIZE = 1024;
/** EfficientSAM 单次最多提示点数 */
export const ESAM_MAX_POINTS = 6;

/** 提示点（原图像素坐标，y 顶部原点）；label 1=前景，0=背景 */
export interface AiPromptPoint {
  x: number;
  y: number;
  label: 1 | 0;
}

export interface SegmentResult {
  featureId: AiFeatureId;
  /** 模型输入空间（size×size）单通道掩膜，0..255（255=完全选中） */
  mask: Uint8ClampedArray;
  size: number;
  /** 置信度 0..1：EfficientSAM 为最佳候选预测 IoU，BiRefNet 为平均前景置信 */
  score: number;
}

export interface FeatureAdapter {
  readonly featureId: AiFeatureId;
  /** 构造模型输入张量（张量名 → 线格式） */
  buildInputs(bitmap: ImageBitmap, points?: AiPromptPoint[]): RunInputs;
  /** 把输出张量解释为掩膜 */
  interpret(outputs: RunOutputs): SegmentResult;
}

export function f32Tensor(data: Float32Array, dims: number[]) {
  return { dims, type: 'float32' as const, buffer: data.buffer as ArrayBuffer };
}

export function asF32(t: { buffer: ArrayBuffer }): Float32Array {
  return new Float32Array(t.buffer);
}

export function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}
