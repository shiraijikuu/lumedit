import { validateRawManifest } from './rawManifest';
import type { RawSourceRef, RawSourceState } from './rawTypes';
import type { RawHighBitDepthRequest, RawHighBitDepthResponse } from './rawDecodeTypes';

export interface RawSettings {
  version: 1; enabled: boolean; source: RawSourceRef | null; fallbackReason: string | null;
  /** Advisory quota only; no persisted path/token can authorize a new session. */
  cachePolicy?: { version: 1; quotaBytes: number };
}
/** Edit parameters are an acyclic object/array tree. Preserve optional undefined fields while unwrapping proxies. */
export function snapshotRawParameters<T>(value: T): T {
  if (Array.isArray(value)) return value.map(item => snapshotRawParameters(item)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, snapshotRawParameters(item)])) as T;
  return value;
}
export function normalizeRawSettings(input: unknown): RawSettings {
  const disabled: RawSettings = { version: 1, enabled: false, source: null, fallbackReason: null };
  if (input == null) return disabled;
  const value = input as Partial<RawSettings>;
  if (value.version !== 1) return { ...disabled, fallbackReason: 'raw-settings-version-unsupported' };
  let source: RawSourceRef | null = null;
  try {
    if (value.source) {
      const manifest = validateRawManifest(value.source.manifest);
      source = { manifest: { ...manifest, tiles: manifest.tiles.map(tile => ({ ...tile })) } };
    }
  }
  catch { return { ...disabled, fallbackReason: 'raw-manifest-unsupported' }; }
  const quota = value.cachePolicy?.quotaBytes;
  return { version: 1, enabled: value.enabled === true, source: value.enabled === true ? source : null,
    fallbackReason: typeof value.fallbackReason === 'string' ? value.fallbackReason.slice(0, 160) : null,
    ...(value.cachePolicy?.version === 1 && Number.isSafeInteger(quota) && quota! > 0
      ? { cachePolicy: { version: 1, quotaBytes: quota! } as const } : {}) };
}
export interface RawCacheOffer { token: string; location: string }
export interface RawCacheUsage { enabled: boolean; quotaBytes: number; committedBytes: number; stagingBytes: number; entries: number }
export interface RawCacheConsent { enabled: boolean; quotaBytes?: number; token?: string }
/**
 * What the RAW panel shows about the cache. `builtIn` means the user has not
 * moved it, so the panel can say "application data folder" instead of dumping a
 * path they never chose.
 */
export interface RawCacheSettingsView {
  quotaBytes: number;
  location: string;
  builtIn: boolean;
  defaultQuotaBytes: number;
  usage: RawCacheUsage;
}
export interface RawWorkflowBridge {
  select(): Promise<RawCacheOffer | null>;
  configure(config: RawCacheConsent): Promise<RawCacheUsage>;
  usage(): Promise<RawCacheUsage>;
  purge(): Promise<{ reclaimedBytes: number }>;
  decode(jobId: string, request: RawHighBitDepthRequest): Promise<RawHighBitDepthResponse>;
  cancel(jobId: string): Promise<boolean>;
  /** Optional so headless tests can construct a workflow without a settings surface. */
  settings?(): Promise<RawCacheSettingsView>;
}
export interface RawWorkflowState {
  enabled: boolean; status: RawSourceState; source: RawSourceRef | null; reason: string | null;
  setup: RawCacheOffer | null; usage: RawCacheUsage | null; reclaimedBytes: number | null;
  progress: number; phase: string; jobId: string | null; renderMode: string | null;
  location: string | null;
}
/** Explicit consent owns all write/decode transitions; construction and migration do no IO. */
export class RawWorkflow {
  state: RawWorkflowState;
  private generation = 0;
  private configured = false;
  constructor(private readonly api: RawWorkflowBridge, wrap: (state: RawWorkflowState) => RawWorkflowState = s => s) {
    this.state = wrap({ enabled: false, status: 'disabled', source: null, reason: null, setup: null,
      usage: null, reclaimedBytes: null, progress: 0, phase: '', jobId: null, renderMode: null, location: null });
  }
  async prepare(): Promise<void> {
    const generation = ++this.generation;
    this.state.setup = null;
    try {
      const setup = await this.api.select();
      if (generation === this.generation) this.state.setup = setup;
    } catch { if (generation === this.generation) this.fallback('RAW_CACHE_UNAVAILABLE'); }
  }
  deny(): void { ++this.generation; this.state.setup = null; }
  async enable(quotaBytes: number, rawPath: string, quality: 'fast' | 'high' = 'high', frame?: RawHighBitDepthRequest['frame']): Promise<void> {
    // A pending offer means the user just moved the cache with the native picker;
    // otherwise we enable at the built-in location, which needs no confirmation.
    const offer = this.state.setup;
    if (!Number.isSafeInteger(quotaBytes) || quotaBytes <= 0 || !rawPath) {
      this.fallback('RAW_CACHE_CONFIRMATION_REQUIRED'); return;
    }
    const generation = ++this.generation;
    this.state.setup = null;
    this.state.reason = null; this.state.source = null; this.state.progress = 0;
    const jobId = `raw_${Date.now()}_${generation}`;
    this.state.jobId = jobId;
    try {
      // Configure precedes decode. The token is only present when the user picked
      // a new folder; without it main resolves the saved or built-in location.
      this.configured = true;
      const usage = await this.api.configure({ enabled: true, quotaBytes, ...(offer ? { token: offer.token } : {}) });
      if (generation !== this.generation) { await this.api.configure({ enabled: false }); return; }
      this.state.usage = usage; this.state.enabled = true; this.state.status = 'preparing';
      this.state.location = offer?.location ?? (await this.api.settings?.().catch(() => null))?.location ?? null;
      const result = await this.api.decode(jobId, { enabled: true, rawPath, quality, frame });
      if (generation !== this.generation) return;
      if (!result.ok) throw new Error(result.error);
      this.state.source = { manifest: validateRawManifest(result.source.manifest) };
      this.state.status = 'ready'; this.state.progress = 1;
    } catch (error) {
      if (generation !== this.generation) return;
      // Configuration failures never set enabled; decode failures retain explicit user consent.
      this.fallback(error instanceof Error && /^RAW_[A-Z_]+$/.test(error.message) ? error.message : 'RAW_SOURCE_UNAVAILABLE');
    } finally { if (generation === this.generation) this.state.jobId = null; }
  }
  progress(value: { jobId: string; phase: string; ratio: number }): void {
    if (value.jobId !== this.state.jobId || !this.state.enabled || !Number.isFinite(value.ratio)) return;
    this.state.progress = Math.max(0, Math.min(1, value.ratio)); this.state.phase = value.phase;
  }
  /**
   * Swaps in an already preflighted source without starting a decode.
   * Synchronous by contract: the adoption coordinator commits inside its
   * uninterruptible section, so this must validate before assigning and never throw
   * after mutating state. The argument is accepted structurally because the renderer
   * hands over a deeply-readonly snapshot; validateRawManifest rebuilds a mutable copy.
   */
  adoptSource(source: { readonly manifest: unknown }): void {
    const manifest = validateRawManifest(source.manifest);
    ++this.generation;
    this.state.source = { manifest };
    this.state.enabled = true;
    this.state.status = 'ready';
    this.state.reason = null;
    this.state.jobId = null;
    this.state.phase = '';
    this.state.progress = 1;
  }
  /**
   * Returns to the embedded/compatibility preview after re-development. Cache
   * consent is retained so other images keep their configured location.
   */
  adoptCompatibility(reason: string): void {
    ++this.generation;
    this.state.source = null;
    this.state.enabled = false;
    this.state.status = 'preview';
    this.state.reason = reason;
    this.state.jobId = null;
    this.state.phase = '';
    this.state.progress = 0;
  }
  fallback(reason: string): void { this.state.status = 'fallback'; this.state.reason = reason; }
  rendered(mode: string, reason: string): void {
    this.state.renderMode = mode;
    if (!this.state.enabled || !this.state.source) return;
    this.state.status = mode === 'rgba8-fallback' || mode === 'unavailable' ? 'fallback' : 'ready';
    this.state.reason = reason;
  }
  async disable(): Promise<void> {
    ++this.generation;
    const jobId = this.state.jobId;
    this.state.enabled = false; this.state.source = null; this.state.status = 'disabled';
    this.state.reason = null; this.state.jobId = null; this.state.setup = null; this.state.renderMode = null;
    if (jobId) await this.api.cancel(jobId).catch(() => false);
    if (this.configured) {
      // Main aborts all jobs before disabling the cache; no new tile writes are accepted afterward.
      await this.api.configure({ enabled: false }); this.configured = false;
    }
  }
  async refreshUsage(): Promise<void> { this.state.usage = await this.api.usage(); }
  async purge(): Promise<void> {
    await this.disable();
    const result = await this.api.purge();
    this.state.reclaimedBytes = result.reclaimedBytes; await this.refreshUsage();
  }
}
