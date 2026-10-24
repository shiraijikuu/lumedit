// RAW 全分辨率 demosaic 进程（Electron utilityProcess，独立 OS 进程）。
// dcraw_emu（LibRaw）CPU 解拜耳 → 16bit 线性 PPM → 机身标准画幅裁剪 →
// 亮度直方图定曝光增益 → 整数 LUT（ACES + sRGB）逐像素查表 → 8bit RGB。
//
// 88MB 级 PPM、对齐缓冲与 4400 万像素计算全部在本独立进程：不阻塞 Electron 主进程与渲染层 UI，
// 进程结束（kill / exit）后这些内存由 OS 一次性回收，不会累积、不会拖爆主程序。
//
// 主进程经消息驱动：decode（含 quality fast/high、可选 frame）→ progress* → result。
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { encodePng8 } from './pngEncode';
import { installNeutralDecode } from './neutralDecode';
import { rawFrameCrop, type RawFrameRequest } from '../../src/core/image/rawFrame';

// 与 aiWorker 一致：用最小结构声明 parentPort，不 import electron。
interface ParentPort {
  postMessage(message: unknown, transfer?: Array<ArrayBuffer | MessagePort>): void;
  on(event: 'message', listener: (ev: { data: unknown }) => void): void;
}
const maybePort = (process as unknown as { parentPort?: ParentPort }).parentPort;
if (!maybePort) throw new Error('rawWorker 必须在 utilityProcess 子进程内运行');
const port: ParentPort = maybePort;
installNeutralDecode(port);

// PNG 编码实现见 ./pngEncode.ts（Node 内置 zlib，零原生依赖，两档通用）。

type Quality = 'fast' | 'high';
interface DecodeReq {
  type: 'decode';
  requestId: string;
  rawPath: string;
  librawDir: string;
  quality: Quality;
  /** 目标机身标准画幅（渲染层由预览解码得到）；缺省则不裁剪 */
  frame?: RawFrameRequest | null;
}

// ---------------- 曝光锚点（实测标定） ----------------
// 把线性原始亮度的 p99.9 锚到 ACES 0.91。
// 实测（9 张 A7C II 真实 ARW，以机身内嵌 JPEG 亮度为参照，裁剪到标准画幅后统计）：
//   本策略   亮度比均值 0.997 ± 0.009、死黑 4.3%、最亮 245
//   原策略   亮度比均值 0.732 ± 0.031、死黑 10.4%、最亮 231（min(p99.99→0.80, 非零中位→0.50)）
// 目标值扫描 0.86~0.96 中 0.91 的「|亮度比-1| + 标准差」最小。
// 正常曝光样张的 p99.9 已落在饱和平台（≈1.0），故等效于「把原始白电平映到 ACES 0.91」的
// 固定曲线（增益 1.92×）；欠曝样张 p99.9 偏低时自动提升。
/** 原始亮度 p99.9 映射到的 ACES 值 */
const HIGHLIGHT_TARGET = 0.91;
/** 非零中位数锚到的 ACES 值：仅作提亮上限兜底（实测在样张上从不触发） */
const MID_TARGET = 0.5;
/** 自动提亮上限（+2 档）：避免把欠曝/夜景硬拉成白昼，同时限制暗部噪点放大 */
const GAIN_MAX = 4;

process.on('uncaughtException', (err) => {
  try {
    port.postMessage({ type: 'fatal', error: err?.message ?? String(err) });
  } catch {
    /* ignore */
  }
});

function aces(x: number): number {
  if (x <= 0) return 0;
  const v = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  return v >= 1 ? 1 : v;
}
function srgbEnc(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}
/** 二分求增益，使 aces(ref*g)=target */
function solveGain(ref: number, target: number): number {
  let lo = 0.001;
  let hi = 400;
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2;
    if (aces(ref * m) < target) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}

async function decode(req: DecodeReq): Promise<void> {
  const { requestId, rawPath, librawDir, quality } = req;
  const exe = path.join(librawDir, 'dcraw_emu.exe');
  const progress = (phase: string, ratio: number): void =>
    port.postMessage({ type: 'progress', requestId, phase, ratio });

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lumraw-'));
  try {
    if (!fs.existsSync(exe)) throw new Error('LibRaw 组件缺失');
    if (!fs.existsSync(rawPath)) throw new Error('RAW 文件不存在');

    const ext = path.extname(rawPath) || '.raw';
    const localName = 'input' + ext;
    progress('prepare', 0.02);
    fs.copyFileSync(rawPath, path.join(work, localName));

    // 共同参数：-w 相机白平衡、-W 不自动提亮（保护月亮等高光）、-4 16bit 线性。
    // fast（默认）：-q 2 PPG 插值，不做小波降噪 —— 质量接近 AHD、速度快很多；
    // high：-q 3 AHD 插值 + -n 120 小波降噪 —— 最慢、最高质量。
    const args =
      quality === 'high'
        ? ['-w', '-W', '-4', '-q', '3', '-n', '120', localName]
        : ['-w', '-W', '-4', '-q', '2', localName];

    progress('demosaic', 0.08);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(exe, args, { cwd: work, windowsHide: true });
      let stderr = '';
      child.stderr.on('data', (d) => {
        stderr += d;
      });
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error('LibRaw 解码失败 ' + code + ' ' + stderr.slice(0, 200)));
      });
    });

    const ppm = path.join(work, localName + '.ppm');
    if (!fs.existsSync(ppm)) throw new Error('LibRaw 未输出 PPM');
    progress('read', 0.55);

    let raw: Buffer | null = fs.readFileSync(ppm);

    // --- 解析 P6 头：逐行 indexOf，剔除 # 注释，token 扁平化（兼容 W H 同行或分行）---
    let cursor = 0;
    const tokens: string[] = [];
    let dataStart = -1;
    while (cursor < (raw as Buffer).length) {
      const nl = (raw as Buffer).indexOf(0x0a, cursor);
      const cr = (raw as Buffer).indexOf(0x0d, cursor);
      let lineEnd = nl === -1 ? cr : cr === -1 ? nl : Math.min(nl, cr);
      if (lineEnd === -1) lineEnd = (raw as Buffer).length;
      let line = (raw as Buffer).toString('ascii', cursor, lineEnd);
      const hash = line.indexOf('#');
      if (hash >= 0) line = line.slice(0, hash);
      const eff = line.trim();
      if (eff) tokens.push(...eff.split(/\s+/));
      let next = lineEnd;
      if ((raw as Buffer)[next] === 0x0d) next++;
      if ((raw as Buffer)[next] === 0x0a) next++;
      cursor = next;
      if (tokens.length >= 4) { dataStart = cursor; break; }
    }
    if (tokens.length < 4) throw new Error('PPM 头解析失败');
    if (tokens[0] !== 'P6') throw new Error('not a P6 PPM');
    let width = parseInt(tokens[1], 10);
    let height = parseInt(tokens[2], 10);
    const maxval = parseInt(tokens[3], 10);
    if (!Number.isFinite(width) || !Number.isFinite(height) || maxval < 1) throw new Error('unsupported PPM');
    progress('read', 0.62);

    const srcPx = width * height;
    const srcTotal = srcPx * 3;
    const bpp = maxval > 255 ? 2 : 1;

    // 数据起始可能为奇数（PPM 头长度不固定），Uint16 需偶数对齐 → copy 到全新对齐缓冲（仅一次）。
    const bytes = Buffer.alloc(srcTotal * bpp);
    progress('read', 0.63);
    (raw as Buffer).subarray(dataStart, dataStart + srcTotal * bpp).copy(bytes);
    progress('read', 0.65);
    // copy 完成，释放原始 PPM，把峰值压到一份。
    raw = null;

    // 机身标准画幅裁剪：解码器输出含厂商余量（如 7028×4688），比机身标准画幅（7008×4672）大。
    // 原地按行上移——目标偏移恒小于源偏移，前向 copyWithin（memmove 语义）安全，不额外占内存。
    const crop = rawFrameCrop(width, height, req.frame);
    if (crop) {
      const srcStride = width * 6;
      const dstStride = crop.w * 6;
      for (let y = 0; y < crop.h; y++) {
        const from = (y + crop.y) * srcStride + crop.x * 6;
        bytes.copyWithin(y * dstStride, from, from + dstStride);
      }
      width = crop.w;
      height = crop.h;
    }

    const px = width * height;
    const total = px * 3;

    const tick = (): Promise<void> => new Promise((res) => setTimeout(res, 0));
    await tick();
    progress('read', 0.66);

    progress('analyze', 0.7);
    const out = Buffer.alloc(total);
    await tick();

    if (maxval > 255) {
      bytes.swap16();
      const u16 = new Uint16Array(bytes.buffer, bytes.byteOffset, total);

      // 亮度直方图（步长 4 像素）：Uint32(65536)，替代此前千万级 JS number 数组 + sort（慢且吃内存）。
      const hist = new Uint32Array(65536);
      let sampled = 0;
      let nzCount = 0;
      for (let i = 0; i < px; i += 4) {
        const k = i * 3;
        let l = (u16[k] + u16[k + 1] + u16[k + 2]) / 3;
        if (l > 65535) l = 65535;
        const li = l | 0;
        hist[li]++;
        sampled++;
        if (li > 6) nzCount++;
      }
      await tick();
      progress('analyze', 0.76);
      const quantile = (q: number): number => {
        const target = sampled * q;
        let acc = 0;
        for (let v = 0; v < 65536; v++) {
          acc += hist[v];
          if (acc >= target) return v;
        }
        return 65535;
      };
      // 非零（l>6）中位数
      let nzMed = 0;
      {
        const target = nzCount / 2;
        let acc = 0;
        for (let v = 7; v < 65536; v++) {
          acc += hist[v];
          if (acc >= target) {
            nzMed = v;
            break;
          }
        }
      }
      const pMax = quantile(0.999) / 65535;
      const nzMedN = nzMed / 65535;
      // 曝光锚点：p99.9 → ACES 0.91（实测标定，见文件头注释）。
      const gHL = pMax > 1e-5 ? solveGain(pMax, HIGHLIGHT_TARGET) : 1;
      // 中灰兜底：非零中位越高越亮，据此压住过度提亮；实测在真实样张上从不触发（恒 > gHL）。
      const gMid = nzMedN > 1e-5 ? solveGain(nzMedN, MID_TARGET) : 1;
      const g = Math.min(gHL, gMid, GAIN_MAX);

      // 整数 LUT（65536 级，64KB）：ACES + sRGB 一次烘焙，逐像素查表，无需 Float32 全图（省 ~176MB）。
      const LUT = new Uint8Array(65536);
      for (let v = 0; v < 65536; v++) {
        LUT[v] = Math.round(255 * srgbEnc(aces((v / 65535) * g)));
      }
      await tick();
      progress('tonemap', 0.82);
      // 分块查表，每块后让步：flush 进度、避免长时间独占、便于后续取消。
      const CHUNK = 1_500_000;
      for (let baseI = 0; baseI < total; baseI += CHUNK) {
        const endI = Math.min(baseI + CHUNK, total);
        for (let i = baseI; i < endI; i++) out[i] = LUT[u16[i]];
        await tick();
      }
      progress('tonemap', 0.95);
    } else {
      out.set(new Uint8Array(bytes.buffer, bytes.byteOffset, total));
    }

    // 在独立进程直接编码 PNG（内置 zlib，零原生依赖，两档通用）；只回传压缩后的 PNG，
    // 渲染层无需再做 4400 万次 RGB→RGBA 循环、putImageData 与 convertToBlob（消除结果就绪时的卡顿）。
    progress('encode', 0.97);
    const png = await encodePng8(out, width, height);
    const pngAb = new ArrayBuffer(png.length);
    new Uint8Array(pngAb).set(png);
    progress('done', 1);
    port.postMessage(
      { type: 'result', requestId, ok: true, png: pngAb, width, height },
      [pngAb]
    );
  } catch (err) {
    port.postMessage({
      type: 'result',
      requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

port.on('message', (ev) => {
  const m = ev.data as DecodeReq;
  if (m && m.type === 'decode') void decode(m);
});

port.postMessage({ type: 'ready' });
