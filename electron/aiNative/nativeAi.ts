// 主进程原生 AI 推理服务（自用版）：onnxruntime-node（DirectML / WebGPU / CPU）+ sharp 全分辨率前后处理。
// 渲染进程只传「当前位图 + 操作列表」，本服务在主进程完成推理与分块，返回处理后的位图。
// 模型全部随安装包内置（resources/ai-models），经内置 manifest 解析路径，零下载。
//
// 已真机实证的模型约定（RTX3060 / onnxruntime-node 1.30）：
//  - portrait  BiRefNet-portrait fp16：dml；input_image fp32[1,3,1024,1024]（RGB/255, ImageNet），
//              output_image[1,1,1024,1024] logits→sigmoid。
//  - denoise   SCUNet color_real_psnr：webgpu（dml 在 Swin 算子上崩溃、cpu 过慢）；image fp32[1,3,H,W]
//              [0,1]，空间尺寸 pad 到 64 倍数，输出 denoised 同名。
//  - super-res Real-ESRGAN x4 fp16：dml；input fp16[1,3,H,W] [0,1]（须喂 fp16 位模式），输出 x4 clamp[0,1]，分块。
//  - inpaint   MI-GAN：dml；image uint8[1,3,H,W] 原图（不预抠）+ mask uint8[1,1,H,W]。
//              【模型极性：黑(0)=要填充的洞，白(255)=保留】与 UI 涂抹蒙版（白=用户涂抹=洞）相反，
//              喂模型前必须反相；贴回权重仍用 UI 原始白块（白=需替换位置）。result 完整图。
//  - sharpen   QuickSRNetSmall：dml；固定 image fp32[1,3,128,128] [0,1] → upscaled_image[1,3,512,512]，分块后缩回。
import { createHash } from 'node:crypto';
import fssync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import type sharpDefault from 'sharp';
import type * as OrtNamespace from 'onnxruntime-node';

type SharpFn = typeof sharpDefault;
type OrtType = typeof OrtNamespace;
// 懒加载：纯净版（basic tier，不打包 AI 模型与 onnxruntime-node/sharp）不会实例化本服务，
// 启动期绝不 require 原生依赖；只有真正执行 AI 推理时才加载，缺依赖也不影响主程序启动。
let sharp!: SharpFn;
let ort!: OrtType;
function loadNativeDeps(): void {
  if ((sharp as unknown) && (ort as unknown)) return;
  // main 以 CJS 打包且这两个包标记为 external，函数体内 require 在运行时原样保留
  const sharpMod = require('sharp') as SharpFn | { default: SharpFn };
  const ortMod = require('onnxruntime-node') as OrtType | { default: OrtType };
  sharp = typeof (sharpMod as { default?: SharpFn }).default === 'function'
    ? (sharpMod as { default: SharpFn }).default
    : (sharpMod as SharpFn);
  ort = (ortMod as { default?: OrtType }).default ?? (ortMod as OrtType);
}

export type NativeFeature =
  | 'masking'
  | 'portrait-matting'
  | 'denoise'
  | 'super-res'
  | 'inpaint'
  | 'sharpen'
  | 'depth'
  | 'subject'
  | 'face-parsing';

export interface NativeOp {
  feature: NativeFeature;
  /** 0..1 强度（portrait 为抠图边缘/整体不透明度，其余为与原图混合比例） */
  strength?: number;
  /** super-res 目标倍率：1=同尺寸清晰度增强（x4 缩回），2/4=放大（模型固定 x4，其余缩回） */
  scale?: 1 | 2 | 4;
  /** denoise 处理边长上限（导出给大值、预览给小值） */
  longEdge?: number;
  /** portrait 背景：transparent=透底 PNG / white / black / blur=背景虚化（后三者 JPEG） */
  background?: 'transparent' | 'white' | 'black' | 'blur';
  /** inpaint 涂抹蒙版（PNG/JPEG，白=要移除），与输入位图同尺寸 */
  mask?: ArrayBuffer;
  /** masking 提示点（输入位图的像素坐标，label 1=前景 0=背景），最多 6 个 */
  points?: Array<{ x: number; y: number; label: 1 | 0 }>;
}

/** face-parsing 附带的人脸几何与覆盖率信息（用于 UI 提示 + 着色器几何先验） */
export interface FaceParseInfo {
  /** 紧致人脸框，归一化 0..1（x, y, w, h，y 轴向下）；未检出时为 undefined */
  rect?: [number, number, number, number];
  /** 全幅覆盖率（0..1） */
  skin: number;
  /** 五官类（鼻/眼/眉/耳/嘴/唇）覆盖率 */
  fine: number;
  /** 脸部类（皮肤+五官）覆盖率 */
  face: number;
  /** 是否采用了"裁脸精解析"路径 */
  cropped: boolean;
  /** 人脸框的来源：yunet=检测模型，centroid=旧质心估框兜底，none=未定位 */
  detector: 'yunet' | 'centroid' | 'none';
  /** YuNet 检测置信度（0..1），detector!=='yunet' 时无意义 */
  detectScore?: number;
  /** 人脸占画幅宽度的比例（0..1），用于提示"人脸过小" */
  faceWidthRatio?: number;
  /**
   * 5 个面部关键点，归一化 0..1（x0,y0, x1,y1, ... x4,y4），y 轴向下。
   * 顺序：P0 右眼、P1 左眼、P2 鼻尖、P3 右嘴角、P4 左嘴角（左右按图像坐标）。
   * 仅在 detector==='yunet' 时提供；着色器据此把眼/唇的解剖带收窄成椭圆选区。
   */
  landmarks?: number[];
}

export interface NativeResult {
  buffer: Buffer;
  mime: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  channels: 1 | 3 | 4;
  /** masking：最佳候选的预测 IoU 置信度（0..1） */
  score?: number;
  /** face-parsing：人脸几何与覆盖率 */
  face?: FaceParseInfo;
}

export type ProgressCb = (p: { phase: 'load' | 'process' | 'tile'; feature: string; ratio: number; message?: string }) => void;

interface BundledModel {
  key: string;
  featureId: string;
  file: string;
  dataFiles?: Array<{ file: string }>;
}

const MODEL_SIZE = 1024;

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}
/** Float32 → Float16 位模式（半精度），返回 Uint16Array */
function f32ToF16Bits(src: Float32Array): Uint16Array {
  const out = new Uint16Array(src.length);
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  for (let i = 0; i < src.length; i++) {
    f32[0] = src[i];
    const x = u32[0];
    const sign = (x >>> 16) & 0x8000;
    let exp = (x >>> 23) & 0xff;
    let mant = x & 0x7fffff;
    if (exp === 0xff) {
      out[i] = sign | (mant ? 0x7e00 : 0x7c00);
      continue;
    }
    exp = exp - 127 + 15;
    if (exp >= 0x1f) {
      out[i] = sign | 0x7c00;
    } else if (exp <= 0) {
      if (exp < -10) {
        out[i] = sign;
      } else {
        mant = mant | 0x800000;
        const shift = 14 - exp;
        let h = mant >>> shift;
        // 四舍五入
        if ((mant >>> (shift - 1)) & 1) h += 1;
        out[i] = sign | h;
      }
    } else {
      let h = (exp << 10) | (mant >> 13);
      if (mant & 0x1000) {
        // round to nearest even
        if ((h & 1) === 1 || (mant & 0x1fff) > 0x1000) h += 1;
      }
      out[i] = sign | h;
    }
  }
  return out;
}
/** Float16 位模式 → Float32 */
function f16BitsToF32(src: Uint16Array): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const h = src[i];
    const sign = (h & 0x8000) << 16;
    const exp = (h >> 10) & 0x1f;
    const mant = h & 0x3ff;
    let u: number;
    if (exp === 0) {
      if (mant === 0) u = sign;
      else {
        // 次正规数
        let m = mant;
        let e = -14;
        while ((m & 0x400) === 0) {
          m <<= 1;
          e--;
        }
        m &= 0x3ff;
        u = sign | ((e + 127) << 23) | (m << 13);
      }
    } else if (exp === 0x1f) {
      u = sign | 0x7f800000 | (mant << 13);
    } else {
      u = sign | ((exp - 15 + 127) << 23) | (mant << 13);
    }
    out[i] = new Float32Array(new Uint32Array([u]).buffer)[0];
  }
  return out;
}

/** packed RGB/RGBA(HWC) → planar NCHW Float32，[0,1] */
function packedToPlanarF32(packed: Buffer, H: number, W: number, ch: number, mean?: number[], std?: number[]): Float32Array {
  const n = H * W;
  const out = new Float32Array(3 * n);
  for (let p = 0; p < n; p++) {
    for (let c = 0; c < 3; c++) {
      let v = packed[p * ch + c] / 255;
      if (mean && std) v = (v - mean[c]) / std[c];
      out[c * n + p] = v;
    }
  }
  return out;
}

// ---------------- 生成式移除几何纯函数（可 node 冒烟，不依赖 ort/sharp） ----------------
/** 二值蒙版（>127 为真）。8 邻域连通域标注（栈泛洪，避免大区域递归爆栈），返回标签与每域 bbox/面积。 */
export interface MaskComponents {
  labels: Int32Array;
  count: number;
  /** 每个标签（1..count）的 [minX,minY,maxX,maxY] */
  boxes: Int32Array[];
  areas: number[];
}
function labelComponents(bin: Uint8Array, W: number, H: number): MaskComponents {
  const labels = new Int32Array(W * H);
  const boxes: Int32Array[] = [new Int32Array([0, 0, 0, 0])]; // 下标 0 占位
  const areas: number[] = [0];
  let count = 0;
  const stack: number[] = [];
  for (let i = 0; i < W * H; i++) {
    if (bin[i] <= 127 || labels[i] !== 0) continue;
    count++;
    const box = new Int32Array([W, H, -1, -1]);
    let area = 0;
    labels[i] = count;
    stack.length = 0;
    stack.push(i);
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % W;
      const y = (p / W) | 0;
      area++;
      if (x < box[0]) box[0] = x;
      if (y < box[1]) box[1] = y;
      if (x > box[2]) box[2] = x;
      if (y > box[3]) box[3] = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= W) continue;
          const q = ny * W + nx;
          if (bin[q] > 127 && labels[q] === 0) {
            labels[q] = count;
            stack.push(q);
          }
        }
      }
    }
    boxes.push(box);
    areas.push(area);
  }
  return { labels, count, boxes, areas };
}

/** 方形半径 max-filter（二值膨胀）。可分离两遍，每行/列用单调队列做滑动窗口最大值，O(n)。 */
function dilateMaskU8(mask: Uint8Array, W: number, H: number, radius: number): Uint8Array {
  if (radius <= 0) return Uint8Array.from(mask);
  const tmp = new Uint8Array(W * H);
  const out = new Uint8Array(W * H);
  const r = radius;
  // 水平：输出列 x 的窗口为 [x-r, x+r]（边界截断）
  for (let y = 0; y < H; y++) {
    const row = y * W;
    const dq: number[] = [];
    for (let x = 0; x < W; x++) {
      const v = mask[row + x];
      while (dq.length && mask[row + dq[dq.length - 1]] <= v) dq.pop();
      dq.push(x);
      while (dq[0] < x - 2 * r) dq.shift();
      if (x >= r) tmp[row + (x - r)] = mask[row + dq[0]];
    }
    for (let x = W - r; x < W; x++) {
      if (x < 0) continue;
      while (dq[0] < x - r) dq.shift();
      tmp[row + x] = mask[row + dq[0]];
    }
  }
  // 垂直：输出行 y 的窗口为 [y-r, y+r]
  for (let x = 0; x < W; x++) {
    const dq: number[] = [];
    for (let y = 0; y < H; y++) {
      const v = tmp[y * W + x];
      while (dq.length && tmp[dq[dq.length - 1] * W + x] <= v) dq.pop();
      dq.push(y);
      while (dq[0] < y - 2 * r) dq.shift();
      if (y >= r) out[(y - r) * W + x] = tmp[dq[0] * W + x];
    }
    for (let y = H - r; y < H; y++) {
      if (y < 0) continue;
      while (dq[0] < y - r) dq.shift();
      out[y * W + x] = tmp[dq[0] * W + x];
    }
  }
  return out;
}

/** 可分离高斯模糊（用于蒙版软羽化），返回 0..255。 */
function gaussianBlurMaskU8(mask: Uint8Array, W: number, H: number, sigma: number): Uint8Array {
  if (sigma <= 0.1) return Uint8Array.from(mask);
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(r * 2 + 1);
  let ksum = 0;
  for (let i = -r; i <= r; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    k[i + r] = v;
    ksum += v;
  }
  for (let i = 0; i < k.length; i++) k[i] /= ksum;
  const tmp = new Float32Array(W * H);
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) {
        const xx = Math.min(W - 1, Math.max(0, x + i));
        acc += mask[row + xx] * k[i + r];
      }
      tmp[row + x] = acc;
    }
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) {
        const yy = Math.min(H - 1, Math.max(0, y + i));
        acc += tmp[yy * W + x] * k[i + r];
      }
      out[y * W + x] = Math.round(Math.min(255, Math.max(0, acc)));
    }
  }
  return out;
}

export class NativeAiService {
  private readonly bundledDir: string;
  private readonly models = new Map<string, BundledModel>();
  private readonly sessions = new Map<string, OrtNamespace.InferenceSession>();
  private readonly epCache = new Map<string, string>();
  private abort = false;
  /** 选定的 DML 适配器序号（benchmarkDmlDevices 测速后写入；多显卡机器 deviceId:0 常是虚拟显示器/核显） */
  private dmlDevice = 0;

  /** 由 worker/主进程在基准测速后写入；设备变更会释放旧会话以便在新适配器重建 */
  setDmlDevice(deviceId: number): void {
    if (!Number.isInteger(deviceId) || deviceId < 0 || deviceId === this.dmlDevice) return;
    this.dmlDevice = deviceId;
    this.releaseAllSessions();
  }

  getDmlDevice(): number {
    return this.dmlDevice;
  }

  /** 判断是否为显存不足 / GPU 设备丢失类错误（值得释放会话后重建并重试一次） */
  private static isDeviceOrOomError(err: unknown): boolean {
    const msg = (err as Error)?.message ?? String(err);
    return /out of memory|\boom\b|device (was )?removed|device lost|gpu instance|d3d|adapter|allocat/i.test(msg);
  }

  constructor(bundledDir: string) {
    loadNativeDeps(); // 仅在真正实例化（使用 AI）时加载 onnxruntime-node / sharp
    this.bundledDir = bundledDir;
    const manifestPath = path.join(bundledDir, 'manifest.json');
    if (fssync.existsSync(manifestPath)) {
      const man = JSON.parse(fssync.readFileSync(manifestPath, 'utf-8')) as { models?: BundledModel[] };
      for (const m of man.models ?? []) this.models.set(m.featureId, m);
    }
  }

  abortRunning(): void {
    this.abort = true;
  }
  private checkAbort(): void {
    if (this.abort) {
      this.abort = false;
      throw new Error('AI_OP_CANCELLED');
    }
  }

  private modelPath(feature: string): string {
    const m = this.models.get(feature);
    if (!m) throw new Error(`内置模型未找到：${feature}（manifest 缺失）`);
    const fp = path.join(this.bundledDir, m.file);
    if (!fssync.existsSync(fp)) throw new Error(`内置模型文件缺失：${m.file}`);
    return fp;
  }

  /**
   * 启动基准：枚举 DML 适配器 0..maxDevice，用最小的 QuickSRNet 各跑一次计时，
   * 选最快的物理 GPU。多显卡/带虚拟显示器的机器（如 GameViewer/Parsec 虚拟显卡常占 deviceId:0、
   * 显存为 0）上，写死 deviceId:0 会让 BiRefNet 从 ~1s 退化到 40~76s。结果由调用方缓存。
   * 返回选中的 deviceId 与各设备计时（-1=不可用）。
   */
  /**
   * 启动基准：枚举 DML 适配器 0..maxDevice，用最小的 QuickSRNet 各跑一次计时，选最快的物理 GPU。
   * 关键：每张卡在「独立子进程」里探测，主端超时即 taskkill 强杀进程树。虚拟显示器（VRAM 0，
   * GameViewer/Parsec 等）在 DML 下常回退软件渲染并在原生线程里永久阻塞——同进程 setTimeout 不触发、
   * worker_threads.terminate() 也无法中断卡死的原生调用；只有杀掉独立进程才能彻底隔离坏卡。结果缓存。
   */
  async benchmarkDmlDevices(maxDevice = 3): Promise<{
    deviceId: number;
    timings: Record<number, number>;
    errors?: Record<number, string>;
  }> {
    // 选卡负载必须能暴露「虚拟显示器/软件回退卡」：真机实测 QuickSRNet 128²、MI-GAN 512² 在坏卡与独显上
    // 都只有数毫秒~百毫秒（DML 把小算子路由到同一物理 GPU），无法区分；唯独 BiRefNet-1024 fp16 差距悬殊——
    // RTX3060 约 7s，GameViewer 虚拟卡（VRAM0）约 75s 且 SCUNet 直接崩溃。故用 BiRefNet 1024² 做探针。
    const fp = this.modelPath('portrait-matting');
    // 打包后 onnxruntime-node 经 asarUnpack 解到 app.asar.unpacked；探针以【纯 Node 子进程】运行
    // （spawn 的是 Electron exe，靠 ELECTRON_RUN_AS_NODE=1 才会执行普通 .cjs），而纯 Node 读不了 app.asar，
    // 必须把入口改写为 unpacked 真实路径。dev / 系统 node 下不含 app.asar，replace 无副作用。
    let ortEntry = require.resolve('onnxruntime-node');
    ortEntry = ortEntry.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
    // 定位原生运行时 bin 目录（含 onnxruntime.dll / DirectML.dll / .node），前置到子进程 PATH 保证依赖可加载
    let ortBinDir = '';
    {
      let dir = path.dirname(ortEntry);
      for (let i = 0; i < 7 && dir; i++) {
        const binRoot = path.join(dir, 'bin');
        if (fssync.existsSync(binRoot)) {
          const walk = (d: string): string | null => {
            for (const e of fssync.readdirSync(d, { withFileTypes: true })) {
              const cp = path.join(d, e.name);
              if (e.isDirectory()) {
                if (fssync.readdirSync(cp).some((f) => /\.node$|\.dll$/i.test(f))) return cp;
                const hit = walk(cp);
                if (hit) return hit;
              }
            }
            return null;
          };
          const hit = walk(binRoot);
          if (hit) {
            ortBinDir = hit;
            break;
          }
        }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    }
    // 独立进程探针：参数走环境变量，stdout 输出一行 JSON
    const probePath = path.join(os.tmpdir(), 'lumedit-dml-bench.cjs');
    fssync.writeFileSync(
      probePath,
      `const ort = require(process.env.LB_ORT);
(async () => {
  const S = 1024, n = S * S;
  const sess = await ort.InferenceSession.create(process.env.LB_MODEL, {
    executionProviders: [{ name: 'dml', deviceId: Number(process.env.LB_DEVICE) }],
    graphOptimizationLevel: 'all',
  });
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  const plan = new Float32Array(3 * n);
  for (let p = 0; p < n; p++) for (let c = 0; c < 3; c++) plan[c * n + p] = (0.5 - mean[c]) / std[c];
  const feed = { input_image: new ort.Tensor('float32', plan, [1, 3, S, S]) };
  const t0 = Date.now();
  await sess.run(feed); // 单次推理（含首次内核编译），坏卡 ~75s 与独显 ~7s 的差距在此拉开
  const ms = Date.now() - t0;
  try { await sess.release?.(); } catch (e) {}
  process.stdout.write(JSON.stringify({ ms }));
  process.exit(0);
})().catch((e) => { process.stdout.write(JSON.stringify({ error: String((e && e.message) || e) })); process.exit(1); });
`,
      'utf-8',
    );

    // 【串行】探测，且【让慢设备自然跑完、不强杀】：
    //  - 并行时两设备同时初始化 DML 会全局竞争（D3D/内核编译器锁），把好卡也拖到超时；
    //  - 串行强杀坏卡会污染 D3D/GPU 状态，连累紧随其后的好卡。
    // BiRefNet 在虚拟卡上是「慢但正常返回」（实测单次 ~75s），不会永久挂死，故让它跑完由阈值判负、
    // 进程正常退出干净释放 GPU；120s 超时仅在极端永久挂死时兜底强杀。
    const PROBE_TIMEOUT_MS = 120000;
    // 单次 1024² 推理慢于该阈值即判坏卡（独显实测 ~7s，虚拟卡 ~75s）
    const SLOW_DEVICE_MS = 25000;
    const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
    const probeOne = (deviceId: number): Promise<{ ms: number; error?: string }> =>
      new Promise((resolve) => {
        let settled = false;
        let stdout = '';
        const finish = (ms: number, error?: string): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(error ? { ms, error } : { ms });
        };
        const child = spawn(process.execPath, [probePath], {
          env: {
            ...process.env,
            // 让打包后的 Electron 可执行以纯 Node 模式运行探针脚本（dev 下 process.execPath 也是 electron）
            ELECTRON_RUN_AS_NODE: '1',
            LB_ORT: ortEntry,
            LB_MODEL: fp,
            LB_DEVICE: String(deviceId),
            ...(ortBinDir ? { PATH: `${ortBinDir}${path.delimiter}${process.env.PATH ?? ''}` } : {}),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        const killTree = (): void => {
          try {
            if (child.pid) execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
          } catch {
            try {
              child.kill('SIGKILL');
            } catch {
              /* ignore */
            }
          }
        };
        const timer = setTimeout(() => {
          killTree(); // 坏卡：强杀进程树
          finish(-1, 'timeout');
        }, PROBE_TIMEOUT_MS);
        child.stdout?.on('data', (d: Buffer) => {
          stdout += d.toString();
        });
        child.stderr?.on('data', (d: Buffer) => {
          stderr += d.toString();
        });
        child.on('error', () => {
          killTree();
          finish(-1, 'spawn-error');
        });
        child.on('exit', (code) => {
          if (settled) return;
          let parsed: { ms?: number; error?: string } | null = null;
          try {
            parsed = stdout.trim() ? (JSON.parse(stdout.trim()) as { ms?: number; error?: string }) : null;
          } catch {
            parsed = null;
          }
          if (parsed && typeof parsed.ms === 'number') return finish(parsed.ms);
          if (parsed && parsed.error) return finish(-1, String(parsed.error).slice(-400));
          const last = stderr.trim().split(/\r?\n/).filter(Boolean).pop() || `exit-${code}`;
          finish(-1, last.slice(-400));
        });
      });

    const timings: Record<number, number> = {};
    const errors: Record<number, string> = {};
    let best = -1;
    let bestMs = Infinity;
    for (let id = 0; id <= maxDevice; id++) {
      const r = await probeOne(id);
      // 慢于阈值判为坏卡（虚拟显示器/软件回退）；BiRefNet 虚拟卡 ~75s、独显 ~7s
      const ok = r.ms >= 0 && r.ms <= SLOW_DEVICE_MS;
      timings[id] = ok ? r.ms : -1;
      if (r.error) errors[id] = r.error;
      if (ok && r.ms < bestMs) {
        bestMs = r.ms;
        best = id;
      }
      // 每个设备探测后等待 GPU 进程/显存回收，避免「后跑的设备」因前一进程尚未释放而偏慢；
      // 被强杀（极端挂死）后多等一会，让 D3D 状态恢复再探下一个
      await sleep(r.error === 'timeout' || r.error === 'spawn-error' ? 6000 : 3500);
    }
    try {
      fssync.unlinkSync(probePath);
    } catch {
      /* ignore */
    }
    if (best < 0) best = 0; // 全部不可用时退回默认（后续 CPU 兜底）
    this.setDmlDevice(best);
    return { deviceId: best, timings, errors };
  }

  /** 每个模型的执行提供方（deviceId 经基准测速选定，可用 LUMEDIT_DML_DEVICE 覆盖） */
  private epFor(feature: string): Array<string | { name: string; deviceId?: number }> {
    const dev = this.dmlDevice;
    if (feature === 'denoise') {
      // SCUNet 的 Swin 算子在 DirectML 上会在首个 tile 推理时「原生崩溃」（独立 node 进程可稳定复现：
      // 会话能创建、第一次 run 即进程被杀、无 JS 异常，try/catch 无法捕获），因此绝不能把 dml 放进
      // 回退链——EP fallback 只能捕获 create 抛错，拦不住 run 阶段的原生崩溃，会直接闪退整个应用。
      // 默认走 onnxruntime-node 内置 Dawn 的 WebGPU（自带 DXGI 适配器枚举，不经过 Chromium 显示器选择，
      // 独立 node 真机实证稳定、正向、不黑，800 边长约 9.5s）；WebGPU 不可用时才回退 CPU（慢但稳、不崩）。
      // 可用 LUMEDIT_DENOISE_EP=cpu 强制 CPU。
      return process.env.LUMEDIT_DENOISE_EP === 'cpu' ? ['cpu'] : ['webgpu', 'cpu'];
    }
    return [{ name: 'dml', deviceId: dev }, 'cpu']; // BiRefNet / RealESRGAN / MI-GAN / QuickSRNet：dml
  }

  /** 常驻会话上限：超过后淘汰最久未用的会话，把同时驻留的 DML 工作区控制在显存内 */
  private static readonly MAX_SESSIONS = 2;
  private touchSession(feature: string): void {
    const sess = this.sessions.get(feature);
    if (!sess) return;
    // Map 迭代顺序即插入顺序；删除再设使其移到最新
    this.sessions.delete(feature);
    this.sessions.set(feature, sess);
  }

  private async getSession(feature: string, onProgress?: ProgressCb): Promise<OrtNamespace.InferenceSession> {
    const cached = this.sessions.get(feature);
    if (cached) {
      this.touchSession(feature);
      return cached;
    }
    onProgress?.({ phase: 'load', feature, ratio: 0, message: '加载模型' });
    const fp = this.modelPath(feature);
    const eps = this.epFor(feature);
    let lastErr: unknown = null;
    for (const ep of eps) {
      try {
        // BiRefNet fp16 与 EfficientSAM 在 DirectML 上必须 'all' 优化级别
        // （BiRefNet 'basic' 数值崩溃、输出全背景；EfficientSAM 探针在 'all' 下 3s 正向），其余模型 'basic' 已实证
        const level: 'all' | 'basic' =
          feature === 'portrait-matting' ||
          feature === 'masking' ||
          feature === 'subject' ||
          feature === 'depth' ||
          feature === 'face-parsing'
            ? 'all'
            : 'basic';
        const opt = {
          executionProviders: typeof ep === 'string' ? [ep] : [ep],
          graphOptimizationLevel: level,
        };
        const sess = await ort.InferenceSession.create(fp, opt);
        this.sessions.set(feature, sess);
        this.epCache.set(feature, typeof ep === 'string' ? ep : ep.name);
        // LRU：超出常驻上限时释放最久未用的会话（不会是刚加入的当前会话）
        while (this.sessions.size > NativeAiService.MAX_SESSIONS) {
          const oldest = this.sessions.keys().next().value as string | undefined;
          if (oldest === undefined || oldest === feature) break;
          await this.releaseFeature(oldest);
        }
        onProgress?.({ phase: 'load', feature, ratio: 1, message: '模型就绪' });
        return sess;
      } catch (e) {
        lastErr = e;
      }
    }
    throw new Error(`模型加载失败（${feature}）：${(lastErr as Error)?.message ?? lastErr}`);
  }

  // ---------------- 公共：顺序执行一组操作 ----------------
  async processOps(input: Buffer, ops: NativeOp[], onProgress?: ProgressCb): Promise<NativeResult> {
    this.abort = false;
    // 智能蒙版输出的是 1024² 单通道灰度遮罩（不是处理后的彩色位图），必须走独立分支，
    // 不能进入下方通用彩色链（否则 channels/尺寸/mime 全部错误）。蒙版始终单独调用。
    const maskFeat =
      ops.length === 1
        ? ops[0].feature === 'masking'
          ? 'masking'
          : ops[0].feature === 'depth'
            ? 'depth'
            : ops[0].feature === 'subject'
              ? 'subject'
              : ops[0].feature === 'face-parsing'
                ? 'face-parsing'
                : null
        : null;
    if (maskFeat) {
      const r =
        maskFeat === 'masking'
          ? await this.runMasking(input, ops[0].points ?? [], onProgress)
          : maskFeat === 'depth'
            ? await this.runDepth(input, onProgress)
            : maskFeat === 'face-parsing'
              ? await this.runFaceParsing(input, onProgress)
              : await this.runSubject(input, onProgress);
      const faceInfo = maskFeat === 'face-parsing' ? (r as { face?: FaceParseInfo }).face : undefined;
      return {
        buffer: r.buffer,
        mime: 'image/png',
        width: MODEL_SIZE,
        height: MODEL_SIZE,
        channels: 1,
        score: r.score,
        face: faceInfo,
      };
    }
    {
      let cur = input;
      let info = await sharp(cur).metadata();
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        const sub: ProgressCb = (p) =>
          onProgress?.({ ...p, ratio: (i + p.ratio) / ops.length, message: p.message });
        const r = await this.runOne(cur, op, sub);
        cur = r.buffer;
        info = await sharp(cur).metadata();
        this.checkAbort();
        // 会话常驻（LRU 淘汰），不在每个功能后释放：反复使用同一功能时免去重新加载与 DML 内核重编译
      }
      const meta = await sharp(cur).metadata();
      return {
        buffer: cur,
        mime: (ops.some((o) => o.feature === 'portrait-matting' && (o.background ?? 'transparent') === 'transparent')
          ? 'image/png'
          : meta.format === 'png'
            ? 'image/png'
            : 'image/jpeg') as NativeResult['mime'],
        width: meta.width ?? info.width ?? 0,
        height: meta.height ?? info.height ?? 0,
        channels: meta.channels === 4 ? 4 : 3,
      };
    }
    // 会话保持常驻以复用 DML 内核编译结果，显存由 getSession 的 LRU（MAX_SESSIONS）与 dispose 管理
  }

  private async runOne(input: Buffer, op: NativeOp, onProgress?: ProgressCb): Promise<{ buffer: Buffer }> {
    const strength = op.strength ?? 1;
    switch (op.feature) {
      case 'portrait-matting':
        return this.runPortrait(input, strength, op.background ?? 'transparent', onProgress);
      case 'denoise':
        return this.runDenoise(input, strength, op.longEdge ?? 2048, onProgress);
      case 'super-res':
        // 导出 2x/4x 时限输入长边 2048（模型固定 x4 → 输出长边 ≤8192），控内存/耗时
        return this.runSuperRes(input, op.scale ?? 2, op.strength ?? 1, onProgress, op.longEdge);
      case 'inpaint':
        return this.runInpaint(input, op.mask, strength, onProgress);
      case 'sharpen':
        return this.runSharpen(input, strength, onProgress, op.longEdge);
      case 'masking':
        // 正常由 processOps 单 op 分支拦截（需回传 score）；此处仅为防御性兜底
        return this.runMasking(input, op.points ?? [], onProgress);
      case 'depth':
        return this.runDepth(input, onProgress);
      case 'subject':
        return this.runSubject(input, onProgress);
      case 'face-parsing':
        return this.runFaceParsing(input, onProgress);
      default:
        throw new Error('未知 AI 操作：' + String((op as { feature?: string }).feature));
    }
  }

  private async decodeRGB(input: Buffer, longEdge?: number): Promise<{ data: Buffer; width: number; height: number }> {
    let img = sharp(input).rotate(); // 渲染传入已校正，rotate() 无 EXIF 时不变，兜底
    const meta = await img.metadata();
    let w = meta.width!;
    let h = meta.height!;
    if (longEdge && Math.max(w, h) > longEdge) {
      const k = longEdge / Math.max(w, h);
      w = Math.round(w * k);
      h = Math.round(h * k);
      img = img.resize(w, h, { fit: 'fill' });
    }
    const { data, info } = await img.removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  }

  // ---------------- 智能蒙版（EfficientSAM-Ti，点提示分割，输出 1024² 灰度遮罩） ----------------
  private async runMasking(
    input: Buffer,
    points: Array<{ x: number; y: number; label: 1 | 0 }>,
    onProgress?: ProgressCb
  ): Promise<{ buffer: Buffer; score: number }> {
    const sess = await this.getSession('masking', onProgress);
    const meta = await sharp(input).rotate().metadata();
    const W = meta.width!;
    const H = meta.height!;
    // 拉伸到 1024（遮罩由渲染层缩回位图尺寸，fill 拉伸不影响点选映射）
    const small = await sharp(input)
      .rotate()
      .removeAlpha()
      .resize(MODEL_SIZE, MODEL_SIZE, { fit: 'fill' })
      .raw()
      .toBuffer();
    // EfficientSAM 直接吃 RGB/255，【不做 ImageNet 归一化】（DML 探针实证）
    const plane0 = MODEL_SIZE * MODEL_SIZE;
    const chw = new Float32Array(3 * plane0);
    for (let p = 0; p < plane0; p++) {
      chw[p] = small[p * 3] / 255;
      chw[plane0 + p] = small[p * 3 + 1] / 255;
      chw[2 * plane0 + p] = small[p * 3 + 2] / 255;
    }
    // 点提示：最多 6 个，模型空间像素坐标（输入位图像素坐标 ×1024/W、×1024/H）；
    // 不足补 (0,0) 且 label=-1（忽略）；一个点都没有时在中心放前景点。
    const coords = new Float32Array(6 * 2);
    const labels = new Float32Array(6);
    const n = Math.min(6, points.length);
    for (let i = 0; i < 6; i++) {
      if (i < n) {
        coords[i * 2] = (points[i].x / W) * MODEL_SIZE;
        coords[i * 2 + 1] = (points[i].y / H) * MODEL_SIZE;
        labels[i] = points[i].label;
      } else if (points.length === 0 && i === 0) {
        coords[0] = MODEL_SIZE / 2;
        coords[1] = MODEL_SIZE / 2;
        labels[0] = 1;
      } else {
        coords[i * 2] = 0;
        coords[i * 2 + 1] = 0;
        labels[i] = -1;
      }
    }
    onProgress?.({ phase: 'process', feature: 'masking', ratio: 0.3 });
    const feed = {
      batched_images: new ort.Tensor('float32', chw, [1, 3, MODEL_SIZE, MODEL_SIZE]),
      batched_point_coords: new ort.Tensor('float32', coords, [1, 1, 6, 2]),
      batched_point_labels: new ort.Tensor('float32', labels, [1, 1, 6]),
    };
    const out = await sess.run(feed);
    this.checkAbort();
    onProgress?.({ phase: 'process', feature: 'masking', ratio: 0.85 });
    // output_masks[1,1,3,1024,1024]：3 个候选，选 iou_predictions 最大者，逐像素 sigmoid 得软边缘遮罩
    const iou = out.iou_predictions ? Float32Array.from(out.iou_predictions.data as Float32Array) : null;
    const masks = out.output_masks.data as Float32Array;
    let best = 0;
    let bestIou = -Infinity;
    if (iou) {
      for (let c = 0; c < 3; c++) {
        if (iou[c] > bestIou) {
          bestIou = iou[c];
          best = c;
        }
      }
    }
    const maskU8 = Buffer.alloc(plane0);
    for (let i = 0; i < plane0; i++) {
      maskU8[i] = Math.round(sigmoid(masks[best * plane0 + i]) * 255);
    }
    const buffer = await sharp(maskU8, { raw: { width: MODEL_SIZE, height: MODEL_SIZE, channels: 1 } })
      .greyscale()
      .png()
      .toBuffer();
    return { buffer, score: Number.isFinite(bestIou) ? bestIou : 0 };
  }

  // ---------------- 深度蒙版（Depth Anything V2 Small，输出 1024² 灰度，近景=白） ----------------
  private async runDepth(input: Buffer, onProgress?: ProgressCb): Promise<{ buffer: Buffer; score: number }> {
    const DS = 518;
    const sess = await this.getSession('depth', onProgress);
    const small = await sharp(input).rotate().removeAlpha().resize(DS, DS, { fit: 'fill' }).raw().toBuffer();
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    const tensor = packedToPlanarF32(small, DS, DS, 3, mean, std);
    onProgress?.({ phase: 'process', feature: 'depth', ratio: 0.3 });
    const out = await sess.run({ pixel_values: new ort.Tensor('float32', tensor, [1, 3, DS, DS]) });
    this.checkAbort();
    const depth = out.predicted_depth.data as Float32Array;
    const cnt = depth.length;
    const sorted = Float32Array.from(depth).sort();
    const lo = sorted[Math.floor(cnt * 0.02)];
    const hi = sorted[Math.floor(cnt * 0.98)];
    const dSmall = Buffer.alloc(cnt);
    for (let i = 0; i < cnt; i++) {
      const t = (depth[i] - lo) / Math.max(1e-6, hi - lo);
      dSmall[i] = Math.round(clamp01(t) * 255);
    }
    const side = Math.round(Math.sqrt(cnt));
    const buffer = await sharp(dSmall, { raw: { width: side, height: side, channels: 1 } })
      .greyscale()
      .resize(MODEL_SIZE, MODEL_SIZE, { fit: 'fill' })
      .png()
      .toBuffer();
    return { buffer, score: 1 };
  }

  // ---------------- 主体蒙版（BiRefNet-lite，通用显著主体，输出 1024² alpha） ----------------
  private async runSubject(input: Buffer, onProgress?: ProgressCb): Promise<{ buffer: Buffer; score: number }> {
    const sess = await this.getSession('subject', onProgress);
    const small = await sharp(input).rotate().removeAlpha().resize(MODEL_SIZE, MODEL_SIZE, { fit: 'fill' }).raw().toBuffer();
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    const tensor = packedToPlanarF32(small, MODEL_SIZE, MODEL_SIZE, 3, mean, std);
    onProgress?.({ phase: 'process', feature: 'subject', ratio: 0.3 });
    const out = await sess.run({ input_image: new ort.Tensor('float32', tensor, [1, 3, MODEL_SIZE, MODEL_SIZE]) });
    this.checkAbort();
    const rawOut = out.output_image.data as Float32Array | Uint16Array;
    const is16 = out.output_image.type === 'float16' || rawOut instanceof Uint16Array;
    const logit = is16 ? f16BitsToF32(rawOut as Uint16Array) : (rawOut as Float32Array);
    const maskU8 = Buffer.alloc(MODEL_SIZE * MODEL_SIZE);
    let sum = 0;
    for (let i = 0; i < logit.length; i++) {
      const a = sigmoid(logit[i]);
      maskU8[i] = Math.round(a * 255);
      sum += a;
    }
    const buffer = await sharp(maskU8, { raw: { width: MODEL_SIZE, height: MODEL_SIZE, channels: 1 } })
      .greyscale()
      .png()
      .toBuffer();
    return { buffer, score: sum / logit.length };
  }

  // ---------------- 人脸解析（Segformer face parsing，输出 1024² label map 0~18） ----------------
  // 两段式：整帧粗解析 → 用 face-ish 质心估人脸框 → 裁脸精解析 → 贴回全幅。
  //
  // 为什么必须两段：Segformer 解码器是 1/4 分辨率，512 输入只能得到 128² 标签图。
  // 实拍人像（半身/全身）人脸往往只占画面 1/10，映射到 128² 后五官不足 1 个标签像素，
  // 实测 8 张漫展人像上「眉」类恒为 0.00%、「唇」类 0~0.16% —— 对应滑块数学上恒等于零。
  // 裁到人脸后同一张图皮肤覆盖 0.39%→4.40%、五官 0.00%→2.24%。
  private static readonly FACE_DS = 512;
  private static readonly FACE_MEAN = [0.485, 0.456, 0.406];
  private static readonly FACE_STD = [0.229, 0.224, 0.225];
  /** 用于定位人脸的区域类（不含 hair/hat/cloth，避免头发衣服把框拉爆） */
  private static readonly FACE_LOCATE_LABELS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 16, 17]);

  // ---- YuNet 人脸检测（face-detect）----
  // 模型输入固定 640²，不支持动态尺寸（传 1024 会报 "index: 2 Got: 1024 Expected: 640"）。
  // 预处理必须复刻 OpenCV：BGR 通道序、0~255 原始值【不做归一化】、先等比缩放再贴着【左上角】补零（不居中）。
  private static readonly DET_SIZE = 640;
  /** 置信度阈值。实测 0.2~0.5 之间检出率完全一致（主体脸置信度远高于此），取 0.5 保持高精度 */
  private static readonly DET_THRESH = 0.5;
  /** 裁脸外扩系数：框边长 = max(bw,bh) × PAD。实测 1.4/1.5/1.6/1.9/2.6 五档，
   *  越小五官标签越充足（眉覆盖 7/8 vs 5/8），1.5 兼顾"五官分辨率"与"头发/下巴不被切" */
  private static readonly DET_PAD = 1.5;

  /**
   * 解码 YuNet 输出 → 候选框 + 5 关键点，再 NMS。
   * 输出已是 sigmoid 后的概率，score = sqrt(cls × obj)；bbox 为 (cx偏移, cy偏移, log w, log h)，
   * kps 为 5 个点的 (x偏移, y偏移)，两者都按 (anchor + 偏移) × stride 还原。
   * 逐项对照 OpenCV modules/objdetect/src/face_detect.cpp 的 postProcess。
   *
   * 关键点顺序（实测 9 张真实人像确认，框内归一化 y）：
   *   P0 右眼(y≈0.35) P1 左眼(y≈0.38) P2 鼻尖(y≈0.57) P3 右嘴角(y≈0.75) P4 左嘴角(y≈0.75)
   * 与 OpenCV 文档一致；「右/左」按图像坐标（右眼在图像左侧）。
   */
  private static decodeYuNet(
    out: Record<string, { data: Float32Array }>,
    S: number,
    thresh: number
  ): Array<{ x: number; y: number; w: number; h: number; s: number; kps: number[] }> {
    const cands: Array<{ x: number; y: number; w: number; h: number; s: number; kps: number[] }> = [];
    for (const st of [8, 16, 32]) {
      const cols = Math.floor(S / st);
      const rows = Math.floor(S / st);
      const cls = out[`cls_${st}`]?.data;
      const obj = out[`obj_${st}`]?.data;
      const bb = out[`bbox_${st}`]?.data;
      const kp = out[`kps_${st}`]?.data;
      if (!cls || !obj || !bb) continue;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const idx = r * cols + c;
          const score = Math.sqrt(clamp01(cls[idx]) * clamp01(obj[idx]));
          if (score < thresh) continue;
          const cx = (c + bb[idx * 4]) * st;
          const cy = (r + bb[idx * 4 + 1]) * st;
          const bw = Math.exp(bb[idx * 4 + 2]) * st;
          const bh = Math.exp(bb[idx * 4 + 3]) * st;
          const kps: number[] = [];
          if (kp) {
            for (let n = 0; n < 5; n++) {
              kps.push((kp[idx * 10 + 2 * n] + c) * st, (kp[idx * 10 + 2 * n + 1] + r) * st);
            }
          }
          cands.push({ x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh, s: score, kps });
        }
      }
    }
    // NMS（IoU 0.3，按 score 降序）
    cands.sort((a, b) => b.s - a.s);
    const keep: typeof cands = [];
    for (const c of cands) {
      let ok = true;
      for (const q of keep) {
        const x1 = Math.max(c.x, q.x);
        const y1 = Math.max(c.y, q.y);
        const x2 = Math.min(c.x + c.w, q.x + q.w);
        const y2 = Math.min(c.y + c.h, q.y + q.h);
        const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
        if (inter / (c.w * c.h + q.w * q.h - inter) > 0.3) { ok = false; break; }
      }
      if (ok) keep.push(c);
    }
    return keep;
  }

  /**
   * YuNet 定位人脸 → 返回最大脸的裁切框（原图像素坐标，正方形）与归一化人脸框。
   * 会话跑完立即释放：模型仅 232KB 但没必要占常驻名额（MAX_SESSIONS=2），
   * CPU 推理实测 p50 195ms、p90 313ms，加载开销可忽略。
   */
  private async detectFaceBox(
    input: Buffer,
    W: number,
    H: number
  ): Promise<{
    left: number;
    top: number;
    size: number;
    rect: [number, number, number, number];
    score: number;
    widthRatio: number;
    /** 5 关键点，归一化 0..1（x0,y0,x1,y1,...,x4,y4），顺序：右眼/左眼/鼻尖/右嘴角/左嘴角 */
    landmarks?: number[];
  } | null> {
    let sess: OrtNamespace.InferenceSession | null = null;
    try {
      sess = await ort.InferenceSession.create(this.modelPath('face-detect'), {
        executionProviders: ['cpu'],
        graphOptimizationLevel: 'basic',
      });
      const S = NativeAiService.DET_SIZE;
      const k = Math.min(S / W, S / H);
      const rw = Math.max(1, Math.round(W * k));
      const rh = Math.max(1, Math.round(H * k));
      const rgb = await sharp(input).rotate().removeAlpha().resize(rw, rh, { fit: 'fill' }).raw().toBuffer();
      // BGR、不归一化、贴左上角补零（张量初始化为 0 即完成 padding）
      const plane = S * S;
      const t = new Float32Array(plane * 3);
      for (let y = 0; y < rh; y++) {
        for (let x = 0; x < rw; x++) {
          const s = (y * rw + x) * 3;
          const d = y * S + x;
          t[d] = rgb[s + 2];
          t[plane + d] = rgb[s + 1];
          t[plane * 2 + d] = rgb[s];
        }
      }
      const out = await sess.run({ input: new ort.Tensor('float32', t, [1, 3, S, S]) }) as unknown as
        Record<string, { data: Float32Array }>;
      const faces = NativeAiService.decodeYuNet(out, S, NativeAiService.DET_THRESH);
      if (!faces.length) return null;
      const best = faces.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a));
      // 映射回原图坐标（缩放系数 k，无偏移——左上角对齐）
      const bx = best.x / k;
      const by = best.y / k;
      const bw = best.w / k;
      const bh = best.h / k;
      const cx = bx + bw / 2;
      const cy = by + bh / 2;
      const size = Math.round(Math.min(Math.max(bw, bh) * NativeAiService.DET_PAD, Math.min(W, H)));
      if (size < 16) return null;
      const left = Math.max(0, Math.min(W - size, Math.round(cx - size / 2)));
      const top = Math.max(0, Math.min(H - size, Math.round(cy - size / 2)));
      // 关键点映射回全幅并归一化（供眼/唇精确选区使用）
      let landmarks: number[] | undefined;
      if (best.kps.length === 10) {
        landmarks = best.kps.map((v, i) => (i % 2 === 0 ? v / k / W : v / k / H));
      }
      return {
        left,
        top,
        size,
        rect: [bx / W, by / H, bw / W, bh / H],
        score: best.s,
        widthRatio: bw / W,
        landmarks,
      };
    } catch {
      // 检测失败不应阻断精修：静默退回质心估框
      return null;
    } finally {
      if (sess) {
        try { await (sess as unknown as { release?: () => Promise<void> | void }).release?.(); } catch { /* ignore */ }
      }
    }
  }

  private async inferFaceLabels(
    sess: OrtNamespace.InferenceSession,
    rgb: Buffer,
    ds: number
  ): Promise<{ labels: Uint8Array; side: number }> {
    const NL = 19;
    const tensor = packedToPlanarF32(rgb, ds, ds, 3, NativeAiService.FACE_MEAN, NativeAiService.FACE_STD);
    const out = await sess.run({ pixel_values: new ort.Tensor('float32', tensor, [1, 3, ds, ds]) });
    const logits = out.logits.data as Float32Array;
    const OS = logits.length / NL;
    const side = Math.round(Math.sqrt(OS));
    const labels = new Uint8Array(OS);
    for (let i = 0; i < OS; i++) {
      let best = 0;
      let bv = -Infinity;
      for (let c = 0; c < NL; c++) {
        const v = logits[c * OS + i];
        if (v > bv) { bv = v; best = c; }
      }
      labels[i] = best;
    }
    return { labels, side };
  }

  /** 覆盖率统计：skin=1,2,17；fine=2..12（五官）；face=1..12 */
  private static faceStats(labels: Uint8Array): { skin: number; fine: number; face: number } {
    let skin = 0;
    let fine = 0;
    let face = 0;
    for (let i = 0; i < labels.length; i++) {
      const l = labels[i];
      if (l === 1 || l === 2 || l === 17) skin++;
      if (l >= 2 && l <= 12) fine++;
      if (l >= 1 && l <= 12) face++;
    }
    const n = Math.max(1, labels.length);
    return { skin: skin / n, fine: fine / n, face: face / n };
  }

  /**
   * 用 face-ish 像素的质心 + 面积反推人脸框（原图像素坐标，正方形）。
   * 刻意不用 bbox：实拍里头发/脖子/衣服会和皮肤连成一片，bbox 会直接贴到画面角落。
   * 返回 null 表示无可信估计。
   */
  private static estimateFaceBox(
    labels: Uint8Array,
    side: number,
    W: number,
    H: number
  ): { left: number; top: number; size: number } | null {
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        if (NativeAiService.FACE_LOCATE_LABELS.has(labels[y * side + x])) { sx += x; sy += y; n++; }
      }
    }
    if (n < side * side * 0.002) return null; // face-ish 少于 0.2% → 判定未检出人脸
    const kx = W / side;
    const ky = H / side;
    // 皮肤约占人脸的 1/3 面积，故框边长 ≈ sqrt(面积) × 3.2
    let size = Math.sqrt(n * kx * ky) * 3.2;
    size = Math.max(Math.min(W, H) * 0.16, Math.min(Math.min(W, H) * 0.95, size));
    const s = Math.round(size);
    if (s < 16) return null;
    let left = Math.round((sx / n) * kx - s / 2);
    let top = Math.round((sy / n) * ky - s / 2);
    left = Math.max(0, Math.min(W - s, left));
    top = Math.max(0, Math.min(H - s, top));
    return { left, top, size: s };
  }

  /** 裁块标签贴回全幅 1024² 标签缓冲 */
  private static async composeFaceLabels(
    cropLabels: Uint8Array,
    cropSide: number,
    box: { left: number; top: number; size: number },
    W: number,
    H: number
  ): Promise<Uint8Array> {
    const out = new Uint8Array(MODEL_SIZE * MODEL_SIZE);
    const px = Math.max(0, Math.round((box.left / W) * MODEL_SIZE));
    const py = Math.max(0, Math.round((box.top / H) * MODEL_SIZE));
    const pw = Math.max(1, Math.min(MODEL_SIZE - px, Math.round((box.size / W) * MODEL_SIZE)));
    const ph = Math.max(1, Math.min(MODEL_SIZE - py, Math.round((box.size / H) * MODEL_SIZE)));
    const small = await sharp(Buffer.from(cropLabels), {
      raw: { width: cropSide, height: cropSide, channels: 1 },
    })
      .greyscale()
      .resize(pw, ph, { fit: 'fill', kernel: 'nearest' })
      .raw()
      .toBuffer();
    for (let y = 0; y < ph; y++) {
      const src = y * pw;
      const dst = (py + y) * MODEL_SIZE + px;
      for (let x = 0; x < pw; x++) out[dst + x] = small[src + x];
    }
    return out;
  }

  /** 128² 标签 → 全幅 1024²（nearest，保持原语义：每标签 8×8 块） */
  private static async upscaleFaceLabels(labels: Uint8Array, side: number): Promise<Uint8Array> {
    const buf = await sharp(Buffer.from(labels), { raw: { width: side, height: side, channels: 1 } })
      .greyscale()
      .resize(MODEL_SIZE, MODEL_SIZE, { fit: 'fill', kernel: 'nearest' })
      .raw()
      .toBuffer();
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  /**
   * 紧致人脸框（归一化 0..1，y 向下），供着色器的几何先验使用。
   *
   * 刻意只统计五官类 2..12（鼻/眼/眉/耳/嘴/唇），不用皮肤 1/脖子 17：
   * 皮肤会把胸口、脖子、手臂都算进来，bbox 一旦拉长，先验的"上带/下带"就会落到身体上。
   * 五官的 bbox 天然落在脸上，再按解剖比例外扩到额头与下巴。
   */
  private static tightFaceRect(labels: Uint8Array, size: number): [number, number, number, number] | undefined {
    let x0 = size;
    let x1 = -1;
    let y0 = size;
    let y1 = -1;
    let n = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const l = labels[y * size + x];
        if (l >= 2 && l <= 12) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
          n++;
        }
      }
    }
    if (n < size * size * 0.0002 || x1 < x0 || y1 < y0) return undefined;
    // 五官 bbox 大约从眉到嘴；向上补额头、向下补下巴，左右留少量边
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    const nx0 = Math.max(0, x0 - w * 0.25);
    const nx1 = Math.min(size - 1, x1 + w * 0.25);
    const ny0 = Math.max(0, y0 - h * 0.30);
    const ny1 = Math.min(size - 1, y1 + h * 0.50);
    let rx = nx0 / size;
    let ry = ny0 / size;
    let rw = (nx1 - nx0 + 1) / size;
    let rh = (ny1 - ny0 + 1) / size;
    // 太小说明五官像素只是零星误判，框不可信 → 宁可不给先验
    if (rw < 0.08 || rh < 0.08) return undefined;
    // 太扁多半把耳朵/头发也算进来了，按中心收窄到合理长宽比
    if (rw > rh * 1.6) {
      const c = rx + rw / 2;
      rw = rh * 1.6;
      rx = Math.max(0, Math.min(1 - rw, c - rw / 2));
    }
    return [rx, ry, rw, rh];
  }

  private async runFaceParsing(
    input: Buffer,
    onProgress?: ProgressCb
  ): Promise<{ buffer: Buffer; score: number; face: FaceParseInfo }> {
    const DS = NativeAiService.FACE_DS;
    const sess = await this.getSession('face-parsing', onProgress);
    // metadata() 返回的是「未转正」尺寸 + orientation 字段，rotate() 真正输出时才交换宽高。
    // 竖拍图（orientation 5/6/7/8）若不交换，kx/ky 会互换 → extract 裁到完全错误的位置。
    // 实测 10.3 素材 174 张里 orientation=8 占绝大多数，这个 bug 此前让裁脸长期错位。
    const meta = await sharp(input).rotate().metadata();
    const swap = !!meta.orientation && meta.orientation >= 5;
    const W = (swap ? meta.height : meta.width) ?? DS;
    const H = (swap ? meta.width : meta.height) ?? DS;

    let labelsFull: Uint8Array | null = null;
    let cropped = false;
    let detector: 'yunet' | 'centroid' | 'none' = 'none';
    let detectScore: number | undefined;
    let faceWidthRatio: number | undefined;
    let landmarks: number[] | undefined;
    let rect: [number, number, number, number] | undefined;

    // ---- Pass 1：YuNet 定位人脸 ----
    onProgress?.({ phase: 'process', feature: 'face-parsing', ratio: 0.15 });
    const det = await this.detectFaceBox(input, W, H);
    this.checkAbort();

    if (det) {
      onProgress?.({ phase: 'process', feature: 'face-parsing', ratio: 0.45 });
      const cropRgb = await sharp(input)
        .rotate()
        .extract({ left: det.left, top: det.top, width: det.size, height: det.size })
        .removeAlpha()
        .resize(DS, DS, { fit: 'fill' })
        .raw()
        .toBuffer();
      const p2 = await this.inferFaceLabels(sess, cropRgb, DS);
      this.checkAbort();
      const st2 = NativeAiService.faceStats(p2.labels);
      // 保险：YuNet 框理论上可信（实测五官 100% 落在框内），但仍校验裁块内确实解析出五官，
      // 否则宁可不给几何先验（错误位置的先验比没有先验更糟）。
      if (st2.fine > 0.002) {
        cropped = true;
        detector = 'yunet';
        detectScore = det.score;
        faceWidthRatio = det.widthRatio;
        landmarks = det.landmarks;
        labelsFull = await NativeAiService.composeFaceLabels(
          p2.labels,
          p2.side,
          { left: det.left, top: det.top, size: det.size },
          W,
          H
        );
        rect = det.rect;
      }
    }

    // ---- 兜底：YuNet 未检出（实测约 0.6%）时退回「整帧解析 + 质心估框」 ----
    if (!labelsFull) {
      onProgress?.({ phase: 'process', feature: 'face-parsing', ratio: 0.3 });
      const fullRgb = await sharp(input).rotate().removeAlpha().resize(DS, DS, { fit: 'fill' }).raw().toBuffer();
      const p1 = await this.inferFaceLabels(sess, fullRgb, DS);
      this.checkAbort();
      const st1 = NativeAiService.faceStats(p1.labels);
      const box = NativeAiService.estimateFaceBox(p1.labels, p1.side, W, H);
      if (box) {
        onProgress?.({ phase: 'process', feature: 'face-parsing', ratio: 0.6 });
        const cropRgb = await sharp(input)
          .rotate()
          .extract({ left: box.left, top: box.top, width: box.size, height: box.size })
          .removeAlpha()
          .resize(DS, DS, { fit: 'fill' })
          .raw()
          .toBuffer();
        const p2 = await this.inferFaceLabels(sess, cropRgb, DS);
        this.checkAbort();
        const st2 = NativeAiService.faceStats(p2.labels);
        // 采纳判据（在 8 张实拍人像上标定）：
        // 1) 裁脸解析必须在"全幅尺度"上真的找到五官 —— 质心估框会失手（实测 2 张把框落在
        //    裙摆/柜台上），但那种情况下五官类恒为 0.0000，而框正确时最低也有 0.049%，
        //    以 0.03% 为阈值可把误检框全部挡下；
        // 2) 还必须严格优于整帧解析，保证两段式永远不会比单段更差。
        const areaR = (box.size * box.size) / (W * H);
        const frameFine = st2.fine * areaR;
        if (frameFine > 0.0003 && frameFine > st1.fine && areaR < 0.9) {
          cropped = true;
          detector = 'centroid';
          labelsFull = await NativeAiService.composeFaceLabels(p2.labels, p2.side, box, W, H);
        }
      }
      if (!labelsFull) {
        labelsFull = await NativeAiService.upscaleFaceLabels(p1.labels, p1.side);
        const stF = NativeAiService.faceStats(labelsFull);
        // 只有确实分离出五官时才给出人脸框：否则框可能落在身体上，
        // 而着色器的几何先验会据此在错误位置作用（比不作用更糟）。
        if (stF.fine > 0.0005) rect = NativeAiService.tightFaceRect(labelsFull, MODEL_SIZE);
      }
    }

    const st = NativeAiService.faceStats(labelsFull!);
    const buffer = await sharp(Buffer.from(labelsFull!), {
      raw: { width: MODEL_SIZE, height: MODEL_SIZE, channels: 1 },
    })
      .greyscale()
      .png()
      .toBuffer();
    return {
      buffer,
      score: st.face,
      face: { rect, skin: st.skin, fine: st.fine, face: st.face, cropped, detector, detectScore, faceWidthRatio, landmarks },
    };
  }

  // ---------------- 人像抠图（BiRefNet） ----------------
  private async runPortrait(
    input: Buffer,
    strength: number,
    background: 'transparent' | 'white' | 'black' | 'blur',
    onProgress?: ProgressCb
  ): Promise<{ buffer: Buffer }> {
    const sess = await this.getSession('portrait-matting', onProgress);
    const meta = await sharp(input).rotate().metadata();
    const W = meta.width!;
    const H = meta.height!;
    // 拉伸到 1024（alpha 最后缩回原尺寸，拉伸不影响贴回对齐）
    const small = await sharp(input).rotate().removeAlpha().resize(MODEL_SIZE, MODEL_SIZE, { fit: 'fill' }).raw().toBuffer();
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    const tensor = packedToPlanarF32(small, MODEL_SIZE, MODEL_SIZE, 3, mean, std);
    onProgress?.({ phase: 'process', feature: 'portrait-matting', ratio: 0.15 });
    const feed = { input_image: new ort.Tensor('float32', tensor, [1, 3, MODEL_SIZE, MODEL_SIZE]) };
    onProgress?.({ phase: 'process', feature: 'portrait-matting', ratio: 0.3 });
    // 单次推理即可：DML 内核首次编译只影响延迟、不改变数值；无需“预热再取第二次”
    const out = await sess.run(feed);
    // fp16 模型输出为 Float16（Uint16 位模式），需转 Float32，否则 sigmoid 恒≈1 导致整图不透明
    const rawOut = out.output_image.data as Float32Array | Uint16Array;
    const is16 = out.output_image.type === 'float16' || rawOut instanceof Uint16Array;
    const logitF32 = is16 ? f16BitsToF32(rawOut as Uint16Array) : (rawOut as Float32Array);
    // alpha 1024²（0..255），应用强度
    const alphaSmall = Buffer.alloc(MODEL_SIZE * MODEL_SIZE);
    for (let i = 0; i < logitF32.length; i++) {
      let a = sigmoid(logitF32[i]);
      // 强度：>1 不允许；strength 作用于 alpha（线性收缩 + 轻微对比保持边缘）
      a = clamp01((a - (1 - strength)) / Math.max(1e-4, strength));
      alphaSmall[i] = Math.round(clamp01(a) * 255);
    }
    // alpha 缩回原尺寸
    const alphaFull = await sharp(alphaSmall, { raw: { width: MODEL_SIZE, height: MODEL_SIZE, channels: 1 } })
      .greyscale() // 强制单通道输出，否则 sharp 单通道 raw 缩放后会变 3 通道导致索引错位
      .resize(W, H, { fit: 'fill' })
      .raw()
      .toBuffer();
    const orig = await sharp(input).rotate().removeAlpha().raw().toBuffer();
    this.checkAbort();
    if (background === 'transparent') {
      const rgba = Buffer.alloc(W * H * 4);
      for (let p = 0; p < W * H; p++) {
        rgba[p * 4] = orig[p * 3];
        rgba[p * 4 + 1] = orig[p * 3 + 1];
        rgba[p * 4 + 2] = orig[p * 3 + 2];
        rgba[p * 4 + 3] = alphaFull[p];
      }
      const buffer = await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
      return { buffer };
    }
    if (background === 'blur') {
      // 背景 = 原图大半径高斯模糊（人像清晰、背景虚化），按 alpha 合成
      const radius = Math.max(8, Math.min(42, Math.round(Math.max(W, H) * 0.012)));
      const bgBlur = await sharp(orig, { raw: { width: W, height: H, channels: 3 } })
        .blur(radius)
        .raw()
        .toBuffer();
      const rgbBlur = Buffer.alloc(W * H * 3);
      for (let p = 0; p < W * H; p++) {
        const a = alphaFull[p] / 255;
        for (let c = 0; c < 3; c++) rgbBlur[p * 3 + c] = Math.round(orig[p * 3 + c] * a + bgBlur[p * 3 + c] * (1 - a));
      }
      const buffer = await sharp(rgbBlur, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
      return { buffer };
    }
    const bg = background === 'white' ? 255 : 0;
    const rgb = Buffer.alloc(W * H * 3);
    for (let p = 0; p < W * H; p++) {
      const a = alphaFull[p] / 255;
      for (let c = 0; c < 3; c++) rgb[p * 3 + c] = Math.round(orig[p * 3 + c] * a + bg * (1 - a));
    }
    const buffer = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
    return { buffer };
  }

  // ---------------- AI 降噪（SCUNet，512 分块 + 余弦窗加权，pad 到 64 倍数） ----------------
  private async runDenoise(input: Buffer, strength: number, longEdge: number, onProgress?: ProgressCb): Promise<{ buffer: Buffer }> {
    const sess = await this.getSession('denoise', onProgress);
    const dec = await this.decodeRGB(input, longEdge);
    const { data, width: W, height: H } = dec;
    // 整图一次推理在 WebGPU 上随像素近似平方变慢（实测 1536 长边约 136s）；改为固定 512 分块，
    // 单块显存/调度友好，重叠区余弦窗加权消除接缝。512 已是 64 倍数，满足 SCUNet 尺寸约束。
    const T = 512;
    const O = 64;
    const acc = new Float32Array(W * H * 3);
    const wacc = new Float32Array(W * H);
    const win = new Float32Array(T * T);
    for (let y = 0; y < T; y++) {
      for (let x = 0; x < T; x++) {
        const wx = 0.5 - 0.5 * Math.cos((Math.PI * x) / (T - 1));
        const wy = 0.5 - 0.5 * Math.cos((Math.PI * y) / (T - 1));
        win[y * T + x] = wx * wy;
      }
    }
    const xs: number[] = [];
    const ys: number[] = [];
    for (let x = 0; ; x += T - O) {
      xs.push(Math.min(x, Math.max(0, W - T)));
      if (x + T >= W) break;
    }
    for (let y = 0; ; y += T - O) {
      ys.push(Math.min(y, Math.max(0, H - T)));
      if (y + T >= H) break;
    }
    const total = xs.length * ys.length;
    let done = 0;
    onProgress?.({ phase: 'process', feature: 'denoise', ratio: 0.05, message: this.epCache.get('denoise') });
    for (const sy of ys) {
      for (const sx of xs) {
        // 边缘复制取 tile，转 planar fp32 [0,1]
        const planar = new Float32Array(3 * T * T);
        for (let y = 0; y < T; y++) {
          const iy = Math.min(H - 1, sy + y);
          for (let x = 0; x < T; x++) {
            const ix = Math.min(W - 1, sx + x);
            const sp = (iy * W + ix) * 3;
            const dp = y * T + x;
            planar[dp] = data[sp] / 255;
            planar[T * T + dp] = data[sp + 1] / 255;
            planar[2 * T * T + dp] = data[sp + 2] / 255;
          }
        }
        const out = await sess.run({ image: new ort.Tensor('float32', planar, [1, 3, T, T]) });
        this.checkAbort();
        const key = Object.keys(out)[0];
        const den = out[key].data as Float32Array;
        for (let yy = 0; yy < T; yy++) {
          const gy = sy + yy;
          if (gy >= H) continue;
          for (let xx = 0; xx < T; xx++) {
            const gx = sx + xx;
            if (gx >= W) continue;
            const w = win[yy * T + xx];
            const gp = gy * W + gx;
            const tp = yy * T + xx;
            acc[gp * 3] += clamp01(den[tp]) * w;
            acc[gp * 3 + 1] += clamp01(den[T * T + tp]) * w;
            acc[gp * 3 + 2] += clamp01(den[2 * T * T + tp]) * w;
            wacc[gp] += w;
          }
        }
        done++;
        onProgress?.({ phase: 'tile', feature: 'denoise', ratio: done / total });
      }
    }
    // 加权归一化后按 strength 与原图混合
    const n = W * H;
    const mixed = Buffer.alloc(n * 3);
    for (let p = 0; p < n; p++) {
      const w = wacc[p] || 1;
      for (let c = 0; c < 3; c++) {
        const dv = clamp01(acc[p * 3 + c] / w);
        const ov = data[p * 3 + c] / 255;
        mixed[p * 3 + c] = Math.round((ov * (1 - strength) + dv * strength) * 255);
      }
    }
    // 若做了降采样，缩回原尺寸
    const meta = await sharp(input).rotate().metadata();
    const OW = meta.width!;
    const OH = meta.height!;
    let s = sharp(mixed, { raw: { width: W, height: H, channels: 3 } });
    if (OW !== W || OH !== H) s = s.resize(OW, OH, { fit: 'fill' });
    const buffer = await s.jpeg({ quality: 93 }).toBuffer();
    return { buffer };
  }

  // ---------------- 生成式移除（MI-GAN，多连通域 ROI + 膨胀 + 软羽化 + 色彩匹配） ----------------
  private async runInpaint(input: Buffer, maskBuf: ArrayBuffer | undefined, strength: number, onProgress?: ProgressCb): Promise<{ buffer: Buffer }> {
    if (!maskBuf) throw new Error('生成式移除需要涂抹蒙版');
    const sess = await this.getSession('inpaint', onProgress);
    const meta = await sharp(input).rotate().metadata();
    const W = meta.width!;
    const H = meta.height!;
    const CROP = 512;
    const MAX_ROIS = 4;
    // 原图解码为 RGB raw（输入已经 Orientation 校正，rotate() 仅兜底）
    const orig = await sharp(input).rotate().removeAlpha().raw().toBuffer();
    // 蒙版解为与输入同尺寸 RGBA；洞判据只取 RGB 亮度（白=洞），不计 alpha（canvas 蒙版 alpha 恒 255）
    const maskRGBA = await sharp(Buffer.from(maskBuf)).rotate().resize(W, H, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
    const bin = new Uint8Array(W * H);
    let holeCount = 0;
    for (let p = 0; p < W * H; p++) {
      const i = p * 4;
      const v = Math.max(maskRGBA[i], maskRGBA[i + 1], maskRGBA[i + 2]);
      if (v > 128) {
        bin[p] = 255;
        holeCount++;
      }
    }
    if (holeCount < 4) return { buffer: input }; // 没有涂抹，原样返回

    // 先小幅膨胀（全幅 r=2）合并同一物体笔画间的缝隙，再做 8 邻域连通域
    const merged = dilateMaskU8(bin, W, H, 2);
    const comp = labelComponents(merged, W, H);
    // 按面积取前 MAX_ROIS 个独立物体，各自裁剪 ROI 单独填补，避免单 bbox 把多个物体强行压进一块
    const ids = Array.from({ length: comp.count }, (_, i) => i + 1)
      .sort((a, b) => comp.areas[b] - comp.areas[a])
      .slice(0, MAX_ROIS);

    const minDim = Math.min(W, H);
    const finalBuf = Buffer.from(orig);
    let done = 0;
    for (const id of ids) {
      const box = comp.boxes[id];
      const [bx0, by0, bx1, by1] = [box[0], box[1], box[2], box[3]];
      const bw = bx1 - bx0 + 1;
      const bh = by1 - by0 + 1;
      // ROI 源边长：物体最长边 *2.2 留足上下文，对齐 32，夹到 [256, 短边]；超大物体靠缩放进 512
      let srcSize = Math.ceil((Math.max(bw, bh) * 2.2) / 32) * 32;
      srcSize = Math.max(256, Math.min(minDim, srcSize));
      srcSize = Math.min(srcSize, W, H);
      // 以物体中心取正方形 ROI，并平移保证整个物体 bbox 落在 ROI 内，再夹到图边界
      let left = Math.round((bx0 + bx1) / 2 - srcSize / 2);
      let top = Math.round((by0 + by1) / 2 - srcSize / 2);
      left = Math.min(left, bx0);
      left = Math.max(left, bx1 - srcSize + 1);
      top = Math.min(top, by0);
      top = Math.max(top, by1 - srcSize + 1);
      left = Math.max(0, Math.min(W - srcSize, left));
      top = Math.max(0, Math.min(H - srcSize, top));

      // ROI 内该物体的硬蒙版（labels==id）
      const roiHard = Buffer.alloc(srcSize * srcSize);
      for (let yy = 0; yy < srcSize; yy++) {
        for (let xx = 0; xx < srcSize; xx++) {
          const gp = (top + yy) * W + (left + xx);
          if (comp.labels[gp] === id) roiHard[yy * srcSize + xx] = 255;
        }
      }
      // ROI 原图 / 蒙版缩放到 512（蒙版 nearest 保硬边）
      const region = Buffer.alloc(srcSize * srcSize * 3);
      for (let yy = 0; yy < srcSize; yy++) {
        const srcRow = ((top + yy) * W + left) * 3;
        region.set(orig.subarray(srcRow, srcRow + srcSize * 3), yy * srcSize * 3);
      }
      const img512 = await sharp(region, { raw: { width: srcSize, height: srcSize, channels: 3 } })
        .resize(CROP, CROP, { fit: 'fill' })
        .raw()
        .toBuffer();
      const hard512 = await sharp(roiHard, { raw: { width: srcSize, height: srcSize, channels: 1 } })
        .greyscale()
        .resize(CROP, CROP, { fit: 'fill', kernel: 'nearest' })
        .raw()
        .toBuffer();
      // 膨胀 ~6px@512：涂不满的边缘也交给模型重绘，是消除残影/粗糙边缘的关键
      const dil512 = dilateMaskU8(hard512, CROP, CROP, 6);

      onProgress?.({ phase: 'process', feature: 'inpaint', ratio: 0.15 + 0.6 * (done / ids.length) });
      const imgNchw = new Uint8Array(3 * CROP * CROP);
      const maskNchw = new Uint8Array(CROP * CROP);
      for (let p = 0; p < CROP * CROP; p++) {
        imgNchw[p] = img512[p * 3];
        imgNchw[CROP * CROP + p] = img512[p * 3 + 1];
        imgNchw[2 * CROP * CROP + p] = img512[p * 3 + 2];
        // MI-GAN：黑(0)=要填充的洞、白(255)=保留；UI 白=洞，喂模型前反相
        maskNchw[p] = 255 - dil512[p];
      }
      const out = await sess.run({
        image: new ort.Tensor('uint8', imgNchw, [1, 3, CROP, CROP]),
        mask: new ort.Tensor('uint8', maskNchw, [1, 1, CROP, CROP]),
      });
      this.checkAbort();
      const res = (out.result?.data ?? out[Object.keys(out)[0]].data) as Uint8Array;
      const res512 = Buffer.alloc(CROP * CROP * 3);
      for (let p = 0; p < CROP * CROP; p++) {
        res512[p * 3] = res[p];
        res512[p * 3 + 1] = res[CROP * CROP + p];
        res512[p * 3 + 2] = res[2 * CROP * CROP + p];
      }
      // 环带色彩匹配：用洞外（dil==0）像素估模型输出相对原图的 RGB 增益，校正整体偏色，让接缝无色差
      const sumRef = [0, 0, 0];
      const sumOut = [0, 0, 0];
      let ctxN = 0;
      for (let p = 0; p < CROP * CROP; p++) {
        if (dil512[p] !== 0) continue;
        ctxN++;
        for (let c = 0; c < 3; c++) {
          sumRef[c] += img512[p * 3 + c];
          sumOut[c] += res512[p * 3 + c];
        }
      }
      if (ctxN > 64) {
        for (let p = 0; p < CROP * CROP * 3; p += 3) {
          for (let c = 0; c < 3; c++) {
            let gain = sumRef[c] / (sumOut[c] || 1);
            gain = Math.max(0.85, Math.min(1.18, gain));
            res512[p + c] = Math.max(0, Math.min(255, Math.round(res512[p + c] * gain)));
          }
        }
      }
      // 软 alpha：膨胀洞再高斯羽化（sigma≈10px@512），缩回 ROI 后平滑过渡，消除硬贴片感
      const soft512 = gaussianBlurMaskU8(dil512, CROP, CROP, 10);
      const regionOut = await sharp(res512, { raw: { width: CROP, height: CROP, channels: 3 } })
        .resize(srcSize, srcSize, { fit: 'fill' })
        .raw()
        .toBuffer();
      const regionAlpha = await sharp(soft512, { raw: { width: CROP, height: CROP, channels: 1 } })
        .greyscale()
        .resize(srcSize, srcSize, { fit: 'fill' })
        .raw()
        .toBuffer();
      for (let yy = 0; yy < srcSize; yy++) {
        for (let xx = 0; xx < srcSize; xx++) {
          const lp = yy * srcSize + xx;
          const a = Math.max(0, Math.min(1, (regionAlpha[lp] / 255) * strength));
          if (a <= 0.003) continue;
          const gp = ((top + yy) * W + (left + xx)) * 3;
          finalBuf[gp] = Math.round(finalBuf[gp] * (1 - a) + regionOut[lp * 3] * a);
          finalBuf[gp + 1] = Math.round(finalBuf[gp + 1] * (1 - a) + regionOut[lp * 3 + 1] * a);
          finalBuf[gp + 2] = Math.round(finalBuf[gp + 2] * (1 - a) + regionOut[lp * 3 + 2] * a);
        }
      }
      done++;
      onProgress?.({ phase: 'process', feature: 'inpaint', ratio: 0.2 + 0.7 * (done / ids.length) });
    }
    const buffer = await sharp(finalBuf, { raw: { width: W, height: H, channels: 3 } })
      .jpeg({ quality: 93 })
      .toBuffer();
    return { buffer };
  }

  // ---------------- 分块超分（Real-ESRGAN x4 fp16） ----------------
  private async runSuperRes(input: Buffer, scale: 1 | 2 | 4, strength: number, onProgress?: ProgressCb, longEdge?: number): Promise<{ buffer: Buffer }> {
    // longEdge 给定（导出 2x/4x）时先缩输入长边再 x4，把输出长边控制在 ≤4×longEdge，避免超大图爆内存
    const origMeta = await sharp(input).rotate().metadata();
    const OW = origMeta.width!;
    const OH = origMeta.height!;
    const dec = await this.decodeRGB(input, longEdge);
    const { data, width: W, height: H } = dec;
    if (!(data.length >= W * H * 3) || W < 2 || H < 2) {
      throw new Error(`[sr-diag] input.len=${input.length} longEdge=${longEdge} data.len=${data.length} W=${W} H=${H}`);
    }
    const T = 256; // 输入 tile
    const O = 32; // 输入重叠
    const s = 4; // 模型固定 x4
    const outW = W * s;
    const outH = H * s;
    const acc = new Float32Array(outW * outH * 3);
    const wacc = new Float32Array(outW * outH);
    // 输入权重窗（tile 内余弦羽化）
    const win = new Float32Array(T * T);
    for (let y = 0; y < T; y++) {
      for (let x = 0; x < T; x++) {
        const wx = 0.5 - 0.5 * Math.cos((Math.PI * x) / (T - 1));
        const wy = 0.5 - 0.5 * Math.cos((Math.PI * y) / (T - 1));
        win[y * T + x] = wx * wy;
      }
    }
    const xs: number[] = [];
    const ys: number[] = [];
    for (let x = 0; x < W; x += T - O) {
      xs.push(Math.min(x, Math.max(0, W - T)));
      if (x + T >= W) break;
    }
    for (let y = 0; y < H; y += T - O) {
      ys.push(Math.min(y, Math.max(0, H - T)));
      if (y + T >= H) break;
    }
    const total = xs.length * ys.length;
    let done = 0;
    // 独显 12GB 下单任务内复用同一会话（免去周期性重建触发的 DML 内核重编译）；
    // 仅当确实遇到显存不足/设备丢失时，才释放全部会话重建并重试当前 tile 一次。
    let sess = await this.getSession('super-res', onProgress);
    const runTile = async (f16: Uint16Array): Promise<Record<string, OrtNamespace.Tensor>> => {
      if (!f16 || f16.length !== 3 * T * T) {
        throw new Error(`[sr-diag2] f16.len=${f16?.length} need=${3 * T * T} W=${W} H=${H} data.len=${data.length}`);
      }
      const f16Diag = (): string =>
        `f16.len=${f16.length} buf.byteLength=${f16.buffer.byteLength} byteOffset=${f16.byteOffset} byteLength=${f16.byteLength} ctor=${f16.constructor.name} instanceofU16=${f16 instanceof Uint16Array}`;
      const makeFeed = (): Record<string, OrtNamespace.Tensor> => {
        try {
          return { input: new ort.Tensor('float16', f16, [1, 3, T, T]) };
        } catch (err) {
          throw new Error('[sr-tensor] ' + (err instanceof Error ? err.message : String(err)) + ' || ' + f16Diag());
        }
      };
      try {
        return await sess.run(makeFeed());
      } catch (err) {
        if (err instanceof Error && err.message.includes('not enough space')) {
          throw new Error('[sr-run] ' + err.message + ' || ' + f16Diag());
        }
        if (!NativeAiService.isDeviceOrOomError(err)) throw err;
        this.releaseAllSessions();
        sess = await this.getSession('super-res', onProgress);
        return await sess.run(makeFeed());
      }
    };
    // 边缘 pad（复制边缘）取 tile
    const sample = (sx: number, sy: number): Buffer => {
      const buf = Buffer.alloc(T * T * 3);
      for (let y = 0; y < T; y++) {
        const iy = Math.min(H - 1, sy + y);
        for (let x = 0; x < T; x++) {
          const ix = Math.min(W - 1, sx + x);
          const sp = (iy * W + ix) * 3;
          const dp = (y * T + x) * 3;
          buf[dp] = data[sp];
          buf[dp + 1] = data[sp + 1];
          buf[dp + 2] = data[sp + 2];
        }
      }
      return buf;
    };
    for (const sy of ys) {
      for (const sx of xs) {
        const tile = sample(sx, sy);
        const planar = packedToPlanarF32(tile, T, T, 3);
        const f16 = f32ToF16Bits(planar);
        const out = await runTile(f16);
        this.checkAbort();
        const outKey = Object.keys(out)[0];
        const f16out = out[outKey].data as Uint16Array;
        const rgb = f16BitsToF32(f16out); // [1,3,sT,sT] planar
        const oT = T * s;
        for (let oy = 0; oy < oT; oy++) {
          for (let ox = 0; ox < oT; ox++) {
            const gx = sx * s + ox;
            const gy = sy * s + oy;
            if (gx >= outW || gy >= outH) continue;
            const w = win[Math.min(T - 1, Math.floor(oy / s)) * T + Math.min(T - 1, Math.floor(ox / s))];
            const gp = (gy * outW + gx) * 3;
            const tp = oy * oT + ox;
            acc[gp] += clamp01(rgb[tp]) * w;
            acc[gp + 1] += clamp01(rgb[oT * oT + tp]) * w;
            acc[gp + 2] += clamp01(rgb[2 * oT * oT + tp]) * w;
            wacc[gy * outW + gx] += w;
          }
        }
        done++;
        onProgress?.({ phase: 'tile', feature: 'super-res', ratio: done / total });
      }
    }
    const packed = Buffer.alloc(outW * outH * 3);
    for (let p = 0; p < outW * outH; p++) {
      const w = wacc[p] || 1;
      for (let c = 0; c < 3; c++) packed[p * 3 + c] = Math.round(clamp01(acc[p * 3 + c] / w) * 255);
    }
    // 目标尺寸：scale=1 同尺寸增强（缩回原始 OW×OH，限幅也不丢分辨率），2=2W×2H（按解码尺寸），4=x4 原生
    const fw = scale === 4 ? outW : scale === 2 ? W * 2 : OW;
    const fh = scale === 4 ? outH : scale === 2 ? H * 2 : OH;
    let finalPacked = packed;
    if (fw !== outW || fh !== outH) {
      finalPacked = await sharp(packed, { raw: { width: outW, height: outH, channels: 3 } })
        .resize(fw, fh, { fit: 'fill' })
        .raw()
        .toBuffer();
    }
    // 同尺寸增强且未限幅时按 strength 与原图逐像素混合（放大/限幅导出保留全部超分细节）
    if (scale === 1 && strength < 0.999 && fw === W && fh === H) {
      for (let i = 0; i < W * H * 3; i++) {
        finalPacked[i] = Math.round(data[i] * (1 - strength) + finalPacked[i] * strength);
      }
    }
    const buffer = await sharp(finalPacked, { raw: { width: fw, height: fh, channels: 3 } }).jpeg({ quality: 94 }).toBuffer();
    return { buffer };
  }

  // ---------------- AI 锐化（QuickSRNet，固定 128→512 分块后缩回） ----------------
  private async runSharpen(input: Buffer, strength: number, onProgress?: ProgressCb, longEdge?: number): Promise<{ buffer: Buffer }> {
    const sess = await this.getSession('sharpen', onProgress);
    // 记录原始尺寸：限边长处理（控 x4 累积缓冲内存）后缩回原尺寸，导出不丢分辨率
    const origMeta = await sharp(input).rotate().metadata();
    const OW = origMeta.width!;
    const OH = origMeta.height!;
    const dec = await this.decodeRGB(input, longEdge);
    const { data, width: W, height: H } = dec;
    const T = 128;
    const O = 16;
    const s = 4;
    const outW = W * s;
    const outH = H * s;
    const acc = new Float32Array(outW * outH * 3);
    const wacc = new Float32Array(outW * outH);
    const win = new Float32Array(T * T);
    for (let y = 0; y < T; y++) {
      for (let x = 0; x < T; x++) {
        const wx = 0.5 - 0.5 * Math.cos((Math.PI * x) / (T - 1));
        const wy = 0.5 - 0.5 * Math.cos((Math.PI * y) / (T - 1));
        win[y * T + x] = wx * wy;
      }
    }
    const xs: number[] = [];
    const ys: number[] = [];
    for (let x = 0;; x += T - O) {
      xs.push(Math.min(x, Math.max(0, W - T)));
      if (x + T >= W) break;
    }
    for (let y = 0;; y += T - O) {
      ys.push(Math.min(y, Math.max(0, H - T)));
      if (y + T >= H) break;
    }
    const total = xs.length * ys.length;
    let done = 0;
    const sample = (sx: number, sy: number): Buffer => {
      const buf = Buffer.alloc(T * T * 3);
      for (let y = 0; y < T; y++) {
        const iy = Math.min(H - 1, sy + y);
        for (let x = 0; x < T; x++) {
          const ix = Math.min(W - 1, sx + x);
          const sp = (iy * W + ix) * 3;
          const dp = (y * T + x) * 3;
          buf[dp] = data[sp];
          buf[dp + 1] = data[sp + 1];
          buf[dp + 2] = data[sp + 2];
        }
      }
      return buf;
    };
    for (const sy of ys) {
      for (const sx of xs) {
        const tile = sample(sx, sy);
        const planar = packedToPlanarF32(tile, T, T, 3);
        const out = await sess.run({ image: new ort.Tensor('float32', planar, [1, 3, T, T]) });
        this.checkAbort();
        const o = out.upscaled_image?.data ?? out[Object.keys(out)[0]].data;
        const rgb = o as Float32Array;
        const oT = T * s;
        for (let oy = 0; oy < oT; oy++) {
          for (let ox = 0; ox < oT; ox++) {
            const gx = sx * s + ox;
            const gy = sy * s + oy;
            if (gx >= outW || gy >= outH) continue;
            const w = win[Math.min(T - 1, Math.floor(oy / s)) * T + Math.min(T - 1, Math.floor(ox / s))];
            const gp = (gy * outW + gx) * 3;
            const tp = oy * oT + ox;
            acc[gp] += clamp01(rgb[tp]) * w;
            acc[gp + 1] += clamp01(rgb[oT * oT + tp]) * w;
            acc[gp + 2] += clamp01(rgb[2 * oT * oT + tp]) * w;
            wacc[gy * outW + gx] += w;
          }
        }
        done++;
        onProgress?.({ phase: 'tile', feature: 'sharpen', ratio: done / total });
      }
    }
    const up = Buffer.alloc(outW * outH * 3);
    for (let p = 0; p < outW * outH; p++) {
      const w = wacc[p] || 1;
      for (let c = 0; c < 3; c++) up[p * 3 + c] = Math.round(clamp01(acc[p * 3 + c] / w) * 255);
    }
    // x4 缩回原尺寸（细节增强），再按 strength 与原图混合
    const sharpened = await sharp(up, { raw: { width: outW, height: outH, channels: 3 } })
      .resize(W, H, { fit: 'fill' })
      .raw()
      .toBuffer();
    const mixed = Buffer.alloc(W * H * 3);
    for (let p = 0; p < W * H * 3; p++) mixed[p] = Math.round(data[p] * (1 - strength) + sharpened[p] * strength);
    // 若为控内存做了降采样，缩回原始尺寸再编码（保持导出分辨率）
    let outSharp = sharp(mixed, { raw: { width: W, height: H, channels: 3 } });
    if (OW !== W || OH !== H) outSharp = outSharp.resize(OW, OH, { fit: 'fill' });
    const buffer = await outSharp.jpeg({ quality: 93 }).toBuffer();
    return { buffer };
  }

  /** 释放单个功能的推理会话（归还其 DML/WebGPU 工作区与显存），下次使用时重建 */
  private async releaseFeature(feature: string): Promise<void> {
    const sess = this.sessions.get(feature);
    if (!sess) return;
    this.sessions.delete(feature);
    try {
      await (sess as unknown as { release?: () => Promise<void> | void }).release?.();
    } catch {
      /* ignore */
    }
  }

  /** 释放全部推理会话。RTX3060 12GB 实测单个 RealESRGAN DML 会话工作区即可达数 GB，
   *  多个模型会话常驻会叠加超显存导致设备丢失/主进程崩溃，故每次 processOps 结束即归还。 */
  private releaseAllSessions(): void {
    for (const sess of this.sessions.values()) {
      try {
        (sess as unknown as { release?: () => void }).release?.();
      } catch {
        /* ignore */
      }
    }
    this.sessions.clear();
  }

  dispose(): void {
    this.releaseAllSessions();
  }
}

// 供 node 冒烟/探针引用的工具（纯函数）
export const __aiTestUtils = {
  f32ToF16Bits,
  f16BitsToF32,
  packedToPlanarF32,
  dilateMaskU8,
  gaussianBlurMaskU8,
  labelComponents,
  modelFileHash(f: string): string {
    return createHash('sha256').update(fssync.readFileSync(f)).digest('hex');
  },
};
