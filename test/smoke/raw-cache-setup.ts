import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RawCacheSetup } from '../../electron/rawCacheSetup';

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'raw-consent-'));
  try {
    const setup = new RawCacheSetup({ forbiddenRoots: [], inspectVolume: async () => 'fixed', minFreeBytes: 0 });
    assert.equal(setup.service, undefined);
    const denied = await setup.select(async () => null);
    assert.equal(denied, null); assert.equal(setup.service, undefined);
    await assert.rejects(setup.configure({ enabled: true, quotaBytes: 1024, token: 'invented' }), /confirmation/i);
    assert.deepEqual(await fs.readdir(temp), [], 'unconfirmed request creates nothing');
    const offer = await setup.select(async () => temp);
    assert.ok(offer?.token); assert.deepEqual(await fs.readdir(temp), [], 'selecting remains read-only');
    await setup.configure({ enabled: true, quotaBytes: 1048576, token: offer!.token });
    assert.equal((await setup.usage()).enabled, true);
    await assert.rejects(setup.configure({ enabled: true, quotaBytes: 1048576, token: offer!.token }), /confirmation/i);
    await assert.rejects(setup.configure({ enabled: true, quotaBytes: 1048576, token: 'x', path: temp } as any), /configuration/i);
    const service = setup.service!;
    await service.createEntry();
    await setup.configure({ enabled: false });
    await assert.rejects(service.createEntry(), /disabled/i);
    const purged = await setup.purge(); assert.ok(purged.reclaimedBytes > 0);
    assert.equal((await setup.usage()).committedBytes, 0);
    console.log('RAW_CACHE_SETUP_PASS native selection token, no pre-consent writes, disabled writes, purge');
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
