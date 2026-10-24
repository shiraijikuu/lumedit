// 应用档位：由构建期 LUMEDIT_TIER 注入（vite.config.ts）。
//  - 'ai'    自用全功能版：12 个内置模型全开，永不对外发布
//  - 'basic' 对外发布档：只开放 redistribution === 'allowed' 且模型确实随包存在的能力
//    （2026-10-13 档位政策：basic 不再等于「无 AI」，但打包配置未放入模型时行为与无 AI 一致）
// 调色盘（ColorPad）与一键调色算法两档都有。
export type AppTier = 'ai' | 'basic';

export const APP_TIER: AppTier =
  typeof __APP_TIER__ !== 'undefined' ? __APP_TIER__ : 'ai';

export const IS_AI_TIER: boolean = APP_TIER !== 'basic';

export const APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0';

export const APP_BUILD: number =
  typeof __APP_BUILD__ !== 'undefined' ? __APP_BUILD__ : 0;

import { ref } from 'vue';
import {
  canRedistribute,
  canRedistributeInternal,
  getFeature,
  INTERNAL_MODEL_FILES,
} from '@/core/ai/registry';
import type { AiFeatureId } from '@/types/EditParams';

/**
 * 运行时实际随包存在的模型文件名，启动时由 ModelStore 清单（model:list IPC）填充。
 * 用 ref 是因为清单异步到达，面板需要在到达后重算可见性。
 */
const presentBuiltinFiles = ref<ReadonlySet<string>>(new Set());

export function setPresentBuiltinModels(files: Iterable<string>): void {
  presentBuiltinFiles.value = new Set(files);
}

/** AI 自用档恒视为齐全（打包配置保证）；Release 档以清单为准 */
function filePresent(file: string): boolean {
  return IS_AI_TIER || presentBuiltinFiles.value.has(file);
}

/**
 * 该能力在当前档位是否**真有执行路径** ——「模型在包里」不等于「点了能跑」。
 *
 * 2026-10-13 的教训：原先只按「授权 + 模型随包」放行，结果对外档给出了点了必然失败的入口。
 * 两条执行路径的实际情况：
 *   - 浏览器内（ort-web）：两档都能跑，见下方 WEB_EXECUTABLE。
 *   - 原生 worker / 主进程 ONNX（onnxruntime-node）：depth、subject、face-detect、
 *     denoise、super-res、sharpen、llm、style-embed 都走这条。而
 *     `electron-builder.basic.yml` 明确剔除 `node_modules/onnxruntime-node`，
 *     所以对外档一律跑不了（IPC 会直接返回 AI_DISABLED）。
 *
 * 自用档两条路径都在，故恒 true（政策：AI 档功能一个不砍）。
 */
/**
 * 浏览器内（ort-web）真正跑得通的像素级能力。
 * masking / portrait-matting 走 `src/core/ai/features/` 的适配器；
 * inpaint 走 `src/core/ai/inpaintWeb.ts`（复刻原生 ROI 流程，无需 sharp / 原生运行时）。
 * 这里用集合而不是「有没有适配器」来判断，是因为 inpaint 的输入输出形态与适配器接口
 * （单图进、掩膜出）不同：它是「原图 + 涂抹蒙版 → 修复后整图」，单独成一条通路。
 */
const WEB_EXECUTABLE: ReadonlySet<string> = new Set(['masking', 'portrait-matting', 'inpaint']);

function hasExecutionPath(id: AiFeatureId | string): boolean {
  if (IS_AI_TIER) return true;
  return WEB_EXECUTABLE.has(id);
}

/**
 * 该 AI 能力在当前档位是否可用（统一入口：用户可调用能力与内部引擎模型都走这里）。
 * 自用档：全开，不受授权状态影响（政策：AI 档功能一个不砍）。
 * Release 档：四道门缺一不可 —— 有执行路径、功能已就绪、授权允许再分发、模型真的在包里。
 * 因此「basic 里不存在点了没反应的 AI」在 UI 层也是结构成立的，而不只是打包层约定。
 */
export function canUse(id: AiFeatureId | string): boolean {
  if (IS_AI_TIER) return true;
  if (!hasExecutionPath(id)) return false;
  const f = getFeature(id as AiFeatureId);
  if (f) {
    return (
      f.ready &&
      canRedistribute(id as AiFeatureId) &&
      f.models.length > 0 &&
      f.models.every((m) => filePresent(m.file))
    );
  }
  return canUseInternal(id);
}

/** 内部引擎模型（depth / subject / face-parsing / face-detect / llm / style-embed）同口径 */
export function canUseInternal(id: string): boolean {
  if (IS_AI_TIER) return true;
  // 内部模型目前全部只走原生 worker 或主进程 ONNX，对外档两者都没有 → 一律不可用。
  // 若将来某个内部模型补上浏览器内适配器，在 hasExecutionPath 里按 id 单独放行即可。
  if (!hasExecutionPath(id)) return false;
  const file = INTERNAL_MODEL_FILES[id];
  return !!file && canRedistributeInternal(id) && filePresent(file);
}

/** 是否有任何用户可直接调用的 AI 能力可用（决定 AI 面板 / 标签页是否出现） */
export function anyAiFeatureUsable(): boolean {
  if (IS_AI_TIER) return true;
  const ids: AiFeatureId[] = ['masking', 'portrait-matting', 'denoise', 'super-res', 'inpaint', 'sharpen'];
  return ids.some((id) => canUse(id));
}
