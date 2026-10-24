import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFileAccessPolicy } from '../../electron/fileAccess';
import { RawLocatorService } from '../../electron/rawLocator';
import { RawDevelopError, rawDevelopFailure, rawDraftAdmission, decodeRawDraft, decodeRawHighBitDepth } from '../../electron/rawHighBitDepth';
import { RawCacheService } from '../../electron/rawCache';
import { EventEmitter } from 'node:events';
import type { RawDevelopmentRef } from '../../src/core/raw/rawDevelopment';

async function main(): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lumedit-locator-'));
  try {
    const original = path.join(root, 'secret-original.dng');
    const moved = path.join(root, 'secret-moved.dng');
    const wrong = path.join(root, 'wrong.dng');
    const registryFile = path.join(root, 'private-main-registry.json');
    await fs.writeFile(original, 'original raw content');
    await fs.writeFile(wrong, 'different raw bytes!');
    let selected: string | null = original;
    const policy = createFileAccessPolicy();
    const locator = new RawLocatorService({ policy, registryFile, pick: async () => selected });
    await assert.rejects(locator.fromAuthorizedPath(original), { code: 'RAW_SOURCE_UNAUTHORIZED' });
    const source = await locator.selectRawSource();
    assert.ok(source);
    assert.deepEqual(Object.keys(source).sort(), ['fingerprint', 'name', 'sourceId']);
    assert.match(source.sourceId, /^[A-Za-z0-9_-]{1,64}$/);
    assert.equal(source.fingerprint.sha256, 'e68d4f9a6df1f2c66aca71d4c14add710ab43ef3d97b8b88bff6455b0492c3a3');
    assert.equal(source.fingerprint.sizeBytes, 20);
    const ref: RawDevelopmentRef = { version: 1, ...source, development: { version: 1, quality: 'fast', highBitDepth: false },
      manifest: null, state: 'stale', lastPreview: null, fallbackReason: null };
    delete (ref as any).name;
    assert.equal((await locator.resolveRawLocator(ref)).sourceId, source.sourceId);
    await assert.rejects(locator.resolveRawPath({ ...ref, rawPath: original } as any), { code: 'RAW_DECODE_INVALID_REQUEST' });
    await assert.rejects(locator.resolveRawLocator({ ...ref, sourceId: 'invented' }), { code: 'RAW_SOURCE_UNAUTHORIZED' });
    const restoredPolicy = createFileAccessPolicy();
    const restored = new RawLocatorService({ policy: restoredPolicy, registryFile, pick: async () => selected });
    await assert.rejects(restored.resolveRawLocator(ref), { code: 'RAW_SOURCE_UNAUTHORIZED' });
    await restored.reauthorizeProject(JSON.stringify({ app: 'lumedit', version: 3, params: { rawDevelopment: ref } }));
    assert.equal((await restored.resolveRawLocator(ref)).sourceId, source.sourceId);
    await fs.rename(original, moved);
    await assert.rejects(locator.resolveRawLocator(ref), { code: 'RAW_SOURCE_MISSING' });
    selected = wrong;
    await assert.rejects(locator.relocateRawSource(ref), { code: 'RAW_SOURCE_MISMATCH' });
    assert.equal(policy.isReadAllowed(wrong), false, 'mismatched picker file must not be granted');
    selected = moved;
    assert.equal((await locator.relocateRawSource(ref)).sourceId, source.sourceId);
    assert.equal(await locator.resolveRawPath(ref), await fs.realpath(moved));
    selected = null;
    await assert.rejects(locator.relocateRawSource(ref), { code: 'RAW_DECODE_CANCELLED' });
    await fs.writeFile(moved, 'changed raw content!');
    await assert.rejects(locator.resolveRawPath(ref), { code: 'RAW_SOURCE_MISMATCH' });
    assert.deepEqual(rawDraftAdmission(false, 'job1', false), { ok: false, error: { code: 'RAW_DECODE_UNAUTHORIZED' } });
    assert.deepEqual(rawDraftAdmission(true, '../job', false), { ok: false, error: { code: 'RAW_DECODE_INVALID_REQUEST' } });
    assert.deepEqual(rawDraftAdmission(true, 'job1', true), { ok: false, error: { code: 'RAW_DECODE_BUSY' } });
    assert.equal(rawDraftAdmission(true, 'job1', false), null);
    const workerFile = path.join(root, 'worker.cjs');
    const librawDir = path.join(root, 'libraw');
    const draft = { ref, enabled: true as const, quality: 'fast' as const };
    const options = { resolve: async () => moved, workerFile, librawDir,
      cache: () => { throw new RawDevelopError('RAW_CACHE_DISABLED'); },
      createWorker: () => { throw new Error('must not launch'); } };
    const abort = new AbortController(); abort.abort();
    assert.deepEqual(await decodeRawDraft(draft, { ...options, signal: abort.signal }),
      { ok: false, error: { code: 'RAW_DECODE_CANCELLED' } });
    assert.deepEqual(await decodeRawDraft({ ...draft, rawPath: moved } as any, options),
      { ok: false, error: { code: 'RAW_DECODE_INVALID_REQUEST' } });
    assert.deepEqual(await decodeRawDraft(draft, options), { ok: false, error: { code: 'RAW_WORKER_UNAVAILABLE' } });
    await fs.writeFile(workerFile, '// worker fixture');
    assert.deepEqual(await decodeRawDraft(draft, options), { ok: false, error: { code: 'RAW_LIBRAW_MISSING' } });
    await fs.mkdir(librawDir);
    await fs.writeFile(path.join(librawDir, process.platform === 'win32' ? 'dcraw_emu.exe' : 'dcraw_emu'), 'fixture');
    if (process.platform === 'win32') await fs.writeFile(path.join(librawDir, 'libraw.dll'), 'fixture');
    assert.deepEqual(await decodeRawDraft(draft, options), { ok: false, error: { code: 'RAW_CACHE_DISABLED' } });
    const cache = new RawCacheService({ cacheDir: path.join(root, 'derived'), minFreeBytes: 0, inspectVolume: async () => 'fixed' });
    await cache.configure({ enabled: true, quotaBytes: 1024 * 1024 });
    // A genuine worker error used to be discarded as an unexpected message.
    let corrupt = false;
    let workerCode = 'RAW_UNSUPPORTED';
    const createWorker = () => {
      const worker = new EventEmitter() as EventEmitter & { postMessage: (m: any) => void; kill: () => void };
      worker.kill = () => { worker.emit('exit', 0); };
      worker.postMessage = m => {
        if (m.type === 'decode-neutral') queueMicrotask(() => worker.emit('message', corrupt ? {
          type: 'neutral-tile', requestId: m.requestId, bytes: new ArrayBuffer(6),
          tile: { id: 'tile0', x: 0, y: 0, width: 1, height: 1, byteLength: 6, sha256: '0'.repeat(64) },
        } : { type: 'neutral-error', requestId: m.requestId, error: { code: workerCode } }));
        if (m.type === 'cancel-neutral') queueMicrotask(() => worker.emit('exit', 0));
      };
      queueMicrotask(() => worker.emit('message', { type: 'ready' }));
      return worker;
    };
    await assert.rejects(decodeRawHighBitDepth({ enabled: true, rawPath: moved }, { cache, librawDir, createWorker }), { code: 'RAW_UNSUPPORTED' });
    workerCode = 'RAW_CACHE_UNAVAILABLE';
    assert.deepEqual(await decodeRawDraft(draft, { ...options, cache: () => cache, createWorker }),
      { ok: false, error: { code: 'RAW_CACHE_UNAVAILABLE' } });
    corrupt = true;
    assert.deepEqual(await decodeRawDraft(draft, { ...options, cache: () => cache, createWorker }),
      { ok: false, error: { code: 'RAW_TILE_CORRUPT' } });
    assert.equal((await cache.usage()).stagingBytes, 0);
    for (const [error, context, expected] of [
      [Object.assign(new Error(`worker ${original}`), { code: 'ENOENT' }), 'worker', 'RAW_WORKER_UNAVAILABLE'],
      [Object.assign(new Error(`libraw ${original}`), { code: 'ENOENT' }), 'libraw', 'RAW_LIBRAW_MISSING'],
      [Object.assign(new Error(`read ${original}`), { code: 'ENOENT' }), 'source', 'RAW_SOURCE_MISSING'],
      [Object.assign(new Error(`read ${original}`), { code: 'EACCES' }), 'source', 'RAW_SOURCE_PERMISSION'],
      [new Error(`RAW cache disabled ${original}`), 'cache', 'RAW_CACHE_DISABLED'],
      [Object.assign(new Error(original), { code: 'ENOSPC' }), 'cache', 'RAW_CACHE_CAPACITY'],
      [Object.assign(new Error(original), { code: 'EPERM' }), 'cache', 'RAW_CACHE_PERMISSION'],
      [new Error(`RAW tile checksum mismatch ${original}`), 'cache', 'RAW_TILE_CORRUPT'],
      [new Error(`RAW decode cancelled ${original}`), 'decode', 'RAW_DECODE_CANCELLED'],
      [new RawDevelopError('RAW_DECODE_BUSY'), 'decode', 'RAW_DECODE_BUSY'],
      [new Error(`unknown ${original}`), 'decode', 'RAW_DECODE_FAILED'],
    ] as const) {
      const response = rawDevelopFailure(error, context);
      assert.deepEqual(response, { ok: false, error: { code: expected } });
      assert.ok(!JSON.stringify(response).includes(root));
    }
    console.log('RAW_LOCATOR_PASS exact relocation, mismatch refusal, restart reauthorization, path-free typed errors');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
