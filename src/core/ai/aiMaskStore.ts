// AI 稠密掩膜运行时存取：FeatureAdapter 产出的 1024² 单通道掩膜按 key 存放，
// GradationStage（预览）与导出 Worker（由主线程收集后传入）据此取位图。
// 掩膜位图不进撤销栈 / 工程文件（体积大且可由 AiOperation 的提示参数重跑），只在会话期存活。
const masks = new Map<string, Uint8ClampedArray>();
let seq = 0;

/** 存入一张掩膜，返回引用 key */
export function putAiMask(mask: Uint8ClampedArray): string {
  seq += 1;
  const key = `aim-${Date.now().toString(36)}-${seq.toString(36)}`;
  masks.set(key, mask);
  return key;
}

/** GradationStage 用的 provider 形态 */
export function getAiMask(key: string | undefined | null): Uint8ClampedArray | null {
  if (!key) return null;
  return masks.get(key) ?? null;
}

export function removeAiMask(key: string): void {
  masks.delete(key);
}

/** 收集参数中所有 type='ai' 蒙版引用到位图（导出前调用，缺失的引用跳过） */
export function collectAiMasks(keys: Iterable<string | undefined | null>): Record<string, Uint8ClampedArray> {
  const out: Record<string, Uint8ClampedArray> = {};
  for (const k of keys) {
    if (!k) continue;
    const m = masks.get(k);
    if (m) out[k] = m;
  }
  return out;
}

/** 切换图片时清空所有会话掩膜（避免跨图误用） */
export function clearAiMasks(): void {
  masks.clear();
}
