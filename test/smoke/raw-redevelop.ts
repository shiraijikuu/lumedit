import assert from 'node:assert/strict';
import { createRawAdoptionCoordinator, RawAdoptionCancelled } from '../../src/core/raw/rawAdoption';
import type { RawDevelopedSource } from '../../src/core/raw/rawDevelopment';

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==';
const preview = { version: 1 as const, mimeType: 'image/png' as const, width: 1, height: 1, dataUrl: PNG_1X1 };
const tick = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });
/** Fingerprints must be lowercase hex, so they cannot be derived from the source letter. */
const FINGERPRINT = { algorithm: 'sha256' as const, sha256: '0'.repeat(64), sizeBytes: 1 };

function readySource(id: string): RawDevelopedSource {
  return {
    ref: { version: 1, sourceId: `source_${id}`, fingerprint: { ...FINGERPRINT },
      development: { version: 1, quality: 'fast', highBitDepth: true },
      manifest: { version: 1, id: `manifest_${id}` },
      state: 'ready', lastPreview: preview, fallbackReason: null },
    source: { manifest: { version: 1, cacheEntryId: `manifest_${id}`, width: 1, height: 1, tileSize: 256,
      workingSpace: 'linear-rec2020-d65', pixelFormat: 'rgb16le',
      tiles: [{ id: `tile_${id}`, x: 0, y: 0, width: 1, height: 1, byteLength: 6, sha256: '0'.repeat(64) }] } },
  };
}
function compatibilitySource(id: string): RawDevelopedSource {
  return {
    ref: { version: 1, sourceId: `source_${id}`, fingerprint: { ...FINGERPRINT },
      development: { version: 1, quality: 'fast', highBitDepth: false },
      manifest: null, state: 'compatibility', lastPreview: preview,
      fallbackReason: 'raw-development-compatibility' },
    source: null,
  };
}

// Stand-in for the editor store: only deps.adopt may touch it. If anything else
// changes it, a failed candidate leaked into live editor state.
const editor = {
  source: 'original',
  params: { exposure: 1.5, lut: { id: 'builtin:film' } },
  layers: [{ id: 'layer-1', opacity: 0.4 }],
  undo: [{ step: 1 }, { step: 2 }],
};
const editorState = (): string => JSON.stringify(editor);

const events: string[] = [];
let preflightFail = false;
let adoptFail = false;
let adoptCalls = 0;
let preflightGate: Promise<void> | null = null;
let openGate: (() => void) | null = null;

function armGate(): void {
  preflightGate = new Promise<void>((resolve) => { openGate = resolve; });
}
function releaseGate(): void {
  const open = openGate;
  openGate = null;
  preflightGate = null;
  open?.();
}

const coordinator = createRawAdoptionCoordinator({
  acquireLease: async (id) => { events.push(`pin:${id}`); return `lease:${id}`; },
  releaseLease: async (lease) => { events.push(`unpin:${lease}`); },
  preflight: async (candidate) => {
    events.push(`preflight:${candidate.ref.manifest?.id ?? 'compatibility'}`);
    if (preflightGate) await preflightGate;
    if (preflightFail) throw new Error('preflight failed');
  },
  adopt: (candidate) => {
    adoptCalls++;
    events.push(`adopt:${candidate.ref.manifest?.id ?? 'compatibility'}`);
    if (adoptFail) throw new Error('adopt failed');
    editor.source = candidate.ref.manifest?.id ?? 'compatibility';
  },
});

// --- 1. successful adoption pins, preflights, then commits ---
const first = readySource('a');
await coordinator.adopt(first);
assert.equal(coordinator.active(), first);
assert.equal(editor.source, 'manifest_a');
assert.deepEqual(events, ['pin:manifest_a', 'preflight:manifest_a', 'adopt:manifest_a']);
assert.equal(coordinator.inFlight(), false);
events.length = 0;

// --- 2. preflight failure leaves source, editor, and old lease untouched ---
const beforePreflightFail = editorState();
preflightFail = true;
await assert.rejects(() => coordinator.adopt(readySource('b')), /preflight failed/);
preflightFail = false;
assert.equal(coordinator.active(), first, 'failed preflight keeps the old active source');
assert.equal(editorState(), beforePreflightFail, 'failed preflight must not mutate editor state');
assert.deepEqual(events, ['pin:manifest_b', 'preflight:manifest_b', 'unpin:lease:manifest_b'],
  'failed preflight releases only the prospective lease');
events.length = 0;

// --- 3. synchronous adopt failure keeps editor and active source intact ---
const beforeAdoptFail = editorState();
adoptFail = true;
await assert.rejects(() => coordinator.adopt(readySource('c')), /adopt failed/);
adoptFail = false;
assert.equal(coordinator.active(), first, 'failed adoption keeps the old active source');
assert.equal(editorState(), beforeAdoptFail, 'failed adoption must not mutate editor state');
assert.deepEqual(events, ['pin:manifest_c', 'preflight:manifest_c', 'adopt:manifest_c', 'unpin:lease:manifest_c']);
events.length = 0;

// --- 4. a second adoption is refused while one is in flight ---
armGate();
const pending = coordinator.adopt(readySource('d'));
await tick();
assert.equal(coordinator.inFlight(), true, 'adoption marks itself in flight across the preflight await');
await assert.rejects(() => coordinator.adopt(readySource('e')), /already in progress/);
assert.equal(coordinator.inFlight(), true);

// --- 5. cancel during preflight aborts cleanly and never touches the active source ---
const beforeCancel = editorState();
const callsBeforeCancel = adoptCalls;
coordinator.cancelPending();
assert.equal(coordinator.inFlight(), false, 'cancel clears the in-flight marker immediately');
releaseGate();
await assert.rejects(() => pending, RawAdoptionCancelled);
assert.equal(coordinator.active(), first, 'cancel during preflight keeps the old active source');
assert.equal(editorState(), beforeCancel, 'cancel during preflight must not mutate editor state');
assert.equal(adoptCalls, callsBeforeCancel, 'cancel before commit must not reach deps.adopt');
assert.deepEqual(events, ['pin:manifest_d', 'preflight:manifest_d', 'unpin:lease:manifest_d'],
  'cancel releases only the prospective lease');
events.length = 0;

// --- 6. the coordinator is immediately reusable after a cancel ---
const second = readySource('f');
await coordinator.adopt(second);
assert.equal(coordinator.active(), second);
assert.equal(editor.source, 'manifest_f');
assert.deepEqual(events, ['pin:manifest_f', 'preflight:manifest_f', 'adopt:manifest_f', 'unpin:lease:manifest_a'],
  'successful re-adoption releases the previous lease only after commit');
events.length = 0;

// --- 7. a compatibility candidate needs no cache lease ---
const compat = compatibilitySource('g');
await coordinator.adopt(compat);
assert.equal(coordinator.active(), compat);
assert.equal(editor.source, 'compatibility');
assert.deepEqual(events, ['preflight:compatibility', 'adopt:compatibility', 'unpin:lease:manifest_f'],
  'compatibility adoption neither pins nor reads a cache entry');
events.length = 0;

// --- 8. a compatibility candidate may not smuggle cache tiles ---
await assert.rejects(
  () => coordinator.adopt({ ...compat, source: readySource('h').source }),
  /compatibility source cannot carry cache tiles/);
assert.equal(coordinator.active(), compat);
assert.equal(events.length, 0, 'a rejected candidate performs no lease or preflight work');

// --- 9. a ready candidate must carry a manifest matching its ref ---
const mismatched = readySource('i');
await assert.rejects(
  () => coordinator.adopt({ ref: { ...mismatched.ref, manifest: { version: 1, id: 'manifest_other' } }, source: mismatched.source }),
  /manifest mismatch/);
assert.equal(events.length, 0);

// --- 10. stale sources are refused before any work ---
const stale = readySource('j');
await assert.rejects(
  () => coordinator.adopt({ ...stale, ref: { ...stale.ref, state: 'stale' } }),
  /requires recoverable source/);
assert.equal(events.length, 0);

// --- 11. the draft seed reads the active source without clearing it ---
assert.equal(coordinator.returnToDraft(), compat);
assert.equal(coordinator.active(), compat, 'returnToDraft must not clear the active source');
assert.equal(editor.source, 'compatibility');

// --- 12. release drops the active source; the compatibility source held no lease ---
await coordinator.release();
assert.equal(coordinator.active(), null);
assert.deepEqual(events, [], 'the compatibility source had no lease left to release');

// --- 13. a cache rejection before preflight touches neither editor nor source ---
const beforeCacheRejection = editorState();
let preflightCalls = 0;
const rejecting = createRawAdoptionCoordinator({
  acquireLease: async () => { throw new Error('RAW_CACHE_CAPACITY'); },
  releaseLease: async () => { throw new Error('nothing to release'); },
  preflight: async () => { preflightCalls++; },
  adopt: () => { preflightCalls += 100; },
});
await assert.rejects(() => rejecting.adopt(readySource('k')), /RAW_CACHE_CAPACITY/);
assert.equal(preflightCalls, 0, 'a cache rejection must not reach preflight or adopt');
assert.equal(rejecting.active(), null);
assert.equal(editorState(), beforeCacheRejection, 'a cache rejection must not mutate editor state');
assert.equal(rejecting.inFlight(), false, 'a cache rejection clears the in-flight marker');

// --- 14. the staged editor image is committed only after preflight succeeds ---
let stagedImage = 'old-image';
let failStagePreflight = true;
const staged = createRawAdoptionCoordinator({
  acquireLease: async id => `lease:${id}`,
  releaseLease: async () => {},
  preflight: async () => { if (failStagePreflight) throw new Error('renderer preflight failed'); },
  adopt: () => {},
});
await assert.rejects(() => staged.adopt(readySource('l'), () => { stagedImage = 'new-image'; }), /renderer preflight failed/);
assert.equal(stagedImage, 'old-image', 'failed preflight must not commit the prepared image');
failStagePreflight = false;
await staged.adopt(readySource('l'), () => { stagedImage = 'new-image'; });
assert.equal(stagedImage, 'new-image', 'prepared image commits inside the synchronous adoption boundary');

console.log('RAW_REDEVELOP_PASS atomic adoption, cancel/adopt race, lease ordering, editor invariance');
