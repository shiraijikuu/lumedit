import { defaultEditParams } from '../../types/EditParams';
import { validateRawManifest } from '../raw/rawManifest';
import type { RawSourceManifest } from '../raw/rawTypes';
import type { ExportRequest, ExportResponse } from './exportWorker';
import { encodePng16Rows } from './png16';

export interface RawExportOptions {
  readTile(entryId: string, tileId: string): Promise<Uint8Array>;
  isCancelled?: () => boolean;
  /** Tile + stripe + encoder row scratch. Encoded return bytes are separate. Default 8 MiB. */
  maxWorkingBytes?: number;
  /** A float implementation returns null with a capability reason when CPU fallback is required. */
  renderFloat?: (req: Omit<ExportRequest, 'jobId'>, options: RawExportOptions) => Promise<ExportResponse | { reason: string }>;
}

class RawExportError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
function gate(message: string): never {
  throw new RawExportError('raw-operation-incompatible', `${message}；高位深 RAW 未降级。请关闭此操作或明确切换到兼容来源。`);
}
function checkCancelled(options: RawExportOptions): void {
  if (options.isCancelled?.()) throw new RawExportError('cancelled', '已取消');
}

/** Refuse operations that can enter bitmap/8-bit-only branches before reading any source data. */
export function assertRawExportCompatible(req: Omit<ExportRequest, 'jobId'>): void {
  if (req.format !== 'png16') gate('高位深 RAW 当前需要 PNG16 导出');
  if (req.scale !== 1) gate('高位深 RAW 暂不支持导出缩放');
  if (req.stage && req.stage !== 'full') gate('高位深 RAW 不支持 AI 位图中间阶段');
  if (req.aiResultBuffer || req.nativePixel?.ops.length || req.nativePixel?.finalUpscale || req.nativePixel?.inpaintMaskDataUrl) gate('原生像素 AI 暂不支持高位深 RAW');
  if (req.params.ai?.enabled || req.aiMasks && Object.keys(req.aiMasks).length ||
      req.params.gradations?.some(g => g.enabled && g.type === 'ai') ||
      req.params.gradation?.enabled && req.params.gradation.type === 'ai' ||
      req.params.relight?.enabled || req.params.faceRefine?.enabled) gate('AI 操作暂不支持高位深 RAW');
  if (req.params.watermark?.enabled) gate('水印合成暂不支持高位深 RAW');
  // Blend bitmap sources have independent colour/precision ownership; do not silently mix them.
  if (req.params.blend?.enabled || req.blendBuffers && Object.keys(req.blendBuffers).length) gate('位图叠加暂不支持高位深 RAW');
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(k => same(left[k], right[k]));
}
/** CPU fallback currently implements neutral working-space conversion only; all other edits are gated. */
function assertCpuCompatible(req: Omit<ExportRequest, 'jobId'>): void {
  if (req.lut) gate('CPU 分块备援暂不支持 LUT');
  const base = defaultEditParams as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(req.params)) {
    if (key === 'raw' || key === 'watermark') continue;
    if (!(key in base)) gate(`CPU 分块备援不支持参数 ${key}`);
    if (!same(value, base[key])) gate(`CPU 分块备援暂不支持 ${key} 编辑`);
  }
}
function half(bits: number): number {
  const exponent = bits >>> 10 & 31, mantissa = bits & 1023;
  if (exponent === 31) throw new RawExportError('raw-source-invalid', 'RAW 来源包含非有限像素');
  const value = exponent ? (1 + mantissa / 1024) * 2 ** (exponent - 15) : mantissa * 2 ** -24;
  return bits & 0x8000 ? -value : value;
}
function srgb16(linear: number): number {
  const a = Math.abs(linear);
  const encoded = Math.sign(linear) * (a <= 0.0031308 ? 12.92 * a : 1.055 * a ** (1 / 2.4) - 0.055);
  return Math.round(Math.max(0, Math.min(1, encoded)) * 65535);
}
async function* cpuRows(manifest: RawSourceManifest, options: RawExportOptions): AsyncGenerator<Uint16Array> {
  const rowBytes = manifest.width * 6;
  const budget = options.maxWorkingBytes ?? 8 * 1024 * 1024;
  const largestTile = Math.max(...manifest.tiles.map(t => t.byteLength));
  // One source tile, one RGB16 stripe, one yielded row plus encoder's filtered bytes.
  const stripeRows = Math.min(256, Math.floor((budget - largestTile - 2 * (rowBytes + 1)) / rowBytes));
  if (!Number.isSafeInteger(budget) || stripeRows < 1) throw new RawExportError('raw-memory-budget', 'RAW 分块导出内存预算不足');
  for (let y0 = 0; y0 < manifest.height;) {
    const height = Math.min(stripeRows, manifest.height - y0, 256 - y0 % 256);
    const stripe = new Uint16Array(manifest.width * height * 3);
    for (const tile of manifest.tiles.filter(t => t.y === Math.floor(y0 / 256)).sort((a, b) => a.x - b.x)) {
      checkCancelled(options);
      const bytes = await options.readTile(manifest.cacheEntryId, tile.id);
      checkCancelled(options);
      if (!(bytes instanceof Uint8Array) || bytes.byteLength !== tile.byteLength) throw new RawExportError('raw-source-invalid', 'RAW 分块数据长度错误');
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let y = 0; y < height; y++) for (let x = 0; x < tile.width; x++) {
        const input = ((y0 % 256 + y) * tile.width + x) * 6;
        const r = half(view.getUint16(input, true)), g = half(view.getUint16(input + 2, true)), b = half(view.getUint16(input + 4, true));
        const output = (y * manifest.width + tile.x * 256 + x) * 3;
        // Same Task 5 Rec.2020/D65 -> extended sRGB working-space conversion, once.
        stripe[output] = srgb16(1.660491 * r - 0.587641 * g - 0.072850 * b);
        stripe[output + 1] = srgb16(-0.124550 * r + 1.132900 * g - 0.008349 * b);
        stripe[output + 2] = srgb16(-0.018151 * r - 0.100579 * g + 1.118730 * b);
      }
    }
    for (let y = 0; y < height; y++) { checkCancelled(options); yield stripe.subarray(y * manifest.width * 3, (y + 1) * manifest.width * 3); }
    y0 += height;
  }
}

/** Never consults original bytes, EXIF orientation, preview PNG or embedded-JPEG decoding. */
export async function runRawExport(req: Omit<ExportRequest, 'jobId'>, options: RawExportOptions): Promise<ExportResponse> {
  try {
    checkCancelled(options); assertRawExportCompatible(req);
    const manifest = validateRawManifest(structuredClone(req.rawSource?.manifest));
    // Freeze the reference so asynchronous tile reads cannot observe a caller-mutated manifest.
    req = { ...req, params: structuredClone(req.params), rawSource: { manifest } };
    let reason = 'float-renderer-unavailable';
    if (options.renderFloat) {
      const result = await options.renderFloat(req, options);
      checkCancelled(options);
      if ('ok' in result) return result;
      reason = result.reason;
    }
    assertCpuCompatible(req);
    const bytes = await encodePng16Rows(cpuRows(manifest, options), manifest.width, manifest.height);
    checkCancelled(options);
    return { jobId: -1, ok: true, bytes, width: manifest.width, height: manifest.height,
      source: { mode: 'cpu-tile-fallback', reason } };
  } catch (error) {
    if (options.isCancelled?.()) return { jobId: -1, ok: false, errorCode: 'cancelled', error: '已取消' };
    return { jobId: -1, ok: false, errorCode: error instanceof RawExportError ? error.code : 'raw-source-invalid',
      error: error instanceof Error ? error.message : String(error) };
  }
}
