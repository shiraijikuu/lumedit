import { reactive } from 'vue';
import { defineStore } from 'pinia';
import { validatePreview, type RawDevelopedSource, type RawDevelopmentPreview, type RawDevelopmentRef } from '@/core/raw/rawDevelopment';
import type {
  RawDevelopErrorCode,
  RawDevelopFailure,
  RawDraftDecodeResponse,
  RawLocator,
} from '@/core/raw/rawDecodeTypes';
import type { RawCacheOffer, RawCacheUsage } from '@/core/raw/rawWorkflow';
import { normalizeRawAdjustParams, type RawAdjustParams } from '@/core/raw/rawAdjustParams';

export type RawDraftStatus = 'idle' | 'decoding' | 'ready' | 'compatibility' | 'error';
export type RawDraftAction = 'retry' | 'relocate' | 'compatibility' | 'cancel';

export interface RawDevelopDependencies {
  decode: (jobId: string, request: { ref: RawDevelopmentRef; enabled: true; quality: 'fast' | 'high' }) => Promise<RawDraftDecodeResponse>;
  cancel: (jobId: string) => Promise<boolean>;
  relocate: (ref: RawDevelopmentRef) => Promise<{ ok: true; locator: RawLocator } | RawDevelopFailure>;
  selectCache?: () => Promise<RawCacheOffer | null>;
  configureCache?: (config: { enabled: true; token?: string; quotaBytes: number }) => Promise<RawCacheUsage>;
}

export interface RawDevelopState {
  open: boolean;
  locator: RawLocator | null;
  ref: RawDevelopmentRef | null;
  quality: 'fast' | 'high';
  highBitDepth: boolean;
  cacheOffer: RawCacheOffer | null;
  cacheUsage: RawCacheUsage | null;
  cacheQuotaBytes: number;
  compatibilityPreview: RawDevelopmentPreview | null;
  status: RawDraftStatus;
  failure: RawDevelopFailure['error'] | null;
  candidate: RawDevelopedSource | null;
  adjust: RawAdjustParams;
}

function refFor(locator: RawLocator, quality: 'fast' | 'high', highBitDepth: boolean): RawDevelopmentRef {
  return {
    version: 1,
    sourceId: locator.sourceId,
    fingerprint: { ...locator.fingerprint },
    development: { version: 1, quality, highBitDepth },
    manifest: null,
    state: 'stale',
    lastPreview: null,
    fallbackReason: 'raw-development-pending',
  };
}

/**
 * The embedded/compatibility preview is a valid import choice even before an
 * optional high-bit-depth draft has been decoded. Task 5 supplies its bounded
 * persisted preview; this draft candidate deliberately carries no editor data.
 */
function compatibilityCandidate(ref: RawDevelopmentRef, preview: RawDevelopmentPreview): RawDevelopedSource {
  return {
    // 预览浅拷贝成普通对象，理由同 rebuildRef：响应式代理不能跨进程。
    ref: { ...ref, state: 'compatibility', lastPreview: { ...preview }, fallbackReason: 'raw-development-compatibility' },
    source: null,
  };
}

function actionsFor(code: RawDevelopErrorCode | null): RawDraftAction[] {
  if (!code) return [];
  if (code === 'RAW_DECODE_CANCELLED') return ['retry', 'cancel'];
  if (code === 'RAW_SOURCE_MISSING' || code === 'RAW_SOURCE_MISMATCH' || code === 'RAW_SOURCE_UNAUTHORIZED') {
    return ['relocate', 'compatibility', 'cancel'];
  }
  if (code === 'RAW_CACHE_DISABLED' || code === 'RAW_CACHE_CAPACITY' || code === 'RAW_CACHE_PERMISSION' ||
      code === 'RAW_CACHE_UNAVAILABLE' || code === 'RAW_TILE_CORRUPT') return ['retry', 'compatibility', 'cancel'];
  return ['retry', 'compatibility', 'cancel'];
}

/** Draft-only RAW development state. It deliberately has no editor-store dependency. */
export function createRawDevelopController(deps: RawDevelopDependencies) {
  const state = reactive<RawDevelopState>({
    open: false, locator: null, ref: null, quality: 'high', highBitDepth: false,
    // 8 GB and the built-in location: the same defaults as the RAW panel, so the
    // draft window never asks a question the user has not asked to answer.
    cacheOffer: null, cacheUsage: null, cacheQuotaBytes: 8 * 1024 * 1024 * 1024, compatibilityPreview: null,
    status: 'idle', failure: null, candidate: null, adjust: normalizeRawAdjustParams(undefined),
  });
  let generation = 0;
  let activeJob: string | null = null;

  function rebuildRef(): RawDevelopmentRef | null {
    if (!state.locator) return null;
    const ref = refFor(state.locator, state.quality, state.highBitDepth);
    // 有界预览必须随参照一起走：缺了它，ready 参照会被归一化成 stale，
    // 工程保存后重开就只剩一个"需要重新开发"的空壳。
    // 必须浅拷贝成普通对象：state 里的值是 Vue 响应式代理，直接塞进去会让整个
    // ref 无法跨进程结构化克隆，解码时报 "An object could not be cloned"。
    if (state.compatibilityPreview) ref.lastPreview = { ...state.compatibilityPreview };
    state.ref = ref;
    return ref;
  }
  /** 跨 IPC 前必须脱掉响应式代理，否则 structuredClone 直接失败。 */
  function plainRef(ref: RawDevelopmentRef): RawDevelopmentRef {
    return JSON.parse(JSON.stringify(ref)) as RawDevelopmentRef;
  }
  function setCompatibilityPreview(preview: unknown): boolean {
    const ref = state.ref ?? rebuildRef();
    if (!ref) return false;
    try {
      const validated = validatePreview(preview);
      state.compatibilityPreview = validated;
      if (!state.highBitDepth) {
        state.status = 'compatibility'; state.failure = null;
        state.candidate = compatibilityCandidate(ref, validated);
      }
      return true;
    } catch {
      state.compatibilityPreview = null;
      if (!state.highBitDepth) setFailure({ code: 'RAW_DECODE_FAILED' });
      return false;
    }
  }
  function openDraft(locator: RawLocator, preview?: unknown, adjust?: unknown): void {
    generation++;
    state.open = true; state.locator = locator; state.quality = 'high'; state.highBitDepth = false;
    state.cacheOffer = null; state.cacheUsage = null;
    state.failure = null; state.compatibilityPreview = null; activeJob = null;
    state.adjust = normalizeRawAdjustParams(adjust);
    const ref = rebuildRef();
    state.status = 'idle'; state.candidate = null;
    if (ref) setCompatibilityPreview(preview);
  }
  /** Reopen a missing-source project in recovery mode while preserving its RAW adjustments. */
  function openRecovery(ref: RawDevelopmentRef, adjust?: unknown): void {
    generation++;
    state.open = true; state.locator = null; state.ref = plainRef(ref);
    state.quality = ref.development.quality; state.highBitDepth = ref.development.highBitDepth;
    state.cacheOffer = null; state.cacheUsage = null;
    state.compatibilityPreview = ref.lastPreview ? { ...ref.lastPreview } : null;
    state.candidate = null; state.status = 'error'; activeJob = null;
    state.adjust = normalizeRawAdjustParams(adjust);
    state.failure = { code: 'RAW_SOURCE_MISSING' };
  }
  function setQuality(quality: 'fast' | 'high'): void {
    if (state.status === 'decoding') return;
    state.quality = quality; state.failure = null;
    const ref = rebuildRef();
    if (!state.highBitDepth) state.candidate = ref && state.compatibilityPreview ? compatibilityCandidate(ref, state.compatibilityPreview) : null;
  }
  function setHighBitDepth(enabled: boolean): void {
    if (state.status === 'decoding') return;
    state.highBitDepth = enabled; state.failure = null; state.candidate = null;
    if (!enabled) { state.cacheOffer = null; state.cacheUsage = null; }
    const ref = rebuildRef();
    state.status = enabled ? 'idle' : 'compatibility';
    if (!enabled && state.compatibilityPreview) state.candidate = ref ? compatibilityCandidate(ref, state.compatibilityPreview) : null;
    if (!enabled && !state.compatibilityPreview) setFailure({ code: 'RAW_DECODE_FAILED' });
  }
  async function chooseCacheLocation(): Promise<void> {
    if (!state.highBitDepth || !deps.selectCache || state.status === 'decoding') return;
    const offer = await deps.selectCache();
    if (offer) state.cacheOffer = offer;
  }
  /**
   * 默认路径：直接在主进程已解析的位置上启用缓存，不弹选择器、不要令牌。
   * 只有用户明确「更改位置」时才走 cacheOffer + confirmCacheConsent。
   */
  async function ensureCache(): Promise<boolean> {
    if (!deps.configureCache) return true;
    if (state.cacheUsage?.enabled) return true;
    try {
      state.cacheUsage = await deps.configureCache({ enabled: true, quotaBytes: state.cacheQuotaBytes });
      return true;
    } catch { setFailure({ code: 'RAW_CACHE_PERMISSION' }); return false; }
  }
  async function confirmCacheConsent(): Promise<void> {
    const offer = state.cacheOffer;
    if (!state.highBitDepth || !offer || !deps.configureCache || state.status === 'decoding') return;
    try {
      state.cacheUsage = await deps.configureCache({ enabled: true, token: offer.token, quotaBytes: state.cacheQuotaBytes });
      state.failure = null;
    } catch { setFailure({ code: 'RAW_CACHE_PERMISSION' }); }
  }
  async function decodeDraft(): Promise<void> {
    const ref = rebuildRef();
    if (!state.open || !ref || !state.highBitDepth || state.status === 'decoding') return;
    if (!(await ensureCache())) return;
    const run = ++generation;
    const jobId = `raw-draft-${run}`;
    activeJob = jobId; state.status = 'decoding'; state.failure = null; state.candidate = null;
    const response = await deps.decode(jobId, { ref, enabled: true, quality: state.quality });
    if (run !== generation || !state.open) return;
    activeJob = null;
    if (!response.ok) { setFailure(response.error); return; }
    const ready: RawDevelopmentRef = {
      ...ref,
      manifest: { version: 1, id: response.source.manifest.cacheEntryId }, state: 'ready', fallbackReason: null,
    };
    state.ref = ready;
    state.candidate = { ref: ready, source: { manifest: response.source.manifest } };
    state.status = 'ready';
  }
  function setFailure(error: RawDevelopFailure['error']): void {
    state.failure = { code: error.code }; state.status = 'error'; state.candidate = null;
  }
  async function retryDraft(): Promise<void> { await decodeDraft(); }
  async function relocateDraft(): Promise<void> {
    if (!state.ref) return;
    const relocated = await deps.relocate(plainRef(state.ref));
    if (!relocated.ok) { setFailure(relocated.error); return; }
    state.locator = relocated.locator; state.failure = null; state.candidate = null; state.status = 'idle'; rebuildRef();
  }
  function chooseCompatibilityPreview(): void {
    if (!state.open) return;
    state.highBitDepth = false; state.failure = null;
    const ref = rebuildRef();
    if (ref && state.compatibilityPreview) {
      state.candidate = compatibilityCandidate(ref, state.compatibilityPreview);
      state.status = 'compatibility';
    } else setFailure({ code: 'RAW_DECODE_FAILED' });
  }
  function confirmDraft(): RawDevelopedSource | null {
    const candidate = (state.status === 'ready' || state.status === 'compatibility') ? state.candidate : null;
    if (candidate) { state.open = false; activeJob = null; }
    return candidate;
  }
  async function cancelDraft(): Promise<void> {
    generation++;
    const jobId = activeJob; activeJob = null;
    state.open = false; state.candidate = null; state.failure = null; state.status = 'idle';
    if (jobId) await deps.cancel(jobId).catch(() => false);
  }
  return { state, openDraft, openRecovery, setCompatibilityPreview, setQuality, setHighBitDepth, chooseCacheLocation, confirmCacheConsent, ensureCache, decodeDraft, setFailure, retryDraft, relocateDraft,
    chooseCompatibilityPreview, confirmDraft, cancelDraft, actionsForFailure: () => actionsFor(state.failure?.code ?? null) };
}

export const useRawDevelopStore = defineStore('rawDevelop', () => createRawDevelopController({
  decode: (jobId, request) => window.api.decodeRawDraft(jobId, request),
  cancel: jobId => window.api.cancelRawHighBitDepth(jobId),
  relocate: ref => window.api.relocateRawSource(ref),
  selectCache: () => window.api.rawCache.select(),
  configureCache: config => window.api.rawCache.configure(config),
}));
