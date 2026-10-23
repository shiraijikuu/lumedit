import assert from 'node:assert/strict';
import { RAW_MANIFEST_VERSION, tileByteLength, validateRawManifest } from '../../src/core/raw/rawManifest';

const digest = 'a'.repeat(64);

// Version 1: linear Rec.2020/D65; 512 x 256 is two 256 x 256 tiles.
// rgb16le is three interleaved IEEE 754 binary16 samples, little-endian,
// top-down: 6 bytes/pixel and 393216 bytes for a full tile. Bounds are
// 32768px/side, 268435456 pixels and 2048 tiles per source.
const valid = {
  version: RAW_MANIFEST_VERSION,
  cacheEntryId: 'source_01',
  width: 512,
  height: 256,
  tileSize: 256,
  workingSpace: 'linear-rec2020-d65',
  pixelFormat: 'rgb16le',
  tiles: [
    { id: 'tile_00', x: 0, y: 0, width: 256, height: 256, byteLength: 393216, sha256: digest },
    { id: 'tile_10', x: 1, y: 0, width: 256, height: 256, byteLength: 393216, sha256: digest },
  ],
};

function rejects(name: string, manifest: unknown): void {
  assert.throws(() => validateRawManifest(manifest), /./, name);
  console.log('  ✓', name);
}

export function runRawManifestSmoke(): void {
  console.log('[raw manifest] versioned linear tile contract');
  assert.deepEqual(validateRawManifest(valid), valid);
  assert.equal(tileByteLength(valid.tiles[0]), 393216);
  console.log('  ✓ valid two-tile linear Rec.2020/D65 rgb16le manifest');

  rejects('unknown version', { ...valid, version: 2 });
  rejects('incorrect rgb16le byte count', { ...valid, tiles: [{ ...valid.tiles[0], byteLength: 393215 }, valid.tiles[1]] });
  rejects('tile coordinate outside image grid', { ...valid, tiles: [valid.tiles[0], { ...valid.tiles[1], x: 2 }] });
  rejects('duplicate tile ID', { ...valid, tiles: [valid.tiles[0], { ...valid.tiles[1], id: 'tile_00' }] });
  rejects('original-file path field', { ...valid, originalPath: 'C:\\photos\\source.CR3' });
  rejects('tile path field', { ...valid, tiles: [{ ...valid.tiles[0], path: '../source.CR3' }, valid.tiles[1]] });
  rejects('path-like cache ID', { ...valid, cacheEntryId: '../source.CR3' });
  rejects('invalid zero dimension', { ...valid, width: 0 });
  rejects('over-budget tile count', { ...valid, width: 16384, height: 8448 });
  rejects('over-budget pixel count', { ...valid, width: 32768, height: 8193 });
  rejects('over-budget side length', { ...valid, width: 32769 });
  rejects('arithmetic overflow', { ...valid, width: Number.MAX_SAFE_INTEGER, height: Number.MAX_SAFE_INTEGER });
  rejects('missing grid tile', { ...valid, tiles: [valid.tiles[0]] });
  rejects('unsupported working space', { ...valid, workingSpace: 'srgb' });
  rejects('unsupported pixel format', { ...valid, pixelFormat: 'rgba8' });
  assert.throws(() => tileByteLength({ width: Number.MAX_SAFE_INTEGER, height: 256 }));
  console.log('  ✓ tile byte-length overflow');
}

// The focused esbuild command emits this name; node-smoke imports the runner.
if (process.argv[1]?.endsWith('raw-manifest.cjs')) runRawManifestSmoke();
