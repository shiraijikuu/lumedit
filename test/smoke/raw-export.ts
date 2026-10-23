import { inflateSync } from 'node:zlib';
import { strict as assert } from 'node:assert';
import { runRawExport } from '../../src/core/export/rawExport';
import { runExport, exportPortraitCutout } from '../../src/core/export/exporter';
import { defaultEditParams } from '../../src/types/EditParams';
import type { ExportRequest } from '../../src/core/export/exportWorker';
import type { RawSourceManifest } from '../../src/core/raw/rawTypes';
import { encodePng16 } from '../../src/core/export/png16';

// A wrong legacy-source branch, an 8-bit expansion, or flipped output rows must fail this fixture.
const manifest: RawSourceManifest = {
  version: 1, cacheEntryId: 'export-fixture', width: 258, height: 3, tileSize: 256,
  workingSpace: 'linear-rec2020-d65', pixelFormat: 'rgb16le',
  tiles: [0, 1].map(x => ({ id: `tile-${x}`, x, y: 0, width: x ? 2 : 256, height: 3,
    byteLength: (x ? 2 : 256) * 3 * 6, sha256: 'a'.repeat(64) })),
};
function request(): Omit<ExportRequest, 'jobId'> {
  return { buffer: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer,
    meta: { sourceFormat: 'raw', orientation: 6, tiff: null } as ExportRequest['meta'],
    rawSource: { manifest }, params: structuredClone(defaultEditParams), lut: null,
    format: 'png16', quality: 1, keepExif: false, stripGps: true, scale: 1 };
}
function fixture() {
  const reads: string[] = []; let inFlight = 0, peak = 0;
  return { reads, get peak() { return peak; }, readTile: async (entry: string, id: string) => {
    assert.equal(entry, 'export-fixture'); reads.push(id); peak = Math.max(peak, ++inFlight);
    await Promise.resolve();
    const tile = manifest.tiles.find(t => t.id === id)!;
    const bytes = new Uint8Array(tile.byteLength), view = new DataView(bytes.buffer);
    for (let y = 0; y < tile.height; y++) for (let x = 0; x < tile.width; x++) {
      const half = y === 0 ? 0x3400 + tile.x * 256 + x : y === 1 ? 0x3800 : 0x4000;
      for (let c = 0; c < 3; c++) view.setUint16((y * tile.width + x) * 6 + c * 2, half, true);
    }
    inFlight--; return bytes;
  } };
}
function png(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(16), 258); assert.equal(view.getUint32(20), 3);
  assert.equal(bytes[24], 16); assert.equal(bytes[25], 2);
  const parts: Uint8Array[] = [];
  for (let p = 8; p < bytes.length;) {
    const n = view.getUint32(p), type = new TextDecoder().decode(bytes.subarray(p + 4, p + 8));
    if (type === 'IDAT') parts.push(bytes.subarray(p + 8, p + 8 + n));
    p += n + 12;
  }
  const raw = inflateSync(Buffer.concat(parts)); assert.equal(raw.length, 3 * (258 * 6 + 1));
  for (let y = 0; y < 3; y++) assert.equal(raw[y * (258 * 6 + 1)], 0);
  return (x: number, y: number, c = 0) => raw.readUInt16BE(y * (258 * 6 + 1) + 1 + x * 6 + c * 2);
}
async function main() {
  const f = fixture(), req = request();
  const result = await runRawExport(req, { readTile: f.readTile, maxWorkingBytes: 9400 });
  assert.equal(result.ok, true, result.error); assert.deepEqual([result.width, result.height], [258, 3]);
  assert.deepEqual(result.source, { mode: 'cpu-tile-fallback', reason: 'float-renderer-unavailable' });
  assert.equal(f.peak, 1); assert.deepEqual(f.reads, ['tile-0', 'tile-1', 'tile-0', 'tile-1', 'tile-0', 'tile-1']);
  const sample = png(result.bytes!);
  assert.equal(sample(0, 0), 35199); assert.equal(sample(0, 1), 48192); assert.equal(sample(0, 2), 65535);
  assert(sample(255, 0) < sample(256, 0) && sample(256, 0) < sample(257, 0), 'continuous adjacent tiles');
  assert(new Set(Array.from({ length: 258 }, (_, x) => sample(x, 0))).size > 256, 'more than 8-bit precision');
  assert(sample(1, 0) % 257 !== 0, 'must not expand an 8-bit value to 16-bit');

  let legacyBitmapCalls = 0;
  Object.assign(globalThis, { createImageBitmap: async () => { legacyBitmapCalls++; throw new Error('embedded JPEG / bitmap forbidden'); } });
  const integrated = await runExport(request(), { rawTileReader: fixture().readTile, rawForceCpu: true });
  assert.equal(integrated.ok, true, integrated.error); png(integrated.bytes!); assert.equal(legacyBitmapCalls, 0);
  const cutout = await exportPortraitCutout(request(), new Uint8ClampedArray(1), { rawTileReader: fixture().readTile });
  assert.equal(cutout.ok, false); assert.equal(cutout.errorCode, 'raw-operation-incompatible');

  const cases: Array<[string, (r: ReturnType<typeof request>) => void]> = [
    ['native-pixel', r => { r.nativePixel = { ops: [{ feature: 'denoise' }] }; }],
    ['upscale', r => { r.nativePixel = { ops: [], finalUpscale: 2 }; }],
    ['ai', r => { r.params.ai = { enabled: true, operations: [{ id: 'a', feature: 'denoise', enabled: true, options: {} }] }; }],
    ['watermark', r => { r.params.watermark = { enabled: true } as NonNullable<typeof r.params.watermark>; }],
    ['scale', r => { r.scale = 0.5; }],
    ['format', r => { r.format = 'jpeg'; }],
    ['post-ai', r => { r.stage = 'post-ai'; }],
    ['adjust', r => { r.params.adjust.exposure = 1; }],
    ['geometry', r => { r.params.geometry.flipH = true; }],
  ];
  for (const [name, mutate] of cases) {
    const r = request(), gate = fixture(); mutate(r);
    const rejected = await runRawExport(r, { readTile: gate.readTile });
    assert.equal(rejected.ok, false, name); assert.equal(rejected.errorCode, 'raw-operation-incompatible', name);
    assert.equal(gate.reads.length, 0, `${name}: gate before source IO`);
  }
  const corrupt = await runRawExport(request(), { readTile: async () => new Uint8Array(1) });
  assert.equal(corrupt.ok, false); assert.equal(corrupt.errorCode, 'raw-source-invalid');
  const cancelled = await runRawExport(request(), { readTile: fixture().readTile, isCancelled: () => true });
  assert.equal(cancelled.ok, false); assert.equal(cancelled.errorCode, 'cancelled');
  const budget = fixture(), denied = await runRawExport(request(), { readTile: budget.readTile, maxWorkingBytes: 1 });
  assert.equal(denied.errorCode, 'raw-memory-budget'); assert.equal(budget.reads.length, 0);
  let cancel = false;
  const interrupted = await runRawExport(request(), { isCancelled: () => cancel,
    readTile: async (entry, tile) => { const bytes = await fixture().readTile(entry, tile); cancel = true; return bytes; } });
  assert.equal(interrupted.errorCode, 'cancelled'); assert.equal(interrupted.bytes, undefined);

  // Only replace the external Worker boundary: the real legacy exporter must still forward its bytes.
  const legacyBytes = encodePng16(new Uint16Array([1000, 2000, 3000]), 1, 1, 3);
  Object.assign(globalThis, { Worker: class {
    onmessage?: (e: { data: unknown }) => void;
    postMessage(r: ExportRequest) { queueMicrotask(() => this.onmessage?.({ data: { jobId: r.jobId,
      ok: true, bytes: legacyBytes, width: 1, height: 1 } })); }
  } });
  const legacyReq = request(); delete legacyReq.rawSource;
  // CJS smoke bundles erase import.meta.url; only the fake Worker boundary needs a URL base.
  const BrowserURL = globalThis.URL;
  Object.assign(globalThis, { URL: class extends BrowserURL {
    constructor(url: string | URL, base?: string | URL) { super(url, base ?? 'file:///test/'); }
  } });
  let legacy;
  try { legacy = await runExport(legacyReq); }
  finally { Object.assign(globalThis, { URL: BrowserURL }); }
  assert.equal(legacy.ok, true); assert.deepEqual(legacy.bytes, legacyBytes);
  assert.equal(legacy.source?.mode, 'legacy-8-bit');
  console.log('RAW_EXPORT_PASS manifest source, bounded tiles, top-down PNG16 precision, explicit gates, legacy bypass');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
