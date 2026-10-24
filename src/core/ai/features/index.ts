// 特征适配器注册表：featureId → adapter（无状态，单例复用）。
import type { AiFeatureId } from '@/types/EditParams';
import type { FeatureAdapter } from './types';
import { EfficientSamAdapter } from './efficientsam';
import { BiRefNetAdapter } from './birefnet';

export * from './types';

const adapters = new Map<AiFeatureId, FeatureAdapter>([
  ['masking', new EfficientSamAdapter()],
  ['portrait-matting', new BiRefNetAdapter()],
]);

export function getFeatureAdapter(id: AiFeatureId): FeatureAdapter | undefined {
  return adapters.get(id);
}
