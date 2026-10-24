// EfficientSAM-Ti（OpenCV Zoo，image_segmentation_efficientsam_ti_2025april）适配器。
// 单文件整模型（image encoder + prompt encoder + mask decoder 合一），单次 forward。
// 输入：
//   batched_images       fp32 [1,3,1024,1024]  RGB、直接拉伸、/255（不做 ImageNet 归一化）
//   batched_point_coords fp32 [1,1,6,2]         模型空间坐标，最多 6 点，不足补 (0,0)
//   batched_point_labels fp32 [1,1,6]           1=前景 0=背景，补齐用 -1
// 输出：
//   output_masks   fp32 [1,1,3,1024,1024]  3 候选 logits（全分辨率）
//   iou_predictions fp32 [1,1,3]           各候选预测 IoU
import type { RunInputs, RunOutputs } from '../ortRuntime';
import { AI_MODEL_SIZE, ESAM_MAX_POINTS, f32Tensor, asF32, sigmoid } from './types';
import type { AiPromptPoint, FeatureAdapter, SegmentResult } from './types';
import { bitmapToNchw } from './imageTensor';

export class EfficientSamAdapter implements FeatureAdapter {
  readonly featureId = 'masking' as const;

  buildInputs(bitmap: ImageBitmap, points: AiPromptPoint[] = []): RunInputs {
    const size = AI_MODEL_SIZE;
    const chw = bitmapToNchw(bitmap, { normalize: false }, size);

    const coords = new Float32Array(ESAM_MAX_POINTS * 2);
    const labels = new Float32Array(ESAM_MAX_POINTS);
    const sx = size / bitmap.width;
    const sy = size / bitmap.height;
    const pts = points.slice(0, ESAM_MAX_POINTS);
    for (let i = 0; i < ESAM_MAX_POINTS; i++) {
      if (i < pts.length) {
        coords[i * 2] = pts[i].x * sx;
        coords[i * 2 + 1] = pts[i].y * sy;
        labels[i] = pts[i].label;
      } else {
        coords[i * 2] = 0;
        coords[i * 2 + 1] = 0;
        labels[i] = -1; // 补齐点
      }
    }
    // 一个提示点都没有时，默认在中心放一个前景点，保证能出掩膜
    if (pts.length === 0) {
      coords[0] = size / 2;
      coords[1] = size / 2;
      labels[0] = 1;
    }

    return {
      batched_images: f32Tensor(chw, [1, 3, size, size]),
      batched_point_coords: f32Tensor(coords, [1, 1, ESAM_MAX_POINTS, 2]),
      batched_point_labels: f32Tensor(labels, [1, 1, ESAM_MAX_POINTS]),
    };
  }

  interpret(outputs: RunOutputs): SegmentResult {
    const size = AI_MODEL_SIZE;
    const masksT = outputs.output_masks;
    const iouT = outputs.iou_predictions;
    if (!masksT || !iouT) throw new Error('EfficientSAM：缺少输出张量');

    const iou = asF32(iouT);
    const candidates = masksT.dims[2] ?? 1; // 3
    let best = 0;
    let bestIou = -Infinity;
    for (let c = 0; c < candidates; c++) {
      const v = iou[c] ?? 0;
      if (v > bestIou) {
        bestIou = v;
        best = c;
      }
    }

    const logits = asF32(masksT);
    const plane = size * size;
    const off = best * plane;
    const mask = new Uint8ClampedArray(plane);
    for (let i = 0; i < plane; i++) {
      // 用 sigmoid 得到软边缘（OpenCV 官方用 >=0 硬阈值；软边缘在缩放时更自然）
      mask[i] = Math.round(sigmoid(logits[off + i]) * 255);
    }
    return {
      featureId: 'masking',
      mask,
      size,
      score: Math.max(0, Math.min(1, bestIou)),
    };
  }
}
