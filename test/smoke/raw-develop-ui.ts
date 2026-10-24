import assert from 'node:assert/strict';
import { createRawDevelopController } from '../../src/stores/rawDevelop';
import { normalizeRawDevelopment } from '../../src/core/raw/rawDevelopment';
import type { RawLocator } from '../../src/core/raw/rawDecodeTypes';

const locator: RawLocator = {
  sourceId: 'raw-source-1',
  fingerprint: { algorithm: 'sha256', sha256: 'a'.repeat(64), sizeBytes: 17 },
  name: 'camera.dng',
};
const manifest = { version: 1 as const, cacheEntryId: 'cache-entry-1', width: 1, height: 1, tileSize: 256 as const,
  workingSpace: 'linear-rec2020-d65' as const, pixelFormat: 'rgb16le' as const,
  tiles: [{ id: 'tile-1', x: 0, y: 0, width: 1, height: 1, byteLength: 6, sha256: 'b'.repeat(64) }] };
const preview = {
  version: 1 as const, mimeType: 'image/png' as const, width: 1, height: 1,
  dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9J4K8AAAAASUVORK5CYII=',
};

async function main() {
  let calls = 0;
  let cancelled = 0;
  let cacheSelects = 0;
  let cacheWrites = 0;
  const controller = createRawDevelopController({
    decode: async () => {
      calls++;
      return { ok: true as const, preview: { png: new ArrayBuffer(0), width: 1, height: 1 },
        source: { state: 'ready' as const, manifest, decode: {} as never } };
    },
    cancel: async () => { cancelled++; return true; },
    relocate: async () => ({ ok: false as const, error: { code: 'RAW_SOURCE_MISSING' as const } }),
    selectCache: async () => { cacheSelects++; return { token: 'cache-offer', location: 'cache-display' }; },
    configureCache: async () => { cacheWrites++; return { enabled: true, quotaBytes: 2 * 1024 * 1024 * 1024, committedBytes: 0, stagingBytes: 0, entries: 0 }; },
  });

  controller.openDraft(locator);
  assert.equal(controller.state.candidate, null, 'unbounded or missing compatibility preview cannot be confirmed');
  assert.equal(controller.confirmDraft(), null, 'missing compatibility preview keeps confirmation unavailable');
  assert.equal(controller.state.status, 'error', 'missing preview is an actionable draft error, not a silent fallback');

  controller.openDraft(locator, preview);
  assert.equal(controller.state.open, true, 'opening a RAW creates only a draft');
  assert.equal(controller.state.highBitDepth, false, 'high bit depth remains opt-in');
  assert.equal(controller.state.status, 'compatibility', 'the default is an explicit compatibility-preview draft');
  assert.equal(calls, 0, 'opening does not decode or write cache');
  const compatibility = controller.confirmDraft();
  assert.equal(compatibility?.ref.state, 'compatibility', 'default compatibility preview can be confirmed without high-bit depth');
  assert.equal(normalizeRawDevelopment(compatibility?.ref)?.state, 'compatibility', 'compatibility candidate is bounded and project-valid');
  assert.equal(compatibility?.source, null, 'compatibility confirmation returns only a candidate for later editor adoption');
  assert.equal(controller.state.open, false, 'compatibility confirmation closes the draft without editor adoption');

  controller.openDraft(locator);
  controller.cancelDraft();
  assert.equal(controller.state.open, false, 'cancel closes without returning a committed source');
  assert.equal(cancelled, 0, 'idle cancellation does not touch a worker');

  controller.openDraft(locator, preview);
  controller.setHighBitDepth(true);
  assert.equal(cacheSelects, 0, 'opting in alone does not open a cache picker');
  await controller.chooseCacheLocation();
  assert.equal(cacheSelects, 1, 'cache selection follows an explicit high-bit-depth action');
  assert.equal(cacheWrites, 0, 'selecting a cache does not grant write consent');
  await controller.confirmCacheConsent();
  assert.equal(cacheWrites, 1, 'cache writes begin only after explicit confirmation');
  await controller.decodeDraft();
  assert.equal(calls, 1, 'only explicit high-bit-depth selection starts draft decode');
  assert.equal(controller.state.status, 'ready', 'successful decode remains draft-only');
  const candidate = controller.confirmDraft();
  assert.equal(candidate?.source?.manifest.cacheEntryId, 'cache-entry-1', 'confirmation returns a candidate for a later editor adoption');
  assert.equal(controller.state.open, false, 'confirmation closes the draft rather than adopting it');

  controller.openDraft(locator, preview);
  controller.setHighBitDepth(true);
  controller.setFailure({ code: 'RAW_SOURCE_MISSING' });
  assert.deepEqual(controller.actionsForFailure(), ['relocate', 'compatibility', 'cancel'], 'typed missing-source error exposes recoverable actions');
  controller.chooseCompatibilityPreview();
  assert.equal(controller.state.status, 'compatibility', 'compatibility is explicit and never a silent JPEG fallback');
  console.log('RAW_DEVELOP_UI_PASS draft-only opt-in, cancel, confirm candidate, typed recovery');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
