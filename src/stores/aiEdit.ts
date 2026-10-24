// AI 编辑会话状态机。
//  ① 智能蒙版（EfficientSAM，渲染进程 WebGL）：点选（前/背景点）+ 涂抹笔刷（keep/drop）修正，
//     产出 1024² 稠密掩膜，可作红色叠加层预览、应用为 type='ai' 局部蒙版。
//  ② 像素类 AI（主进程 onnxruntime-node，见 nativeClient）：人像背景虚化、AI 降噪、AI 锐化、
//     生成式移除、超分同尺寸增强，结果位图回灌 AiStage（几何后、调色前），参数进撤销栈/工程，位图仅会话期。
//  ③ 人像透底/纯色底导出：主进程直接产出 PNG/JPEG 保存。
import { defineStore } from 'pinia';
import { ref, shallowRef, reactive, watch } from 'vue';
import { aiClient } from '@/core/ai/aiClient';
import type { EnsureProgress } from '@/core/ai/aiClient';
import { putAiMask } from '@/core/ai/aiMaskStore';
import { createAiOperation } from '@/types/EditParams';
import { AI_MODEL_SIZE, type AiPromptPoint } from '@/core/ai/features/types';
import {
  runNativePixel,
  runNativeSegmentation,
  cancelNativePixel,
  probeNative,
  NativeAiCancelled,
  type NativeOpDTO,
  type NativeProgress,
} from '@/core/ai/nativeClient';
import { runInpaintWeb } from '@/core/ai/inpaintWeb';
import { runPortraitBlurWeb, runPortraitCutoutWeb } from '@/core/ai/portraitWeb';
import { useEditorStore } from './editor';
import { toast } from './toast';
import { t } from '@/i18n';

export type AiEditMode = 'idle' | 'masking' | 'inpaint';
export type MaskTool = 'point' | 'keep' | 'drop';
type PixelFeature = 'portrait-matting' | 'denoise' | 'super-res' | 'inpaint' | 'sharpen';

/** 像素 ops 在原生管线中的固定先后顺序（先移除/修复，再降噪锐化，最后超分/虚化） */
const PIXEL_ORDER: PixelFeature[] = ['inpaint', 'denoise', 'sharpen', 'super-res', 'portrait-matting'];
const MASK_BRUSH_DEFAULT = 0.07;
const INPAINT_BRUSH_R = 0.05;

interface BrushStroke {
  pts: Array<[number, number]>;
  label: 1 | 0; // 蒙版：1=保留 0=去除；移除：1=涂抹洞 0=橡皮
}

/** 把 0..255 单通道掩膜渲染成彩色半透明叠加图（顶部原点，与编辑图同向） */
function maskToOverlayUrl(mask: Uint8ClampedArray, rgb: [number, number, number]): string {
  const size = AI_MODEL_SIZE;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    const a = Math.round(Math.min(255, (mask[i] / 255) * 140));
    img.data[o] = rgb[0];
    img.data[o + 1] = rgb[1];
    img.data[o + 2] = rgb[2];
    img.data[o + 3] = a;
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

/** ImageBitmap 编码为文件字节（PNG 无损 / JPEG 压缩） */
async function bitmapToBuffer(bmp: ImageBitmap, mime: string, quality?: number): Promise<ArrayBuffer> {
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, mime, quality));
  if (!blob) throw new Error('bitmap encode failed');
  return await blob.arrayBuffer();
}

/** ImageBitmap 编码为 PNG dataURL（供原生智能蒙版取输入位图） */
function bitmapToDataUrl(bmp: ImageBitmap): string {
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  return c.toDataURL('image/png');
}

function drawSoftStroke(ctx: CanvasRenderingContext2D, size: number, strokes: BrushStroke[], radiusNorm: number): void {
  const r = Math.max(2, radiusNorm * size);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = r * 2;
  for (const st of strokes) {
    if (st.pts.length === 0) continue;
    const white = st.label === 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = white ? '#ffffff' : '#000000';
    ctx.fillStyle = white ? '#ffffff' : '#000000';
    ctx.shadowColor = white ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = r * 0.5;
    const [fx, fy] = st.pts[0];
    ctx.beginPath();
    ctx.moveTo(fx * size, fy * size);
    for (const [x, y] of st.pts) ctx.lineTo(x * size, y * size);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(fx * size, fy * size, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.shadowBlur = 0;
}

/** 在 1024² 灰度掩膜上叠加涂抹笔刷（软边圆），返回新掩膜 */
function applyBrushStrokes(base: Uint8ClampedArray, strokes: BrushStroke[], radius: number): Uint8ClampedArray {
  const size = AI_MODEL_SIZE;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = base[i] ?? 0;
    const o = i * 4;
    img.data[o] = v;
    img.data[o + 1] = v;
    img.data[o + 2] = v;
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  drawSoftStroke(ctx, size, strokes, radius);
  const out = ctx.getImageData(0, 0, size, size).data;
  const mask = new Uint8ClampedArray(size * size);
  for (let i = 0; i < size * size; i++) mask[i] = out[i * 4];
  return mask;
}

/** 由归一化移除笔画生成与输入位图同尺寸的黑底白区 mask PNG dataURL（白=洞） */
async function rasterInpaintMask(inputDataUrl: string, strokes: BrushStroke[]): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = reject;
    im.src = inputDataUrl;
  });
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, W, H);
  // 归一化坐标按各自轴映射（x→W, y→H），半径按长边，保证竖/横图笔画不变形
  const r = Math.max(6, INPAINT_BRUSH_R * Math.max(W, H));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = r * 2;
  for (const st of strokes) {
    if (st.pts.length === 0) continue;
    const white = st.label === 1;
    ctx.strokeStyle = white ? '#ffffff' : '#000000';
    ctx.fillStyle = white ? '#ffffff' : '#000000';
    ctx.shadowColor = white ? 'rgba(255,255,255,0.95)' : 'rgba(0,0,0,0.95)';
    ctx.shadowBlur = r * 0.4;
    const [fx, fy] = st.pts[0];
    ctx.beginPath();
    ctx.moveTo(fx * W, fy * H);
    for (const [x, y] of st.pts) ctx.lineTo(x * W, y * H);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(fx * W, fy * H, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.shadowBlur = 0;
  return c.toDataURL('image/png');
}

export const useAiEditStore = defineStore('aiEdit', () => {
  const editor = useEditorStore();

  // ---------- 会话 / 蒙版 ----------
  const mode = ref<AiEditMode>('idle');
  const points = ref<AiPromptPoint[]>([]);
  const pointLabel = ref<1 | 0>(1);
  const maskTool = ref<MaskTool>('point');
  const brushStrokes = ref<BrushStroke[]>([]);
  const brushRadius = ref(MASK_BRUSH_DEFAULT);
  const previewMask = shallowRef<Uint8ClampedArray | null>(null);
  const portraitMask = shallowRef<Uint8ClampedArray | null>(null);
  const previewUrl = ref('');
  const score = ref<number | null>(null);
  /**
   * 智能蒙版会话内的选区调整量（不进撤销栈/工程）：分割当下即可在主画布实时预览，
   * 点「应用」时以此值创建 type='ai' 局部蒙版层。
   */
  const sessionAdj = reactive({ exposure: 0.4, temperature: 0, tint: 0 });
  function setSessionAdj(patch: Partial<{ exposure: number; temperature: number; tint: number }>): void {
    if (typeof patch.exposure === 'number') sessionAdj.exposure = patch.exposure;
    if (typeof patch.temperature === 'number') sessionAdj.temperature = patch.temperature;
    if (typeof patch.tint === 'number') sessionAdj.tint = patch.tint;
  }

  // ---------- 忙碌 / 进度 ----------
  const busy = ref(false);
  const progressRatio = ref(-2); // -2 无进度条；-1 不确定；0..1
  const busyText = ref('');
  const busyFeature = ref('');

  let sessionBitmap: ImageBitmap | null = null;
  let rerunTimer: ReturnType<typeof setTimeout> | null = null;
  let composeTimer: ReturnType<typeof setTimeout> | null = null;
  let runGeneration = 0;
  let lastSamMask: Uint8ClampedArray | null = null;

  // ---------- 像素 AI ----------
  const appliedSig = ref('');
  /** 已提交结果 sig → 位图（撤销/重做即时恢复，数量受功能数限制） */
  const pixelCache = new Map<string, ImageBitmap>();
  /** 滑杆拖动中的临时预览位图（仅一张，随拖动替换并释放） */
  let livePreviewBitmap: ImageBitmap | null = null;
  let lastInpaintMaskUrl: string | null = null;
  let inpaintGen = 0;
  const inpaintStrokes = ref<BrushStroke[]>([]);
  const inpaintTool = ref<1 | 0>(1);
  const nativeReady = ref<boolean | null>(null);

  function setBusy(on: boolean, text = '', ratio = -2, feature = ''): void {
    busy.value = on;
    busyText.value = text;
    progressRatio.value = ratio;
    busyFeature.value = feature;
  }

  function describeWebProgress(p: EnsureProgress): void {
    if (p.phase === 'download') setBusy(true, t('ai.downloading'), p.ratio ?? 0, 'masking');
    else if (p.phase === 'load') setBusy(true, t('ai.loadingModel'), -1, 'masking');
    else setBusy(true, t('ai.preparing'), -1, 'masking');
  }

  function featureLabel(f: string): string {
    const map: Record<string, string> = {
      'portrait-matting': t('ai.portrait'),
      denoise: t('ai.denoise'),
      'super-res': t('ai.superRes'),
      inpaint: t('ai.inpaint'),
      sharpen: t('ai.sharpen'),
      masking: t('ai.masking'),
    };
    return map[f] ?? f;
  }

  function describeNativeProgress(p: NativeProgress): void {
    const ratio = typeof p.ratio === 'number' ? p.ratio : -1;
    const name = featureLabel(p.feature);
    if (p.phase === 'load') setBusy(true, t('ai.loadingModel'), -1, p.feature);
    else if (p.phase === 'tile') setBusy(true, t('ai.processingTile', { v: name }), ratio, p.feature);
    else setBusy(true, t('ai.processing', { v: name }), ratio, p.feature);
  }

  async function probe(): Promise<void> {
    try {
      const info = await (window.api.aiNative?.features() ?? Promise.resolve(null));
      nativeReady.value = !!(info && info.backend === 'onnxruntime-node');
    } catch {
      nativeReady.value = false;
    }
  }

  function closeBitmap(b: ImageBitmap | null): void {
    if (b) {
      try {
        b.close();
      } catch {
        /* noop */
      }
    }
  }

  // ================= 智能蒙版（点选 + 笔刷） =================
  async function startMasking(): Promise<void> {
    if (busy.value) return;
    if (!editor.hasImage) {
      toast('info', t('msg.openImageFirst'));
      return;
    }
    exit(false);
    mode.value = 'masking';
    maskTool.value = 'point';
    sessionAdj.exposure = 0.4;
    sessionAdj.temperature = 0;
    sessionAdj.tint = 0;
    const bmp = await editor.captureEditedBitmap();
    if (!bmp) {
      mode.value = 'idle';
      toast('error', t('ai.captureFailed'));
      return;
    }
    sessionBitmap = bmp;
  }

  function addPoint(nx: number, ny: number, label: 1 | 0): void {
    if (mode.value !== 'masking' || busy.value) return;
    const x = Math.min(1, Math.max(0, nx));
    const y = Math.min(1, Math.max(0, ny));
    if (points.value.length >= 6) points.value.shift();
    points.value.push({ x, y, label });
    scheduleRerun();
  }

  function setMaskTool(tool: MaskTool): void {
    maskTool.value = tool;
  }

  function brushBegin(nx: number, ny: number, forceLabel?: 1 | 0): void {
    if (mode.value !== 'masking' || busy.value) return;
    const label: 1 | 0 = forceLabel ?? (maskTool.value === 'drop' ? 0 : 1);
    brushStrokes.value.push({ pts: [[nx, ny]], label });
    scheduleCompose();
  }
  function brushAdd(nx: number, ny: number): void {
    if (mode.value !== 'masking') return;
    const st = brushStrokes.value[brushStrokes.value.length - 1];
    if (!st) return;
    const [lx, ly] = st.pts[st.pts.length - 1];
    if (Math.hypot(nx - lx, ny - ly) < 0.004) return;
    st.pts.push([nx, ny]);
    scheduleCompose();
  }
  function brushEnd(): void {
    scheduleCompose();
  }
  function undoBrush(): void {
    brushStrokes.value.pop();
    scheduleCompose();
  }
  function clearBrush(): void {
    brushStrokes.value = [];
    scheduleCompose();
  }

  function scheduleCompose(): void {
    if (composeTimer) clearTimeout(composeTimer);
    composeTimer = setTimeout(() => {
      const base = lastSamMask;
      if (!base && brushStrokes.value.length === 0) {
        previewMask.value = null;
        previewUrl.value = '';
        score.value = null;
        return;
      }
      const mask = applyBrushStrokes(
        base ?? new Uint8ClampedArray(AI_MODEL_SIZE * AI_MODEL_SIZE),
        brushStrokes.value,
        brushRadius.value
      );
      previewMask.value = mask;
      previewUrl.value = maskToOverlayUrl(mask, [255, 64, 86]);
    }, 60);
  }

  function undoPoint(): void {
    points.value.pop();
    scheduleRerun();
  }

  function clearPoints(): void {
    points.value = [];
    brushStrokes.value = [];
    lastSamMask = null;
    previewMask.value = null;
    portraitMask.value = null;
    previewUrl.value = '';
    score.value = null;
  }

  function setPointLabel(l: 1 | 0): void {
    pointLabel.value = l;
  }

  function scheduleRerun(): void {
    if (rerunTimer) clearTimeout(rerunTimer);
    if (points.value.length === 0) {
      lastSamMask = null;
      scheduleCompose();
      return;
    }
    rerunTimer = setTimeout(() => {
      void runMasking();
    }, 260);
  }

  async function runMasking(): Promise<void> {
    const bmp = sessionBitmap;
    if (mode.value !== 'masking' || !bmp || points.value.length === 0) return;
    const gen = ++runGeneration;
    setBusy(true, points.value.length <= 1 ? t('ai.segmenting') : t('ai.refining'), -1, 'masking');
    try {
      const pixelPoints: AiPromptPoint[] = points.value.map((p) => ({
        x: Math.round(p.x * bmp.width),
        y: Math.round(p.y * bmp.height),
        label: p.label,
      }));
      // AI 档走主进程 onnxruntime-node DirectML（RTX3060 实测约 3s）；web Worker 在本机回退单线程
      // WASM 时整模型编码器会卡死数分钟并独占队列，故仅在原生不可用（纯净档/探测失败）时回退 web。
      let mask: Uint8ClampedArray;
      let sc = 0;
      if (nativeReady.value === true) {
        const dataUrl = bitmapToDataUrl(bmp);
        const r = await runNativeSegmentation(dataUrl, pixelPoints, describeNativeProgress);
        mask = r.mask;
        sc = r.score;
      } else {
        const res = await aiClient.runSegmentation('masking', bmp, pixelPoints, describeWebProgress);
        mask = res.mask;
        sc = res.score;
      }
      if (gen !== runGeneration) return;
      lastSamMask = mask;
      const finalMask = applyBrushStrokes(mask, brushStrokes.value, brushRadius.value);
      previewMask.value = finalMask;
      score.value = sc;
      previewUrl.value = maskToOverlayUrl(finalMask, [255, 64, 86]);
    } catch (err) {
      if (gen === runGeneration) toast('error', t('ai.runFailed', { v: err instanceof Error ? err.message : String(err) }));
    } finally {
      if (gen === runGeneration) setBusy(false);
    }
  }

  function applyAsGradation(): void {
    const mask = previewMask.value;
    if (!mask) return;
    const key = putAiMask(mask);
    const id = editor.addAiGradation(key, {
      exposure: sessionAdj.exposure,
      temperature: sessionAdj.temperature,
      tint: sessionAdj.tint,
    });
    if (id) {
      exit();
      toast('success', t('ai.maskApplied'));
      window.dispatchEvent(new CustomEvent('lumedit:tab', { detail: 'adjust' }));
      // 通知调色面板展开「局部蒙版」分组并滚动定位到刚生成的 AI 层
      window.dispatchEvent(new CustomEvent('lumedit:gradation-applied', { detail: { id } }));
    }
  }

  // ================= 原生像素 AI =================
  function enabledPixelOps(): Array<{ feature: PixelFeature; strength?: number; options: Record<string, number | string> }> {
    const ai = editor.params.ai;
    if (!ai?.enabled) return [];
    const byFeature = new Map<PixelFeature, { strength?: number; options: Record<string, number | string> }>();
    for (const o of ai.operations) {
      if (!o.enabled) continue;
      if ((PIXEL_ORDER as string[]).includes(o.feature)) {
        const strength = typeof o.options.strength === 'number' ? o.options.strength : undefined;
        byFeature.set(o.feature as PixelFeature, { strength, options: o.options });
      }
    }
    return PIXEL_ORDER.filter((f) => byFeature.has(f)).map((f) => ({ feature: f, ...byFeature.get(f)! }));
  }

  function pixelSig(): string {
    const ops = enabledPixelOps();
    if (ops.length === 0) return '';
    // strength 不进模型运行签名：模型只以全效果(strength=1)跑一次，强度由 AiStage shader 实时混合，
    // 这样拖动强度滑杆不会触发重跑（也不会清空已回灌的结果位图）。
    const body = ops
      .map(({ feature, options }) => {
        const { strength: _s, ...modelOpts } = options;
        if (feature === 'inpaint') return `${feature}:${JSON.stringify(modelOpts)}:g${lastInpaintMaskUrl ? inpaintGen : 0}`;
        return `${feature}:${JSON.stringify(modelOpts)}`;
      })
      .join('|');
    return `${editor.imagePath ?? ''}::${JSON.stringify(editor.params.geometry)}::${body}`;
  }

  function sinkBitmap(bmp: ImageBitmap | null): void {
    editor.setAiResultBitmap(bmp);
  }

  /** dataURL → ImageBitmap（涂抹蒙版与原图都走这个） */
  async function decodeDataUrl(url: string): Promise<ImageBitmap> {
    const res = await fetch(url);
    const blob = await res.blob();
    return createImageBitmap(blob);
  }

  /** 原生 AI（主进程 onnxruntime-node）是否可用。纯净版未随包该运行时，恒为 false。 */
  let nativeProbe: boolean | null = null;
  async function nativePixelAvailable(): Promise<boolean> {
    if (nativeProbe === null) {
      try {
        const r = await probeNative();
        nativeProbe = r.available && r.features.length > 0;
      } catch {
        nativeProbe = false;
      }
    }
    return nativeProbe;
  }

  /**
   * 把启用的像素 ops 一次性送主进程原生推理并回灌 AiStage。
   * @param cache true=提交结果（进 pixelCache，供撤销/重做/上下文恢复）；false=滑杆临时预览（只保留一张）
   */
  async function rerunPixelOps(cache = true): Promise<void> {
    if (!editor.hasImage) return;
    const ops = enabledPixelOps();
    if (ops.length === 0) {
      if (!cache) {
        closeBitmap(livePreviewBitmap);
        livePreviewBitmap = null;
      }
      sinkBitmap(null);
      appliedSig.value = '';
      return;
    }
    const inputDataUrl = editor.captureAiInputDataUrl();
    if (!inputDataUrl) {
      toast('error', t('ai.captureFailed'));
      return;
    }
    const sig = pixelSig();
    if (cache) {
      const hit = pixelCache.get(sig);
      if (hit) {
        sinkBitmap(hit);
        appliedSig.value = sig;
        return;
      }
    }

    const dtoList: NativeOpDTO[] = [];
    const single = ops.length === 1;
    for (const { feature, strength, options } of ops) {
      // 单功能：模型跑全效果(strength=1)，UI 强度由 AiStage 在原图↔结果间 shader 混合，拖滑杆零重算；
      // 多功能串联：native 按各自强度内部混合，shader 取 1。
      const s = single ? 1 : strength ?? 0.8;
      if (feature === 'inpaint') {
        if (!lastInpaintMaskUrl) continue;
        dtoList.push({ feature, strength: single ? 1 : strength ?? 1, maskDataUrl: lastInpaintMaskUrl });
      } else if (feature === 'portrait-matting') {
        const bg = String(options.background ?? 'blur');
        dtoList.push({
          feature,
          background: bg === 'white' ? 'white' : bg === 'black' ? 'black' : 'blur',
          strength: single ? 1 : strength ?? 0.9,
        });
      } else if (feature === 'super-res') {
        // 预览「同尺寸清晰度增强」：工作输入限长边 640 再 x4（约 6 个分块，数秒），native 最终缩回
        // 原始预览尺寸，细节增强保留；导出另走 longEdge 2560 / finalUpscale 全分辨率。
        dtoList.push({ feature, scale: 1, strength: s, longEdge: 640 });
      } else if (feature === 'denoise') {
        // 预览限长边 768：SCUNet(Swin) 耗时随像素近似平方增长，独显 768 约数秒；导出另走 1536
        dtoList.push({ feature, strength: s, longEdge: 768 });
      } else {
        dtoList.push({ feature, strength: s });
      }
    }
    if (dtoList.length === 0) {
      sinkBitmap(null);
      appliedSig.value = '';
      return;
    }

    // 纯净版不随包原生 AI 运行时：有浏览器内实现的（inpaint、人像）改走 Canvas + ort-web，
    // 其余像素能力在当前档位本来就没有执行路径，直接说明，不要等到 IPC 报错。
    const only = dtoList.length === 1 ? dtoList[0] : null;
    const webFeature =
      only && (only.feature === 'inpaint' || only.feature === 'portrait-matting')
        ? only.feature
        : null;
    const webPath = !!webFeature && !(await nativePixelAvailable());
    if (webPath && webFeature === 'inpaint' && !lastInpaintMaskUrl) {
      toast('error', t('ai.runFailed', { v: '缺少涂抹蒙版' }));
      return;
    }
    if (webPath) {
      const gen2 = ++runGeneration;
      const feature = webFeature as 'inpaint' | 'portrait-matting';
      setBusy(true, t('ai.preparing'), 0, feature);
      try {
        const imgBmp = await decodeDataUrl(inputDataUrl);
        let out: ImageBitmap;
        if (feature === 'inpaint') {
          const maskBmp = await decodeDataUrl(lastInpaintMaskUrl!);
          out = await runInpaintWeb({
            image: imgBmp,
            mask: maskBmp,
            strength: only!.strength ?? 1,
            onProgress: (r) => setBusy(true, t('ai.inpaintInProgress'), r, 'inpaint'),
          });
          maskBmp.close();
        } else {
          const bg = String(only!.background ?? 'blur');
          const common = {
            image: imgBmp,
            strength: only!.strength ?? 0.9,
            onProgress: (r: number) => setBusy(true, t('ai.segmenting'), r, 'portrait-matting'),
          };
          out =
            bg === 'blur'
              ? await runPortraitBlurWeb(common)
              : await runPortraitCutoutWeb({
                  ...common,
                  background: bg === 'white' ? 'white' : 'black',
                });
        }
        imgBmp.close();
        if (gen2 !== runGeneration) {
          closeBitmap(out);
          return;
        }
        sinkBitmap(out);
        appliedSig.value = sig;
        if (cache) {
          pixelCache.set(sig, out);
          closeBitmap(livePreviewBitmap);
          livePreviewBitmap = null;
        } else {
          closeBitmap(livePreviewBitmap);
          livePreviewBitmap = out;
        }
      } catch (err) {
        if (gen2 === runGeneration) {
          toast('error', t('ai.runFailed', { v: err instanceof Error ? err.message : String(err) }));
        }
      } finally {
        if (gen2 === runGeneration) setBusy(false);
      }
      return;
    }
    if (!webPath && !(await nativePixelAvailable())) {
      toast('error', t('ai.nativeUnavailable'));
      return;
    }

    const gen = ++runGeneration;
    setBusy(true, t('ai.preparing'), 0, dtoList[0].feature);
    try {
      const res = await runNativePixel(inputDataUrl, dtoList, describeNativeProgress);
      if (gen !== runGeneration) {
        closeBitmap(res.bitmap);
        return;
      }
      sinkBitmap(res.bitmap);
      appliedSig.value = sig;
      if (cache) {
        // 同 feature 组合只保留最新提交位图，避免功能重复堆积
        pixelCache.set(sig, res.bitmap);
        closeBitmap(livePreviewBitmap);
        livePreviewBitmap = null;
      } else {
        closeBitmap(livePreviewBitmap);
        livePreviewBitmap = res.bitmap;
      }
    } catch (err) {
      if (err instanceof NativeAiCancelled) {
        toast('info', t('ai.cancelled'));
      } else if (gen === runGeneration) {
        toast('error', t('ai.runFailed', { v: err instanceof Error ? err.message : String(err) }));
      }
    } finally {
      if (gen === runGeneration) setBusy(false);
    }
  }

  /** 压栈并 upsert 一个像素操作，随后按 cache 方式重跑 */
  function upsertPixelOp(
    feature: PixelFeature,
    enabled: boolean,
    options: Record<string, number | string> = {},
    cache = true
  ): void {
    editor.saveSnapshot();
    if (!editor.params.ai) editor.params.ai = { enabled: false, operations: [] };
    const ai = editor.params.ai;
    ai.enabled = true;
    let op = ai.operations.find((o) => o.feature === feature);
    if (!op) {
      op = createAiOperation(feature, { ...options });
      ai.operations.push(op);
    } else {
      op.options = { ...op.options, ...options };
    }
    op.enabled = enabled;
    if (!enabled && feature === 'inpaint') lastInpaintMaskUrl = null;
    void rerunPixelOps(cache);
  }

  /** 滑杆拖动改强度（scrub 整段压一次栈，不逐帧推理）；松手 commit 重跑并提交 */
  function scrubStrength(feature: PixelFeature, value: number, scrubbing: boolean): void {
    editor.mutate(
      (p) => {
        if (!p.ai) p.ai = { enabled: false, operations: [] };
        p.ai.enabled = true;
        let op = p.ai.operations.find((o) => o.feature === feature);
        if (!op) {
          op = createAiOperation(feature, { strength: value });
          p.ai.operations.push(op);
        }
        op.enabled = true;
        op.options.strength = value;
      },
      scrubbing
    );
  }
  let strengthTimer: ReturnType<typeof setTimeout> | null = null;
  function scheduleStrengthRerun(): void {
    // 单个像素功能：强度由 AiStage shader 实时混合，拖动全程不重跑模型
    if (enabledPixelOps().length <= 1) return;
    if (strengthTimer) clearTimeout(strengthTimer);
    strengthTimer = setTimeout(() => void rerunPixelOps(false), 400);
  }
  function commitStrength(): void {
    editor.endScrub();
    if (strengthTimer) {
      clearTimeout(strengthTimer);
      strengthTimer = null;
    }
    // 单功能无需重跑（shader 混合）；多功能串联才需按新强度重跑并缓存
    if (enabledPixelOps().length <= 1) return;
    void rerunPixelOps(true);
  }

  async function togglePixel(
    feature: PixelFeature,
    on: boolean,
    strength?: number,
    /** 仅 portrait-matting 用：换背景方式（LLM 说「背景换白色」时要能传进来） */
    background?: 'blur' | 'white' | 'black'
  ): Promise<void> {
    if (feature === 'portrait-matting') {
      upsertPixelOp(feature, on, { background: background ?? 'blur', strength: strength ?? 0.9 });
    } else if (feature === 'super-res') {
      upsertPixelOp(feature, on, { strength: strength ?? 0.8 });
    } else {
      upsertPixelOp(feature, on, { strength: strength ?? 0.8 });
    }
  }

  function isFeatureOn(feature: PixelFeature): boolean {
    return !!editor.params.ai?.operations.some((o) => o.feature === feature && o.enabled);
  }
  function featureStrength(feature: PixelFeature, fallback = 0.8): number {
    const op = editor.params.ai?.operations.find((o) => o.feature === feature);
    const v = op?.options.strength;
    return typeof v === 'number' ? v : fallback;
  }

  // ---------- 生成式移除 ----------
  async function startInpaint(): Promise<void> {
    if (busy.value) return;
    if (!editor.hasImage) {
      toast('info', t('msg.openImageFirst'));
      return;
    }
    exit(false);
    mode.value = 'inpaint';
    inpaintStrokes.value = [];
    inpaintTool.value = 1;
  }
  function inpaintBegin(nx: number, ny: number, forceLabel?: 1 | 0): void {
    if (mode.value !== 'inpaint') return;
    inpaintStrokes.value.push({ pts: [[nx, ny]], label: forceLabel ?? inpaintTool.value });
  }
  function inpaintAdd(nx: number, ny: number): void {
    if (mode.value !== 'inpaint') return;
    const st = inpaintStrokes.value[inpaintStrokes.value.length - 1];
    if (!st) return;
    const [lx, ly] = st.pts[st.pts.length - 1];
    if (Math.hypot(nx - lx, ny - ly) < 0.004) return;
    st.pts.push([nx, ny]);
  }
  function inpaintUndo(): void {
    inpaintStrokes.value.pop();
  }
  function inpaintClear(): void {
    inpaintStrokes.value = [];
  }
  function setInpaintTool(label: 1 | 0): void {
    inpaintTool.value = label;
  }

  async function applyInpaint(strength = 1): Promise<void> {
    if (busy.value) return;
    const painted = inpaintStrokes.value.some((s) => s.label === 1 && s.pts.length > 0);
    if (!painted) {
      toast('info', t('ai.inpaintEmpty'));
      return;
    }
    const inputDataUrl = editor.captureAiInputDataUrl();
    if (!inputDataUrl) {
      toast('error', t('ai.captureFailed'));
      return;
    }
    try {
      lastInpaintMaskUrl = await rasterInpaintMask(inputDataUrl, inpaintStrokes.value);
      inpaintGen += 1;
      editor.saveSnapshot();
      if (!editor.params.ai) editor.params.ai = { enabled: false, operations: [] };
      const ai = editor.params.ai;
      ai.enabled = true;
      let op = ai.operations.find((o) => o.feature === 'inpaint');
      if (!op) {
        op = createAiOperation('inpaint', { strength, maskGen: inpaintGen });
        ai.operations.push(op);
      } else {
        op.options = { ...op.options, strength, maskGen: inpaintGen };
      }
      op.enabled = true;
      mode.value = 'idle';
      await rerunPixelOps(true);
    } catch (err) {
      toast('error', t('ai.runFailed', { v: err instanceof Error ? err.message : String(err) }));
    }
  }

  // ---------- 人像（原生） ----------
  async function applyPortraitBlur(strength = 0.9): Promise<void> {
    upsertPixelOp('portrait-matting', true, { background: 'blur', strength });
  }

  async function exportPortrait(background: 'transparent' | 'white' | 'black'): Promise<void> {
    if (busy.value || !editor.hasImage) {
      toast('info', t('msg.openImageFirst'));
      return;
    }
    const inputDataUrl = editor.captureAiInputDataUrl(2560);
    if (!inputDataUrl) {
      toast('error', t('ai.captureFailed'));
      return;
    }
    const gen = ++runGeneration;
    setBusy(true, t('ai.segmenting'), 0, 'portrait-matting');
    try {
      let bitmap: ImageBitmap;
      if (await nativePixelAvailable()) {
        const res = await runNativePixel(
          inputDataUrl,
          [{ feature: 'portrait-matting', background, strength: 1 }],
          describeNativeProgress
        );
        if (gen !== runGeneration) {
          closeBitmap(res.bitmap);
          return;
        }
        bitmap = res.bitmap;
      } else {
        // 纯净版：走浏览器内抠图（BiRefNet 蒙版 + Canvas 换底）
        const src = await decodeDataUrl(inputDataUrl);
        bitmap = await runPortraitCutoutWeb({
          image: src,
          background,
          strength: 1,
          onProgress: (r) => setBusy(true, t('ai.segmenting'), r, 'portrait-matting'),
        });
        src.close();
        if (gen !== runGeneration) {
          closeBitmap(bitmap);
          return;
        }
      }
      const ext = background === 'transparent' ? 'png' : 'jpg';
      const mime = background === 'transparent' ? 'image/png' : 'image/jpeg';
      const suffix = background === 'transparent' ? 'cutout' : background === 'white' ? 'white' : 'black';
      const base = editor.imageName.replace(/\.[^.]+$/, '');
      const bytes = await bitmapToBuffer(bitmap, mime, 0.95);
      const saved = await window.api.saveBuffer(
        `${base}-${suffix}.${ext}`,
        [{ name: ext.toUpperCase(), extensions: [ext] }],
        bytes
      );
      closeBitmap(bitmap);
      if (saved) toast('success', t('ai.cutoutExported'));
    } catch (err) {
      if (!(err instanceof NativeAiCancelled)) {
        toast('error', t('msg.exportFail', { v: err instanceof Error ? err.message : String(err) }));
      }
    } finally {
      if (gen === runGeneration) setBusy(false);
    }
  }

  function cancelRunning(): void {
    runGeneration += 1;
    void cancelNativePixel();
    setBusy(false);
  }

  /** WebGL 上下文丢失恢复后：用最近提交/预览位图重新喂给 AiStage */
  function resinkLast(): void {
    const b = (appliedSig.value && pixelCache.get(appliedSig.value)) || livePreviewBitmap;
    if (b) sinkBitmap(b);
  }

  function exit(clearOverlay = true): void {
    if (rerunTimer) {
      clearTimeout(rerunTimer);
      rerunTimer = null;
    }
    if (composeTimer) {
      clearTimeout(composeTimer);
      composeTimer = null;
    }
    runGeneration += 1;
    mode.value = 'idle';
    points.value = [];
    pointLabel.value = 1;
    maskTool.value = 'point';
    brushStrokes.value = [];
    inpaintStrokes.value = [];
    score.value = null;
    if (sessionBitmap) {
      sessionBitmap.close();
      sessionBitmap = null;
    }
    if (clearOverlay) {
      previewMask.value = null;
      portraitMask.value = null;
      previewUrl.value = '';
      lastSamMask = null;
    }
    setBusy(false);
  }

  /**
   * 构造「全分辨率导出」用的原生像素操作链。
   * @param upscale 导出超分倍率：1=原尺寸（仅应用已启用像素 AI），2/4=最终放大（输出长边约 4096/8192）。
   *
   * 关键：upscale 2/4 的超分**不**放进两阶段 GL 调色管线。若先放大再在 44MP（RGBA16F≈358MB/张）上
   * 跑 7+ 调色 stage，Worker 多张全分辨率纹理会 OOM（实测 Array buffer allocation failed /
   * DataCloneError out of memory）。因此超分作为「调色完成后、水印合成前」的最终一步，
   * 放大结果只经一次 2D 编码，不再进 GL。返回 finalUpscale 由 exporter 在末尾执行。
   * 降噪/锐化限边长处理后由主进程缩回原尺寸。
   * 返回 null 表示本次导出既无像素 AI 也无放大。
   */
  function buildExportNative(
    upscale: 1 | 2 | 4
  ): { ops: NativeOpDTO[]; inpaintMaskDataUrl?: string; finalUpscale?: 2 | 4 } | null {
    // 纯净档没有原生运行时，但 inpaint 有浏览器内实现 —— 不能因为没原生就整个跳过，
    // 否则预览里已经移除的物体，导出时又会回来（预览与导出不一致，是最难查的一类 bug）。
    const webCapable =
      enabledPixelOps().some((e) => e.feature === 'inpaint' && lastInpaintMaskUrl) ||
      enabledPixelOps().some((e) => e.feature === 'portrait-matting');
    if (!nativeReady.value && !webCapable) return null;
    const byFeature = new Map(enabledPixelOps().map((e) => [e.feature, e]));
    const ops: NativeOpDTO[] = [];
    let inpaintMaskDataUrl: string | undefined;
    let finalUpscale: 2 | 4 | undefined;
    const order: PixelFeature[] = ['inpaint', 'denoise', 'sharpen', 'super-res', 'portrait-matting'];
    for (const feature of order) {
      // 纯净档只放行有浏览器内实现的两项（生成式移除、人像），其余继续跳过
      if (!nativeReady.value && feature !== 'inpaint' && feature !== 'portrait-matting') continue;
      const e = byFeature.get(feature);
      if (feature === 'super-res') {
        if (upscale === 2 || upscale === 4) {
          // 交给 exporter 在调色/水印前做最终放大，不进两阶段 GL 管线
          finalUpscale = upscale;
        } else if (e) {
          ops.push({ feature: 'super-res', scale: 1, longEdge: 2560, strength: 1 });
        }
        continue;
      }
      if (!e) continue;
      const strength = e.strength;
      if (feature === 'inpaint') {
        if (!lastInpaintMaskUrl) continue; // 蒙版已随切图/清空失效
        inpaintMaskDataUrl = lastInpaintMaskUrl;
        ops.push({ feature, strength: strength ?? 1 });
      } else if (feature === 'portrait-matting') {
        const bg = String(e.options.background ?? 'blur');
        ops.push({
          feature,
          background: bg === 'white' ? 'white' : bg === 'black' ? 'black' : 'blur',
          strength: strength ?? 0.9,
        });
      } else if (feature === 'denoise') {
        // SCUNet(Swin) 整图耗时随像素近似平方增长：实测 2560 长边约 200s、1536 约 25-35s。
        // 降噪对极限分辨率不敏感，1536 处理后 bicubic 缩回，质量足够且不卡。
        ops.push({ feature, strength: strength ?? 0.8, longEdge: 1536 });
      } else if (feature === 'sharpen') {
        ops.push({ feature, strength: strength ?? 0.8, longEdge: 2048 });
      }
    }
    if (ops.length === 0 && !finalUpscale) return null;
    return { ops, inpaintMaskDataUrl, finalUpscale };
  }

  function clearAllPixel(): void {
    cancelRunning();
    editor.saveSnapshot();
    if (!editor.params.ai) editor.params.ai = { enabled: false, operations: [] };
    const ai = editor.params.ai;
    ai.operations.forEach((o) => {
      if ((PIXEL_ORDER as string[]).includes(o.feature)) o.enabled = false;
    });
    ai.enabled = ai.operations.some((o) => o.enabled);
    lastInpaintMaskUrl = null;
    pixelCache.forEach(closeBitmap);
    pixelCache.clear();
    closeBitmap(livePreviewBitmap);
    livePreviewBitmap = null;
    appliedSig.value = '';
    sinkBitmap(null);
  }

  // ---------- 状态同步 ----------
  watch(
    () => `${editor.imagePath ?? ''}::${JSON.stringify(editor.params.geometry)}`,
    () => {
      lastInpaintMaskUrl = null;
      pixelCache.forEach(closeBitmap);
      pixelCache.clear();
      closeBitmap(livePreviewBitmap);
      livePreviewBitmap = null;
      appliedSig.value = '';
      sinkBitmap(null);
      if (enabledPixelOps().length > 0) {
        if (strengthTimer) clearTimeout(strengthTimer);
        strengthTimer = setTimeout(() => void rerunPixelOps(true), 300);
      }
    }
  );

  watch(
    () =>
      (editor.params.ai?.operations ?? [])
        .map((o) => `${o.feature}:${o.enabled ? 1 : 0}:${JSON.stringify(o.options)}`)
        .join('|'),
    () => {
      const expect = pixelSig();
      if (expect === appliedSig.value) return;
      if (!expect) {
        sinkBitmap(null);
        appliedSig.value = '';
        return;
      }
      const cached = pixelCache.get(expect);
      if (cached) {
        sinkBitmap(cached);
        appliedSig.value = expect;
      } else {
        sinkBitmap(null);
        appliedSig.value = '';
      }
    }
  );

  watch(
    () => editor.hasImage,
    (has) => {
      if (!has) {
        exit();
        pixelCache.forEach(closeBitmap);
        pixelCache.clear();
        closeBitmap(livePreviewBitmap);
        livePreviewBitmap = null;
        appliedSig.value = '';
        lastInpaintMaskUrl = null;
      }
    }
  );
  watch(
    () => editor.imagePath,
    (n, old) => {
      if (old && n !== old) exit();
    }
  );

  void probe();

  return {
    mode,
    points,
    pointLabel,
    maskTool,
    brushStrokes,
    brushRadius,
    previewMask,
    portraitMask,
    previewUrl,
    sessionAdj,
    setSessionAdj,
    busy,
    progressRatio,
    busyText,
    busyFeature,
    score,
    nativeReady,
    inpaintStrokes,
    inpaintTool,
    startMasking,
    addPoint,
    setMaskTool,
    brushBegin,
    brushAdd,
    brushEnd,
    undoBrush,
    clearBrush,
    undoPoint,
    clearPoints,
    setPointLabel,
    applyAsGradation,
    startInpaint,
    inpaintBegin,
    inpaintAdd,
    inpaintUndo,
    inpaintClear,
    setInpaintTool,
    applyInpaint,
    togglePixel,
    isFeatureOn,
    featureStrength,
    scrubStrength,
    scheduleStrengthRerun,
    commitStrength,
    applyPortraitBlur,
    exportPortrait,
    rerunPixelOps,
    buildExportNative,
    cancelRunning,
    resinkLast,
    clearAllPixel,
    probe,
    exit,
  };
});
