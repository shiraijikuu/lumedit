import fs from 'node:fs';
import path from 'node:path';

/**
 * Defaults are chosen to match what a photographer expects from Camera Raw:
 * a cache that simply works, without picking a folder first. The quota follows
 * Adobe's own guidance (8–10 GB is the recommended ceiling; 200 GB is their
 * slider maximum), so 8 GB is the default and 1–200 GB is the accepted range.
 */
export const DEFAULT_RAW_CACHE_QUOTA = 8 * 1024 * 1024 * 1024;
export const MIN_RAW_CACHE_QUOTA = 1024 * 1024 * 1024;
export const MAX_RAW_CACHE_QUOTA = 200 * 1024 * 1024 * 1024;

export interface RawCacheSettings {
  /** 0 means "not chosen yet"; the caller substitutes DEFAULT_RAW_CACHE_QUOTA. */
  quotaBytes: number;
  /** null means the built-in location (userData/raw). An absolute path means the user moved it. */
  location: string | null;
}

const EMPTY: RawCacheSettings = { quotaBytes: DEFAULT_RAW_CACHE_QUOTA, location: null };

function clampQuota(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return DEFAULT_RAW_CACHE_QUOTA;
  return Math.min(MAX_RAW_CACHE_QUOTA, Math.max(MIN_RAW_CACHE_QUOTA, value));
}

/** Anything unreadable or out of range falls back to the default instead of throwing. */
export function normalizeRawCacheSettings(raw: unknown): RawCacheSettings {
  if (!raw || typeof raw !== 'object') return { ...EMPTY };
  const value = raw as { quotaBytes?: unknown; location?: unknown };
  const location = typeof value.location === 'string' && path.isAbsolute(value.location) ? value.location : null;
  return { quotaBytes: clampQuota(value.quotaBytes), location };
}

/**
 * Small settings file next to the cache itself. Deliberately synchronous: it is a
 * few dozen bytes, read once at startup and written only when the user edits a
 * setting, so a promise here would add ordering risk without buying anything.
 */
export class RawCacheSettingsStore {
  constructor(private readonly file: string) {}
  read(): RawCacheSettings {
    try {
      const text = fs.readFileSync(this.file, 'utf8');
      return normalizeRawCacheSettings(JSON.parse(text));
    } catch {
      return { ...EMPTY };
    }
  }
  write(settings: RawCacheSettings): RawCacheSettings {
    const normalized = normalizeRawCacheSettings(settings);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(normalized), 'utf8');
    } catch {
      // A settings file that cannot be written must not break decoding; the
      // in-memory value still applies for this session.
    }
    return normalized;
  }
  update(patch: Partial<RawCacheSettings>): RawCacheSettings {
    return this.write({ ...this.read(), ...patch });
  }
}
