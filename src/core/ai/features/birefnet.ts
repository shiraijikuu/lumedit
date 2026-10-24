// BiRefNet-portrait fp16（onnx-community/BiRefNet-portrait-ONNX，权重源自 ZhengPeng7/BiRefNet-portrait，MIT）适配器。
// 单文件，单次 forward，产出人像 alpha matte。
// 输入：
//   input_image fp32 [1,3,1024,1024]  RGB、直接拉伸、/255、ImageNet 均值方差归一化
// 输出：
//   output_image fp32 [1,1,1024,1024] logits，sigmoid 得 0..1 alpha
import type { RunInputs, RunOutputs } from '../ortRuntime';
import { AI_MODEL_SIZE, f32Tensor, asF32, sigmoid } from './types';
import type { FeatureAdapter, SegmentResult } from './types';
import { bitmapToNchw } from './imageTensor';

export class BiRefNetAdapter implements FeatureAdapter {
  readonly featureId = 'portrait-matting' as const;

  buildInputs(bitmap: ImageBitmap): RunInputs {
    const size = AI_MODEL_SIZE;
    const chw = bitmapToNchw(bitmap, { normalize: true }, size);
    return {
      input_image: f32Tensor(chw, [1, 3, size, size]),
    };
  }

  interpret(outputs: RunOutputs): SegmentResult {
    const size = AI_MODEL_SIZE;
    const out = outputs.output_image;
    if (!out) throw new Error('BiRefNet：缺少输出张量 output_image');
    const logits = asF32(out);
    const plane = size * size;
    const mask = new Uint8ClampedArray(plane);
    let sum = 0;
    for (let i = 0; i < plane; i++) {
      const a = sigmoid(logits[i]);
      mask[i] = Math.round(a * 255);
      sum += a;
    }
    return {
      featureId: 'portrait-matting',
      mask,
      size,
      score: sum / plane,
    };
  }
}
