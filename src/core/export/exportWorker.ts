// 全分辨率导出 Worker：与预览相同的 WebGL2 几何/调色/LUT 管线（不含水印）。
// 水印（camera-watermark）在主线程通过离屏窗口合成，因此这里只输出无损的「调色后中间位图 PNG」，
// 由 exporter.ts 在主线程完成水印合成、最终格式编码与 EXIF 回注。
import type { EditParams } from '@/types/EditParams';
import type { ImageMeta } from '../image/imageLoader';
import { decodeFull, decodeAnyImageBitmap } from '../image/imageLoader';
import { BlitProgram } from '../render/BlitProgram';
import { bitmapToTextureSource, detectFloatRenderTarget, createTargetTexture } from '../render/gpuUtils';
import { runPipeline } from '../render/renderPipeline';
import type { RenderContext } from '../render/RenderStage';
import { createEditStageBundle } from '../render/editStages';
import { GeometryStage } from '../render/stages/GeometryStage';
import type { LutData } from '../render/lut/lutTypes';
import type { NativeOpDTO } from '../ai/nativeClient';
import { encodePng16Async, rgba8ToRgb16TopDown, rgbaFloatToRgb16TopDown } from './png16';
import type { RawSourceRef } from '../raw/rawTypes';

/** tiff 为 8bit（RGB/RGBA）；16bit 走 png16 */
export type ExportFormat = 'jpeg' | 'png' | 'webp' | 'png16' | 'tiff';

export interface ExportRequest {
  jobId: number;
  /** High-bit-depth working source; original buffer is never decoded when present. */
  rawSource?: RawSourceRef;
  buffer: ArrayBuffer;
  meta: ImageMeta;
  params: EditParams;
  lut: LutData | null;
  format: ExportFormat;
  /** 0~1，jpeg/webp 使用（主线程最终编码用） */
  quality: number;
  keepExif: boolean;
  stripGps: boolean;
  /** 导出缩放（1 = 原始全分辨率，主线程使用） */
  scale: number;
  /** 多重叠加图层位图缓冲（layerId → 图片字节），主线程按路径读好后传入 */
  blendBuffers?: Record<string, ArrayBuffer>;
  /** AI 稠密掩膜缓冲（aiSource key → 1024² 单通道字节），供 GradationStage 的 ai 蒙版使用 */
  aiMasks?: Record<string, ArrayBuffer>;
  /**
   * 导出阶段：
   *  full（默认）= 原图跑完整调色管线（无原生像素 AI 时）；
   *  geometry-only = 只做几何（裁剪/旋转/翻转），输出全分辨率位图，供主线程喂原生 AI；
   *  post-ai = 以 aiResultBuffer（几何后 + 原生像素 AI 后）为输入，从基础调色跑到输出。
   */
  stage?: 'full' | 'geometry-only' | 'post-ai';
  /** post-ai 阶段的输入位图字节（主进程原生 AI 结果，已正向、含几何） */
  aiResultBuffer?: ArrayBuffer;
  /** post-ai 输入位图 MIME */
  aiResultMime?: string;
  /**
   * 原生像素 AI（主进程 onnxruntime-node）：仅 exporter 编排使用，Worker 不读取。
   * 存在且 ops 非空时，导出走「geometry-only → 原生 AI → post-ai」两阶段。
   */
  nativePixel?: {
    ops: NativeOpDTO[];
    /** 生成式移除涂抹蒙版 dataURL（与几何后位图同空间，主进程会缩放到全分辨率） */
    inpaintMaskDataUrl?: string;
    /**
     * 最终超分放大（2/4）：不在 Worker GL 管线内做，由 exporter 在调色完成、水印合成前
     * 调主进程原生超分，避免在放大后的 44MP RGBA16F 纹理上跑多 stage 导致 OOM。
     */
    finalUpscale?: 2 | 4;
  };
}

/** Worker 回传的调色后中间位图（无损 PNG） */
export interface ExportResponse {
  jobId: number;
  ok: boolean;
  bytes?: Uint8Array;
  /** true = bytes 为顶起顺序 RGBA8 原始像素；false/缺省 = 已编码文件 */
  raw?: boolean;
  width?: number;
  height?: number;
  error?: string;
  errorCode?: string;
  source?: { mode: 'high-bit-depth' | 'cpu-tile-fallback' | 'legacy-8-bit'; reason: string };
}

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

function uploadInputTexture(
  gl: WebGL2RenderingContext,
  bitmap: ImageBitmap
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error('导出线程：输入纹理创建失败');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // 同 ImageRenderer：ImageBitmap 源在 ANGLE 下 UNPACK_FLIP_Y 失效，须转 Canvas 源
  const source = bitmapToTextureSource(bitmap);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

/** 16bit PNG 读回：blit 到浮点目标（与 8bit 同一坐标映射）→ FLOAT 读回 → 顶起翻转 → 编码 */
async function readBackPng16(
  gl: WebGL2RenderingContext,
  blit: BlitProgram,
  source: WebGLTexture,
  w: number,
  h: number,
  useFloat: boolean
): Promise<Uint8Array> {
  const dst = createTargetTexture(gl, w, h, useFloat ? 'rgba16f' : 'rgba8');
  const fbo = gl.createFramebuffer();
  if (!fbo) throw new Error('16bit 导出：FBO 创建失败');
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error('16bit 导出：读回目标不完整');
  }
  gl.viewport(0, 0, w, h);
  blit.draw(gl, source);

  let rgb16: Uint16Array;
  if (useFloat) {
    const buf = new Float32Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, buf);
    rgb16 = rgbaFloatToRgb16TopDown(buf, w, h);
  } else {
    // 不支持浮点渲染：8bit 读回后等比扩展到 16bit（文件合法，但无额外精度）
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    rgb16 = rgba8ToRgb16TopDown(buf, w, h);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);
  gl.deleteTexture(dst);
  return encodePng16Async(rgb16, w, h, 3);
}

/** 从当前已绑定的 8bit FBO 读回，并翻转为 PNG/Canvas 顶起顺序。 */
function readCurrentFramebufferRgba8TopDown(
  gl: WebGL2RenderingContext,
  w: number,
  h: number
): Uint8Array {
  const buf = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = h - 1 - y;
    out.set(buf.subarray(sy * w * 4, (sy + 1) * w * 4), y * w * 4);
  }
  return out;
}

/** 通用：把 source 纹理 blit 到 8bit 画布并读回顶起顺序 RGBA8 */
function blitReadbackRgba8(
  gl: WebGL2RenderingContext,
  canvas: OffscreenCanvas,
  blit: BlitProgram,
  source: WebGLTexture,
  w: number,
  h: number
): Uint8Array {
  canvas.width = w;
  canvas.height = h;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  blit.draw(gl, source);
  return readCurrentFramebufferRgba8TopDown(gl, w, h);
}

// 单例 Worker 常驻，每次导出都新建一个 OffscreenCanvas + WebGL2 上下文。
// 若不在任务结束后显式 loseContext()，旧上下文的 RGBA16F 全分辨率纹理（32MP≈256MB/张、
// 44MP≈358MB/张）不会随 JS GC 立即回收，连续导出（尤其实测里 base→降噪→锐化→超分）会
// 累积占用 ANGLE/D3D11 共享内存，最终 Array buffer allocation failed / DataCloneError OOM。
let activeGl: WebGL2RenderingContext | null = null;

function makeGl(canvas: OffscreenCanvas): WebGL2RenderingContext {
  const gl = canvas.getContext('webgl2', {
    antialias: false,
    alpha: true,
    preserveDrawingBuffer: true,
  }) as WebGL2RenderingContext | null;
  if (!gl) throw new Error('导出线程不支持 WebGL2');
  activeGl = gl;
  return gl;
}

/** 任务结束（成功或失败）后强制丢弃本次上下文，释放其全部 GPU 资源 */
function releaseActiveGl(): void {
  const gl = activeGl;
  activeGl = null;
  if (!gl) return;
  try {
    const ext = gl.getExtension('WEBGL_lose_context');
    ext?.loseContext();
  } catch {
    /* 丢弃上下文失败不影响结果 */
  }
}

/** 阶段一：原图只跑几何（裁剪/旋转/翻转），输出全分辨率正向 RGBA8，供主进程原生 AI */
async function renderGeometryOnly(req: ExportRequest): Promise<{ bytes: Uint8Array; raw: boolean; width: number; height: number }> {
  const bitmap = await decodeFull(req.buffer, req.meta);
  const glCanvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const gl = makeGl(glCanvas);
  const inputTex = uploadInputTexture(gl, bitmap);
  const geo = new GeometryStage();
  const context: RenderContext = { gl, width: bitmap.width, height: bitmap.height, targetFormat: 'rgba8', purpose: 'export' };
  const out = runPipeline(gl, [geo], inputTex, req.params, context);
  const blit = new BlitProgram();
  const bytes = blitReadbackRgba8(gl, glCanvas, blit, out.texture, out.width, out.height);
  geo.destroy();
  blit.destroy();
  if (out.texture !== inputTex) gl.deleteTexture(out.texture);
  gl.deleteTexture(inputTex);
  bitmap.close();
  return { bytes, raw: true, width: out.width, height: out.height };
}

/**
 * 阶段二：输入是「几何后 + 原生像素 AI 后」的位图，从基础调色开始跑到输出（不含水印）。
 * 多重叠加 / LUT / 智能蒙版局部调整在此阶段应用，与预览的 AiStage 之后空间一致。
 */
async function renderPostAi(req: ExportRequest): Promise<{ bytes: Uint8Array; raw: boolean; width: number; height: number }> {
  if (!req.aiResultBuffer || req.aiResultBuffer.byteLength === 0) {
    throw new Error('post-ai 导出缺少 AI 结果位图');
  }
  const bitmap = await createImageBitmap(
    new Blob([req.aiResultBuffer], { type: req.aiResultMime || 'image/jpeg' })
  );
  const glCanvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const gl = makeGl(glCanvas);
  const targetFormat = detectFloatRenderTarget(gl) ? 'rgba16f' : 'rgba8';
  const inputTex = uploadInputTexture(gl, bitmap);

  const aiMaskMap = new Map<string, Uint8ClampedArray>();
  if (req.aiMasks) {
    for (const [key, buf] of Object.entries(req.aiMasks)) {
      if (buf && buf.byteLength) aiMaskMap.set(key, new Uint8ClampedArray(buf));
    }
  }
  const bundle = createEditStageBundle((key) => aiMaskMap.get(key) ?? null);
  if (req.lut) bundle.lut.setLut(gl, req.lut);
  if (req.blendBuffers) {
    for (const [id, buf] of Object.entries(req.blendBuffers)) {
      if (!buf || buf.byteLength === 0) continue;
      const layerPath = req.params.blend?.layers.find((layer) => layer.id === id)?.imagePath ?? undefined;
      let layerBmp: ImageBitmap;
      try {
        layerBmp = await decodeAnyImageBitmap(buf, layerPath);
      } catch (err) {
        console.warn('[export] 叠加图层解码失败，已跳过:', layerPath ?? id, err);
        continue;
      }
      try {
        bundle.blend.setLayerBitmap(id, gl, layerBmp);
      } finally {
        layerBmp.close();
      }
    }
  }
  const stages = bundle.orderedPostAi(req.params.blend?.position ?? 'after-lut');
  const context: RenderContext = { gl, width: bitmap.width, height: bitmap.height, targetFormat, purpose: 'export' };
  const out = runPipeline(gl, stages, inputTex, req.params, context);
  const blit = new BlitProgram();
  const bytes = blitReadbackRgba8(gl, glCanvas, blit, out.texture, out.width, out.height);
  bundle.dispose();
  blit.destroy();
  if (out.texture !== inputTex) gl.deleteTexture(out.texture);
  gl.deleteTexture(inputTex);
  bitmap.close();
  return { bytes, raw: true, width: out.width, height: out.height };
}

async function renderEditedPng(req: ExportRequest): Promise<{ bytes: Uint8Array; raw: boolean; width: number; height: number }> {
  // Tile reads belong to the authorized renderer bridge in exporter.ts, never decodeFull().
  if (req.rawSource) throw new Error('RAW export requires the authorized tile reader');
  if (req.stage === 'geometry-only') return renderGeometryOnly(req);
  if (req.stage === 'post-ai') return renderPostAi(req);
  return renderFull(req);
}

async function renderFull(req: ExportRequest): Promise<{ bytes: Uint8Array; raw: boolean; width: number; height: number }> {
  const bitmap = await decodeFull(req.buffer, req.meta);

  const glCanvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const gl = glCanvas.getContext('webgl2', {
    antialias: false,
    alpha: true,
    preserveDrawingBuffer: true,
  }) as WebGL2RenderingContext | null;
  if (!gl) throw new Error('导出线程不支持 WebGL2');
  // 与预览一致：支持浮点颜色缓冲时中间纹理用 RGBA16F，导出也享受高精度（末端 blit 到 8bit 画布自动量化）
  const targetFormat = detectFloatRenderTarget(gl) ? 'rgba16f' : 'rgba8';

  const inputTex = uploadInputTexture(gl, bitmap);
  // AI 掩膜：主线程收集的 1024² 字节建 provider，保证导出与预览同一 GradationStage 通路
  const aiMaskMap = new Map<string, Uint8ClampedArray>();
  if (req.aiMasks) {
    for (const [key, buf] of Object.entries(req.aiMasks)) {
      if (buf && buf.byteLength) aiMaskMap.set(key, new Uint8ClampedArray(buf));
    }
  }
  // 与预览完全相同的档位管线（几何→影调→曲线→[二档]→LUT）
  const bundle = createEditStageBundle((key) => aiMaskMap.get(key) ?? null);
  if (req.lut) bundle.lut.setLut(gl, req.lut);
  // 多重叠加图层：主线程按路径读好的图片字节在此解码上传（与预览同一 BlendStage）
  if (req.blendBuffers) {
    for (const [id, buf] of Object.entries(req.blendBuffers)) {
      if (!buf || buf.byteLength === 0) continue;
      const layerPath = req.params.blend?.layers.find((layer) => layer.id === id)?.imagePath ?? undefined;
      let layerBmp: ImageBitmap;
      try {
        // 与主线程预览一致：叠加图层也支持 RAW（自动提取内嵌预览），常规格式直接解码
        layerBmp = await decodeAnyImageBitmap(buf, layerPath);
      } catch (err) {
        // 单个可读但损坏 / 不支持的图层不应拖垮整张导出。
        console.warn('[export] 叠加图层解码失败，已跳过:', layerPath ?? id, err);
        continue;
      }
      try {
        bundle.blend.setLayerBitmap(id, gl, layerBmp);
      } finally {
        layerBmp.close();
      }
    }
  }
  // 水印不在 WebGL 管线内：camera-watermark 在主线程离屏窗口作为最后一步合成
  const stages = bundle.orderedFor(req.params.blend?.position ?? 'after-lut');

  const context: RenderContext = { gl, width: bitmap.width, height: bitmap.height, targetFormat, purpose: 'export' };
  const out = runPipeline(gl, stages, inputTex, req.params, context);

  const blit = new BlitProgram();
  let bytes: Uint8Array;
  let raw = false;
  if (req.format === 'png16') {
    // 16bit/通道 PNG：浮点读回 + 原生 deflate；不经 8bit canvas，因此不支持水印/缩放（主线程旁路）
    bytes = await readBackPng16(gl, blit, out.texture, out.width, out.height, targetFormat === 'rgba16f');
  } else {
    // 与旧版一致的 8bit 画布出口，但直接读 RGBA 像素交回主线程，省掉中间 PNG 编解码。
    glCanvas.width = out.width;
    glCanvas.height = out.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, out.width, out.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    blit.draw(gl, out.texture);
    bytes = readCurrentFramebufferRgba8TopDown(gl, out.width, out.height);
    raw = true;
  }

  stages.forEach((s) => s.destroy());
  blit.destroy();
  gl.deleteTexture(inputTex);
  if (out.texture !== inputTex) gl.deleteTexture(out.texture);
  bitmap.close();

  return {
    bytes,
    raw,
    width: out.width,
    height: out.height,
  };
}

workerScope.onmessage = async (e: MessageEvent<ExportRequest>) => {
  const req = e.data;
  try {
    const result = await renderEditedPng(req);
    const resp: ExportResponse = {
      jobId: req.jobId,
      ok: true,
      bytes: result.bytes,
      raw: result.raw,
      width: result.width,
      height: result.height,
    };
    workerScope.postMessage(resp, [result.bytes.buffer]);
  } catch (err) {
    const resp: ExportResponse = {
      jobId: req.jobId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    workerScope.postMessage(resp);
  } finally {
    // 无论成功失败都释放本次 WebGL 上下文，杜绝跨导出显存/共享内存累积
    releaseActiveGl();
  }
};
