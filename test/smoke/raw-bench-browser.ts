import { rawBenchFixture } from './raw-bench-fixture';
import { ImageRenderer } from '../../src/core/render/ImageRenderer';
import { GeometryStage } from '../../src/core/render/stages/GeometryStage';
import { AdjustStage } from '../../src/core/render/stages/AdjustStage';
import { defaultEditParams } from '../../src/types/EditParams';
import { detectRenderCapabilities } from '../../src/core/render/gpuCapabilities';

async function main() {
  const { tiles, manifest, fixture } = await rawBenchFixture();
  const canvas = document.createElement('canvas'); canvas.style.width = '512px'; canvas.style.height = '256px';
  document.body.append(canvas);
  const renderer = new ImageRenderer(canvas), gl = renderer.getGLContext()!;
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  const previewCanvas = new OffscreenCanvas(512, 256);
  previewCanvas.getContext('2d')!.fillRect(0, 0, 512, 256);
  const preview = await createImageBitmap(previewCanvas);
  try {
    renderer.setStages([new GeometryStage(), new AdjustStage()]);
    let start = performance.now(); renderer.setInputImage(preview); renderer.renderPreview(); gl.finish();
    const legacyBitmapUploadAndRenderMs = performance.now() - start;
    start = performance.now(); await renderer.setRawSource({ manifest, preview,
      readTile: async (_entry, id) => tiles[manifest.tiles.findIndex(t => t.id === id)].slice() });
    renderer.renderPreview(); gl.finish(); const floatInMemoryTilesReadyMs = performance.now() - start;
    if (renderer.getRawRenderDecision()?.mode !== 'rgba16f') throw new Error('local fixture requires full float input');
    if (!renderer.readOutputPixels(8)) throw new Error('missing rendered output');
    const frames = [];
    for (let i = 0; i < 70; i++) {
      const params = structuredClone(defaultEditParams); params.adjust.exposure = i % 2 ? 0.2 : -0.2;
      start = performance.now(); renderer.setParams(params); renderer.renderPreview(); gl.finish();
      const elapsed = performance.now() - start; if (i >= 10) frames.push(elapsed);
      // Drain scheduled RAF/timeout work outside each timed synchronous measurement.
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const sorted = [...frames].sort((a, b) => a - b), stats = renderer.getPoolStats();
    const result = { fixture, renderer: gpu, acceleration: 'software-forced', capabilities: detectRenderCapabilities(gl),
      decision: renderer.getRawRenderDecision(), legacyBitmapUploadAndRenderMs, floatInMemoryTilesReadyMs,
      synchronousFrameP95Ms: sorted[Math.ceil(0.95 * sorted.length) - 1], synchronousFrameSamplesMs: frames,
      warmupFrames: 10, stageNames: ['geometry', 'adjust'], texturePoolPeakBytes: stats?.peakBytes,
      coverage: 'Forced SwiftShader; precreated bitmap and in-memory tiles; synchronous setParams/renderPreview/gl.finish; no file decode, disk IPC, input latency, compositor or presentation; pool bytes exclude driver allocations and are not VRAM' };
    console.log(`RAW_BENCH_LOCAL_JSON ${JSON.stringify(result)}`);
  } finally { renderer.destroy(); preview.close(); }
}
main().then(() => { document.title = 'RAW_BENCH_LOCAL_PASS'; }).catch(error => {
  console.error(String(error)); document.title = 'RAW_BENCH_LOCAL_FAIL';
});
