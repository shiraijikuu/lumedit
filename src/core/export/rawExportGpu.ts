import type { ExportRequest, ExportResponse } from './exportWorker';
import type { RawExportOptions } from './rawExport';
import { detectRenderCapabilities, chooseRawRenderMode } from '../render/gpuCapabilities';
import { RawInputController, type RawFloatFrame } from '../render/rawInput';
import { TexturePool } from '../render/texturePool';
import { createEditStageBundle } from '../render/editStages';
import { runPipeline } from '../render/renderPipeline';
import { disposeRawWorkingInput } from '../render/rawWorkingInput';
import { encodePng16Rows, rgbaFloatToRgb16TopDown } from './png16';

/** Preserve full resolution: a tiled/reduced capability decision selects CPU, never a reduced atlas. */
export async function renderRawExportFloat(
  req: Omit<ExportRequest, 'jobId'>, options: RawExportOptions,
): Promise<ExportResponse | { reason: string }> {
  if (typeof OffscreenCanvas === 'undefined') return { reason: 'float-renderer-unavailable' };
  const canvas = new OffscreenCanvas(1, 1);
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: true }) as WebGL2RenderingContext | null;
  if (!gl) return { reason: 'float-renderer-unavailable' };
  const manifest = req.rawSource!.manifest, pool = new TexturePool(gl);
  const bundle = createEditStageBundle();
  let input: RawFloatFrame | null = null, controller: RawInputController | null = null;
  let fbo: WebGLFramebuffer | null = null;
  const check = () => { if (options.isCancelled?.()) throw new Error('已取消'); };
  try {
    const capabilities = detectRenderCapabilities(gl), budget = { maxBytes: 64 * 1024 * 1024 };
    const decision = chooseRawRenderMode(capabilities, manifest, budget);
    if (decision.mode !== 'rgba16f') return { reason: decision.reason };
    controller = new RawInputController(gl, pool, {
      manifest, preview: null as unknown as ImageBitmap, // No preview read is possible after the full-float gate.
      readTile: async (entryId, tileId) => { check(); const bytes = await options.readTile(entryId, tileId); check(); return bytes; },
    }, capabilities, budget);
    const frame = await controller.requestViewport({ x: 0, y: 0, width: manifest.width, height: manifest.height, overlap: 0 }, 1);
    if (frame.kind !== 'float') throw new Error('RAW export refused display preview');
    input = frame;
    if (frame.width !== manifest.width || frame.height !== manifest.height) throw new Error('RAW export refused reduced input atlas');
    if (req.lut) bundle.lut.setLut(gl, req.lut);
    check();
    const context = { gl, width: frame.width, height: frame.height, pool, targetFormat: 'rgba16f' as const,
      purpose: 'export' as const, rawLinearInput: true, rawRenderMode: decision.mode, rawRenderReason: decision.reason };
    const output = runPipeline(gl, bundle.orderedFor(req.params.blend?.position ?? 'after-lut'), frame.texture, req.params, context);
    fbo = gl.createFramebuffer(); if (!fbo) throw new Error('RAW export framebuffer allocation failed');
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output.texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('RAW export float framebuffer incomplete');
    if (gl.getError() !== gl.NO_ERROR || gl.isContextLost()) throw new Error('RAW export float pipeline failed');
    async function* rows(): AsyncGenerator<Uint16Array> {
      const row = new Float32Array(output.width * 4);
      for (let y = 0; y < output.height; y++) {
        check(); gl!.bindFramebuffer(gl!.FRAMEBUFFER, fbo);
        gl!.readPixels(0, output.height - y - 1, output.width, 1, gl!.RGBA, gl!.FLOAT, row);
        if (gl!.getError() !== gl!.NO_ERROR || gl!.isContextLost()) throw new Error('RAW export float readback failed');
        yield rgbaFloatToRgb16TopDown(row, output.width, 1);
      }
    }
    const bytes = await encodePng16Rows(rows(), output.width, output.height); check();
    return { jobId: -1, ok: true, bytes, width: output.width, height: output.height,
      source: { mode: 'high-bit-depth', reason: 'float-ready' } };
  } finally {
    if (fbo) gl.deleteFramebuffer(fbo);
    bundle.dispose(); input?.release(); controller?.dispose();
    disposeRawWorkingInput(gl); pool.dispose();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
