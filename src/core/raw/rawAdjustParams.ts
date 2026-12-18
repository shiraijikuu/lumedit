/** RAW 开发参数：只描述线性 RAW 底图调整，绝不复用普通位图 AdjustStage。 */
export interface RawAdjustParams {
  version: 1;
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  temperature: number;
  tint: number;
  vibrance: number;
}

export const defaultRawAdjustParams = (): RawAdjustParams => ({
  version: 1, exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  temperature: 0, tint: 0, vibrance: 0,
});

const clamp = (n: unknown, low: number, high: number, fallback = 0): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(high, Math.max(low, n)) : fallback;

/** 旧工程缺此组时返回中性值；未知版本不采纳其数值。 */
export function normalizeRawAdjustParams(value: unknown): RawAdjustParams {
  const d = defaultRawAdjustParams();
  if (!value || typeof value !== 'object' || (value as { version?: unknown }).version !== 1) return d;
  const v = value as Partial<RawAdjustParams>;
  return {
    version: 1,
    exposure: clamp(v.exposure, -5, 5), contrast: clamp(v.contrast, -100, 100),
    highlights: clamp(v.highlights, -100, 100), shadows: clamp(v.shadows, -100, 100),
    whites: clamp(v.whites, -100, 100), blacks: clamp(v.blacks, -100, 100),
    temperature: clamp(v.temperature, -100, 100), tint: clamp(v.tint, -100, 100),
    vibrance: clamp(v.vibrance, -100, 100),
  };
}
