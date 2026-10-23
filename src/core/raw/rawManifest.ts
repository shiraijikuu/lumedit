import { RAW_MANIFEST_VERSION } from './rawTypes';
import type { RawSourceManifest, RawTileDescriptor } from './rawTypes';

export { RAW_MANIFEST_VERSION } from './rawTypes';
export type { RawWorkingSpace, RawTileDescriptor, RawSourceManifest, RawSourceState } from './rawTypes';

/** Version 1 limits: 256px tiles, 32768px/side, 268435456 pixels and 2048 tiles. */
const TILE_SIZE = 256;
const MAX_SIDE = 32768;
const MAX_PIXELS = 268435456;
const MAX_TILES = 2048;
const BYTES_PER_PIXEL = 6;
const OPAQUE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SHA256 = /^[a-f0-9]{64}$/;

function record(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new TypeError(`${label} must be a plain object`);
  }
  const result = value as Record<string, unknown>;
  for (const key of Object.keys(result)) {
    if (!keys.includes(key)) throw new TypeError(`${label} has an unknown field: ${key}`);
  }
  return result;
}

function boundedInteger(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} must be an integer from ${min} to ${max}`);
  }
  return value;
}

function safeProduct(a: number, b: number, label: string): number {
  const product = a * b;
  if (!Number.isSafeInteger(product)) throw new RangeError(`${label} overflows safe integer arithmetic`);
  return product;
}

/** Return the exact uncompressed byte count for a bounded rgb16le tile. */
export function tileByteLength(tile: Pick<RawTileDescriptor, 'width' | 'height'>): number {
  const width = boundedInteger(tile.width, 1, TILE_SIZE, 'tile width');
  const height = boundedInteger(tile.height, 1, TILE_SIZE, 'tile height');
  return safeProduct(safeProduct(width, height, 'tile pixels'), BYTES_PER_PIXEL, 'tile bytes');
}

/** Parse a JSON-like value and reject all fields outside the versioned schema. */
export function validateRawManifest(input: unknown): RawSourceManifest {
  const manifest = record(input,
    ['version', 'cacheEntryId', 'width', 'height', 'tileSize', 'workingSpace', 'pixelFormat', 'tiles'],
    'manifest');
  if (manifest.version !== RAW_MANIFEST_VERSION) throw new RangeError('unknown RAW manifest version');
  if (typeof manifest.cacheEntryId !== 'string' || !OPAQUE_ID.test(manifest.cacheEntryId)) {
    throw new TypeError('cacheEntryId must be an opaque ID');
  }
  const width = boundedInteger(manifest.width, 1, MAX_SIDE, 'image width');
  const height = boundedInteger(manifest.height, 1, MAX_SIDE, 'image height');
  if (safeProduct(width, height, 'image pixels') > MAX_PIXELS) throw new RangeError('image pixel budget exceeded');
  if (manifest.tileSize !== TILE_SIZE) throw new RangeError('unsupported tile size');
  if (manifest.workingSpace !== 'linear-rec2020-d65') throw new TypeError('unsupported working space');
  if (manifest.pixelFormat !== 'rgb16le') throw new TypeError('unsupported tile pixel format');

  const columns = Math.ceil(width / TILE_SIZE);
  const rows = Math.ceil(height / TILE_SIZE);
  const expectedTiles = safeProduct(columns, rows, 'tile count');
  if (expectedTiles > MAX_TILES) throw new RangeError('tile count budget exceeded');
  if (!Array.isArray(manifest.tiles) || manifest.tiles.length !== expectedTiles) {
    throw new RangeError('manifest must contain exactly one tile per grid cell');
  }

  const ids = new Set<string>();
  const positions = new Set<number>();
  for (const unknownTile of manifest.tiles) {
    const tile = record(unknownTile, ['id', 'x', 'y', 'width', 'height', 'byteLength', 'sha256'], 'tile');
    if (typeof tile.id !== 'string' || !OPAQUE_ID.test(tile.id) || ids.has(tile.id)) {
      throw new TypeError('tile ID must be unique and opaque');
    }
    ids.add(tile.id);
    const x = boundedInteger(tile.x, 0, columns - 1, 'tile x');
    const y = boundedInteger(tile.y, 0, rows - 1, 'tile y');
    const position = y * columns + x;
    if (positions.has(position)) throw new RangeError('duplicate tile grid cell');
    positions.add(position);
    const expectedWidth = Math.min(TILE_SIZE, width - x * TILE_SIZE);
    const expectedHeight = Math.min(TILE_SIZE, height - y * TILE_SIZE);
    if (tile.width !== expectedWidth || tile.height !== expectedHeight) {
      throw new RangeError('tile dimensions do not match grid cell');
    }
    if (tile.byteLength !== tileByteLength({ width: expectedWidth, height: expectedHeight })) {
      throw new RangeError('tile byte length does not match rgb16le dimensions');
    }
    if (typeof tile.sha256 !== 'string' || !SHA256.test(tile.sha256)) {
      throw new TypeError('tile SHA-256 must be lowercase hexadecimal');
    }
  }

  return input as RawSourceManifest;
}
