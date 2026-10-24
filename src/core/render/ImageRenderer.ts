import type { RenderStage, RenderContext } from './RenderStage';
import type { EditParams } from '@/types/EditParams';
import { cloneParams, defaultEditParams } from '@/types/EditParams';
import { BlitProgram } from './BlitProgram';
import { runPipeline } from './renderPipeline';
import {
  attachTextureToFBO,
  bitmapToTextureSource,
  detectFloatRenderTarget,
  readFramebufferBytes,
  type TargetFormat,
} from './gpuUtils';
import { TexturePool, releaseTarget } from './texturePool';
import { SoftProofStage } from './stages/SoftProofStage';
import { HistogramAnalyzer, type AnalysisResult } from '../analysis/HistogramAnalyzer';
import { RawInputController, type RawRenderSource, type RawFloatFrame } from './rawInput';
import { detectRenderCapabilities, type RawRenderDecision, type RawRenderBudget } from './gpuCapabilities';
import { convertRawWorkingInput, disposeRawWorkingInput } from './rawWorkingInput';

/** readOutputPixels 的返回块：顶部原点 RGBA8 */
export interface OutputPixelBlock {
  data: Uint8Array;
  width: number;
  height: number;
}

/**
 * 出图后分析（直方图 / 示波器）的最小推送间隔。
 * readPixels 是同步停顿，analyzePixels + analyzeScopes 在 256×256 上是两趟 6.5 万像素
 * 循环（后者还带逐像素 Cb/Cr），逐帧做会明显拖慢滑块拖动；因此限流到 ~10Hz。
 */
const ANALYSIS_INTERVAL_MS = 100;
/** 分析采样宽度，与 HistogramAnalyzer.SAMPLE_SIZE 一致 */
const ANALYSIS_SAMPLE_W = 256;

export class ImageRenderer {
  private readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private readonly context: RenderContext;

  private stages: RenderStage[] = [];
  private params: EditParams = cloneParams(defaultEditParams);

  private readonly blit = new BlitProgram();
  /**
   * 软打样：只在「上屏那一刻」跑，不进管线输出纹理。
   * 这样直方图 / 示波器 / 吸管读到的始终是真实调色结果，不会被打样模拟和洋红高亮污染。
   */
  private readonly softProofStage = new SoftProofStage();
  /** 软打样借出纹理的尺寸（归还池时要与原尺寸一致） */
  private proofW = 0;
  private proofH = 0;
  private inputBitmap: ImageBitmap | null = null;
  private inputSourceCanvas: OffscreenCanvas | null = null;
  private inputTexture: WebGLTexture | null = null;
  private rawSource: RawRenderSource | null = null;
  private rawInput: RawInputController | null = null;
  private rawFrame: RawFloatFrame | null = null;
  private rawDecision: RawRenderDecision | null = null;
  private rawBudget: RawRenderBudget = { maxBytes: 64 * 1024 * 1024 };
  private rawGeneration = 0;
  private currentTexture: WebGLTexture | null = null;
  private inputW = 0;
  private inputH = 0;
  private outW = 0;
  private outH = 0;
  private compareOriginal = false;
  /** 分屏对比：左半画原图，splitX ∈ (0,1) 为分割线位置 */
  private splitEnabled = false;
  private splitX = 0.5;
  private readonly restoreHooks: Array<() => void> = [];
  /** 中间纹理池：拖动滑块时逐帧复用，不再反复分配/销毁全分辨率纹理 */
  private pool: TexturePool | null = null;
  /** 中间渲染目标格式：支持浮点颜色缓冲时用 RGBA16F（高精度），否则回退 RGBA8 */
  private targetFormat: TargetFormat = 'rgba8';
  /** rAF 合帧：一帧内的多次 setParams 只跑一次管线 */
  private rafPending = false;
  /**
   * 等待下一次实际渲染的最新参数。
   *
   * slider 的 input 事件可在一个屏幕帧内触发多次。原先每次事件都会立刻深拷贝完整
   * EditParams，即使后面的 rAF 只会渲染最后一个状态；把拷贝延后到真正出图前，可以
   * 去掉这些必然被覆盖的 CPU 分配，同时仍在渲染边界取得独立快照。
   */
  private pendingParams: EditParams | null = null;
  /** 当前视图缩放（stage CSS transform 中的 scale），决定 canvas 物理缓冲需要的像素密度 */
  private viewScale = 1;
  /** 上下文丢失时刻（performance.now()）；0 表示未丢失。用于判断是否「丢了再也没回来」 */
  private lostAt = 0;
  /** 出图后分析（直方图 / 示波器）的订阅者与节流状态 */
  private readonly analysisHooks: Array<(block: OutputPixelBlock | null) => void> = [];
  /** 只有可见的分析面板请求时才做同步 readPixels，避免隐藏面板拖慢滑杆预览。 */
  private analysisEnabled = false;
  private analysisTimer: number | null = null;
  private lastAnalysisAt = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;

    const gl = canvas.getContext('webgl2', {
      preserveDrawingBuffer: false,
      antialias: false,
      alpha: false,
    });
    if (!gl) throw new Error('WebGL2 not supported');

    this.gl = gl;
    // 半浮点能力探测：决定整条管线中间纹理的精度（不支持则安全回退 8bit）
    this.targetFormat = detectFloatRenderTarget(gl) ? 'rgba16f' : 'rgba8';
    this.context = { gl, width: 0, height: 0, targetFormat: this.targetFormat, purpose: 'preview' };

    // 必须 preventDefault，否则上下文永久销毁
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
  }

  /** WebGL2 是否可用（供 UI 在构造前友好探测） */
  static isSupported(): boolean {
    try {
      const c = document.createElement('canvas');
      return !!c.getContext('webgl2');
    } catch {
      return false;
    }
  }

  private stageChanged = false;

  setStages(stages: RenderStage[]): void {
    const before = this.stages.map((s) => s.name).join('>');
    const after = stages.map((s) => s.name).join('>');
    this.stageChanged = before !== after;
    this.stages = stages;
  }

  /** 输入图（Orientation 校正后）尺寸 */
  getInputSize(): { width: number; height: number } {
    return { width: this.inputW, height: this.inputH };
  }

  /** 最近一次管线输出尺寸（几何变换后），供 overlay 定位 */
  getOutputSize(): { width: number; height: number } {
    return { width: this.outW, height: this.outH };
  }

  getGLContext(): WebGL2RenderingContext | null {
    return this.gl;
  }

  /** 中间纹理池的显存核算（诊断 / 回归断言用；未初始化时为 null） */
  getPoolStats(): { liveCount: number; liveBytes: number; peakBytes: number; freeCount: number } | null {
    if (!this.pool) return null;
    return {
      liveCount: this.pool.liveCount,
      liveBytes: this.pool.liveBytes,
      peakBytes: this.pool.peakBytes,
      freeCount: this.pool.freeCount,
    };
  }

  /** 重置显存峰值统计 */
  resetPoolPeak(): void {
    this.pool?.resetPeak();
  }

  getStage<T extends RenderStage>(name: string): T | undefined {
    return this.stages.find((s) => s.name === name) as T | undefined;
  }

  /** 注册上下文恢复后的资源重建钩子（如重新喂入外部 LUT 数据） */
  onRestored(hook: () => void): void {
    this.restoreHooks.push(hook);
  }

  /**
   * 注册「出图后」的分析钩子：节流推送当前渲染输出（调色后）的降采样像素。
   * block 为 null 表示上下文失效或无图可分析，消费方应据此清空显示。
   */
  onAnalysis(hook: (block: OutputPixelBlock | null) => void): void {
    this.analysisHooks.push(hook);
  }

  /** 切换分析需求；重新启用时针对当前最新输出补一帧。 */
  setAnalysisEnabled(enabled: boolean): void {
    if (this.analysisEnabled === enabled) return;
    this.analysisEnabled = enabled;
    if (!enabled) {
      this.cancelAnalysis();
      return;
    }
    this.scheduleAnalysis();
  }

  private ensurePool(): void {
    if (!this.gl) return;
    if (!this.pool) this.pool = new TexturePool(this.gl);
    this.context.pool = this.pool;
  }

  setParams(params: EditParams): void {
    this.pendingParams = params;
    this.scheduleRender();
  }

  /** 在实际出图前才固化参数快照，和 rAF 渲染合帧保持同一粒度。 */
  private applyPendingParams(): void {
    if (!this.pendingParams) return;
    this.params = cloneParams(this.pendingParams);
    this.pendingParams = null;
  }

  /** 参数变化经 rAF 合帧：同一帧内滑块的多次响应式触发只跑一次管线 */
  private scheduleRender(): void {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.renderPreview();
    });
    // rAF 兜底：窗口被遮挡/最小化时 rAF 可能不执行，用 setTimeout 避免永久停摆
    // 参考 stageChanged 的写法，确保界面最终能更新
    window.setTimeout(() => {
      if (this.rafPending) {
        this.rafPending = false;
        this.renderPreview();
      }
    }, 100);
  }

  /**
   * 视图缩放变化（滚轮/按钮/重置）：只重算 canvas 物理密度并重绘，不重跑管线。
   * 放大到需要全分辨率细节时，由上层（EditorCanvas）切到高清输入后会触发完整渲染。
   */
  setView(scale: number): void {
    const s = Number.isFinite(scale) ? scale : 1;
    if (Math.abs(this.viewScale - s) < 1e-4) {
      // 即便倍数相同也保证一次重绘（首次/布局变化兜底）
    }
    this.viewScale = s;
    const tex = this.currentTexture ?? this.inputTexture;
    if (this.gl && tex) this.drawToScreen(tex);
  }

  /** 按住显示原图：绕过全部 Stage，直接显示 Orientation 校正后的输入 */
  setCompareOriginal(on: boolean): void {
    if (this.compareOriginal === on) return;
    this.compareOriginal = on;
    this.renderPreview();
  }

  /** 分屏对比开关与分割线位置（0~1，画布宽度比例） */
  setSplit(on: boolean, x = this.splitX): void {
    this.splitEnabled = on && !this.compareOriginal;
    this.splitX = Math.min(0.98, Math.max(0.02, x));
  }

  setInputImage(bitmap: ImageBitmap): void {
    ++this.rawGeneration;
    this.clearRawInput();
    this.setBitmapInput(bitmap);
  }

  private setBitmapInput(bitmap: ImageBitmap): void {
    if (this.inputBitmap) {
      this.inputBitmap.close();
    }
    // 高清级（放大看清细节时）中间纹理体积随像素线性增长：把空闲桶压到 1 张，
    // 回到常规预览级再恢复预分配，兼顾流畅与显存。
    this.ensurePool();
    this.pool?.setMaxFree(bitmap.width > 2600 ? 1 : 3);
    // 归还上一张图的结果纹理（否则换图后池外泄漏），再清引用
    if (this.currentTexture && this.currentTexture !== this.inputTexture && this.pool) {
      releaseTarget(this.context, this.currentTexture, this.outW, this.outH);
    }
    this.currentTexture = null;
    this.inputBitmap = bitmap;
    this.uploadInputTexture();
    this.renderPreview();
  }

  private clearRawInput(): void {
    if (this.currentTexture && this.currentTexture !== this.inputTexture) {
      releaseTarget(this.context, this.currentTexture, this.outW, this.outH);
      this.currentTexture = null;
    }
    if (this.rawFrame?.texture === this.inputTexture) {
      this.inputTexture = null;
      this.currentTexture = null;
    }
    this.rawFrame = null;
    this.rawInput?.dispose(); this.rawInput = null; this.rawSource = null; this.rawDecision = null;
    this.context.rawLinearInput = false;
    this.context.rawRenderMode = undefined; this.context.rawRenderReason = undefined;
  }

  getRawRenderDecision(): RawRenderDecision | null { return this.rawDecision; }

  /**
   * Warm a bounded RAW viewport without replacing the renderer's active input.
   * The temporary controller and texture are always released before returning.
   */
  async preflightRawSource(source: RawRenderSource, budget: RawRenderBudget = this.rawBudget): Promise<void> {
    if (!this.gl) throw new Error('RAW renderer context unavailable');
    const gl = this.gl;
    this.ensurePool();
    const controller = new RawInputController(gl, this.pool!, source, detectRenderCapabilities(gl), budget);
    try {
      const width = Math.min(source.manifest.width, 512);
      const height = Math.min(source.manifest.height, 512);
      const frame = await controller.requestViewport({ x: 0, y: 0, width, height, overlap: 0 }, 1);
      if (frame.kind === 'float') frame.release();
      if (this.gl !== gl) throw new Error('RAW renderer context changed during preflight');
    } finally {
      controller.dispose();
    }
  }

  /**
   * Adopt a committed Task4 source. Caller retains ownership of its display-only
   * preview. Full-image fit uses a bounded float atlas, so all existing normalized
   * geometry/mask coordinates remain valid. Detail consumers use RawInputController
   * viewports; they must retain sourceRect when positioning a regional atlas.
   */
  async setRawSource(source: RawRenderSource, budget: RawRenderBudget = this.rawBudget): Promise<void> {
    const generation = ++this.rawGeneration;
    this.clearRawInput();
    if (!this.gl) throw new Error('RAW renderer context unavailable');
    const gl = this.gl;
    this.ensurePool();
    const controller = new RawInputController(gl, this.pool!, source, detectRenderCapabilities(gl), budget);
    this.rawInput = controller; this.rawSource = source; this.rawBudget = budget;
    this.rawDecision = controller.decision;
    const frame = await controller.requestViewport({ x: 0, y: 0, width: source.manifest.width,
      height: source.manifest.height, overlap: 0 }, 1);
    if (generation !== this.rawGeneration || this.gl !== gl) {
      if (frame.kind === 'float') frame.release();
      return;
    }
    if (frame.kind === 'preview') {
      const bitmap = await createImageBitmap(frame.preview);
      if (generation !== this.rawGeneration || this.gl !== gl) { bitmap.close(); return; }
      this.setBitmapInput(bitmap);
    } else {
      // A legacy frame may have rendered during the awaited tile read. Return
      // its latest output using the old size/format before adopting float state.
      if (this.currentTexture && this.currentTexture !== this.inputTexture) {
        releaseTarget(this.context, this.currentTexture, this.outW, this.outH);
      }
      if (this.inputTexture) gl.deleteTexture(this.inputTexture);
      this.inputBitmap?.close(); this.inputBitmap = null; this.inputSourceCanvas = null;
      this.rawFrame = frame; this.inputTexture = frame.texture; this.currentTexture = null;
      this.inputW = frame.width; this.inputH = frame.height;
      this.targetFormat = 'rgba16f'; this.context.targetFormat = 'rgba16f';
      this.context.rawLinearInput = true;
    }
    this.context.rawRenderMode = controller.decision.mode;
    this.context.rawRenderReason = controller.decision.reason;
    this.renderPreview();
  }

  private uploadInputTexture(): void {
    if (!this.gl || !this.inputBitmap) return;

    if (this.inputTexture) {
      this.gl.deleteTexture(this.inputTexture);
      this.inputTexture = null;
    }

    const tex = this.gl.createTexture();
    if (!tex) throw new Error('create input texture failed');

    this.gl.bindTexture(this.gl.TEXTURE_2D, tex);

    // 关键：ANGLE(D3D11) 对 ImageBitmap 源会忽略 UNPACK_FLIP_Y（真机实测上下颠倒），
    // 必须先绘制到 OffscreenCanvas，用 Canvas 源上传 flipY 才生效。
    this.inputSourceCanvas = bitmapToTextureSource(this.inputBitmap);

    // 上传前翻转 Y 轴：匹配 WebGL 纹理坐标原点（左下）与图像像素原点（左上）
    this.gl.pixelStorei(this.gl.UNPACK_FLIP_Y_WEBGL, true);
    this.gl.texImage2D(
      this.gl.TEXTURE_2D,
      0,
      this.gl.RGBA8,
      this.gl.RGBA,
      this.gl.UNSIGNED_BYTE,
      this.inputSourceCanvas
    );
    // 用完立即恢复默认，避免影响后续数据纹理（LUT 等不翻转）
    this.gl.pixelStorei(this.gl.UNPACK_FLIP_Y_WEBGL, false);

    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, this.gl.LINEAR);
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, this.gl.LINEAR);
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE);
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE);
    this.gl.bindTexture(this.gl.TEXTURE_2D, null);

    this.inputTexture = tex;
    this.inputW = this.inputBitmap.width;
    this.inputH = this.inputBitmap.height;
    this.context.width = this.inputBitmap.width;
    this.context.height = this.inputBitmap.height;
  }

  renderPreview(): void {
    if (!this.gl || !this.inputTexture) return;
    this.applyPendingParams();
    this.ensurePool();

    // 旧结果纹理记账（其尺寸 = 上次输出尺寸），新帧就绪后归还池
    const prevTexture = this.currentTexture;
    const prevW = this.outW;
    const prevH = this.outH;

    let texture: WebGLTexture;
    if (this.compareOriginal) {
      this.context.width = this.inputW; this.context.height = this.inputH;
      texture = this.context.rawLinearInput ? convertRawWorkingInput(this.inputTexture, this.context) : this.inputTexture;
      this.outW = this.inputW;
      this.outH = this.inputH;
    } else {
      // 每帧从输入尺寸开始（GeometryStage 会改写 context 尺寸）
      this.context.width = this.inputW;
      this.context.height = this.inputH;
      const out = runPipeline(
        this.gl,
        this.stages,
        this.inputTexture,
        this.params,
        this.context
      );
      texture = out.texture;
      this.outW = this.context.width;
      this.outH = this.context.height;
    }

    if (prevTexture && prevTexture !== this.inputTexture && prevTexture !== texture) {
      releaseTarget(this.context, prevTexture, prevW, prevH);
    }
    this.currentTexture = texture;
    this.drawToScreen(texture);
    this.scheduleAnalysis();

    // 管线构成切换（如进入/退出裁剪）后补一帧：可见窗口由 rAF 及时上屏，
    // 离屏/最小化时 rAF 可能被暂停，用 setTimeout 兜底，避免合成器残留上一条管线的旧帧。
    if (this.stageChanged) {
      this.stageChanged = false;
      const repaint = (): void => {
        const tex = this.currentTexture ?? this.inputTexture;
        if (this.gl && tex) this.drawToScreen(tex);
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(repaint);
      window.setTimeout(repaint, 0);
    }
  }

  /** 释放池内空闲纹理（切换高清级别前后调用，避免新旧两套分辨率纹理同时驻留） */
  trimPool(): void {
    this.pool?.trimFree();
  }

  /** 用最近一次管线结果重绘上屏（不重跑管线），供外部在布局变化后调用 */
  repaint(): void {
    if (!this.gl) return;
    const tex = this.currentTexture ?? this.inputTexture;
    if (!tex) return;
    this.drawToScreen(tex);
  }

  /**
   * 白平衡吸管：画布 CSS 坐标 → 当前输出纹理 5×5 均值取样（0-255）。
   * 复用 drawToScreen 的 contain 映射求 UV；WebGL 原点在左下，Y 需翻转。
   */
  pickColor(cssX: number, cssY: number): { r: number; g: number; b: number } | null {
    const gl = this.gl;
    const tex = this.currentTexture ?? this.inputTexture;
    if (!gl || !tex || !this.currentTexture) return null;

    const dpr = window.devicePixelRatio || 1;
    const px = cssX * dpr;
    const py = cssY * dpr;
    const imgAspect = this.context.width / this.context.height;
    const canvasAspect = this.canvas.width / this.canvas.height;
    let dw = this.canvas.width;
    let dh = this.canvas.height;
    if (imgAspect > canvasAspect) {
      dh = this.canvas.width / imgAspect;
    } else {
      dw = this.canvas.height * imgAspect;
    }
    const ox = (this.canvas.width - dw) / 2;
    const oy = (this.canvas.height - dh) / 2;
    const u = (px - ox) / dw;
    const vf = (py - oy) / dh;
    if (u < 0 || u > 1 || vf < 0 || vf > 1) return null;
    const v = 1 - vf;

    const W = this.context.width;
    const H = this.context.height;
    const size = Math.min(5, W, H);
    if (size <= 0) return null;
    const sx = Math.max(0, Math.min(W - size, Math.round(u * W) - (size >> 1)));
    const sy = Math.max(0, Math.min(H - size, Math.round(v * H) - (size >> 1)));

    let fbo: WebGLFramebuffer | null = null;
    try {
      fbo = attachTextureToFBO(gl, tex);
      // attachTextureToFBO 返回前会解绑，读像素前重新绑定
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      // 管线输出可能是 RGBA16F，必须按目标格式读回（内部统一量化到 0..255）
      const pixels = readFramebufferBytes(gl, sx, sy, size, size, this.targetFormat);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      let r = 0, g = 0, b = 0;
      const n = size * size;
      for (let i = 0; i < n; i++) {
        r += pixels[i * 4];
        g += pixels[i * 4 + 1];
        b += pixels[i * 4 + 2];
      }
      return { r: r / n, g: g / n, b: b / n };
    } catch {
      return null;
    } finally {
      if (fbo) gl.deleteFramebuffer(fbo);
    }
  }

  /**
   * 出图后节流推送分析帧（直方图 / 示波器共用这一次 readback）。
   *
   * 为什么不在 renderPreview 里直接算：拖动滑块时 renderPreview 每帧都跑，而分析含一次
   * 同步 readPixels + 两趟 6.5 万像素循环，逐帧做会明显拖慢交互。这里限流到 ~10Hz，
   * 并用 setTimeout 把工作量挪出 rAF。
   *
   * trailing edge 是天然成立的：定时器到点时才读 currentTexture，拿到的一定是**当时最新**
   * 的管线输出，所以拖动期间被跳过的那些帧不会导致结果滞后；拖动停止后最后那次定时器
   * 必然执行，最终数值精确。
   */
  private scheduleAnalysis(): void {
    if (!this.analysisEnabled || this.analysisHooks.length === 0) return;
    if (this.analysisTimer !== null) return;
    const wait = Math.max(0, ANALYSIS_INTERVAL_MS - (performance.now() - this.lastAnalysisAt));
    this.analysisTimer = window.setTimeout(() => {
      this.analysisTimer = null;
      this.runAnalysis();
    }, wait);
  }

  private runAnalysis(): void {
    this.lastAnalysisAt = performance.now();
    const block = this.gl && !this.isDead() ? this.readOutputPixels(ANALYSIS_SAMPLE_W) : null;
    for (const hook of this.analysisHooks) {
      try {
        hook(block);
      } catch (err) {
        console.warn('[ImageRenderer] analysis hook failed:', err);
      }
    }
  }

  private cancelAnalysis(): void {
    if (this.analysisTimer !== null) {
      window.clearTimeout(this.analysisTimer);
      this.analysisTimer = null;
    }
  }

  /** 自动优化：把当前预览结果降采样到 256×256，返回直方图与图像指标。 */
  async analyzeImage(): Promise<AnalysisResult> {
    const gl = this.gl;
    const texture = this.currentTexture ?? this.inputTexture;
    if (!gl || !texture) throw new Error('[ImageRenderer] no image to analyze');
    const width = texture === this.inputTexture ? this.inputW : this.outW;
    const height = texture === this.inputTexture ? this.inputH : this.outH;
    const analyzer = new HistogramAnalyzer();
    try {
      return analyzer.analyze(gl, texture, width, height);
    } finally {
      analyzer.destroy();
    }
  }

  private drawToScreen(texture: WebGLTexture): void {
    const gl = this.gl;
    if (!gl) return;

    // 1. canvas 物理像素密度（Sony IEDT 式像素级查看的关键）：
    // CSS 尺寸 = stage 的 fit 布局尺寸；stage 被 viewScale 放大，屏幕实际需要
    // css × viewScale × dpr 个物理像素；但不能超过当前纹理的真实分辨率（否则只是拉伸）。
    const dpr = window.devicePixelRatio || 1;
    const cssWidth = Math.max(1, this.canvas.clientWidth);
    const cssHeight = Math.max(1, this.canvas.clientHeight);
    // 被采样纹理的真实分辨率（compareOriginal 时 outW 已等于 inputW）
    const texW = Math.max(1, this.outW || this.inputW);
    const texH = Math.max(1, this.outH || this.inputH);
    const fitW = cssWidth * dpr;
    const dispW = cssWidth * this.viewScale * dpr;

    let pixelWidth: number;
    let pixelHeight: number;
    if (dispW >= texW) {
      // 放大已达到/超过纹理分辨率：canvas 用满纹理像素（最清晰），再往上交给 CSS pixelated
      pixelWidth = texW;
      pixelHeight = texH;
    } else {
      // fit / 中等放大：canvas 物理 = 显示需求（不小于 fit 密度），宽高比跟随 CSS（=图像比例）
      pixelWidth = Math.max(fitW, dispW);
      pixelHeight = pixelWidth * (cssHeight / cssWidth);
    }
    pixelWidth = Math.max(1, Math.floor(pixelWidth));
    pixelHeight = Math.max(1, Math.floor(pixelHeight));

    // 放大到像素级（canvas 已用满纹理分辨率）→ NEAREST 显示锐利像素方块；
    // fit / 缩小 → LINEAR 平滑抗锯齿。
    const magnified = pixelWidth >= texW - 1 && this.viewScale >= 0.999;
    const filter = magnified ? gl.NEAREST : gl.LINEAR;
    // 注意：texParameteri 作用于「当前绑定的纹理」，必须先绑定再设置；
    // 之前误把纹理对象当 target 传入，GL 会报 INVALID_ENUM 且过滤方式始终不生效
    // （放大时仍走 LINEAR 平滑，像素级查看一直是糊的）。
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);

    // CSS 还要把 canvas 继续放大（显示需求超过纹理分辨率）时关闭平滑，呈现像素方块；
    // 否则恢复默认（fit/缩小走浏览器平滑）。
    this.canvas.style.imageRendering = dispW > texW + 1 ? 'pixelated' : 'auto';

    // 2. 同步 canvas 缓冲区尺寸（修改宽高会清空缓冲区，必须紧接着重绘）
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }

    // 3. 绑定默认帧缓冲，全画布清屏（棋盘格由 CSS 背景承担）
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, pixelWidth, pixelHeight);
    gl.clearColor(0.078, 0.082, 0.094, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // 4. contain 模式等比缩放，居中显示
    const imgAspect = this.context.width / this.context.height;
    const canvasAspect = pixelWidth / pixelHeight;

    let drawWidth = pixelWidth;
    let drawHeight = pixelHeight;
    if (imgAspect > canvasAspect) {
      drawHeight = pixelWidth / imgAspect;
    } else {
      drawWidth = pixelHeight * imgAspect;
    }
    const offsetX = Math.floor((pixelWidth - drawWidth) / 2);
    const offsetY = Math.floor((pixelHeight - drawHeight) / 2);

    // 5. 设置绘制视口并输出（软打样只在这一步生效，不写回管线纹理）
    gl.viewport(offsetX, offsetY, drawWidth, drawHeight);
    const shown = this.applySoftProof(texture);
    this.blit.draw(gl, shown);
    if (shown !== texture) releaseTarget(this.context, shown, this.proofW, this.proofH);

    // 6. 分屏对比：左半改画原图（同视口映射，保证对齐）
    if (this.splitEnabled && !this.compareOriginal && this.inputTexture && texture !== this.inputTexture) {
      const cut = Math.floor(pixelWidth * this.splitX);
      if (cut > offsetX) {
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(offsetX, 0, Math.min(pixelWidth, cut) - offsetX, pixelHeight);
        gl.bindTexture(gl.TEXTURE_2D, this.inputTexture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        if (this.context.rawLinearInput) {
          const w = this.context.width, h = this.context.height;
          this.context.width = this.inputW; this.context.height = this.inputH;
          gl.disable(gl.SCISSOR_TEST);
          const original = convertRawWorkingInput(this.inputTexture, this.context);
          // The adapter draws to its own FBO and resets viewport; restore display state.
          gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(offsetX, offsetY, drawWidth, drawHeight);
          gl.enable(gl.SCISSOR_TEST);
          this.blit.draw(gl, original);
          releaseTarget(this.context, original, this.inputW, this.inputH);
          this.context.width = w; this.context.height = h;
        } else this.blit.draw(gl, this.inputTexture);
        gl.disable(gl.SCISSOR_TEST);
      }
    }
    gl.viewport(0, 0, pixelWidth, pixelHeight);
  }

  /**
   * 软打样：把管线输出按目标色彩空间往返一次，只用于上屏显示。
   * 借/还纹理与管线同一套池，尺寸取本帧真实输出尺寸（compareOriginal 时是输入尺寸）。
   */
  private applySoftProof(texture: WebGLTexture): WebGLTexture {
    const sp = this.params.softProof;
    if (!sp?.enabled) return texture;
    const ctx = this.context;
    const w = this.outW || ctx.width;
    const h = this.outH || ctx.height;
    if (w <= 0 || h <= 0) return texture;
    const savedW = ctx.width;
    const savedH = ctx.height;
    ctx.width = w;
    ctx.height = h;
    this.proofW = w;
    this.proofH = h;
    try {
      return this.softProofStage.execute(texture, this.params, ctx);
    } finally {
      ctx.width = savedW;
      ctx.height = savedH;
    }
  }

  /**
   * 剪裁警告蒙版：把当前输出降采样渲染后按亮度分类
   * （高光溢出→红、阴影溢出→蓝、其余透明），写入指定 2D 画布。节流由调用方负责。
   */
  renderClipMask(out: HTMLCanvasElement): boolean {
    const gl = this.gl;
    const tex = this.currentTexture ?? this.inputTexture;
    if (!gl || !tex || !this.currentTexture) return false;
    const W = this.context.width;
    const H = this.context.height;
    if (W <= 0 || H <= 0) return false;
    const w = 360;
    const h = Math.max(1, Math.round((H / W) * w));

    let fbo: WebGLFramebuffer | null = null;
    let tex2: WebGLTexture | null = null;
    try {
      tex2 = gl.createTexture();
      if (!tex2) return false;
      gl.bindTexture(gl.TEXTURE_2D, tex2);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      fbo = attachTextureToFBO(gl, tex2);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.blit.draw(gl, tex);

      const pixels = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);

      const img = new ImageData(w, h);
      for (let i = 0; i < w * h; i++) {
        const r = pixels[i * 4], g = pixels[i * 4 + 1], b = pixels[i * 4 + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        const o = i * 4;
        if (luma >= 252) {
          img.data[o] = 255; img.data[o + 1] = 64; img.data[o + 2] = 64; img.data[o + 3] = 165;
        } else if (luma <= 3) {
          img.data[o] = 64; img.data[o + 1] = 120; img.data[o + 2] = 255; img.data[o + 3] = 165;
        }
      }
      // readPixels 原点在左下，翻回顶部原点
      const flipped = new ImageData(w, h);
      for (let y = 0; y < h; y++) {
        const src = (h - 1 - y) * w * 4;
        flipped.data.set(img.data.subarray(src, src + w * 4), y * w * 4);
      }
      out.width = w;
      out.height = h;
      out.getContext('2d')!.putImageData(flipped, 0, 0);
      return true;
    } catch {
      return false;
    } finally {
      if (fbo) gl.deleteFramebuffer(fbo);
      if (tex2) gl.deleteTexture(tex2);
    }
  }

  /**
   * 读回**当前渲染输出**（调色后）的像素，供示波器使用。
   *
   * 为什么不用 captureEdited：那个走 PNG 编码返回 dataURL，逐帧刷新太重。
   * 这里复用 renderClipMask 的离屏 FBO + readPixels 路径，不依赖 preserveDrawingBuffer，
   * 也不碰正在显示的画布。
   *
   * 读的是 `currentTexture`（管线末端）而不是 inputTexture，
   * 所以直方图/波形会**跟着调色实时变化** —— 这点很关键：
   * 早先的直方图读的是 store.previewBitmap（解码原图），调色时纹丝不动，等于摆设。
   *
   * @returns 顶部原点的 RGBA 数据；无上下文/失败返回 null
   */
  readOutputPixels(w = 256, h = 0): OutputPixelBlock | null {
    const gl = this.gl;
    const tex = this.currentTexture ?? this.inputTexture;
    if (!gl || !tex) return null;
    // 宽高比取本帧真实输出尺寸 outW/outH，而不是 context 尺寸：compareOriginal 分支
    // 不会重写 context（它保留上次管线跑完的裁剪尺寸），而实际采样的却是未裁剪的
    // inputTexture，用 context 会算出错误的降采样高度、让波形横向被拉伸。
    const W = this.outW || this.context.width;
    const H = this.outH || this.context.height;
    if (W <= 0 || H <= 0) return null;
    const clamp = (v: number) => Math.max(8, Math.min(512, Math.round(v)));
    const tw = clamp(w);
    const th = h > 0 ? clamp(h) : clamp((H / W) * tw);

    let fbo: WebGLFramebuffer | null = null;
    let tex2: WebGLTexture | null = null;
    try {
      tex2 = gl.createTexture();
      if (!tex2) return null;
      gl.bindTexture(gl.TEXTURE_2D, tex2);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      fbo = attachTextureToFBO(gl, tex2);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, tw, th);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.blit.draw(gl, tex);

      const raw = new Uint8Array(tw * th * 4);
      gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, raw);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);

      // readPixels 原点在左下，翻回顶部原点
      const out = new Uint8Array(tw * th * 4);
      const stride = tw * 4;
      for (let y = 0; y < th; y++) {
        const src = (th - 1 - y) * stride;
        out.set(raw.subarray(src, src + stride), y * stride);
      }
      return { data: out, width: tw, height: th };
    } catch {
      return null;
    } finally {
      if (fbo) gl.deleteFramebuffer(fbo);
      if (tex2) gl.deleteTexture(tex2);
    }
  }

  resize(): void {
    if (!this.gl) return;
    const tex = this.currentTexture ?? this.inputTexture;
    if (!tex) return;
    this.drawToScreen(tex);
  }

  /**
   * 离屏捕获「几何/调色/LUT 后、水印前」的结果为 PNG dataURL（无黑边、无 DPR 缩放）。
   * 供 camera-watermark 工作室取底图、以及水印预览/导出离屏合成使用。同步实现（HTMLCanvasElement）。
   */
  captureEdited(maxEdge = 2000): string | null {
    const gl = this.gl;
    if (!gl || !this.inputTexture) return null;
    this.ensurePool();

    const savedW = this.context.width;
    const savedH = this.context.height;
    this.context.width = this.inputW;
    this.context.height = this.inputH;
    const out = runPipeline(gl, this.stages, this.inputTexture, this.params, this.context);
    const W = this.context.width;
    const H = this.context.height;

    // 离屏 FBO + readPixels 读回（不依赖 preserveDrawingBuffer）
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out.texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
      if (out.texture !== this.inputTexture) releaseTarget(this.context, out.texture, W, H);
      this.context.width = savedW;
      this.context.height = savedH;
      return null;
    }
    // 管线末端可能是 RGBA16F：按目标格式 FLOAT 读回并量化到 0..255（用 UNSIGNED_BYTE 会 INVALID_OPERATION）
    const pixels = readFramebufferBytes(gl, 0, 0, W, H, this.targetFormat);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    if (out.texture !== this.inputTexture) releaseTarget(this.context, out.texture, W, H);
    this.context.width = savedW;
    this.context.height = savedH;

    // WebGL 像素原点在左下，垂直翻回上原点；按需降采样
    const k = Math.min(1, maxEdge / Math.max(W, H));
    const cw = Math.max(1, Math.round(W * k));
    const ch = Math.max(1, Math.round(H * k));
    const raw = document.createElement('canvas');
    raw.width = W;
    raw.height = H;
    raw.getContext('2d')!.putImageData(new ImageData(pixels, W, H), 0, 0);
    const outCanvas = document.createElement('canvas');
    outCanvas.width = cw;
    outCanvas.height = ch;
    const cx = outCanvas.getContext('2d')!;
    cx.imageSmoothingQuality = 'high';
    cx.translate(0, ch);
    cx.scale(1, -1);
    cx.drawImage(raw, 0, 0, cw, ch);
    return outCanvas.toDataURL('image/png');
  }

  /**
   * 离屏捕获管线到指定 stage（含）为止的结果为 PNG dataURL（无黑边、无 DPR）。
   * AI 像素修复传 lastStageName='geometry'：取「几何后、调色前、AiStage 前」的位图，
   * 既保证专业流程「先修复后调色」，又避免 AiStage 结果被自我叠加；省略时等同整条管线。
   */
  captureAtStage(maxEdge = 2000, lastStageName?: string): string | null {
    const gl = this.gl;
    if (!gl || !this.inputTexture) {
      return null;
    }
    this.ensurePool();

    const idx = lastStageName ? this.stages.findIndex((s) => s.name === lastStageName) : -1;
    const stages = idx >= 0 ? this.stages.slice(0, idx + 1) : this.stages;

    const savedW = this.context.width;
    const savedH = this.context.height;
    this.context.width = this.inputW;
    this.context.height = this.inputH;
    const out = runPipeline(gl, stages, this.inputTexture, this.params, this.context);
    const W = this.context.width;
    const H = this.context.height;

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out.texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
      if (out.texture !== this.inputTexture) releaseTarget(this.context, out.texture, W, H);
      this.context.width = savedW;
      this.context.height = savedH;
      return null;
    }
    const pixels = readFramebufferBytes(gl, 0, 0, W, H, this.targetFormat);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    if (out.texture !== this.inputTexture) releaseTarget(this.context, out.texture, W, H);
    this.context.width = savedW;
    this.context.height = savedH;

    const k = Math.min(1, maxEdge / Math.max(W, H));
    const cw = Math.max(1, Math.round(W * k));
    const ch = Math.max(1, Math.round(H * k));
    const raw = document.createElement('canvas');
    raw.width = W;
    raw.height = H;
    raw.getContext('2d')!.putImageData(new ImageData(pixels, W, H), 0, 0);
    const outCanvas = document.createElement('canvas');
    outCanvas.width = cw;
    outCanvas.height = ch;
    const cx = outCanvas.getContext('2d')!;
    cx.imageSmoothingQuality = 'high';
    cx.translate(0, ch);
    cx.scale(1, -1);
    cx.drawImage(raw, 0, 0, cw, ch);
    return outCanvas.toDataURL('image/png');
  }

  destroy(): void {
    // 放在 gl 判空之前：上下文已丢失时 gl 为 null，但待执行的分析定时器仍须清掉
    this.cancelAnalysis();
    this.analysisHooks.length = 0;
    this.pendingParams = null;
    ++this.rawGeneration;
    this.clearRawInput();
    if (!this.gl) return;
    const gl = this.gl;
    disposeRawWorkingInput(gl);

    this.stages.forEach((stage) => stage.destroy());
    this.stages = [];
    this.blit.destroy();
    this.softProofStage.destroy();
    this.pool?.dispose();
    this.pool = null;
    this.context.pool = undefined;

    const inputTex = this.inputTexture;
    const currentTex = this.currentTexture;
    this.inputTexture = null;
    this.currentTexture = null;

    if (currentTex && currentTex !== inputTex) {
      gl.deleteTexture(currentTex);
    }
    if (inputTex) {
      gl.deleteTexture(inputTex);
    }
    if (this.inputBitmap) {
      this.inputBitmap.close();
      this.inputBitmap = null;
    }
    this.inputSourceCanvas = null;

    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.gl = null;
  }

  private onContextLost = (e: Event): void => {
    e.preventDefault();
    if (!this.gl) return;
    this.lostAt = performance.now();
    // 纹理句柄即将全部失效，待执行的分析只会读到空结果，直接取消
    this.cancelAnalysis();
    ++this.rawGeneration;
    this.rawFrame = null;
    this.rawInput?.dispose(); this.rawInput = null;
    disposeRawWorkingInput(this.gl);
    // 触发所有 Stage 销毁，置空内部状态，保证恢复后重新初始化
    this.stages.forEach((stage) => stage.destroy());
    this.blit.destroy();
    // GPU 资源全部失效，清空引用（保留 context 对象，恢复时覆盖其 gl）
    this.inputTexture = null;
    this.currentTexture = null;
    // 池内句柄已全部失效：只清引用不发 GL 调用
    this.pool?.dispose();
    this.pool = null;
    this.context.pool = undefined;
    this.gl = null;
  };

  /**
   * 渲染器是否已「死亡」：上下文丢失后超过 graceMs 仍未收到 restored。
   * GPU 进程崩溃 / 驱动 TDR（GPU 负载过高、DML 基准等都可能触发）时，WebGL 上下文会永久
   * 丢失，restored 事件不再到达；旧实现此时 gl 恒为 null，renderPreview/uploadInputTexture
   * 全部静默早退 —— 表现就是「画布永久全黑、工具栏与参数面板一切正常、控制台无报错」。
   * 上层据此重建 canvas + renderer 自愈。
   */
  isDead(graceMs = 3000): boolean {
    return !this.gl && this.lostAt > 0 && performance.now() - this.lostAt > graceMs;
  }

  private onContextRestored = (): void => {
    // canvas 是唯一可信入口
    const gl = this.canvas.getContext('webgl2', {
      preserveDrawingBuffer: false,
      antialias: false,
      alpha: false,
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 context restore failed');
    this.lostAt = 0;

    this.gl = gl;
    this.context.gl = gl;
    // 新上下文需重新探测浮点能力并重建纹理池绑定
    this.targetFormat = detectFloatRenderTarget(gl) ? 'rgba16f' : 'rgba8';
    this.context.targetFormat = this.targetFormat;

    // 重新上传原图
    if (this.rawSource) {
      void this.setRawSource(this.rawSource, this.rawBudget).catch(error => console.error('[ImageRenderer] RAW restore failed', error));
    } else this.uploadInputTexture();
    // 上层重建 Stage 内资源（内置 LUT 从内存重建，外部 LUT 重新解析喂入）
    this.restoreHooks.forEach((hook) => {
      try {
        hook();
      } catch (err) {
        console.error('[ImageRenderer] restore hook failed', err);
      }
    });
    this.renderPreview();
  };
}
