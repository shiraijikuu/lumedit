import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { RawCacheService, type RawCacheOptions } from './rawCache';
import type { RawCacheConsent, RawCacheOffer, RawCacheUsage } from '../src/core/raw/rawWorkflow';
import type { RawCacheSettingsStore } from './rawCacheSettings';
import { DEFAULT_RAW_CACHE_QUOTA } from './rawCacheSettings';

export interface RawCacheSetupOptions extends Omit<RawCacheOptions, 'cacheDir'> {
  /** Built-in location root: LumEditData/raw. Used whenever the user has not moved the cache. */
  defaultDir: string;
}

/**
 * Owns the single RAW cache instance.
 *
 * The old contract required a native folder picker before anything could be
 * decoded, which meant every fresh session started with "choose a location and
 * confirm" even though 99% of users never want to touch it. Now the built-in
 * location under LumEditData is the default and needs no consent step; the picker
 * only exists for users who deliberately move the cache elsewhere.
 *
 * A native picker result still never reaches the renderer: it becomes a one-use
 * token, and only the confirmed location string is reported back.
 */
export class RawCacheSetup {
  service: RawCacheService | undefined;
  private offer: { token: string; cacheDir: string } | null = null;
  private location: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly options: RawCacheSetupOptions,
    private readonly settings: RawCacheSettingsStore,
  ) {}
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work); this.queue = result.catch(() => {}); return result;
  }
  /** Built-in root. Reported to the UI as a friendly label rather than an absolute path. */
  get builtInLocation(): string { return path.join(this.options.defaultDir, 'raw-v1'); }
  /**
   * One place that maps a saved user choice to the directory the service owns.
   * A custom location is the folder the user picked; the cache itself lives in
   * `<picked>/LumEdit-RAW/cache`, so both sides must agree on that shape.
   */
  private cacheDirFor(location: string | null): string {
    return location ? path.join(location, 'LumEdit-RAW', 'cache') : this.options.defaultDir;
  }
  /** Where the cache actually lives right now, whether or not it has been opened yet. */
  get resolvedLocation(): string {
    return path.join(this.cacheDirFor(this.settings.read().location), 'raw-v1');
  }
  async select(pick: () => Promise<string | null>): Promise<RawCacheOffer | null> {
    this.offer = null;
    const selected = await pick();
    if (!selected) return null;
    const cacheDir = path.join(selected, 'LumEdit-RAW', 'cache');
    const token = randomUUID(); this.offer = { token, cacheDir };
    return { token, location: path.join(cacheDir, 'raw-v1') };
  }
  configure(config: RawCacheConsent): Promise<RawCacheUsage> {
    return this.serial(() => this.configureInternal(config));
  }
  /**
   * Enable with the built-in (or previously saved) location. No token, no dialog.
   * This is the path every ordinary RAW open takes now.
   */
  enableDefault(quotaBytes?: number): Promise<RawCacheUsage> {
    return this.configure({ enabled: true, quotaBytes: quotaBytes ?? this.settings.read().quotaBytes });
  }
  private async configureInternal(config: RawCacheConsent): Promise<RawCacheUsage> {
    if (!config || typeof config.enabled !== 'boolean' || Object.keys(config).some(k => !['enabled', 'quotaBytes', 'token'].includes(k)))
      throw new Error('invalid RAW cache configuration');
    if (!config.enabled) {
      this.offer = null; await this.service?.configure({ enabled: false }); return this.usage();
    }
    const settings = this.settings.read();
    const quota = config.quotaBytes ?? settings.quotaBytes ?? DEFAULT_RAW_CACHE_QUOTA;
    // A token means the user just picked a folder; without one we stay on the
    // saved location or fall back to the built-in one.
    const offer = this.offer;
    this.offer = null;
    let cacheDir: string;
    if (config.token) {
      if (!offer || config.token !== offer.token) throw new Error('RAW cache confirmation required');
      cacheDir = offer.cacheDir;
    } else {
      cacheDir = this.cacheDirFor(settings.location);
    }
    if (this.service && this.location !== cacheDir) {
      // Moving the cache drops the old derived data instead of refusing to move.
      // Everything in it can be regenerated from the RAW files themselves.
      await this.service.configure({ enabled: false });
      await this.service.purge().catch(() => ({ reclaimedBytes: 0 }));
      this.service = undefined;
    }
    if (!this.service) {
      this.service = new RawCacheService({ ...this.options, cacheDir }); this.location = cacheDir;
    }
    await this.service.configure({ enabled: true, quotaBytes: quota });
    if (config.token) this.settings.update({ quotaBytes: quota, location: path.dirname(path.dirname(cacheDir)) });
    else this.settings.update({ quotaBytes: quota });
    return this.usage();
  }
  /** Quota-only change that keeps the current location. */
  setQuota(quotaBytes: number): Promise<RawCacheUsage> {
    return this.configure({ enabled: true, quotaBytes });
  }
  /** Return to the built-in location, discarding whatever the user had elsewhere. */
  resetLocation(): Promise<RawCacheUsage> {
    return this.serial(async () => {
      this.settings.update({ location: null });
      if (this.service) {
        await this.service.configure({ enabled: false });
        await this.service.purge().catch(() => ({ reclaimedBytes: 0 }));
        this.service = undefined; this.location = null;
      }
      return this.configureInternal({ enabled: true, quotaBytes: this.settings.read().quotaBytes });
    });
  }
  async usage(): Promise<RawCacheUsage> {
    return this.service ? this.service.usage() : { enabled: false, quotaBytes: this.settings.read().quotaBytes, committedBytes: 0, stagingBytes: 0, entries: 0 };
  }
  async purge(): Promise<{ reclaimedBytes: number }> {
    return this.serial(async () => {
      await this.configureInternal({ enabled: false });
      return this.service ? this.service.purge() : { reclaimedBytes: 0 };
    });
  }
}
