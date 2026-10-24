import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { RawCacheService, type RawCacheOptions } from './rawCache';
import type { RawCacheConsent, RawCacheOffer, RawCacheUsage } from '../src/core/raw/rawWorkflow';

/** Native picker result stays in main; renderer can only confirm a one-use offer. */
export class RawCacheSetup {
  service: RawCacheService | undefined;
  private offer: { token: string; cacheDir: string } | null = null;
  private location: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly options: Omit<RawCacheOptions, 'cacheDir'>) {}
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work); this.queue = result.catch(() => {}); return result;
  }
  async select(pick: () => Promise<string | null>): Promise<RawCacheOffer | null> {
    this.offer = null;
    const selected = await pick();
    if (!selected) return null;
    const cacheDir = path.join(selected, 'LumEdit-RAW', 'cache');
    if (this.service && cacheDir !== this.location && (await this.service.usage()).committedBytes > 0)
      throw new Error('purge existing RAW cache before changing location');
    const token = randomUUID(); this.offer = { token, cacheDir };
    return { token, location: path.join(cacheDir, 'raw-v1') };
  }
  configure(config: RawCacheConsent): Promise<RawCacheUsage> {
    return this.serial(() => this.configureInternal(config));
  }
  private async configureInternal(config: RawCacheConsent): Promise<RawCacheUsage> {
    if (!config || typeof config.enabled !== 'boolean' || Object.keys(config).some(k => !['enabled', 'quotaBytes', 'token'].includes(k)))
      throw new Error('invalid RAW cache configuration');
    if (!config.enabled) {
      this.offer = null; await this.service?.configure({ enabled: false }); return this.usage();
    }
    const offer = this.offer;
    this.offer = null;
    if (!offer || config.token !== offer.token) throw new Error('RAW cache confirmation required');
    if (this.service && this.location !== offer.cacheDir) await this.service.configure({ enabled: false });
    if (!this.service || this.location !== offer.cacheDir) {
      this.service = new RawCacheService({ ...this.options, cacheDir: offer.cacheDir }); this.location = offer.cacheDir;
    }
    await this.service.configure({ enabled: true, quotaBytes: config.quotaBytes });
    return this.usage();
  }
  async usage(): Promise<RawCacheUsage> {
    return this.service ? this.service.usage() : { enabled: false, quotaBytes: 0, committedBytes: 0, stagingBytes: 0, entries: 0 };
  }
  async purge(): Promise<{ reclaimedBytes: number }> {
    return this.serial(async () => {
      await this.configureInternal({ enabled: false });
      return this.service ? this.service.purge() : { reclaimedBytes: 0 };
    });
  }
}
