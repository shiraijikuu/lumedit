import type { RawSourceManifest } from '../../src/core/raw/rawTypes';

/** No camera files: exactly two binary16 tiles, deterministic positive gradient. */
export async function rawBenchFixture() {
  const tiles: Uint8Array[] = [];
  for (let x = 0; x < 2; x++) {
    const bytes = new Uint8Array(256 * 256 * 6), view = new DataView(bytes.buffer);
    for (let y = 0; y < 256; y++) for (let col = 0; col < 256; col++) {
      const i = (y * 256 + col) * 6;
      for (let c = 0; c < 3; c++) view.setUint16(i + c * 2, 0x3000 + x * 256 + col + y + c * 64, true);
    }
    tiles.push(bytes);
  }
  const sha = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)), b => b.toString(16).padStart(2, '0')).join('');
  const manifest: RawSourceManifest = {
    version: 1, cacheEntryId: 'local-bench', width: 512, height: 256, tileSize: 256,
    workingSpace: 'linear-rec2020-d65', pixelFormat: 'rgb16le',
    tiles: await Promise.all(tiles.map(async (bytes, x) => ({ id: `tile-${x}`, x, y: 0,
      width: 256, height: 256, byteLength: bytes.length, sha256: await sha(bytes) }))),
  };
  const joined = new Uint8Array(tiles[0].length * 2); joined.set(tiles[0]); joined.set(tiles[1], tiles[0].length);
  return { tiles, manifest, fixture: { id: 'binary16-gradient-512x256-v1', width: 512, height: 256, sha256: await sha(joined) } };
}
