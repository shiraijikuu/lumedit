import type { RawDevelopErrorCode, RawDevelopFailure } from '../src/core/raw/rawDecodeTypes';

export class RawDevelopError extends Error {
  constructor(readonly code: RawDevelopErrorCode) { super(code.toLowerCase().replace(/_/g, ' ')); this.name = 'RawDevelopError'; }
}
export type RawErrorContext = 'source' | 'worker' | 'libraw' | 'cache' | 'decode';
/** Native messages are inspected only in main/worker, never transported as UI text. */
export function rawDevelopFailure(error: unknown, context: RawErrorContext = 'decode'): RawDevelopFailure {
  if (error instanceof RawDevelopError) return { ok: false, error: { code: error.code } };
  const native = error as NodeJS.ErrnoException | null;
  const message = typeof native?.message === 'string' ? native.message : '';
  let code: RawDevelopErrorCode = 'RAW_DECODE_FAILED';
  if (native?.code === 'EACCES' || native?.code === 'EPERM') code = context === 'cache' ? 'RAW_CACHE_PERMISSION' : 'RAW_SOURCE_PERMISSION';
  else if (native?.code === 'ENOSPC' || /quota|disk space|free space|insufficient .*space|byte budget/i.test(message)) code = 'RAW_CACHE_CAPACITY';
  else if (/cancel|abort/i.test(message)) code = 'RAW_DECODE_CANCELLED';
  else if (/timed out|timeout/i.test(message)) code = 'RAW_DECODE_TIMEOUT';
  else if (/checksum|tile|manifest|preview|neutral RAW decode contract/i.test(message)) code = 'RAW_TILE_CORRUPT';
  else if (context === 'worker') code = 'RAW_WORKER_UNAVAILABLE';
  else if (context === 'libraw') code = 'RAW_LIBRAW_MISSING';
  else if (context === 'source' && native?.code === 'ENOENT') code = 'RAW_SOURCE_MISSING';
  else if (/disabled|not configured|confirmation/i.test(message)) code = 'RAW_CACHE_DISABLED';
  else if (/LibRaw failed|unsupported|PPM/i.test(message)) code = 'RAW_UNSUPPORTED';
  else if (context === 'cache') code = 'RAW_CACHE_UNAVAILABLE';
  return { ok: false, error: { code } };
}
