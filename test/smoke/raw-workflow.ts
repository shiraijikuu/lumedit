import assert from 'node:assert/strict';
import { RawWorkflow } from '../../src/core/raw/rawWorkflow';
import { ensureParams, cloneParams, defaultEditParams } from '../../src/types/EditParams';
import { parseProject, serializeProject } from '../../src/core/project/projectFile';
import type { RawHighBitDepthResponse } from '../../src/core/raw/rawDecodeTypes';

async function main() {
  const old = parseProject(JSON.stringify({ app: 'lumedit', version: 1, params: { adjust: { exposure: 1.25 } } }));
  assert.equal(old.params.raw?.enabled, false, 'old projects remain disabled');
  assert.equal(old.params.adjust.exposure, 1.25);
  assert.equal(ensureParams({}).raw?.enabled, false);
  const manifest = { version: 1, cacheEntryId: 'entry1', width: 1, height: 1, tileSize: 256,
    workingSpace: 'linear-rec2020-d65', pixelFormat: 'rgb16le',
    tiles: [{ id: 'tile1', x: 0, y: 0, width: 1, height: 1, byteLength: 6, sha256: 'a'.repeat(64) }] };
  const legacyV2 = parseProject(JSON.stringify({ app: 'lumedit', version: 2, params: {
    adjust: { exposure: 1.25 },
    raw: { version: 1, enabled: true, source: { manifest }, fallbackReason: null },
  } }));
  assert.equal(legacyV2.params.raw?.enabled, true, 'v2 preserves its existing RAW settings');
  assert.equal(legacyV2.params.raw?.source?.manifest.cacheEntryId, 'entry1');
  assert.equal(legacyV2.params.adjust.exposure, 1.25, 'v2 migration preserves edits');
  assert.equal(legacyV2.params.rawDevelopment, null, 'v2 remains in legacy development mode');
  const params = cloneParams(defaultEditParams);
  params.raw = { version: 1, enabled: true, source: { manifest: manifest as any }, fallbackReason: null };
  const saved = serializeProject({ sourcePath: null, sourceName: '', params, externalLut: null });
  assert.equal(JSON.parse(saved).version, 3);
  assert.equal(parseProject(saved).params.raw?.source?.manifest.cacheEntryId, 'entry1');
  for (const mutate of [
    (p: any) => p.raw.source.manifest.version = 900,
    (p: any) => p.cameraProfile = { id: 'unknown', version: 900 },
    (p: any) => p.lensProfile = { id: 'unknown', version: 1 },
    (p: any) => p.raw.version = 900,
  ]) {
    const obj = JSON.parse(saved); obj.params.adjust.exposure = 2; mutate(obj.params);
    const migrated = parseProject(JSON.stringify(obj));
    assert.equal(migrated.params.raw?.enabled, false, 'unknown contracts fall back');
    assert.equal(migrated.params.raw?.source, null);
    assert.ok(migrated.params.raw?.fallbackReason);
    assert.equal(migrated.params.adjust.exposure, 2, 'fallback preserves edits');
  }
  const events: string[] = [];
  let rejectSetup = false;
  let decodeError: string | null = null;
  const deferred: { resolve?: (r: RawHighBitDepthResponse) => void } = {};
  const usage = { enabled: true, quotaBytes: 1048576, committedBytes: 0, stagingBytes: 0, entries: 0 };
  const workflow = new RawWorkflow({
    select: async () => { events.push('select'); return { token: 'opaque-confirmation', location: 'display-only cache location' }; },
    configure: async (config) => { events.push(config.enabled ? 'configure' : 'disable'); if (rejectSetup) throw new Error('RAW_CACHE_CAPACITY'); return { ...usage, enabled: config.enabled }; },
    usage: async () => usage,
    purge: async () => { events.push('purge'); return { reclaimedBytes: 2400 }; },
    decode: async () => { events.push('decode'); if (decodeError) return { ok: false, error: decodeError }; return new Promise(r => { deferred.resolve = r; }); },
    cancel: async () => { events.push('cancel'); return true; },
  });
  assert.equal(events.join(','), '', 'construction does not configure, read or decode');
  await workflow.prepare();
  assert.equal(events.join(','), 'select', 'location confirmation precedes configuration/decode');
  assert.equal(workflow.state.status, 'disabled');
  workflow.deny();
  assert.equal(workflow.state.setup, null);
  assert.equal(workflow.state.enabled, false);
  assert.equal(events.join(','), 'select');
  await workflow.prepare(); rejectSetup = true;
  await workflow.enable(1048576, '/authorized/source.dng');
  assert.equal(workflow.state.status, 'fallback');
  assert.equal(workflow.state.enabled, false);
  assert.equal(workflow.state.source, null);
  assert.equal(events.includes('decode'), false, 'low space does not decode');
  rejectSetup = false; decodeError = 'RAW_DECODE_UNAVAILABLE';
  await workflow.prepare(); await workflow.enable(1048576, '/authorized/source.dng');
  assert.equal(workflow.state.status, 'fallback'); assert.equal(workflow.state.source, null);
  decodeError = null;
  await workflow.prepare();
  const pending = workflow.enable(1048576, '/authorized/source.dng');
  while (!deferred.resolve) await Promise.resolve();
  const current = workflow.state.jobId!;
  workflow.progress({ jobId: 'stale', phase: 'tile', ratio: 0.8 });
  assert.equal(workflow.state.progress, 0);
  workflow.progress({ jobId: current, phase: 'tile', ratio: 0.6 });
  assert.equal(workflow.state.progress, 0.6);
  await workflow.disable();
  deferred.resolve!({ ok: true, preview: { png: new ArrayBuffer(0), width: 1, height: 1 }, source: { state: 'ready', manifest: manifest as any, decode: {} as any } });
  await pending;
  assert.equal(workflow.state.enabled, false); assert.equal(workflow.state.source, null, 'late decode cannot re-enable');
  assert.equal(workflow.state.status, 'disabled');
  assert.ok(events.indexOf('cancel') < events.lastIndexOf('disable'));
  await workflow.purge();
  assert.equal(workflow.state.reclaimedBytes, 2400);
  assert.equal(workflow.state.status, 'disabled');

  // 默认位置路径：不选目录、不带令牌也能启用。这是普通 RAW 打开走的那条路，
  // 之前它会被 RAW_CACHE_CONFIRMATION_REQUIRED 挡住。
  {
    const seen: Array<{ token?: string }> = [];
    let requestedQuality = '';
    const direct = new RawWorkflow({
      select: async () => { throw new Error('the default path must never open a picker'); },
      configure: async (config) => { seen.push({ token: config.token }); return { ...usage, enabled: config.enabled }; },
      usage: async () => usage,
      purge: async () => ({ reclaimedBytes: 0 }),
      decode: async (_jobId, request) => {
        requestedQuality = request.quality ?? '';
        return { ok: true, preview: { png: new ArrayBuffer(0), width: 1, height: 1 },
          source: { state: 'ready', manifest: manifest as any, decode: {} as any } };
      },
      cancel: async () => true,
      settings: async () => ({ quotaBytes: 8 * 1024 ** 3, location: '/appdata/raw/raw-v1',
        builtIn: true, defaultQuotaBytes: 8 * 1024 ** 3, usage }),
    });
    await direct.enable(8 * 1024 ** 3, '/authorized/source.dng');
    assert.equal(direct.state.enabled, true, 'enable works without a prior location pick');
    assert.equal(direct.state.status, 'ready');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].token, undefined, 'the default path sends no confirmation token');
    assert.equal(direct.state.location, '/appdata/raw/raw-v1', 'location is read back from settings');
    assert.equal(requestedQuality, 'high', 'default decode quality is high');
  }
  console.log('RAW_WORKFLOW_PASS migration, consent, capacity/error fallback, progress, disable race, reclaimed bytes, default location');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
