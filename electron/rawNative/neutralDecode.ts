// Neutral developed RGB path. Unlike legacy decode this never copies the RAW,
// applies exposure/ACES, or allocates/sends an 8-bit sensor-sized image.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { encodePng8 } from './pngEncode';
import { resolveDecodeSource } from './ansiSourcePath';
import { rawFrameCrop, type RawFrameRequest } from '../../src/core/image/rawFrame';
import { RAW_NEUTRAL_DECODE } from '../../src/core/raw/rawDecodeTypes';
import { RawDevelopError, rawDevelopFailure } from '../rawDevelopErrors';

interface NeutralRequest {
  type: 'decode-neutral'; requestId: string; rawPath: string; librawDir: string;
  quality: 'fast' | 'high'; frame?: RawFrameRequest | null; workDir: string;
}
interface Port {
  postMessage(message: unknown, transfer?: Array<ArrayBuffer | MessagePort>): void;
  on(event: 'message', listener: (event: { data: any }) => void): void;
}
const MAX_PPM_BYTES = 2048 * 256 * 256 * 6 + 4096;
const MIN_TEMP_FREE_BYTES = 64 * 1024 * 1024;
/** Transient output safety limit, separate from the selected tile-cache quota. */
export function assertNeutralOutputBudget(written: number, incoming: number, freeBytes: number): void {
  if (written + incoming > MAX_PPM_BYTES) throw new Error('neutral PPM exceeds transient byte budget');
  if (freeBytes - incoming < MIN_TEMP_FREE_BYTES) throw new Error('insufficient transient RAW disk space');
}
function roundEven(value: number): number {
  const floor = Math.floor(value); const fraction = value - floor;
  return fraction > 0.5 || (fraction === 0.5 && (floor & 1)) ? floor + 1 : floor;
}
/** IEEE754 binary16 round-to-nearest-even for normalized nonnegative PPM samples. */
function half(value: number): number {
  if (value < 2 ** -14) return roundEven(value * 2 ** 24);
  const exponent = Math.floor(Math.log2(value));
  return ((exponent + 15) << 10) + roundEven((value / 2 ** exponent - 1) * 1024);
}
function header(fd: number): { width: number; height: number; offset: number } {
  const bytes = Buffer.alloc(4096);
  const read = fs.readSync(fd, bytes, 0, bytes.length, 0);
  const tokens: string[] = [];
  let cursor = 0;
  while (tokens.length < 4 && cursor < read) {
    while (cursor < read && /\s/.test(String.fromCharCode(bytes[cursor]))) cursor++;
    if (bytes[cursor] === 35) {
      while (cursor < read && bytes[cursor] !== 10) cursor++;
      continue;
    }
    const start = cursor;
    while (cursor < read && !/\s/.test(String.fromCharCode(bytes[cursor]))) cursor++;
    if (cursor === start || cursor === read) throw new Error('invalid bounded PPM header');
    tokens.push(bytes.toString('ascii', start, cursor));
  }
  if (tokens.length !== 4 || tokens[0] !== 'P6' || tokens[3] !== '65535') throw new Error('expected linear 16-bit P6 output');
  if (bytes[cursor] === 13 && bytes[cursor + 1] === 10) cursor += 2;
  else cursor++;
  const width = Number(tokens[1]); const height = Number(tokens[2]);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 32768 || height > 32768 ||
      Math.ceil(width / 256) * Math.ceil(height / 256) > 2048 || fs.fstatSync(fd).size !== cursor + width * height * 6)
    throw new Error('linear PPM exceeds RAW dimension/byte budget');
  return { width, height, offset: cursor };
}
function readRow(fd: number, row: Buffer, offset: number): void {
  if (fs.readSync(fd, row, 0, row.length, offset) !== row.length) throw new Error('truncated linear PPM');
}
function display(value: number): number {
  const v = Math.max(0, Math.min(1, value));
  return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
}
export function installNeutralDecode(port: Port): void {
  let child: ChildProcess | undefined;
  let active = false;
  let aborted = false;
  let ack: { requestId: string; tileId: string; resolve: () => void; reject: (error: Error) => void } | undefined;
  const cancel = (): void => {
    aborted = true;
    child?.kill();
    ack?.reject(new Error('RAW decode cancelled'));
    ack = undefined;
  };
  process.on('exit', () => child?.kill());
  port.on('message', (event) => {
    const m = event.data;
    if (m?.type === 'neutral-tile-ack' && ack && ack.requestId === m.requestId && ack.tileId === m.tileId) {
      const done = ack.resolve; ack = undefined; done();
    } else if (m?.type === 'cancel-neutral') cancel();
    else if (m?.type === 'decode-neutral' && !active) {
      active = true; aborted = false;
      void decode(m as NeutralRequest).catch((error) => {
        const failure = rawDevelopFailure(aborted ? new Error('RAW decode cancelled') : error, 'cache');
        port.postMessage({ type: 'neutral-error', requestId: m.requestId, error: failure.error });
      }).finally(() => { active = false; child = undefined; });
    }
  });
  async function decode(req: NeutralRequest): Promise<void> {
    const check = (): void => { if (aborted) throw new Error('RAW decode cancelled'); };
    const ppm = path.join(req.workDir, 'linear.ppm');
    // Main created this private, derived-only directory. Source is read directly;
    // -Z - pipes derived output through our byte/free-space guard. This transient
    // PPM is not covered by Task 3's tile-cache quota and is never committed.
    const exe = path.join(req.librawDir, process.platform === 'win32' ? 'dcraw_emu.exe' : 'dcraw_emu');
    try { fs.accessSync(req.rawPath, fs.constants.R_OK); }
    catch (error) { throw new RawDevelopError(rawDevelopFailure(error, 'source').error.code); }
    // Deliberate ownership: -w bakes camera WB once (+ documented LibRaw fallback),
    // +M/-o 8 bakes its embedded-or-built-in camera matrix into Rec.2020/D65 once.
    // -4 is linear 16-bit; -W/-b 1 prevent auto exposure; -H 1 disables highlight
    // reconstruction. No OEM appearance profile, tone curve or ACES is applied.
    port.postMessage({ type: 'progress', requestId: req.requestId, phase: 'demosaic', ratio: 0.05 });
    const space = (): number => { const disk = fs.statfsSync(req.workDir); return disk.bavail * disk.bsize; };
    assertNeutralOutputBudget(0, 0, space());
    const outputFd = fs.openSync(ppm, 'wx', 0o600);
    // Resolved after the output file exists so a throw above cannot leave a staged copy behind.
    // The source argument may be a bare file name resolved against `source.cwd`: LibRaw opens
    // paths through the ANSI codepage, so a non-ASCII path is unreachable for it (see ansiSourcePath).
    const source = resolveDecodeSource(req.rawPath, req.workDir);
    const args = ['-w', '-W', '-4', '+M', '-o', '8', '-b', '1', '-H', '1', '-q', req.quality === 'high' ? '3' : '2', '-Z', '-', source.argument];
    try {
      await new Promise<void>((resolve, reject) => {
        let written = 0;
        let failure: Error | undefined;
        child = spawn(exe, args, { cwd: source.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        child.stdout?.on('data', (bytes: Buffer) => {
          if (failure) return;
          try {
            check();
            assertNeutralOutputBudget(written, bytes.length, space());
            let offset = 0;
            while (offset < bytes.length) offset += fs.writeSync(outputFd, bytes, offset, bytes.length - offset);
            written += bytes.length;
          } catch (error) { failure = error as Error; child?.kill(); }
        });
        // Do not forward source paths or retain arbitrary decoder stderr.
        child.stderr?.resume();
        child.on('error', error => reject(new RawDevelopError(rawDevelopFailure(error, 'libraw').error.code)));
        // close follows stdout drain, so no callback writes after fd cleanup.
        child.on('close', (code) => failure ? reject(failure) : code === 0 ? resolve() : reject(new Error('LibRaw failed')));
      });
    } finally { fs.closeSync(outputFd); source.dispose(); }
    check();
    const fd = fs.openSync(ppm, 'r');
    try {
      const h = header(fd);
      const crop = rawFrameCrop(h.width, h.height, req.frame) ?? { x: 0, y: 0, w: h.width, h: h.height };
      const width = crop.w; const height = crop.h;
      for (let y = 0; y * 256 < height; y++) {
        for (let x = 0; x * 256 < width; x++) {
          check();
          const tw = Math.min(256, width - x * 256); const th = Math.min(256, height - y * 256);
          const bytes = Buffer.alloc(tw * th * 6); const row = Buffer.alloc(tw * 6);
          for (let dy = 0; dy < th; dy++) {
            readRow(fd, row, h.offset + ((crop.y + y * 256 + dy) * h.width + crop.x + x * 256) * 6);
            for (let i = 0; i < row.length; i += 2) bytes.writeUInt16LE(half(row.readUInt16BE(i) / 65535), dy * row.length + i);
          }
          const tile = { id: `tile_${x}_${y}`, x, y, width: tw, height: th, byteLength: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex') };
          const payload = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
          await new Promise<void>((resolve, reject) => {
            ack = { requestId: req.requestId, tileId: tile.id, resolve, reject };
            port.postMessage({ type: 'neutral-tile', requestId: req.requestId, tile, bytes: payload }, [payload]);
          });
        }
        port.postMessage({ type: 'progress', requestId: req.requestId, phase: 'tiles', ratio: 0.1 + 0.8 * Math.min(height, (y + 1) * 256) / height });
      }
      check();
      const scale = Math.min(1, 512 / Math.max(width, height));
      const pw = Math.max(1, Math.floor(width * scale)); const ph = Math.max(1, Math.floor(height * scale));
      const preview = Buffer.alloc(pw * ph * 3); const row = Buffer.alloc(width * 6);
      for (let py = 0; py < ph; py++) {
        readRow(fd, row, h.offset + ((crop.y + Math.floor(py * height / ph)) * h.width + crop.x) * 6);
        for (let px = 0; px < pw; px++) {
          const i = Math.floor(px * width / pw) * 6; const o = (py * pw + px) * 3;
          const r = row.readUInt16BE(i) / 65535; const g = row.readUInt16BE(i + 2) / 65535; const b = row.readUInt16BE(i + 4) / 65535;
          // Linear BT.2020/D65 -> linear sRGB/D65, then display quantization only.
          preview[o] = display(1.660491 * r - 0.587641 * g - 0.07285 * b);
          preview[o + 1] = display(-0.12455 * r + 1.1329 * g - 0.008349 * b);
          preview[o + 2] = display(-0.018151 * r - 0.100579 * g + 1.11873 * b);
        }
      }
      const encoded = await encodePng8(preview, pw, ph);
      check();
      const png = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer;
      port.postMessage({ type: 'neutral-result', requestId: req.requestId, width, height,
        preview: { png, width: pw, height: ph }, decode: RAW_NEUTRAL_DECODE }, [png]);
    } finally { fs.closeSync(fd); fs.rmSync(ppm, { force: true }); }
  }
}
