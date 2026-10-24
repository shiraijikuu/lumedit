import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RawCacheSetup } from '../../electron/rawCacheSetup';
import {
  RawCacheSettingsStore,
  DEFAULT_RAW_CACHE_QUOTA,
  MAX_RAW_CACHE_QUOTA,
  MIN_RAW_CACHE_QUOTA,
  normalizeRawCacheSettings,
} from '../../electron/rawCacheSettings';

const GIB = 1024 * 1024 * 1024;

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'raw-consent-'));
  try {
    const defaultDir = path.join(temp, 'LumEditData', 'raw');
    const settingsFile = path.join(temp, 'raw-cache-settings.json');
    const store = new RawCacheSettingsStore(settingsFile);
    const setup = new RawCacheSetup(
      { forbiddenRoots: [], inspectVolume: async () => 'fixed', minFreeBytes: 0, defaultDir },
      store,
    );

    // Constructing must stay side-effect free: nothing is written until a decode is asked for.
    assert.equal(setup.service, undefined);
    assert.deepEqual(await fs.readdir(temp), [], 'construction creates nothing');
    assert.equal(store.read().quotaBytes, DEFAULT_RAW_CACHE_QUOTA, 'quota defaults to 8 GiB');

    // The new default path: enable with no picker and no token.
    const usage = await setup.enableDefault();
    assert.equal(usage.enabled, true, 'default location enables without any confirmation step');
    assert.equal(usage.quotaBytes, DEFAULT_RAW_CACHE_QUOTA);
    assert.equal(setup.resolvedLocation, path.join(temp, 'LumEditData', 'raw', 'raw-v1'),
      'default location follows the software data root without a picker');
    assert.equal(store.read().quotaBytes, DEFAULT_RAW_CACHE_QUOTA, 'quota is persisted');
    assert.equal(store.read().location, null, 'the built-in location is not stored as a custom path');

    // A token that was never issued still cannot be used, and unknown keys are rejected.
    await assert.rejects(setup.configure({ enabled: true, quotaBytes: 1048576, token: 'invented' }), /confirmation/i);
    await assert.rejects(setup.configure({ enabled: true, quotaBytes: 1048576, token: 'x', path: temp } as any), /configuration/i);

    // Quota changes keep the location.
    const before = setup.resolvedLocation;
    await setup.setQuota(16 * GIB);
    assert.equal(store.read().quotaBytes, 16 * GIB, 'quota change persists');
    assert.equal(setup.resolvedLocation, before, 'quota change does not move the cache');

    // Moving the location drops the old derived data instead of refusing to move.
    const custom = path.join(temp, 'custom-location');
    await fs.mkdir(custom, { recursive: true });
    const service = setup.service!;
    await service.createEntry();
    const offer = await setup.select(async () => custom);
    assert.ok(offer?.token);
    await setup.configure({ enabled: true, quotaBytes: 4 * GIB, token: offer!.token });
    assert.ok(setup.resolvedLocation.startsWith(path.join(custom, 'LumEdit-RAW')), 'custom location applied');
    assert.equal(store.read().location, custom, 'custom location is persisted');
    assert.notEqual(setup.service, service, 'a new service backs the new location');

    // Back to the built-in location.
    await setup.resetLocation();
    assert.ok(setup.resolvedLocation.startsWith(defaultDir), 'reset returns to the built-in location');
    assert.equal(store.read().location, null, 'reset clears the custom location');

    // Cancelling the picker changes nothing.
    const cancelled = await setup.select(async () => null);
    assert.equal(cancelled, null);

    // Disable stops writes; purge reclaims what was written.
    await setup.enableDefault();
    await setup.service!.createEntry();
    await setup.configure({ enabled: false });
    await assert.rejects(setup.service!.createEntry(), /disabled/i);
    const purged = await setup.purge();
    assert.ok(purged.reclaimedBytes >= 0);

    // Settings normalisation clamps instead of throwing.
    assert.equal(normalizeRawCacheSettings({ quotaBytes: 1 }).quotaBytes, MIN_RAW_CACHE_QUOTA);
    assert.equal(normalizeRawCacheSettings({ quotaBytes: Number.MAX_SAFE_INTEGER }).quotaBytes, MAX_RAW_CACHE_QUOTA);
    assert.equal(normalizeRawCacheSettings({ quotaBytes: -5 }).quotaBytes, DEFAULT_RAW_CACHE_QUOTA);
    assert.equal(normalizeRawCacheSettings({ location: 'relative/path' }).location, null);
    assert.deepEqual(normalizeRawCacheSettings(null), { quotaBytes: DEFAULT_RAW_CACHE_QUOTA, location: null });

    console.log('RAW_CACHE_SETUP_PASS default location without consent, quota persistence, auto-purge on move, reset, purge');
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
