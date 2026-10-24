import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { inflateSync } from 'node:zlib';
import { RawCacheService } from '../../electron/rawCache';
import { runRawExport } from '../../src/core/export/rawExport';
import { defaultEditParams } from '../../src/types/EditParams';
import { rawBenchFixture } from './raw-bench-fixture';

async function main() {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'lumedit-raw-bench-cache-'));
  try {
    const { tiles, manifest, fixture } = await rawBenchFixture();
    const cache = new RawCacheService({ cacheDir: work });
    await cache.configure({ enabled: true, quotaBytes: 16 * 1024 * 1024 });
    const measurements = [];
    for (let trial = 0; trial < 3; trial++) {
      const id = await cache.createEntry(); manifest.cacheEntryId = id;
      let started = performance.now();
      for (const tile of manifest.tiles) await cache.writeTile(id, tile, tiles[tile.x]);
      await cache.commitManifest(id, manifest);
      const cacheWriteAndCommitMs = performance.now() - started;
      const before = await cache.usage();
      assert.equal(before.entries, 1); assert.equal(before.stagingBytes, 0);
      started = performance.now();
      for (const tile of manifest.tiles) assert.deepEqual(Buffer.from(await cache.readTile(id, tile.id)), Buffer.from(tiles[tile.x]));
      const cacheReadAndVerifyMs = performance.now() - started;
      let exportReads = 0;
      started = performance.now();
      const output = await runRawExport({ buffer: new ArrayBuffer(0), meta: { sourceFormat: 'raw' } as never,
        rawSource: { manifest }, params: structuredClone(defaultEditParams), lut: null, format: 'png16',
        quality: 1, keepExif: false, stripGps: true, scale: 1 }, {
        readTile: async (entry, tile) => { exportReads++; return cache.readTile(entry, tile); },
      });
      const neutralCpuPng16Ms = performance.now() - started;
      assert.equal(output.ok, true, output.error); assert.equal(output.source?.mode, 'cpu-tile-fallback');
      const png = new Uint8Array(output.bytes!);
      assert.deepEqual(Array.from(png.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
      assert.equal(png[24], 16); assert.equal(output.width, 512); assert.equal(output.height, 256);
      // Verify that complete RGB16 scanlines, rather than a plausible header, were produced.
      const chunks = []; let offset = 8;
      while (offset < png.length) {
        const data = new DataView(png.buffer, png.byteOffset + offset), size = data.getUint32(0);
        if (String.fromCharCode(...png.subarray(offset + 4, offset + 8)) === 'IDAT') chunks.push(png.subarray(offset + 8, offset + 8 + size));
        offset += size + 12;
      }
      assert.equal(inflateSync(Buffer.concat(chunks)).length, (512 * 6 + 1) * 256);
      started = performance.now(); const purged = await cache.purge();
      const cachePurgeMs = performance.now() - started, after = await cache.usage();
      assert.equal(after.committedBytes + after.stagingBytes, 0); assert.equal(after.entries, 0);
      assert.ok(purged.reclaimedBytes >= before.committedBytes);
      measurements.push({ cacheWriteAndCommitMs, cacheReadAndVerifyMs, neutralCpuPng16Ms, cachePurgeMs,
        tileWriteBytes: tiles.reduce((n, t) => n + t.length, 0), tileReadBytes: tiles.reduce((n, t) => n + t.length, 0),
        exportTileReadBytes: exportReads * tiles[0].length, encodedPngBytes: png.length,
        cacheBytesBeforePurge: before.committedBytes, cacheBytesAfterPurge: after.committedBytes + after.stagingBytes,
        reclaimedBytes: purged.reclaimedBytes });
      if (trial < 2) await cache.configure({ enabled: true, quotaBytes: 16 * 1024 * 1024 });
    }
    console.log(JSON.stringify({ fixture, trials: measurements, nodeProcessPeakRssBytes: process.resourceUsage().maxRSS * 1024,
      coverage: 'Node collector process only; excludes LibRaw/Electron/browser/GPU and is not peakRamBytes',
      cacheIoCoverage: 'API payload bytes plus durable write/commit and SHA-256 read; OS page cache remains warm; not physical disk bandwidth' }));
  } finally { await fs.rm(work, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
