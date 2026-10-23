/** A bounded, context-local report. RGBA16F render targets alone do not prove RAW input support. */
export interface RenderCapabilities {
  readonly maxTextureSize: number;
  readonly floatRenderable: boolean;
  /** Bytes in the largest RGBA16F texture whose allocation and FBO attachment passed our bounded probe. */
  readonly allocationBudgetBytes: number;
  readonly floatFailureReason: 'none' | 'float-extension-missing' | 'float-fbo-incomplete' | 'float-allocation-failed';
}

export type RawRenderMode = 'rgba16f' | 'tiled-rgba16f' | 'rgba8-fallback' | 'unavailable';
export type RawRenderReason =
  | 'float-ready'
  | 'float-extension-missing'
  | 'float-fbo-incomplete'
  | 'float-allocation-failed'
  | 'texture-size-exceeded'
  | 'allocation-budget-exceeded'
  | 'memory-budget-exceeded'
  | 'invalid-image-size'
  | 'invalid-render-budget'
  | 'tile-budget-exceeded';

export interface RawRenderDecision {
  readonly mode: RawRenderMode;
  readonly reason: RawRenderReason;
  readonly tileSize?: number;
}

export interface RawRenderBudget {
  /** Explicit working-set ceiling. Never inferred from device memory or a driver heuristic. */
  readonly maxBytes: number;
  readonly tileSize?: number;
}

const BYTES_PER_RGBA16F_PIXEL = 8;
const WORKING_TARGETS = 4;
const MAX_PROBE_SIDE = 1024;
const MIN_PROBE_SIDE = 64;
const DEFAULT_TILE_SIZE = 256;
const reports = new WeakMap<WebGL2RenderingContext, RenderCapabilities>();

/** Consume every error flag so a failed candidate cannot poison the next one. */
function drainErrors(gl: WebGL2RenderingContext): boolean {
  let hadError = false;
  while (gl.getError() !== gl.NO_ERROR) hadError = true;
  return hadError;
}

function probeFloatTarget(gl: WebGL2RenderingContext, side: number): boolean {
  drainErrors(gl);
  const previousTexture = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
  const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  let complete = false;
  let hadError = false;
  try {
    if (texture && framebuffer) {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, side, side, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    }
  } catch {
    complete = false;
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    gl.bindTexture(gl.TEXTURE_2D, previousTexture);
    if (framebuffer) gl.deleteFramebuffer(framebuffer);
    if (texture) gl.deleteTexture(texture);
    hadError = drainErrors(gl);
  }
  return complete && !hadError;
}

/** Probe at most five bounded sizes; the result is a verified allocation, never a VRAM estimate. */
export function detectRenderCapabilities(gl: WebGL2RenderingContext): RenderCapabilities {
  const cached = reports.get(gl);
  if (cached) return cached;

  const maxParameter = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
  const maxTextureSize = Number.isFinite(maxParameter) && maxParameter > 0 ? Math.floor(maxParameter) : 0;
  const extension = !!gl.getExtension('EXT_color_buffer_float');
  let floatRenderable = false;
  let allocationBudgetBytes = 0;
  let floatFailureReason: RenderCapabilities['floatFailureReason'] = 'float-extension-missing';

  if (extension) {
    floatFailureReason = 'float-fbo-incomplete';
    if (maxTextureSize > 0 && probeFloatTarget(gl, 1)) {
      floatRenderable = true;
      floatFailureReason = 'float-allocation-failed';
      let side = Math.min(MAX_PROBE_SIDE, maxTextureSize);
      for (;;) {
        if (probeFloatTarget(gl, side)) {
          allocationBudgetBytes = side * side * BYTES_PER_RGBA16F_PIXEL;
          floatFailureReason = 'none';
          break;
        }
        if (side <= MIN_PROBE_SIDE) break;
        side = Math.max(MIN_PROBE_SIDE, Math.floor(side / 2));
      }
    }
  }

  const report = Object.freeze({ maxTextureSize, floatRenderable, allocationBudgetBytes, floatFailureReason });
  reports.set(gl, report);
  // Invalidate on loss, before any restore listener can read a stale report.
  gl.canvas?.addEventListener?.('webglcontextlost', () => reports.delete(gl), { once: true });
  return report;
}

/** Choose a future RAW path from measured limits and a caller supplied working-set budget. */
export function chooseRawRenderMode(
  capabilities: RenderCapabilities,
  imageSize: { readonly width: number; readonly height: number },
  budget: RawRenderBudget
): RawRenderDecision {
  const { width, height } = imageSize;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    return { mode: 'unavailable', reason: 'invalid-image-size' };
  }
  const tileSize = budget.tileSize ?? DEFAULT_TILE_SIZE;
  if (!Number.isSafeInteger(tileSize) || tileSize <= 0 || !Number.isSafeInteger(budget.maxBytes) || budget.maxBytes <= 0) {
    return { mode: 'unavailable', reason: 'invalid-render-budget' };
  }
  if (capabilities.floatFailureReason !== 'none') {
    return { mode: 'rgba8-fallback', reason: capabilities.floatFailureReason };
  }

  const fullBytes = width * height * BYTES_PER_RGBA16F_PIXEL;
  const fullFitsTexture = width <= capabilities.maxTextureSize && height <= capabilities.maxTextureSize;
  const fullFitsAllocation = fullBytes <= capabilities.allocationBudgetBytes;
  const fullFitsBudget = Number.isSafeInteger(fullBytes * WORKING_TARGETS) &&
    fullBytes * WORKING_TARGETS <= budget.maxBytes;
  if (fullFitsTexture && fullFitsAllocation && fullFitsBudget) {
    return { mode: 'rgba16f', reason: 'float-ready' };
  }

  const side = Math.floor(Math.min(
    tileSize,
    width,
    height,
    capabilities.maxTextureSize,
    Math.sqrt(capabilities.allocationBudgetBytes / BYTES_PER_RGBA16F_PIXEL),
    Math.sqrt(budget.maxBytes / (BYTES_PER_RGBA16F_PIXEL * WORKING_TARGETS))
  ));
  if (side < 1) {
    return { mode: 'rgba8-fallback', reason: 'tile-budget-exceeded' };
  }
  return {
    mode: 'tiled-rgba16f',
    reason: !fullFitsTexture ? 'texture-size-exceeded' : !fullFitsAllocation ? 'allocation-budget-exceeded' : 'memory-budget-exceeded',
    tileSize: side,
  };
}
