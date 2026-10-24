import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { useEditorStore } from '../../src/stores/editor';
import { useRawDevelopStore } from '../../src/stores/rawDevelop';

setActivePinia(createPinia());
const store = useEditorStore();

store.params.levels.inputBlack = 12;
store.params.photoFilter.density = 31;
store.params.primary.lift.r = 0.1;
store.saveSnapshot();
store.params.levels.inputBlack = 88;
store.params.photoFilter.density = 77;
store.params.primary.lift.r = 0.8;
store.undoEdit();

assert.equal(store.params.levels.inputBlack, 12, 'undo must restore Levels');
assert.equal(store.params.photoFilter.density, 31, 'undo must restore Photo Filter');
assert.equal(store.params.primary.lift.r, 0.1, 'undo must restore Primary controls');
console.log('  ✓ editor restoreParams restores all adjustment groups');

// ---------- 非破坏性 RAW 采用：失败路径不得改动参数、图层与撤销栈 ----------
const fingerprint = { algorithm: 'sha256' as const, sha256: '0'.repeat(64), sizeBytes: 1 };
const beforeAdopt = {
  params: JSON.stringify(store.params),
  canUndo: store.canUndo,
  layers: JSON.stringify(store.params.blend?.layers ?? []),
};
const staleSource = {
  ref: { version: 1 as const, sourceId: 'source_a', fingerprint: { ...fingerprint },
    development: { version: 1 as const, quality: 'fast' as const, highBitDepth: true },
    manifest: { version: 1 as const, id: 'manifest_a' },
    state: 'stale' as const, lastPreview: null, fallbackReason: null },
  source: null,
};
await assert.rejects(() => store.adoptRawDevelopedSource(staleSource), /recoverable source/);
assert.equal(JSON.stringify(store.params), beforeAdopt.params, 'failed RAW adoption must not change params');
assert.equal(store.canUndo, beforeAdopt.canUndo, 'failed RAW adoption must not push undo history');
assert.equal(JSON.stringify(store.params.blend?.layers ?? []), beforeAdopt.layers,
  'failed RAW adoption must not change layers');
console.log('  ✓ failed RAW adoption leaves params, layers and undo untouched');

// ---------- 成功采用只换来源，不重置编辑参数与撤销历史 ----------
const preview = { version: 1 as const, mimeType: 'image/png' as const, width: 1, height: 1,
  dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==' };
const windowStub = {
  api: {
    rawCache: { pin: async (id: string) => id, unpin: async () => {} },
    readRawTile: async () => new Uint8Array(6),
    openImages: async () => [{ path: 'C:/photos/a.arw', name: 'a.arw' }],
    authorizeRawSource: async () => ({ ok: true,
      locator: { sourceId: 'source_picker', fingerprint: { ...fingerprint }, name: 'a.arw' } }),
    readBuffer: async () => new ArrayBuffer(8),
  },
};
(globalThis as unknown as { window: unknown }).window = windowStub;
const readySource = {
  ref: { version: 1 as const, sourceId: 'source_b', fingerprint: { ...fingerprint },
    development: { version: 1 as const, quality: 'fast' as const, highBitDepth: true },
    manifest: { version: 1 as const, id: 'manifest_b' },
    state: 'ready' as const, lastPreview: preview, fallbackReason: null },
  source: { manifest: { version: 1 as const, cacheEntryId: 'manifest_b', width: 1, height: 1,
    tileSize: 256 as const, workingSpace: 'linear-rec2020-d65' as const, pixelFormat: 'rgb16le' as const,
    tiles: [{ id: 'tile_b', x: 0, y: 0, width: 1, height: 1, byteLength: 6, sha256: '0'.repeat(64) }] } },
};
const canUndoBeforeSuccess = store.canUndo;
await store.adoptRawDevelopedSource(readySource);
assert.equal(store.params.rawDevelopment?.state, 'ready', 'successful adoption stores the development reference');
assert.equal(store.params.levels.inputBlack, 12, 'successful adoption keeps edit params');
assert.equal(store.params.primary.lift.r, 0.1, 'successful adoption keeps adjustment groups');
assert.equal(store.canUndo, canUndoBeforeSuccess, 'successful adoption must not push an undo entry');
assert.equal(store.returnToRawDevelopment(), null,
  'returnToRawDevelopment refuses to seed a draft when no RAW image is open');
console.log('  ✓ successful RAW adoption swaps the source without resetting editor state');

// ---------- 统一路由：picker 选到 RAW 必须先开开发窗口，不能直接加载 ----------
const rawDevelop = useRawDevelopStore();
assert.equal(store.hasImage, false, 'no image is loaded before the picker runs');
await store.openPicker();
assert.equal(rawDevelop.state.open, true, 'picking a RAW must open the development window');
assert.equal(rawDevelop.state.locator?.name, 'a.arw', 'the draft window carries the picked source');
assert.equal(store.hasImage, false, 'a RAW pick must not load the image before the user confirms');
rawDevelop.state.open = false;
store.cancelRawDraftOpen();
console.log('  ✓ picking a RAW opens the development window instead of loading it');
