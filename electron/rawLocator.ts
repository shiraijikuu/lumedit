// Native paths live only in this main-owned private registry, never in project/cache data.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { FileAccessPolicy } from './fileAccess';
import type { RawDevelopmentRef, RawFingerprint } from '../src/core/raw/rawDevelopment';
import type { RawLocator } from '../src/core/raw/rawDecodeTypes';
import { RawDevelopError, rawDevelopFailure } from './rawHighBitDepth';

interface RecordEntry { sourceId: string; rawPath: string; fingerprint: RawFingerprint }
interface LocatorOptions { policy: FileAccessPolicy; registryFile: string; pick: () => Promise<string | null> }
const ID = /^[A-Za-z0-9_-]{1,64}$/;
function fingerprint(input: unknown): input is RawFingerprint {
  const f = input as RawFingerprint | null;
  return !!f && Object.keys(f).every(k => ['algorithm', 'sha256', 'sizeBytes'].includes(k)) &&
    f.algorithm === 'sha256' && typeof f.sha256 === 'string' && /^[a-f0-9]{64}$/.test(f.sha256) &&
    Number.isSafeInteger(f.sizeBytes) && f.sizeBytes > 0;
}
function matches(a: RawFingerprint, b: RawFingerprint): boolean {
  return a.algorithm === b.algorithm && a.sizeBytes === b.sizeBytes && a.sha256 === b.sha256;
}
function identity(input: RawDevelopmentRef): { sourceId: string; fingerprint: RawFingerprint } {
  // In particular rawPath/path may never be smuggled through the draft API.
  const keys = ['version', 'sourceId', 'fingerprint', 'development', 'manifest', 'state', 'lastPreview', 'fallbackReason'];
  if (!input || Object.keys(input).some(k => !keys.includes(k)) || input.version !== 1 ||
      typeof input.sourceId !== 'string' || !ID.test(input.sourceId) || !fingerprint(input.fingerprint))
    throw new RawDevelopError('RAW_DECODE_INVALID_REQUEST');
  return { sourceId: input.sourceId, fingerprint: { ...input.fingerprint } };
}
/** Stream exact bytes; stat before/after detects replacement or mutation during hashing. */
async function inspect(rawPath: string): Promise<{ rawPath: string; fingerprint: RawFingerprint }> {
  try {
    const canonical = await fs.realpath(rawPath);
    const handle = await fs.open(canonical, 'r');
    try {
      const before = await handle.stat();
      if (!before.isFile() || before.size < 1 || !Number.isSafeInteger(before.size)) throw new RawDevelopError('RAW_UNSUPPORTED');
      const hash = createHash('sha256');
      const bytes = Buffer.alloc(1024 * 1024);
      let offset = 0;
      while (offset < before.size) {
        const read = await handle.read(bytes, 0, Math.min(bytes.length, before.size - offset), offset);
        if (!read.bytesRead) throw new RawDevelopError('RAW_SOURCE_MISMATCH');
        hash.update(bytes.subarray(0, read.bytesRead)); offset += read.bytesRead;
      }
      const after = await handle.stat();
      const current = await fs.stat(canonical);
      if ([after, current].some(s => s.size !== before.size || s.mtimeMs !== before.mtimeMs || s.ctimeMs !== before.ctimeMs || s.ino !== before.ino))
        throw new RawDevelopError('RAW_SOURCE_MISMATCH');
      return { rawPath: canonical, fingerprint: { algorithm: 'sha256', sha256: hash.digest('hex'), sizeBytes: before.size } };
    } finally { await handle.close(); }
  } catch (error) { throw new RawDevelopError(rawDevelopFailure(error, 'source').error.code); }
}

export class RawLocatorService {
  private records = new Map<string, RecordEntry>();
  private loaded?: Promise<void>;
  private writes: Promise<unknown> = Promise.resolve();
  constructor(private readonly options: LocatorOptions) {}
  private load(): Promise<void> {
    return this.loaded ??= (async () => {
      try {
        const stat = await fs.stat(this.options.registryFile);
        if (stat.size > 4 * 1024 * 1024) return;
        const data = JSON.parse(await fs.readFile(this.options.registryFile, 'utf8'));
        if (data?.version !== 1 || !Array.isArray(data.records)) return;
        for (const entry of data.records.slice(0, 1000)) {
          if (typeof entry?.sourceId === 'string' && ID.test(entry.sourceId) &&
              typeof entry.rawPath === 'string' && path.isAbsolute(entry.rawPath) && fingerprint(entry.fingerprint))
            this.records.set(entry.sourceId, { sourceId: entry.sourceId, rawPath: entry.rawPath, fingerprint: { ...entry.fingerprint } });
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError))
          throw new RawDevelopError(rawDevelopFailure(error, 'source').error.code);
      }
    })();
  }
  private async save(entry: RecordEntry): Promise<void> {
    const write = this.writes.then(async () => {
      const next = new Map(this.records); next.set(entry.sourceId, entry);
      while (next.size > 1000) next.delete(next.keys().next().value!);
      await fs.mkdir(path.dirname(this.options.registryFile), { recursive: true });
      const temporary = `${this.options.registryFile}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, JSON.stringify({ version: 1, records: [...next.values()] }), { mode: 0o600, flag: 'wx' });
        await fs.rename(temporary, this.options.registryFile);
        this.records = next;
      } finally { await fs.rm(temporary, { force: true }); }
    });
    this.writes = write.catch(() => {});
    try { await write; } catch (error) { throw new RawDevelopError(rawDevelopFailure(error, 'source').error.code); }
  }
  private view(entry: RecordEntry): RawLocator {
    return { sourceId: entry.sourceId, fingerprint: { ...entry.fingerprint }, name: path.basename(entry.rawPath) };
  }
  /** Only call after an existing native open/recent/drag policy has granted read. */
  async fromAuthorizedPath(rawPath: string): Promise<RawLocator> {
    if (typeof rawPath !== 'string' || !this.options.policy.isReadAllowed(rawPath)) throw new RawDevelopError('RAW_SOURCE_UNAUTHORIZED');
    await this.load();
    const inspected = await inspect(rawPath);
    const existing = [...this.records.values()].find(e => e.rawPath === inspected.rawPath && matches(e.fingerprint, inspected.fingerprint));
    const entry = { sourceId: existing?.sourceId ?? randomUUID(), ...inspected };
    await this.save(entry);
    this.options.policy.grantRead(entry.rawPath);
    return this.view(entry);
  }
  async selectRawSource(): Promise<RawLocator | null> {
    const selected = await this.options.pick();
    if (!selected) return null;
    this.options.policy.grantRead(selected);
    return this.fromAuthorizedPath(selected);
  }
  /** Internal native decode path, never exposed directly over IPC. */
  async resolveRawPath(ref: RawDevelopmentRef): Promise<string> {
    const requested = identity(ref);
    await this.load();
    const entry = this.records.get(requested.sourceId);
    if (!entry || !this.options.policy.isReadAllowed(entry.rawPath)) throw new RawDevelopError('RAW_SOURCE_UNAUTHORIZED');
    if (!matches(entry.fingerprint, requested.fingerprint)) throw new RawDevelopError('RAW_SOURCE_MISMATCH');
    const current = await inspect(entry.rawPath);
    if (current.rawPath !== entry.rawPath || !matches(current.fingerprint, requested.fingerprint)) throw new RawDevelopError('RAW_SOURCE_MISMATCH');
    return entry.rawPath;
  }
  async resolveRawLocator(ref: RawDevelopmentRef): Promise<RawLocator> {
    await this.resolveRawPath(ref);
    return this.view(this.records.get(ref.sourceId!)!);
  }
  async relocateRawSource(ref: RawDevelopmentRef): Promise<RawLocator> {
    const requested = identity(ref);
    const selected = await this.options.pick();
    if (!selected) throw new RawDevelopError('RAW_DECODE_CANCELLED');
    const candidate = await inspect(selected);
    if (!matches(requested.fingerprint, candidate.fingerprint)) throw new RawDevelopError('RAW_SOURCE_MISMATCH');
    await this.load();
    const entry = { sourceId: requested.sourceId, ...candidate };
    await this.save(entry);
    this.options.policy.grantRead(candidate.rawPath);
    return this.view(entry);
  }
  /** Call only when main has read a project chosen with the native project picker. */
  async reauthorizeProject(text: string): Promise<void> {
    let ref: RawDevelopmentRef;
    try {
      const project = JSON.parse(text);
      if (project?.app !== 'lumedit' || project.version !== 3) return;
      ref = project.params?.rawDevelopment;
      identity(ref);
    } catch { return; }
    await this.load();
    const entry = this.records.get(ref.sourceId!);
    if (!entry || !matches(entry.fingerprint, ref.fingerprint!)) return;
    // A stale/missing source must leave the project openable, without authorizing another file.
    try {
      const current = await inspect(entry.rawPath);
      if (current.rawPath === entry.rawPath && matches(current.fingerprint, entry.fingerprint)) this.options.policy.grantRead(entry.rawPath);
    } catch { /* explicit locator resolution supplies the recoverable error */ }
  }
}
