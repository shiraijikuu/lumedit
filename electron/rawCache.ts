// Main-owned, derived-only storage. No source filenames or arbitrary paths enter this API.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tileByteLength, validateRawManifest } from '../src/core/raw/rawManifest';
import type { RawSourceManifest, RawTileDescriptor } from '../src/core/raw/rawTypes';

export type RawCacheVolume = 'fixed' | 'removable' | 'network' | 'unknown';
export interface RawCacheOptions {
  /** Main supplies DataDirManager.cacheDir(); never accepted from a tile request. */
  cacheDir: string;
  forbiddenRoots?: string[];
  policy?: { allowNetwork?: boolean; allowRemovable?: boolean };
  inspectVolume?: (root: string) => Promise<RawCacheVolume>;
  minFreeBytes?: number;
  now?: () => number;
}
export interface RawCacheConfiguration { enabled: boolean; quotaBytes?: number }
interface EntryUsage { id: string; bytes: number; lastUsed: number }
const OWNER = 'lumedit-derived-raw-v1\n';
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const RESERVED = /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/i;
const MAX_TILE_BYTES = 256 * 256 * 6;
const MAX_MANIFEST_BYTES = 1024 * 1024;
function validId(id: string): void {
  if (typeof id !== 'string' || !ID.test(id) || RESERVED.test(id)) throw new TypeError('invalid RAW cache ID');
}
function positiveBytes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new RangeError('explicit positive cache quota required');
  return value;
}
function within(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
async function exists(file: string): Promise<boolean> {
  try { await fs.lstat(file); return true; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
/** Fail closed for junctions/symlinks, including existing ancestors of a new root. */
async function noLinks(file: string): Promise<void> {
  let current = path.resolve(file);
  for (;;) {
    try {
      if ((await fs.lstat(current)).isSymbolicLink()) throw new Error('RAW cache root/file cannot be a symlink');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}
async function boundedRead(file: string, max: number): Promise<Buffer> {
  await noLinks(file);
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > max) throw new Error('RAW cache file exceeds bounded read');
    // Fixed-length allocation remains bounded even if another process extends the file.
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw new Error('truncated RAW cache file');
      offset += bytesRead;
    }
    return data;
  } finally { await handle.close(); }
}
async function durableWrite(file: string, bytes: Uint8Array | string): Promise<void> {
  const handle = await fs.open(file, 'wx', 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
}
async function syncDirectory(dir: string): Promise<void> {
  // Windows does not support opening directories for fsync; file handles were synced above.
  if (process.platform === 'win32') return;
  const handle = await fs.open(dir, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}
function checksum(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }

/** Windows native drive classification also detects mapped network drives. Unknown fails closed. */
export async function inspectRawCacheVolume(root: string): Promise<RawCacheVolume> {
  if (/^[\\/]{2}/.test(root)) return 'network';
  if (process.platform !== 'win32' || !/^[A-Za-z]:/.test(root)) return 'unknown';
  const drive = root.slice(0, 2);
  try {
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `(Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive}'").DriveType`],
    { windowsHide: true, timeout: 10000, maxBuffer: 1024 });
    return ({ '2': 'removable', '3': 'fixed', '4': 'network' } as Record<string, RawCacheVolume>)[stdout.trim()] ?? 'unknown';
  } catch { return 'unknown'; }
}

export class RawCacheService {
  private readonly root: string;
  private enabled = false;
  private initialized = false;
  private quotaBytes = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly staged = new Map<string, Map<string, RawTileDescriptor>>();
  /**
   * Running byte totals, so a single tile write never has to walk the tree.
   * A 24MP source is 532 tiles: re-walking staging per tile is O(n^2) and used to
   * spend ~87s just on accounting. Resynced from disk at every entry boundary,
   * and eviction recomputes authoritatively before it deletes anything.
   */
  private stagingBytes = 0;
  private committedBytes = 0;
  /** Reference counts for committed entries that a renderer is actively using. */
  private readonly pins = new Map<string, number>();
  constructor(private readonly options: RawCacheOptions) {
    this.root = path.join(options.cacheDir, 'raw-v1'); // pure computation; no disk access until opt-in
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }
  private validateRoot(): void {
    const input = this.options.cacheDir;
    if (typeof input !== 'string' || !path.isAbsolute(input) || input.includes('\0') ||
        input.split(/[\\/]/).includes('..') || path.resolve(input) === path.parse(path.resolve(input)).root ||
        /^\\\\[?.]\\/.test(input) || input.split(/[\\/]/).some((part) => /[. ]$/.test(part))) {
      throw new Error('unsafe RAW cache root (absolute path without traversal required)');
    }
    if (/^[\\/]{2}/.test(input) && !this.options.policy?.allowNetwork) throw new Error('network RAW cache root denied');
    if (this.options.forbiddenRoots?.some((assetRoot) => within(assetRoot, this.root))) {
      throw new Error('RAW cache root overlaps forbidden install assets');
    }
  }
  private async ownedRoot(): Promise<boolean> {
    this.validateRoot();
    await noLinks(this.root);
    if (!(await exists(this.root))) return false;
    const owner = await boundedRead(path.join(this.root, '.owner'), OWNER.length);
    if (owner.toString() !== OWNER) throw new Error('unowned RAW cache root');
    return true;
  }
  private async ready(): Promise<void> {
    if (!this.enabled || !this.initialized) throw new Error('RAW cache disabled or not configured');
    if (!(await this.ownedRoot())) throw new Error('RAW cache root missing');
  }
  configure(config: RawCacheConfiguration): Promise<void> {
    return this.serial(async () => {
      if (!config || typeof config.enabled !== 'boolean' || Object.keys(config).some((key) => !['enabled', 'quotaBytes'].includes(key))) {
        throw new TypeError('invalid RAW cache configuration');
      }
      if (!config.enabled) {
        this.enabled = false;
        if (this.initialized && await this.ownedRoot()) {
          await noLinks(path.join(this.root, 'staging'));
          await fs.rm(path.join(this.root, 'staging'), { recursive: true, force: true });
        }
        this.staged.clear();
        this.pins.clear();
        this.stagingBytes = 0;
        this.committedBytes = 0;
        this.initialized = false;
        return;
      }
      const quota = positiveBytes(config.quotaBytes);
      this.validateRoot();
      const volume = await (this.options.inspectVolume ?? inspectRawCacheVolume)(this.options.cacheDir);
      if (volume !== 'fixed' && !(volume === 'network' && this.options.policy?.allowNetwork) &&
          !(volume === 'removable' && this.options.policy?.allowRemovable)) throw new Error('RAW cache volume/media denied');
      await noLinks(this.root);
      if (await exists(this.root)) await this.ownedRoot();
      else {
        await fs.mkdir(this.root, { recursive: true });
        await durableWrite(path.join(this.root, '.owner'), OWNER);
      }
      const staging = path.join(this.root, 'staging');
      await noLinks(staging);
      await noLinks(path.join(this.root, 'entries'));
      if (!this.initialized) {
        await fs.rm(staging, { recursive: true, force: true }); // abandoned crash/cancellation data
        this.staged.clear();
        this.stagingBytes = 0;
      }
      await fs.mkdir(staging, { recursive: true });
      await fs.mkdir(path.join(this.root, 'entries'), { recursive: true });
      // First init of this process: the on-disk totals are unknown, so read them once.
      if (!this.initialized) this.committedBytes = (await this.committed()).reduce((sum, entry) => sum + entry.bytes, 0);
      await this.reserveCapacity(0, quota);
      this.quotaBytes = quota;
      this.initialized = this.enabled = true;
    });
  }
  createEntry(): Promise<string> {
    return this.serial(async () => {
      await this.ready();
      const id = randomUUID();
      await noLinks(path.join(this.root, 'staging'));
      await fs.mkdir(path.join(this.root, 'staging', id));
      this.staged.set(id, new Map());
      return id;
    });
  }
  private async stagingPath(id: string): Promise<string> {
    validId(id);
    await this.ready();
    if (!this.staged.has(id)) throw new Error('RAW cache entry is not staging');
    const dir = path.join(this.root, 'staging', id);
    await noLinks(dir);
    return dir;
  }
  writeTile(id: string, descriptor: RawTileDescriptor, bytes: Uint8Array): Promise<void> {
    return this.serial(async () => {
      const dir = await this.stagingPath(id);
      validId(descriptor.id);
      if (Object.keys(descriptor).some((key) => !['id', 'x', 'y', 'width', 'height', 'byteLength', 'sha256'].includes(key))) {
        throw new TypeError('unknown tile field');
      }
      if (!(bytes instanceof Uint8Array) || descriptor.byteLength !== tileByteLength(descriptor) || bytes.byteLength !== descriptor.byteLength) {
        throw new Error('invalid RAW tile byte length');
      }
      if (!/^[a-f0-9]{64}$/.test(descriptor.sha256) || checksum(bytes) !== descriptor.sha256) throw new Error('RAW tile checksum mismatch');
      if (this.staged.get(id)!.size >= 2048) throw new Error('RAW staging tile budget exceeded');
      const disk = await fs.statfs(this.root);
      if (disk.bavail * disk.bsize - bytes.byteLength < (this.options.minFreeBytes ?? 64 * 1024 * 1024)) throw new Error('insufficient RAW cache disk space');
      await this.reserveCapacity(bytes.byteLength);
      try { await durableWrite(path.join(dir, `${descriptor.id}.bin`), bytes); }
      catch (error) {
        // A failed write can leave a partial file behind; resync so the counter stays an upper bound.
        await this.resyncStagingBytes().catch(() => {});
        throw error;
      }
      this.stagingBytes += bytes.byteLength;
      this.staged.get(id)!.set(descriptor.id, { ...descriptor });
    });
  }
  commitManifest(id: string, input: unknown, signal?: AbortSignal): Promise<RawSourceManifest> {
    return this.serial(async () => {
      const dir = await this.stagingPath(id);
      const manifest = validateRawManifest(JSON.parse(JSON.stringify(input)));
      if (manifest.cacheEntryId !== id) throw new Error('RAW manifest entry ID mismatch');
      const tiles = this.staged.get(id)!;
      if (tiles.size !== manifest.tiles.length) throw new Error('RAW manifest tiles incomplete');
      for (const tile of manifest.tiles) {
        validId(tile.id);
        const written = tiles.get(tile.id);
        if (!written || ['x', 'y', 'width', 'height', 'byteLength', 'sha256'].some((key) =>
          written[key as keyof RawTileDescriptor] !== tile[key as keyof RawTileDescriptor])) throw new Error('RAW manifest tile mismatch');
        await this.verifiedTile(dir, tile);
      }
      const json = JSON.stringify(manifest);
      if (Buffer.byteLength(json) > MAX_MANIFEST_BYTES) throw new Error('RAW manifest size exceeded');
      const lastUsed = String((this.options.now ?? Date.now)()).padStart(20, '0');
      await this.reserveCapacity(Buffer.byteLength(json) + Buffer.byteLength(lastUsed));
      await durableWrite(path.join(dir, 'manifest.tmp'), json);
      await fs.rename(path.join(dir, 'manifest.tmp'), path.join(dir, 'manifest.json'));
      await durableWrite(path.join(dir, 'last-used'), lastUsed);
      await syncDirectory(dir);
      await noLinks(path.join(this.root, 'entries'));
      // Cancellation remains effective until atomic publication. A decode that
      // is aborted during manifest fsync must not leave a committed source.
      if (signal?.aborted) throw new Error('RAW decode cancelled');
      await fs.rename(dir, path.join(this.root, 'entries', id)); // sole publication point
      // The whole staged entry (tiles + manifest + stamp) just became committed.
      let entryBytes = Buffer.byteLength(json) + Buffer.byteLength(lastUsed);
      for (const tile of tiles.values()) entryBytes += tile.byteLength;
      this.staged.delete(id);
      this.committedBytes += entryBytes;
      await this.resyncStagingBytes();
      await syncDirectory(path.join(this.root, 'entries'));
      return manifest;
    });
  }
  private async verifiedTile(dir: string, tile: RawTileDescriptor): Promise<Buffer> {
    const bytes = await boundedRead(path.join(dir, `${tile.id}.bin`), MAX_TILE_BYTES);
    if (bytes.byteLength !== tile.byteLength || checksum(bytes) !== tile.sha256) throw new Error('RAW tile checksum/length mismatch');
    return bytes;
  }
  readTile(id: string, tileId: string): Promise<Buffer> {
    return this.serial(async () => {
      validId(id); validId(tileId);
      await this.ready();
      const dir = path.join(this.root, 'entries', id);
      const manifest = await this.readManifest(id);
      const tile = manifest.tiles.find((candidate) => candidate.id === tileId);
      if (!tile) throw new Error('tile not in committed RAW manifest');
      const bytes = await this.verifiedTile(dir, tile);
      const now = (this.options.now ?? Date.now)();
      await noLinks(path.join(dir, 'last-used'));
      await fs.writeFile(path.join(dir, 'last-used'), String(now).padStart(20, '0'), { mode: 0o600 });
      return bytes;
    });
  }
  private async readManifest(id: string): Promise<RawSourceManifest> {
    const bytes = await boundedRead(path.join(this.root, 'entries', id, 'manifest.json'), MAX_MANIFEST_BYTES);
    const manifest = validateRawManifest(JSON.parse(bytes.toString()));
    if (manifest.cacheEntryId !== id) throw new Error('committed RAW entry ID mismatch');
    manifest.tiles.forEach((tile) => validId(tile.id));
    return manifest;
  }
  /**
   * Renderer-facing manifest read for project reopen. Returns descriptors only:
   * no path, no pixels, and it does not grant any further read authority.
   */
  manifestFor(id: string): Promise<RawSourceManifest> {
    return this.serial(async () => {
      validId(id);
      await this.ready();
      return this.readManifest(id);
    });
  }
  cancelEntry(id: string): Promise<void> {
    return this.serial(async () => {
      validId(id);
      if (!this.staged.has(id)) return; // cancellation cannot delete committed entries
      const dir = await this.stagingPath(id);
      await fs.rm(dir, { recursive: true, force: true });
      this.staged.delete(id);
      await this.resyncStagingBytes();
    });
  }
  private async resyncStagingBytes(): Promise<number> {
    this.stagingBytes = await this.directoryBytes(path.join(this.root, 'staging'));
    return this.stagingBytes;
  }
  private async directoryBytes(dir: string): Promise<number> {
    await noLinks(dir);
    let total = 0;
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      await noLinks(file);
      if (entry.isDirectory()) total += await this.directoryBytes(file);
      else if (entry.isFile()) total += (await fs.stat(file)).size;
      else throw new Error('unexpected RAW cache file type');
    }
    return total;
  }
  private async committed(): Promise<EntryUsage[]> {
    const entries: EntryUsage[] = [];
    const dir = path.join(this.root, 'entries');
    await noLinks(dir);
    if (!(await exists(dir))) return entries;
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      validId(entry.name);
      if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error('invalid committed RAW entry');
      await this.readManifest(entry.name); // quota may delete only validated, committed derived entries
      const entryDir = path.join(dir, entry.name);
      const stamp = Number((await boundedRead(path.join(entryDir, 'last-used'), 64)).toString());
      entries.push({ id: entry.name, bytes: await this.directoryBytes(entryDir), lastUsed: Number.isFinite(stamp) ? stamp : 0 });
    }
    return entries;
  }
  private async evict(limit: number): Promise<{ removed: string[]; reclaimedBytes: number }> {
    // Cheap exit first: walking every committed entry on each tile write was the other
    // half of the O(n^2) accounting. Only real quota pressure pays for the full scan.
    if (this.committedBytes <= limit) return { removed: [], reclaimedBytes: 0 };
    const entries = await this.committed();
    let total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    const result = { removed: [] as string[], reclaimedBytes: 0 };
    for (const entry of entries.sort((a, b) => a.lastUsed - b.lastUsed || a.id.localeCompare(b.id))) {
      if (total <= limit) break;
      // Pinned entries back the active and prospective RAW sources. Evicting one
      // would silently destroy a source the user is still editing, so quota
      // pressure fails closed instead.
      if (this.pins.has(entry.id)) continue;
      await fs.rm(path.join(this.root, 'entries', entry.id), { recursive: true, force: true });
      total -= entry.bytes;
      result.removed.push(entry.id);
      result.reclaimedBytes += entry.bytes;
    }
    this.committedBytes = total; // authoritative: this scan just measured the tree
    if (total > limit) throw new Error('RAW cache quota exhausted by in-use entries');
    return result;
  }
  /**
   * Pins a committed entry against eviction and returns an opaque lease for it.
   * Serialized with eviction so a pin can never be overtaken by a concurrent sweep.
   */
  pinEntry(id: string): Promise<string> {
    return this.serial(async () => {
      validId(id);
      this.pins.set(id, (this.pins.get(id) ?? 0) + 1);
      return id;
    });
  }
  unpinEntry(lease: string): Promise<void> {
    return this.serial(async () => {
      validId(lease);
      const count = this.pins.get(lease) ?? 0;
      if (count <= 1) this.pins.delete(lease);
      else this.pins.set(lease, count - 1);
    });
  }
  /** Drops every lease. Used when the renderer that owned them goes away. */
  clearPins(): void { this.pins.clear(); }
  private async reserveCapacity(additionalBytes: number, quotaBytes = this.quotaBytes): Promise<{ removed: string[]; reclaimedBytes: number }> {
    // Live staging is never an eviction candidate, including partial files from a failed write.
    if (this.stagingBytes + additionalBytes > quotaBytes) throw new Error('RAW staging exceeds cache quota');
    return this.evict(quotaBytes - this.stagingBytes - additionalBytes);
  }
  enforceQuota(quotaBytes?: number): Promise<{ removed: string[]; reclaimedBytes: number }> {
    return this.serial(async () => {
      await this.ready();
      const limit = quotaBytes === undefined ? this.quotaBytes : positiveBytes(quotaBytes);
      const result = await this.reserveCapacity(0, limit);
      this.quotaBytes = limit;
      return result;
    });
  }
  usage(): Promise<{ enabled: boolean; quotaBytes: number; committedBytes: number; stagingBytes: number; entries: number }> {
    return this.serial(async () => {
      const entries = await this.ownedRoot() ? await this.committed() : [];
      const staging = path.join(this.root, 'staging');
      return { enabled: this.enabled, quotaBytes: this.quotaBytes,
        committedBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0), entries: entries.length,
        stagingBytes: await exists(staging) ? await this.directoryBytes(staging) : 0 };
    });
  }
  purge(): Promise<{ reclaimedBytes: number }> {
    return this.serial(async () => {
      let reclaimedBytes = 0;
      if (await this.ownedRoot()) {
        reclaimedBytes = await this.directoryBytes(this.root);
        await fs.rm(this.root, { recursive: true, force: true });
      }
      this.enabled = this.initialized = false;
      this.staged.clear();
      this.pins.clear();
      this.stagingBytes = 0;
      this.committedBytes = 0;
      return { reclaimedBytes };
    });
  }
}
