"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// electron/aiNative/nativeAi.ts
var nativeAi_exports = {};
__export(nativeAi_exports, {
  NativeAiService: () => NativeAiService,
  __aiTestUtils: () => __aiTestUtils
});
module.exports = __toCommonJS(nativeAi_exports);
var import_node_crypto = require("node:crypto");
var import_node_fs = __toESM(require("node:fs"), 1);
var import_node_os = __toESM(require("node:os"), 1);
var import_node_path = __toESM(require("node:path"), 1);
var import_node_child_process = require("node:child_process");
var sharp;
var ort;
function loadNativeDeps() {
  if (sharp && ort) return;
  const sharpMod = require("sharp");
  const ortMod = require("onnxruntime-node");
  sharp = typeof sharpMod.default === "function" ? sharpMod.default : sharpMod;
  ort = ortMod.default ?? ortMod;
}
var MODEL_SIZE = 1024;
function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}
function f32ToF16Bits(src) {
  const out = new Uint16Array(src.length);
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  for (let i = 0; i < src.length; i++) {
    f32[0] = src[i];
    const x = u32[0];
    const sign = x >>> 16 & 32768;
    let exp = x >>> 23 & 255;
    let mant = x & 8388607;
    if (exp === 255) {
      out[i] = sign | (mant ? 32256 : 31744);
      continue;
    }
    exp = exp - 127 + 15;
    if (exp >= 31) {
      out[i] = sign | 31744;
    } else if (exp <= 0) {
      if (exp < -10) {
        out[i] = sign;
      } else {
        mant = mant | 8388608;
        const shift = 14 - exp;
        let h = mant >>> shift;
        if (mant >>> shift - 1 & 1) h += 1;
        out[i] = sign | h;
      }
    } else {
      let h = exp << 10 | mant >> 13;
      if (mant & 4096) {
        if ((h & 1) === 1 || (mant & 8191) > 4096) h += 1;
      }
      out[i] = sign | h;
    }
  }
  return out;
}
function f16BitsToF32(src) {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const h = src[i];
    const sign = (h & 32768) << 16;
    const exp = h >> 10 & 31;
    const mant = h & 1023;
    let u;
    if (exp === 0) {
      if (mant === 0) u = sign;
      else {
        let m = mant;
        let e = -14;
        while ((m & 1024) === 0) {
          m <<= 1;
          e--;
        }
        m &= 1023;
        u = sign | e + 127 << 23 | m << 13;
      }
    } else if (exp === 31) {
      u = sign | 2139095040 | mant << 13;
    } else {
      u = sign | exp - 15 + 127 << 23 | mant << 13;
    }
    out[i] = new Float32Array(new Uint32Array([u]).buffer)[0];
  }
  return out;
}
function packedToPlanarF32(packed, H, W, ch, mean, std) {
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
var NativeAiService = class _NativeAiService {
  bundledDir;
  models = /* @__PURE__ */ new Map();
  sessions = /* @__PURE__ */ new Map();
  epCache = /* @__PURE__ */ new Map();
  abort = false;
  /** 选定的 DML 适配器序号（benchmarkDmlDevices 测速后写入；多显卡机器 deviceId:0 常是虚拟显示器/核显） */
  dmlDevice = 0;
  /** 由 worker/主进程在基准测速后写入；设备变更会释放旧会话以便在新适配器重建 */
  setDmlDevice(deviceId) {
    if (!Number.isInteger(deviceId) || deviceId < 0 || deviceId === this.dmlDevice) return;
    this.dmlDevice = deviceId;
    this.releaseAllSessions();
  }
  getDmlDevice() {
    return this.dmlDevice;
  }
  /** 判断是否为显存不足 / GPU 设备丢失类错误（值得释放会话后重建并重试一次） */
  static isDeviceOrOomError(err) {
    const msg = err?.message ?? String(err);
    return /out of memory|\boom\b|device (was )?removed|device lost|gpu instance|d3d|adapter|allocat/i.test(msg);
  }
  constructor(bundledDir) {
    loadNativeDeps();
    this.bundledDir = bundledDir;
    const manifestPath = import_node_path.default.join(bundledDir, "manifest.json");
    if (import_node_fs.default.existsSync(manifestPath)) {
      const man = JSON.parse(import_node_fs.default.readFileSync(manifestPath, "utf-8"));
      for (const m of man.models ?? []) this.models.set(m.featureId, m);
    }
  }
  abortRunning() {
    this.abort = true;
  }
  checkAbort() {
    if (this.abort) {
      this.abort = false;
      throw new Error("AI_OP_CANCELLED");
    }
  }
  modelPath(feature) {
    const m = this.models.get(feature);
    if (!m) throw new Error(`\u5185\u7F6E\u6A21\u578B\u672A\u627E\u5230\uFF1A${feature}\uFF08manifest \u7F3A\u5931\uFF09`);
    const fp = import_node_path.default.join(this.bundledDir, m.file);
    if (!import_node_fs.default.existsSync(fp)) throw new Error(`\u5185\u7F6E\u6A21\u578B\u6587\u4EF6\u7F3A\u5931\uFF1A${m.file}`);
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
  async benchmarkDmlDevices(maxDevice = 3) {
    const fp = this.modelPath("portrait-matting");
    let ortEntry = require.resolve("onnxruntime-node");
    ortEntry = ortEntry.replace(`${import_node_path.default.sep}app.asar${import_node_path.default.sep}`, `${import_node_path.default.sep}app.asar.unpacked${import_node_path.default.sep}`);
    let ortBinDir = "";
    {
      let dir = import_node_path.default.dirname(ortEntry);
      for (let i = 0; i < 7 && dir; i++) {
        const binRoot = import_node_path.default.join(dir, "bin");
        if (import_node_fs.default.existsSync(binRoot)) {
          const walk = (d) => {
            for (const e of import_node_fs.default.readdirSync(d, { withFileTypes: true })) {
              const cp = import_node_path.default.join(d, e.name);
              if (e.isDirectory()) {
                if (import_node_fs.default.readdirSync(cp).some((f) => /\.node$|\.dll$/i.test(f))) return cp;
                const hit2 = walk(cp);
                if (hit2) return hit2;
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
        const parent = import_node_path.default.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    }
    const probePath = import_node_path.default.join(import_node_os.default.tmpdir(), "lumedit-dml-bench.cjs");
    import_node_fs.default.writeFileSync(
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
  await sess.run(feed); // \u5355\u6B21\u63A8\u7406\uFF08\u542B\u9996\u6B21\u5185\u6838\u7F16\u8BD1\uFF09\uFF0C\u574F\u5361 ~75s \u4E0E\u72EC\u663E ~7s \u7684\u5DEE\u8DDD\u5728\u6B64\u62C9\u5F00
  const ms = Date.now() - t0;
  try { await sess.release?.(); } catch (e) {}
  process.stdout.write(JSON.stringify({ ms }));
  process.exit(0);
})().catch((e) => { process.stdout.write(JSON.stringify({ error: String((e && e.message) || e) })); process.exit(1); });
`,
      "utf-8"
    );
    const PROBE_TIMEOUT_MS = 12e4;
    const SLOW_DEVICE_MS = 25e3;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const probeOne = (deviceId) => new Promise((resolve) => {
      let settled = false;
      let stdout = "";
      const finish = (ms, error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(error ? { ms, error } : { ms });
      };
      const child = (0, import_node_child_process.spawn)(process.execPath, [probePath], {
        env: {
          ...process.env,
          // 让打包后的 Electron 可执行以纯 Node 模式运行探针脚本（dev 下 process.execPath 也是 electron）
          ELECTRON_RUN_AS_NODE: "1",
          LB_ORT: ortEntry,
          LB_MODEL: fp,
          LB_DEVICE: String(deviceId),
          ...ortBinDir ? { PATH: `${ortBinDir}${import_node_path.default.delimiter}${process.env.PATH ?? ""}` } : {}
        },
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stderr = "";
      const killTree = () => {
        try {
          if (child.pid) (0, import_node_child_process.execFileSync)("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {
          }
        }
      };
      const timer = setTimeout(() => {
        killTree();
        finish(-1, "timeout");
      }, PROBE_TIMEOUT_MS);
      child.stdout?.on("data", (d) => {
        stdout += d.toString();
      });
      child.stderr?.on("data", (d) => {
        stderr += d.toString();
      });
      child.on("error", () => {
        killTree();
        finish(-1, "spawn-error");
      });
      child.on("exit", (code) => {
        if (settled) return;
        let parsed = null;
        try {
          parsed = stdout.trim() ? JSON.parse(stdout.trim()) : null;
        } catch {
          parsed = null;
        }
        if (parsed && typeof parsed.ms === "number") return finish(parsed.ms);
        if (parsed && parsed.error) return finish(-1, String(parsed.error).slice(-400));
        const last = stderr.trim().split(/\r?\n/).filter(Boolean).pop() || `exit-${code}`;
        finish(-1, last.slice(-400));
      });
    });
    const timings = {};
    const errors = {};
    let best = -1;
    let bestMs = Infinity;
    for (let id = 0; id <= maxDevice; id++) {
      const r = await probeOne(id);
      const ok = r.ms >= 0 && r.ms <= SLOW_DEVICE_MS;
      timings[id] = ok ? r.ms : -1;
      if (r.error) errors[id] = r.error;
      if (ok && r.ms < bestMs) {
        bestMs = r.ms;
        best = id;
      }
      await sleep(r.error === "timeout" || r.error === "spawn-error" ? 6e3 : 3500);
    }
    try {
      import_node_fs.default.unlinkSync(probePath);
    } catch {
    }
    if (best < 0) best = 0;
    this.setDmlDevice(best);
    return { deviceId: best, timings, errors };
  }
  /** 每个模型的执行提供方（deviceId 经基准测速选定，可用 LUMEDIT_DML_DEVICE 覆盖） */
  epFor(feature) {
    const dev = this.dmlDevice;
    if (feature === "denoise") {
      return process.env.LUMEDIT_DENOISE_EP === "cpu" ? ["cpu"] : ["webgpu", "cpu"];
    }
    return [{ name: "dml", deviceId: dev }, "cpu"];
  }
  /** 常驻会话上限：超过后淘汰最久未用的会话，把同时驻留的 DML 工作区控制在显存内 */
  static MAX_SESSIONS = 2;
  touchSession(feature) {
    const sess = this.sessions.get(feature);
    if (!sess) return;
    this.sessions.delete(feature);
    this.sessions.set(feature, sess);
  }
  async getSession(feature, onProgress) {
    const cached = this.sessions.get(feature);
    if (cached) {
      this.touchSession(feature);
      return cached;
    }
    onProgress?.({ phase: "load", feature, ratio: 0, message: "\u52A0\u8F7D\u6A21\u578B" });
    const fp = this.modelPath(feature);
    const eps = this.epFor(feature);
    let lastErr = null;
    for (const ep of eps) {
      try {
        const level = feature === "portrait-matting" ? "all" : "basic";
        const opt = {
          executionProviders: typeof ep === "string" ? [ep] : [ep],
          graphOptimizationLevel: level
        };
        const sess = await ort.InferenceSession.create(fp, opt);
        this.sessions.set(feature, sess);
        this.epCache.set(feature, typeof ep === "string" ? ep : ep.name);
        while (this.sessions.size > _NativeAiService.MAX_SESSIONS) {
          const oldest = this.sessions.keys().next().value;
          if (oldest === void 0 || oldest === feature) break;
          await this.releaseFeature(oldest);
        }
        onProgress?.({ phase: "load", feature, ratio: 1, message: "\u6A21\u578B\u5C31\u7EEA" });
        return sess;
      } catch (e) {
        lastErr = e;
      }
    }
    throw new Error(`\u6A21\u578B\u52A0\u8F7D\u5931\u8D25\uFF08${feature}\uFF09\uFF1A${lastErr?.message ?? lastErr}`);
  }
  // ---------------- 公共：顺序执行一组操作 ----------------
  async processOps(input, ops, onProgress) {
    this.abort = false;
    {
      let cur = input;
      let info = await sharp(cur).metadata();
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        const sub = (p) => onProgress?.({ ...p, ratio: (i + p.ratio) / ops.length, message: p.message });
        const r = await this.runOne(cur, op, sub);
        cur = r.buffer;
        info = await sharp(cur).metadata();
        this.checkAbort();
      }
      const meta = await sharp(cur).metadata();
      return {
        buffer: cur,
        mime: ops.some((o) => o.feature === "portrait-matting" && (o.background ?? "transparent") === "transparent") ? "image/png" : meta.format === "png" ? "image/png" : "image/jpeg",
        width: meta.width ?? info.width ?? 0,
        height: meta.height ?? info.height ?? 0,
        channels: meta.channels === 4 ? 4 : 3
      };
    }
  }
  async runOne(input, op, onProgress) {
    const strength = op.strength ?? 1;
    switch (op.feature) {
      case "portrait-matting":
        return this.runPortrait(input, strength, op.background ?? "transparent", onProgress);
      case "denoise":
        return this.runDenoise(input, strength, op.longEdge ?? 2048, onProgress);
      case "super-res":
        return this.runSuperRes(input, op.scale ?? 2, op.strength ?? 1, onProgress, op.longEdge);
      case "inpaint":
        return this.runInpaint(input, op.mask, strength, onProgress);
      case "sharpen":
        return this.runSharpen(input, strength, onProgress, op.longEdge);
      default:
        throw new Error("\u672A\u77E5 AI \u64CD\u4F5C\uFF1A" + String(op.feature));
    }
  }
  async decodeRGB(input, longEdge) {
    let img = sharp(input).rotate();
    const meta = await img.metadata();
    let w = meta.width;
    let h = meta.height;
    if (longEdge && Math.max(w, h) > longEdge) {
      const k = longEdge / Math.max(w, h);
      w = Math.round(w * k);
      h = Math.round(h * k);
      img = img.resize(w, h, { fit: "fill" });
    }
    const { data, info } = await img.removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  }
  // ---------------- 人像抠图（BiRefNet） ----------------
  async runPortrait(input, strength, background, onProgress) {
    const sess = await this.getSession("portrait-matting", onProgress);
    const meta = await sharp(input).rotate().metadata();
    const W = meta.width;
    const H = meta.height;
    const small = await sharp(input).rotate().removeAlpha().resize(MODEL_SIZE, MODEL_SIZE, { fit: "fill" }).raw().toBuffer();
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    const tensor = packedToPlanarF32(small, MODEL_SIZE, MODEL_SIZE, 3, mean, std);
    onProgress?.({ phase: "process", feature: "portrait-matting", ratio: 0.15 });
    const feed = { input_image: new ort.Tensor("float32", tensor, [1, 3, MODEL_SIZE, MODEL_SIZE]) };
    onProgress?.({ phase: "process", feature: "portrait-matting", ratio: 0.3 });
    const out = await sess.run(feed);
    const rawOut = out.output_image.data;
    const is16 = out.output_image.type === "float16" || rawOut instanceof Uint16Array;
    const logitF32 = is16 ? f16BitsToF32(rawOut) : rawOut;
    const alphaSmall = Buffer.alloc(MODEL_SIZE * MODEL_SIZE);
    for (let i = 0; i < logitF32.length; i++) {
      let a = sigmoid(logitF32[i]);
      a = clamp01((a - (1 - strength)) / Math.max(1e-4, strength));
      alphaSmall[i] = Math.round(clamp01(a) * 255);
    }
    const alphaFull = await sharp(alphaSmall, { raw: { width: MODEL_SIZE, height: MODEL_SIZE, channels: 1 } }).greyscale().resize(W, H, { fit: "fill" }).raw().toBuffer();
    const orig = await sharp(input).rotate().removeAlpha().raw().toBuffer();
    this.checkAbort();
    if (background === "transparent") {
      const rgba = Buffer.alloc(W * H * 4);
      for (let p = 0; p < W * H; p++) {
        rgba[p * 4] = orig[p * 3];
        rgba[p * 4 + 1] = orig[p * 3 + 1];
        rgba[p * 4 + 2] = orig[p * 3 + 2];
        rgba[p * 4 + 3] = alphaFull[p];
      }
      const buffer2 = await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toBuffer();
      return { buffer: buffer2 };
    }
    if (background === "blur") {
      const radius = Math.max(8, Math.min(42, Math.round(Math.max(W, H) * 0.012)));
      const bgBlur = await sharp(orig, { raw: { width: W, height: H, channels: 3 } }).blur(radius).raw().toBuffer();
      const rgbBlur = Buffer.alloc(W * H * 3);
      for (let p = 0; p < W * H; p++) {
        const a = alphaFull[p] / 255;
        for (let c = 0; c < 3; c++) rgbBlur[p * 3 + c] = Math.round(orig[p * 3 + c] * a + bgBlur[p * 3 + c] * (1 - a));
      }
      const buffer2 = await sharp(rgbBlur, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
      return { buffer: buffer2 };
    }
    const bg = background === "white" ? 255 : 0;
    const rgb = Buffer.alloc(W * H * 3);
    for (let p = 0; p < W * H; p++) {
      const a = alphaFull[p] / 255;
      for (let c = 0; c < 3; c++) rgb[p * 3 + c] = Math.round(orig[p * 3 + c] * a + bg * (1 - a));
    }
    const buffer = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
    return { buffer };
  }
  // ---------------- AI 降噪（SCUNet，512 分块 + 余弦窗加权，pad 到 64 倍数） ----------------
  async runDenoise(input, strength, longEdge, onProgress) {
    const sess = await this.getSession("denoise", onProgress);
    const dec = await this.decodeRGB(input, longEdge);
    const { data, width: W, height: H } = dec;
    const T = 512;
    const O = 64;
    const acc = new Float32Array(W * H * 3);
    const wacc = new Float32Array(W * H);
    const win = new Float32Array(T * T);
    for (let y = 0; y < T; y++) {
      for (let x = 0; x < T; x++) {
        const wx = 0.5 - 0.5 * Math.cos(Math.PI * x / (T - 1));
        const wy = 0.5 - 0.5 * Math.cos(Math.PI * y / (T - 1));
        win[y * T + x] = wx * wy;
      }
    }
    const xs = [];
    const ys = [];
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
    onProgress?.({ phase: "process", feature: "denoise", ratio: 0.05, message: this.epCache.get("denoise") });
    for (const sy of ys) {
      for (const sx of xs) {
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
        const out = await sess.run({ image: new ort.Tensor("float32", planar, [1, 3, T, T]) });
        this.checkAbort();
        const key = Object.keys(out)[0];
        const den = out[key].data;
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
        onProgress?.({ phase: "tile", feature: "denoise", ratio: done / total });
      }
    }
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
    const meta = await sharp(input).rotate().metadata();
    const OW = meta.width;
    const OH = meta.height;
    let s = sharp(mixed, { raw: { width: W, height: H, channels: 3 } });
    if (OW !== W || OH !== H) s = s.resize(OW, OH, { fit: "fill" });
    const buffer = await s.jpeg({ quality: 93 }).toBuffer();
    return { buffer };
  }
  // ---------------- 生成式移除（MI-GAN，bbox 裁剪到 512） ----------------
  async runInpaint(input, maskBuf, strength, onProgress) {
    if (!maskBuf) throw new Error("\u751F\u6210\u5F0F\u79FB\u9664\u9700\u8981\u6D82\u62B9\u8499\u7248");
    const sess = await this.getSession("inpaint", onProgress);
    const meta = await sharp(input).rotate().metadata();
    const W = meta.width;
    const H = meta.height;
    const maskGray = await sharp(Buffer.from(maskBuf)).rotate().resize(W, H, { fit: "fill" }).ensureAlpha().raw().toBuffer();
    let minX = W, minY = H, maxX = -1, maxY = -1, count = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const v = Math.max(maskGray[i], maskGray[i + 1], maskGray[i + 2]);
        if (v > 128) {
          count++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (count < 4) return { buffer: input };
    onProgress?.({ phase: "process", feature: "inpaint", ratio: 0.31, message: `diag W=${W} H=${H} holes=${count} bbox=${minX},${minY},${maxX},${maxY}` });
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    let crop = Math.max(256, Math.min(512, Math.ceil(Math.max(bw, bh) * 1.6 / 32) * 32));
    let scale = 1;
    if (Math.max(bw, bh) > crop) {
      scale = crop / Math.max(bw, bh);
    }
    const cw = crop;
    const ch = crop;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    let left = Math.round(cx - cw / (2 * scale));
    let top = Math.round(cy - ch / (2 * scale));
    let srcW = Math.round(cw / scale);
    let srcH = Math.round(ch / scale);
    left = Math.max(0, Math.min(W - srcW, left));
    top = Math.max(0, Math.min(H - srcH, top));
    srcW = Math.min(srcW, W - left);
    srcH = Math.min(srcH, H - top);
    const orig = await sharp(input).rotate().removeAlpha().raw().toBuffer();
    const region = Buffer.alloc(srcW * srcH * 3);
    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        const sp = ((top + y) * W + (left + x)) * 3;
        const dp = (y * srcW + x) * 3;
        region[dp] = orig[sp];
        region[dp + 1] = orig[sp + 1];
        region[dp + 2] = orig[sp + 2];
      }
    }
    const regionMask = Buffer.alloc(srcW * srcH);
    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        const gi = ((top + y) * W + (left + x)) * 4;
        const v = Math.max(maskGray[gi], maskGray[gi + 1], maskGray[gi + 2]);
        regionMask[y * srcW + x] = v > 128 ? 255 : 0;
      }
    }
    const img512 = await sharp(region, { raw: { width: srcW, height: srcH, channels: 3 } }).resize(crop, crop, { fit: "fill" }).raw().toBuffer();
    const mask512 = await sharp(regionMask, { raw: { width: srcW, height: srcH, channels: 1 } }).greyscale().resize(crop, crop, { fit: "fill", kernel: "nearest" }).raw().toBuffer();
    onProgress?.({ phase: "process", feature: "inpaint", ratio: 0.3 });
    const imgNchw = new Uint8Array(3 * crop * crop);
    const maskNchw = new Uint8Array(crop * crop);
    for (let p = 0; p < crop * crop; p++) {
      imgNchw[p] = img512[p * 3];
      imgNchw[crop * crop + p] = img512[p * 3 + 1];
      imgNchw[2 * crop * crop + p] = img512[p * 3 + 2];
      maskNchw[p] = process.env.LUMEDIT_INPAINT_INVERT ? 255 - mask512[p] : mask512[p];
    }
    const out = await sess.run({
      image: new ort.Tensor("uint8", imgNchw, [1, 3, crop, crop]),
      mask: new ort.Tensor("uint8", maskNchw, [1, 1, crop, crop])
    });
    this.checkAbort();
    const res = out.result?.data ?? out[Object.keys(out)[0]].data;
    const res512 = Buffer.alloc(crop * crop * 3);
    for (let p = 0; p < crop * crop; p++) {
      res512[p * 3] = res[p];
      res512[p * 3 + 1] = res[crop * crop + p];
      res512[p * 3 + 2] = res[2 * crop * crop + p];
    }
    {
      const info = Object.keys(out).map((k) => `${k}:${out[k].type}[${(out[k].dims ?? []).join("x")}]`).join(",");
      let md = 0;
      for (let p = 0; p < crop * crop; p++) {
        for (let c = 0; c < 3; c++) md += Math.abs(res512[p * 3 + c] - img512[p * 3 + c]);
      }
      md /= crop * crop * 3;
      onProgress?.({ phase: "process", feature: "inpaint", ratio: 0.32, message: `mi keys=${info} outMeanDiff=${md.toFixed(2)} crop=${crop}` });
      if (process.env.LUMEDIT_MIGAN_DUMP) {
        const dir = process.env.LUMEDIT_MIGAN_DUMP;
        await sharp(img512, { raw: { width: crop, height: crop, channels: 3 } }).png().toFile(`${dir}/migan_img.png`);
        await sharp(mask512, { raw: { width: crop, height: crop, channels: 1 } }).png().toFile(`${dir}/migan_mask.png`);
        await sharp(res512, { raw: { width: crop, height: crop, channels: 3 } }).png().toFile(`${dir}/migan_out.png`);
      }
    }
    const regionOut = await sharp(res512, { raw: { width: crop, height: crop, channels: 3 } }).resize(srcW, srcH, { fit: "fill" }).raw().toBuffer();
    const fullMaskBack = await sharp(regionMask, { raw: { width: srcW, height: srcH, channels: 1 } }).greyscale().resize(srcW, srcH, { fit: "fill", kernel: "nearest" }).blur(3).raw().toBuffer();
    const finalBuf = Buffer.from(orig);
    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        const dp = (y * srcW + x) * 3;
        const gp = ((top + y) * W + (left + x)) * 3;
        let a = fullMaskBack[y * srcW + x] / 255 * strength;
        a = clamp01(a);
        finalBuf[gp] = Math.round(orig[gp] * (1 - a) + regionOut[dp] * a);
        finalBuf[gp + 1] = Math.round(orig[gp + 1] * (1 - a) + regionOut[dp + 1] * a);
        finalBuf[gp + 2] = Math.round(orig[gp + 2] * (1 - a) + regionOut[dp + 2] * a);
      }
    }
    const buffer = await sharp(finalBuf, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 93 }).toBuffer();
    if (process.env.LUMEDIT_MIGAN_DUMP) {
      const dir = process.env.LUMEDIT_MIGAN_DUMP;
      await sharp(regionMask, { raw: { width: srcW, height: srcH, channels: 1 } }).png().toFile(`${dir}/migan_regionMask.png`);
      await sharp(fullMaskBack, { raw: { width: srcW, height: srcH, channels: 1 } }).png().toFile(`${dir}/migan_fullMaskBack.png`);
      await sharp(regionOut, { raw: { width: srcW, height: srcH, channels: 3 } }).png().toFile(`${dir}/migan_regionOut.png`);
      await sharp(finalBuf, { raw: { width: W, height: H, channels: 3 } }).extract({ left, top, width: srcW, height: srcH }).png().toFile(`${dir}/migan_finalcrop.png`);
      let wSum = 0, wN = 0, wCnt = 0, roDiff = 0, roAll = 0, finDiff = 0, finN = 0;
      const regionOrig = region;
      for (let y = 0; y < srcH; y++) for (let x = 0; x < srcW; x++) {
        const di = (y * srcW + x) * 3;
        const a = fullMaskBack[y * srcW + x];
        wSum += a;
        wN++;
        if (a > 128) {
          wCnt++;
          roDiff += Math.abs(regionOut[di] - regionOrig[di]) + Math.abs(regionOut[di + 1] - regionOrig[di + 1]) + Math.abs(regionOut[di + 2] - regionOrig[di + 2]);
        }
        roAll += Math.abs(regionOut[di] - regionOrig[di]) + Math.abs(regionOut[di + 1] - regionOrig[di + 1]) + Math.abs(regionOut[di + 2] - regionOrig[di + 2]);
      }
      let cMinX = W, cMinY = H, cMaxX = -1, cMaxY = -1, cCnt = 0;
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        const gi = (y * W + x) * 3;
        const d = Math.abs(finalBuf[gi] - orig[gi]) + Math.abs(finalBuf[gi + 1] - orig[gi + 1]) + Math.abs(finalBuf[gi + 2] - orig[gi + 2]);
        finDiff += d;
        finN++;
      }
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const gi = (y * W + x) * 3;
        const d = Math.abs(finalBuf[gi] - orig[gi]) + Math.abs(finalBuf[gi + 1] - orig[gi + 1]) + Math.abs(finalBuf[gi + 2] - orig[gi + 2]);
        if (d > 24) {
          cCnt++;
          if (x < cMinX) cMinX = x;
          if (x > cMaxX) cMaxX = x;
          if (y < cMinY) cMinY = y;
          if (y > cMaxY) cMaxY = y;
        }
      }
      onProgress?.({ phase: "process", feature: "inpaint", ratio: 0.33, message: `maskAvg=${(wSum / wN).toFixed(1)} wCnt=${wCnt} roWhite=${(roDiff / 3 / Math.max(1, wCnt)).toFixed(2)} roAll=${(roAll / 3 / wN).toFixed(2)} finBbox=${(finDiff / 3 / finN).toFixed(2)} changed=${cCnt} changedBox=${cMinX},${cMinY},${cMaxX},${cMaxY} want=${minX},${minY},${maxX},${maxY} L/T=${left},${top} src=${srcW}x${srcH}` });
    }
    return { buffer };
  }
  // ---------------- 分块超分（Real-ESRGAN x4 fp16） ----------------
  async runSuperRes(input, scale, strength, onProgress, longEdge) {
    const origMeta = await sharp(input).rotate().metadata();
    const OW = origMeta.width;
    const OH = origMeta.height;
    const dec = await this.decodeRGB(input, longEdge);
    const { data, width: W, height: H } = dec;
    const T = 256;
    const O = 32;
    const s = 4;
    const outW = W * s;
    const outH = H * s;
    const acc = new Float32Array(outW * outH * 3);
    const wacc = new Float32Array(outW * outH);
    const win = new Float32Array(T * T);
    for (let y = 0; y < T; y++) {
      for (let x = 0; x < T; x++) {
        const wx = 0.5 - 0.5 * Math.cos(Math.PI * x / (T - 1));
        const wy = 0.5 - 0.5 * Math.cos(Math.PI * y / (T - 1));
        win[y * T + x] = wx * wy;
      }
    }
    const xs = [];
    const ys = [];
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
    let sess = await this.getSession("super-res", onProgress);
    const runTile = async (f16) => {
      const makeFeed = () => ({
        input: new ort.Tensor("float16", f16, [1, 3, T, T])
      });
      try {
        return await sess.run(makeFeed());
      } catch (err) {
        if (!_NativeAiService.isDeviceOrOomError(err)) throw err;
        this.releaseAllSessions();
        sess = await this.getSession("super-res", onProgress);
        return await sess.run(makeFeed());
      }
    };
    const sample = (sx, sy) => {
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
        const f16out = out[outKey].data;
        const rgb = f16BitsToF32(f16out);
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
        onProgress?.({ phase: "tile", feature: "super-res", ratio: done / total });
      }
    }
    const packed = Buffer.alloc(outW * outH * 3);
    for (let p = 0; p < outW * outH; p++) {
      const w = wacc[p] || 1;
      for (let c = 0; c < 3; c++) packed[p * 3 + c] = Math.round(clamp01(acc[p * 3 + c] / w) * 255);
    }
    const fw = scale === 4 ? outW : scale === 2 ? W * 2 : OW;
    const fh = scale === 4 ? outH : scale === 2 ? H * 2 : OH;
    let finalPacked = packed;
    if (fw !== outW || fh !== outH) {
      finalPacked = await sharp(packed, { raw: { width: outW, height: outH, channels: 3 } }).resize(fw, fh, { fit: "fill" }).raw().toBuffer();
    }
    if (scale === 1 && strength < 0.999 && fw === W && fh === H) {
      for (let i = 0; i < W * H * 3; i++) {
        finalPacked[i] = Math.round(data[i] * (1 - strength) + finalPacked[i] * strength);
      }
    }
    const buffer = await sharp(finalPacked, { raw: { width: fw, height: fh, channels: 3 } }).jpeg({ quality: 94 }).toBuffer();
    return { buffer };
  }
  // ---------------- AI 锐化（QuickSRNet，固定 128→512 分块后缩回） ----------------
  async runSharpen(input, strength, onProgress, longEdge) {
    const sess = await this.getSession("sharpen", onProgress);
    const origMeta = await sharp(input).rotate().metadata();
    const OW = origMeta.width;
    const OH = origMeta.height;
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
        const wx = 0.5 - 0.5 * Math.cos(Math.PI * x / (T - 1));
        const wy = 0.5 - 0.5 * Math.cos(Math.PI * y / (T - 1));
        win[y * T + x] = wx * wy;
      }
    }
    const xs = [];
    const ys = [];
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
    const sample = (sx, sy) => {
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
        const out = await sess.run({ image: new ort.Tensor("float32", planar, [1, 3, T, T]) });
        this.checkAbort();
        const o = out.upscaled_image?.data ?? out[Object.keys(out)[0]].data;
        const rgb = o;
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
        onProgress?.({ phase: "tile", feature: "sharpen", ratio: done / total });
      }
    }
    const up = Buffer.alloc(outW * outH * 3);
    for (let p = 0; p < outW * outH; p++) {
      const w = wacc[p] || 1;
      for (let c = 0; c < 3; c++) up[p * 3 + c] = Math.round(clamp01(acc[p * 3 + c] / w) * 255);
    }
    const sharpened = await sharp(up, { raw: { width: outW, height: outH, channels: 3 } }).resize(W, H, { fit: "fill" }).raw().toBuffer();
    const mixed = Buffer.alloc(W * H * 3);
    for (let p = 0; p < W * H * 3; p++) mixed[p] = Math.round(data[p] * (1 - strength) + sharpened[p] * strength);
    let outSharp = sharp(mixed, { raw: { width: W, height: H, channels: 3 } });
    if (OW !== W || OH !== H) outSharp = outSharp.resize(OW, OH, { fit: "fill" });
    const buffer = await outSharp.jpeg({ quality: 93 }).toBuffer();
    return { buffer };
  }
  /** 释放单个功能的推理会话（归还其 DML/WebGPU 工作区与显存），下次使用时重建 */
  async releaseFeature(feature) {
    const sess = this.sessions.get(feature);
    if (!sess) return;
    this.sessions.delete(feature);
    try {
      await sess.release?.();
    } catch {
    }
  }
  /** 释放全部推理会话。RTX3060 12GB 实测单个 RealESRGAN DML 会话工作区即可达数 GB，
   *  多个模型会话常驻会叠加超显存导致设备丢失/主进程崩溃，故每次 processOps 结束即归还。 */
  releaseAllSessions() {
    for (const sess of this.sessions.values()) {
      try {
        sess.release?.();
      } catch {
      }
    }
    this.sessions.clear();
  }
  dispose() {
    this.releaseAllSessions();
  }
};
var __aiTestUtils = { f32ToF16Bits, f16BitsToF32, packedToPlanarF32, modelFileHash(f) {
  return (0, import_node_crypto.createHash)("sha256").update(import_node_fs.default.readFileSync(f)).digest("hex");
} };
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  NativeAiService,
  __aiTestUtils
});
