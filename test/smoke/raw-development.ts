import assert from 'node:assert/strict';
import { normalizeRawDevelopment, validatePreview } from '../../src/core/raw/rawDevelopment';
import type { RawDevelopmentRef, RawDevelopedSource } from '../../src/core/raw/rawDevelopment';
import { cloneParams, defaultEditParams, ensureParams } from '../../src/types/EditParams';
import { parseProject, serializeProject } from '../../src/core/project/projectFile';

// Real tiny PNG; mutations catch claimed-small previews hiding oversized image headers.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==';
const preview = { version: 1 as const, mimeType: 'image/png' as const, width: 1, height: 1, dataUrl: `data:image/png;base64,${png}` };
const ref: RawDevelopmentRef = {
  version: 1, sourceId: 'source_1',
  fingerprint: { algorithm: 'sha256', sha256: 'a'.repeat(64), sizeBytes: 4096 },
  development: { version: 1, quality: 'high', highBitDepth: true },
  manifest: { version: 1, id: 'manifest_1' }, state: 'ready', lastPreview: preview, fallbackReason: null,
};
const committed: RawDevelopedSource = { ref, source: null };
assert.equal(committed.ref.sourceId, 'source_1');
assert.deepEqual(normalizeRawDevelopment(ref), ref);
assert.deepEqual(validatePreview(preview), preview);
assert.equal(normalizeRawDevelopment(undefined), null);
assert.equal(normalizeRawDevelopment(null), null);

for (const mutation of [
  { sourceId: '/private/raw.nef' }, { sourceId: '../raw' }, { sourceId: '' },
  { fingerprint: { algorithm: 'sha256', sha256: 'A'.repeat(64), sizeBytes: 4096 } },
  { fingerprint: { algorithm: 'sha256', sha256: 'a'.repeat(63), sizeBytes: 4096 } },
  { fingerprint: { algorithm: 'sha256', sha256: 'a'.repeat(64), sizeBytes: -1 } },
  { fingerprint: { algorithm: 'sha256', sha256: 'a'.repeat(64), sizeBytes: 1.5 } },
  { manifest: { version: 1, id: 'C:\\cache\\manifest' } },
  { manifest: { version: 99, id: 'manifest_1' } },
  { development: { version: 1, quality: 'imaginary', highBitDepth: true } },
  { state: 'compatibility', fallbackReason: null }, { state: 'future' }, { version: 99 },
  { originalBytes: 'PRIVATE_RAW_BYTES', cachePath: 'C:\\private\\cache' },
]) {
  const result = normalizeRawDevelopment({ ...ref, ...mutation });
  assert.equal(result?.state, 'stale', JSON.stringify(mutation));
  assert.ok(result?.fallbackReason);
  assert.equal(result?.lastPreview?.dataUrl, preview.dataUrl, 'valid last preview survives stale data');
  assert.ok(!JSON.stringify(result).includes('PRIVATE_RAW_BYTES'));
  assert.ok(!JSON.stringify(result).includes('private'));
}
for (const input of [false, 0, '', [], 'bad']) assert.equal(normalizeRawDevelopment(input)?.state, 'stale');
assert.equal(normalizeRawDevelopment({ ...ref, state: 'compatibility', manifest: null, fallbackReason: 'RAW_WORKER_UNAVAILABLE' })?.state, 'compatibility');
assert.equal(normalizeRawDevelopment({ ...ref, manifest: null })?.state, 'stale');
assert.equal(normalizeRawDevelopment({ ...ref, lastPreview: null })?.state, 'stale');
const safeReason = normalizeRawDevelopment({ ...ref, fallbackReason: 'failed at C:\\private\\raw.nef' });
assert.equal(safeReason?.state, 'stale');
assert.ok(!JSON.stringify(safeReason).includes('private'));

const oversizedHeader = Buffer.from(png, 'base64');
oversizedHeader.writeUInt32BE(6000, 16);
for (const mutation of [
  { width: 1025 }, { height: 1025 }, { width: 0 }, { width: 1.5 },
  { mimeType: 'image/x-adobe-dng' }, { dataUrl: 'file:///private/image.png' },
  { dataUrl: 'data:image/png;base64,AAAA' },
  { dataUrl: `data:image/png;base64,${oversizedHeader.toString('base64')}` },
  { dataUrl: `data:image/png;base64,${'A'.repeat(1398104)}` },
  { originalBytes: 'PRIVATE_RAW_BYTES' }, { version: 99 },
]) {
  assert.throws(() => validatePreview({ ...preview, ...mutation }), JSON.stringify(Object.keys(mutation)));
  assert.equal(normalizeRawDevelopment({ ...ref, lastPreview: { ...preview, ...mutation } })?.state, 'stale');
}
// Byte count is based on decoded base64, not a caller-supplied byteLength.
const overBudget = Buffer.concat([Buffer.from(png, 'base64'), Buffer.alloc(1048576)]);
assert.throws(() => validatePreview({ ...preview, dataUrl: `data:image/png;base64,${overBudget.toString('base64')}` }));
const atBudget = Buffer.alloc(1048576);
Buffer.from(png, 'base64').copy(atBudget);
assert.equal(validatePreview({ ...preview, dataUrl: `data:image/png;base64,${atBudget.toString('base64')}` }).width, 1,
  'the encoded byte limit must not cause a regex stack overflow');
// A legitimate non-PNG image must use its actual MIME/header dimensions too.
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0, 0xff, 0xd9]);
assert.equal(validatePreview({ ...preview, mimeType: 'image/jpeg', dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}` }).width, 1);
assert.throws(() => validatePreview({ ...preview, dataUrl: `data:image/png;base64,${jpeg.toString('base64')}` }));

const edited = ensureParams({ adjust: { ...defaultEditParams.adjust, exposure: 0.75 }, rawDevelopment: ref });
const copy = cloneParams(edited);
copy.rawDevelopment!.fingerprint!.sha256 = 'b'.repeat(64);
assert.equal(edited.rawDevelopment?.fingerprint?.sha256, 'a'.repeat(64), 'history snapshots cannot alias source identity');
for (const version of [1, 2]) {
  const legacy = parseProject(JSON.stringify({ app: 'lumedit', version, params: { adjust: { exposure: 0.75 } } }));
  assert.equal(legacy.params.rawDevelopment, null);
  assert.equal(legacy.params.adjust.exposure, 0.75);
}
const text = serializeProject({ sourcePath: null, sourceName: 'raw.nef', params: edited, externalLut: null });
assert.equal(JSON.parse(text).version, 3, 'new project schema cannot be silently accepted by older readers');
const parsed = parseProject(text);
assert.deepEqual(parsed.params.rawDevelopment, ref);
const unknown = JSON.parse(text);
unknown.params.rawDevelopment.manifest.version = 99;
const recovered = parseProject(JSON.stringify(unknown));
assert.equal(recovered.params.rawDevelopment?.state, 'stale');
assert.equal(recovered.params.rawDevelopment?.fingerprint?.sha256, 'a'.repeat(64));
assert.equal(recovered.params.rawDevelopment?.lastPreview?.dataUrl, preview.dataUrl);
assert.equal(recovered.params.adjust.exposure, 0.75);
unknown.params.rawDevelopment.originalBytes = 'PRIVATE_RAW_BYTES';
unknown.params.rawDevelopment.cachePath = 'C:\\private\\cache';
const sanitized = serializeProject({ sourcePath: 'C:\\private\\raw.nef', sourceName: 'raw.nef', params: unknown.params, externalLut: null });
assert.equal(JSON.parse(sanitized).source, null, 'development projects use main-owned IDs rather than source paths');
assert.ok(!sanitized.includes('PRIVATE_RAW_BYTES'));
assert.ok(!sanitized.includes('private'));
console.log('RAW_DEVELOPMENT_PASS opaque refs, exact fingerprint, bounded preview, stale recovery, legacy migration, detached snapshots, safe serialization');
