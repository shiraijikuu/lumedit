import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { RawCacheService } from '../../electron/rawCache';
import type { RawSourceManifest, RawTileDescriptor } from '../../src/core/raw/rawTypes';

const payload = Buffer.from([0, 60, 0, 64, 0, 56]); // one RGB binary16 pixel
const tile: RawTileDescriptor = { id: 'tile0', x: 0, y: 0, width: 1, height: 1,
  byteLength: 6, sha256: createHash('sha256').update(payload).digest('hex') };
function manifest(id: string): RawSourceManifest {
  return { version: 1, cacheEntryId: id, width: 1, height: 1, tileSize: 256,
    workingSpace: 'linear-rec2020-d65', pixelFormat: 'rgb16le', tiles: [{ ...tile }] };
}
let passed = 0;
async function check(name: string, run: () => Promise<void>): Promise<void> {
  await run();
  console.log('  ✓', name);
  passed++;
}
async function main(): Promise<void> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'lumedit-raw-cache-'));
  try {
    const cacheDir = path.join(tmp, 'LumEditData', 'cache');
    const root = path.join(cacheDir, 'raw-v1');
    let now = 100;
    const service = new RawCacheService({ cacheDir, inspectVolume: async () => 'fixed', now: () => ++now });
    const enable = () => service.configure({ enabled: true, quotaBytes: 1024 * 1024 });
    const add = async (): Promise<string> => {
      const id = await service.createEntry();
      await service.writeTile(id, tile, payload);
      await service.commitManifest(id, manifest(id));
      return id;
    };
    await check('disabled state creates no cache and rejects writes', async () => {
      await assert.rejects(() => service.createEntry(), /disabled/i);
      await service.configure({ enabled: false });
      assert.equal((await service.usage()).committedBytes, 0);
      await assert.rejects(() => fs.stat(cacheDir), { code: 'ENOENT' });
    });
    await check('first enable requires explicit quota confirmation', async () => {
      await assert.rejects(() => service.configure({ enabled: true }), /quota/i);
      await assert.rejects(() => fs.stat(root), { code: 'ENOENT' });
      await enable();
    });
    await check('partial entry is invisible; cancellation removes all partial bytes', async () => {
      const id = await service.createEntry();
      await service.writeTile(id, tile, payload);
      await assert.rejects(() => service.readTile(id, tile.id), /committed|ENOENT/i);
      assert.equal((await service.usage()).committedBytes, 0);
      assert.ok((await service.usage()).stagingBytes >= 6);
      await service.cancelEntry(id);
      assert.equal((await service.usage()).stagingBytes, 0);
      assert.deepEqual(await fs.readdir(path.join(root, 'staging')), []);
    });
    await check('validated atomic commit returns bounded tile bytes', async () => {
      const id = await add();
      assert.deepEqual(await service.readTile(id, tile.id), payload);
      assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'entries', id, 'manifest.json'), 'utf8')), manifest(id));
      await assert.rejects(() => service.writeTile(id, tile, payload), /staging/i);
      await service.purge();
      await enable();
    });
    await check('rejects source metadata, incomplete tiles and oversized writes before commit', async () => {
      const id = await service.createEntry();
      await assert.rejects(() => service.writeTile(id, tile, Buffer.alloc(7)), /length/i);
      await assert.rejects(() => service.commitManifest(id, { ...manifest(id), sourcePath: '/original.raw' }), /unknown field/i);
      await assert.rejects(() => service.commitManifest(id, manifest(id)), /tile|ENOENT/i);
      await service.cancelEntry(id);
    });
    await check('corrupt checksum is rejected on read and commit', async () => {
      const id = await add();
      await fs.writeFile(path.join(root, 'entries', id, 'tile0.bin'), Buffer.alloc(6));
      await assert.rejects(() => service.readTile(id, tile.id), /checksum/i);
      const staged = await service.createEntry();
      await assert.rejects(() => service.writeTile(staged, tile, Buffer.alloc(6)), /checksum/i);
      await service.cancelEntry(staged);
      await service.purge();
      await enable();
    });
    await check('traversal and platform-special IDs never escape the namespace', async () => {
      for (const id of ['..', '../outside', 'a/b', 'a\\b', 'C:evil', 'CON', 'NUL', 'a.b', '']) {
        await assert.rejects(() => service.readTile(id, tile.id), /ID/i);
        await assert.rejects(() => service.readTile('safe', id), /ID/i);
        await assert.rejects(() => service.cancelEntry(id), /ID/i);
      }
    });
    await check('combined committed and staging usage stays within 1 MiB throughout a second decode', async () => {
      const quota = new RawCacheService({ cacheDir: path.join(tmp, 'combined-quota'), inspectVolume: async () => 'fixed' });
      await quota.configure({ enabled: true, quotaBytes: 1048576 });
      const data = Buffer.alloc(393216); // 256 * 256 * 3 binary16 channels
      const tiles = [0, 1].map((x): RawTileDescriptor => ({ id: `tile${x}`, x, y: 0,
        width: 256, height: 256, byteLength: 393216, sha256: createHash('sha256').update(data).digest('hex') }));
      const withinQuota = async (): Promise<void> => {
        const usage = await quota.usage();
        assert.ok(usage.committedBytes + usage.stagingBytes <= 1048576,
          `combined usage exceeds quota: ${usage.committedBytes + usage.stagingBytes}`);
      };
      for (let decode = 0; decode < 2; decode++) {
        const id = await quota.createEntry();
        for (const descriptor of tiles) {
          await quota.writeTile(id, descriptor, data);
          await withinQuota();
        }
        await quota.commitManifest(id, { ...manifest(id), width: 512, height: 256, tiles });
        await withinQuota();
      }
      assert.equal((await quota.usage()).entries, 1);
      await quota.purge();
    });
    await check('quota reductions reserve live staging and reject limits below it without discarding work', async () => {
      const quota = new RawCacheService({ cacheDir: path.join(tmp, 'reduce-quota'), inspectVolume: async () => 'fixed' });
      await quota.configure({ enabled: true, quotaBytes: 10000 });
      const id = await quota.createEntry();
      await quota.writeTile(id, tile, payload);
      await quota.commitManifest(id, manifest(id));
      const committedBytes = (await quota.usage()).committedBytes;
      const pending = await quota.createEntry();
      await quota.writeTile(pending, tile, payload);
      const result = await quota.enforceQuota(committedBytes);
      assert.deepEqual(result.removed, [id]);
      const reduced = await quota.usage();
      assert.ok(reduced.committedBytes + reduced.stagingBytes <= reduced.quotaBytes);
      await assert.rejects(() => quota.enforceQuota(5), /quota/i);
      await assert.rejects(() => quota.configure({ enabled: true, quotaBytes: 5 }), /quota/i);
      assert.equal((await quota.usage()).quotaBytes, committedBytes);
      assert.equal((await quota.usage()).stagingBytes, 6);
      await quota.cancelEntry(pending);
      await quota.purge();
    });
    await check('manifest descriptors are readable for project reopen and carry no paths', async () => {
      const id = await add();
      const read = await service.manifestFor(id);
      assert.deepEqual(read, manifest(id));
      assert.equal('sourcePath' in read, false, 'a manifest never exposes the original path');
      await assert.rejects(() => service.manifestFor('missingentry'), /ENOENT|ID mismatch/i);
      await service.purge();
      await enable();
    });
    await check('pinned entries are skipped by LRU eviction and stay readable', async () => {
      const cache = new RawCacheService({ cacheDir: path.join(tmp, 'pin-quota'),
        inspectVolume: async () => 'fixed', now: () => ++now });
      await cache.configure({ enabled: true, quotaBytes: 1024 * 1024 });
      const addTo = async (): Promise<string> => {
        const id = await cache.createEntry();
        await cache.writeTile(id, tile, payload);
        await cache.commitManifest(id, manifest(id));
        return id;
      };
      const a = await addTo();
      const sizeOne = (await cache.usage()).committedBytes;
      const b = await addTo();
      await addTo();
      const lease = await cache.pinEntry(a);
      assert.equal(lease, a, 'the lease is opaque but round-trips to the pinned entry');
      const result = await cache.enforceQuota(sizeOne * 2 + 6);
      assert.deepEqual(result.removed, [b], 'the oldest entry is pinned, so eviction takes the next one');
      assert.deepEqual(await cache.readTile(a, tile.id), payload);
      await cache.unpinEntry(lease);
      await cache.purge();
    });
    await check('quota fails closed rather than evicting a pinned entry', async () => {
      const cache = new RawCacheService({ cacheDir: path.join(tmp, 'pin-limit'),
        inspectVolume: async () => 'fixed', now: () => ++now });
      await cache.configure({ enabled: true, quotaBytes: 1024 * 1024 });
      const id = await cache.createEntry();
      await cache.writeTile(id, tile, payload);
      await cache.commitManifest(id, manifest(id));
      const lease = await cache.pinEntry(id);
      await cache.pinEntry(id); // reference counted: one unpin must not release the entry
      await cache.unpinEntry(lease);
      await assert.rejects(() => cache.enforceQuota(1), /quota exhausted by in-use/i);
      assert.deepEqual(await cache.readTile(id, tile.id), payload,
        'the pinned entry survives a rejected quota reduction');
      await cache.unpinEntry(lease);
      assert.deepEqual((await cache.enforceQuota(1)).removed, [id], 'the final unpin restores eviction');
      await cache.purge();
    });
    await check('manifest metadata is reserved before being added to staging alongside other jobs', async () => {
      const quota = new RawCacheService({ cacheDir: path.join(tmp, 'metadata-quota'), inspectVolume: async () => 'fixed' });
      await quota.configure({ enabled: true, quotaBytes: 12 });
      const a = await quota.createEntry();
      const b = await quota.createEntry();
      await quota.writeTile(a, tile, payload);
      await quota.writeTile(b, tile, payload);
      await assert.rejects(() => quota.commitManifest(a, manifest(a)), /quota/i);
      assert.equal((await quota.usage()).stagingBytes, 12);
      assert.deepEqual(await fs.readdir(path.join(tmp, 'metadata-quota', 'raw-v1', 'staging', a)), ['tile0.bin']);
      await quota.purge();
    });
    await check('quota evicts least recently used committed entries and leaves staging and siblings alone', async () => {
      const a = await add();
      const b = await add();
      const c = await add();
      const partial = await service.createEntry();
      await service.writeTile(partial, tile, payload);
      await fs.writeFile(path.join(cacheDir, 'other-cache.txt'), 'keep');
      await service.readTile(a, tile.id); // b is now oldest
      const bytes = (await service.usage()).committedBytes;
      const result = await service.enforceQuota(Math.floor(bytes * 2 / 3) + 6);
      assert.deepEqual(result.removed, [b]);
      await assert.rejects(() => service.readTile(b, tile.id), /committed|ENOENT/i);
      assert.deepEqual(await service.readTile(a, tile.id), payload);
      assert.deepEqual(await service.readTile(c, tile.id), payload);
      assert.equal((await service.usage()).stagingBytes, 6);
      assert.equal(await fs.readFile(path.join(cacheDir, 'other-cache.txt'), 'utf8'), 'keep');
    });
    await check('purge removes cache root, all manifests/tiles and pending entries only', async () => {
      assert.ok((await service.purge()).reclaimedBytes > 0);
      await assert.rejects(() => fs.stat(root), { code: 'ENOENT' });
      assert.equal(await fs.readFile(path.join(cacheDir, 'other-cache.txt'), 'utf8'), 'keep');
      assert.equal((await service.usage()).committedBytes, 0);
      await assert.rejects(() => service.createEntry(), /disabled|configured/i);
    });
    await check('restart drops abandoned staging and retains committed entries', async () => {
      await enable();
      const committed = await add();
      const abandoned = await service.createEntry();
      await service.writeTile(abandoned, tile, payload);
      const restarted = new RawCacheService({ cacheDir, inspectVolume: async () => 'fixed' });
      await restarted.configure({ enabled: true, quotaBytes: 1024 * 1024 });
      assert.equal((await restarted.usage()).stagingBytes, 0);
      assert.deepEqual(await restarted.readTile(committed, tile.id), payload);
      await restarted.configure({ enabled: false });
      await assert.rejects(() => restarted.createEntry(), /disabled/i);
      await restarted.purge();
    });
    await check('unsafe roots are rejected without creating directories', async () => {
      for (const bad of ['relative/cache', path.join(tmp, 'x') + '/../escape', '\\\\server\\share\\cache']) {
        const badService = new RawCacheService({ cacheDir: bad, inspectVolume: async () => 'fixed' });
        await assert.rejects(() => badService.configure({ enabled: true, quotaBytes: 1000 }), /root|network|traversal/i);
      }
      const badService = new RawCacheService({ cacheDir: path.join(tmp, 'assets', 'cache'),
        forbiddenRoots: [path.join(tmp, 'assets')], inspectVolume: async () => 'fixed' });
      await assert.rejects(() => badService.configure({ enabled: true, quotaBytes: 1000 }), /assets|forbidden/i);
      const dottedAsset = new RawCacheService({ cacheDir: path.join(tmp, 'assets', '..cache'),
        forbiddenRoots: [path.join(tmp, 'assets')], inspectVolume: async () => 'fixed' });
      await assert.rejects(() => dottedAsset.configure({ enabled: true, quotaBytes: 1000 }), /assets|forbidden/i);
      await assert.rejects(() => fs.stat(path.join(tmp, 'assets')), { code: 'ENOENT' });
    });
    await check('network/removable/unknown media require explicit policy; removable opt-in works', async () => {
      for (const kind of ['network', 'removable', 'unknown'] as const) {
        const media = new RawCacheService({ cacheDir: path.join(tmp, kind), inspectVolume: async () => kind });
        await assert.rejects(() => media.configure({ enabled: true, quotaBytes: 1000 }), /volume|media/i);
        await assert.rejects(() => fs.stat(path.join(tmp, kind)), { code: 'ENOENT' });
      }
      const allowed = new RawCacheService({ cacheDir: path.join(tmp, 'allowed'), inspectVolume: async () => 'removable',
        policy: { allowRemovable: true } });
      await allowed.configure({ enabled: true, quotaBytes: 1000 });
      await allowed.purge();
    });
    await check('low space refuses tiles and preserves cancellation cleanup', async () => {
      const low = new RawCacheService({ cacheDir: path.join(tmp, 'low'), inspectVolume: async () => 'fixed',
        minFreeBytes: Number.MAX_SAFE_INTEGER });
      await low.configure({ enabled: true, quotaBytes: 1000 });
      const id = await low.createEntry();
      await assert.rejects(() => low.writeTile(id, tile, payload), /space/i);
      await low.cancelEntry(id);
      assert.equal((await low.usage()).stagingBytes, 0);
      await low.purge();
    });
    await check('oversized entry cannot consume staging space beyond its confirmed quota', async () => {
      const tiny = new RawCacheService({ cacheDir: path.join(tmp, 'tiny'), inspectVolume: async () => 'fixed' });
      await tiny.configure({ enabled: true, quotaBytes: 5 });
      const id = await tiny.createEntry();
      await assert.rejects(() => tiny.writeTile(id, tile, payload), /quota/i);
      assert.equal((await tiny.usage()).stagingBytes, 0);
      await tiny.purge();
    });
    await check('junction roots cannot redirect writes or purge into unrelated directories', async () => {
      const outside = path.join(tmp, 'outside');
      await fs.mkdir(outside);
      await fs.writeFile(path.join(outside, 'keep.txt'), 'keep');
      const link = path.join(tmp, 'junction');
      await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
      const linked = new RawCacheService({ cacheDir: path.join(link, 'cache'), inspectVolume: async () => 'fixed' });
      await assert.rejects(() => linked.configure({ enabled: true, quotaBytes: 1000 }), /symlink/i);
      await assert.rejects(() => linked.purge(), /symlink/i);
      assert.equal(await fs.readFile(path.join(outside, 'keep.txt'), 'utf8'), 'keep');
      assert.deepEqual(await fs.readdir(outside), ['keep.txt']);
      await fs.unlink(link);
    });
    console.log(`RAW_CACHE_PASS ${passed}`);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
main().catch((error: unknown) => { console.error('RAW_CACHE_FAIL', error); process.exitCode = 1; });
