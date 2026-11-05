import { defineStore } from 'pinia';
import { toast } from './toast';
import { watch } from 'vue';
import { computed, reactive, ref, shallowRef } from 'vue';
import {
  cloneParams,
  defaultEditParams,
  ensureParams,
  pickPresetParams,
  createGradation,
  MAX_GRADATIONS,
  type GradationType,
  createBlendLayer,
  defaultToneCurve,
  MAX_BLEND_LAYERS,
  type BlendLayer,
  type BlendMode,
  type LiquifyMode,
  type PresetColorParams,
  MAX_RETOUCH_STROKES,
  type RetouchKind,
} from '@/types/EditParams';
import {
  canRedo as canRedoStack,
  canUndo as canUndoStack,
  createStack,
  pushSnapshot,
  redo as redoStack,
  undo as undoStack,
} from '@/core/history/history';
import {
  decodeAnyImageBitmap,
  decodeForPreview,
  redrawBitmap,
  PREVIEW_MAX_EDGE,
  type DecodedImage,
  type ImageMeta,
} from '@/core/image/imageLoader';
import {
  analyzeLabStats,
  buildColorMatchLut,
  chainLuts,
} from '@/core/analysis/colorMatch';
import { clearAiMasks, putAiMask } from '@/core/ai/aiMaskStore';
import { cubeToLutData, parseCube } from '@/core/render/lut/cubeParser';
import { lutManager, type BuiltinLutInfo } from '@/core/render/lut/lutManager';
import type { LutData } from '@/core/render/lut/lutTypes';
import type {
  AdjustParams,
  EditParams,
  EffectsParams,
  RelightParams,
  FaceRefineParams,
  ToneCurveParams,
  SoftProofParams,
} from '@/types/EditParams';
import { bakeLutFromParams } from '@/core/render/lut/bakeCurrentLut';
import { t } from '@/i18n';
import {
  computeAutoAdjustments,
  computeRawToneConvert,
  computeAiEnhance,
  blendAutoAdjustments,
  AI_ENHANCE_TEMPLATES,
  type AiEnhanceTemplateId,
} from '@/core/analysis/AutoEnhanceEngine';
import type { AutoAdjustments } from '@/core/analysis/AutoEnhanceEngine';
import type { AnalysisResult } from '@/core/analysis/HistogramAnalyzer';
import { parseStylePrompt } from '@/core/analysis/PromptStyleEngine';
import type { PromptEffects } from '@/core/analysis/PromptStyleEngine';
import { matchUiAction } from '@/core/analysis/uiIntent';

/** camera-watermark「应用」回传（与 env.d.ts 的 CwmApplyResult 同构） */
interface CwmApplyPayload {
  state: Record<string, unknown>;
  meta: Record<string, unknown>;
  previewDataUrl: string;
  width: number;
  height: number;
}
import type { ExportFormat, ExportRequest } from '@/core/export/exportWorker';
import { runExport } from '@/core/export/exporter';
import { RawWorkflow, normalizeRawSettings, snapshotRawParameters } from '@/core/raw/rawWorkflow';
import type { RawCacheSettingsView } from '@/core/raw/rawWorkflow';
import { createRawAdoptionCoordinator } from '@/core/raw/rawAdoption';
import {
  normalizeRawDevelopment,
  RAW_PREVIEW_MAX_BYTES,
  RAW_PREVIEW_MAX_SIDE,
  validatePreview,
  type RawDevelopedSource,
  type RawDevelopmentPreview,
} from '@/core/raw/rawDevelopment';
import { validateRawManifest } from '@/core/raw/rawManifest';
import { normalizeRawAdjustParams, type RawAdjustParams } from '@/core/raw/rawAdjustParams';
import { createSourceRouter, planProjectRawOpen, type OpenOrigin } from '@/core/raw/sourceRouting';
import { useRawDevelopStore } from '@/stores/rawDevelop';
import { cancelNativePixel, runNativeMask, type NativeSegmentationResult } from '@/core/ai/nativeClient';
import { canUse, canUseInternal, setPresentBuiltinModels } from '@/tier';

// 启动时拉取随包模型清单：Release（basic）档的能力门禁据此判定「模型真的在包里」。
// 自用档恒视为齐全，因此这段只影响 basic 的 UI 可见性；失败时置空 = AI 全部不可用（安全侧）。
if (typeof window !== 'undefined' && window.api?.models?.list) {
  void window.api.models
    .list()
    .then((res) => {
      const models =
        (res as unknown as { models?: Record<string, { file?: string; sourceType?: string }> } | null)
          ?.models ?? {};
      setPresentBuiltinModels(
        Object.values(models)
          .filter((m) => !!m && m.sourceType === 'builtin' && typeof m.file === 'string')
          .map((m) => m.file as string)
      );
    })
    .catch(() => setPresentBuiltinModels([]));
}
import { useAiEditStore } from './aiEdit';
import { parseProject, serializeProject, ProjectError } from '@/core/project/projectFile';
import { buildXmp, parseXmp, sidecarPathOf } from '@/core/metadata/xmp';
import type { BatchItem } from './batch';

/**
 * 从 AI 输出的 adjustments 里取一个字段值，并收敛到合法区间。
 * AI（规则引擎或 LLM）可能给出字符串、越界数字或 NaN，直接写进渲染参数会
 * 让画面出现不可预期的跳变。这里统一转数字并 clamp，取不到就当 0（无效果）。
 */
function pickAdjValue(
  adjustments: Array<{ field: string; value: unknown }> | undefined,
  field: string,
  min: number,
  max: number
): number {
  if (!adjustments) return 0;
  const hit = adjustments.find((a) => a.field === field);
  if (!hit) return 0;
  const n = typeof hit.value === 'number' ? hit.value : Number(hit.value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(max, Math.max(min, n));
}

/**
 * 区域关键字 → 可用的原生分割模型。
 * 能用真检测的区域就不再用硬编码坐标猜位置：
 * - person / subject：主体分割（BiRefNet-lite）
 * - background：主体分割的反相
 * - foreground：深度图（Depth-Anything，近景为白）
 * 没有对应模型的区域（sky / face / building 等）保持原来的几何近似。
 */
const REGION_MASK_FEATURE: Record<string, { feature: 'depth' | 'subject'; invert?: boolean }> = {
  person: { feature: 'subject' },
  subject: { feature: 'subject' },
  background: { feature: 'subject', invert: true },
  foreground: { feature: 'depth' },
};

export const useEditorStore = defineStore('editor', () => {
  // ---------- 当前图像 ----------
  const imagePath = ref<string | null>(null);
  const imageName = ref<string>('');
  const sourceBuffer = shallowRef<ArrayBuffer | null>(null);
  const meta = shallowRef<ImageMeta | null>(null);
  const previewBitmap = shallowRef<ImageBitmap | null>(null);
  const hasImage = computed(() => previewBitmap.value !== null);

  // ---------- 编辑参数 ----------
  const params = reactive<EditParams>(cloneParams(defaultEditParams));
  const rawWorkflow = new RawWorkflow({
    select: () => window.api.rawCache.select(),
    configure: config => window.api.rawCache.configure(config),
    usage: () => window.api.rawCache.usage(),
    purge: () => window.api.rawCache.purge(),
    decode: (jobId, request) => window.api.decodeRawHighBitDepth(jobId, request),
    cancel: jobId => window.api.cancelRawHighBitDepth(jobId),
    settings: () => window.api.rawCache.settings(),
  }, reactive);
  const rawHigh = rawWorkflow.state;
  /** RAW 面板展示的缓存设置：位置、配额、已用。null 表示还没读到。 */
  const rawCacheSettings = ref<RawCacheSettingsView | null>(null);
  // Vue state is proxied; export's snapshot/worker boundary requires a plain reference.
  const rawSource = computed(() => rawHigh.enabled && rawHigh.source
    ? normalizeRawSettings({ version: 1, enabled: true, source: rawHigh.source }).source : null);
  watch(() => [rawHigh.enabled, rawHigh.source, rawHigh.reason] as const, () => {
    params.raw = { version: 1, enabled: rawHigh.enabled, source: rawHigh.source, fallbackReason: rawHigh.reason,
      ...(rawHigh.usage?.quotaBytes ? { cachePolicy: { version: 1, quotaBytes: rawHigh.usage.quotaBytes } as const } : {}) };
  }, { flush: 'sync' });
  if (typeof window !== 'undefined' && window.api?.onRawHighBitDepthProgress)
    window.api.onRawHighBitDepthProgress(value => rawWorkflow.progress(value));
  /**
   * 高位深默认就绪：位置、配额、质量都有默认值，点一下直接解码，不再要求
   * 先选目录、再确认。想改位置的人才走 changeRawCacheLocation。
   */
  async function prepareRawHighBitDepth(): Promise<void> {
    const m = meta.value;
    if (m?.sourceFormat !== 'raw' || !imagePath.value) {
      rawWorkflow.fallback('RAW_SOURCE_PATH_REQUIRED'); return;
    }
    const settings = await window.api.rawCache.settings().catch(() => null);
    rawCacheSettings.value = settings;
    const quota = settings?.quotaBytes ?? rawCacheSettings.value?.defaultQuotaBytes ?? 8 * 1024 * 1024 * 1024;
    await rawWorkflow.enable(quota, imagePath.value, 'high',
      { w: m.origWidth, h: m.origHeight, model: m.model, orientation: m.orientation });
    await refreshRawCacheSettings();
  }
  /** 只有明确要换位置时才弹原生选择器；确认后同样走 enable。 */
  async function changeRawCacheLocation(): Promise<void> {
    if (meta.value?.sourceFormat !== 'raw' || !imagePath.value) {
      rawWorkflow.fallback('RAW_SOURCE_PATH_REQUIRED'); return;
    }
    await rawWorkflow.prepare();
  }
  async function confirmRawHighBitDepth(quotaBytes: number, quality: 'fast' | 'high' = 'high'): Promise<void> {
    const m = meta.value;
    if (m?.sourceFormat !== 'raw' || !imagePath.value) return;
    await rawWorkflow.enable(quotaBytes, imagePath.value, quality,
      { w: m.origWidth, h: m.origHeight, model: m.model, orientation: m.orientation });
    await refreshRawCacheSettings();
  }
  function denyRawHighBitDepth(): void { rawWorkflow.deny(); }
  async function disableRawHighBitDepth(): Promise<void> { await rawWorkflow.disable(); }
  async function purgeRawCache(): Promise<void> {
    try { await rawWorkflow.purge(); } catch { rawWorkflow.fallback('RAW_CACHE_UNAVAILABLE'); }
    await refreshRawCacheSettings();
  }
  async function refreshRawCacheUsage(): Promise<void> {
    try { await rawWorkflow.refreshUsage(); } catch { rawWorkflow.fallback('RAW_CACHE_UNAVAILABLE'); }
    await refreshRawCacheSettings();
  }
  async function refreshRawCacheSettings(): Promise<void> {
    try { rawCacheSettings.value = await window.api.rawCache.settings(); } catch { /* 读不到就保留旧值 */ }
  }
  async function setRawCacheQuota(quotaBytes: number): Promise<void> {
    try { await window.api.rawCache.setQuota(quotaBytes); } catch { rawWorkflow.fallback('RAW_CACHE_UNAVAILABLE'); }
    await refreshRawCacheSettings();
  }
  async function resetRawCacheLocation(): Promise<void> {
    try { await window.api.rawCache.resetLocation(); } catch { rawWorkflow.fallback('RAW_CACHE_UNAVAILABLE'); }
    await refreshRawCacheSettings();
  }
  function reportRawRender(mode: string, reason: string): void { rawWorkflow.rendered(mode, reason); }
  const history = createStack<EditParams>();
  const canUndo = ref(false);
  const canRedo = ref(false);
  /**
   * 与 history.past / history.future 一一对应的动作名。
   * pastLabels[i] 是「做出第 i+1 步的那个动作」，所以它同时是 past[i] 之后那个状态的产生原因。
   * 历史面板按它显示「你做过什么」，点击某一行就是回到那一步之后的状态（PS 的口径）。
   */
  const pastLabels = ref<string[]>([]);
  const futureLabels = ref<string[]>([]);
  /** history.past 是普通数组，不是响应式的；每次改动加一，让面板的 computed 重算 */
  const historySeq = ref(0);
  /** 当前右栏所在的 tab，历史条目拿它当默认名字 */
  const uiTab = ref('adjust');
  /** 给下一次快照起名。用 withLabel('裁剪') 包住一个动作即可 */
  let nextLabel: string | null = null;
  let scrubbing = false;
  let scrubSnapshot: EditParams | null = null;
  let commitTimer: ReturnType<typeof setTimeout> | null = null;

  function withLabel(name: string): void {
    nextLabel = name;
  }

  function takeLabel(): string {
    const l = nextLabel;
    nextLabel = null;
    return l ?? t(`tabs.${uiTab.value}`);
  }

  function refreshHistoryFlags(): void {
    canUndo.value = canUndoStack(history);
    canRedo.value = canRedoStack(history);
  }

  /** 压一次栈：快照 + 名字 + 清空 redo。所有入口都必须走这里，否则标签会错位。 */
  function pushHistory(snapshot: EditParams, label: string, limit = 50): void {
    pushSnapshot(history, snapshot, limit);
    pastLabels.value.push(label);
    if (pastLabels.value.length > limit) pastLabels.value.shift();
    // pushSnapshot 已经清空 future，标签跟着清
    futureLabels.value = [];
    refreshHistoryFlags();
    historySeq.value++;
  }

  /** 在修改前留存当前快照（拖动开始时调一次即可） */
  function saveSnapshot(label?: string): void {
    pushHistory(cloneParams(params), label ?? takeLabel());
  }

  /**
   * 修改参数。
   * @param scrub true=拖动过程中（整段拖动只在开始时压一次栈），false=离散动作直接压栈
   */
  function mutate(mutator: (p: EditParams) => void, scrub = false): void {
    if (scrub) {
      if (!scrubbing) {
        scrubbing = true;
        scrubSnapshot = cloneParams(params);
        pushHistory(scrubSnapshot, takeLabel());
      }
    } else {
      saveSnapshot();
    }
    mutator(params);
    if (!scrub) {
      if (commitTimer) clearTimeout(commitTimer);
    }
  }

  /** 防抖兜底：程序化连续修改结束后统一落一次栈 */
  function scheduleCommit(): void {
    if (commitTimer) clearTimeout(commitTimer);
    commitTimer = setTimeout(() => {
      // 拖动期间已在开始时压栈，这里只复位标记
      scrubbing = false;
      scrubSnapshot = null;
      commitTimer = null;
    }, 300);
  }

  function endScrub(): void {
    scrubbing = false;
    scrubSnapshot = null;
    if (commitTimer) clearTimeout(commitTimer);
    commitTimer = null;
  }

  function undoEdit(): void {
    const prev = undoStack(history, cloneParams(params));
    if (!prev) return;
    const lbl = pastLabels.value.pop() ?? t('history.step');
    futureLabels.value.push(lbl);
    restoreParams(prev);
    clearEnhanceSession();
    refreshHistoryFlags();
    historySeq.value++;
  }

  function redoEdit(): void {
    const next = redoStack(history, cloneParams(params));
    if (!next) return;
    const lbl = futureLabels.value.pop() ?? t('history.step');
    pastLabels.value.push(lbl);
    restoreParams(next);
    clearEnhanceSession();
    refreshHistoryFlags();
    historySeq.value++;
  }

  /**
   * 历史面板的一行。
   * keep = 走完这么多步之后的状态。0 表示初始状态，等于 past.length 表示当前。
   * future 为 true 的是被撤销掉的步骤，点它会重做。
   */
  interface HistoryRow {
    label: string;
    keep: number;
    future: boolean;
  }

  const historyRows = computed<HistoryRow[]>(() => {
    void historySeq.value;
    const n = history.past.length;
    const rows: HistoryRow[] = [{ label: t('history.initial'), keep: 0, future: false }];
    for (let i = 0; i < n; i++) {
      rows.push({ label: pastLabels.value[i] ?? t('history.step'), keep: i + 1, future: false });
    }
    const fn = futureLabels.value.length;
    // future 是栈，末位才是「下一次重做」，所以从末位往前排
    for (let idx = fn - 1; idx >= 0; idx--) {
      rows.push({ label: futureLabels.value[idx] ?? t('history.step'), keep: n + (fn - idx), future: true });
    }
    return rows;
  });

  /** 面板当前高亮的那一行 */
  const historyIndex = computed(() => {
    void historySeq.value;
    return history.past.length;
  });

  /** 跳到第 keep 步之后的状态。往回走用撤销，往前走用重做，和手动按键是同一条路径。 */
  function jumpToHistory(keep: number): void {
    const n = history.past.length;
    if (keep === n) return;
    if (keep < n) {
      for (let i = 0; i < n - keep; i++) undoEdit();
    } else {
      for (let i = 0; i < keep - n; i++) redoEdit();
    }
  }

  function restoreParams(srcRaw: EditParams): void {
    // ensureParams 补齐旧版工程/历史快照缺失的全部分组；整体替换可避免新增参数组
    // 忘记加入恢复清单，造成撤销栈前进但画面参数没有恢复。
    const src = cloneParams(ensureParams(srcRaw));
    // Restoring parameters is never permission to configure storage or start a decode.
    src.raw = { version: 1, enabled: rawHigh.enabled, source: rawHigh.source,
      fallbackReason: rawHigh.reason ?? (src.raw?.enabled ? 'RAW_CACHE_CONFIRMATION_REQUIRED' : src.raw?.fallbackReason ?? null),
      ...(src.raw?.cachePolicy ? { cachePolicy: src.raw.cachePolicy } : {}) };
    params.raw = src.raw;
    Object.assign(params, src);
    // 可选分组缺失时必须删除旧状态，否则切换旧工程/会话会串入上一张图的内容。
    if (!src.blend) delete params.blend;
    if (!src.watermark) delete params.watermark;
    if (!src.ai) delete params.ai;

    // 旧版 liquify 的 radius 是归一化半径；恢复时迁移成当前像素直径。
    if (src.liquify) {
      const longPx = Math.max(meta.value?.origWidth ?? 0, meta.value?.origHeight ?? 0);
      params.liquify = {
        enabled: src.liquify.enabled,
        amount: src.liquify.amount,
        strokes: (src.liquify.strokes ?? []).map((s) => ({
          mode: s.mode,
          points: [...s.points],
          size: Math.max(
            1,
            s.size ?? (s.radius != null && longPx > 0 ? s.radius * longPx * 2 : 100)
          ),
          density: s.density ?? 50,
          strength: s.strength,
        })),
      };
    }
    void syncLutFromParams();
    scheduleWmPreview();
    clearPromptSession();
  }

  // ---------- 视图 ----------
  const view = reactive({ scale: 1, tx: 0, ty: 0, fitScale: 1 });
  const showOriginal = ref(false);
  // 调色盘主体色：由 EditorCanvas 分析当前图像后填充（hue 0~360，chroma 0~1）
  const dominantHue = ref(28);
  const dominantChroma = ref(0.55);
  function setDominantColor(hue: number, chroma: number): void {
    dominantHue.value = ((hue % 360) + 360) % 360;
    dominantChroma.value = Math.max(0, Math.min(1, chroma));
  }
  function setShowOriginal(on: boolean): void {
    showOriginal.value = on;
  }
  function resetView(): void {
    view.scale = view.fitScale;
    view.tx = 0;
    view.ty = 0;
  }

  // ---------- LUT ----------
  const builtinLuts: BuiltinLutInfo[] = lutManager.list();
  const externalLut = shallowRef<{ name: string; path: string; data: LutData } | null>(null);
  const lutData = shallowRef<LutData | null>(null);
  const lutVersion = ref(0); // 数据替换通知渲染层重新上传 3D 纹理
  // 用户自建 LUT 库（导入后持久化到 userData，可命名/分类）
  const USER_LUT_PREFIX = 'user-lut:';
  interface UserLutRec {
    id: string;
    name: string;
    category: string;
    file: string;
    addedAt: number;
  }
  const userLuts = ref<UserLutRec[]>([]);
  const lutLoading = ref(false);
  const currentLutName = computed(() => {
    if (params.lut.id) {
      return builtinLuts.find((l) => l.id === params.lut.id)?.name ?? null;
    }
    return externalLut.value?.name ?? null;
  });

  async function selectBuiltin(id: string): Promise<void> {
    saveSnapshot();
    params.lut.id = id;
    params.lut.isBuiltin = true;
    params.lut.path = null;
    externalLut.value = null;
    if (params.lut.strength <= 0) params.lut.strength = 1;
    lutLoading.value = true;
    try {
      lutData.value = await lutManager.load(id);
      lutVersion.value++;
      // LUT 异步到位后兜底重建水印整图（修复先加水印再选 LUT 时预览停留在无 LUT 底图）
      scheduleWmPreview();
    } catch (err) {
      toast('error', t('msg.lutBuiltinFail', { v: err instanceof Error ? err.message : String(err) }));
    } finally {
      lutLoading.value = false;
    }
  }

  async function loadExternalCube(): Promise<void> {
    const picked = await window.api.openCube();
    if (!picked) return;
    try {
      const parsed = parseCube(picked.text);
      const data = cubeToLutData(parsed);
      saveSnapshot();
      externalLut.value = { name: picked.name, path: picked.path, data };
      params.lut.id = null;
      params.lut.isBuiltin = false;
      params.lut.path = picked.path;
      if (params.lut.strength <= 0) params.lut.strength = 1;
      lutData.value = data;
      lutVersion.value++;
      scheduleWmPreview();
    } catch (err) {
      toast('error', t('msg.lutFileFail', { v: err instanceof Error ? err.message : String(err) }));
    }
  }

  function setLutStrength(v: number, scrub = false): void {
    mutate((p) => {
      p.lut.strength = v;
    }, scrub);
  }

  // ---------- 参考图追色（像素蛋糕式「AI 样片追色」的纯本地实现） ----------
  const matchBusy = ref(false);
  const matchActive = ref(false);
  const matchRefName = ref<string | null>(null);
  const matchRefThumb = ref<string | null>(null);
  const matchStrength = ref(0.8);
  /** 参考图位图（复用全分辨率解码，RAW 走内嵌 JPEG） */
  let matchRefBitmap: ImageBitmap | null = null;
  /** 追色开始前用户已有的 LUT：清除追色时原样恢复，不丢用户选择 */
  let matchBaseLut: LutData | null = null;

  async function pickMatchReference(): Promise<void> {
    const picked = await window.api.openImages(false);
    if (!picked || picked.length === 0) return;
    const target = picked[0];
    matchBusy.value = true;
    try {
      const buffer = await window.api.readBuffer(target.path);
      const bmp = await decodeAnyImageBitmap(buffer, target.name);
      if (matchRefBitmap) matchRefBitmap.close();
      matchRefBitmap = bmp;
      matchRefName.value = target.name;
      matchRefThumb.value = await makeThumb(bmp);
      await applyColorMatch();
    } catch (err) {
      toast('error', t('msg.matchReadFail', { v: err instanceof Error ? err.message : String(err) }));
    } finally {
      matchBusy.value = false;
    }
  }

  /**
   * 生成「当前图 → 参考图」的 Lab 统计迁移 LUT 并上屏。
   * 统计基于未调色的原始预览，保证重复应用结果稳定（不会越追越偏）。
   */
  async function applyColorMatch(): Promise<void> {
    const ref = matchRefBitmap;
    const base = previewBitmap.value;
    if (!ref || !base) return;
    matchBusy.value = true;
    try {
      // 首次应用时记下用户原有 LUT，之后与追色 LUT 串联共存
      if (!matchActive.value) matchBaseLut = lutData.value;
      const srcStats = await analyzeLabStats(base);
      const refStats = await analyzeLabStats(ref);
      if (srcStats.count === 0 || refStats.count === 0) {
        toast('error', t('msg.matchNoPixels'));
        return;
      }
      const lut = buildColorMatchLut(srcStats, refStats, matchStrength.value);
      lutData.value = matchBaseLut ? chainLuts(lut, matchBaseLut) : lut;
      lutVersion.value++;
      matchActive.value = true;
      scheduleWmPreview();
    } finally {
      matchBusy.value = false;
    }
  }

  function setMatchStrength(v: number): void {
    matchStrength.value = Math.max(0, Math.min(1, v));
    if (matchActive.value && matchRefBitmap) void applyColorMatch();
  }

  function clearColorMatch(): void {
    matchActive.value = false;
    matchRefName.value = null;
    matchRefThumb.value = null;
    if (matchRefBitmap) {
      matchRefBitmap.close();
      matchRefBitmap = null;
    }
    lutData.value = matchBaseLut;
    matchBaseLut = null;
    lutVersion.value++;
    scheduleWmPreview();
  }

  function removeLut(): void {
    saveSnapshot();
    params.lut.id = null;
    params.lut.path = null;
    params.lut.isBuiltin = false;
    params.lut.strength = 0;
    externalLut.value = null;
    lutData.value = null;
    lutVersion.value++;
    scheduleWmPreview();
  }

  /** 从用户 LUT 库读取并应用指定 id */
  async function selectUserLut(id: string): Promise<void> {
    const res = await window.api.lutLib.read(id);
    if (!res) {
      toast('success', t('msg.lutRemoved'));
      return;
    }
    try {
      const data = cubeToLutData(parseCube(res.text));
      saveSnapshot();
      externalLut.value = { name: res.record.name, path: USER_LUT_PREFIX + id, data };
      params.lut.id = null;
      params.lut.isBuiltin = false;
      params.lut.path = USER_LUT_PREFIX + id;
      if (params.lut.strength <= 0) params.lut.strength = 1;
      lutData.value = data;
      lutVersion.value++;
      scheduleWmPreview();
    } catch (err) {
      toast('error', t('msg.lutFail', { v: err instanceof Error ? err.message : String(err) }));
    }
  }

  async function loadUserLuts(): Promise<void> {
    try {
      userLuts.value = await window.api.lutLib.list();
    } catch {
      userLuts.value = [];
    }
  }

  /** 应用调色预设：saveSnapshot 后整体替换颜色分组，LUT 数据按参数重载 */
  async function applyPreset(name: string, preset: PresetColorParams): Promise<void> {
    if (!hasImage.value) {
      toast('info', t('msg.openImageFirst'));
      return;
    }
    try {
      saveSnapshot();
      const p = ensureParams(preset as Partial<EditParams>);
      params.adjust = p.adjust;
      params.curve = p.curve;
      params.toneCurve = p.toneCurve ?? defaultToneCurve();
      params.hsl = p.hsl;
      params.colorGrade = p.colorGrade;
      params.logWheels = p.logWheels;
      params.effects = p.effects;
      params.colorPad = p.colorPad;
      params.lut = p.lut;
      // LUT 数据恢复：内置 / 用户库走 syncLutFromParams；外部文件按路径重读
      // （跨会话时文件未授权会被 readBuffer 拒绝 → 降级清空并提示，与工程文件行为一致）
      const lut = params.lut;
      if ((lut.isBuiltin && lut.id) || lut.path?.startsWith(USER_LUT_PREFIX)) {
        externalLut.value = null;
        await syncLutFromParams();
      } else if (lut.path) {
        try {
          const buf = await window.api.readBuffer(lut.path);
          const data = cubeToLutData(parseCube(new TextDecoder().decode(buf)));
          const shortName = lut.path.replace(/\\/g, '/').split('/').pop() ?? 'LUT';
          externalLut.value = { name: shortName, path: lut.path, data };
          lutData.value = data;
          lutVersion.value++;
        } catch {
          toast('error', t('msg.extLutLost', { v: lut.path }));
          params.lut.id = null;
          params.lut.path = null;
          params.lut.isBuiltin = false;
          params.lut.strength = 0;
          externalLut.value = null;
          lutData.value = null;
          lutVersion.value++;
        }
      }
      scheduleWmPreview();
      toast('success', t('preset.applied', { v: name }));
    } catch (err) {
      toast('error', t('msg.presetFail', { v: err instanceof Error ? err.message : String(err) }));
    }
  }

  // ---------- 调整复制 / 粘贴（跨图片，模块级暂存不持久化） ----------
  let copiedEdits: PresetColorParams | null = null;

  function copyEdits(): void {
    if (!hasImage.value) {
      toast('info', t('msg.openImageFirst'));
      return;
    }
    copiedEdits = pickPresetParams(params);
    toast('success', t('editCopy.copied'));
  }

  function pasteEdits(): void {
    if (!hasImage.value) {
      toast('info', t('msg.openImageFirst'));
      return;
    }
    if (!copiedEdits) {
      toast('info', t('editCopy.none'));
      return;
    }
    void applyPreset(t('editCopy.pastedName'), copiedEdits);
  }

  async function importUserLuts(): Promise<void> {
    const r = await window.api.lutLib.import();
    if (!r) return;
    userLuts.value = r.lib;
    if (r.imported[0]) await selectUserLut(r.imported[0].id);
  }

  async function renameUserLut(id: string, name: string): Promise<void> {
    userLuts.value = await window.api.lutLib.update(id, { name });
    if (externalLut.value?.path === USER_LUT_PREFIX + id) {
      externalLut.value = { ...externalLut.value, name };
    }
  }

  async function categorizeUserLut(id: string, category: string): Promise<void> {
    userLuts.value = await window.api.lutLib.update(id, { category });
  }

  async function removeUserLut(id: string): Promise<void> {
    userLuts.value = await window.api.lutLib.remove(id);
    if (params.lut.path === USER_LUT_PREFIX + id) removeLut();
  }

  /** 撤销/重做/打开工程后，按 params.lut 重新同步 LUT 数据 */
  async function syncLutFromParams(): Promise<void> {
    if (params.lut.isBuiltin && params.lut.id) {
      try {
        lutData.value = await lutManager.load(params.lut.id);
      } catch {
        toast('error', t('msg.lutBuiltinGone', { v: params.lut.id ?? '' }));
        lutData.value = null;
      }
    } else if (
      !params.lut.isBuiltin &&
      params.lut.path &&
      params.lut.path.startsWith(USER_LUT_PREFIX)
    ) {
      // 用户库 LUT：按 id 从持久化库读取
      const id = params.lut.path.slice(USER_LUT_PREFIX.length);
      try {
        const res = await window.api.lutLib.read(id);
        if (res) {
          externalLut.value = {
            name: res.record.name,
            path: params.lut.path,
            data: cubeToLutData(parseCube(res.text)),
          };
          lutData.value = externalLut.value.data;
        } else {
          lutData.value = null;
        }
      } catch {
        toast('error', t('msg.userLutLost', { v: id }));
        lutData.value = null;
      }
    } else if (!params.lut.isBuiltin && params.lut.path && externalLut.value?.path === params.lut.path) {
      lutData.value = externalLut.value.data;
    } else {
      lutData.value = null;
    }
    lutVersion.value++;
  }

  // ---------- 几何快捷操作 ----------
  function rotate90(direction: 1 | -1): void {
    mutate((p) => {
      p.geometry.rotation = (p.geometry.rotation + direction * 90 + 360) % 360;
    });
  }
  function toggleFlipH(): void {
    mutate((p) => {
      p.geometry.flipH = !p.geometry.flipH;
    });
  }
  function toggleFlipV(): void {
    mutate((p) => {
      p.geometry.flipV = !p.geometry.flipV;
    });
  }
  function setCrop(rect: { x: number; y: number; width: number; height: number }): void {
    mutate((p) => {
      p.geometry.x = rect.x;
      p.geometry.y = rect.y;
      p.geometry.width = rect.width;
      p.geometry.height = rect.height;
    });
  }
  function resetCrop(): void {
    mutate((p) => {
      p.geometry.x = 0;
      p.geometry.y = 0;
      p.geometry.width = 1;
      p.geometry.height = 1;
    });
  }
  function resetGeometryAll(): void {
    mutate((p) => {
      p.geometry = cloneParams(defaultEditParams).geometry;
    });
  }
  function resetAdjust(): void {
    mutate((p) => {
      p.adjust = cloneParams(defaultEditParams).adjust;
    });
    clearEnhanceSession();
    clearPromptSession();
  }

  const autoEnhancing = ref(false);
  const autoEnhanceApplied = ref(false);
  // 一键调色强度（0~1）：应用后仍可拖动滑条在同一撤销快照内微调，不额外压栈
  const autoEnhanceStrength = ref(1);
  // AI 一键优化当前风格模板（null=调色页中性「自动优化」，无风格叠加）
  const aiEnhanceTemplate = ref<AiEnhanceTemplateId | null>(null);
  const aiEnhanceTemplates = AI_ENHANCE_TEMPLATES;
  let autoEnhanceBefore: AdjustParams | null = null;
  let autoEnhanceFull: AutoAdjustments | null = null;
  // 一次增强会话内缓存直方图分析结果，切换模板时无需重复 GPU 抓取
  let enhanceAnalysis: AnalysisResult | null = null;

  function clearEnhanceSession(): void {
    autoEnhanceApplied.value = false;
    autoEnhanceBefore = null;
    autoEnhanceFull = null;
    enhanceAnalysis = null;
    aiEnhanceTemplate.value = null;
    autoEnhanceStrength.value = 1;
    rawConvertBefore = null;
  }

  // ---------- RAW 一键转档（影调：黑白场 + 参数化曲线） ----------
  /** 转档前的 adjust 快照：重复点击在同一快照内替换，不叠加、不多压栈 */
  let rawConvertBefore: AdjustParams | null = null;

  /**
   * 一键转档：直方图百分位定黑白场、曝光归位、四段分区归位。
   * 与「自动优化」的分工：那个是中性校正（能不动就不动），这个是转档（主动铺满色阶）。
   */
  async function applyRawToneConvert(): Promise<boolean> {
    if (!hasImage.value || autoEnhancing.value || !analyzeImageCapture) return false;
    autoEnhancing.value = true;
    try {
      const analysis = enhanceAnalysis ?? (await analyzeImageCapture());
      enhanceAnalysis = analysis;
      const { adjust, toneCurve } = computeRawToneConvert(analysis);
      const reuse = rawConvertBefore !== null;
      const before = rawConvertBefore ?? cloneParams(params).adjust;
      rawConvertBefore = before;
      if (reuse) {
        // 已在转档会话内：在同一撤销快照里替换结果（重复点击不会层层加码）
        params.adjust = blendAutoAdjustments(before, adjust, 1);
        params.toneCurve = toneCurve;
      } else {
        mutate((p) => {
          p.adjust = blendAutoAdjustments(before, adjust, 1);
          p.toneCurve = toneCurve;
        });
      }
      toast('success', t('raw.convertDone'));
      return true;
    } catch (err) {
      toast(
        'error',
        t('raw.convertFail', { v: err instanceof Error ? err.message : String(err) })
      );
      return false;
    } finally {
      autoEnhancing.value = false;
    }
  }

  /** 参数化曲线改值（scrub=true 时整段拖动只压一次撤销栈） */
  function mutateToneCurve(fn: (c: ToneCurveParams) => void, scrub = false): void {
    mutate((p) => fn(p.toneCurve), scrub);
  }

  /** 参数化曲线复位（启用状态与四个分区一起清零，边界保留） */
  function resetToneCurve(): void {
    mutate((p) => {
      const keep = { split1: p.toneCurve.split1, split2: p.toneCurve.split2, split3: p.toneCurve.split3 };
      p.toneCurve = { ...defaultToneCurve(), ...keep };
    });
    rawConvertBefore = null;
  }

  // ---------- 提示词风格（AI 一键优化 · 自然语言，纯本地规则） ----------
  const promptEnhanceActive = ref(false);
  const promptStrength = ref(1);
  const promptLabel = ref('');
  let promptBeforeAdjust: AdjustParams | null = null;
  let promptBeforeEffects: EffectsParams | null = null;
  let promptFullAdjust: AutoAdjustments | null = null;
  let promptFullEffects: PromptEffects | null = null;

  function clearPromptSession(): void {
    promptEnhanceActive.value = false;
    promptStrength.value = 1;
    promptLabel.value = '';
    promptBeforeAdjust = null;
    promptBeforeEffects = null;
    promptFullAdjust = null;
    promptFullEffects = null;
  }

  const clampField = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

  /** 按强度把提示词增量叠加到应用前快照（adjust + effects） */
  function renderPromptAt(strength: number): void {
    if (!promptBeforeAdjust || !promptBeforeEffects) return;
    const s = clampField(strength, 0, 1.5);
    params.adjust = blendAutoAdjustments(promptBeforeAdjust, promptFullAdjust ?? {}, s);
    params.effects.vignette = clampField(promptBeforeEffects.vignette + (promptFullEffects?.vignette ?? 0) * s, -1, 1);
    params.effects.grain = clampField(promptBeforeEffects.grain + (promptFullEffects?.grain ?? 0) * s, 0, 1);
  }

  /** 将区域描述映射到预定义区域 key */
  function mapRegionDescription(description: string): string | null {
    const lower = description.toLowerCase();
    const mappings: Record<string, string[]> = {
      sky: ['sky', '天空', 'cloud', '云'],
      face: ['face', '脸', '面部'],
      person: ['person', '人', '人物', 'body'],
      background: ['background', '背景', 'back'],
      subject: ['subject', '主体', 'center', '中心'],
      foreground: ['foreground', '前景', 'front'],
      building: ['building', '建筑', '教堂', '房子', 'church', 'house'],
    };
    for (const [key, keywords] of Object.entries(mappings)) {
      if (keywords.some(k => lower.includes(k))) return key;
    }
    return null;
  }

  /** 用自然语言生成风格，如「拍立得」「日系清新一点」「cyberpunk film」。 */
  /**
   * 把模型给的滤镜名匹配到内置 LUT。模型可能给 id（kodak-2383）、英文名（Kodak 2383）
   * 或中文名（经典黑白），做三级模糊匹配；匹配不到返回 null（下游提示用户手选）。
   */
  function matchBuiltinLut(query: string): BuiltinLutInfo | null {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const norm = (s: string) => s.toLowerCase().replace(/[\s\-_.]/g, '');
    const qn = norm(q);
    const byId = builtinLuts.find((l) => l.id.toLowerCase() === q);
    if (byId) return byId;
    const byName = builtinLuts.find((l) => norm(l.name) === qn);
    if (byName) return byName;
    // 双向包含："黑白" → "经典黑白"；"kodak 2383" → "kodak-2383"
    return (
      builtinLuts.find(
        (l) => norm(l.name).includes(qn) || qn.includes(norm(l.name)) || norm(l.id).includes(qn)
      ) ?? null
    );
  }

  /**
   * 执行确定性动作：几何 / 一键优化 / 滤镜 / 追色 / 水印 / 批量 / 导出 / 重置。
   * 抽成独立函数是为了让两条入口共用：
   *   ① LLM 计划里的 actions；
   *   ② 关键词直连（「加水印」「批量」不需要 LLM —— 实测把这两条写进 SYSTEM_PROMPT
   *      会把「降噪」的判断带偏，1.5B 的 prompt 余量已经用满了）。
   * labels 是给用户看的动作标签；applied 表示有没有真正落地（LUT 找不到时只提示不落地）。
   */
  async function runEditActions(
    actions: Array<{ action: string; value?: string; strength?: number; size?: number }>
  ): Promise<{ labels: string[]; applied: boolean }> {
    const labels: string[] = [];
    let applied = false;
    for (const a of actions) {
      switch (a.action) {
        case 'rotate': {
          const deg = Number(a.value ?? '90');
          if (deg === 180) {
            rotate90(1);
            rotate90(1);
            labels.push('旋转 180°');
          } else if (deg === 270) {
            rotate90(-1);
            labels.push('逆时针旋转 90°');
          } else {
            rotate90(1);
            labels.push('顺时针旋转 90°');
          }
          applied = true;
          break;
        }
        case 'flip': {
          if (a.value === 'v') {
            toggleFlipV();
            labels.push('垂直翻转');
          } else if (a.value === 'both') {
            toggleFlipH();
            toggleFlipV();
            labels.push('水平+垂直翻转');
          } else {
            toggleFlipH();
            labels.push('水平翻转');
          }
          applied = true;
          break;
        }
        case 'crop': {
          if (a.value === 'free') {
            setCropAspect(null);
            labels.push('裁剪比例：自由');
          } else {
            const m = (a.value ?? '').match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
            const ratio = m ? Number(m[1]) / Number(m[2]) : NaN;
            if (Number.isFinite(ratio) && ratio > 0) {
              setCropAspect(ratio);
              labels.push(`裁剪比例 ${a.value}（请在画布上确认）`);
            }
          }
          applied = true;
          break;
        }
        case 'enhance': {
          const tpl = a.value ?? 'auto';
          const ok =
            tpl === 'auto'
              ? await applyAutoEnhance()
              : await applyAiEnhance(tpl as AiEnhanceTemplateId);
          if (ok) {
            if (typeof a.strength === 'number' && a.strength < 1) {
              setAutoEnhanceStrength(a.strength);
            }
            labels.push(tpl === 'auto' ? '一键优化' : `一键优化（${tpl}）`);
            applied = true;
          }
          break;
        }
        case 'lut': {
          const hit = matchBuiltinLut(a.value ?? '');
          if (hit) {
            await selectBuiltin(hit.id);
            if (typeof a.strength === 'number' && a.strength < 1) setLutStrength(a.strength);
            labels.push(`滤镜：${hit.name}`);
            applied = true;
          } else {
            labels.push(`滤镜「${a.value}」未找到，请在滤镜面板选择`);
          }
          break;
        }
        case 'color-match': {
          // 需要用户在弹窗里挑参考图，这里只负责把流程打开
          await pickMatchReference();
          if (typeof a.strength === 'number') setMatchStrength(a.strength);
          labels.push('追色（请在弹窗里选参考图）');
          applied = true;
          break;
        }
        case 'watermark': {
          // 切到水印面板，再打开 camera-watermark 工作室（文案/样式在里面配）
          window.dispatchEvent(new CustomEvent('lumedit:tab', { detail: 'watermark' }));
          await openCwmStudio();
          labels.push('加水印（请在工作室里配置）');
          applied = true;
          break;
        }
        case 'batch': {
          // 切到批量面板并拉起文件选择；输出目录与开始由用户在面板里确认
          window.dispatchEvent(new CustomEvent('lumedit:tab', { detail: 'batch' }));
          const { useBatchStore } = await import('./batch');
          await useBatchStore().addBatchFiles();
          labels.push('批量处理（请选择文件）');
          applied = true;
          break;
        }
        case 'export': {
          exportOptions.format = (a.value ?? 'jpeg') as ExportFormat;
          if (typeof a.size === 'number') {
            const le = Math.max(meta.value?.origWidth ?? 0, meta.value?.origHeight ?? 0);
            if (le > 0) exportOptions.scale = Math.min(1, a.size / le);
          }
          await exportCurrent();
          labels.push(`导出 ${a.value ?? 'jpeg'}`);
          applied = true;
          break;
        }
        case 'reset': {
          const scope = a.value ?? 'all';
          if (scope === 'geometry') {
            resetGeometryAll();
            labels.push('重置几何');
          } else if (scope === 'adjust') {
            resetAdjust();
            labels.push('重置影调');
          } else if (scope === 'color') {
            resetColorAll();
            labels.push('重置色彩');
          } else {
            resetGeometryAll();
            resetAdjust();
            resetColorAll();
            resetPromptStyle();
            removeLut();
            clearWatermark();
            labels.push('重置全部');
          }
          applied = true;
          break;
        }
      }
    }
    return { labels, applied };
  }

  async function applyPromptStyle(text: string): Promise<boolean> {
    if (!hasImage.value) {
      toast('info', t('msg.openImageFirst'));
      return false;
    }

    // 「加水印 / 批量」这类纯 UI 动作：关键词直连，不跑 LLM（省十几秒，也更可靠）
    const uiAction = matchUiAction(text);
    if (uiAction) {
      const r = await runEditActions([{ action: uiAction }]);
      if (r.applied) {
        toast('success', r.labels.join('、'));
        return true;
      }
    }

    let result = parseStylePrompt(text);

    // 语义向量匹配可用时先走 AI，失败再回退到规则引擎
    if (canUseInternal('style-embed') && window.api?.styleMatch) {
      try {
        const aiMatch = await window.api.styleMatch(text);
        if (aiMatch) {
          // 用 AI 匹配的结果覆盖规则引擎的结果
          const aiResult = parseStylePrompt(aiMatch.label);
          if (aiResult.matched.length > 0) {
            result = aiResult;
            result.label = `${aiMatch.label}（AI）`;
          }
        }
      } catch (err) {
        // AI 匹配失败，静默回退到规则引擎
        console.warn('[applyPromptStyle] AI match failed, using rule-based:', err);
      }
    }

    // 检测是否为复杂指令（包含区域调整）；语义能力不可用时直接走规则引擎
    if (canUseInternal('style-embed') && window.api?.isComplexInstruction) {
      try {
        const isComplex = await window.api.isComplexInstruction(text);
        if (isComplex) {
          // 解析编辑计划
          const plan = await window.api.parseEditPlan(text);
          if (plan && plan.regionalAdjusts.length > 0) {
            // 为每个区域创建蒙版调整
            for (const regional of plan.regionalAdjusts) {
              const region = regional.region;
              const adjustments = regional.adjustments;

              // 取全部可调字段并 clamp（曝光 ±2EV，其余 ±1；饱和度下限 -0.95 保证可求逆）
              // 优先用真检测模型定位区域；拿不到才回退几何近似
              const regionMaskKey = await resolveRegionMask(region.key);
              // 创建 AI 蒙版
              const aiSource = regionMaskKey ?? `region:${region.key}`;
              const gradId = addAiGradation(aiSource, {
                exposure: pickAdjValue(adjustments, 'exposure', -2, 2),
                temperature: pickAdjValue(adjustments, 'temperature', -1, 1),
                tint: pickAdjValue(adjustments, 'tint', -1, 1),
                saturation: pickAdjValue(adjustments, 'saturation', -0.95, 1),
                contrast: pickAdjValue(adjustments, 'contrast', -0.95, 1),
              });

              if (gradId) {
                // 根据区域类型设置蒙版形状
                const grad = params.gradations.find(g => g.id === gradId);
                if (grad) {
                  if (regionMaskKey) {
                    // 真检测蒙版已就位：保持 type='ai'，不要用几何形状覆盖
                    grad.enabled = true;
                  } else {
                    // 设置蒙版坐标（归一化 0-1）
                    switch (region.key) {
                      case 'sky':
                        // 天空：从上到下的线性渐变
                        grad.type = 'linear';
                        grad.x1 = 0; grad.y1 = 0;
                        grad.x2 = 0; grad.y2 = 0.5;
                        break;
                      case 'foreground':
                        // 前景：从下到上的线性渐变
                        grad.type = 'linear';
                        grad.x1 = 0; grad.y1 = 1;
                        grad.x2 = 0; grad.y2 = 0.5;
                        break;
                      case 'face':
                      case 'person':
                        // 人脸/人物：中心径向渐变
                        grad.type = 'radial';
                        grad.x1 = 0.5; grad.y1 = region.key === 'face' ? 0.35 : 0.5;
                        grad.x2 = 0.3; grad.y2 = 0.3;
                        break;
                      case 'background':
                        // 背景：边缘径向渐变（交换中心/边缘坐标实现反转）
                        grad.type = 'radial';
                        grad.x1 = 0.5; grad.y1 = 0.5;
                        grad.x2 = 0.3; grad.y2 = 0.3;
                        break;
                      default:
                        // 主体：中心径向渐变
                        grad.type = 'radial';
                        grad.x1 = 0.5; grad.y1 = 0.45;
                        grad.x2 = 0.4; grad.y2 = 0.4;
                    }
                    grad.enabled = true;
                  }
                }
              }
            }

            // 如果有全局风格，也应用
            if (plan.globalStyle) {
              const styleResult = parseStylePrompt(plan.globalStyle);
              if (styleResult.matched.length > 0) {
                // 应用全局风格到 adjust
                Object.assign(params.adjust, styleResult.adjust);
              }
            }

            const regionNames = plan.regionalAdjusts.map(r => r.region.label).join('+');
            const styleName = plan.globalStyle ? ` + ${plan.globalStyle}` : '';
            toast('success', `AI 修图：${regionNames}${styleName}`);
            return true;
          }
        }
      } catch (err) {
        console.warn('[applyPromptStyle] Complex instruction failed:', err);
      }
    }

    // AI 档：尝试用 LLM 理解任意指令（优先于规则引擎）
    if (canUseInternal('llm') && window.api?.llmParseEditInstruction) {
      try {
        const llmPlan = await window.api.llmParseEditInstruction(text);
        const hasOps = !!(llmPlan?.ops && llmPlan.ops.length > 0);
        const hasActions = !!(llmPlan?.actions && llmPlan.actions.length > 0);
        if (
          llmPlan &&
          (llmPlan.globalStyle ||
            (llmPlan.regions && llmPlan.regions.length > 0) ||
            hasOps ||
            hasActions)
        ) {
          // LLM 返回了有效的编辑计划
          let applied = false;

          // 处理全局风格
          if (llmPlan.globalStyle && Object.keys(llmPlan.globalStyle).length > 0) {
            const styleText = Object.values(llmPlan.globalStyle).join(' ');
            const styleResult = parseStylePrompt(styleText);
            if (styleResult.matched.length > 0) {
              result = styleResult;
              result.label = `${styleText}（LLM）`;
              applied = true;
            }
          }

          // 处理区域调整
          if (llmPlan.regions && llmPlan.regions.length > 0) {
            for (const region of llmPlan.regions) {
              const regionKey = mapRegionDescription(region.description);
              if (regionKey) {
                const adjustments = Object.entries(region.adjustments).map(([field, value]) => ({
                  field,
                  value: parseFloat(value) || 0,
                }));
                // 优先用真检测模型定位区域；拿不到才回退几何近似
                const regionMaskKey = await resolveRegionMask(regionKey);
                const aiSource = regionMaskKey ?? `region:${regionKey}`;
                const gradId = addAiGradation(aiSource, {
                  exposure: pickAdjValue(adjustments, 'exposure', -2, 2),
                  temperature: pickAdjValue(adjustments, 'temperature', -1, 1),
                  tint: pickAdjValue(adjustments, 'tint', -1, 1),
                  saturation: pickAdjValue(adjustments, 'saturation', -0.95, 1),
                  contrast: pickAdjValue(adjustments, 'contrast', -0.95, 1),
                });

                if (gradId) {
                  const grad = params.gradations.find(g => g.id === gradId);
                  if (grad) {
                    if (regionMaskKey) {
                      // 真检测蒙版已就位：保持 type='ai'，不要用几何形状覆盖
                      grad.enabled = true;
                    } else {
                      // 根据区域类型设置蒙版
                      if (regionKey === 'sky') {
                        grad.type = 'linear';
                        grad.x1 = 0; grad.y1 = 0;
                        grad.x2 = 0; grad.y2 = 0.5;
                      } else if (regionKey === 'foreground') {
                        grad.type = 'linear';
                        grad.x1 = 0; grad.y1 = 1;
                        grad.x2 = 0; grad.y2 = 0.5;
                      } else if (regionKey === 'building') {
                        // 建筑：中心径向渐变
                        grad.type = 'radial';
                        grad.x1 = 0.5; grad.y1 = 0.5;
                        grad.x2 = 0.4; grad.y2 = 0.4;
                      } else {
                        grad.type = 'radial';
                        grad.x1 = 0.5; grad.y1 = 0.5;
                        grad.x2 = 0.3; grad.y2 = 0.3;
                      }
                      grad.enabled = true;
                    }
                    applied = true;
                  }
                }
              }
            }
          }

          // ---- AI 功能（ops）：对整张图跑模型，与区域调色互不冲突 ----
          const opLabels: string[] = [];
          if (llmPlan.ops && llmPlan.ops.length > 0) {
            const aiEdit = useAiEditStore();
            for (const o of llmPlan.ops) {
              // strength 过小视为没指定，交给各功能的默认值
              const st =
                typeof o.strength === 'number' && o.strength >= 0.2 ? o.strength : undefined;
              if (o.op === 'inpaint') {
                // 移除要知道「移除哪里」，纯文本给不出位置——切到移除工具，由用户涂抹
                await aiEdit.startInpaint();
                opLabels.push('移除（请在图上涂抹要移除的部分）');
              } else if (o.op === 'portrait-matting') {
                // 换背景（指定颜色 / 自定义图片）尚未实现，已从指令中摘除。
                // 这里只做抠图本身：不传 background，与 AI 面板手动开关一致（背景虚化）。
                // 即使模型仍吐出 "background"，也被忽略，不会崩。
                await aiEdit.togglePixel('portrait-matting', true, st);
                opLabels.push('抠图');
              } else if (o.op === 'denoise' || o.op === 'super-res' || o.op === 'sharpen') {
                await aiEdit.togglePixel(o.op, true, st);
                opLabels.push(
                  o.op === 'denoise' ? '降噪' : o.op === 'super-res' ? '画质增强' : '锐化'
                );
              }
            }
            if (opLabels.length > 0) applied = true;
          }

          // ---- 确定性动作（actions）：几何 / 一键优化 / 滤镜 / 追色 / 水印 / 批量 / 导出 / 重置 ----
          const actionResult = llmPlan.actions && llmPlan.actions.length > 0
            ? await runEditActions(llmPlan.actions)
            : { labels: [], applied: false };
          const actionLabels = actionResult.labels;
          if (actionResult.applied) applied = true;

          // 标签合并区域与功能，别互相覆盖
          const labelParts: string[] = [];
          if (llmPlan.regions && llmPlan.regions.length > 0) {
            labelParts.push(llmPlan.regions.map((r) => r.description).join('+'));
          }
          if (opLabels.length > 0) labelParts.push(opLabels.join('、'));
          if (actionLabels.length > 0) labelParts.push(actionLabels.join('、'));
          if (labelParts.length > 0) {
            const detail = `LLM 修图：${labelParts.join(' + ')}`;
            result.label = result.label ? `${result.label} + ${detail}` : detail;
          }

          if (applied) {
            toast('success', result.label || 'LLM 修图完成');
            return true;
          }
        }
      } catch (err) {
        console.warn('[applyPromptStyle] LLM failed:', err);
      }
    }

    if (result.matched.length === 0) {
      toast('info', t('ai.promptNoMatch'));
      return false;
    }
    const reuse = promptEnhanceActive.value && !!promptBeforeAdjust && !!promptBeforeEffects;
    if (!reuse) {
      promptBeforeAdjust = { ...params.adjust };
      promptBeforeEffects = { ...params.effects };
      saveSnapshot();
    }
    // 若固定模板会话仍激活：其效果已并入参数，清模板会话状态，由提示词会话接管
    if (autoEnhanceApplied.value) {
      autoEnhanceApplied.value = false;
      aiEnhanceTemplate.value = null;
      autoEnhanceBefore = null;
      autoEnhanceFull = null;
      enhanceAnalysis = null;
    }
    promptFullAdjust = result.adjust;
    promptFullEffects = result.effects;
    promptLabel.value = result.label;
    promptStrength.value = 1;
    renderPromptAt(1);
    promptEnhanceActive.value = true;
    toast('success', t('ai.promptApplied', { v: result.label }));
    return true;
  }

  /** 调整提示词风格强度（0=回到应用前） */
  function setPromptStrength(v: number): void {
    if (!promptEnhanceActive.value) return;
    promptStrength.value = clampField(v, 0, 1.5);
    renderPromptAt(promptStrength.value);
  }

  /** 移除提示词风格，还原应用前 adjust / effects（压一次栈） */
  function resetPromptStyle(): void {
    if (!promptBeforeAdjust || !promptBeforeEffects) {
      clearPromptSession();
      return;
    }
    saveSnapshot();
    params.adjust = { ...promptBeforeAdjust };
    params.effects = { ...promptBeforeEffects };
    clearPromptSession();
  }

  /**
   * 一键增强统一入口。
   * @param full 全强度增量（中性校正 或 中性+风格模板）
   * @param templateId 风格模板 id（中性传 null）
   * @param reuseSession true=已在增强会话内切换模板：复用应用前快照、不压栈（替换风格）
   */
  async function commitEnhance(
    full: AutoAdjustments,
    templateId: AiEnhanceTemplateId | null,
    reuseSession: boolean
  ): Promise<void> {
    const before = reuseSession && autoEnhanceBefore
      ? autoEnhanceBefore
      : cloneParams(params).adjust;
    autoEnhanceBefore = before;
    autoEnhanceFull = full;
    aiEnhanceTemplate.value = templateId;
    autoEnhanceStrength.value = 1;
    if (reuseSession) {
      // 切换风格：在同一撤销快照内直接替换，不新增历史步
      params.adjust = blendAutoAdjustments(before, full, 1);
    } else {
      // 压一次栈；强度滑条 / 切模板在该快照内改写，不重复压栈
      mutate((p) => {
        p.adjust = blendAutoAdjustments(before, full, 1);
      });
    }
    autoEnhanceApplied.value = true;
  }

  /** 调色页「自动优化」：纯中性校正（曝光/黑白场/白平衡），无风格化。 */
  async function applyAutoEnhance(): Promise<boolean> {
    if (!hasImage.value || autoEnhancing.value || !analyzeImageCapture) {
      return false;
    }
    autoEnhancing.value = true;
    try {
      const analysis = enhanceAnalysis ?? (await analyzeImageCapture());
      enhanceAnalysis = analysis;
      const full = computeAutoAdjustments(analysis, 1);
      // 中性入口：若此前是某个 AI 风格模板，视为新会话（压栈），模板高亮清空
      await commitEnhance(full, null, false);
      toast('success', t('msg.autoEnhanceDone'));
      return true;
    } catch (err) {
      toast('error', t('msg.autoEnhanceFail', { v: err instanceof Error ? err.message : String(err) }));
      return false;
    } finally {
      autoEnhancing.value = false;
    }
  }

  /** AI 面板「一键优化」：中性校正 + 所选风格模板；首次压栈，之后切模板只替换不叠加。 */
  async function applyAiEnhance(templateId: AiEnhanceTemplateId): Promise<boolean> {
    if (!hasImage.value || autoEnhancing.value || !analyzeImageCapture) {
      return false;
    }
    // 已在一次增强会话内（有应用前快照与分析结果）：切换模板，复用、不压栈
    const reuse = autoEnhanceApplied.value && !!autoEnhanceBefore && !!enhanceAnalysis;
    if (reuse && enhanceAnalysis) {
      const full = computeAiEnhance(enhanceAnalysis, templateId);
      await commitEnhance(full, templateId, true);
      return true;
    }
    autoEnhancing.value = true;
    try {
      const analysis = await analyzeImageCapture();
      enhanceAnalysis = analysis;
      const full = computeAiEnhance(analysis, templateId);
      await commitEnhance(full, templateId, false);
      toast('success', t('msg.autoEnhanceDone'));
      return true;
    } catch (err) {
      toast('error', t('msg.autoEnhanceFail', { v: err instanceof Error ? err.message : String(err) }));
      return false;
    } finally {
      autoEnhancing.value = false;
    }
  }

  /** 在已应用一键调色后调整强度：基于应用前快照与全量增量重算（0=回到应用前）。 */
  function setAutoEnhanceStrength(v: number): void {
    if (!autoEnhanceBefore || !autoEnhanceFull) return;
    const strength = Math.min(1.5, Math.max(0, v));
    autoEnhanceStrength.value = strength;
    params.adjust = blendAutoAdjustments(autoEnhanceBefore, autoEnhanceFull, strength);
  }
  /** 重置全部调色分组（影调 / 曲线 / HSL / 分级 / 局部 / 限定器 / Soft Clip / 效果），不动几何与 LUT */
  function resetColorAll(): void {
    mutate((p) => {
      const d = cloneParams(defaultEditParams);
      p.adjust = d.adjust;
      p.curve = d.curve;
      p.toneCurve = d.toneCurve;
      p.hsl = d.hsl;
      p.colorGrade = d.colorGrade;
      p.logWheels = d.logWheels;
      p.effects = d.effects;
      p.gradation = d.gradation;
      p.gradations = d.gradations;
      p.qualifier = d.qualifier;
      p.tonemap = d.tonemap;
      p.colorPad = d.colorPad;
      p.photoFilter = d.photoFilter;
      p.levels = d.levels;
      p.channelMixer = d.channelMixer;
      p.selectiveColor = d.selectiveColor;
      p.softProof = d.softProof;
      selectedGradId.value = null;
    });
    clearEnhanceSession();
    clearPromptSession();
  }

  /** 软打样（预览专用，不进导出）：开关 / 目标空间 / 色域警告 */
  function setSoftProof(patch: Partial<SoftProofParams>): void {
    mutate((p) => {
      p.softProof = { ...(p.softProof ?? defaultEditParams.softProof), ...patch };
    });
  }

  // ---------- 多局部蒙版（v0.4.0） ----------
  const selectedGradId = ref<string | null>(null);
  function addGradation(type: GradationType = 'linear'): void {
    if (params.gradations.length >= MAX_GRADATIONS) {
      toast('info', t('gradation.maxReached'));
      return;
    }
    const item = createGradation(type);
    mutate((p) => {
      p.gradations.push(item);
    });
    selectedGradId.value = item.id;
  }
  /**
   * AI 蒙版：把一次分割结果（aiSource key）作为新的局部蒙版层压入撤销栈，返回其 id。
   * @param adj 会话内选定的选区调整量（曝光/色温/色调），缺省给一个轻微可见的曝光。
   */
  function addAiGradation(
    aiSource: string,
    adj?: {
      exposure?: number;
      temperature?: number;
      tint?: number;
      saturation?: number;
      contrast?: number;
    }
  ): string | null {
    if (params.gradations.length >= MAX_GRADATIONS) {
      toast('info', t('gradation.maxReached'));
      return null;
    }
    const item = createGradation('ai');
    item.aiSource = aiSource;
    // 应用后选区立刻有反馈（用户可在局部面板继续微调/压暗）
    item.exposure = adj?.exposure ?? 0.35;
    item.temperature = adj?.temperature ?? 0;
    item.tint = adj?.tint ?? 0;
    item.saturation = adj?.saturation ?? 0;
    item.contrast = adj?.contrast ?? 0;
    mutate((p) => {
      p.gradations.push(item);
    });
    selectedGradId.value = item.id;
    return item.id;
  }
  /** RAW 全分辨率解码进度（独立 utilityProcess，不阻塞 UI） */
  const rawBusy = ref(false);
  const rawProgress = ref(0);
  const rawPhase = ref('');
  /**
   * 上一次全分辨率解码的失败原因（成功或重新开始时清空）。
   *
   * 为什么要有它：以前失败只发一个一闪而过的 toast，用户盯着面板点「载入全分辨率原片」
   * 却什么都没变，就成了「点了没反应」。toast 容易错过，而这里是**停在面板里的持久提示**，
   * 失败原因（LibRaw 不支持该机型 / 解码超时 / 文件不存在…）直接摆在按钮下面。
   */
  const rawError = ref<string | null>(null);
  if (typeof window !== 'undefined' && window.api?.onRawProgress) {
    window.api.onRawProgress((v) => {
      rawPhase.value = v.phase;
      rawProgress.value = v.ratio;
    });
  }
  /**
   * 打开 RAW 时是否自动载入全分辨率原片（后台解拜耳）。
   * 默认开启：只有真解码才能拿到传感器全部细节，放大查看才有意义。
   */
  const AUTO_RAW_KEY = 'lumedit.autoRawFull';
  const autoRawFull = ref(true);
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(AUTO_RAW_KEY) : null;
    if (saved !== null) autoRawFull.value = saved !== '0';
  } catch {
    /* localStorage 不可用时沿用默认 */
  }
  function setAutoRawFull(v: boolean): void {
    autoRawFull.value = v;
    try {
      localStorage.setItem(AUTO_RAW_KEY, v ? '1' : '0');
    } catch {
      /* 忽略写入失败 */
    }
  }
  /** 一键 AI 蒙版（depth 深度 / subject 主体）：主进程 DirectML 分割 → 作为局部蒙版层 */
  const aiMaskBusy = ref(false);

  /**
   * 跑一次原生分割，返回可直接作为 gradation.aiSource 的蒙版 key。
   * invert=true 时把蒙版反相（例如「背景」= 主体的补集）。
   * 结果按 feature 缓存，同一条指令里多个区域只推理一次；换图/换指令时由调用方清空。
   */
  const aiMaskKeyCache = new Map<string, string>();
  function resetAiMaskKeyCache(): void {
    aiMaskKeyCache.clear();
  }
  async function computeAiMaskKey(
    feature: 'depth' | 'subject',
    invert = false
  ): Promise<string | null> {
    // 缓存键含当前图像路径：换图后不会复用上一张的蒙版
    const cacheKey = `${imagePath.value ?? ''}|${invert ? `${feature}:inv` : feature}`;
    const cached = aiMaskKeyCache.get(cacheKey);
    if (cached) return cached;
    const dataUrl = captureAiInputDataUrl(1280);
    if (!dataUrl) return null;
    const r = await runNativeMask(feature, dataUrl);
    let bytes: Uint8ClampedArray = r.mask;
    if (invert) {
      const inv = new Uint8ClampedArray(bytes.length);
      for (let i = 0; i < bytes.length; i++) inv[i] = 255 - bytes[i];
      bytes = inv;
    }
    const key = putAiMask(bytes);
    aiMaskKeyCache.set(cacheKey, key);
    return key;
  }

  /**
   * 区域关键字 → 真检测蒙版 key。
   * 能用原生分割模型的区域（人像/主体/背景/前景）就跑真检测；
   * 取不到（basic 档、无图、推理失败、该区域无对应模型）一律返回 null，
   * 由调用方回退到几何近似，保证功能永远可用。
   */
  async function resolveRegionMask(regionKey: string): Promise<string | null> {
    const spec = REGION_MASK_FEATURE[regionKey];
    if (!spec || !canUse(spec.feature)) return null;
    try {
      return await computeAiMaskKey(spec.feature, spec.invert === true);
    } catch (err) {
      console.warn('[resolveRegionMask] 区域检测失败，回退几何近似:', err);
      return null;
    }
  }

  async function generateMaskByAi(feature: 'depth' | 'subject'): Promise<void> {
    if (aiMaskBusy.value) return;
    const dataUrl = captureAiInputDataUrl(1280);
    if (!dataUrl) {
      toast('info', t('ai.noImage'));
      return;
    }
    aiMaskBusy.value = true;
    try {
      const r = await runNativeMask(feature, dataUrl);
      const key = putAiMask(r.mask);
      const id = addAiGradation(key, { exposure: 0.3 });
      if (id) {
        toast('success', t('ai.maskApplied'));
        window.dispatchEvent(new CustomEvent('lumedit:gradation-applied', { detail: { id } }));
      }
    } catch (err) {
      toast('error', t('ai.runFailed', { v: err instanceof Error ? err.message : String(err) }));
    } finally {
      aiMaskBusy.value = false;
    }
  }
  /** AI 重照明：跑深度模型 → 深度存为 mask → 启用 relight */
  const relightBusy = ref(false);
  async function startRelight(): Promise<void> {
    if (relightBusy.value) return;
    const dataUrl = captureAiInputDataUrl(1280);
    if (!dataUrl) {
      toast('info', t('ai.noImage'));
      return;
    }
    relightBusy.value = true;
    try {
      const r = await runNativeMask('depth', dataUrl);
      const depthKey = putAiMask(r.mask);
      mutate((pp) => {
        pp.relight.depthSource = depthKey;
        pp.relight.enabled = true;
      });
      toast('success', t('relight.ready'));
    } catch (err) {
      toast('error', t('ai.runFailed', { v: err instanceof Error ? err.message : String(err) }));
    } finally {
      relightBusy.value = false;
    }
  }
  function setRelightField(key: Exclude<keyof RelightParams, 'enabled' | 'depthSource'>, value: number): void {
    mutate((pp) => {
      (pp.relight as unknown as Record<string, number>)[key] = value;
    });
  }
  function setRelightEnabled(v: boolean): void {
    mutate((pp) => {
      pp.relight.enabled = v;
    });
  }
  /** AI 人脸精修：跑人脸解析 → label map → 启用 faceRefine */
  const faceRefineBusy = ref(false);
  /** 上次人脸解析的检测质量（仅 UI 提示，不进撤销栈/工程文件） */
  const faceDetectInfo = ref<NativeSegmentationResult['face'] | null>(null);
  async function startFaceRefine(): Promise<void> {
    if (faceRefineBusy.value) return;
    const dataUrl = captureAiInputDataUrl(1280);
    if (!dataUrl) {
      toast('info', t('ai.noImage'));
      return;
    }
    faceRefineBusy.value = true;
    try {
      const r = await runNativeMask('face-parsing', dataUrl);
      const faceKey = putAiMask(r.mask);
      const info = r.face ?? null;
      faceDetectInfo.value = info;
      mutate((pp) => {
        pp.faceRefine.faceSource = faceKey;
        pp.faceRefine.faceRect = info?.rect;
        pp.faceRefine.landmarks = info?.landmarks;
        pp.faceRefine.enabled = true;
      });
      // 人脸解析在实拍人像上会静默退化：画面里没有脸、或脸太小导致五官类为零时，
      // 用户只会看到"已完成"，然后觉得滑块没反应。这里把置信度显式回传。
      if (!info || info.face < 0.01) {
        toast('info', t('faceRefine.noFace'));
      } else if (info.detector === 'none') {
        // 检测器没定位到人脸 → 退回整帧解析，五官标签稀疏，滑块效果会明显变弱
        toast('info', t('faceRefine.noLocate'));
      } else if (info.fine < 0.002) {
        toast('info', t('faceRefine.lowDetail'));
      } else {
        toast('success', t('faceRefine.ready'));
      }
    } catch (err) {
      toast('error', t('ai.runFailed', { v: err instanceof Error ? err.message : String(err) }));
    } finally {
      faceRefineBusy.value = false;
    }
  }
  function setFaceRefineField(
    key: Exclude<keyof FaceRefineParams, 'enabled' | 'faceSource' | 'faceRect' | 'landmarks'>,
    value: number
  ): void {
    mutate((pp) => {
      (pp.faceRefine as unknown as Record<string, number>)[key] = value;
    });
  }
  function setFaceRefineEnabled(v: boolean): void {
    mutate((pp) => {
      pp.faceRefine.enabled = v;
    });
  }

  // ---------- 液化 / 身形塑形 ----------
  // 工具参数（笔刷/强度/模式）是纯 UI 状态，不进撤销栈；只有笔画进。
  // 笔刷大小是文档像素「直径」，对齐 Photoshop Liquify 的 Brush Size（1..15000，默认 100）。
  const liquifyActive = ref(false);
  const liquifyTool = ref<LiquifyMode>('push');
  const liquifyBrushSize = ref(100);
  const liquifyDensity = ref(50);
  const liquifyStrength = ref(0.6);

  function setLiquifyTool(mode: LiquifyMode): void {
    liquifyTool.value = mode;
  }
  function setLiquifyBrushSize(v: number): void {
    liquifyBrushSize.value = v;
  }
  function setLiquifyDensity(v: number): void {
    liquifyDensity.value = v;
  }
  function setLiquifyStrength(v: number): void {
    liquifyStrength.value = v;
  }
  function setLiquifyEnabled(v: boolean): void {
    mutate((pp) => {
      pp.liquify.enabled = v;
    });
  }
  function setLiquifyAmount(v: number): void {
    mutate((pp) => {
      pp.liquify.amount = v;
    });
  }
  /** 进入/退出液化绘制模式（画布上拖动即绘制笔画） */
  function toggleLiquifyActive(): void {
    if (!hasImage.value) return;
    liquifyActive.value = !liquifyActive.value;
  }
  /** 开始一笔：入撤销栈，后续续点不压栈（与画笔蒙版同一模式） */
  function liquifyBeginStroke(x: number, y: number): void {
    mutate((pp) => {
      pp.liquify.enabled = true;
      pp.liquify.strokes.push({
        mode: liquifyTool.value,
        points: [x, y],
        size: liquifyBrushSize.value,
        density: liquifyDensity.value,
        strength: liquifyStrength.value,
      });
    }, true);
  }
  /** 笔画续点：距离抽稀后追加（scrub 模式，不压栈） */
  function liquifyAddPoint(x: number, y: number): void {
    const sts = params.liquify.strokes;
    if (!sts.length) return;
    const st = sts[sts.length - 1];
    const n = st.points.length;
    if (n < 2) return;
    const lx = st.points[n - 2];
    const ly = st.points[n - 1];
    if (Math.hypot(x - lx, y - ly) < 0.006) return;
    st.points.push(x, y);
  }
  function liquifyEndStroke(): void {
    endScrub();
  }
  function undoLiquifyStroke(): void {
    mutate((pp) => {
      pp.liquify.strokes.pop();
    });
  }
  function clearLiquify(): void {
    mutate((pp) => {
      pp.liquify.strokes = [];
    });
  }

  // ---------- 修饰：仿制图章 / 污点修复 ----------
  // 与液化同范式：工具参数是纯 UI 状态（不进撤销栈），只有笔画进。
  const retouchActive = ref(false);
  const retouchKind = ref<RetouchKind>('clone');
  const retouchRadius = ref(0.02);
  const retouchHardness = ref(0.4);
  const retouchOpacity = ref(1);
  /** 仿制图章取样点（Alt+点击设置），UI 状态，不进工程 */
  const retouchAnchor = ref<{ x: number; y: number } | null>(null);

  /** 污点修复固定用软边：硬边会在回填处留下可见接缝 */
  const HEAL_HARDNESS = 0.25;

  function setRetouchKind(v: RetouchKind): void {
    retouchKind.value = v;
  }
  function setRetouchRadius(v: number): void {
    retouchRadius.value = v;
  }
  function setRetouchHardness(v: number): void {
    retouchHardness.value = v;
  }
  function setRetouchOpacity(v: number): void {
    retouchOpacity.value = v;
  }
  function setRetouchEnabled(v: boolean): void {
    mutate((pp) => {
      pp.retouch.enabled = v;
    });
  }
  function toggleRetouchActive(): void {
    if (!hasImage.value) return;
    retouchActive.value = !retouchActive.value;
    if (!retouchActive.value) retouchAnchor.value = null;
    // 两个都是「画布上按住拖动」的模式，同时开着只会互相抢事件
    if (retouchActive.value) liquifyActive.value = false;
  }
  function setRetouchAnchor(x: number, y: number): void {
    retouchAnchor.value = { x, y };
  }
  function clearRetouchAnchor(): void {
    retouchAnchor.value = null;
  }
  /** 开始一笔：入撤销栈，后续续点不压栈（与液化同一模式） */
  function retouchBeginStroke(x: number, y: number): void {
    if (params.retouch.strokes.length >= MAX_RETOUCH_STROKES) {
      toast('info', t('retouch.maxReached'));
      return;
    }
    const a = retouchAnchor.value;
    const heal = retouchKind.value === 'heal';
    mutate((pp) => {
      pp.retouch.enabled = true;
      pp.retouch.strokes.push({
        kind: retouchKind.value,
        points: [x, y],
        radius: retouchRadius.value,
        hardness: heal ? HEAL_HARDNESS : retouchHardness.value,
        opacity: retouchOpacity.value,
        // 取样偏移在落笔瞬间固定：整笔保持同一相对位移
        dx: heal || !a ? 0 : a.x - x,
        dy: heal || !a ? 0 : a.y - y,
      });
    }, true);
  }
  /** 笔画续点：距离抽稀后追加（scrub 模式，不压栈） */
  function retouchAddPoint(x: number, y: number): void {
    const sts = params.retouch.strokes;
    if (!sts.length) return;
    const st = sts[sts.length - 1];
    const n = st.points.length;
    if (n < 2) return;
    const lx = st.points[n - 2];
    const ly = st.points[n - 1];
    if (Math.hypot(x - lx, y - ly) < 0.004) return;
    st.points.push(x, y);
  }
  function retouchEndStroke(): void {
    endScrub();
  }
  function undoRetouchStroke(): void {
    mutate((pp) => {
      pp.retouch.strokes.pop();
    });
  }
  function clearRetouch(): void {
    mutate((pp) => {
      pp.retouch.strokes = [];
    });
    retouchAnchor.value = null;
  }
  function removeGradation(id: string): void {
    mutate((p) => {
      p.gradations = p.gradations.filter((g) => g.id !== id);
    });
    if (selectedGradId.value === id) selectedGradId.value = null;
  }
  function duplicateGradation(id: string): void {
    if (params.gradations.length >= MAX_GRADATIONS) {
      toast('info', t('gradation.maxReached'));
      return;
    }
    const src = params.gradations.find((g) => g.id === id);
    if (!src) return;
    const copy = createGradation(src.type);
    Object.assign(copy, {
      enabled: src.enabled,
      x1: src.x1, y1: src.y1, x2: src.x2, y2: src.y2,
      exposure: src.exposure, temperature: src.temperature, tint: src.tint,
    });
    mutate((p) => {
      const idx = p.gradations.findIndex((g) => g.id === id);
      p.gradations.splice(idx + 1, 0, copy);
    });
    selectedGradId.value = copy.id;
  }
  function selectGradation(id: string | null): void {
    selectedGradId.value = id;
    // 画笔绘制是蒙版级模式；切到线性/径向/亮度/颜色时必须退出，避免画布指针被画笔拦截。
    if (paintBrushId.value && paintBrushId.value !== id) paintBrushId.value = null;
  }
  /** 修改指定蒙版（滑块拖动走 scrub） */
  function mutateGrad(id: string, fn: (g: EditParams['gradations'][number]) => void, scrub = false): void {
    mutate((p) => {
      const g = p.gradations.find((x) => x.id === id);
      if (g) fn(g);
    }, scrub);
  }

  // ---------- 多重图片叠加（v0.5.0） ----------
  const selectedBlendId = ref<string | null>(null);
  const selectedBlendLayer = computed<BlendLayer | null>(
    () => params.blend?.layers.find((l) => l.id === selectedBlendId.value) ?? null
  );

  /** 保证 blend 组存在（在一次 mutate 内调用） */
  function ensureBlendGroup(p: EditParams): void {
    if (!p.blend) p.blend = { enabled: true, layers: [], position: 'after-lut' };
  }

  /** 从文件选择器添加叠加图层 */
  async function addBlendLayerFromPicker(): Promise<void> {
    if (!hasImage.value) return;
    if ((params.blend?.layers.length ?? 0) >= MAX_BLEND_LAYERS) {
      toast('info', t('blend.maxReached'));
      return;
    }
    const results = await window.api.openImages(false);
    if (!results || results.length === 0) return;
    const r = results[0];
    const layer = createBlendLayer(r.path, r.name.replace(/\.[^.]+$/, ''));
    mutate((p) => {
      ensureBlendGroup(p);
      p.blend!.enabled = true;
      p.blend!.layers.push(layer);
    });
    selectedBlendId.value = layer.id;
  }

  /** 用已有路径添加（工程恢复/内部） */
  function addBlendLayer(path: string, name: string): string {
    const layer = createBlendLayer(path, name);
    mutate((p) => {
      ensureBlendGroup(p);
      p.blend!.layers.push(layer);
    });
    selectedBlendId.value = layer.id;
    return layer.id;
  }

  function selectBlendLayer(id: string | null): void {
    selectedBlendId.value = id;
  }

  function mutateBlendLayer(
    id: string,
    fn: (l: BlendLayer) => void,
    scrub = false
  ): void {
    mutate((p) => {
      const l = p.blend?.layers.find((x) => x.id === id);
      if (l) fn(l);
    }, scrub);
  }

  function removeBlendLayer(id: string): void {
    mutate((p) => {
      if (!p.blend) return;
      p.blend.layers = p.blend.layers.filter((l) => l.id !== id);
    });
    if (selectedBlendId.value === id) selectedBlendId.value = null;
  }

  function duplicateBlendLayer(id: string): void {
    if ((params.blend?.layers.length ?? 0) >= MAX_BLEND_LAYERS) {
      toast('info', t('blend.maxReached'));
      return;
    }
    const src = params.blend?.layers.find((l) => l.id === id);
    if (!src) return;
    const copy = createBlendLayer(src.imagePath, `${src.name} ${t('common.copy')}`);
    Object.assign(copy, {
      mode: src.mode, opacity: src.opacity, x: src.x, y: src.y,
      scale: src.scale, rotation: src.rotation, flipH: src.flipH, flipV: src.flipV,
      visible: src.visible,
    });
    mutate((p) => {
      if (!p.blend) return;
      const idx = p.blend.layers.findIndex((l) => l.id === id);
      p.blend.layers.splice(idx + 1, 0, copy);
    });
    selectedBlendId.value = copy.id;
  }

  /** dir=-1 上移（更靠底）/ +1 下移（更靠顶）；数组末尾=最上层=最后合成 */
  function moveBlendLayer(id: string, dir: -1 | 1): void {
    mutate((p) => {
      if (!p.blend) return;
      const arr = p.blend.layers;
      const idx = arr.findIndex((l) => l.id === id);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= arr.length) return;
      const [item] = arr.splice(idx, 1);
      arr.splice(target, 0, item);
    });
  }

  function toggleBlendLayerVisible(id: string): void {
    mutate((p) => {
      const l = p.blend?.layers.find((x) => x.id === id);
      if (l) l.visible = !l.visible;
    });
  }

  function setBlendEnabled(on: boolean): void {
    mutate((p) => {
      ensureBlendGroup(p);
      p.blend!.enabled = on;
    });
  }

  function setBlendPosition(position: 'before-lut' | 'after-lut'): void {
    mutate((p) => {
      ensureBlendGroup(p);
      p.blend!.position = position;
    });
  }

  function setBlendMode(id: string, mode: BlendMode): void {
    mutateBlendLayer(id, (l) => {
      l.mode = mode;
    });
  }

  // ---------- HSL 取色限定器吸管（v0.4.0） ----------
  const qualifierPicker = ref(false);
  function toggleQualifierPicker(): void {
    if (!hasImage.value) return;
    qualifierPicker.value = !qualifierPicker.value;
    if (qualifierPicker.value) pickerActive.value = false; // 与白平衡吸管互斥
  }
  function rgbToHue(r8: number, g8: number, b8: number): number {
    const r = r8 / 255, g = g8 / 255, b = b8 / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    if (d === 0) return 0;
    let h: number;
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
    return h;
  }
  /** 取色限定器吸管落点：以像素色相为中心并启用 */
  function applyQualifierHue(r: number, g: number, b: number): void {
    const hue = rgbToHue(r, g, b);
    mutate((p) => {
      p.qualifier.enabled = true;
      p.qualifier.centerHue = Math.round(hue);
    });
    qualifierPicker.value = false;
  }

  // ---------- 水印（整体复用 camera-watermark 引擎） ----------
  // params.watermark（cwmState/cwmMeta）可撤销、进工程文件；
  // wmPreviewUrl 是运行时的「调色后 + 水印」整图预览，不进撤销/工程。
  const wmPreviewUrl = ref<string | null>(null);
  // 水印整图正在重建时为 true：此时让底层 WebGL 实时画面透出来，
  // 避免旧水印整图死盖住画布、让 LUT/调色看起来「没反应」
  const wmPreviewStale = ref(false);
  // 离屏合成代次令牌：丢弃过期返回，防止多个合成窗结果乱序覆盖
  let wmSeq = 0;
  // 由 EditorCanvas 注册：返回当前 WebGL 画布（调色/几何/LUT 后）的 PNG dataURL
  let editedCapture: (() => string) | null = null;
  function registerEditedCapture(fn: (() => string) | null): void {
    editedCapture = fn;
  }
  /**
   * 获取「几何/调色/LUT/叠加后、水印前」的当前编辑位图（长边约 2000，与 GradationStage 输入同空间）。
   * AI 分割/抠图以此为输入，保证裁剪/旋转后蒙版与局部调整、导出对齐；渲染器未就绪时回退预览位图。
   */
  async function captureEditedBitmap(): Promise<ImageBitmap | null> {
    try {
      const url = editedCapture ? editedCapture() : '';
      if (url) {
        const blob = await (await fetch(url)).blob();
        if (blob.size > 0) return await createImageBitmap(blob);
      }
    } catch (err) {
      console.warn('[editor] captureEditedBitmap failed, fallback to preview', err);
    }
    // 回退位必须返回「副本」：调用方（AI 会话结束）会 close 位图，
    // 若直接返回共享的 previewBitmap 本体，会把 store 里的预览位图释放，后续 drawImage 报 detached。
    const pb = previewBitmap.value;
    return pb ? await createImageBitmap(pb) : null;
  }
  let analyzeImageCapture: (() => Promise<AnalysisResult>) | null = null;
  function registerAnalyzeCapture(fn: (() => Promise<AnalysisResult>) | null): void {
    analyzeImageCapture = fn;
  }
  let requestScopeFrameCapture: (() => boolean) | null = null;
  /** MCP 的按次分析请求：由画布直接读当前输出，不开启持续示波器回读。 */
  function registerScopeFrameCapture(fn: (() => boolean) | null): void {
    requestScopeFrameCapture = fn;
  }
  function requestScopeFrame(): boolean {
    return requestScopeFrameCapture?.() ?? false;
  }
  // AI 像素修复输入：几何后、调色前（AiStage 前）的正向 PNG dataURL，由 EditorCanvas 注册
  let aiInputCapture: ((maxEdge: number) => string | null) | null = null;
  function registerAiInputCapture(fn: ((maxEdge: number) => string | null) | null): void {
    aiInputCapture = fn;
  }
  // 预览默认长边 1280（显著降低原生推理像素量，提速）；人像透底/纯色导出传更大值保分辨率
  function captureAiInputDataUrl(maxEdge = 1280): string | null {
    return aiInputCapture ? aiInputCapture(maxEdge) : null;
  }
  // AI 像素结果位图回灌：把原生 AI 输出位图交给 AiStage（null 清空），由 EditorCanvas 注册
  let aiResultSink: ((bitmap: ImageBitmap | null) => void) | null = null;
  function registerAiResultSink(fn: ((bitmap: ImageBitmap | null) => void) | null): void {
    aiResultSink = fn;
  }
  function setAiResultBitmap(bitmap: ImageBitmap | null): void {
    aiResultSink?.(bitmap);
  }
  let wmPreviewTimer: ReturnType<typeof setTimeout> | null = null;
  /** IPC/contextBridge 不能克隆 Vue reactive Proxy；水印状态进出主进程前统一转成普通对象。 */
  function cloneForIpc<T>(value: T): T {
    return JSON.parse(JSON.stringify(value));
  }
  /** 防抖重建水印预览（调色/几何/LUT/撤销后调用，仅在启用水印时开离屏合成窗） */
  function scheduleWmPreview(): void {
    const wm = params.watermark;
    // 水印未启用 / 无水印内容：立即清空整图预览，绝不让旧整图残留遮挡实时 GL 画面
    if (!wm?.enabled || !wm.cwmState) {
      if (wmPreviewTimer) { clearTimeout(wmPreviewTimer); wmPreviewTimer = null; }
      wmPreviewUrl.value = null;
      wmPreviewStale.value = false;
      return;
    }
    // 已有可用水印整图时，先标记为过期、露出底层实时画面，保证调色/LUT 即时反馈
    if (wmPreviewUrl.value) wmPreviewStale.value = true;
    if (wmPreviewTimer) clearTimeout(wmPreviewTimer);
    wmPreviewTimer = setTimeout(() => {
      void refreshWmPreview();
    }, 400);
  }

  function bitmapToDataUrl(bmp: ImageBitmap): string {
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    c.getContext('2d')!.drawImage(bmp, 0, 0);
    return c.toDataURL('image/png');
  }

  // ---------- #18 Versions 命名版本（同一图片多组调色，可切换） ----------
  interface NamedVersion { name: string; params: EditParams; createdAt: number; }
  const versions = ref<NamedVersion[]>([]);
  function saveVersion(name?: string): void {
    const nm = (name && name.trim()) || `${t('library.version')} ${versions.value.length + 1}`;
    versions.value.push({ name: nm, params: cloneParams(params), createdAt: Date.now() });
  }
  function loadVersion(i: number): void {
    const v = versions.value[i];
    if (v) restoreParams(v.params);
  }
  function removeVersion(i: number): void {
    versions.value.splice(i, 1);
  }

  // ---------- #19 Stills 静帧库（抓帧 + 参数，可复用调色） ----------
  interface Still { thumb: string; params: EditParams; createdAt: number; }
  const stills = ref<Still[]>([]);
  async function grabStill(): Promise<void> {
    const bmp = await captureEditedBitmap();
    let thumb = '';
    if (bmp) {
      const sc = Math.min(1, 168 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * sc));
      c.height = Math.max(1, Math.round(bmp.height * sc));
      c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
      thumb = c.toDataURL('image/jpeg', 0.82);
      bmp.close();
    }
    stills.value.unshift({ thumb, params: cloneParams(params), createdAt: Date.now() });
  }
  function applyStill(i: number): void {
    const st = stills.value[i];
    if (st) restoreParams(st.params);
  }
  function removeStill(i: number): void {
    stills.value.splice(i, 1);
  }

  function setWatermarkEnabled(on: boolean): void {
    mutate((p) => {
      if (!p.watermark) p.watermark = { enabled: on, cwmState: null, cwmMeta: null };
      else p.watermark.enabled = on;
    });
    if (on) scheduleWmPreview();
    else {
      wmSeq++;
      wmPreviewUrl.value = null;
      wmPreviewStale.value = false;
    }
  }

  /** 打开 camera-watermark 水印工作室（整体加载其原始编辑器） */
  async function openCwmStudio(): Promise<void> {
    if (!previewBitmap.value) return;
    const baseDataUrl = editedCapture
      ? editedCapture()
      : bitmapToDataUrl(previewBitmap.value);
    await window.api.openCwm({
      baseDataUrl,
      // RAW 的原始字节无法被 camera-watermark 解码，传过去只会让工作室启动失败。
      // LumEdit 已完成 RAW 解码与 EXIF 解析，工作室直接复用预览和 meta。
      origBuffer: meta.value?.sourceFormat === 'raw'
        ? null
        : sourceBuffer.value
          ? sourceBuffer.value.slice(0)
          : null,
      fileName: imageName.value,
      meta: meta.value?.cwmMeta ? cloneForIpc(meta.value.cwmMeta) : {},
      savedState: params.watermark?.cwmState ? cloneForIpc(params.watermark.cwmState) : null,
    });
  }

  /** 工作室「应用」回传：保存完整 state/meta，并显示其渲染的整图预览（压一次撤销栈） */
  function applyCwmResult(payload: CwmApplyPayload): void {
    saveSnapshot();
    wmSeq++; // 作废任何在途的离屏重建
    params.watermark = {
      enabled: true,
      cwmState: payload.state,
      cwmMeta: payload.meta,
    };
    wmPreviewUrl.value = payload.previewDataUrl;
    wmPreviewStale.value = false;
  }

  /** 恢复自动优化前的 adjust；自动优化开关关闭时调用。 */
  function resetAutoEnhance(): void {
    const before = autoEnhanceBefore;
    clearEnhanceSession();
    if (!before) return;
    mutate((p) => {
      p.adjust = { ...before };
    });
  }

  /** 移除水印 */
  function clearWatermark(): void {
    saveSnapshot();
    wmSeq++;
    delete params.watermark;
    wmPreviewUrl.value = null;
    wmPreviewStale.value = false;
  }

  /** 用当前调色后预览 + 保存的 cwmState，经离屏窗口重建一张水印预览图 */
  async function refreshWmPreview(): Promise<void> {
    const wm = params.watermark;
    if (!wm?.enabled || !wm.cwmState) {
      // 等待重建期间水印被关闭/移除：清空残留整图，避免遮挡实时 GL 画面
      wmPreviewUrl.value = null;
      wmPreviewStale.value = false;
      return;
    }
    if (!editedCapture) return;
    const seq = ++wmSeq;
    try {
      const baseDataUrl = editedCapture();
      if (!baseDataUrl) return;
      const r = await window.api.composeCwm({
        baseDataUrl,
        state: cloneForIpc(wm.cwmState),
        meta: wm.cwmMeta ? cloneForIpc(wm.cwmMeta) : {},
        format: 'image/png',
        quality: 1,
      });
      // 过期结果丢弃（期间又改了参数 / 移除了水印 / 切了图）
      if (seq !== wmSeq) return;
      const blob = new Blob([r.buffer], { type: 'image/png' });
      const url = await new Promise<string>((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result as string);
        fr.onerror = reject;
        fr.readAsDataURL(blob);
      });
      if (seq !== wmSeq) return;
      wmPreviewUrl.value = url;
      wmPreviewStale.value = false;
    } catch (err) {
      if (seq === wmSeq) console.error('[watermark] 预览重建失败', err);
    }
  }

  // ---------- 导出选项 ----------
  // 导出设置跨会话记忆：用户选过一次格式/质量/尺寸，关掉软件再开不该被重置回默认。
  // 存 localStorage 而不是跟工程走，因为导出习惯是「这台机器上的人」的属性，不是某张图的属性。
  const EXPORT_PREF_KEY = 'lumedit.export-options';
  const EXPORT_FORMATS: readonly ExportFormat[] = ['jpeg', 'png', 'webp', 'png16', 'tiff'];

  interface ExportOptionsState {
    format: ExportFormat;
    quality: number;
    keepExif: boolean;
    stripGps: boolean;
    scale: number;
    /** AI 超分导出倍率（仅 AI 档）：1=原尺寸，2/4=超分放大（输出长边约 4096/8192） */
    upscale: 1 | 2 | 4;
  }

  /** 读回上次的导出设置。任何一项不合法就跳过，坏数据不许把导出打挂。 */
  function loadExportOptions(): Partial<ExportOptionsState> {
    try {
      const raw = localStorage.getItem(EXPORT_PREF_KEY);
      if (!raw) return {};
      const j = JSON.parse(raw) as Record<string, unknown>;
      const out: Partial<ExportOptionsState> = {};
      if (typeof j.format === 'string' && (EXPORT_FORMATS as readonly string[]).includes(j.format)) {
        out.format = j.format as ExportFormat;
      }
      if (typeof j.quality === 'number' && j.quality >= 0.3 && j.quality <= 1) out.quality = j.quality;
      if (typeof j.keepExif === 'boolean') out.keepExif = j.keepExif;
      if (typeof j.stripGps === 'boolean') out.stripGps = j.stripGps;
      // scale 是 0~1 的浮点，长边快捷尺寸算出来的值也落在这个区间
      if (typeof j.scale === 'number' && j.scale > 0 && j.scale <= 1) out.scale = j.scale;
      if (j.upscale === 1 || j.upscale === 2 || j.upscale === 4) out.upscale = j.upscale;
      return out;
    } catch {
      return {};
    }
  }

  const exportOptions = reactive<ExportOptionsState>({
    format: 'jpeg',
    quality: 0.92,
    keepExif: true,
    stripGps: true,
    scale: 1,
    upscale: 1,
    ...loadExportOptions(),
  });

  // 写回：localStorage 不可用（隐私模式 / 配额满）时静默放弃，不影响导出本身
  watch(
    exportOptions,
    (v) => {
      try {
        localStorage.setItem(EXPORT_PREF_KEY, JSON.stringify(v));
      } catch {
        /* 存不下就算了，下次回默认值 */
      }
    },
    { deep: true }
  );
  const exporting = ref(false);
  /** 原生 AI 导出进度（分块/分阶段），无 AI 时为 null */
  const exportProgress = ref<{ ratio: number; feature: string } | null>(null);
  let exportCancelled = false;

  /** 构造本次导出的原生像素 AI 操作（超分不可用时恒为 undefined） */
  function buildNativePixel(upscale: 1 | 2 | 4): ExportRequest['nativePixel'] {
    if (!canUse('super-res')) return undefined;
    try {
      return useAiEditStore().buildExportNative(upscale) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /** 取消进行中的导出（主进程在分块/操作间检查令牌） */
  function cancelExport(): void {
    exportCancelled = true;
    void cancelNativePixel();
  }

  // ---------- 挑片标记（星级 / 旗标） ----------
  // 存 localStorage 而不是存进会话：标记是「这张照片在这个人眼里的价值」，
  // 重开软件、过几天再打开同一张图，都应该还在。会话只活一次，装不下这个语义。
  interface SessionImage { path: string; name: string; buffer?: ArrayBuffer; thumb: string; params: EditParams | null; }
  const MARKS_KEY = 'lumedit.film-marks';
  const MAX_MARK_ENTRIES = 2000;
  type MarkFlag = 'pick' | 'reject' | null;
  interface Mark {
    rating: number;
    flag: MarkFlag;
  }

  /** 有路径就按路径，剪贴板之类没有路径的按名字兜底 */
  function markKey(path: string, name: string): string {
    return path || `name:${name}`;
  }

  function loadMarks(): Record<string, Mark> {
    try {
      const raw = localStorage.getItem(MARKS_KEY);
      if (!raw) return {};
      const j = JSON.parse(raw) as Record<string, unknown>;
      const out: Record<string, Mark> = {};
      for (const [k, v] of Object.entries(j)) {
        if (!v || typeof v !== 'object') continue;
        const o = v as Record<string, unknown>;
        const rating =
          typeof o.rating === 'number' ? Math.max(0, Math.min(5, Math.round(o.rating))) : 0;
        const flag: MarkFlag = o.flag === 'pick' || o.flag === 'reject' ? o.flag : null;
        // 全空的条目不留，免得文件越攒越大
        if (rating === 0 && flag === null) continue;
        out[k] = { rating, flag };
      }
      return out;
    } catch {
      return {};
    }
  }

  const marks = ref<Record<string, Mark>>(loadMarks());
  const filmFilter = ref<'all' | 'pick' | 'rated3' | 'reject'>('all');

  function persistMarks(): void {
    try {
      const entries = Object.entries(marks.value);
      // 超上限丢最旧的（JS 对象保插入顺序，最早进去的在前面）
      if (entries.length > MAX_MARK_ENTRIES) {
        marks.value = Object.fromEntries(entries.slice(entries.length - MAX_MARK_ENTRIES));
      }
      localStorage.setItem(MARKS_KEY, JSON.stringify(marks.value));
    } catch {
      /* 存不下就算了，本次会话内仍然有效 */
    }
  }

  function markOf(path: string, name: string): Mark {
    return marks.value[markKey(path, name)] ?? { rating: 0, flag: null };
  }

  /** 再点同一颗星就是取消，和 Lightroom 一致 */
  function setRating(path: string, name: string, rating: number): void {
    const k = markKey(path, name);
    const cur = marks.value[k] ?? { rating: 0, flag: null };
    const want = Math.max(0, Math.min(5, Math.round(rating)));
    const value = cur.rating === want ? 0 : want;
    if (value === 0 && cur.flag === null) delete marks.value[k];
    else marks.value[k] = { rating: value, flag: cur.flag };
    persistMarks();
  }

  /** 无标记 → 留用 → 排除 → 无标记，三态循环 */
  function cycleFlag(path: string, name: string): void {
    const k = markKey(path, name);
    const cur = marks.value[k] ?? { rating: 0, flag: null };
    const order: MarkFlag[] = [null, 'pick', 'reject'];
    const next = order[(order.indexOf(cur.flag) + 1) % order.length];
    if (next === null && cur.rating === 0) delete marks.value[k];
    else marks.value[k] = { rating: cur.rating, flag: next };
    persistMarks();
  }

  /**
   * 胶片条该显示哪些图。
   * 返回的是原数组下标，因为 openSessionImage 按下标取，过滤后不能把下标搞乱。
   */
  const visibleSessionImages = computed<{ it: SessionImage; i: number }[]>(() => {
    const indexed = sessionImages.value.map((it, i) => ({ it, i }));
    const f = filmFilter.value;
    if (f === 'all') return indexed;
    return indexed.filter(({ it }) => {
      const m = markOf(it.path, it.name);
      if (f === 'pick') return m.flag === 'pick';
      if (f === 'reject') return m.flag === 'reject';
      return m.rating >= 3;
    });
  });

  // ---------- 图片会话条 / 最近打开 / 会话恢复 ----------
  const sessionImages = ref<SessionImage[]>([]);
  const SESSION_CAP = 20;
  let sessionCapWarned = false;
  let sessionSaveTimer: number | null = null;

  async function makeThumb(bmp: ImageBitmap): Promise<string> {
    const k = Math.min(1, 96 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k));
    c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  }

  function scheduleSessionSave(): void {
    if (sessionSaveTimer !== null) window.clearTimeout(sessionSaveTimer);
    sessionSaveTimer = window.setTimeout(() => {
      void saveSessionNow();
    }, 2000);
  }

  async function saveSessionNow(): Promise<void> {
    if (!hasImage.value || !imagePath.value) return;
    try {
      await window.api.session.save({
        imagePath: imagePath.value,
        imageName: imageName.value,
        // 必须过一遍纯 JSON：cloneParams 对部分分组是浅拷贝，可能带不可 structuredClone 的
        // 引用，直接丢给 IPC 会抛，而异常被下面 catch 吞掉 —— 表现为「会话永远写不进磁盘」，
        // 下次启动也没有恢复弹窗。与 MCP session.save 的 plain() 口径保持一致。
        params: JSON.parse(JSON.stringify(cloneParams(params))),
      });
    } catch (err) {
      // 不再静默：会话写盘失败必须可见，否则这类问题会长期隐身
      console.warn('[session] 自动保存失败:', err);
    }
  }

  async function restoreSession(): Promise<void> {
    try {
      const data = await window.api.session.load();
      if (!data) return;
      await openSource(data.path, data.name, 'session', {
        buffer: data.buffer ?? null,
        params: (data.params ?? null) as Partial<EditParams> | null,
      });
      toast('info', t('msg.sessionRestored'));
    } catch (err) {
      // 恢复失败不打扰用户，但必须留痕：静默吞掉是「记不住上次打开」难排查的根源
      console.warn('[session] restore failed:', err);
    }
  }

  async function openRecent(index: number): Promise<void> {
    try {
      const data = await window.api.recent.open(index);
      if (data) await openSource(data.path, data.name, 'recent', { buffer: data.buffer ?? null });
    } catch (err) {
      toast('error', t('msg.exportFail', { v: err instanceof Error ? err.message : String(err) }));
    }
  }

  // ---------- 画笔蒙版绘制 ----------
  const paintBrushId = ref<string | null>(null);
  const brushRadius = ref(0.08);
  const brushHardness = ref(0.7);

  function setPaintBrush(id: string | null): void {
    paintBrushId.value = paintBrushId.value === id ? null : id;
  }

  /** 笔画开始：推入新笔画（走撤销栈，一次笔画一个快照） */
  function brushBeginStroke(id: string, x: number, y: number): void {
    mutate((p) => {
      const g = p.gradations.find((x2) => x2.id === id);
      if (!g) return;
      g.strokes.push({ pts: [[x, y]], radius: brushRadius.value, hardness: brushHardness.value });
    }, true);
  }

  /** 笔画续点：距离抽稀后追加（scrub 模式，不压栈） */
  function brushAddPoint(id: string, x: number, y: number): void {
    const g = params.gradations.find((x2) => x2.id === id);
    if (!g || !g.strokes.length) return;
    const st = g.strokes[g.strokes.length - 1];
    const [lx, ly] = st.pts[st.pts.length - 1];
    if (Math.hypot(x - lx, y - ly) < 0.006) return;
    st.pts.push([x, y]);
  }

  function brushEndStroke(): void {
    endScrub();
  }

  // ---------- 白平衡吸管 ----------
  const pickerActive = ref(false);
  function togglePicker(): void {
    if (!hasImage.value) return;
    pickerActive.value = !pickerActive.value;
    if (pickerActive.value) qualifierPicker.value = false; // 与取色限定器吸管互斥
  }
  function cancelPicker(): void {
    pickerActive.value = false;
    qualifierPicker.value = false;
    levelsPicker.value = null;
  }

  // ---------- 色阶吸管（黑场 / 白场 / 灰场） ----------
  const levelsPicker = ref<'black' | 'white' | 'gray' | null>(null);
  function toggleLevelsPicker(target: 'black' | 'white' | 'gray'): void {
    if (!hasImage.value) return;
    if (levelsPicker.value === target) {
      levelsPicker.value = null;
      return;
    }
    levelsPicker.value = target;
    pickerActive.value = false; // 三种吸管互斥
    qualifierPicker.value = false;
  }
  function cancelLevelsPicker(): void {
    levelsPicker.value = null;
  }
  /**
   * 吸管取样：pickColor 取的是管线末端（已应用过色阶），直接用会形成「改了画面又去量画面」
   * 的自反馈。这里按色阶公式做逆变换，还原出该点在色阶**输入端**的亮度再回填。
   * 灰场吸管则是反解 gamma，使取样点落回中灰（输出 128）。
   */
  function applyLevelsSample(r: number, g: number, b: number): void {
    const target = levelsPicker.value;
    if (!target) return;
    mutate((p) => {
      const lv = p.levels;
      const values = lv.channel === 'rgb' ? lv : lv[lv.channel];
      const sampleOut =
        lv.channel === 'red' ? r : lv.channel === 'green' ? g : lv.channel === 'blue' ? b : 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const inB = values.inputBlack;
      const inW = values.inputWhite;
      const gm = Math.max(0.1, values.gamma);
      const outB = values.outputBlack;
      const outW = values.outputWhite;
      const outSpan = Math.max(1e-4, outW - outB);
      const norm = Math.min(1, Math.max(0, (sampleOut - outB) / outSpan));
      const lin = Math.pow(norm, 1 / gm);
      const lumaIn = inB + lin * (inW - inB);
      if (target === 'black') {
        values.inputBlack = Math.round(Math.min(254, Math.max(0, lumaIn)));
      } else if (target === 'white') {
        values.inputWhite = Math.round(Math.min(255, Math.max(1, lumaIn)));
      } else {
        const inSpan = Math.max(1e-4, inW - inB);
        const x = Math.min(0.9999, Math.max(0.0001, (lumaIn - inB) / inSpan));
        const targetNorm = Math.min(0.9999, Math.max(0.0001, (128 - outB) / outSpan));
        values.gamma = Math.min(10, Math.max(0.1, Math.log(targetNorm) / Math.log(x)));
      }
      // 白场必须严格大于黑场，否则渲染端除零
      if (values.inputWhite <= values.inputBlack) values.inputWhite = Math.min(255, values.inputBlack + 1);
      lv.enabled = true;
    });
    levelsPicker.value = null;
  }
  /** 吸管取样输出像素（0-255）。按 AdjustStage 白平衡公式反解温/色调增量并叠加到当前值 */
  function applyWhiteBalance(r: number, g: number, b: number): void {
    const rn = r / 255, gn = g / 255, bn = b / 255;
    const denom = 0.06 * (2 - 0.5 * (rn + bn));
    const dTemp = denom > 1e-4 ? (bn - rn) / denom : 0;
    const dTint = (gn - (rn + bn) / 2) / 0.05;
    mutate((p) => {
      p.adjust.temperature = Math.min(1, Math.max(-1, p.adjust.temperature + dTemp));
      p.adjust.tint = Math.min(1, Math.max(-1, p.adjust.tint + dTint));
    });
    pickerActive.value = false;
  }

  // ---------- 分屏对比 / 剪裁警告（视图状态，不进撤销栈与工程） ----------
  const splitCompare = ref(false);
  const splitX = ref(0.5);
  const clipWarn = ref(false);
  function toggleSplitCompare(): void {
    if (!hasImage.value) return;
    splitCompare.value = !splitCompare.value;
  }
  function setSplitX(x: number): void {
    splitX.value = Math.min(0.98, Math.max(0.02, x));
  }
  function toggleClipWarn(): void {
    clipWarn.value = !clipWarn.value;
  }

  // ---------- 交互模式 / 裁剪比例 ----------
  const mode = ref<'edit' | 'crop'>('edit');
  const cropAspect = ref<number | null>(null);
  const cropGuide = ref<'thirds' | 'grid' | 'golden' | 'off'>('thirds');
  function cycleCropGuide(): void {
    const order = ['thirds', 'grid', 'golden', 'off'] as const;
    cropGuide.value = order[(order.indexOf(cropGuide.value) + 1) % order.length];
  }
  function setMode(m: 'edit' | 'crop'): void {
    mode.value = m;
  }
  function setCropAspect(a: number | null): void {
    cropAspect.value = a;
    // 选定具体比例即进入裁剪并实时显示居中最大裁剪框；「自由」仅解除约束
    if (a != null && hasImage.value) mode.value = 'crop';
  }
  function zoomBy(f: number): void {
    // 与画布滚轮一致的缩放范围（围绕画面中心，transform-origin:center）
    view.scale = Math.min(16, Math.max(0.1, view.scale * f));
  }

  // ---------- 导出 ----------
  async function exportCurrent(): Promise<string | null> {
    if (!sourceBuffer.value || !meta.value) {
      toast('info', t('msg.openImageFirst'));
      return null;
    }
    exporting.value = true;
    exportCancelled = false;
    exportProgress.value = null;
    try {
      if (rawHigh.enabled && !rawSource.value) throw new Error(t('raw.highUnavailable'));
      const upscale = exportOptions.upscale;
      const nativePixel = buildNativePixel(upscale);
      // 超分放大由原生 AI 完成；含 AI 像素时 16bit PNG 自动降级为 8bit PNG
      const scale = upscale > 1 ? 1 : exportOptions.scale;
      const format: ExportFormat =
        !rawSource.value && nativePixel && exportOptions.format === 'png16' ? 'png' : exportOptions.format;
      const ext =
        format === 'jpeg' ? 'jpg' : format === 'png16' ? 'png' : format === 'tiff' ? 'tif' : format;
      const base = imageName.value.replace(/\.[^.]+$/, '');
      const resp = await runExport(
        {
          buffer: sourceBuffer.value.slice(0),
          rawSource: rawSource.value ?? undefined,
          meta: meta.value,
          params: rawSource.value ? snapshotRawParameters(cloneParams(params)) : cloneParams(params),
          lut: lutData.value,
          format,
          quality: exportOptions.quality,
          keepExif: exportOptions.keepExif,
          stripGps: exportOptions.stripGps,
          scale,
          nativePixel,
        },
        {
          isCancelled: () => exportCancelled,
          onNativeProgress: (p) => {
            exportProgress.value = { ratio: p.ratio, feature: p.feature };
          },
        }
      );
      if (exportCancelled) throw new Error(t('ai.cancelled'));
      if (!resp.ok || !resp.bytes) throw new Error(resp.error || t('msg.exportFailed'));
      // 水印由 exporter 在主线程离屏合成（params.watermark.cwmState）
      const saved = await window.api.saveBuffer(
        upscale > 1 ? `${base}-lumedit-${upscale}x.${ext}` : `${base}-lumedit.${ext}`,
        [{ name: t('topbar.openImage'), extensions: [ext] }],
        resp.bytes
      );
      return saved;
    } catch (err) {
      toast('error', t('msg.exportFail', { v: err instanceof Error ? err.message : String(err) }));
      return null;
    } finally {
      exporting.value = false;
      exportProgress.value = null;
    }
  }

  /** 当前调色（逐像素部分）GPU 烘焙为 .cube LUT 并保存 */
  async function exportLutCube(): Promise<void> {
    try {
      const text = await bakeLutFromParams(params);
      const saved = await window.api.saveText(
        `lumedit-${Date.now()}.cube`,
        [{ name: '3D LUT', extensions: ['cube'] }],
        text
      );
      if (saved) toast('success', t('lut.exported'));
    } catch (err) {
      toast('error', t('msg.exportFail', { v: err instanceof Error ? err.message : String(err) }));
    }
  }

  /** 参数 sidecar：整套编辑参数存成 .xmp。参数不进图，同一套调色可直接套到别的照片上 */
  async function exportParamsXmp(): Promise<void> {
    const p = imagePath.value;
    if (!p || !meta.value) {
      toast('info', t('msg.openImageFirst'));
      return;
    }
    try {
      const file = p.split(/[\\/]/).pop() || 'params';
      const base = file.replace(/\.[^.]+$/, '') || 'params';
      const text = buildXmp(cloneParams(params), base);
      const saved = await window.api.saveText(sidecarPathOf(p), [{ name: 'XMP', extensions: ['xmp'] }], text);
      if (saved) toast('success', t('xmp.exported'));
    } catch (err) {
      toast('error', t('msg.exportFail', { v: err instanceof Error ? err.message : String(err) }));
    }
  }

  /** 从照片同目录同名的 .xmp 读回参数（sidecar 的常规语义，不需要再选一次文件） */
  async function importParamsXmp(): Promise<void> {
    const p = imagePath.value;
    if (!p) {
      toast('info', t('msg.openImageFirst'));
      return;
    }
    try {
      const bytes = await window.api.readBuffer(sidecarPathOf(p));
      const parsed = parseXmp(new TextDecoder().decode(bytes));
      if (!parsed) {
        toast('info', t('xmp.notFound'));
        return;
      }
      mutate((q) => {
        Object.assign(q, cloneParams(parsed));
      });
      toast('success', t('xmp.imported'));
    } catch {
      // 没找到 / 没授权读取都按「没有 sidecar」处理，不打扰用户
      toast('info', t('xmp.notFound'));
    }
  }

  /** 修好的图直接写入系统剪贴板（PNG 无损，含水印），贴进微信/文档即用 */
  async function copyToClipboard(): Promise<boolean> {
    if (!sourceBuffer.value || !meta.value) {
      toast('info', t('msg.openImageFirst'));
      return false;
    }
    exporting.value = true;
    exportCancelled = false;
    exportProgress.value = null;
    try {
      if (rawHigh.enabled) throw new Error(t('raw.highExportHint'));
      const resp = await runExport(
        {
          buffer: sourceBuffer.value.slice(0),
          meta: meta.value,
          params: cloneParams(params),
          lut: lutData.value,
          format: 'png',
          quality: 1,
          keepExif: false,
          stripGps: exportOptions.stripGps,
          scale: exportOptions.scale,
          // 剪贴板按原尺寸应用已启用的原生 AI（降噪/移除/锐化/虚化），不做超分放大
          nativePixel: buildNativePixel(1),
        },
        {
          isCancelled: () => exportCancelled,
          onNativeProgress: (p) => {
            exportProgress.value = { ratio: p.ratio, feature: p.feature };
          },
        }
      );
      if (exportCancelled) throw new Error(t('ai.cancelled'));
      if (!resp.ok || !resp.bytes) throw new Error(resp.error || t('msg.exportFail', { v: '' }));
      await window.api.writeClipboardImage(resp.bytes);
      toast('success', t('exportPanel.clipboardDone'));
      return true;
    } catch (err) {
      toast('error', t('msg.exportFail', { v: err instanceof Error ? err.message : String(err) }));
      return false;
    } finally {
      exporting.value = false;
      exportProgress.value = null;
    }
  }

  // ---------- 工程文件 ----------
  async function saveProjectFile(): Promise<void> {
    if (!hasImage.value) {
      toast('info', t('msg.openImageFirst'));
      return;
    }
    const json = serializeProject({
      sourcePath: imagePath.value,
      sourceName: imageName.value,
      params: cloneParams(params),
      externalLut: externalLut.value
        ? { path: externalLut.value.path, name: externalLut.value.name }
        : null,
    });
    const base = imageName.value.replace(/\.[^.]+$/, '');
    await window.api.saveProject(`${base}.lightedit`, json);
  }

  async function prepareRawProjectPreview(name: string, preview: RawDevelopmentPreview): Promise<PreparedImageObject> {
    const response = await fetch(preview.dataUrl);
    if (!response.ok) throw new Error('RAW_PREVIEW_MISSING');
    const buffer = await response.arrayBuffer();
    const prepared = await prepareImageObject('', name || 'RAW', buffer, 'raw-project-preview.png');
    prepared.decoded.meta.sourceFormat = 'raw';
    prepared.decoded.meta.rawDemosaiced = false;
    return prepared;
  }

  async function openProjectFile(): Promise<void> {
    const picked = await window.api.openProject();
    if (!picked) return;
    try {
      const proj = parseProject(picked.text);
      if (proj.params.rawDevelopment) {
        // RAW 工程不保存原文件路径。先以有界内嵌预覽恢复首屏，再尝试重新采用缓存 manifest。
        const name = proj.source?.name || 'RAW';
        const plan = planProjectRawOpen({ name, path: '', ref: proj.params.rawDevelopment });
        const preview = plan.kind === 'adopt' ? plan.ref.lastPreview : plan.kind === 'recover' ? plan.preview : null;
        if (!preview) {
          const recoveryRef = plan.kind === 'adopt' ? plan.ref : plan.kind === 'recover' ? plan.ref : null;
          if (recoveryRef) {
            rawDevelop.openRecovery(recoveryRef, proj.params.rawAdjust);
            toast('info', t('raw.highStatePreview'));
          } else toast('error', t('raw.highStatePreview'));
          return;
        }
        let prepared: PreparedImageObject | null = await prepareRawProjectPreview(name, preview);
        if (plan.kind === 'adopt') {
          try {
            let source: RawDevelopedSource['source'] = null;
            if (plan.ref.state === 'ready' && plan.ref.manifest) {
              await window.api.rawCache.enableDefault();
              source = { manifest: await window.api.rawCache.manifest(plan.ref.manifest.id) };
            }
            await adoptRawDevelopedSource({ ref: plan.ref, source }, {
              preview: prepared.decoded.bitmap,
              beforeCommit: () => {
                if (!prepared) throw new Error('RAW_PREPARED_IMAGE_MISSING');
                commitPreparedImage(prepared);
                prepared = null;
              },
            });
          } catch {
            // 缓存失效仍恢复内嵌预览；用户可由 RAW 面板重新定位／开发。
            if (prepared) commitPreparedImage(prepared);
            toast('info', t('raw.highStatePreview'));
          }
        } else {
          commitPreparedImage(prepared);
          toast('info', t('raw.highStatePreview'));
        }
      // 非 RAW 工程仍按既有路径引用重载源图。
      } else if (proj.source?.path) {
        try {
          const buf = await window.api.readBuffer(proj.source.path);
          await loadImageObject(proj.source.path, proj.source.name, buf);
        } catch {
          toast('error', t('msg.sourceLost', { v: proj.source.path }));
          return;
        }
      }
      // 恢复全部参数组（曲线 / HSL / 分级 / 蒙版 / Qualifier / Tonemap / Blend / 水印）
      const p = cloneParams(ensureParams(proj.params));
      restoreParams(p);
      selectedBlendId.value = null;
      history.past = [];
      history.future = [];
      refreshHistoryFlags();
      // 外部 LUT：用户库按 id 读取，临时外部 LUT 按文件路径读取
      if (!p.lut.isBuiltin && p.lut.path) {
        try {
          let text: string;
          let name: string;
          if (p.lut.path.startsWith(USER_LUT_PREFIX)) {
            const id = p.lut.path.slice(USER_LUT_PREFIX.length);
            const res = await window.api.lutLib.read(id);
            if (!res) throw new Error(t('msg.userLutDeleted'));
            text = res.text;
            name = res.record.name;
          } else {
            const buf = await window.api.readBuffer(p.lut.path);
            text = new TextDecoder().decode(buf);
            name = proj.externalLut?.name ?? p.lut.path;
          }
          const parsed = parseCube(text);
          const data = cubeToLutData(parsed);
          externalLut.value = { name, path: p.lut.path, data };
          lutData.value = data;
          lutVersion.value++;
        } catch {
          toast('error', t('msg.extLutLost', { v: p.lut.path ?? '' }));
          params.lut.id = null;
          params.lut.path = null;
          params.lut.strength = 0;
        }
      } else if (p.lut.isBuiltin && p.lut.id) {
        syncLutFromParams();
      }
      // 水印预览按恢复的 cwmState 离屏重建
      scheduleWmPreview();
    } catch (err) {
      toast('error', err instanceof ProjectError ? err.message : t('msg.projectFail', { v: String(err) }));
    }
  }

  // ---------- 打开图片 ----------
  /**
   * keepRawDevelopment：RAW 开发窗口确认后加载首屏时使用。
   * 这条路径不能关缓存，否则随后的 adopt 预热读不到 tile；也不能触发自动全分辨率解码。
   */
  interface PreparedImageObject {
    path: string;
    name: string;
    buffer: ArrayBuffer;
    decoded: DecodedImage;
  }

  async function prepareImageObject(path: string, name: string, buffer: ArrayBuffer,
    decodeName = name): Promise<PreparedImageObject> {
    return { path, name, buffer, decoded: await decodeForPreview(buffer, decodeName) };
  }

  /** No await is allowed here: callers use this as the atomic editor commit boundary. */
  function commitPreparedImage(prepared: PreparedImageObject): void {
    const { path, name, buffer, decoded } = prepared;
    rawError.value = null;
    // 预览解码会消费 buffer（exifr/blob 均不转移所有权，buffer 仍可用），另存一份原始字节
    if (previewBitmap.value) previewBitmap.value.close();
    imagePath.value = path;
    imageName.value = name;
    sourceBuffer.value = buffer;
    meta.value = decoded.meta;
    previewBitmap.value = decoded.bitmap;
    resetAiMaskKeyCache();
    resetParamsInternal();
    resetView();
    // 会话条 / 最近打开 / 会话保存
    void (async () => {
      try {
        if (!previewBitmap.value) return;
        const thumb = await makeThumb(previewBitmap.value);
        const existing = sessionImages.value.findIndex((x) => x.path === path);
        // 内存守卫：有文件路径的图不常驻原始字节（切换时按路径重读）；仅无路径图（剪贴板等）保留字节。
        if (existing >= 0) {
          const it = sessionImages.value[existing];
          it.name = name;
          it.thumb = thumb;
          if (!path) it.buffer = buffer;
        } else {
          if (sessionImages.value.length >= SESSION_CAP) {
            sessionImages.value.shift();
            if (!sessionCapWarned) {
              sessionCapWarned = true;
              toast('info', t('msg.sessionCap', { v: SESSION_CAP }));
            }
          }
          sessionImages.value.push({ path, name, buffer: path ? undefined : buffer, thumb, params: null });
        }
      } catch {
        /* 缩略图失败不影响主流程 */
      }
    })();
    if (path) {
      void window.api.recent.push(path, name).catch(() => {});
      scheduleSessionSave();
    }
    // RAW：默认后台自动载入全分辨率原片（LibRaw 解拜耳），让放大查看拿到传感器真实细节；
    // 用户可在 RAW 面板关掉「自动载入原片」，停留在相机内嵌 JPEG 的机身直出观感。
  }

  async function loadImageObject(path: string, name: string, buffer: ArrayBuffer,
    options?: { keepRawDevelopment?: boolean }): Promise<void> {
    if (!options?.keepRawDevelopment) await rawWorkflow.disable();
    const prepared = await prepareImageObject(path, name, buffer);
    commitPreparedImage(prepared);
    if (!options?.keepRawDevelopment && path && meta.value?.sourceFormat === 'raw' && !meta.value.rawDemosaiced && autoRawFull.value)
      void upgradeRawToFull('fast');
  }

  // RAW 全分辨率升级：后台用 LibRaw demosaic，完成后无缝替换预览/源（保留编辑参数）
  //
  // 约定：任何一条提前返回都必须留下可见反馈（rawError + toast）。
  // 静默 return 是「点了没反应」的根源 —— 用户无法区分「没在跑」和「在跑但很慢」。
  async function upgradeRawToFull(quality: 'fast' | 'high' = 'fast'): Promise<void> {
    if (rawHigh.enabled) { rawError.value = t('raw.highExportHint'); return; }
    const p = imagePath.value;
    if (!p) {
      rawError.value = t('msg.rawFullNoPath');
      toast('error', rawError.value);
      return;
    }
    if (meta.value?.sourceFormat !== 'raw') {
      rawError.value = t('msg.rawFullNotRaw');
      toast('info', rawError.value);
      return;
    }
    if (meta.value?.rawDemosaiced) {
      rawError.value = null;
      return;
    }
    if (rawBusy.value) return;
    rawBusy.value = true;
    rawProgress.value = 0;
    rawPhase.value = 'prepare';
    rawError.value = null;
    try {
      // 目标机身标准画幅：预览解码得到的尺寸即相机内嵌 JPEG = EXIF 声明画幅（与 PS 一致），
      // 且已按 EXIF 转正 —— 与 dcraw 的输出方向一致，故直接使用、不再做宽高交换。
      // 解码器（LibRaw/dcraw）输出含传感器余量、比标准画幅大且宽高比不同，传入后裁齐；
      // orientation 用于把实测余量从传感器原生坐标系映射到当前显示方向。
      const m0 = meta.value;
      const frame = m0
        ? { w: m0.origWidth, h: m0.origHeight, model: m0.model ?? '', orientation: m0.orientation }
        : null;
      const r = await window.api.decodeRawFull(p, quality, frame);
      if (!r || r.ok !== true) throw new Error(r?.error || 'RAW decode failed');
      if (imagePath.value !== p || rawHigh.enabled) return;
      if (!r.png || !r.width || !r.height) throw new Error('RAW incomplete');
      const fw: number = r.width;
      const fh: number = r.height;
      // worker 已在独立进程编码好 PNG：渲染层只需原生解码（createImageBitmap 解码在后台线程，不卡主线程），
      // 不再做 4400 万次 RGB→RGBA 循环 / putImageData / convertToBlob。
      const pngSource: ArrayBuffer = r.png;
      const fullBitmap = await createImageBitmap(new Blob([pngSource], { type: 'image/png' }));
      const newPreview = await redrawBitmap(fullBitmap, PREVIEW_MAX_EDGE);
      fullBitmap.close();
      if (imagePath.value !== p || rawHigh.enabled) {
        newPreview.close();
        return;
      }
      if (previewBitmap.value) previewBitmap.value.close();
      sourceBuffer.value = pngSource;
      previewBitmap.value = newPreview;
      if (meta.value) {
        meta.value.origWidth = fw;
        meta.value.origHeight = fh;
        meta.value.rawDemosaiced = true;
      }
      const sess = sessionImages.value.find((x) => x.path === p);
      if (sess) sess.buffer = pngSource;
      toast('success', t('msg.rawFullReady'));
      scheduleSessionSave();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[RAW] full decode skipped:', err);
      // 面板内持久提示 + toast 双通道：toast 会消失，面板里的不会
      rawError.value = msg;
      toast('error', t('msg.rawFullFail', { v: msg }));
    } finally {
      rawBusy.value = false;
      rawProgress.value = 0;
    }
  }

  // ---------- 非破坏性 RAW 采用 ----------
  // 采用前必须有界预热；失败或取消时来源、参数、图层、撤销历史一律原样保留。
  // 提交段是同步的：adopt 与 active 赋值之间没有 await，取消插不进中间。
  const rawAdoption = createRawAdoptionCoordinator({
    acquireLease: (manifestId) => window.api.rawCache.pin(manifestId),
    releaseLease: (lease) => window.api.rawCache.unpin(lease),
    preflight: preflightRawCandidate,
    adopt: commitRawCandidate,
  });

  type RawRendererPreflight = (candidate: RawDevelopedSource, preview: ImageBitmap) => Promise<void>;
  let rawRendererPreflight: RawRendererPreflight | null = null;
  let rawPreflightPreview: ImageBitmap | null = null;
  function registerRawRendererPreflight(fn: RawRendererPreflight | null): void { rawRendererPreflight = fn; }

  /** 有界预热：只校验 manifest 与一张样本 tile，不整图解码，不向主进程要文件路径。 */
  async function preflightRawCandidate(candidate: RawDevelopedSource): Promise<void> {
    const ref = normalizeRawDevelopment(candidate.ref);
    if (!ref || ref.state === 'stale') throw new Error('RAW_SOURCE_UNAVAILABLE');
    if (ref.state === 'compatibility') {
      if (!ref.lastPreview) throw new Error('RAW_PREVIEW_MISSING');
      return; // 兼容预览不涉及缓存，不需要 lease
    }
    const source = candidate.source;
    if (!source || !ref.manifest) throw new Error('RAW_SOURCE_UNAVAILABLE');
    const manifest = validateRawManifest(source.manifest);
    if (manifest.cacheEntryId !== ref.manifest.id) throw new Error('RAW_SOURCE_MISMATCH');
    const sample = manifest.tiles[0];
    if (!sample) throw new Error('RAW_SOURCE_UNAVAILABLE');
    const bytes = await window.api.readRawTile(manifest.cacheEntryId, sample.id);
    if (!bytes || bytes.byteLength !== sample.byteLength) throw new Error('RAW_TILE_CORRUPT');
    if (rawRendererPreflight) {
      const preview = rawPreflightPreview ?? previewBitmap.value;
      if (!preview) throw new Error('RAW_PREVIEW_MISSING');
      await rawRendererPreflight(candidate, preview);
    }
  }

  /** 同步提交：只换来源与开发参照，不重置参数、不压撤销栈、不动图层。 */
  function commitRawCandidate(candidate: RawDevelopedSource): void {
    const ref = normalizeRawDevelopment(candidate.ref);
    if (!ref || ref.state === 'stale') throw new Error('RAW_SOURCE_UNAVAILABLE');
    if (ref.state === 'ready' && candidate.source) {
      const manifest = validateRawManifest(candidate.source.manifest);
      rawWorkflow.adoptSource(candidate.source);
      if (meta.value) { meta.value.origWidth = manifest.width; meta.value.origHeight = manifest.height; }
    } else {
      rawWorkflow.adoptCompatibility(ref.fallbackReason ?? 'raw-development-compatibility');
    }
    params.rawDevelopment = ref;
  }

  async function adoptRawDevelopedSource(candidate: RawDevelopedSource,
    options?: { preview?: ImageBitmap; beforeCommit?: () => void }): Promise<void> {
    rawPreflightPreview = options?.preview ?? null;
    try {
      await rawAdoption.adopt(candidate, options?.beforeCommit);
    } finally {
      rawPreflightPreview = null;
    }
  }

  /** 返回可恢复的草稿种子；只读当前来源，不清空任何编辑状态。 */
  function returnToRawDevelopment(): RawDevelopedSource | null {
    if (meta.value?.sourceFormat !== 'raw') return null;
    return rawAdoption.returnToDraft();
  }

  /** 取消进行中的采用。已生效的来源与其 lease 不受影响。 */
  function cancelRawAdoption(): void { rawAdoption.cancelPending(); }

  /** 彻底离开 RAW 开发：释放 active lease 并清空采用状态。 */
  async function releaseRawAdoption(): Promise<void> { await rawAdoption.release(); }

  // ---------- 统一打开路由：RAW 先过开发窗口 ----------
  const rawDevelop = useRawDevelopStore();
  /** RAW 的加载要等草稿窗口确认，所以路径、字节与待恢复参数先挂在这里。 */
  let pendingRawOpen:
    | { kind: 'open'; path: string; name: string; params: Partial<EditParams> | null }
    | { kind: 'redevelop' }
    | null = null;
  /** 非 RAW 的直接加载参数（拖放已带来字节、会话条目自带参数）。 */
  let pendingDirect: { buffer: ArrayBuffer | null; params: Partial<EditParams> | null } | null = null;

  /** 从内嵌预览生成有界小预览，作为草稿窗口的兼容候选。失败返回 null，不阻断高位深路径。 */
  async function draftPreviewFrom(path: string, name: string, buffer?: ArrayBuffer): Promise<RawDevelopmentPreview | null> {
    const bytes = buffer ?? await window.api.readBuffer(path);
    const decoded = await decodeForPreview(bytes, name);
    try {
      const { bitmap } = decoded;
      const longSide = Math.max(bitmap.width, bitmap.height);
      // PNG 是无损的，细节丰富的照片在 1024 长边时经常超过 1 MiB。以前一超限就放弃，
      // 用户看到的直接是「载入失败」，连兼容预览都没有。这里逐级缩小再试，
      // 宁可预览小一点，也不能让窗口开不起来。
      for (const target of [RAW_PREVIEW_MAX_SIDE, 768, 512]) {
        const scale = longSide > target ? target / longSide : 1;
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(bitmap, 0, 0, width, height);
        const blob = await canvas.convertToBlob({ type: 'image/png' });
        if (blob.size > RAW_PREVIEW_MAX_BYTES) {
          console.warn('[raw] 兼容预览超过上限，缩小重试:', blob.size, `${width}x${height}`);
          continue;
        }
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('preview encode failed'));
          reader.readAsDataURL(blob);
        });
        return validatePreview({ version: 1, mimeType: 'image/png', width, height, dataUrl });
      }
      console.warn('[raw] 兼容预览在所有候选尺寸下都超过上限');
      return null;
    } finally {
      decoded.bitmap.close();
    }
  }

  /** 加载完成后恢复参数（会话切换、最近打开都会用到）。 */
  async function restoreLoadedParams(saved: Partial<EditParams> | null): Promise<void> {
    if (!saved) return;
    restoreParams(ensureParams(saved));
    selectedBlendId.value = null;
    await syncLutFromParams();
    scheduleWmPreview();
  }

  async function openRawDraft(_origin: OpenOrigin, path: string, name: string): Promise<boolean> {
    const authorized = await window.api.authorizeRawSource(path);
    if (!authorized.ok) {
      toast('error', t('msg.openImageFail', { v: authorized.error.code }));
      return false;
    }
    const carried = pendingDirect?.buffer ?? undefined;
    // 失败原因必须留下痕迹：这里以前直接 catch 成 null，结果只表现为「载入失败」，
    // 完全看不出是内嵌 JPEG 抽不出来、画布不可用，还是 PNG 超了上限。
    const preview = await draftPreviewFrom(path, name, carried).catch((err) => {
      console.warn('[raw] 兼容预览生成失败:', err);
      return null;
    });
    const carriedParams = pendingDirect?.params ?? null;
    pendingRawOpen = { kind: 'open', path, name, params: carriedParams };
    pendingDirect = null;
    rawDevelop.openDraft(authorized.locator, preview ?? undefined, carriedParams?.rawAdjust);
    return true;
  }

  async function openDirectSource(_origin: OpenOrigin, path: string, name: string): Promise<boolean> {
    const buffer = pendingDirect?.buffer ?? await window.api.readBuffer(path);
    const saved = pendingDirect?.params ?? null;
    pendingDirect = null;
    await loadImageObject(path, name, buffer);
    await restoreLoadedParams(saved);
    return true;
  }

  const sourceRouter = createSourceRouter({ openDraft: openRawDraft, openDirect: openDirectSource });

  /**
   * 所有入口统一走这里：RAW 先进开发窗口，JPEG/PNG/TIFF 直接进主编辑器。
   * buffer 只在调用方已经有字节时传入（拖放、会话条目），否则按授权路径读取。
   */
  async function openSource(path: string, name: string, origin: OpenOrigin,
    options?: { buffer?: ArrayBuffer | null; params?: Partial<EditParams> | null }): Promise<boolean> {
    pendingDirect = { buffer: options?.buffer ?? null, params: options?.params ?? null };
    try {
      const opened = await sourceRouter.open(path, name, origin);
      if (!opened) { pendingDirect = null; pendingRawOpen = null; }
      return opened;
    } catch (err) {
      pendingDirect = null;
      pendingRawOpen = null;
      console.error('[open] 打开失败:', err);
      toast('error', t('msg.openImageFail', { v: err instanceof Error ? err.message : String(err) }));
      return false;
    }
  }

  /** 草稿窗口确认：先准备首屏并预热 RAW，全部成功后在一个同步边界内提交。 */
  async function confirmRawDraft(candidate: RawDevelopedSource, draftAdjust?: RawAdjustParams): Promise<void> {
    const pending = pendingRawOpen;
    pendingRawOpen = null;
    if (!pending) return;
    const nextRawAdjust = normalizeRawAdjustParams(draftAdjust);
    if (pending.kind === 'redevelop') {
      try {
        await adoptRawDevelopedSource(candidate);
        const current = normalizeRawAdjustParams(params.rawAdjust);
        if (JSON.stringify(current) !== JSON.stringify(nextRawAdjust)) mutate(p => { p.rawAdjust = { ...nextRawAdjust }; });
      }
      catch (err) {
        console.error('[raw] 重新开发采用失败:', err);
        toast('error', t('msg.openImageFail', { v: err instanceof Error ? err.message : String(err) }));
      }
      return;
    }
    let prepared: PreparedImageObject | null = null;
    try {
      const buffer = await window.api.readBuffer(pending.path);
      prepared = await prepareImageObject(pending.path, pending.name, buffer);
      await adoptRawDevelopedSource(candidate, {
        preview: prepared.decoded.bitmap,
        beforeCommit: () => {
          if (!prepared) throw new Error('RAW_PREPARED_IMAGE_MISSING');
          commitPreparedImage(prepared);
          prepared = null;
        },
      });
      await restoreLoadedParams(pending.params);
      params.rawAdjust = { ...nextRawAdjust };
    } catch (err) {
      prepared?.decoded.bitmap.close();
      console.error('[raw] 采用失败:', err);
      toast('error', t('msg.openImageFail', { v: err instanceof Error ? err.message : String(err) }));
    }
  }

  /** Opens the current RAW reference as a draft without reloading or resetting the editor. */
  function openCurrentRawDevelopment(): boolean {
    if (meta.value?.sourceFormat !== 'raw') return false;
    const active = rawAdoption.returnToDraft();
    const ref = normalizeRawDevelopment(active?.ref ?? params.rawDevelopment);
    if (!ref?.sourceId || !ref.fingerprint) return false;
    rawDevelop.openDraft({
      sourceId: ref.sourceId,
      fingerprint: { ...ref.fingerprint },
      name: imageName.value || 'RAW',
    }, ref.lastPreview ?? undefined, params.rawAdjust);
    rawDevelop.setQuality(ref.development.quality);
    rawDevelop.setHighBitDepth(ref.development.highBitDepth);
    pendingRawOpen = { kind: 'redevelop' };
    return true;
  }

  /** 草稿窗口取消：清掉待用路径，主编辑器一动不动。 */
  function cancelRawDraftOpen(): void { pendingRawOpen = null; }

  async function openPicker(): Promise<boolean> {
    try {
      const results = await window.api.openImages(false);
      if (!results || results.length === 0) return false;
      // 选择对话框只回路径；RAW 会先进开发窗口，字节等到确认后再读
      return await openSource(results[0].path, results[0].name, 'picker');
    } catch (err) {
      // 以前这里直接 void 掉，读盘/解码失败会静默无提示，看起来就是「导入后画布全黑」。
      console.error('[open] 图片打开失败:', err);
      toast('error', t('msg.openImageFail', { v: err instanceof Error ? err.message : String(err) }));
      return false;
    }
  }

  function resetParamsInternal(): void {
    const d = cloneParams(defaultEditParams);
    Object.assign(params, d);
    params.geometry = d.geometry;
    params.adjust = d.adjust;
    clearEnhanceSession();
    params.curve = d.curve;
    params.hsl = d.hsl;
    params.colorGrade = d.colorGrade;
    params.logWheels = d.logWheels;
    params.effects = d.effects;
    params.gradation = d.gradation;
    params.gradations = d.gradations;
    params.qualifier = d.qualifier;
    params.tonemap = d.tonemap;
    params.colorPad = d.colorPad;
    params.lut = d.lut;
    params.blend = d.blend;
    selectedBlendId.value = null;
    wmSeq++;
    delete params.watermark;
    wmPreviewUrl.value = null;
    wmPreviewStale.value = false;
    history.past = [];
    history.future = [];
    refreshHistoryFlags();
    externalLut.value = null;
    lutData.value = null;
    lutVersion.value++;
    clearPromptSession();
  }

  /** 切换图片（批量列表双击等场景） */
  async function switchTo(item: BatchItem): Promise<void> {
    // 批量列表只存路径：RAW 先进开发窗口，其余按已授权路径读取字节
    await openSource(item.path, item.name, 'batch');
  }

  /** 会话条切换：当前编辑暂存到条目，目标图经统一路由打开并恢复其参数 */
  async function openSessionImage(index: number): Promise<void> {
    const target = sessionImages.value[index];
    if (!target || target.path === imagePath.value) return;
    const curIdx = sessionImages.value.findIndex((x) => x.path === imagePath.value);
    if (curIdx >= 0) sessionImages.value[curIdx].params = cloneParams(params);
    // 有路径图不常驻字节：交给路由按路径重读；无路径图（剪贴板等）用保留的字节。
    // RAW 会在开发窗口确认后才恢复参数，所以 params 随请求一起带过去。
    await openSource(target.path, target.name, 'session', {
      buffer: target.buffer ? target.buffer.slice(0) : null,
      params: target.params as Partial<EditParams> | null,
    });
  }

  function removeSessionImage(index: number): void {
    const removed = sessionImages.value[index];
    if (!removed) return;
    const removedIsCurrent = removed.path === imagePath.value;
    sessionImages.value.splice(index, 1);
    // 删的不是当前图：画面与当前图保持不变
    if (!removedIsCurrent) return;
    // 删的是当前图：切到相邻图（splice 后 index 即原下一张），没有下一张取最后一张；
    // 一张不剩则清空画布。
    if (sessionImages.value.length > 0) {
      const nextIndex = Math.min(index, sessionImages.value.length - 1);
      void openSessionImage(nextIndex);
    } else {
      closeImage();
    }
  }

  watch(
    params,
    () => {
      if (hasImage.value) scheduleSessionSave();
    },
    { deep: true }
  );

  function closeImage(): void {
    void rawWorkflow.disable().catch(() => rawWorkflow.fallback('RAW_CACHE_UNAVAILABLE'));
    previewBitmap.value?.close();
    previewBitmap.value = null;
    sourceBuffer.value = null;
    meta.value = null;
    imagePath.value = null;
    imageName.value = '';
    clearAiMasks();
    resetAiMaskKeyCache();
    resetParamsInternal();
    // 关键：同时删除持久化的会话文件。
    // 只清内存的话，下次启动 restoreSession() 仍会读回旧图——等于没关掉。
    void window.api?.session?.clear?.();
  }

  return {
    // state
    imagePath, imageName, sourceBuffer, meta, previewBitmap, hasImage,
    params, canUndo, canRedo,
    rawHigh, rawSource, prepareRawHighBitDepth, confirmRawHighBitDepth, denyRawHighBitDepth,
    disableRawHighBitDepth, purgeRawCache, refreshRawCacheUsage, reportRawRender,
    rawCacheSettings, changeRawCacheLocation, refreshRawCacheSettings, setRawCacheQuota, resetRawCacheLocation,
    view, showOriginal, dominantHue, dominantChroma, setDominantColor,
    builtinLuts, externalLut, lutData, lutVersion, lutLoading, currentLutName,
    userLuts, loadUserLuts, importUserLuts, selectUserLut, renameUserLut, categorizeUserLut, removeUserLut,
    exportOptions, exporting, exportProgress, cancelExport, buildNativePixel,
    wmPreviewUrl, wmPreviewStale, registerEditedCapture, registerAnalyzeCapture, registerScopeFrameCapture, requestScopeFrame, scheduleWmPreview, captureEditedBitmap,
    registerRawRendererPreflight,
    registerAiInputCapture, captureAiInputDataUrl, registerAiResultSink, setAiResultBitmap,
    setWatermarkEnabled, openCwmStudio, applyCwmResult, clearWatermark, refreshWmPreview,
    // history / mutate
    mutate, saveSnapshot, endScrub, scheduleCommit, undoEdit, redoEdit,
    uiTab, historyRows, historyIndex, jumpToHistory, withLabel,
    setShowOriginal, resetView,
    // lut
    selectBuiltin, loadExternalCube, setLutStrength, removeLut, syncLutFromParams,
    // presets / clipboard / copy-paste / lut-export / session / brush
    applyPreset, copyToClipboard, copyEdits, pasteEdits, exportLutCube,
    exportParamsXmp, importParamsXmp,
    paintBrushId, brushRadius, brushHardness, setPaintBrush, brushBeginStroke, brushAddPoint, brushEndStroke,
    sessionImages, openSessionImage, removeSessionImage, restoreSession, openRecent, saveSessionNow,
    // 挑片标记
    markOf, setRating, cycleFlag, filmFilter, visibleSessionImages,
    // geometry
    rotate90, toggleFlipH, toggleFlipV, setCrop, resetCrop, resetGeometryAll, resetAdjust, resetColorAll,
    setSoftProof,
    autoEnhancing, autoEnhanceApplied, autoEnhanceStrength, applyAutoEnhance, setAutoEnhanceStrength, resetAutoEnhance,
    aiEnhanceTemplate, aiEnhanceTemplates, applyAiEnhance,
    // 参数化色调曲线 + 一键转档
    applyRawToneConvert, mutateToneCurve, resetToneCurve,
    promptEnhanceActive, promptStrength, promptLabel, applyPromptStyle, setPromptStrength, resetPromptStyle,
    // 多局部蒙版
    selectedGradId, addGradation, addAiGradation, generateMaskByAi, aiMaskBusy, startRelight, relightBusy, setRelightField, setRelightEnabled, startFaceRefine, faceRefineBusy, faceDetectInfo, setFaceRefineField, setFaceRefineEnabled,
    // 液化 / 身形塑形
    liquifyActive, liquifyTool, liquifyBrushSize, liquifyDensity, liquifyStrength,
    setLiquifyTool, setLiquifyBrushSize, setLiquifyDensity, setLiquifyStrength, setLiquifyEnabled, setLiquifyAmount,
    toggleLiquifyActive, liquifyBeginStroke, liquifyAddPoint, liquifyEndStroke, undoLiquifyStroke, clearLiquify,
    retouchActive, retouchKind, retouchRadius, retouchHardness, retouchOpacity, retouchAnchor,
    setRetouchKind, setRetouchRadius, setRetouchHardness, setRetouchOpacity, setRetouchEnabled,
    toggleRetouchActive, setRetouchAnchor, clearRetouchAnchor,
    retouchBeginStroke, retouchAddPoint, retouchEndStroke, undoRetouchStroke, clearRetouch,
    removeGradation, duplicateGradation, selectGradation, mutateGrad,
    // 多重图片叠加
    selectedBlendId, selectedBlendLayer, addBlendLayerFromPicker, addBlendLayer, selectBlendLayer,
    mutateBlendLayer, removeBlendLayer, duplicateBlendLayer, moveBlendLayer, toggleBlendLayerVisible,
    setBlendEnabled, setBlendPosition, setBlendMode,
    // picker / split / clip / mode / zoom / export / project
    pickerActive, togglePicker, cancelPicker, applyWhiteBalance,
    qualifierPicker, toggleQualifierPicker, applyQualifierHue,
    levelsPicker, toggleLevelsPicker, cancelLevelsPicker, applyLevelsSample,
    splitCompare, splitX, clipWarn, toggleSplitCompare, setSplitX, toggleClipWarn,
    mode, cropAspect, cropGuide, cycleCropGuide, setMode, setCropAspect, zoomBy,
    exportCurrent, saveProjectFile, openProjectFile,
    // image
    openPicker, loadImageObject, switchTo, closeImage,
    // 统一打开路由 + RAW 开发窗口
    openSource, confirmRawDraft, cancelRawDraftOpen,
    upgradeRawToFull, rawBusy, rawProgress, rawPhase, rawError, autoRawFull, setAutoRawFull,
    // 非破坏性 RAW 开发窗口：原子采用与返回草稿
    adoptRawDevelopedSource, returnToRawDevelopment, openCurrentRawDevelopment, cancelRawAdoption, releaseRawAdoption,
    matchBusy, matchActive, matchRefName, matchRefThumb, matchStrength,
    pickMatchReference, applyColorMatch, setMatchStrength, clearColorMatch,
    versions, saveVersion, loadVersion, removeVersion,
    stills, grabStill, applyStill, removeStill,
  };
});
