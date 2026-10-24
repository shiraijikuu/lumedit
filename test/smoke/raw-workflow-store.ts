import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { useEditorStore } from '../../src/stores/editor';
import { useToasts } from '../../src/stores/toast';

async function main() {
  let writes = 0, decodes = 0;
  let success = false, saved: Uint8Array | null = null;
  const manifest = { version: 1, cacheEntryId: 'ready1', width: 1, height: 1, tileSize: 256,
    workingSpace: 'linear-rec2020-d65', pixelFormat: 'rgb16le',
    tiles: [{ id: 'tile1', x: 0, y: 0, width: 1, height: 1, byteLength: 6, sha256: 'a'.repeat(64) }] };
  const usage = { enabled: false, quotaBytes: 1048576, committedBytes: 0, stagingBytes: 0, entries: 0 };
  (globalThis as any).window = { setTimeout, clearTimeout, api: {
    session: { save: async () => {} },
    rawCache: {
      select: async () => ({ token: 'native-picker-token', location: 'display-location' }),
      configure: async (c: { enabled: boolean }) => { if (c.enabled) writes++; return { ...usage, enabled: c.enabled }; },
      usage: async () => usage,
      purge: async () => ({ reclaimedBytes: 4800 }),
    },
    decodeRawHighBitDepth: async () => { decodes++; return success
      ? { ok: true, preview: { png: new ArrayBuffer(0), width: 1, height: 1 }, source: { state: 'ready', manifest, decode: {} } }
      : { ok: false, error: 'RAW_CACHE_CAPACITY' }; },
    readRawTile: async () => new Uint8Array([0, 56, 0, 56, 0, 56]),
    saveBuffer: async (_name: string, _filters: unknown, bytes: Uint8Array) => { saved = bytes; return 'saved.png'; },
    cancelRawHighBitDepth: async () => true,
  } };
  setActivePinia(createPinia()); const store = useEditorStore();
  assert.equal(store.rawHigh.enabled, false);
  assert.equal(writes, 0); assert.equal(decodes, 0);
  store.imagePath = '/authorized/source.dng';
  store.meta = { sourceFormat: 'raw', origWidth: 1, origHeight: 1, values: {} } as any;
  const preview = { width: 1, height: 1, close() {} } as ImageBitmap;
  const bytes = new ArrayBuffer(6);
  store.previewBitmap = preview; store.sourceBuffer = bytes; store.params.adjust.exposure = 1.5;
  await store.prepareRawHighBitDepth();
  assert.equal(writes, 0); assert.equal(decodes, 0);
  await store.confirmRawHighBitDepth(1048576);
  assert.equal(writes, 1); assert.equal(decodes, 1);
  assert.equal(store.rawHigh.status, 'fallback');
  assert.equal(store.previewBitmap, preview, 'error retains editable preview');
  assert.equal(store.sourceBuffer, bytes); assert.equal(store.params.adjust.exposure, 1.5);
  assert.equal(store.params.raw?.source, null);
  await store.disableRawHighBitDepth();
  assert.equal(store.params.raw?.enabled, false);
  await store.purgeRawCache(); assert.equal(store.rawHigh.reclaimedBytes, 4800);
  success = true; store.params.adjust.exposure = 0;
  await store.prepareRawHighBitDepth(); await store.confirmRawHighBitDepth(1048576);
  assert.equal(store.rawHigh.status, 'ready'); assert.equal(store.rawSource?.manifest.cacheEntryId, 'ready1');
  store.exportOptions.format = 'png16'; store.exportOptions.scale = 1; store.exportOptions.keepExif = false;
  const exported = await store.exportCurrent();
  assert.equal(exported, 'saved.png', `store passes a cloneable source into real RAW export: ${useToasts().list.map(t => t.text).join(';')}`);
  assert.ok(saved && (saved as Uint8Array).length > 40, 'actual PNG16 bytes saved without decoding original bytes');
  store.exportOptions.format = 'jpeg'; saved = null;
  assert.equal(await store.exportCurrent(), null, 'incompatible format never silently exports preview');
  assert.equal(saved, null);
  await store.disableRawHighBitDepth();
  store.previewBitmap = null; store.imagePath = null;
  console.log('RAW_WORKFLOW_STORE_PASS default off, confirmation order, editable fallback, disable, purge');
}
main().catch(e => { console.error(e); process.exitCode = 1; });
