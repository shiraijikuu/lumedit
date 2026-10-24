import assert from 'node:assert/strict';
import { planProjectRawOpen } from '../../src/core/raw/sourceRouting';
import { parseProject, serializeProject } from '../../src/core/project/projectFile';
import { ensureParams } from '../../src/types/EditParams';

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==';
const preview = { version: 1 as const, mimeType: 'image/png' as const, width: 1, height: 1, dataUrl: PNG_1X1 };
const fingerprint = { algorithm: 'sha256' as const, sha256: '0'.repeat(64), sizeBytes: 1 };

function ref(overrides: Record<string, unknown>): Record<string, unknown> {
  return { version: 1, sourceId: 'source_a', fingerprint: { ...fingerprint },
    development: { version: 1, quality: 'fast', highBitDepth: true },
    manifest: { version: 1, id: 'manifest_a' },
    state: 'ready', lastPreview: preview, fallbackReason: null, ...overrides };
}

// --- non-RAW projects never touch the RAW path ---
assert.deepEqual(planProjectRawOpen({ name: 'photo.jpg', path: 'C:/p/photo.jpg', ref: null }), { kind: 'direct' });
assert.deepEqual(planProjectRawOpen({ name: 'scan.tif', path: 'C:/p/scan.tif', ref: ref({}) }), { kind: 'direct' },
  'a non-RAW project must not adopt a RAW reference even if one is present');
console.log('  ✓ JPEG and TIFF projects open directly');

// --- a ready reference with its bounded preview is adopted, never re-decoded ---
const ready = planProjectRawOpen({ name: 'a.arw', path: 'C:/p/a.arw', ref: ref({}) });
assert.equal(ready.kind, 'adopt');
assert.equal(ready.kind === 'adopt' ? ready.ref.state : null, 'ready');
assert.equal(ready.kind === 'adopt' ? ready.ref.manifest?.id : null, 'manifest_a');
console.log('  ✓ a ready RAW project adopts its stored reference without decoding');

// --- a compatibility reference is adopted the same way ---
const compat = planProjectRawOpen({
  name: 'b.arw', path: 'C:/p/b.arw',
  ref: ref({ state: 'compatibility', manifest: null, development: { version: 1, quality: 'fast', highBitDepth: false },
    fallbackReason: 'raw-development-compatibility' }),
});
assert.equal(compat.kind, 'adopt');
assert.equal(compat.kind === 'adopt' ? compat.ref.state : null, 'compatibility');
console.log('  ✓ a compatibility RAW project adopts without cache state');

// --- missing reference recovers with no preview and an explicit reason ---
const missing = planProjectRawOpen({ name: 'c.arw', path: 'C:/p/c.arw', ref: null });
assert.equal(missing.kind, 'recover');
assert.equal(missing.kind === 'recover' ? missing.preview : 'x', null);
assert.equal(missing.kind === 'recover' ? missing.reason : '', 'raw-development-missing');
console.log('  ✓ a project without a development reference falls back to recovery');

// --- stale reference keeps its bounded preview and reported reason ---
const stale = planProjectRawOpen({ name: 'd.arw', path: 'C:/p/d.arw', ref: ref({ state: 'stale', manifest: null }) });
assert.equal(stale.kind, 'recover');
assert.equal(stale.kind === 'recover' ? stale.preview?.width : 0, 1, 'the stored preview survives a stale reference');
assert.equal(stale.kind === 'recover' ? stale.ref?.state : '', 'stale');
console.log('  ✓ a stale reference keeps its bounded preview for recovery');

// --- a ready reference missing its preview is demoted to stale, never adopted blind ---
const noPreview = planProjectRawOpen({ name: 'e.arw', path: 'C:/p/e.arw', ref: ref({ lastPreview: null }) });
assert.equal(noPreview.kind, 'recover');
assert.equal(noPreview.kind === 'recover' ? noPreview.ref?.state : '', 'stale',
  'normalization demotes a preview-less ready reference to stale');
assert.equal(noPreview.kind === 'recover' ? noPreview.reason : '', 'raw-development-invalid');
console.log('  ✓ a reference without its bounded preview is recoverable, not adoptable');

// --- unknown or malformed references degrade to recovery instead of throwing ---
const garbage = planProjectRawOpen({ name: 'f.arw', path: 'C:/p/f.arw', ref: { version: 99, sourceId: 'x' } });
assert.equal(garbage.kind, 'recover');
assert.equal(garbage.kind === 'recover' ? garbage.ref?.state : '', 'stale');
const nonsense = planProjectRawOpen({ name: 'g.arw', path: 'C:/p/g.arw', ref: 'not-an-object' });
assert.equal(nonsense.kind, 'recover');
console.log('  ✓ malformed references degrade to recovery instead of throwing');

// --- RAW projects preserve only a display name, never a native source path ---
const rawParams = ensureParams({ rawDevelopment: ref({}) as any });
const roundTrip = parseProject(serializeProject({
  sourcePath: 'C:/secret/original/a.arw', sourceName: 'a.arw', params: rawParams, externalLut: null,
}));
assert.deepEqual(roundTrip.source, { path: null, name: 'a.arw' });
assert.equal(JSON.stringify(roundTrip).includes('C:/secret/original'), false, 'RAW project must not persist the native path');
assert.equal(planProjectRawOpen({ name: roundTrip.source!.name, path: '', ref: roundTrip.params.rawDevelopment }).kind, 'adopt');
console.log('  ✓ RAW project round-trip keeps its display name and no native path');

console.log('RAW_PROJECT_RECOVERY_PASS project reopen never auto-decodes a RAW');
