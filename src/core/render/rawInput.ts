import { validateRawManifest } from '../raw/rawManifest';
import type { RawSourceManifest, RawTileDescriptor } from '../raw/rawTypes';
import { chooseRawRenderMode, type RawRenderDecision, type RawRenderBudget, type RenderCapabilities } from './gpuCapabilities';
import { TexturePool } from './texturePool';

/** Preview is display-only sRGB. The reader is Task 4's bounded, opaque-ID IPC API. */
export interface RawRenderSource {
  manifest: RawSourceManifest;
  preview: ImageBitmap;
  readTile(entryId: string, tileId: string): Promise<Uint8Array>;
}
export interface RawGeometry {
  x: number; y: number; width: number; height: number;
  rotation: number; flipH: boolean; flipV: boolean;
}
/** Top-left pixel coordinates; with geometry, coordinates refer to its output. */
export interface RawViewport {
  x: number; y: number; width: number; height: number;
  /** Source-pixel halo. Default 1 covers linear sampling at tile boundaries. */
  overlap?: number;
  geometry?: RawGeometry;
}
export interface RawSourceRect { x: number; y: number; width: number; height: number }
export interface RawFloatFrame {
  kind: 'float'; texture: WebGLTexture; width: number; height: number;
  /** Source-aligned rectangle, including halo; geometry has not been applied. */
  sourceRect: RawSourceRect;
  decision: RawRenderDecision;
  release(): void;
}
export type RawInputFrame = RawFloatFrame | {
  kind: 'preview'; preview: ImageBitmap; decision: RawRenderDecision;
};

function sourceRect(manifest: RawSourceManifest, viewport: RawViewport): RawSourceRect {
  for (const value of [viewport.x, viewport.y, viewport.width, viewport.height]) {
    if (!Number.isFinite(value)) throw new RangeError('invalid RAW viewport');
  }
  if (viewport.width <= 0 || viewport.height <= 0) throw new RangeError('empty RAW viewport');
  const halo = viewport.overlap ?? 1;
  if (!Number.isSafeInteger(halo) || halo < 0 || halo > 256) throw new RangeError('invalid RAW overlap');
  const g = viewport.geometry;
  let points = [
    [viewport.x, viewport.y], [viewport.x + viewport.width, viewport.y],
    [viewport.x, viewport.y + viewport.height], [viewport.x + viewport.width, viewport.y + viewport.height],
  ];
  if (g) {
    if (![g.x, g.y, g.width, g.height, g.rotation].every(Number.isFinite) || g.width <= 0 || g.height <= 0) {
      throw new RangeError('invalid RAW geometry');
    }
    const cropW = Math.max(1, Math.round(manifest.width * g.width));
    const cropH = Math.max(1, Math.round(manifest.height * g.height));
    const quadrant = Math.round(((g.rotation % 360) + 360) % 360 / 90) % 4;
    const swap = quadrant === 1 || quadrant === 3;
    const w = swap ? cropH : cropW, h = swap ? cropW : cropH;
    const angle = g.rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
    points = points.map(([x, y]) => {
      // Exactly GeometryStage's inverse mapping, in bottom-left UV coordinates.
      const dx = x / w - 0.5, dy = 0.5 - y / h;
      let ax = c * dx - s * dy + 0.5, ay = s * dx + c * dy + 0.5;
      if (g.flipH) ax = 1 - ax;
      if (g.flipV) ay = 1 - ay;
      return [(g.x + ax * g.width) * manifest.width,
        (g.y + (1 - ay) * g.height) * manifest.height];
    });
  }
  // Snap tiny trigonometric error at right-angle boundaries before outward rounding.
  const snap = (n: number) => Math.abs(n - Math.round(n)) < 1e-8 ? Math.round(n) : n;
  const x0 = Math.max(0, Math.floor(snap(Math.min(...points.map(p => p[0])))) - halo);
  const y0 = Math.max(0, Math.floor(snap(Math.min(...points.map(p => p[1])))) - halo);
  const x1 = Math.min(manifest.width, Math.ceil(snap(Math.max(...points.map(p => p[0])))) + halo);
  const y1 = Math.min(manifest.height, Math.ceil(snap(Math.max(...points.map(p => p[1])))) + halo);
  if (x1 <= x0 || y1 <= y0) throw new RangeError('RAW viewport is outside source');
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Includes neighboring cache tiles for the declared source-pixel sampling halo. */
export function selectRawTiles(manifest: RawSourceManifest, viewport: RawViewport): RawTileDescriptor[] {
  const r = sourceRect(manifest, viewport);
  return manifest.tiles.filter(tile => tile.x * manifest.tileSize < r.x + r.width &&
    (tile.x * manifest.tileSize + tile.width) > r.x &&
    tile.y * manifest.tileSize < r.y + r.height && (tile.y * manifest.tileSize + tile.height) > r.y);
}

/**
 * One bounded atlas per request, one IPC tile in flight. No full-sensor CPU buffer
 * or full-size GPU allocation is needed, including tiled-rgba16f decisions.
 * Atlas samples share one global pixel grid, so adjacent tiles cannot shift it.
 * Source stays linear Rec.2020 binary16; display conversion belongs to rendering.
 */
export class RawInputController {
  readonly decision: RawRenderDecision;
  private readonly manifest: RawSourceManifest;
  private readonly live = new Set<() => void>();
  private generation = 0;
  private disposed = false;
  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly pool: TexturePool,
    private readonly source: RawRenderSource,
    private readonly capabilities: RenderCapabilities,
    private readonly budget: RawRenderBudget,
  ) {
    // Clone to prevent an IPC consumer mutating grid/dimensions after validation.
    this.manifest = validateRawManifest(structuredClone(source.manifest));
    this.decision = chooseRawRenderMode(capabilities, this.manifest, budget);
  }

  async requestViewport(viewport: RawViewport, scale: number): Promise<RawInputFrame> {
    if (this.disposed) throw new Error('RAW input disposed');
    if (!Number.isFinite(scale) || scale <= 0) throw new RangeError('invalid RAW viewport scale');
    if (this.decision.mode === 'unavailable') throw new Error(`RAW input unavailable: ${this.decision.reason}`);
    if (this.decision.mode === 'rgba8-fallback') {
      return { kind: 'preview', preview: this.source.preview, decision: this.decision };
    }
    const generation = ++this.generation;
    const rect = sourceRect(this.manifest, viewport);
    // Four working targets is the same conservative budget contract as Task 2.
    const maxPixels = Math.floor(Math.min(this.capabilities.allocationBudgetBytes / 8, this.budget.maxBytes / 32));
    const ratio = Math.min(scale, 1, this.capabilities.maxTextureSize / rect.width,
      this.capabilities.maxTextureSize / rect.height, Math.sqrt(maxPixels / (rect.width * rect.height)));
    let width = Math.max(1, Math.floor(rect.width * ratio));
    let height = Math.max(1, Math.floor(rect.height * ratio));
    // The one-pixel minimum can invalidate area scaling on a thin viewport.
    // Recheck the integer area before allocating either CPU or GPU storage.
    if (width * height > maxPixels) {
      if (width >= height) width = Math.floor(maxPixels / height);
      else height = Math.floor(maxPixels / width);
    }
    const rgba = new Uint16Array(width * height * 4);
    const tiles = selectRawTiles(this.manifest, viewport);
    for (const tile of tiles) {
      const payload = await this.source.readTile(this.manifest.cacheEntryId, tile.id);
      if (this.disposed || generation !== this.generation) throw new Error('RAW viewport superseded');
      if (!(payload instanceof Uint8Array) || payload.byteLength !== tile.byteLength) throw new Error('invalid RAW tile payload');
      const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      const left = tile.x * this.manifest.tileSize, top = tile.y * this.manifest.tileSize;
      // Only visit this tile's portion of the bounded output, never tile-count × atlas pixels.
      const x0 = Math.max(0, Math.ceil((left - rect.x) * width / rect.width - 0.5));
      const x1 = Math.min(width, Math.ceil((left + tile.width - rect.x) * width / rect.width - 0.5));
      const y0 = Math.max(0, Math.ceil((top - rect.y) * height / rect.height - 0.5));
      const y1 = Math.min(height, Math.ceil((top + tile.height - rect.y) * height / rect.height - 0.5));
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const sx = Math.floor(rect.x + (x + 0.5) * rect.width / width) - left;
        const sy = Math.floor(rect.y + (y + 0.5) * rect.height / height) - top;
        const input = (sy * tile.width + sx) * 6;
        const output = ((height - 1 - y) * width + x) * 4;
        rgba[output] = view.getUint16(input, true);
        rgba[output + 1] = view.getUint16(input + 2, true);
        rgba[output + 2] = view.getUint16(input + 4, true);
        rgba[output + 3] = 0x3c00; // binary16 1.0 alpha; RGB bits are never clamped/quantized.
      }
    }
    const gl = this.gl, texture = this.pool.acquire(width, height, 'rgba16f');
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); // typed arrays were flipped above
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.HALF_FLOAT, rgba);
      if (gl.getError() !== gl.NO_ERROR) throw new Error('RAW float upload failed');
    } catch (error) {
      this.pool.release(texture, width, height, 'rgba16f');
      throw error; // Never silently replace an upload failure with an 8-bit source.
    } finally { gl.bindTexture(gl.TEXTURE_2D, null); }
    let released = false;
    const release = () => {
      if (released) return;
      released = true; this.live.delete(release);
      this.pool.release(texture, width, height, 'rgba16f');
    };
    this.live.add(release);
    return { kind: 'float', texture, width, height, sourceRect: rect, decision: this.decision, release };
  }

  dispose(): void {
    this.disposed = true; ++this.generation;
    for (const release of this.live) release();
  }
}
