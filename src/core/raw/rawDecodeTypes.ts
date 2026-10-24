import type { RawSourceManifest } from './rawTypes';
import type { RawDevelopmentRef, RawFingerprint } from './rawDevelopment';

/** Path-free draft IPC contract. Known failures always have a recovery code. */
export type RawDevelopErrorCode =
  | 'RAW_DECODE_UNAUTHORIZED' | 'RAW_DECODE_INVALID_REQUEST' | 'RAW_DECODE_BUSY'
  | 'RAW_WORKER_UNAVAILABLE' | 'RAW_LIBRAW_MISSING'
  | 'RAW_SOURCE_UNAUTHORIZED' | 'RAW_SOURCE_MISSING' | 'RAW_SOURCE_PERMISSION' | 'RAW_SOURCE_MISMATCH'
  | 'RAW_CACHE_DISABLED' | 'RAW_CACHE_CAPACITY' | 'RAW_CACHE_PERMISSION' | 'RAW_CACHE_UNAVAILABLE'
  | 'RAW_TILE_CORRUPT' | 'RAW_UNSUPPORTED' | 'RAW_DECODE_CANCELLED' | 'RAW_DECODE_TIMEOUT' | 'RAW_DECODE_FAILED';
export interface RawDevelopFailure { ok: false; error: { code: RawDevelopErrorCode } }
export type RawDevelopResponse<T> = ({ ok: true } & T) | RawDevelopFailure;
export interface RawLocator { sourceId: string; fingerprint: RawFingerprint; name: string }
export interface RawDraftDecodeRequest {
  ref: RawDevelopmentRef;
  enabled: true;
  quality: 'fast' | 'high';
}
export type RawDraftDecodeResponse = RawDevelopResponse<RawHighBitDepthResult>;

/** This is developed RGB, not reversible sensor samples or an OEM camera look. */
export const RAW_NEUTRAL_DECODE = {
  version: 1,
  engine: 'libraw-dcraw-emu',
  workingSpace: 'linear-rec2020-d65',
  pixelFormat: 'rgb16le',
  sampleEncoding: 'ieee754-binary16',
  byteOrder: 'little-endian',
  rowOrder: 'top-down',
  blackWhite: { black: 0, white: 1, domain: 'libraw-normalized-linear' },
  // -w bakes camera WB (LibRaw's documented fallback if absent). Consumers must
  // not apply camera WB again. User WB is a *relative* edit in working RGB.
  whiteBalance: { owner: 'libraw', mode: 'camera-with-libraw-fallback', applications: 1, reversible: false },
  // +M permits the embedded matrix; LibRaw falls back to its built-in matrix.
  // -o 8 performs the camera -> Rec.2020/D65 conversion, exactly once here.
  cameraMatrix: { owner: 'libraw', mode: 'embedded-or-libraw-built-in', applications: 1 },
  toneMapping: 'none',
  autoBrighten: false,
  // dcraw_emu's 16-bit integer PPM can clip gamut excursions. Binary16 storage
  // preserves the delivered samples; it cannot recover decoder-side clipping.
  decoderOutput: 'uint16-normalized-ppm',
} as const;

export interface RawHighBitDepthRequest {
  rawPath: string;
  enabled: boolean;
  quality?: 'fast' | 'high';
  frame?: { w: number; h: number; model?: string; orientation?: number } | null;
}
export interface RawHighBitDepthResult {
  /** Display-only, 8-bit sRGB PNG. Never use this as the working source. */
  preview: { png: ArrayBuffer; width: number; height: number };
  source: { state: 'ready'; manifest: RawSourceManifest; decode: typeof RAW_NEUTRAL_DECODE };
}
export type RawHighBitDepthResponse = ({ ok: true } & RawHighBitDepthResult) | { ok: false; error: string };
