import type { RawSourceRef } from './rawTypes';

export const RAW_DEVELOPMENT_VERSION = 1 as const;
export const RAW_PREVIEW_MAX_SIDE = 1024;
export const RAW_PREVIEW_MAX_BYTES = 1024 * 1024;

/** Exact content identity; timestamps and filenames cannot establish a match. */
export interface RawFingerprint {
  algorithm: 'sha256';
  sha256: string;
  sizeBytes: number;
}
export interface RawDevelopmentSettings {
  version: 1;
  quality: 'fast' | 'high';
  highBitDepth: boolean;
}
export interface RawDevelopmentPreview {
  version: 1;
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  dataUrl: string;
}
/** Project data is advisory: IDs never confer filesystem or cache consent. */
export interface RawDevelopmentRef {
  version: 1;
  sourceId: string | null;
  fingerprint: RawFingerprint | null;
  development: RawDevelopmentSettings;
  manifest: { version: 1; id: string } | null;
  state: 'ready' | 'compatibility' | 'stale';
  lastPreview: RawDevelopmentPreview | null;
  fallbackReason: string | null;
}
type Immutable<T> = T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;
/** Runtime handoff only; project serialization stores ref, never working pixels. */
export type RawDevelopedSource = Immutable<{ ref: RawDevelopmentRef; source: RawSourceRef | null }>;

const OPAQUE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const REASON = /^[A-Za-z0-9_-]{1,160}$/;
function object(input: unknown): Record<string, unknown> | null {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return null;
  const proto = Object.getPrototypeOf(input);
  return proto === Object.prototype || proto === null ? input as Record<string, unknown> : null;
}
function fields(input: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(input).every(key => keys.includes(key));
}
function opaque(input: unknown): input is string { return typeof input === 'string' && OPAQUE_ID.test(input); }
function positiveInteger(input: unknown, max = Number.MAX_SAFE_INTEGER): input is number {
  return typeof input === 'number' && Number.isSafeInteger(input) && input > 0 && input <= max;
}
function uint32(bytes: string, offset: number): number {
  return bytes.charCodeAt(offset) * 16777216 + bytes.charCodeAt(offset + 1) * 65536 +
    bytes.charCodeAt(offset + 2) * 256 + bytes.charCodeAt(offset + 3);
}
function imageDimensions(bytes: string, mime: RawDevelopmentPreview['mimeType']): [number, number] {
  if (mime === 'image/png') {
    if (bytes.length < 33 || bytes.slice(0, 8) !== '\x89PNG\r\n\x1a\n' ||
        uint32(bytes, 8) !== 13 || bytes.slice(12, 16) !== 'IHDR') throw new TypeError('invalid preview PNG header');
    return [uint32(bytes, 16), uint32(bytes, 20)];
  }
  if (bytes.slice(0, 2) !== '\xff\xd8') throw new TypeError('invalid preview JPEG header');
  // Inspect marker segments without decoding or allocating an image. SOF defines the actual dimensions.
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes.charCodeAt(offset++) !== 0xff) break;
    while (bytes.charCodeAt(offset) === 0xff) offset++;
    const marker = bytes.charCodeAt(offset++);
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = bytes.charCodeAt(offset) * 256 + bytes.charCodeAt(offset + 1);
    if (length < 2 || offset + length > bytes.length) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (length < 8) break;
      return [bytes.charCodeAt(offset + 5) * 256 + bytes.charCodeAt(offset + 6),
        bytes.charCodeAt(offset + 3) * 256 + bytes.charCodeAt(offset + 4)];
    }
    offset += length;
  }
  throw new TypeError('missing preview JPEG dimensions');
}

/** Pure bounded image-header validation, not a pixel decoder or an image-integrity check. */
export function validatePreview(input: unknown): RawDevelopmentPreview {
  const value = object(input);
  if (!value || !fields(value, ['version', 'mimeType', 'width', 'height', 'dataUrl']) || value.version !== 1 ||
      (value.mimeType !== 'image/png' && value.mimeType !== 'image/jpeg') ||
      !positiveInteger(value.width, RAW_PREVIEW_MAX_SIDE) || !positiveInteger(value.height, RAW_PREVIEW_MAX_SIDE) ||
      typeof value.dataUrl !== 'string') throw new TypeError('invalid RAW preview metadata');
  const prefix = `data:${value.mimeType};base64,`;
  if (!value.dataUrl.startsWith(prefix)) throw new TypeError('invalid RAW preview MIME');
  // Bound the encoded string before regex matching or allocating decoded bytes.
  if (value.dataUrl.length > prefix.length + 4 * Math.ceil(RAW_PREVIEW_MAX_BYTES / 3)) {
    throw new RangeError('RAW preview byte budget exceeded');
  }
  const encoded = value.dataUrl.slice(prefix.length);
  if (!encoded || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    throw new TypeError('invalid RAW preview base64');
  }
  const byteLength = encoded.length / 4 * 3 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
  if (byteLength > RAW_PREVIEW_MAX_BYTES) throw new RangeError('RAW preview byte budget exceeded');
  const bytes = atob(encoded);
  const [width, height] = imageDimensions(bytes, value.mimeType);
  if (width !== value.width || height !== value.height) throw new RangeError('RAW preview dimensions do not match image header');
  return { version: 1, mimeType: value.mimeType, width, height, dataUrl: value.dataUrl };
}

/**
 * Recover only known, validated fields. Unsafe/unknown input stays visibly stale;
 * never copy arbitrary input into projects, and never authorize IO while restoring.
 */
export function normalizeRawDevelopment(input: unknown): RawDevelopmentRef | null {
  if (input == null) return null;
  const value = object(input);
  const result: RawDevelopmentRef = { version: 1, sourceId: null, fingerprint: null,
    development: { version: 1, quality: 'fast', highBitDepth: false }, manifest: null,
    state: 'stale', lastPreview: null, fallbackReason: 'raw-development-invalid' };
  if (!value) return result;
  let invalid = !fields(value, ['version', 'sourceId', 'fingerprint', 'development', 'manifest', 'state', 'lastPreview', 'fallbackReason']);
  let reason = value.version === 1 ? 'raw-development-invalid' : 'raw-development-version-unsupported';
  invalid ||= value.version !== 1;
  if (opaque(value.sourceId)) result.sourceId = value.sourceId;
  else invalid = true;
  const fingerprint = object(value.fingerprint);
  if (fingerprint && fields(fingerprint, ['algorithm', 'sha256', 'sizeBytes']) && fingerprint.algorithm === 'sha256' &&
      typeof fingerprint.sha256 === 'string' && SHA256.test(fingerprint.sha256) && positiveInteger(fingerprint.sizeBytes)) {
    result.fingerprint = { algorithm: 'sha256', sha256: fingerprint.sha256, sizeBytes: fingerprint.sizeBytes };
  } else invalid = true;
  const development = object(value.development);
  if (development && fields(development, ['version', 'quality', 'highBitDepth']) && development.version === 1 &&
      (development.quality === 'fast' || development.quality === 'high') && typeof development.highBitDepth === 'boolean') {
    result.development = { version: 1, quality: development.quality, highBitDepth: development.highBitDepth };
  } else invalid = true;
  const manifest = object(value.manifest);
  if (manifest && fields(manifest, ['version', 'id']) && manifest.version === 1 && opaque(manifest.id)) {
    result.manifest = { version: 1, id: manifest.id };
  } else if (value.manifest !== null) {
    invalid = true; reason = 'raw-manifest-unsupported';
  }
  if (value.lastPreview !== null) {
    try { result.lastPreview = validatePreview(value.lastPreview); }
    catch { invalid = true; reason = 'raw-preview-invalid'; }
  }
  const fallbackReason = typeof value.fallbackReason === 'string' && REASON.test(value.fallbackReason) ? value.fallbackReason : null;
  if (value.fallbackReason !== null && !fallbackReason) invalid = true;
  if (!['ready', 'compatibility', 'stale'].includes(value.state as string)) invalid = true;
  if (value.state === 'ready' && (!result.manifest || !result.development.highBitDepth)) invalid = true;
  if (value.state === 'compatibility' && !fallbackReason) invalid = true;
  if (value.state !== 'stale' && !result.lastPreview) invalid = true;
  if (!invalid && value.state !== 'stale') {
    result.state = value.state as 'ready' | 'compatibility';
    result.fallbackReason = fallbackReason;
  } else result.fallbackReason = invalid ? reason : fallbackReason ?? 'raw-development-stale';
  return result;
}
