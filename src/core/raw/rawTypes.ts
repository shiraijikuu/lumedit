/** Version 1 is the only accepted on-disk RAW working-source manifest. */
export const RAW_MANIFEST_VERSION = 1 as const;

/** Linear ITU-R BT.2020 RGB primaries with the CIE D65 white point. */
export type RawWorkingSpace = 'linear-rec2020-d65';

/**
 * rgb16le: interleaved R, G, B IEEE 754 binary16 samples, little-endian,
 * top row first, six bytes per pixel. Floating samples preserve values above
 * display white (1.0) and negative values until the final display transform.
 */
export type RawTilePixelFormat = 'rgb16le';

export interface RawTileDescriptor {
  /** Opaque cache-local identifier; never a filename or path. */
  id: string;
  /** Zero-based grid indices at the manifest's fixed 256-pixel tile size. */
  x: number;
  y: number;
  width: number;
  height: number;
  byteLength: number;
  /** Lowercase SHA-256 of the uncompressed tile payload. */
  sha256: string;
}

export interface RawSourceManifest {
  version: typeof RAW_MANIFEST_VERSION;
  /** Opaque app-owned cache entry ID; original RAW path is never serialized. */
  cacheEntryId: string;
  width: number;
  height: number;
  tileSize: 256;
  workingSpace: RawWorkingSpace;
  pixelFormat: RawTilePixelFormat;
  tiles: RawTileDescriptor[];
}

/** Serializable source reference shared by editor and export; never contains paths or display pixels. */
export interface RawSourceRef {
  manifest: RawSourceManifest;
}

/** UI state vocabulary; a source is created only after explicit opt-in. */
export type RawSourceState = 'disabled' | 'preview' | 'preparing' | 'ready' | 'fallback';
