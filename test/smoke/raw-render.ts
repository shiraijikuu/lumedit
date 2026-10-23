import { RawInputController, selectRawTiles } from '../../src/core/render/rawInput';
import { TexturePool } from '../../src/core/render/texturePool';
import { chooseRawRenderMode } from '../../src/core/render/gpuCapabilities';
import type { RawSourceManifest } from '../../src/core/raw/rawTypes';
import { ImageRenderer } from '../../src/core/render/ImageRenderer';
import { runPipeline } from '../../src/core/render/renderPipeline';
import { defaultEditParams } from '../../src/types/EditParams';
import type { RenderContext } from '../../src/core/render/RenderStage';
import { GeometryStage } from '../../src/core/render/stages/GeometryStage';
import { configureRawDetailSource, acquireRawDetailViewport, acquireDetail, releaseDetailSource } from '../../src/core/image/detailSource';

function check(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
function equal(actual: unknown, expected: unknown, label: string): void {
  check(JSON.stringify(actual) === JSON.stringify(expected), `${label}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
}

const manifest: RawSourceManifest = {
  version: 1, cacheEntryId: 'render-fixture', width: 512, height: 256, tileSize: 256,
  workingSpace: 'linear-rec2020-d65', pixelFormat: 'rgb16le',
  tiles: [0, 1].map(x => ({ id: `tile-${x}`, x, y: 0, width: 256, height: 256,
    byteLength: 256 * 256 * 6, sha256: 'a'.repeat(64) })),
};
// Hand-constructed binary16 samples: red 2, green 1/2, blue -1/2.
function tileBytes(x: number): Uint8Array {
  const data = new Uint8Array(256 * 256 * 6), view = new DataView(data.buffer);
  for (let y = 0; y < 256; y++) for (let col = 0; col < 256; col++) {
    const i = (y * 256 + col) * 6;
    view.setUint16(i, 0x4000, true);
    // A continuous, exactly representable gradient straddles the tile edge.
    view.setUint16(i + 2, 0x3800 + x * 256 + col, true);
    view.setUint16(i + 4, y === 0 ? 0xb800 : 0x3400, true);
  }
  return data;
}

function recordingGL() {
  let serial = 0, binding: object | null = null;
  const allocations = new Map<object, { width: number; height: number; format: number; pixels?: Uint16Array }>();
  const gl = {
    TEXTURE_2D: 3553, RGBA16F: 34842, RGBA8: 32856, RGBA: 6408, HALF_FLOAT: 5131,
    UNSIGNED_BYTE: 5121, TEXTURE_MIN_FILTER: 10241, TEXTURE_MAG_FILTER: 10240,
    TEXTURE_WRAP_S: 10242, TEXTURE_WRAP_T: 10243, CLAMP_TO_EDGE: 33071, LINEAR: 9729,
    UNPACK_FLIP_Y_WEBGL: 37440, UNPACK_ALIGNMENT: 3317, NO_ERROR: 0,
    createTexture() { return { id: ++serial }; }, deleteTexture(t: object) { allocations.delete(t); },
    bindTexture(_target: number, texture: object) { binding = texture; },
    texParameteri() {}, pixelStorei() {}, getError() { return 0; },
    texImage2D(_target: number, _level: number, format: number, width: number, height: number) {
      check(binding, 'allocation bound'); allocations.set(binding, { width, height, format });
    },
    texSubImage2D(_target: number, _level: number, _x: number, _y: number, _w: number,
      _h: number, _format: number, type: number, pixels: Uint16Array) {
      check(binding, 'upload bound'); check(type === 5131, 'float input must use HALF_FLOAT');
      allocations.get(binding)!.pixels = pixels.slice();
    },
  };
  return { gl: gl as unknown as WebGL2RenderingContext, allocations };
}

export async function runRawRenderTests(): Promise<void> {
  const fake = recordingGL(), pool = new TexturePool(fake.gl), reads: string[] = [];
  const capabilities = { maxTextureSize: 1024, floatRenderable: true,
    allocationBudgetBytes: 8 * 1024 * 1024, floatFailureReason: 'none' as const };
  const controller = new RawInputController(fake.gl, pool, {
    manifest, preview: { width: 8, height: 4 } as ImageBitmap,
    readTile: async (entryId, tileId) => {
      check(entryId === 'render-fixture', 'only opaque entry ID crosses reader');
      reads.push(tileId); return tileBytes(tileId === 'tile-0' ? 0 : 1);
    },
  }, capabilities, { maxBytes: 16 * 1024 * 1024 });
  const frame = await controller.requestViewport({ x: 250, y: 0, width: 12, height: 2, overlap: 0 }, 1);
  check(frame.kind === 'float', 'float frame');
  equal(reads, ['tile-0', 'tile-1'], 'bounded neighboring reads');
  const upload = fake.allocations.get(frame.texture)!;
  check(upload.format === fake.gl.RGBA16F, 'float source allocation must not be RGBA8');
  const pixels = upload.pixels!;
  // GPU bottom row is source y=1, top row is y=0; typed-array flip is explicit.
  equal([pixels[0], pixels[1], pixels[2], pixels[3]], [0x4000, 0x38fa, 0x3400, 0x3c00], 'highlight/alpha/top-down contract');
  equal([pixels[5 * 4 + 1], pixels[6 * 4 + 1]], [0x38ff, 0x3900], 'adjacent seam is continuous');
  check(pixels[12 * 4 + 2] === 0xb800, 'negative linear sample preserved');
  frame.release(); frame.release();
  check(pool.freeCount === 1, 'frame release is idempotent');

  // Cropped output coordinates map back to the right source tile, including flip/rotation.
  const geometry = { x: 0.5, y: 0, width: 0.5, height: 1, rotation: 0, flipH: false, flipV: false };
  equal(selectRawTiles(manifest, { x: 0, y: 0, width: 64, height: 64, overlap: 0, geometry }).map(t => t.id), ['tile-1'], 'crop viewport source mapping');
  equal(selectRawTiles(manifest, { x: 0, y: 0, width: 64, height: 64, overlap: 0,
    geometry: { ...geometry, x: 0, width: 1, flipH: true } }).map(t => t.id), ['tile-1'], 'flip inverse mapping');
  equal(selectRawTiles(manifest, { x: 0, y: 0, width: 64, height: 64, overlap: 0,
    geometry: { ...geometry, x: 0, width: 1, rotation: 90 } }).map(t => t.id), ['tile-0'], 'rotation inverse mapping');
  equal(selectRawTiles(manifest, { x: 255, y: 10, width: 1, height: 1 }).map(t => t.id), ['tile-0', 'tile-1'], 'declared default overlap crosses edge');

  const constrained = new RawInputController(fake.gl, pool, {
    manifest, preview: {} as ImageBitmap, readTile: async (_entry, tileId) => tileBytes(tileId === 'tile-0' ? 0 : 1),
  }, { ...capabilities, maxTextureSize: 16, allocationBudgetBytes: 16 * 16 * 8 }, { maxBytes: 16 * 16 * 8 * 4 });
  const small = await constrained.requestViewport({ x: 0, y: 0, width: 512, height: 256 }, 1);
  check(small.kind === 'float' && small.width <= 16 && small.height <= 16, 'tiled float keeps bounded atlas');
  check(constrained.decision.mode === 'tiled-rgba16f', 'large image does not silently fall back'); small.release();

  const thin = new RawInputController(fake.gl, pool, {
    manifest, preview: {} as ImageBitmap, readTile: async (_entry, id) => tileBytes(id === 'tile-0' ? 0 : 1),
  }, { ...capabilities, allocationBudgetBytes: 10 * 8 }, { maxBytes: 10 * 32 });
  const thinSizes: Array<{ width: number; height: number }> = [];
  for (const viewport of [{ x: 0, y: 0, width: 512, height: 1, overlap: 0 },
    { x: 0, y: 0, width: 1, height: 256, overlap: 0 }]) {
    const narrow = await thin.requestViewport(viewport, 1);
    check(narrow.kind === 'float', 'thin viewport remains float');
    thinSizes.push({ width: narrow.width, height: narrow.height }); narrow.release();
  }
  equal(thinSizes, [{ width: 10, height: 1 }, { width: 1, height: 10 }], 'thin horizontal/vertical atlas stays within ten-pixel budget');
  thin.dispose();

  let fallbackReads = 0;
  const preview = { width: 8, height: 4 } as ImageBitmap;
  const unsupported = { ...capabilities, floatRenderable: false, floatFailureReason: 'float-extension-missing' as const };
  const fallback = new RawInputController(fake.gl, pool, { manifest, preview,
    readTile: async () => { fallbackReads++; throw new Error('fallback must not read tiles'); },
  }, unsupported, { maxBytes: 1024 * 1024 });
  const low = await fallback.requestViewport({ x: 0, y: 0, width: 512, height: 256 }, 1);
  check(low.kind === 'preview' && low.preview === preview, 'declared display preview chosen');
  equal(low.decision, chooseRawRenderMode(unsupported, manifest, { maxBytes: 1024 * 1024 }), 'Task2 reason preserved');
  check(fallbackReads === 0, 'fallback never reads float source');

  const wrong = pool.acquire(7, 5, 'rgba16f');
  let rejected = false; try { pool.release(wrong, 7, 5, 'rgba8'); } catch { rejected = true; }
  check(rejected, 'wrong-format release must be rejected');
  pool.release(wrong, 7, 5, 'rgba16f');
  const byte = pool.acquire(7, 5, 'rgba8'); check(byte !== wrong, 'float handle cannot enter byte bucket');
  pool.release(byte, 7, 5, 'rgba8');
  const duplicate = pool.acquire(9, 9, 'rgba16f'); pool.release(duplicate, 9, 9, 'rgba16f');
  let duplicateRejected = false; try { pool.release(duplicate, 9, 9, 'rgba16f'); } catch { duplicateRejected = true; }
  check(duplicateRejected, 'double pool release must be rejected');
  configureRawDetailSource(controller);
  check(await acquireDetail(4096) === null, 'RAW detail must not extract an embedded JPEG');
  const detail = await acquireRawDetailViewport({ x: 260, y: 10, width: 8, height: 8, overlap: 0 }, 1);
  check(detail?.kind === 'float' && detail.sourceRect.x === 260, 'RAW detail uses bounded viewport controller');
  if (detail?.kind === 'float') detail.release();
  releaseDetailSource();
  check(await acquireRawDetailViewport({ x: 0, y: 0, width: 8, height: 8 }, 1) === null, 'detail release clears RAW routing');
  controller.dispose(); constrained.dispose(); fallback.dispose(); pool.dispose();
  console.log('RAW_RENDER_PASS bounded tiles, seam, binary16 highlights, geometry, fallback, format ownership');
}

if (typeof window === 'undefined') void runRawRenderTests().catch(error => { console.error(error); process.exitCode = 1; });

export async function runRawRenderGpuTests(): Promise<void> {
  // Node contract coverage runs independently; run GPU cases even when a separate contract fails.
  const canvas = document.createElement('canvas'); canvas.width = 512; canvas.height = 256;
  canvas.style.width = '512px'; canvas.style.height = '256px'; document.body.append(canvas);
  const renderer = new ImageRenderer(canvas), gl = renderer.getGLContext()!;
  check(gl.getExtension('EXT_color_buffer_float'), 'test requires real float FBO');
  const previewCanvas = new OffscreenCanvas(8, 4);
  previewCanvas.getContext('2d')!.fillRect(0, 0, 8, 4);
  const preview = await createImageBitmap(previewCanvas);
  const source = { manifest, preview, readTile: async (_entry: string, id: string) => tileBytes(id === 'tile-0' ? 0 : 1) };
  const pool = new TexturePool(gl);
  const controller = new RawInputController(gl, pool, source, {
    maxTextureSize: 4096, allocationBudgetBytes: 8 * 1024 * 1024, floatRenderable: true, floatFailureReason: 'none',
  }, { maxBytes: 16 * 1024 * 1024 });
  const frame = await controller.requestViewport({ x: 250, y: 0, width: 12, height: 2, overlap: 0 }, 1);
  check(frame.kind === 'float', 'GPU float input');
  const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, frame.texture, 0);
  const pixels = new Float32Array(12 * 2 * 4); gl.readPixels(0, 0, 12, 2, gl.RGBA, gl.FLOAT, pixels);
  check(pixels[0] === 2 && pixels[12 * 4 + 2] === -0.5, 'real GPU preserves >1, negative and row orientation');
  check(Math.abs(pixels[6 * 4 + 1] - pixels[5 * 4 + 1] - 1 / 2048) < 0.00001, 'real GPU adjacent seam');
  const context: RenderContext = { gl, width: 12, height: 2, pool, targetFormat: 'rgba16f', rawLinearInput: true };
  const converted = runPipeline(gl, [], frame.texture, defaultEditParams, context);
  check(converted.texture !== frame.texture, 'RAW linear input requires working-space adapter');
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, converted.texture, 0);
  gl.readPixels(0, 0, 12, 2, gl.RGBA, gl.FLOAT, pixels);
  check(pixels[0] > 1.4 && pixels[12 * 4 + 2] < 0, 'working-space adapter does not clamp highlights/gamut');
  pool.release(converted.texture, 12, 2, 'rgba16f'); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fbo);
  frame.release(); controller.dispose(); pool.dispose();

  await renderer.setRawSource(source);
  check(renderer.getRawRenderDecision()?.mode === 'rgba16f', 'renderer exposes actual Task2 decision');
  equal(renderer.getInputSize(), { width: 512, height: 256 }, 'RAW input dimensions without ImageBitmap working source');
  check(renderer.readOutputPixels(16)?.data[0] === 255, 'renderer displays transformed float source');
  renderer.setStages([new GeometryStage()]);
  const originalRAF = window.requestAnimationFrame;
  window.requestAnimationFrame = () => 0; // Hidden/minimized-window boundary: no frame callback arrives.
  const cropped = structuredClone(defaultEditParams); cropped.geometry.width = 0.5;
  renderer.setParams(cropped);
  await new Promise(resolve => window.setTimeout(resolve, 160));
  check(renderer.getOutputSize().width === 256, 'RAW rendering advances through timeout when RAF stalls');
  window.requestAnimationFrame = originalRAF;
  renderer.setParams(defaultEditParams); renderer.renderPreview();
  const before = renderer.getRawRenderDecision();
  const extension = gl.getExtension('WEBGL_lose_context');
  check(extension, 'context-loss test extension');
  const restored = new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error('RAW context restore timeout')), 10000);
    renderer.onRestored(() => { window.clearTimeout(timeout); resolve(); });
  });
  extension.loseContext(); await new Promise(resolve => window.setTimeout(resolve, 80)); extension.restoreContext();
  await restored;
  // RAW restore performs bounded async tile reads before scheduling its new frame.
  for (let i = 0; i < 100 && !renderer.readOutputPixels(16); i++) await new Promise(resolve => window.setTimeout(resolve, 20));
  check(renderer.readOutputPixels(16)?.data[0] === 255, 'RAW source reuploaded after context restoration');
  equal(renderer.getRawRenderDecision(), before, 'capability decision renewed on restore');
  // Legacy ImageBitmap upload remains usable after switching away from RAW.
  const legacy = new OffscreenCanvas(8, 4), legacy2d = legacy.getContext('2d')!;
  legacy2d.fillStyle = '#00ff00'; legacy2d.fillRect(0, 0, 8, 4);
  renderer.setInputImage(await createImageBitmap(legacy));
  const legacyPixels = renderer.readOutputPixels(8)!;
  check(legacyPixels.data[0] === 0 && legacyPixels.data[1] === 255, 'legacy ImageBitmap path unchanged');
  check(renderer.getRawRenderDecision() === null, 'legacy switch clears RAW state');
  let resumeTile!: () => void;
  const tileGate = new Promise<void>(resolve => { resumeTile = resolve; });
  const adoption = renderer.setRawSource({ ...source, readTile: async (_entry, id) => {
    await tileGate; return tileBytes(id === 'tile-0' ? 0 : 1);
  } });
  const duringRead = structuredClone(defaultEditParams); duringRead.geometry.width = 0.5;
  renderer.setParams(duringRead); renderer.renderPreview();
  equal(renderer.getOutputSize(), { width: 4, height: 4 }, 'legacy frame can render while RAW read is deferred');
  const pendingStats = renderer.getPoolStats()!;
  check(pendingStats.liveCount - pendingStats.freeCount === 1, 'one legacy output is checked out during deferred read');
  resumeTile(); await adoption;
  const adoptedStats = renderer.getPoolStats()!;
  check(adoptedStats.liveCount - adoptedStats.freeCount === 2,
    `RAW adoption releases latest legacy output; expected input + current only, found ${adoptedStats.liveCount - adoptedStats.freeCount}`);
  equal(renderer.getOutputSize(), { width: 256, height: 256 }, 'RAW adoption uses current edit geometry');
  renderer.destroy(); preview.close();
  // Simulate just the external extension report, keeping the actual byte-preview GPU path real.
  const fallbackCanvas = document.createElement('canvas'); fallbackCanvas.style.width = '64px'; fallbackCanvas.style.height = '32px';
  document.body.append(fallbackCanvas);
  const fallbackGL = fallbackCanvas.getContext('webgl2')!, getExtension = fallbackGL.getExtension.bind(fallbackGL);
  fallbackGL.getExtension = ((name: string) => name === 'EXT_color_buffer_float' ? null : getExtension(name)) as typeof fallbackGL.getExtension;
  const fallbackRenderer = new ImageRenderer(fallbackCanvas);
  const fallbackPreviewCanvas = new OffscreenCanvas(8, 4), fallback2d = fallbackPreviewCanvas.getContext('2d')!;
  fallback2d.fillStyle = '#00ff00'; fallback2d.fillRect(0, 0, 8, 4);
  const fallbackPreview = await createImageBitmap(fallbackPreviewCanvas);
  await fallbackRenderer.setRawSource({ manifest, preview: fallbackPreview,
    readTile: async () => { throw new Error('degraded renderer must not read working tiles'); } });
  equal(fallbackRenderer.getRawRenderDecision(), { mode: 'rgba8-fallback', reason: 'float-extension-missing' }, 'renderer reports explicit fallback');
  const fallbackPixels = fallbackRenderer.readOutputPixels(8)!;
  check(fallbackPixels.data[0] === 0 && fallbackPixels.data[1] === 255, 'fallback actually displays supplied preview');
  fallbackRenderer.destroy(); fallbackPreview.close();
  console.log('RAW_RENDER_GPU_PASS real float upload/readback, working-space headroom, ImageRenderer, stalled RAF, context restore, legacy switch, fallback display');
}

if (typeof window !== 'undefined' && document.documentElement.dataset.rawRenderStandalone) {
  void runRawRenderGpuTests().then(() => { document.title = 'RAW_RENDER_PASS'; }).catch(error => {
    console.error(error instanceof Error ? `${error.name}: ${error.message}\n${error.stack}` : String(error)); document.title = 'RAW_RENDER_FAIL';
  });
}
