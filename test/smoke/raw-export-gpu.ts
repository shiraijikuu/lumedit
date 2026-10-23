import { runExport } from '../../src/core/export/exporter';
import { defaultEditParams } from '../../src/types/EditParams';
import type { ExportRequest } from '../../src/core/export/exportWorker';
import type { RawSourceManifest } from '../../src/core/raw/rawTypes';
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const manifest: RawSourceManifest = {
  version: 1, cacheEntryId: 'gpu-export', width: 258, height: 3, tileSize: 256,
  workingSpace: 'linear-rec2020-d65', pixelFormat: 'rgb16le',
  tiles: [0, 1].map(x => ({ id: `t${x}`, x, y: 0, width: x ? 2 : 256, height: 3,
    byteLength: (x ? 2 : 256) * 18, sha256: 'b'.repeat(64) })),
};
let reads = 0;
async function readTile(entry: string, id: string): Promise<Uint8Array> {
  check(entry === 'gpu-export', 'opaque entry'); reads++;
  const tile = manifest.tiles.find(t => t.id === id)!;
  const bytes = new Uint8Array(tile.byteLength), view = new DataView(bytes.buffer);
  for (let y = 0; y < 3; y++) for (let x = 0; x < tile.width; x++) for (let c = 0; c < 3; c++) {
    view.setUint16((y * tile.width + x) * 6 + c * 2,
      y === 0 ? 0x2400 + 16 * (tile.x * 256 + x) : y === 1 ? 0x3800 : 0x4000, true);
  }
  return bytes;
}
function request(): Omit<ExportRequest, 'jobId'> {
  return { buffer: new ArrayBuffer(0), rawSource: { manifest }, params: structuredClone(defaultEditParams),
    meta: { sourceFormat: 'raw', orientation: 6, tiff: null } as ExportRequest['meta'],
    lut: null, format: 'png16', quality: 1, keepExif: false, stripGps: true, scale: 1 };
}
async function samples(bytes: Uint8Array): Promise<Uint16Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), chunks: Uint8Array[] = [];
  check(bytes[24] === 16 && bytes[25] === 2, 'PNG16 RGB');
  check(view.getUint32(16) === 258 && view.getUint32(20) === 3, 'full source dimensions');
  for (let p = 8; p < bytes.length;) {
    const n = view.getUint32(p), type = new TextDecoder().decode(bytes.subarray(p + 4, p + 8));
    if (type === 'IDAT') chunks.push(bytes.slice(p + 8, p + 8 + n));
    p += n + 12;
  }
  const raw = new Uint8Array(await new Response(new Blob(chunks).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const data = new DataView(raw.buffer), result = new Uint16Array(258 * 3 * 3);
  for (let y = 0; y < 3; y++) for (let x = 0; x < 258 * 3; x++) result[y * 258 * 3 + x] = data.getUint16(y * (258 * 6 + 1) + 1 + x * 2);
  return result;
}
async function main() {
  const gpu = await runExport(request(), { rawTileReader: readTile });
  check(gpu.ok, gpu.error ?? 'GPU export failed');
  check(gpu.source?.mode === 'high-bit-depth', `actual float route: ${JSON.stringify(gpu.source)}`);
  check(reads === 2, 'one bounded read per cache tile for full float input');
  const cpu = await runExport(request(), { rawTileReader: readTile, rawForceCpu: true });
  check(cpu.ok, cpu.error ?? 'CPU export failed');
  const a = await samples(gpu.bytes!), b = await samples(cpu.bytes!);
  let max = 0;
  for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i] - b[i]));
  check(max <= 64, `preview working-space float / CPU threshold 64/65535: ${max}`);
  check(a[0] > 8500 && a[0] < 8750 && a[258 * 3] > 48120 && a[258 * 3 * 2] === 65535, 'top-down rows and display white');
  check(a[255 * 3] < a[256 * 3] && a[256 * 3] < a[257 * 3], 'GPU seam continuity');
  check(new Set(Array.from(a.subarray(0, 258 * 3)).filter((_, i) => i % 3 === 0)).size > 256, 'GPU source above 8-bit precision');
  const flipped = request(); flipped.params.geometry.flipH = true;
  const edited = await runExport(flipped, { rawTileReader: readTile });
  check(edited.ok, edited.error ?? 'geometry export');
  const c = await samples(edited.bytes!);
  check(c[0] === a[257 * 3] && c[257 * 3] === a[0], 'same ordered geometry stage');
  const exposure = request(); exposure.params.adjust.exposure = 0.5;
  const brighter = await runExport(exposure, { rawTileReader: readTile });
  check(brighter.ok && (await samples(brighter.bytes!))[0] > a[0], 'same ordered adjustment stage');
  const changing = request();
  const snapshot = await runExport(changing, { rawTileReader: async (entry, tile) => {
    changing.params.geometry.flipH = true; return readTile(entry, tile);
  } });
  check(snapshot.ok && (await samples(snapshot.bytes!)).every((value, i) => value === a[i]), 'async export retains submitted edit snapshot');
  let cancelled = false;
  const interrupted = await runExport(request(), { isCancelled: () => cancelled, rawTileReader: async (entry, tile) => {
    const bytes = await readTile(entry, tile); cancelled = true; return bytes;
  } });
  check(!interrupted.ok && interrupted.errorCode === 'cancelled' && !interrupted.bytes, 'float tile-read cancellation returns no output');
  // Simulate only the external capability report; the fallback encoder/reader remain real.
  const getContext = OffscreenCanvas.prototype.getContext;
  Object.defineProperty(OffscreenCanvas.prototype, 'getContext', { value: function(this: OffscreenCanvas, kind: string, attrs: unknown) {
    const context = Reflect.apply(getContext, this, [kind, attrs]);
    if (kind === 'webgl2' && context) {
      const extension = context.getExtension.bind(context);
      Object.defineProperty(context, 'getExtension', { value: (name: string) => name === 'EXT_color_buffer_float' ? null : extension(name) });
    }
    return context;
  } });
  try {
    const fallback = await runExport(request(), { rawTileReader: readTile });
    check(fallback.ok && fallback.source?.mode === 'cpu-tile-fallback' && fallback.source.reason === 'float-extension-missing', 'explicit missing-extension fallback');
    const d = await samples(fallback.bytes!);
    check(d.every((value, i) => value === b[i]), 'fallback retains exact CPU precision');
    const previous = reads, gated = await runExport(flipped, { rawTileReader: readTile });
    check(!gated.ok && gated.errorCode === 'raw-operation-incompatible' && reads === previous, 'unavailable-float edited export gates before IO');
  } finally { Object.defineProperty(OffscreenCanvas.prototype, 'getContext', { value: getContext }); }
  console.log(`RAW_EXPORT_GPU_PASS actual float PNG16, same geometry/adjustment stages, CPU parity max ${max}/65535`);
}
main().then(() => { document.title = 'RAW_EXPORT_PASS'; }).catch(error => {
  console.error(error.stack ?? String(error)); document.title = 'RAW_EXPORT_FAIL';
});
