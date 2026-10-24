// Main-side neutral RAW lifecycle. Only one <=256x256 binary16 tile is in
// flight; the worker waits for main's durable write acknowledgement.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { RawCacheService } from './rawCache';
import { validateRawManifest } from '../src/core/raw/rawManifest';
import { RAW_NEUTRAL_DECODE, type RawHighBitDepthRequest, type RawHighBitDepthResult,
  type RawDevelopErrorCode, type RawDevelopFailure, type RawDraftDecodeRequest,
  type RawDraftDecodeResponse } from '../src/core/raw/rawDecodeTypes';
import type { RawDevelopmentRef } from '../src/core/raw/rawDevelopment';
import type { RawTileDescriptor } from '../src/core/raw/rawTypes';

import { RawDevelopError, rawDevelopFailure } from './rawDevelopErrors';
export { RawDevelopError, rawDevelopFailure } from './rawDevelopErrors';

/** Admission runs synchronously before a draft can reserve the shared decode slot. */
export function rawDraftAdmission(authorized: boolean, jobId: unknown, busy: boolean): RawDevelopFailure | null {
  if (!authorized) return rawDevelopFailure(new RawDevelopError('RAW_DECODE_UNAUTHORIZED'));
  if (typeof jobId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(jobId))
    return rawDevelopFailure(new RawDevelopError('RAW_DECODE_INVALID_REQUEST'));
  return busy ? rawDevelopFailure(new RawDevelopError('RAW_DECODE_BUSY')) : null;
}

export interface NeutralRawWorker {
  on(event: 'message', callback: (message: any) => void): unknown;
  on(event: 'exit', callback: (code: number) => void): unknown;
  postMessage(message: unknown): void;
  kill(): unknown;
}
export interface NeutralRawOptions {
  cache: RawCacheService;
  createWorker: () => NeutralRawWorker;
  librawDir: string;
  signal?: AbortSignal;
  onProgress?: (phase: string, ratio: number) => void;
}

export interface RawDraftOptions extends Omit<NeutralRawOptions, 'cache'> {
  cache: () => RawCacheService;
  resolve: (ref: RawDevelopmentRef) => Promise<string>;
  workerFile: string;
}
/** Renderer sends only a reference; main resolves/authorizes before any worker or cache write. */
export async function decodeRawDraft(input: RawDraftDecodeRequest, options: RawDraftOptions): Promise<RawDraftDecodeResponse> {
  try {
    if (!input || Object.keys(input).some(k => !['ref', 'enabled', 'quality'].includes(k)) || input.enabled !== true ||
        (input.quality !== 'fast' && input.quality !== 'high')) throw new RawDevelopError('RAW_DECODE_INVALID_REQUEST');
    if (options.signal?.aborted) throw new RawDevelopError('RAW_DECODE_CANCELLED');
    const rawPath = await options.resolve(input.ref);
    try { await fs.access(options.workerFile); } catch { throw new RawDevelopError('RAW_WORKER_UNAVAILABLE'); }
    try {
      await fs.access(path.join(options.librawDir, process.platform === 'win32' ? 'dcraw_emu.exe' : 'dcraw_emu'));
      if (process.platform === 'win32') await fs.access(path.join(options.librawDir, 'libraw.dll'));
    } catch { throw new RawDevelopError('RAW_LIBRAW_MISSING'); }
    const result = await decodeRawHighBitDepth({ rawPath, quality: input.quality, enabled: true }, {
      ...options, cache: options.cache(), createWorker: () => {
        try { return options.createWorker(); } catch { throw new RawDevelopError('RAW_WORKER_UNAVAILABLE'); }
      },
    });
    return { ok: true, ...result };
  } catch (error) { return rawDevelopFailure(error); }
}

export async function decodeRawHighBitDepth(request: RawHighBitDepthRequest, options: NeutralRawOptions): Promise<RawHighBitDepthResult> {
  if (request.enabled !== true) throw new Error('RAW high-bit-depth requires explicit opt-in');
  const { cache, signal } = options;
  const cancelled = (): void => { if (signal?.aborted) throw new Error('RAW decode cancelled'); };
  cancelled();
  // Fails before any fork/temp files if first-use cache confirmation is absent.
  let entryId: string;
  try { entryId = await cache.createEntry(); }
  catch (error) { throw new RawDevelopError(rawDevelopFailure(error, 'cache').error.code); }
  let work: string | undefined;
  let worker: NeutralRawWorker | undefined;
  let stop: (() => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let committed = false;
  let publishing = false;
  let requestId = '';
  try {
    cancelled();
    work = await fs.mkdtemp(path.join(os.tmpdir(), 'lumraw-neutral-'));
    cancelled();
    worker = options.createWorker();
    requestId = randomUUID();
    const tiles: RawTileDescriptor[] = [];
    let processing = false;
    let sent = false;
    let finishing = false;
    const result = await new Promise<RawHighBitDepthResult>((resolve, reject) => {
      let settled = false;
      const fail = (error: unknown): void => {
        if (settled || committed || publishing) return;
        settled = true;
        reject(error instanceof Error ? error : new Error(String(error)));
      };
      stop = () => { if (!publishing) fail(new Error('RAW decode cancelled')); };
      signal?.addEventListener('abort', stop, { once: true });
      timeout = setTimeout(() => fail(new Error('RAW decode timed out')), 120_000);
      worker!.on('exit', () => fail(new RawDevelopError('RAW_WORKER_UNAVAILABLE')));
      worker!.on('message', (m) => {
        if (settled || publishing) return;
        if (m?.type === 'ready') {
          if (sent) return;
          sent = true;
          worker!.postMessage({ type: 'decode-neutral', requestId, rawPath: request.rawPath,
            librawDir: options.librawDir, quality: request.quality ?? 'fast', frame: request.frame ?? null, workDir: work });
          return;
        }
        if (m?.type === 'fatal') { fail(new RawDevelopError('RAW_WORKER_UNAVAILABLE')); return; }
        if (m?.requestId !== requestId) return;
        if (m.type === 'neutral-error') {
          const known: RawDevelopErrorCode[] = ['RAW_LIBRAW_MISSING', 'RAW_SOURCE_MISSING', 'RAW_SOURCE_PERMISSION',
            'RAW_CACHE_PERMISSION', 'RAW_CACHE_CAPACITY', 'RAW_CACHE_UNAVAILABLE', 'RAW_TILE_CORRUPT',
            'RAW_DECODE_CANCELLED', 'RAW_DECODE_TIMEOUT', 'RAW_UNSUPPORTED', 'RAW_DECODE_FAILED'];
          const code = known.includes(m.error?.code) ? m.error.code : 'RAW_DECODE_FAILED';
          fail(new RawDevelopError(code)); return;
        }
        if (m.type === 'progress') {
          if (typeof m.phase === 'string' && typeof m.ratio === 'number' && m.ratio >= 0 && m.ratio <= 1)
            options.onProgress?.(m.phase, m.ratio);
          return;
        }
        if (processing || finishing) { fail(new Error('RAW worker exceeded one-tile handoff')); return; }
        if (m.type === 'neutral-tile') {
          processing = true;
          void (async () => {
            cancelled();
            if (!(m.bytes instanceof ArrayBuffer) || m.bytes.byteLength > 393216 || tiles.length >= 2048)
              throw new Error('RAW worker tile exceeds bounded size');
            // Task 3 checks descriptor shape, length and SHA before publishing.
            try { await cache.writeTile(entryId, m.tile, new Uint8Array(m.bytes)); }
            catch (error) { throw new RawDevelopError(rawDevelopFailure(error, 'cache').error.code); }
            cancelled();
            if (settled) return;
            tiles.push({ ...m.tile });
            processing = false;
            worker!.postMessage({ type: 'neutral-tile-ack', requestId, tileId: m.tile.id });
          })().catch(fail);
          return;
        }
        if (m.type === 'neutral-result') {
          finishing = true;
          void (async () => {
            cancelled();
            if (JSON.stringify(m.decode) !== JSON.stringify(RAW_NEUTRAL_DECODE)) throw new Error('unknown neutral RAW decode contract');
            const p = m.preview;
            if (!p || !(p.png instanceof ArrayBuffer) || p.png.byteLength > 1024 * 1024 || p.png.byteLength < 33 ||
                !Number.isInteger(p.width) || !Number.isInteger(p.height) || p.width < 1 || p.height < 1 || p.width > 512 || p.height > 512 || m.png || m.bytes)
              throw new Error('RAW preview exceeds bounded size');
            const png = Buffer.from(p.png);
            if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
                png.toString('ascii', 12, 16) !== 'IHDR' || png.readUInt32BE(16) !== p.width ||
                png.readUInt32BE(20) !== p.height || png[24] !== 8 || png[25] !== 2)
              throw new Error('invalid RAW preview PNG');
            let manifest;
            try {
              manifest = validateRawManifest({ version: 1, cacheEntryId: entryId, width: m.width, height: m.height,
                tileSize: 256, workingSpace: 'linear-rec2020-d65', pixelFormat: 'rgb16le', tiles });
            } catch { throw new RawDevelopError('RAW_TILE_CORRUPT'); }
            cancelled();
            // Once atomic publication wins, a late cancel cannot turn a usable
            // committed source into an error. Earlier cancellation cleans staging.
            publishing = true;
            let published;
            try { published = await cache.commitManifest(entryId, manifest, signal); }
            catch (error) { throw new RawDevelopError(rawDevelopFailure(error, 'cache').error.code); }
            committed = true;
            if (settled) return;
            settled = true;
            resolve({ preview: { png: p.png, width: p.width, height: p.height },
              source: { state: 'ready', manifest: published, decode: RAW_NEUTRAL_DECODE } });
          })().catch((error) => { publishing = false; fail(error); });
          return;
        }
        fail(new Error('unexpected RAW worker message'));
      });
      void Promise.resolve().then(cancelled).catch(fail);
    });
    return result;
  } finally {
    if (stop) signal?.removeEventListener('abort', stop);
    clearTimeout(timeout);
    if (worker && !committed) {
      // Give the worker's dcraw child a chance to exit before removing derived
      // output (Windows can refuse unlinking an open decoder output file).
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2000);
        const done = (): void => { clearTimeout(timer); resolve(); };
        worker!.on('exit', done);
        worker!.on('message', (m) => {
          if (m?.requestId === requestId && (m.type === 'neutral-error' || m.type === 'neutral-result')) done();
        });
        try { worker!.postMessage({ type: 'cancel-neutral', requestId }); } catch { done(); }
      });
    }
    worker?.kill();
    if (!committed) await cache.cancelEntry(entryId);
    if (work) await fs.rm(work, { recursive: true, force: true });
  }
}
