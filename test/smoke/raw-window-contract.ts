import assert from 'node:assert/strict';
import { createSourceRouter } from '../../src/core/raw/sourceRouting';
import { createRawDevelopController } from '../../src/stores/rawDevelop';
import { createRawAdoptionCoordinator } from '../../src/core/raw/rawAdoption';
import type { RawLocator } from '../../src/core/raw/rawDecodeTypes';
import type { RawDevelopedSource } from '../../src/core/raw/rawDevelopment';

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==';
const preview = { version: 1 as const, mimeType: 'image/png' as const, width: 1, height: 1, dataUrl: PNG_1X1 };
const locator: RawLocator = {
  sourceId: 'source_contract',
  fingerprint: { algorithm: 'sha256', sha256: '0'.repeat(64), sizeBytes: 17 },
  name: 'camera.arw',
};
const manifest = { version: 1 as const, cacheEntryId: 'manifest_contract', width: 1, height: 1, tileSize: 256 as const,
  workingSpace: 'linear-rec2020-d65' as const, pixelFormat: 'rgb16le' as const,
  tiles: [{ id: 'tile_contract', x: 0, y: 0, width: 1, height: 1, byteLength: 6, sha256: '0'.repeat(64) }] };

// The editor-side stand-in: only adoption may change it.
const editor = { source: 'none', params: '{"exposure":1}', layers: '[]', undo: '[]' };
const editorState = (): string => JSON.stringify(editor);
const trace: string[] = [];

const draft = createRawDevelopController({
  decode: async () => ({ ok: true as const, preview: { png: new ArrayBuffer(0), width: 1, height: 1 },
    source: { state: 'ready' as const, manifest, decode: {} as never } }),
  cancel: async () => true,
  relocate: async () => ({ ok: true as const, locator }),
  selectCache: async () => ({ token: 'offer', location: 'cache-display' }),
  configureCache: async () => ({ enabled: true, quotaBytes: 2 * 1024 * 1024 * 1024, committedBytes: 0, stagingBytes: 0, entries: 0 }),
});
const adoption = createRawAdoptionCoordinator({
  acquireLease: async (id) => { trace.push(`pin:${id}`); return id; },
  releaseLease: async (lease) => { trace.push(`unpin:${lease}`); },
  preflight: async (candidate) => { trace.push(`preflight:${candidate.ref.state}`); },
  adopt: (candidate) => {
    trace.push(`adopt:${candidate.ref.state}`);
    editor.source = candidate.ref.state;
  },
});
const router = createSourceRouter({
  openDraft: async (origin, _path, _name) => {
    trace.push(`draft:${origin}`);
    draft.openDraft(locator, preview);
    return true;
  },
  openDirect: async (origin) => { trace.push(`direct:${origin}`); return true; },
});

// --- 1. non-RAW formats never reach the development window ---
for (const name of ['a.jpg', 'b.png', 'c.tif', 'd.webp']) {
  assert.equal(await router.open(`C:/p/${name}`, name, 'picker'), true);
}
assert.deepEqual(trace, ['direct:picker', 'direct:picker', 'direct:picker', 'direct:picker']);
assert.equal(draft.state.open, false, 'non-RAW imports never open the window');
trace.length = 0;
console.log('  ✓ JPEG, PNG, TIFF and WebP bypass the development window entirely');

// --- 2. a RAW entry opens the window and produces a bounded candidate ---
assert.equal(await router.open('C:/p/camera.arw', 'camera.arw', 'drop'), true);
assert.deepEqual(trace, ['draft:drop']);
assert.equal(draft.state.open, true, 'the RAW entry opens the development window');
assert.equal(draft.state.highBitDepth, false, 'high bit depth stays opt-in');
assert.equal(draft.state.status, 'compatibility', 'the default draft is an explicit compatibility preview');
assert.equal(editorState(), '{"source":"none","params":"{\\"exposure\\":1}","layers":"[]","undo":"[]"}',
  'opening the window must not touch the editor');
const compatibility = draft.confirmDraft();
assert.equal(compatibility?.ref.state, 'compatibility');
assert.equal(compatibility?.source, null, 'a compatibility candidate carries no cache tiles');
console.log('  ✓ a RAW entry opens the window and confirms a bounded compatibility candidate');

// --- 3. confirming the candidate adopts it without disturbing editor state ---
const beforeAdopt = editorState();
await adoption.adopt(compatibility!);
assert.equal(adoption.active(), compatibility);
assert.deepEqual(trace, ['draft:drop', 'preflight:compatibility', 'adopt:compatibility'],
  'a compatibility adoption neither pins nor reads the cache');
assert.notEqual(editorState(), beforeAdopt, 'adoption swaps the source');
assert.equal(editor.source, 'compatibility');
assert.equal(JSON.parse(editorState()).params, '{"exposure":1}', 'adoption preserves edit params');
assert.equal(JSON.parse(editorState()).layers, '[]', 'adoption preserves layers');
assert.equal(JSON.parse(editorState()).undo, '[]', 'adoption preserves undo history');
trace.length = 0;
console.log('  ✓ confirming the candidate adopts it while params, layers and undo stay intact');

// --- 4. a high-bit-depth draft pins the prospective entry before commit ---
draft.openDraft(locator, preview);
draft.setHighBitDepth(true);
await draft.chooseCacheLocation();
await draft.confirmCacheConsent();
await draft.decodeDraft();
assert.equal(draft.state.status, 'ready');
const ready = draft.confirmDraft() as RawDevelopedSource;
assert.equal(ready?.source?.manifest.cacheEntryId, 'manifest_contract');
await adoption.adopt(ready);
assert.deepEqual(trace, ['pin:manifest_contract', 'preflight:ready', 'adopt:ready'],
  'a ready candidate pins its cache entry before preflight and commit');
assert.equal(adoption.active(), ready);
console.log('  ✓ a high-bit-depth draft produces a ready candidate that adopts cleanly');
trace.length = 0;

// --- 5. cancelling the window leaves the active source and editor untouched ---
const beforeCancel = editorState();
await router.open('C:/p/camera.arw', 'camera.arw', 'recent');
draft.cancelDraft();
assert.equal(draft.state.open, false, 'cancel closes the window');
assert.equal(adoption.active(), ready, 'cancel keeps the previously adopted source');
assert.equal(editorState(), beforeCancel, 'cancel must not mutate editor state');
assert.deepEqual(trace, ['draft:recent'], 'cancel performs no lease or adoption work');
trace.length = 0;
console.log('  ✓ cancelling the window keeps the active source and editor untouched');

// --- 6. a draft that cannot produce a candidate never reaches adoption ---
const beforeFailure = editorState();
await router.open('C:/p/camera.arw', 'camera.arw', 'session');
draft.setHighBitDepth(true);
draft.setFailure({ code: 'RAW_SOURCE_MISSING' });
assert.equal(draft.state.candidate, null, 'a failed draft exposes no candidate');
assert.equal(draft.confirmDraft(), null, 'a failed draft cannot be confirmed');
assert.deepEqual(draft.actionsForFailure(), ['relocate', 'compatibility', 'cancel'],
  'a missing source offers relocate, compatibility and cancel');
assert.equal(adoption.active(), ready, 'a failed draft leaves the adopted source alone');
assert.equal(editorState(), beforeFailure, 'a failed draft must not mutate editor state');
console.log('  ✓ a failed draft exposes recoverable actions and never reaches adoption');

console.log('RAW_WINDOW_CONTRACT_PASS entry routing, draft confirmation, adoption and recovery agree end to end');
