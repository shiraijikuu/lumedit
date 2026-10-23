// Contract integration: real orchestration/cache, fake utility-process boundary.
// This test is deliberately not evidence of LibRaw colour accuracy.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export async function runHighBitDepthContract() {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'lumedit-raw-contract-'));
  try {
    const out = path.join(work, 'contract.cjs');
    await require('esbuild').build({ stdin: { contents: `
      export { decodeRawHighBitDepth } from './electron/rawHighBitDepth';
      export { RawCacheService } from './electron/rawCache';
      export { RAW_NEUTRAL_DECODE } from './src/core/raw/rawDecodeTypes';
      export { encodePng8 } from './electron/rawNative/pngEncode';
      export { assertNeutralOutputBudget } from './electron/rawNative/neutralDecode';
    `, resolveDir: root }, bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent' });
    const { decodeRawHighBitDepth, RawCacheService, RAW_NEUTRAL_DECODE, encodePng8, assertNeutralOutputBudget } = require(out);
    assert.throws(() => assertNeutralOutputBudget(0, 65536, 65535), /space/i);
    assert.throws(() => assertNeutralOutputBudget(805310464, 1, 2 ** 40), /budget/i);
    const preview = await encodePng8(Buffer.alloc(128 * 64 * 3), 128, 64);
    const cache = new RawCacheService({ cacheDir: work, minFreeBytes: 0, inspectVolume: async () => 'fixed' });
    let created = 0;
    const jobDirectories = [];
    const makeWorker = (mode = 'normal', abort) => () => {
      created++;
      const worker = new EventEmitter();
      let request;
      let n = 0;
      worker.kill = () => true;
      const next = () => {
        if (n === 2) {
          const png = mode === 'bad-preview' ? new Uint8Array([137, 80, 78, 71]).buffer
            : preview.buffer.slice(preview.byteOffset, preview.byteOffset + preview.byteLength);
          worker.emit('message', { type: 'neutral-result', requestId: request.requestId, width: 512, height: 256,
            preview: { png, width: 128, height: 64 },
            decode: RAW_NEUTRAL_DECODE });
          return;
        }
        const bytes = Buffer.alloc(256 * 256 * 6);
        // binary16 LE: 0.5, 1.0, 2.0 — including highlights above display white.
        for (let i = 0; i < bytes.length; i += 6) {
          bytes.writeUInt16LE(0x3800, i); bytes.writeUInt16LE(0x3c00, i + 2); bytes.writeUInt16LE(0x4000, i + 4);
        }
        const tile = { id: `tile_${n}`, x: n, y: 0, width: 256, height: 256, byteLength: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex') };
        n++;
        const payload = mode === 'oversized' ? Buffer.alloc(393217) : bytes;
        worker.emit('message', { type: 'neutral-tile', requestId: request.requestId, tile,
          bytes: payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength) });
      };
      worker.postMessage = (m) => {
        if (m.type === 'cancel-neutral') queueMicrotask(() => worker.emit('message', { type: 'neutral-error', requestId: request.requestId }));
        if (m.type === 'decode-neutral') {
          request = m;
          jobDirectories.push(m.workDir);
          writeFileSync(path.join(m.workDir, 'linear.ppm'), 'derived-only temporary output');
          queueMicrotask(next);
        }
        if (m.type === 'neutral-tile-ack') {
          // An acknowledgement means the real cache has written the tile.
          if (mode === 'cancel') abort.abort();
          else queueMicrotask(next);
        }
      };
      queueMicrotask(() => worker.emit('message', { type: 'ready' }));
      return worker;
    };
    const request = { rawPath: path.join(work, 'private-original.dng'), enabled: true };
    const options = (createWorker, signal) => ({ cache, createWorker, librawDir: work, signal });
    await assert.rejects(decodeRawHighBitDepth(request, options(makeWorker())), /disabled|configured/);
    assert.equal(created, 0, 'disabled cache must not fork worker');
    await cache.configure({ enabled: true, quotaBytes: 4 * 1024 * 1024 });
    await assert.rejects(decodeRawHighBitDepth({ ...request, enabled: false }, options(makeWorker())), /opt.in|enabled/);
    assert.equal(created, 0, 'explicit opt-in is mandatory');
    const result = await decodeRawHighBitDepth(request, options(makeWorker()));
    assert.deepEqual(Object.keys(result).sort(), ['preview', 'source']);
    assert.equal(result.source.state, 'ready');
    assert.equal(result.source.manifest.workingSpace, 'linear-rec2020-d65');
    assert.equal(result.source.manifest.pixelFormat, 'rgb16le');
    assert.deepEqual(result.source.decode.blackWhite, { black: 0, white: 1, domain: 'libraw-normalized-linear' });
    assert.equal(result.source.decode.whiteBalance.owner, 'libraw');
    assert.equal(result.source.decode.whiteBalance.applications, 1);
    assert.equal(result.source.decode.cameraMatrix.applications, 1);
    assert.equal(result.source.decode.whiteBalance.reversible, false);
    assert.ok(result.preview.width <= 512 && result.preview.height <= 512);
    assert.equal(result.png, undefined, 'no full-frame working PNG');
    assert.ok(!JSON.stringify(result.source).includes('private-original'), 'opaque summary has no source path');
    const manifest = JSON.parse(await fs.readFile(path.join(work, 'raw-v1/entries', result.source.manifest.cacheEntryId, 'manifest.json')));
    assert.ok(!(await fs.readdir(path.join(work, 'raw-v1/entries', manifest.cacheEntryId))).includes('linear.ppm'));
    await assert.rejects(fs.access(jobDirectories[0]), { code: 'ENOENT' });
    assert.equal(manifest.tiles.length, 2, 'result refers to already committed manifest');
    const tile = await cache.readTile(manifest.cacheEntryId, manifest.tiles[0].id);
    assert.equal(tile.readUInt16LE(4), 0x4000, 'working highlight survives as binary16 2.0');
    assert.equal((await cache.usage()).stagingBytes, 0);
    console.log('RAW_HIGH_BIT_DEPTH_CONTRACT_PASS committed opaque manifest, one-tile handoff, binary16 highlight');
    const before = (await cache.usage()).entries;
    const abort = new AbortController();
    await assert.rejects(decodeRawHighBitDepth(request, options(makeWorker('cancel', abort), abort.signal)), /cancel/i);
    assert.equal((await cache.usage()).entries, before);
    assert.equal((await cache.usage()).stagingBytes, 0, 'cancel cleans partial tiles');
    assert.deepEqual(await fs.readdir(path.join(work, 'raw-v1/staging')), [], 'cancel removes partial entry directory');
    await assert.rejects(decodeRawHighBitDepth(request, options(makeWorker('oversized'))), /bounded|size|length/i);
    assert.equal((await cache.usage()).stagingBytes, 0, 'oversized worker payload leaves no staging');
    await assert.rejects(decodeRawHighBitDepth(request, options(makeWorker('bad-preview'))), /preview/i);
    assert.equal((await cache.usage()).stagingBytes, 0, 'invalid preview cannot publish source');
    // Cancellation while commit is queued must not publish a usable manifest.
    const commitAbort = new AbortController();
    const originalCommit = cache.commitManifest.bind(cache);
    cache.commitManifest = (entryId, manifest, signal) => { commitAbort.abort(); return originalCommit(entryId, manifest, signal); };
    await assert.rejects(decodeRawHighBitDepth(request, options(makeWorker(), commitAbort.signal)), /cancel/i);
    assert.equal((await cache.usage()).entries, before);
    assert.equal((await cache.usage()).stagingBytes, 0);
    assert.deepEqual(await fs.readdir(path.join(work, 'raw-v1/staging')), [], 'cancel during commit removes entry directory');
    for (const directory of jobDirectories) await assert.rejects(fs.access(directory), { code: 'ENOENT' });
    console.log('RAW_HIGH_BIT_DEPTH_CONTRACT_PASS opt-in, bounded payload rejection, cancel cleanup');
  } finally { await fs.rm(work, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runHighBitDepthContract().catch((error) => { console.error('RAW_HIGH_BIT_DEPTH_CONTRACT_FAIL', error); process.exitCode = 1; });
}
