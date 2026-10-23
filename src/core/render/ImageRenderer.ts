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
import { HistogramAnalyzer, type AnalysisResult } from '../analysis/HistogramAnalyzer';
import { RawInputController, type RawRenderSource, type RawFloatFrame } from './rawInput';
import { detectRenderCapabilities, type RawRenderDecision, type RawRenderBudget } from './gpuCapabilities';
import { convertRawWorkingInput, disposeRawWorkingInput } from './rawWorkingInput';

export class ImageRenderer {
  private readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private readonly context: RenderContext;

  private stages: RenderStage[] = [];
  private params: EditParams = cloneParams(defaultEditParams);

  private readonly blit = new BlitProgram();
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
    this.context = { gl, width: 0, height: 0, targetFormat: this.targetFormat };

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

  getStage<T extends RenderStage>(name: string): T | undefined {
    return this.stages.find((s) => s.name === name) as T | undefined;
  }

  /** 注册上下文恢复后的资源重建钩子（如重新喂入外部 LUT 数据） */
  onRestored(hook: () => void): void {
    this.restoreHooks.push(hook);
  }

  private ensurePool(): void {
    if (!this.gl) return;
    if (!this.pool) this.pool = new TexturePool(this.gl);
    this.context.pool = this.pool;
  }

  setParams(params: EditParams): void {
    this.params = cloneParams(params);
    this.scheduleRender();
  }

  /** 参数变化经 rAF 合帧：同一帧内滑块的多次响应式触发只跑一次管线 */
  private scheduleRender(): void {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.renderPreview();
    });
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

    // 1. 计算 canvas 物理像素尺寸，处理高 DPI
    const dpr = window.devicePixelRatio || 1;
    const cssWidth = this.canvas.clientWidth;
    const cssHeight = this.canvas.clientHeight;
    const pixelWidth = Math.max(1, Math.floor(cssWidth * dpr));
    const pixelHeight = Math.max(1, Math.floor(cssHeight * dpr));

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

    // 5. 设置绘制视口并输出
    gl.viewport(offsetX, offsetY, drawWidth, drawHeight);
    this.blit.draw(gl, texture);

    // 6. 分屏对比：左半改画原图（同视口映射，保证对齐）
    if (this.splitEnabled && !this.compareOriginal && this.inputTexture && texture !== this.inputTexture) {
      const cut = Math.floor(pixelWidth * this.splitX);
      if (cut > offsetX) {
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(offsetX, 0, Math.min(pixelWidth, cut) - offsetX, pixelHeight);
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

  destroy(): void {
    ++this.rawGeneration;
    this.clearRawInput();
    if (!this.gl) return;
    const gl = this.gl;
    disposeRawWorkingInput(gl);

    this.stages.forEach((stage) => stage.destroy());
    this.stages = [];
    this.blit.destroy();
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

  private onContextRestored = (): void => {
    // canvas 是唯一可信入口
    const gl = this.canvas.getContext('webgl2', {
      preserveDrawingBuffer: false,
      antialias: false,
      alpha: false,
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 context restore failed');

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
