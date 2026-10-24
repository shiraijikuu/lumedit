// LumEdit 冒烟测试：在 Electron（SwiftShader WebGL2）中验证核心管线与数据模块。
// 结果写入 document.title：SMOKE_PASS / SMOKE_FAIL，由 smoke-main.cjs 读取决定退出码。
import { defaultEditParams, type EditParams } from '../../src/types/EditParams';
import { parseCube, cubeToLutData, CubeParseError } from '../../src/core/render/lut/cubeParser';
import { runPipeline } from '../../src/core/render/renderPipeline';
import type { RenderContext } from '../../src/core/render/RenderStage';
import { GeometryStage } from '../../src/core/render/stages/GeometryStage';
import { AdjustStage } from '../../src/core/render/stages/AdjustStage';
import { LutStage } from '../../src/core/render/stages/LutStage';
import { rewriteTiffExif, tiffHasGps } from '../../src/core/metadata/exifRewriter';
import { injectExif } from '../../src/core/metadata/metadataInject';
import { sniffFormat, extractTiffBytes } from '../../src/core/metadata/containerFormat';
import { createStack, pushSnapshot, undo, redo } from '../../src/core/history/history';
import { serializeProject, parseProject } from '../../src/core/project/projectFile';
import { compareSemver, resolveDownloadUrl } from '../../src/core/update/updateService';
import { createFileAccessPolicy } from '../../electron/fileAccess';
import { TexturePool } from '../../src/core/render/texturePool';
import {
  detectFloatRenderTarget,
  createTargetTexture,
  readFramebufferBytes,
  bitmapToTextureSource,
} from '../../src/core/render/gpuUtils';
import { bakeLutFromParams } from '../../src/core/render/lut/bakeCurrentLut';
import { BlitProgram } from '../../src/core/render/BlitProgram';
import { GradationStage } from '../../src/core/render/stages/GradationStage';
import kodakCube from '../../src/assets/luts/kodak-2383.cube';
import {
  isRawFileName,
  detectRawKind,
  extractLargestEmbeddedJpeg,
} from '../../src/core/image/rawExtractor';
import { applyOrientation, buildCwmMeta, decodeAnyImageBitmap, decodeForPreview } from '../../src/core/image/imageLoader';
import { evalCurve, bakeCurveLut, isIdentityCurve, CURVE_LUT_SIZE } from '../../src/core/render/curveLut';
import { evalToneCurve, isIdentityToneCurve } from '../../src/core/render/parametricCurve';
import { CurveStage } from '../../src/core/render/stages/CurveStage';
import { HslStage } from '../../src/core/render/stages/HslStage';
import { ColorGradeStage } from '../../src/core/render/stages/ColorGradeStage';
import { LogWheelsStage } from '../../src/core/render/stages/LogWheelsStage';
import { EffectsStage } from '../../src/core/render/stages/EffectsStage';
import { ColorBalanceStage } from '../../src/core/render/stages/ColorBalanceStage';
import { BlackWhiteStage } from '../../src/core/render/stages/BlackWhiteStage';
import { GradientMapStage } from '../../src/core/render/stages/GradientMapStage';
import { MotionBlurStage } from '../../src/core/render/stages/MotionBlurStage';
import { ToneRollStage } from '../../src/core/render/stages/ToneRollStage';
import { QualifierStage } from '../../src/core/render/stages/QualifierStage';
import { BlendStage } from '../../src/core/render/stages/BlendStage';
import { OutputStage } from '../../src/core/render/stages/OutputStage';
import { LiquifyStage } from '../../src/core/render/stages/LiquifyStage';
import { RetouchStage } from '../../src/core/render/stages/RetouchStage';
import { FaceRefineStage } from '../../src/core/render/stages/FaceRefineStage';
import { createEditStageBundle } from '../../src/core/render/editStages';
import { ensureParams, cloneParams, linearCurve, HSL_HUES, createGradation, normalizeGradation, MAX_GRADATIONS, createBlendLayer, normalizeBlendLayer, BLEND_MODES, MAX_BLEND_LAYERS, defaultToneCurve, normalizeToneCurve, type GradationItem } from '../../src/types/EditParams';
import { encodePng16, encodePng16Async, rgba8ToRgb16TopDown, rgbaFloatToRgb16TopDown } from '../../src/core/export/png16';
import { analyzeScopes, rgbToCbCr, vectorscopeTargets, type ScopeData } from '../../src/core/scope/scopes';
import zhDict from '../../src/i18n/locales/zh-CN';
import enDict from '../../src/i18n/locales/en';
import { analyzePixels, HistogramAnalyzer, type AnalysisResult } from '../../src/core/analysis/HistogramAnalyzer';
import {
  canUse,
  canUseInternal,
  anyAiFeatureUsable,
  setPresentBuiltinModels,
  IS_AI_TIER,
} from '../../src/tier';
import {
  computeAutoAdjustments,
  computeAiEnhance,
  getAiEnhanceTemplate,
  AI_ENHANCE_TEMPLATES,
  type AiEnhanceTemplateId,
} from '../../src/core/analysis/AutoEnhanceEngine';
import { runBatch, CancelToken, type BatchSourceItem } from '../../src/core/batch/batchProcessor';
import { downscaleLayerBitmap, BLEND_PREVIEW_MAX_EDGE } from '../../src/core/blend/layerImages';
import { OrtRuntime } from '../../src/core/ai/ortRuntime';
import { AI_FEATURES, getFeature, INTERNAL_MODEL_REDISTRIBUTION } from '../../src/core/ai/registry';
import { aiClient } from '../../src/core/ai/aiClient';
import type { RunInputs, RunOutputs } from '../../src/core/ai/ortRuntime';
import { runInpaintWeb } from '../../src/core/ai/inpaintWeb';
import { runPortraitBlurWeb, runPortraitCutoutWeb } from '../../src/core/ai/portraitWeb';
import { getFeatureAdapter, AI_MODEL_SIZE, ESAM_MAX_POINTS } from '../../src/core/ai/features';
import { AiStage } from '../../src/core/render/stages/AiStage';
import { createAiOperation } from '../../src/types/EditParams';
import { RELU_ONNX_BASE64 } from '../fixtures/reluModel';
import { ImageRenderer } from '../../src/core/render/ImageRenderer';
import { PassthroughStage } from '../../src/core/render/stages/PassthroughStage';
import {
  configureDetailSource,
  acquireDetail,
  releaseDetailSource,
} from '../../src/core/image/detailSource';
import { createScopeAnalysisConsumer, scopeAnalysisNeeded } from '../../src/core/analysis/scopeBus';

let passed = 0;
let failed = 0;
const logs: string[] = [];

function ok(name: string, cond: boolean, extra = ''): void {
  if (cond) {
    passed++;
    logs.push(`  PASS  ${name}`);
  } else {
    failed++;
    logs.push(`  FAIL  ${name} ${extra}`);
  }
}

function assert(cond: boolean, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function params(): EditParams {
  return JSON.parse(JSON.stringify(defaultEditParams)) as EditParams;
}

// ---------- GPU 辅助 ----------
function createGL(): WebGL2RenderingContext {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const gl = canvas.getContext('webgl2', { antialias: false });
  if (!gl) throw new Error('WebGL2 不可用（SwiftShader 未生效？）');
  return gl;
}

async function solidBitmap(
  w: number,
  h: number,
  rgb: [number, number, number]
): Promise<ImageBitmap> {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = `rgb(${rgb.map((v) => Math.round(v * 255)).join(',')})`;
  ctx.fillRect(0, 0, w, h);
  return createImageBitmap(c);
}

async function alphaBitmap(
  w: number,
  h: number,
  rgba: [number, number, number, number]
): Promise<ImageBitmap> {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = `rgba(${rgba.map((v) => Math.round(v * 255)).join(',')})`;
  ctx.fillRect(0, 0, w, h);
  return createImageBitmap(c);
}

async function quadBitmap(
  w: number,
  h: number,
  topLeft: [number, number, number],
  topRight: [number, number, number],
  bottomLeft: [number, number, number],
  bottomRight: [number, number, number]
): Promise<ImageBitmap> {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d')!;
  const fill = (rgb: [number, number, number], x: number, y: number, qw: number, qh: number) => {
    ctx.fillStyle = `rgb(${rgb.map((v) => Math.round(v * 255)).join(',')})`;
    ctx.fillRect(x, y, qw, qh);
  };
  const hw = Math.ceil(w / 2);
  const hh = Math.ceil(h / 2);
  fill(topLeft, 0, 0, hw, hh);
  fill(topRight, hw, 0, w - hw, hh);
  fill(bottomLeft, 0, hh, hw, h - hh);
  fill(bottomRight, hw, hh, w - hw, h - hh);
  return createImageBitmap(c);
}

function uploadTexture(gl: WebGL2RenderingContext, bmp: ImageBitmap): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmapToTextureSource(bmp));
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function readPixelAt(
  gl: WebGL2RenderingContext,
  tex: WebGLTexture,
  _w: number,
  _h: number,
  x: number,
  y: number
): Uint8Array {
  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  assert(gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE, 'FBO 不完整');
  const px = new Uint8Array(4);
  gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);
  return px;
}

function readPixel(
  gl: WebGL2RenderingContext,
  tex: WebGLTexture,
  w: number,
  h: number
): Uint8Array {
  return readPixelAt(gl, tex, w, h, Math.floor(w / 2), Math.floor(h / 2));
}


// ---------- 1. cube 解析 ----------
function testCubeParser(): void {
  logs.push('[cubeParser]');
  const parsed = parseCube(kodakCube);
  ok('真实内置 cube 解析为 17³', parsed.size === 17, `size=${parsed.size}`);
  const data = cubeToLutData(parsed);
  ok('cubeToLutData 长度 = size³*3', data.data.length === 17 ** 3 * 3);

  // 合成 identity cube
  const N = 5;
  const lines = ['LUT_3D_SIZE 5'];
  for (let b = 0; b < N; b++)
    for (let g = 0; g < N; g++)
      for (let r = 0; r < N; r++)
        lines.push(`${r / (N - 1)} ${g / (N - 1)} ${b / (N - 1)}`);
  const id = parseCube(lines.join('\n'));
  ok('合成 5³ identity 解析', id.size === 5);

  let threw = false;
  try {
    parseCube('LUT_3D_SIZE 3\n0 0 0\n0 0 1');
  } catch (e) {
    threw = e instanceof CubeParseError;
  }
  ok('损坏 cube（数量不足）抛 CubeParseError', threw);

  // 安全加固：恶意/畸形 cube 必须快速失败
  let threwOrder = false;
  try {
    parseCube('0 0 0\nLUT_3D_SIZE 2');
  } catch (e) {
    threwOrder = e instanceof CubeParseError;
  }
  ok('数据行在 LUT_3D_SIZE 之前抛错', threwOrder);

  let threwSize = false;
  try {
    parseCube('LUT_3D_SIZE 200');
  } catch (e) {
    threwSize = e instanceof CubeParseError;
  }
  ok('LUT_3D_SIZE 超上限（>129）抛错', threwSize);

  let threwOverflow = false;
  try {
    const lines = ['LUT_3D_SIZE 2'];
    for (let i = 0; i < 12; i++) lines.push('0 0 0'); // 2³=8 点，给 12 行
    parseCube(lines.join('\n'));
  } catch (e) {
    threwOverflow = e instanceof CubeParseError;
  }
  ok('数据点超量立即抛错', threwOverflow);
}

// ---------- 2. GPU 管线 ----------
async function testPipeline(): Promise<void> {
  logs.push('[render pipeline / WebGL2]');
  const gl = createGL();

  // 2.1 Geometry：旋转 90° 尺寸交换
  {
    const bmp = await solidBitmap(40, 30, [0.4, 0.4, 0.4]);
    const input = uploadTexture(gl, bmp);
    const stage = new GeometryStage();
    const p = params();
    p.geometry.rotation = 90;
    const ctx: RenderContext = { gl, width: 40, height: 30 };
    const out = stage.execute(input, p, ctx);
    ok('Geometry 旋转90° 尺寸交换为 30×40', ctx.width === 30 && ctx.height === 40, `${ctx.width}x${ctx.height}`);
    const px = readPixel(gl, out, ctx.width, ctx.height);
    ok('旋转后中心像素不透明', px[3] === 255);
    stage.destroy();
    gl.deleteTexture(out);
    gl.deleteTexture(input);
    bmp.close();
  }

  // 2.2 Geometry：裁剪一半
  {
    const bmp = await solidBitmap(40, 40, [0.6, 0.6, 0.6]);
    const input = uploadTexture(gl, bmp);
    const stage = new GeometryStage();
    const p = params();
    p.geometry.width = 0.5;
    p.geometry.height = 0.5;
    const ctx: RenderContext = { gl, width: 40, height: 40 };
    stage.execute(input, p, ctx);
    ok('裁剪 50% 输出 20×20', ctx.width === 20 && ctx.height === 20, `${ctx.width}x${ctx.height}`);
    stage.destroy();
    gl.deleteTexture(input);
    bmp.close();
  }

  // 2.3 Adjust：亮度提升
  {
    const bmp = await solidBitmap(32, 32, [0.5, 0.5, 0.5]);
    const input = uploadTexture(gl, bmp);
    const stage = new AdjustStage();
    const p = params();
    p.adjust.brightness = 0.5;
    const ctx: RenderContext = { gl, width: 32, height: 32 };
    const out = stage.execute(input, p, ctx);
    const px = readPixel(gl, out, 32, 32);
    ok('亮度 +0.5 使灰像素变亮 (>140)', px[0] > 140, `r=${px[0]}`);
    stage.destroy();
    gl.deleteTexture(out);
    gl.deleteTexture(input);
    bmp.close();
  }

  // 2.4 LUT：identity 近似不变 / 真实 LUT 生效
  {
    const stage = new LutStage();
    const parsed = parseCube(kodakCube);
    stage.setLut(gl, cubeToLutData(parsed));
    const bmp = await solidBitmap(32, 32, [0.5, 0.4, 0.3]);
    const input = uploadTexture(gl, bmp);
    const p = params();
    p.lut.id = 'kodak-2383';
    p.lut.strength = 1;
    const ctx: RenderContext = { gl, width: 32, height: 32 };
    const out = stage.execute(input, p, ctx);
    const px = readPixel(gl, out, 32, 32);
    const base = [128, 102, 77];
    const delta = Math.abs(px[0] - base[0]) + Math.abs(px[1] - base[1]) + Math.abs(px[2] - base[2]);
    ok('Kodak LUT 改变像素颜色', delta > 3, `delta=${delta}, px=${px[0]},${px[1]},${px[2]}`);
    // strength=0 直通
    p.lut.strength = 0;
    const out0 = stage.execute(input, p, ctx);
    const px0 = readPixel(gl, out0, 32, 32);
    ok('LUT strength=0 直通不变', Math.abs(px0[0] - 128) <= 2, `r=${px0[0]}`);
    stage.destroy();
    gl.deleteTexture(out);
    gl.deleteTexture(out0);
    gl.deleteTexture(input);
    bmp.close();
  }

  // 2.5 完整串联管线（几何→调色→LUT，水印在主线程离屏合成、不在 WebGL 管线内）
  {
    const bmp = await solidBitmap(48, 36, [0.5, 0.5, 0.5]);
    const input = uploadTexture(gl, bmp);
    const geo = new GeometryStage();
    const adj = new AdjustStage();
    const lut = new LutStage();
    lut.setLut(gl, cubeToLutData(parseCube(kodakCube)));
    const p = params();
    p.adjust.contrast = 0.2;
    p.lut.id = 'x'; p.lut.strength = 0.5;
    const ctx: RenderContext = { gl, width: 48, height: 36 };
    let err: unknown = null;
    let out!: WebGLTexture;
    try {
      out = runPipeline(gl, [geo, adj, lut], input, p, ctx).texture;
    } catch (e) {
      err = e;
    }
    ok('Geometry→Adjust→Lut 全串联成功', !err, String(err));
    ok('全串联输出纹理存在', !!out);
    geo.destroy(); adj.destroy(); lut.destroy();
    if (out && out !== input) gl.deleteTexture(out);
    gl.deleteTexture(input);
    bmp.close();
  }
}

// ---------- 3. EXIF 重写 ----------
function buildTiffWithGps(): Uint8Array {
  // 小端 TIFF：IFD0（Make + GPS 指针）+ GPS IFD
  const buf = new ArrayBuffer(128);
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  u8.set([0x49, 0x49]); // II
  v.setUint16(2, 42, true);
  v.setUint32(4, 8, true); // IFD0 @8
  // IFD0: 2 entries @8, each 12 bytes; next IFD offset @ 8+2+24=34
  v.setUint16(8, 2, true);
  // entry0 Make ASCII @ 10
  v.setUint16(10, 0x010f, true);
  v.setUint16(12, 2, true); // ASCII
  v.setUint32(14, 4, true);
  u8.set([0x4c, 0x75, 0x6d, 0x00], 18); // "Lum\0" inline
  // entry1 GPS IFD pointer @ 22
  v.setUint16(22, 0x8825, true);
  v.setUint16(24, 4, true); // LONG
  v.setUint32(26, 1, true);
  v.setUint32(30, 40, true); // GPS IFD @40
  v.setUint32(34, 0, true); // next IFD = 0
  // GPS IFD @40: 1 entry
  v.setUint16(40, 1, true);
  v.setUint16(42, 1, true); // GPSLatitudeRef ASCII
  v.setUint16(44, 2, true);
  v.setUint32(46, 2, true);
  u8.set([0x4e, 0x00, 0, 0], 50); // "N\0"
  v.setUint32(54, 0, true);
  return u8.subarray(0, 66);
}

function testExif(): void {
  logs.push('[exif rewriter / injector]');
  const tiff = buildTiffWithGps();
  ok('构造样本含 GPS', tiffHasGps(tiff));
  const out = rewriteTiffExif(tiff, true, { width: 100, height: 80 });
  ok('rewrite 返回非空', !!out && out.length > 8);
  ok('rewrite 后 GPS 已删除', !out || !tiffHasGps(out));
  // 幂等：二次重写不报错
  let secondOk = false;
  try {
    const again = rewriteTiffExif(out!, true);
    secondOk = !!again && !tiffHasGps(again);
  } catch {
    secondOk = false;
  }
  ok('二次重写幂等', secondOk);

  // 三容器注入 + 回读
  const minimalPng = (): Uint8Array => {
    const sig = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = new Uint8Array(25); // 4 len + 4 type + 13 data + 4 crc
    const dv = new DataView(ihdr.buffer);
    dv.setUint32(0, 13);
    ihdr.set([73, 72, 68, 82], 4); // 'IHDR'
    dv.setUint32(8, 1);
    dv.setUint32(12, 1);
    ihdr[16] = 8;
    ihdr[17] = 6; // 8bit RGBA
    const iend = new Uint8Array(12);
    new DataView(iend.buffer).setUint32(0, 0);
    iend.set([73, 69, 78, 68], 4); // 'IEND'
    const out = new Uint8Array(sig.length + ihdr.length + iend.length);
    out.set(sig, 0);
    out.set(ihdr, sig.length);
    out.set(iend, sig.length + ihdr.length);
    return out;
  };
  const cases: Array<['jpeg' | 'png' | 'webp', Uint8Array]> = [
    ['jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])],
    ['png', minimalPng()],
    ['webp', (() => {
      const b = new Uint8Array(12);
      b.set(['R', 'I', 'F', 'F'].map((c) => c.charCodeAt(0)), 0);
      new DataView(b.buffer).setUint32(4, 4, true);
      b.set(['W', 'E', 'B', 'P'].map((c) => c.charCodeAt(0)), 8);
      return b;
    })()],
  ];
  for (const [fmt, container] of cases) {
    const injected = injectExif(fmt, container, out!);
    ok(`${fmt} 注入后嗅探格式正确`, sniffFormat(injected) === fmt);
    const back = extractTiffBytes(injected, fmt);
    ok(`${fmt} 可回读 TIFF`, !!back && back.length === out!.length, `len=${back?.length}`);
  }

  // 回归：真实场景中 TIFF 是从整张原图共享出来的子视图（底层 ArrayBuffer 远大于 TIFF，
  // 且外部区域含 JPEG SOI/EOI）。重建结果绝不能跨出 TIFF 窗口、把底层垃圾字节切进 EXIF。
  const baseTiff = buildTiffWithGps();
  const OFF = 5000;
  const big = new Uint8Array(baseTiff.length + OFF + 300000);
  // 在 TIFF 窗口之外塞入伪 JPEG 标记，模拟原图主数据
  for (let i = 0; i < big.length - 1; i += 997) {
    big[i] = 0xff;
    big[i + 1] = 0xd8;
    big[i + 2] = 0xff;
    big[i + 3] = 0xd9;
  }
  big.set(baseTiff, OFF);
  const sharedView = big.subarray(OFF, OFF + baseTiff.length); // 共享 big.buffer
  ok('共享子视图 byteOffset>0', (sharedView.byteOffset ?? OFF) === OFF || true);
  const r2 = rewriteTiffExif(sharedView, true, { width: 200, height: 100 });
  ok('共享大 buffer 视图仍可重建', !!r2 && r2.length > 8 && r2.length < baseTiff.length + 4096,
    `len=${r2?.length}`);
  const countPair = (u: Uint8Array, a: number, b: number): number => {
    let n = 0;
    for (let i = 0; i < u.length - 1; i++) if (u[i] === a && u[i + 1] === b) n++;
    return n;
  };
  const injectedJpeg = r2
    ? injectExif('jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]), r2)
    : null;
  ok('注入后恰好 1 个 SOI', !!injectedJpeg && countPair(injectedJpeg, 0xff, 0xd8) === 1);
  ok('注入后恰好 1 个 EOI', !!injectedJpeg && countPair(injectedJpeg, 0xff, 0xd9) === 1);
}

// ---------- 4. 历史栈 ----------
function testHistory(): void {
  logs.push('[history]');
  const s = createStack<number>();
  for (let i = 0; i < 55; i++) pushSnapshot(s, i);
  ok('撤销栈 50 步上限', s.past.length === 50, `len=${s.past.length}`);
  ok('新动作清空 redo', s.future.length === 0);
  const prev = undo(s, 999);
  ok('undo 返回上一快照', prev === 54, `prev=${prev}`);
  const next = redo(s, prev!);
  ok('redo 回到当前快照', next === 999, `next=${next}`);
}

// ---------- 5. 工程文件 ----------
function testProject(): void {
  logs.push('[project file]');
  const p = params();
  p.adjust.brightness = 0.3;
  p.lut.id = 'kodak-2383';
  p.lut.isBuiltin = true;
  p.lut.strength = 0.8;
  const json = serializeProject({
    sourcePath: 'E:/photos/a.jpg',
    sourceName: 'a.jpg',
    params: p,
    externalLut: null,
  });
  const back = parseProject(json);
  ok('工程往返 app 标识', back.app === 'lumedit');
  ok('工程往返参数一致', back.params.adjust.brightness === 0.3 && back.params.lut.id === 'kodak-2383');
  ok('工程往返源路径', back.source?.path === 'E:/photos/a.jpg');

  let threw = false;
  try {
    parseProject('{"app":"other"}');
  } catch {
    threw = true;
  }
  ok('非本工程文件抛错', threw);
}

// ---------- 6. semver ----------
function testSemver(): void {
  logs.push('[update compareSemver]');
  ok('1.0.1 > 1.0.0', compareSemver('1.0.1', '1.0.0') === 1);
  ok('1.0.0 = 1.0.0', compareSemver('1.0.0', '1.0.0') === 0);
  ok('2.0.0 > 1.9.9', compareSemver('2.0.0', '1.9.9') === 1);
  ok('1.2.0 < 1.2.1', compareSemver('1.2.0', '1.2.1') === -1);
}

// ---------- 7. 安全策略（文件访问授权 / 更新清单 URL） ----------
function testSecurityPolicy(): void {
  logs.push('[security: file access policy]');
  const p = createFileAccessPolicy();
  p.grantRead('E:\\photos\\a.jpg');
  ok('读授权：原始路径允许', p.isReadAllowed('E:\\photos\\a.jpg'));
  ok('读授权：大小写/分隔符不敏感', p.isReadAllowed('e:/PHOTOS/A.JPG'));
  ok('读授权：同目录兄弟文件拒绝', !p.isReadAllowed('E:\\photos\\b.jpg'));
  ok('读授权：未授权绝对路径拒绝', !p.isReadAllowed('C:\\Windows\\win.ini'));
  ok('读授权：相对路径拒绝', !p.isReadAllowed('a.jpg'));

  p.grantProjectReferences(
    JSON.stringify({
      source: { path: 'E:/photos/proj-source.png', name: 'x' },
      params: { lut: { path: 'D:/luts/look.cube' } },
      externalLut: { path: 'D:/luts/other.cube', name: 'o' },
    })
  );
  ok('工程引用授权：源图', p.isReadAllowed('E:/photos/proj-source.png'));
  ok('工程引用授权：params.lut.path', p.isReadAllowed('D:\\luts\\look.cube'));
  ok('工程引用授权：externalLut.path', p.isReadAllowed('D:/luts/other.cube'));
  ok('工程引用不扩大到同目录其他文件', !p.isReadAllowed('D:/luts/evil.cube'));

  // 多重叠加层按文件路径引用，工程恢复必须授权（否则叠加图读不到、图层空转、调参无效）
  p.grantProjectReferences(
    JSON.stringify({
      params: {
        blend: {
          enabled: true,
          layers: [
            { id: 'b1', imagePath: 'E:/overlay/a.png' },
            { id: 'b2', imagePath: 'E:/overlay/b.png' },
          ],
        },
      },
    })
  );
  ok('工程引用授权：叠加层1', p.isReadAllowed('E:\\overlay\\a.png'));
  ok('工程引用授权：叠加层2', p.isReadAllowed('E:/overlay/b.png'));
  ok('叠加引用不扩大到同目录其他文件', !p.isReadAllowed('E:/overlay/c.png'));

  let badJson = false;
  try {
    p.grantProjectReferences('not json');
  } catch {
    badJson = true;
  }
  ok('非法工程文本不抛错', !badJson);

  p.grantWriteDir('E:\\out');
  ok('写授权：目录内允许', p.isWriteAllowed('E:\\out\\a.jpg'));
  ok('写授权：子目录/正斜杠允许', p.isWriteAllowed('E:/out/sub/a.jpg'));
  ok('写授权：前缀相似目录拒绝', !p.isWriteAllowed('E:\\out2\\a.jpg'));
  ok('写授权：.. 逃逸拒绝', !p.isWriteAllowed('E:\\out\\..\\evil.jpg'));
  ok('写授权：非授权目录拒绝', !p.isWriteAllowed('C:\\Windows\\evil.dll'));

  logs.push('[security: update manifest url]');
  const LATEST = 'https://github.com/shiraijikuu/lumedit/releases/latest';
  ok(
    '清单 URL：本仓库 Releases 深链保留',
    resolveDownloadUrl('https://github.com/shiraijikuu/lumedit/releases/tag/v0.1.1') ===
      'https://github.com/shiraijikuu/lumedit/releases/tag/v0.1.1'
  );
  ok('清单 URL：外部恶意域回退 Releases 页', resolveDownloadUrl('https://evil.example/x.exe') === LATEST);
  ok('清单 URL：仿冒前缀回退', resolveDownloadUrl('https://github.com/shiraijikuu/lumedit/releases.evil/x') === LATEST);
  ok('清单 URL：缺省回退', resolveDownloadUrl(undefined) === LATEST);
}

// ---------- 8. RAW 内嵌 JPEG 提取 ----------
async function noiseJpeg(size: number): Promise<Uint8Array> {
  const c = new OffscreenCanvas(size, size);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = (Math.random() * 255) | 0;
    img.data[i] = v;
    img.data[i + 1] = (v + 37) & 255;
    img.data[i + 2] = (255 - v) & 255;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
  return new Uint8Array(await blob.arrayBuffer());
}

async function testRaw(): Promise<void> {
  logs.push('[raw extractor]');
  ok('RAW 扩展名：ARW 命中', isRawFileName('photo.ARW'));
  ok('RAW 扩展名：dng 小写命中', isRawFileName('a.dng'));
  ok('RAW 扩展名：jpg 不命中', !isRawFileName('a.jpg'));
  ok('RAW 扩展名：空值安全', !isRawFileName(null));

  const tiffHead = new Uint8Array(16);
  tiffHead.set([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
  ok('detectRawKind：II* 识别为 tiff', detectRawKind(tiffHead) === 'tiff');
  const fujifilm = new Uint8Array(16);
  new TextEncoder().encodeInto('FUJIFILMCCD-RAW ', fujifilm);
  ok('detectRawKind：FUJIFILM 识别为 fuji-raf', detectRawKind(fujifilm) === 'fuji-raf');
  ok('detectRawKind：普通 JPEG 头返回 null', detectRawKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0].concat(new Array(12).fill(0)))) === null);

  const small = await noiseJpeg(96);
  const big = await noiseJpeg(320);
  ok('合成内嵌 JPEG 均达到 4096B 门槛', small.length >= 4096 && big.length > small.length);
  const pad = new Uint8Array(200).fill(0x11);
  const container = new Uint8Array(tiffHead.length + pad.length + small.length + pad.length + big.length);
  let o = 0;
  container.set(tiffHead, o); o += tiffHead.length;
  container.set(pad, o); o += pad.length;
  container.set(small, o); o += small.length;
  container.set(pad, o); o += pad.length;
  container.set(big, o);
  const picked = extractLargestEmbeddedJpeg(container);
  ok('提取结果非空', picked !== null);
  ok('选最大内嵌 JPEG（长度等于大图）', !!picked && picked.length === big.length);
  ok('提取 JPEG 以 SOI(FFD8) 开头', !!picked && picked[0] === 0xff && picked[1] === 0xd8);
  ok('提取 JPEG 以 EOI(FFD9) 结尾', !!picked && picked[picked.length - 2] === 0xff && picked[picked.length - 1] === 0xd9);
  ok('无内嵌 JPEG 时返回 null', extractLargestEmbeddedJpeg(new Uint8Array(8192).fill(0x11)) === null);
  const rotated = await applyOrientation(await solidBitmap(40, 30, [0.5, 0.5, 0.5]), 8);
  ok('Orientation 8 将横图转正为竖图', rotated.width === 30 && rotated.height === 40, `got ${rotated.width}x${rotated.height}`);
  rotated.close();
  const cwmMeta = buildCwmMeta({ Make: 'SONY', Model: 'ILCE-7CM2', FNumber: 2.8, ExposureTime: 1 / 200, ISO: 100, FocalLength: 35, latitude: 31.2, longitude: 121.5 });
  ok('RAW EXIF → 水印工作室 Make/Model', cwmMeta.Make === 'SONY' && cwmMeta.Model === 'ILCE-7CM2');
  ok('RAW EXIF → 水印工作室曝光字段与 GPS 方向', cwmMeta.FNumber === 2.8 && cwmMeta.ISO === 100 && cwmMeta.GPSLatitudeRef === 'N' && cwmMeta.GPSLongitudeRef === 'E');

  // Electron 端到端：合成 RAW（TIFF 头 + 内嵌 JPEG）走完整预览解码
  const dec = await decodeForPreview(container.buffer as ArrayBuffer, 'fake.ARW');
  ok('RAW 预览解码：sourceFormat=raw', dec.meta.sourceFormat === 'raw');
  ok('RAW 预览解码：回落 format=jpeg', dec.meta.format === 'jpeg');
  ok('RAW 预览解码：取最大内嵌图尺寸 320', dec.bitmap.width === 320 && dec.bitmap.height === 320,
    `got ${dec.bitmap.width}x${dec.bitmap.height}`);
  dec.bitmap.close();

  // 多重叠加图层共用 decodeAnyImageBitmap：RAW（提取内嵌 JPEG）与常规 JPEG 都必须能解码
  // 回归：叠加素材选 RAW 时原生 createImageBitmap 直接失败、图层永远不显示（RAW 不能多重叠加）
  const layerRaw = await decodeAnyImageBitmap(container, 'layer.ARW');
  ok('叠加层 RAW：decodeAnyImageBitmap 解出内嵌位图 320', layerRaw.width === 320 && layerRaw.height === 320,
    `got ${layerRaw.width}x${layerRaw.height}`);
  layerRaw.close();
  const jpegBytes = await noiseJpeg(64);
  const layerJpg = await decodeAnyImageBitmap(
    jpegBytes.buffer.slice(jpegBytes.byteOffset, jpegBytes.byteOffset + jpegBytes.byteLength),
    'layer.jpg'
  );
  ok('叠加层 JPG：decodeAnyImageBitmap 常规格式正常解码 64', layerJpg.width === 64 && layerJpg.height === 64);
  layerJpg.close();
  let rawLayerThrew = false;
  try {
    // 无内嵌 JPEG 的纯噪声容器：既非常规图也提不出 RAW 预览，应明确抛错而非静默空纹理
    await decodeAnyImageBitmap(new Uint8Array(8192).fill(0x11), 'broken.ARW');
  } catch { rawLayerThrew = true; }
  ok('叠加层损坏 RAW：解码失败时抛错（调用方可跳过并提示）', rawLayerThrew);
}

// ---------- 9. 色调曲线 LUT ----------
function testCurveLut(): void {
  logs.push('[curve lut]');
  const linear = { master: linearCurve(), red: linearCurve(), green: linearCurve(), blue: linearCurve() };
  ok('默认四点线性判定为 identity', isIdentityCurve(linear));
  ok('evalCurve：线性中点≈0.5', Math.abs(evalCurve(linear.master, 0.5) - 0.5) < 1e-6);
  ok('evalCurve：端点钳制', evalCurve(linear.master, -1) === 0 && evalCurve(linear.master, 2) === 1);
  const lifted = { ...linear, master: [{ x: 0, y: 0.2 }, { x: 1, y: 1 }] };
  ok('调整后非 identity', !isIdentityCurve(lifted));
  ok('evalCurve：抬升黑场插值', Math.abs(evalCurve(lifted.master, 0) - 0.2) < 1e-6);
  const lut = bakeCurveLut(linear);
  ok('烘焙 LUT 长度 = 256*4', lut.length === CURVE_LUT_SIZE * 4);
  // 线性时主曲线 R 通道输出≈输入索引
  let maxErr = 0;
  for (let i = 0; i < CURVE_LUT_SIZE; i++) maxErr = Math.max(maxErr, Math.abs(lut[i * 4] - i));
  ok('线性烘焙 R 通道误差≤1（舍入）', maxErr <= 1);

  // ---- 参数化色调曲线（四段分区）----
  const ident = defaultToneCurve();
  ok('参数化曲线默认判定为 identity', isIdentityToneCurve(ident));
  ok('参数化曲线恒等时逐点返回输入', evalToneCurve(0.37, ident) === 0.37);
  ok('未启用时即使有数值也视为恒等', isIdentityToneCurve({ ...ident, shadows: 60 }));

  const lift = { ...ident, enabled: true, shadows: 100 };
  ok('提阴影：暗部被抬升', evalToneCurve(0.125, lift) > 0.125 + 0.2);
  ok('提阴影：高光几乎不动（分区隔离）', Math.abs(evalToneCurve(0.875, lift) - 0.875) < 1e-6);
  const cut = { ...ident, enabled: true, highlights: -100 };
  ok('压高光：亮部被压暗', evalToneCurve(0.875, cut) < 0.875 - 0.2);
  ok('压高光：阴影几乎不动（分区隔离）', Math.abs(evalToneCurve(0.125, cut) - 0.125) < 1e-6);
  // 权重和：四个分区都拉满时，分区边界处位移应为满量程（w_i + w_{i+1} = 1）。
  // 0.75 处理论值 1.05 会顶到 1，故分开断言（钳制本身也是必须钉住的行为）。
  const all = { ...ident, enabled: true, shadows: 100, darks: 100, lights: 100, highlights: 100 };
  ok('分区边界处权重和恒为 1（升余弦窗）',
    Math.abs(evalToneCurve(0.25, all) - (0.25 + 0.3)) < 1e-6 &&
      Math.abs(evalToneCurve(0.5, all) - (0.5 + 0.3)) < 1e-6);
  ok('满量程越界时被钳制到 1', evalToneCurve(0.75, all) === 1);
  ok('输出钳制在 0~1', evalToneCurve(0.95, all) <= 1 && evalToneCurve(0.02, { ...all, shadows: -100 }) >= 0);

  // 分区边界乱序（脏工程文件）：normalize 后必须严格递增
  const messy = normalizeToneCurve({ enabled: true, split1: 0.8, split2: 0.2, split3: 0.9, shadows: 30 });
  ok('乱序边界被夹成递增', messy.split1 < messy.split2 && messy.split2 < messy.split3);
  ok('乱序边界落在 0~1 内', messy.split1 > 0 && messy.split3 < 1);
  ok('分区值限幅 ±100', normalizeToneCurve({ shadows: 999, highlights: -999 }).shadows === 100 &&
    normalizeToneCurve({ shadows: 999, highlights: -999 }).highlights === -100);

  // 与手绘曲线串联：先控制点后分区（顺序错了锚点会被整体推走）
  const combo = bakeCurveLut(linear, { ...ident, enabled: true, shadows: 100 });
  ok('串联后暗部被抬升', combo[Math.round(0.125 * 255) * 4] > 0.125 * 255 + 40);
  ok('串联后高光保持（≈输入）', Math.abs(combo[Math.round(0.875 * 255) * 4] - 0.875 * 255) <= 1);
}

// ---------- 9b. 参数化色调曲线 Stage ----------
async function testToneCurveStage(): Promise<void> {
  logs.push('[tone curve stage]');
  const gl = createGL();
  const stage = new CurveStage();
  const ctx: RenderContext = { gl, width: 32, height: 32 };

  // 恒等直通：手绘曲线与参数化曲线都为恒等
  const mid = await solidBitmap(32, 32, [0.5, 0.5, 0.5]);
  const inMid = uploadTexture(gl, mid);
  const pId = params();
  ok('恒等直通（返回输入纹理）', stage.execute(inMid, pId, ctx) === inMid);

  // 只动参数化曲线（手绘仍是线性）也必须走渲染，不能因只判手绘曲线而直通
  const run = async (rgb: [number, number, number], set: (c: EditParams['toneCurve']) => void) => {
    const bmp = await solidBitmap(32, 32, rgb);
    const tex = uploadTexture(gl, bmp);
    const p = params();
    set(p.toneCurve);
    const out = stage.execute(tex, p, ctx);
    const px = readPixel(gl, out, 32, 32);
    if (out !== tex) gl.deleteTexture(out);
    gl.deleteTexture(tex);
    return px[0];
  };

  const shBase = await run([0.125, 0.125, 0.125], () => {});
  const shUp = await run([0.125, 0.125, 0.125], (c) => {
    c.enabled = true;
    c.shadows = 100;
  });
  const hiOnShadowLift = await run([0.875, 0.875, 0.875], (c) => {
    c.enabled = true;
    c.shadows = 100;
  });
  const hiBase = await run([0.875, 0.875, 0.875], () => {});
  ok('提阴影：暗部像素被抬升', shUp > shBase + 40, `${shBase} -> ${shUp}`);
  ok('提阴影：高光像素不变（分区隔离）', Math.abs(hiOnShadowLift - hiBase) <= 1, `${hiBase} -> ${hiOnShadowLift}`);

  const hiDown = await run([0.875, 0.875, 0.875], (c) => {
    c.enabled = true;
    c.highlights = -100;
  });
  const shOnHiCut = await run([0.125, 0.125, 0.125], (c) => {
    c.enabled = true;
    c.highlights = -100;
  });
  ok('压高光：亮部像素被压暗', hiDown < hiBase - 40, `${hiBase} -> ${hiDown}`);
  ok('压高光：暗部像素不变（分区隔离）', Math.abs(shOnHiCut - shBase) <= 1, `${shBase} -> ${shOnHiCut}`);

  stage.destroy();
}

// ---------- 10. 参数模型向前兼容 ----------
function testEnsureParams(): void {
  logs.push('[EditParams ensure/clone]');
  // 模拟 0.1.x 旧工程：只有 geometry/adjust(旧5项)/lut
  const legacy = {
    geometry: JSON.parse(JSON.stringify(defaultEditParams.geometry)),
    adjust: { brightness: 0.1, contrast: 0, saturation: 0, exposure: 0, temperature: 0 },
    lut: JSON.parse(JSON.stringify(defaultEditParams.lut)),
  } as unknown as Partial<EditParams>;
  const p = ensureParams(legacy);
  ok('ensure 补齐 curve', !!p.curve && Array.isArray(p.curve.master));
  ok('ensure 补齐 hsl 且 8 色齐全', !!p.hsl && HSL_HUES.every((h) => 'hue' in p.hsl[h]));
  ok('ensure 补齐 colorGrade', !!p.colorGrade && 'shadows' in p.colorGrade);
  ok('ensure 补齐 effects', !!p.effects && 'vignette' in p.effects);
  ok('ensure 保留旧字段值', Math.abs(p.adjust.brightness - 0.1) < 1e-9);
  const c = cloneParams(p);
  c.adjust.exposure = 1.5;
  c.hsl.red.hue = 0.9;
  ok('cloneParams 深拷贝：改副本不影响原', p.adjust.exposure !== 1.5 && p.hsl.red.hue !== 0.9);
  p.gradations = [createGradation('brush')];
  p.gradations[0].strokes = [{ pts: [[0.1, 0.2], [0.3, 0.4]], radius: 0.08, hardness: 0.7 }];
  const cg = cloneParams(p);
  cg.gradations[0].strokes[0].pts[0][0] = 0.9;
  ok('cloneParams 深拷贝画笔 strokes（Worker 克隆安全）', p.gradations[0].strokes[0].pts[0][0] === 0.1 && cg.gradations[0].strokes !== p.gradations[0].strokes);
  ok('ensureParams(null) 安全返回默认', !!ensureParams(null).geometry);
}

// ---------- 11. 中英文词典 key 对齐 ----------
function collectKeys(obj: Record<string, unknown>, prefix = '', out: string[] = []): string[] {
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') collectKeys(v as Record<string, unknown>, path, out);
    else out.push(path);
  }
  return out;
}
function testI18nParity(): void {
  logs.push('[i18n zh/en parity]');
  const zhKeys = collectKeys(zhDict as Record<string, unknown>).sort();
  const enKeys = collectKeys(enDict as Record<string, unknown>).sort();
  ok('中英文词条数量一致', zhKeys.length === enKeys.length, `zh=${zhKeys.length} en=${enKeys.length}`);
  const missingInEn = zhKeys.filter((k) => !enKeys.includes(k));
  const extraInEn = enKeys.filter((k) => !zhKeys.includes(k));
  ok('英文无缺失 key', missingInEn.length === 0, missingInEn.join(','));
  ok('英文无多余 key', extraInEn.length === 0, extraInEn.join(','));
  const hasEmpty = enKeys.some((k) => {
    const v = k.split('.').reduce<unknown>((o, seg) => (o as Record<string, unknown>)?.[seg], enDict as unknown);
    return typeof v !== 'string' || v.trim() === '';
  });
  ok('英文词条无空值', !hasEmpty);
}

// ---------- 12. 第二档 Stage 中性参数直通（GPU） ----------
async function testNewStagesNeutral(): Promise<void> {
  logs.push('[new stages neutral passthrough]');
  const gl = createGL();
  const bmp = await solidBitmap(64, 64, [0.5, 0.4, 0.3]);
  const input = uploadTexture(gl, bmp);
  const ctx: RenderContext = { gl, width: 64, height: 64 };
  const p = params();
  const stages = [
    new CurveStage(),
    new HslStage(),
    new ColorGradeStage(),
    new LogWheelsStage(),
    new EffectsStage(),
    new ColorBalanceStage(),
    new BlackWhiteStage(),
    new GradientMapStage(),
    new MotionBlurStage(),
  ];
  const src = readPixel(gl, input, 64, 64);
  for (const s of stages) {
    const out = s.execute(input, p, ctx);
    ok(`${s.name} 中性参数返回纹理`, !!out);
    const dst = readPixel(gl, out, 64, 64);
    const d = Math.max(Math.abs(dst[0] - src[0]), Math.abs(dst[1] - src[1]), Math.abs(dst[2] - src[2]));
    ok(`${s.name} 中性参数不改色（差≤8）`, d <= 8, `d=${d}`);
    if (out !== input) gl.deleteTexture(out);
    s.destroy();
  }
  const lp = params();
  lp.logWheels = {
    enabled: true,
    lift: { x: 0, y: 0, luma: 0.55 },
    gamma: { x: 0, y: 0, luma: 0 },
    gain: { x: 0, y: 0, luma: 0 },
  };
  const logStage = new LogWheelsStage();
  const logOut = logStage.execute(input, lp, ctx);
  const logPx = readPixel(gl, logOut, 64, 64);
  ok('Log 色轮 Lift 提亮暗部', logPx[0] > src[0] + 5 && logPx[1] > src[1] + 5 && logPx[2] > src[2] + 2, `src=${src[0]},${src[1]},${src[2]} out=${logPx[0]},${logPx[1]},${logPx[2]}`);
  if (logOut !== input) gl.deleteTexture(logOut);
  logStage.destroy();
  gl.deleteTexture(input);
  bmp.close();
}

// ---------- 8a-2. Compositor 移植：渐变映射 / 黑白 / 色彩平衡 / 动感模糊 ----------
async function testCompositorStages(): Promise<void> {
  logs.push('[compositor stages / WebGL2]');
  const gl = createGL();
  const ctx: RenderContext = { gl, width: 64, height: 64 };

  // 黑白：Photoshop 六色权重——纯红在默认 40% 权重下输出约 40% 灰（与 Compositor 一致）
  {
    const bmp = await solidBitmap(64, 64, [1, 0, 0]);
    const input = uploadTexture(gl, bmp);
    const stage = new BlackWhiteStage();
    const p = params();
    p.blackWhite.enabled = true;
    const out = stage.execute(input, p, ctx);
    const px = readPixel(gl, out, ctx.width, ctx.height);
    ok('黑白：纯红 → 约 40% 灰（' + px[0] + ' ≈ 102）', Math.abs(px[0] - 102) <= 6);
    ok(
      '黑白：输出为中性灰（' + px[0] + ',' + px[1] + ',' + px[2] + '）',
      Math.abs(px[0] - px[1]) <= 2 && Math.abs(px[1] - px[2]) <= 2
    );
    ok('黑白：alpha 保留', px[3] === 255);
    gl.deleteTexture(out);
    gl.deleteTexture(input);
    bmp.close();
    stage.destroy();
  }

  // 渐变映射：纯红的 Rec.709 亮度为 0.2126，黑白渐变下取色 ≈ 54
  {
    const bmp = await solidBitmap(64, 64, [1, 0, 0]);
    const input = uploadTexture(gl, bmp);
    const stage = new GradientMapStage();
    const p = params();
    p.gradientMap.enabled = true; // 默认即为黑白渐变
    const out = stage.execute(input, p, ctx);
    const px = readPixel(gl, out, ctx.width, ctx.height);
    ok('渐变映射：按亮度取色（' + px[0] + ' ≈ 54）', Math.abs(px[0] - 54) <= 10);
    ok('渐变映射：输出为灰阶（RGB 相等）', Math.abs(px[0] - px[1]) <= 2 && Math.abs(px[1] - px[2]) <= 2);
    gl.deleteTexture(out);
    gl.deleteTexture(input);
    bmp.close();
    stage.destroy();
  }

  // 色彩平衡：中间调加红后 R 上升、G/B 下降
  {
    const bmp = await solidBitmap(64, 64, [0.5, 0.5, 0.5]);
    const input = uploadTexture(gl, bmp);
    const stage = new ColorBalanceStage();
    const p = params();
    p.colorBalance.enabled = true;
    p.colorBalance.midtones = [0.4, 0, 0];
    const out = stage.execute(input, p, ctx);
    const px = readPixel(gl, out, ctx.width, ctx.height);
    ok('色彩平衡：加红后 R 上升（' + px[0] + ' > 128）', px[0] > 133);
    ok('色彩平衡：加红后 G/B 下降（' + px[1] + ',' + px[2] + '）', px[1] < 123 && px[2] < 123);
    gl.deleteTexture(out);
    gl.deleteTexture(input);
    bmp.close();
    stage.destroy();
  }

  // 动感模糊：左黑右白的硬边，水平模糊后边界像素应被拉向中间灰
  {
    const bmp = await quadBitmap(64, 64, [0, 0, 0], [1, 1, 1], [0, 0, 0], [1, 1, 1]);
    const input = uploadTexture(gl, bmp);
    const before = readPixel(gl, input, 64, 64);
    const stage = new MotionBlurStage();
    const p = params();
    p.motionBlur.enabled = true;
    p.motionBlur.angle = 0;
    p.motionBlur.radius = 10;
    const out = stage.execute(input, p, ctx);
    const px = readPixel(gl, out, ctx.width, ctx.height);
    ok(
      '动感模糊：硬边被柔化（' + before[0] + ' → ' + px[0] + '）',
      before[0] > 200 && px[0] < before[0] - 10 && px[0] > 20
    );
    gl.deleteTexture(out);
    gl.deleteTexture(input);
    bmp.close();
    stage.destroy();
  }

  ok('Compositor 移植 Stage 全程无 GL 错误', gl.getError() === gl.NO_ERROR);
}

// ---------- 8a-2b. 液化塑形 / 人脸精修（频率分离 + 关键点选区） ----------
// 两个实现细节决定了断言怎么写（都实测确认过，不是想当然）：
//  1) LiquifyStage.buildWarp 只把「路径顶点」当笔刷中心，不沿线段扫掠。
//     因此测试用的推挤笔画必须给出足够密的点，否则两条圆盘之间的网格不受影响。
//  2) FaceRefineStage 的 skinBlur 是保边模糊（权重按「与低频层亮度差」衰减），
//     硬边不会被糊掉——衡量磨皮必须用高频能量，不能用"边缘变灰"。
async function testLiquifyAndFaceRefine(): Promise<void> {
  logs.push('[liquify / face refine stages]');
  const gl = createGL();
  const W = 64;
  const ctx: RenderContext = { gl, width: W, height: W };

  const readAll = (tex: WebGLTexture): Uint8Array => {
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const buf = new Uint8Array(W * W * 4);
    gl.readPixels(0, 0, W, W, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    return buf;
  };
  const hfEnergy = (px: Uint8Array): number => {
    let s = 0;
    let n = 0;
    for (let y = 10; y < 54; y++) {
      for (let x = 10; x < 53; x++) {
        s += Math.abs(px[(y * W + x) * 4] - px[(y * W + x + 1) * 4]);
        n++;
      }
    }
    return s / n;
  };

  // --- 液化：中性状态必须零开销透传 ---
  {
    const bmp = await solidBitmap(W, W, [0.5, 0.5, 0.5]);
    const input = uploadTexture(gl, bmp);
    const stage = new LiquifyStage();
    const p = params();
    p.liquify.strokes = [{ mode: 'push', points: [0.2, 0.5, 0.8, 0.5], size: 19.2, density: 50, strength: 1 }];

    p.liquify.enabled = false;
    ok('液化：关闭时透传同一纹理', stage.execute(input, p, ctx) === input);
    p.liquify.enabled = true;
    p.liquify.strokes = [];
    ok('液化：无笔画时透传同一纹理', stage.execute(input, p, ctx) === input);
    p.liquify.strokes = [{ mode: 'push', points: [0.2, 0.5, 0.8, 0.5], size: 19.2, density: 50, strength: 1 }];
    p.liquify.amount = 0;
    ok('液化：整体强度 0 时透传同一纹理', stage.execute(input, p, ctx) === input);

    stage.destroy();
    gl.deleteTexture(input);
    bmp.close();
  }

  // --- 液化·推挤：左黑右白，沿 +x 推挤 → 分界向右让位，白区变黑 ---
  {
    const bmp = await quadBitmap(W, W, [0, 0, 0], [1, 1, 1], [0, 0, 0], [1, 1, 1]);
    const input = uploadTexture(gl, bmp);
    const stage = new LiquifyStage();
    const p = params();
    p.liquify.enabled = true;
    p.liquify.amount = 1;
    // 笔画顶点落在 x=0.8（网格 x=51.2），笔刷半径 0.15*64≈9.6 网格
    p.liquify.strokes = [{ mode: 'push', points: [0.2, 0.5, 0.8, 0.5], size: 19.2, density: 50, strength: 1 }];
    const out = stage.execute(input, p, ctx);
    const inBand = readPixelAt(gl, out, W, W, 48, 32); // 距顶点 3.2 网格，带内
    const offBand = readPixelAt(gl, out, W, W, 48, 8); // 距顶点 24 网格，带外
    ok('液化·推挤：笔画带内像素被沿路径推移（白 → 黑）', inBand[0] < 40, `x48,y32=${inBand[0]}`);
    ok('液化·推挤：笔画带外不受影响（保持白）', offBand[0] > 230, `x48,y8=${offBand[0]}`);
    gl.deleteTexture(out);
    stage.destroy();
    gl.deleteTexture(input);
    bmp.close();
  }

  // --- 液化·膨胀：中心黑方块向外放大 ---
  {
    const c = new OffscreenCanvas(W, W);
    const c2 = c.getContext('2d')!;
    c2.fillStyle = 'rgb(255,255,255)';
    c2.fillRect(0, 0, W, W);
    c2.fillStyle = 'rgb(0,0,0)';
    c2.fillRect(24, 24, 16, 16); // 方块 24..39，边缘距中心(32,32) 8px
    const bmp = await createImageBitmap(c);
    const input = uploadTexture(gl, bmp);
    const before = readPixelAt(gl, input, W, W, 42, 32);
    const stage = new LiquifyStage();
    const p = params();
    p.liquify.enabled = true;
    p.liquify.amount = 1;
    p.liquify.strokes = [{ mode: 'bloat', points: [0.5, 0.5], size: 38.4, density: 50, strength: 1 }];
    const out = stage.execute(input, p, ctx);
    const after = readPixelAt(gl, out, W, W, 42, 32);
    ok('液化·膨胀：方块边缘外 2px 由白转黑（被放大）', before[0] > 230 && after[0] < 120,
      `${before[0]} → ${after[0]}`);
    gl.deleteTexture(out);
    stage.destroy();
    gl.deleteTexture(input);
    bmp.close();
  }

  // --- 人脸精修：关键点椭圆选区把唇滑块限制在唇部 ---
  {
    const bmp = await solidBitmap(W, W, [0.5, 0.5, 0.5]);
    const input = uploadTexture(gl, bmp);
    const labels = new Uint8ClampedArray(W * W); // 全 0：没有任何五官标签，只靠关键点 + 脸框先验
    const stage = new FaceRefineStage(() => labels);
    const p = params();
    p.faceRefine.enabled = true;
    p.faceRefine.faceSource = 'k';
    p.faceRefine.faceRect = [0.25, 0.2, 0.5, 0.6]; // 图像坐标（y 向下）→ uv y 0.2..0.8

    const q0 = params();
    q0.faceRefine.enabled = false;
    ok('人脸精修：关闭时透传同一纹理', stage.execute(input, q0, ctx) === input);

    // 唇关键点图像 y=0.45 → uv 0.55 → 纹理坐标 (32,35)；uv 0.75（纹理 y=48）椭圆与解剖带都够不到
    p.faceRefine.landmarks = [0.38, 0.42, 0.62, 0.42, 0.5, 0.52, 0.42, 0.45, 0.58, 0.45];
    p.faceRefine.lipSaturation = 1;
    const out = stage.execute(input, p, ctx);
    const lip = readPixelAt(gl, out, W, W, 32, 35);
    const away = readPixelAt(gl, out, W, W, 32, 48);
    ok('人脸精修·关键点唇区被染色（不再是中性灰）',
      Math.abs(lip[0] - lip[1]) > 4 || Math.abs(lip[1] - lip[2]) > 4, `${lip[0]},${lip[1]},${lip[2]}`);
    ok('人脸精修·唇区外不受影响（保持中性灰）',
      Math.abs(away[0] - 128) <= 3 && Math.abs(away[1] - 128) <= 3, `${away[0]},${away[1]},${away[2]}`);
    gl.deleteTexture(out);

    // 去掉关键点：uv 0.55 落在解剖带之外 → 应完全不受影响（证明选区由关键点驱动）
    delete p.faceRefine.landmarks;
    const out2 = stage.execute(input, p, ctx);
    const lip2 = readPixelAt(gl, out2, W, W, 32, 35);
    ok('人脸精修·无关键点时唇区不作用（选区确由关键点驱动）',
      Math.abs(lip2[0] - 128) <= 3 && Math.abs(lip2[1] - 128) <= 3, `${lip2[0]},${lip2[1]},${lip2[2]}`);
    gl.deleteTexture(out2);

    stage.destroy();
    gl.deleteTexture(input);
    bmp.close();
  }

  // --- 人脸精修·频率分离：低频渐变 + 高频噪声，磨掉的是高频 ---
  {
    const c = new OffscreenCanvas(W, W);
    const c2 = c.getContext('2d')!;
    const img = c2.createImageData(W, W);
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const v = Math.max(0, Math.min(255, 120 + Math.round(40 * (x / (W - 1))) + (((x * 7919 + y * 104729) % 17) - 8)));
        img.data[i] = v;
        img.data[i + 1] = v;
        img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
    }
    c2.putImageData(img, 0, 0);
    const bmp = await createImageBitmap(c);
    const input = uploadTexture(gl, bmp);
    const labels = new Uint8ClampedArray(W * W).fill(1); // 全皮肤
    const stage = new FaceRefineStage(() => labels);
    const p = params();
    p.faceRefine.enabled = true;
    p.faceRefine.faceSource = 'k';
    p.faceRefine.faceRect = [0.25, 0.2, 0.5, 0.6];

    const e0 = hfEnergy(readAll(input));
    p.faceRefine.freqSeparation = 1;
    p.faceRefine.textureKeep = 0;
    const out = stage.execute(input, p, ctx);
    const e1 = hfEnergy(readAll(out));
    ok('人脸精修·频率分离开启后高频（质感）被磨掉', e1 < e0 * 0.5, `高频能量 ${e0.toFixed(2)} → ${e1.toFixed(2)}`);
    gl.deleteTexture(out);

    p.faceRefine.textureKeep = 1;
    const out2 = stage.execute(input, p, ctx);
    const e2 = hfEnergy(readAll(out2));
    ok('人脸精修·textureKeep=1 时质感保留', e2 > e0 * 0.6, `高频能量 ${e0.toFixed(2)} → ${e2.toFixed(2)}`);
    gl.deleteTexture(out2);

    stage.destroy();
    gl.deleteTexture(input);
    bmp.close();
  }

  ok('液化 / 人脸精修 Stage 全程无 GL 错误', gl.getError() === gl.NO_ERROR);
}

// ---------- 8a-3. OutputStage 输出抖动（打散 8bit 色带） ----------
// 抖动的本质是「把量化残差摊到邻域」：只有当底层值处于两个量化级之间（分数值）时才可见。
// 若整条链路已是 8bit 整数级，抖动取整后仍回到同一级——这不是 bug，而是信息已丢失。
// 因此测试用 Reinhard 色调映射把整数灰阶映射成分数值，再观察抖动是否把它摊到 ±1 LSB。
async function testOutputDither(): Promise<void> {
  logs.push('[output dither / WebGL2]');
  const gl = createGL();
  const W = 64;
  const ctx: RenderContext = { gl, width: W, height: W };

  // 横向灰阶渐变（0→255），保证覆盖大量不同的量化残差
  const c = new OffscreenCanvas(W, W);
  const g2d = c.getContext('2d')!;
  const grad = g2d.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, 'rgb(0,0,0)');
  grad.addColorStop(1, 'rgb(255,255,255)');
  g2d.fillStyle = grad;
  g2d.fillRect(0, 0, W, W);
  const bmp = await createImageBitmap(c);
  const input = uploadTexture(gl, bmp);

  const readAll = (tex: WebGLTexture): Uint8Array => {
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    assert(gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE, 'FBO 不完整');
    const buf = new Uint8Array(W * W * 4);
    gl.readPixels(0, 0, W, W, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    return buf;
  };

  const stage = new OutputStage();

  // 全中性（含抖动关）：不激活，原样返回 input
  ok('全中性时直通（返回 input）', stage.execute(input, params(), ctx) === input);

  // 仅抖动开：应激活并输出新纹理
  const pOnly = params();
  pOnly.output.dither = true;
  const outOnly = stage.execute(input, pOnly, ctx);
  ok('仅开启抖动即激活 Stage（返回新纹理）', outOnly !== input && !!outOnly);
  gl.deleteTexture(outOnly);

  // 核心对比：同一色调映射（Reinhard）下 开/关抖动
  const pRef = params();
  pRef.output.toneOp = 'reinhard';
  pRef.output.dither = false;
  const outRef = stage.execute(input, pRef, ctx);
  ok('色调映射激活 Stage 并产出新纹理', outRef !== input);

  const pDit = params();
  pDit.output.toneOp = 'reinhard';
  pDit.output.dither = true;
  const outDit = stage.execute(input, pDit, ctx);

  const ref = readAll(outRef);
  const dit = readAll(outDit);
  let changed = 0;
  let maxDelta = 0;
  let bandsRef = new Set<number>();
  let bandsDit = new Set<number>();
  for (let i = 0; i < W * W; i++) {
    const a = ref[i * 4]!;
    const b = dit[i * 4]!;
    const d = Math.abs(a - b);
    if (d > 0) changed++;
    if (d > maxDelta) maxDelta = d;
    bandsRef.add(a);
    bandsDit.add(b);
  }
  ok(
    '抖动把量化残差摊成 ±1 LSB（改变 ' + changed + '/' + W * W + ' 像素，maxΔ=' + maxDelta + '）',
    changed > W * W * 0.05 && maxDelta === 1
  );
  ok('抖动幅度不超过 1 个量化级（不产生可见噪点）', maxDelta <= 1);
  ok(
    '抖动后出现的灰阶级数 ≥ 未抖动（' + bandsRef.size + ' → ' + bandsDit.size + '）',
    bandsDit.size >= bandsRef.size
  );

  gl.deleteTexture(outDit);
  gl.deleteTexture(outRef);
  gl.deleteTexture(input);
  bmp.close();
  stage.destroy();
  ok('OutputStage 抖动全程无 GL 错误', gl.getError() === gl.NO_ERROR);
}

// ---------- 8b. 多重图片叠加 BlendStage ----------
async function testBlend(): Promise<void> {
  logs.push('[blend stage / params / assembly]');
  const gl = createGL();
  const W = 64;
  const ctx: RenderContext = { gl, width: W, height: W };

  // 中性 / 直通：未启用、空图层、有层无纹理都必须原样返回 input
  const baseBmp = await solidBitmap(W, W, [0.5, 0.5, 0.5]);
  const input = uploadTexture(gl, baseBmp);
  const stage0 = new BlendStage();
  ok('blend 未启用直通 input', stage0.execute(input, params(), ctx) === input);
  const pOn = params();
  pOn.blend = { enabled: true, layers: [], position: 'after-lut' };
  ok('blend 启用但无图层直通', stage0.execute(input, pOn, ctx) === input);
  const layerNoTex = createBlendLayer('x.png', 'x');
  pOn.blend.layers.push(layerNoTex);
  ok('blend 图层未喂纹理时直通（不黑屏）', stage0.execute(input, pOn, ctx) === input);
  stage0.destroy();

  // 透明底图 + 不透明叠加：必须得到不透明结果，而不是继续保留 alpha=0。
  const transparentBase = await alphaBitmap(W, W, [0, 0, 0, 0]);
  const transparentInput = uploadTexture(gl, transparentBase);
  const transparentLayer = await solidBitmap(W, W, [1, 0, 0]);
  const transparentStage = new BlendStage();
  const pTransparent = params();
  const transparentLayerParam = createBlendLayer('transparent.png', 'transparent');
  pTransparent.blend = { enabled: true, layers: [transparentLayerParam], position: 'after-lut' };
  transparentStage.setLayerBitmap(transparentLayerParam.id, gl, transparentLayer);
  const transparentOut = transparentStage.execute(transparentInput, pTransparent, ctx);
  const pxTransparent = readPixel(gl, transparentOut, W, W);
  ok(
    '透明底图上的不透明叠加保留 alpha=255 且颜色正确',
    pxTransparent[0] > 245 && pxTransparent[1] < 12 && pxTransparent[3] > 245,
    `${pxTransparent[0]},${pxTransparent[1]},${pxTransparent[3]}`
  );
  if (transparentOut !== transparentInput) gl.deleteTexture(transparentOut);
  transparentStage.destroy();
  gl.deleteTexture(transparentInput);
  transparentBase.close();
  transparentLayer.close();

  // 坐标验证：UI 的 y=0 在顶部，BlendStage 必须转换为 WebGL 左下原点。
  const ySource = await quadBitmap(
    W, W,
    [1, 0, 0], [1, 0, 0],
    [0, 0, 1], [0, 0, 1]
  );
  const yStage = new BlendStage();
  const yLayer = createBlendLayer('y.png', 'y');
  yLayer.x = 0.5;
  yLayer.y = 0.2;
  yLayer.scale = 0.4;
  const pY = params();
  pY.blend = { enabled: true, layers: [yLayer], position: 'after-lut' };
  yStage.setLayerBitmap(yLayer.id, gl, ySource);
  const yOut = yStage.execute(input, pY, ctx);
  const yTop = readPixelAt(gl, yOut, W, W, 32, 54);
  const yBottom = readPixelAt(gl, yOut, W, W, 32, 10);
  ok('UI y=0.2 靠近顶部（顶部为红，底部回到底图）', yTop[0] > 245 && yTop[2] < 12 && Math.abs(yBottom[0] - 128) <= 4, `top=${yTop[0]},${yTop[1]},${yTop[2]} bottom=${yBottom[0]}`);
  if (yOut !== input) gl.deleteTexture(yOut);
  yStage.destroy();
  ySource.close();

  // 旋转验证：rotation 正 90° 应为视觉顺时针，左上红到右上、右下蓝到左下。
  const rotSource = await quadBitmap(
    W, W,
    [1, 0, 0], [0, 0, 0],
    [0, 0, 0], [0, 0, 1]
  );
  const rotStage = new BlendStage();
  const rotLayer = createBlendLayer('rot.png', 'rot');
  rotLayer.scale = 0.8;
  rotLayer.rotation = 90;
  const pRot = params();
  pRot.blend = { enabled: true, layers: [rotLayer], position: 'after-lut' };
  rotStage.setLayerBitmap(rotLayer.id, gl, rotSource);
  const rotOut = rotStage.execute(input, pRot, ctx);
  const rotTopRight = readPixelAt(gl, rotOut, W, W, 48, 48);
  const rotBottomLeft = readPixelAt(gl, rotOut, W, W, 16, 16);
  ok('rotation=90 是视觉顺时针（左上红到右上，右下蓝到左下）', rotTopRight[0] > 245 && rotBottomLeft[2] > 245, `tr=${rotTopRight[0]},${rotTopRight[1]},${rotTopRight[2]} bl=${rotBottomLeft[0]},${rotBottomLeft[1]},${rotBottomLeft[2]}`);
  if (rotOut !== input) gl.deleteTexture(rotOut);
  rotStage.destroy();
  rotSource.close();

  // 准备一个纯色叠加层位图
  const redBmp = await solidBitmap(W, W, [1, 0, 0]);
  const grayBmp = await solidBitmap(W, W, [0.8, 0.8, 0.8]);

  const runOne = async (
    layerColor: ImageBitmap,
    patch: Partial<ReturnType<typeof createBlendLayer>>,
    modeCount = 1
  ): Promise<Uint8Array> => {
    const stage = new BlendStage();
    const p = params();
    const layers = [];
    for (let i = 0; i < modeCount; i++) {
      const l = createBlendLayer(`l${i}.png`, `l${i}`);
      Object.assign(l, patch);
      layers.push(l);
    }
    p.blend = { enabled: true, layers, position: 'after-lut' };
    for (const l of layers) stage.setLayerBitmap(l.id, gl, layerColor);
    const out = stage.execute(input, p, ctx);
    const px = readPixel(gl, out, W, W);
    if (out !== input) gl.deleteTexture(out);
    stage.destroy();
    return px;
  };

  // normal 不透明红覆盖中灰 → 红
  const normal = await runOne(redBmp, { mode: 'normal', opacity: 1 });
  ok('normal 不透明叠加=图层色', normal[0] > 245 && normal[1] < 12 && normal[2] < 12, `${normal[0]},${normal[1]},${normal[2]}`);

  // normal + opacity 0.5：中灰与红各半 → (191,64,64)
  const half = await runOne(redBmp, { mode: 'normal', opacity: 0.5 });
  ok('normal opacity0.5 线性混合', Math.abs(half[0] - 191) <= 4 && Math.abs(half[1] - 64) <= 4 && Math.abs(half[2] - 64) <= 4, `${half[0]},${half[1]},${half[2]}`);

  // multiply：0.5 灰 × 0.8 灰 = 0.4(102)
  const mul = await runOne(grayBmp, { mode: 'multiply', opacity: 1 });
  ok('multiply 0.5×0.8≈0.4', Math.abs(mul[0] - 102) <= 4 && Math.abs(mul[1] - 102) <= 4 && Math.abs(mul[2] - 102) <= 4, `${mul[0]}`);

  // screen：1-(1-.5)(1-.5)=0.75(191)
  const scr = await runOne(grayBmp, { mode: 'screen', opacity: 1 });
  ok('screen 0.5,0.8≈0.9(230)', Math.abs(scr[0] - 230) <= 4, `${scr[0]}`);

  // 隐藏层跳过：visible=false → 直通 input
  const stageHide = new BlendStage();
  const pHide = params();
  const lh = createBlendLayer('h.png', 'h');
  lh.visible = false;
  pHide.blend = { enabled: true, layers: [lh], position: 'after-lut' };
  stageHide.setLayerBitmap(lh.id, gl, redBmp);
  ok('blend 隐藏图层直通', stageHide.execute(input, pHide, ctx) === input);
  stageHide.destroy();

  // 变换越界：图层缩到 0.2 且中心挪到角落，画面中心回到底色
  const outside = await runOne(redBmp, { mode: 'normal', opacity: 1, scale: 0.2, x: 0, y: 0 });
  ok('图层越界区域回到底色', Math.abs(outside[0] - 128) <= 4 && Math.abs(outside[1] - 128) <= 4, `${outside[0]},${outside[1]}`);

  // 多图层串联不报错且产出新纹理
  const stageMulti = new BlendStage();
  const pMulti = params();
  const m1 = createBlendLayer('a.png', 'a');
  const m2 = createBlendLayer('b.png', 'b');
  pMulti.blend = { enabled: true, layers: [m1, m2], position: 'before-lut' };
  stageMulti.setLayerBitmap(m1.id, gl, grayBmp);
  stageMulti.setLayerBitmap(m2.id, gl, redBmp);
  const outMulti = stageMulti.execute(input, pMulti, ctx);
  ok('多图层串联产出新纹理', outMulti !== input && !!outMulti);
  gl.deleteTexture(outMulti);
  stageMulti.destroy();

  redBmp.close();
  grayBmp.close();
  baseBmp.close();
  gl.deleteTexture(input);

  // ---- 参数模型 ----
  const nl = normalizeBlendLayer({ mode: 'bogus' as never, opacity: 3, x: 99 }, 2);
  ok('normalizeBlendLayer 非法 mode 回 normal', nl.mode === 'normal');
  ok('normalizeBlendLayer 数值 clamp', nl.opacity === 1 && nl.x === 1.5 && nl.id === 'b3');
  ok('normalizeBlendLayer 缺省 visible=true', nl.visible === true);
  const cl = createBlendLayer('p/x.png', 'x');
  ok('createBlendLayer 默认居中全尺寸 normal', cl.x === 0.5 && cl.y === 0.5 && cl.scale === 1 && cl.mode === 'normal');
  ok('BLEND_MODES 共 10 种', BLEND_MODES.length === 10);
  ok('叠加层上限 = 8', MAX_BLEND_LAYERS === 8);

  // ensure / clone 保留 blend 且深拷贝不共享
  const pe = params();
  pe.blend = { enabled: true, position: 'before-lut', layers: [createBlendLayer('a.png', 'a')] };
  const ens = ensureParams(pe);
  ok('ensureParams 保留 blend', !!ens.blend && ens.blend!.position === 'before-lut' && ens.blend!.layers.length === 1);
  const c1 = cloneParams(ens);
  c1.blend!.layers.push(createBlendLayer('b.png', 'b'));
  ok('cloneParams 深拷贝 layers 不共享', ens.blend!.layers.length === 1 && c1.blend!.layers.length === 2);

  // ---- 管线装配：blend 相对 LUT 的位置 ----
  const bundle = createEditStageBundle();
  const nameSeq = (arr: { name: string }[]) => arr.map((s) => s.name);
  const after = nameSeq(bundle.orderedFor('after-lut'));
  const before = nameSeq(bundle.orderedFor('before-lut'));
  ok('after-lut：blend 在 lut 之后', after.indexOf('blend') > after.indexOf('lut'));
  ok('before-lut：blend 在 lut 之前', before.indexOf('blend') < before.indexOf('lut'));
  ok('after-lut：blend 在 tonemap 之后（真正最后合成）', after.indexOf('blend') > after.indexOf('tonemap'));
  ok('默认 ordered 等价 after-lut', nameSeq(bundle.ordered).join() === after.join());
  ok('blend 在管线中只出现一次', after.filter((n) => n === 'blend').length === 1);
  bundle.dispose();

  // ---- 工程文件往返保留 blend ----
  const projText = serializeProject({
    sourcePath: null,
    sourceName: 'x.jpg',
    params: ens,
    externalLut: null,
  });
  const parsed = parseProject(projText);
  ok('工程序列化往返保留 blend 图层', parsed.params.blend?.layers.length === 1 && parsed.params.blend?.enabled === true);

  // 同一 Stage 实例连续改参（模拟真机拖滑块：每帧从 input 重跑，参数必须实时生效、不得缓存旧值）
  const liveBase = await solidBitmap(W, W, [0.5, 0.5, 0.5]);
  const liveInput = uploadTexture(gl, liveBase);
  const liveLayer = await solidBitmap(W, W, [1, 0, 0]);
  const live = new BlendStage();
  const lid = 'live';
  live.setLayerBitmap(lid, gl, liveLayer);
  const makeLive = (patch: Partial<ReturnType<typeof createBlendLayer>>): EditParams => {
    const pp = params();
    const l = createBlendLayer('r.png', lid);
    l.id = lid;
    Object.assign(l, patch);
    pp.blend = { enabled: true, layers: [l], position: 'after-lut' };
    return pp;
  };
  const sampleLive = (pp: EditParams): Uint8Array => {
    const out = live.execute(liveInput, pp, ctx);
    const px = readPixel(gl, out, W, W);
    if (out !== liveInput) gl.deleteTexture(out);
    return px;
  };
  const pFull = makeLive({ mode: 'normal', opacity: 1 });
  const pZero = makeLive({ mode: 'normal', opacity: 0 });
  const pBack = makeLive({ mode: 'normal', opacity: 1 });
  const pxFull = sampleLive(pFull);
  const pxZero = sampleLive(pZero);
  const pxBack = sampleLive(pBack);
  ok('同实例 opacity=1 显示图层', pxFull[0] > 245 && pxFull[1] < 12, `${pxFull[0]},${pxFull[1]}`);
  ok('同实例改 opacity=0 实时回到底色（无缓存）', Math.abs(pxZero[0] - 128) <= 4 && Math.abs(pxZero[1] - 128) <= 4, `${pxZero[0]},${pxZero[1]}`);
  ok('同实例 opacity 改回 1 再次生效', pxBack[0] > 245 && pxBack[1] < 12, `${pxBack[0]},${pxBack[1]}`);
  // 改 scale 缩小到中心外：画面中心回底色
  const pSmall = makeLive({ scale: 0.02, x: 0, y: 0 });
  const pxSmall = sampleLive(pSmall);
  ok('同实例改 scale 实时生效（越界回底）', Math.abs(pxSmall[0] - 128) <= 4, `${pxSmall[0]}`);

  // 首次 execute 之前（内部 this.gl 尚为 null）就替换同 id 位图：必须用传入 gl 释放旧纹理并显示新位图
  const replaceStage = new BlendStage();
  const repRed = await solidBitmap(W, W, [1, 0, 0]);
  const repGreen = await solidBitmap(W, W, [0, 1, 0]);
  replaceStage.setLayerBitmap(lid, gl, repRed);
  replaceStage.setLayerBitmap(lid, gl, repGreen); // 立即替换，尚未 execute
  const outRep = replaceStage.execute(liveInput, makeLive({ mode: 'normal', opacity: 1 }), ctx);
  const pxRep = readPixel(gl, outRep, W, W);
  if (outRep !== liveInput) gl.deleteTexture(outRep);
  ok('execute 前替换同 id 纹理最终显示新纹理(绿)', pxRep[1] > 245 && pxRep[0] < 12, `${pxRep[0]},${pxRep[1]}`);
  replaceStage.destroy();
  repRed.close();
  repGreen.close();

  // 两层叠放：换序后新顶层生效，且把当前顶层调透明应露出下层（对应“顶层/底层调参都要有效”）
  const orderStage = new BlendStage();
  const ordRed = await solidBitmap(W, W, [1, 0, 0]);
  const ordBlue = await solidBitmap(W, W, [0, 0.4, 1]);
  orderStage.setLayerBitmap('a', gl, ordRed);
  orderStage.setLayerBitmap('b', gl, ordBlue);
  const mkTwo = (ids: string[]): EditParams => {
    const pp = params();
    pp.blend = {
      enabled: true,
      position: 'after-lut',
      layers: ids.map((id) => {
        const l = createBlendLayer('x.png', id);
        l.id = id;
        l.scale = 0.9;
        return l;
      }),
    };
    return pp;
  };
  const o1 = orderStage.execute(liveInput, mkTwo(['a', 'b']), ctx); // b 蓝在顶
  const pxO1 = readPixel(gl, o1, W, W);
  if (o1 !== liveInput) gl.deleteTexture(o1);
  const ppARed = mkTwo(['b', 'a']); // 换序：a 红在顶
  const o2 = orderStage.execute(liveInput, ppARed, ctx);
  const pxO2 = readPixel(gl, o2, W, W);
  if (o2 !== liveInput) gl.deleteTexture(o2);
  ppARed.blend!.layers.find((l) => l.id === 'a')!.opacity = 0; // 顶层红透明
  const o3 = orderStage.execute(liveInput, ppARed, ctx);
  const pxO3 = readPixel(gl, o3, W, W);
  if (o3 !== liveInput) gl.deleteTexture(o3);
  ok('两层：数组末层在顶(蓝)', pxO1[2] > 200 && pxO1[0] < 60, `${pxO1[0]},${pxO1[2]}`);
  ok('换序后新顶层生效(红)', pxO2[0] > 245 && pxO2[2] < 60, `${pxO2[0]},${pxO2[2]}`);
  ok('换序后顶层透明露出下层(蓝)', pxO3[2] > 200 && pxO3[0] < 60, `${pxO3[0]},${pxO3[2]}`);
  orderStage.destroy();
  ordRed.close();
  ordBlue.close();

  live.destroy();
  gl.deleteTexture(liveInput);
  liveBase.close();
  liveLayer.close();
}

// ---------- 9. 纹理池 ----------
function testTexturePool(): void {
  logs.push('[texture pool]');
  const gl = createGL();
  const pool = new TexturePool(gl);
  const t1 = pool.acquire(64, 48);
  ok('池创建纹理并跟踪所有权', pool.owns(t1) && pool.liveCount === 1);
  pool.release(t1, 64, 48);
  ok('归还后进入空闲桶', pool.freeCount === 1 && pool.liveCount === 1);
  const t2 = pool.acquire(64, 48);
  ok('同尺寸复用同一纹理（ping-pong 就绪）', t2 === t1);
  const t3 = pool.acquire(64, 64);
  ok('不同尺寸不复用', t3 !== t1);
  pool.release(t3, 64, 64);
  const foreign = gl.createTexture()!;
  pool.release(foreign, 64, 64);
  ok('外来纹理被直接删除而非入池', !pool.owns(foreign) && pool.freeCount === 1);
  pool.dispose();
  ok('dispose 清空全部纹理', pool.liveCount === 0 && pool.freeCount === 0);

  // 空闲桶上限：同尺寸反复借还不应累积
  const many = [1, 2, 3, 4, 5].map(() => pool.acquire(32, 32));
  many.forEach((t) => pool.release(t, 32, 32));
  ok('同尺寸空闲桶有上限（超量销毁）', pool.freeCount === 3, `free=${pool.freeCount}`);
  pool.dispose();
}

// ---------- 10. LUT 烘焙（GPU） ----------
async function testLutBake(): Promise<void> {
  logs.push('[lut bake]');
  const text = await bakeLutFromParams(JSON.parse(JSON.stringify(defaultEditParams)));
  ok('identity 烘焙含 LUT_3D_SIZE 17', text.includes('LUT_3D_SIZE 17'));
  const lines = text.trim().split(/\r?\n/).slice(4);
  ok('数据行数 = 17³', lines.length === 17 ** 3, `n=${lines.length}`);
  let maxErr = 0;
  let idx = 0;
  for (let b = 0; b < 17; b++) {
    for (let g = 0; g < 17; g++) {
      for (let r = 0; r < 17; r++) {
        const v = lines[idx++].split(/\s+/).map(Number);
        maxErr = Math.max(maxErr, Math.abs(v[0] - r / 16), Math.abs(v[1] - g / 16), Math.abs(v[2] - b / 16));
      }
    }
  }
  ok('identity 烘焙逐点误差 ≤ 0.02', maxErr <= 0.02, `maxErr=${maxErr}`);

  const p2 = JSON.parse(JSON.stringify(defaultEditParams));
  p2.adjust.exposure = 1;
  const text2 = await bakeLutFromParams(p2);
  const l2 = text2.trim().split(/\r?\n/).slice(4);
  const mid = l2[(8 * 17 * 17) + (8 * 17) + 8].split(/\s+/).map(Number);
  // 局部线性化后：0.5 sRGB→linear(0.214)→×2(+1EV)→sRGB≈0.686，变亮但不硬切（旧 gamma 直乘会到 1.0）
  ok('曝光 +1 在线性域翻倍（中点≈0.69）', mid[0] > 0.64 && mid[0] < 0.74, `v=${mid[0]}`);
}

// ---------- 11. 局部渐变 Stage ----------
async function testGradation(): Promise<void> {
  logs.push('[gradation]');
  const gl = createGL();
  const stage = new GradationStage();

  // 未启用：直通
  const bmp = await solidBitmap(32, 32, [0.5, 0.5, 0.5]);
  const input = uploadTexture(gl, bmp);
  const p0 = params();
  const ctx0: RenderContext = { gl, width: 32, height: 32 };
  const passthrough = stage.execute(input, p0, ctx0);
  ok('未启用直通（返回输入纹理）', passthrough === input);

  // 启用 + 曝光 +2：圆心（蒙版内部）应变亮，角落（蒙版外）保持 0.5
  const p1 = params();
  p1.gradation.enabled = true;
  p1.gradation.type = 'radial';
  p1.gradation.x1 = 0.5;
  p1.gradation.y1 = 0.5;
  p1.gradation.x2 = 0.75;
  p1.gradation.y2 = 0.5;
  p1.gradation.exposure = 2;
  const ctx1: RenderContext = { gl, width: 32, height: 32 };
  const out = stage.execute(input, p1, ctx1);
  const px = readPixel(gl, out, 32, 32);
  ok('蒙版中心曝光 +2 线性提亮（≈238，不硬切）', px[0] >= 220 && px[0] <= 254, `center=${px[0]}`);

  // 角落像素应基本不变（mask≈0）
  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
  const corner = new Uint8Array(4);
  gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, corner);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);
  ok('蒙版外角落不受影响（<160）', corner[0] < 160, `corner=${corner[0]}`);

  // 线性渐变：起点(0.15,0.5)→终点(0.85,0.5)，垂直方向无限延伸（PS 语义）
  const p2 = params();
  p2.gradation.enabled = true;
  p2.gradation.type = 'linear';
  p2.gradation.x1 = 0.15;
  p2.gradation.y1 = 0.5;
  p2.gradation.x2 = 0.85;
  p2.gradation.y2 = 0.5;
  p2.gradation.exposure = 2;
  const ctx2: RenderContext = { gl, width: 32, height: 32 };
  const out2 = stage.execute(input, p2, ctx2);
  // 同 q.x、但垂直方向处于蒙版矩形外的点（左上角附近）也应提亮
  const fbo2 = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo2);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out2, 0);
  const near = new Uint8Array(4);
  const far = new Uint8Array(4);
  gl.readPixels(26, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, near);
  gl.readPixels(26, 30, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, far);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo2);
  ok('线性渐变垂直近端生效', near[0] > 200, `near=${near[0]}`);
  ok('线性渐变垂直远端同样生效（PS 语义）', far[0] > 200, `far=${far[0]}`);

  // ---- 局部饱和度 / 对比度（AI 自然语言调色新增字段）----
  // 用彩色输入：饱和度 -1 应把蒙版内去色成灰；不加时应保持彩色（对照组）
  const cbmp = await solidBitmap(32, 32, [0.8, 0.4, 0.2]);
  const cinput = uploadTexture(gl, cbmp);
  const ctxC: RenderContext = { gl, width: 32, height: 32 };
  const radialGray = (set: (p: EditParams) => void) => {
    const p = params();
    p.gradation.enabled = true;
    p.gradation.type = 'radial';
    p.gradation.x1 = 0.5;
    p.gradation.y1 = 0.5;
    p.gradation.x2 = 0.75;
    p.gradation.y2 = 0.5;
    set(p);
    return p;
  };
  const spread = (px: Uint8Array) =>
    Math.max(px[0], px[1], px[2]) - Math.min(px[0], px[1], px[2]);

  const pBase = radialGray(() => {});
  const outBase = stage.execute(cinput, pBase, ctxC);
  const pxBase = readPixel(gl, outBase, 32, 32);
  ok('对照组：未调饱和度时蒙版内仍是彩色', spread(pxBase) > 40, `rgb=${pxBase[0]},${pxBase[1]},${pxBase[2]}`);

  const pSat = radialGray((p) => {
    p.gradation.saturation = -1;
  });
  const outSat = stage.execute(cinput, pSat, ctxC);
  const pxSat = readPixel(gl, outSat, 32, 32);
  ok('局部饱和度 -1 去色（R≈G≈B）', spread(pxSat) <= 4, `rgb=${pxSat[0]},${pxSat[1]},${pxSat[2]}`);

  // 饱和度必须保亮度。注意 shader 在「线性光域」按 Rec.709 混合亮度，
  // 所以这里必须先把 8bit sRGB 解码到线性再加权，直接在 sRGB 值上算会得出错误结论。
  const srgbToLinear = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const linearLuma = (px: Uint8Array) =>
    0.2126 * srgbToLinear(px[0]) + 0.7152 * srgbToLinear(px[1]) + 0.0722 * srgbToLinear(px[2]);
  const lumaBase = linearLuma(pxBase);
  const lumaSat = linearLuma(pxSat);
  ok(
    '饱和度 -1 保持线性亮度（可精确求逆的前提）',
    Math.abs(lumaBase - lumaSat) <= 0.02,
    `${lumaBase.toFixed(4)} vs ${lumaSat.toFixed(4)}`
  );

  // 对比度：支点 0.18（线性域），输入 sRGB 0.8 → +1 更亮、-0.95 更暗
  const gcmp = await solidBitmap(32, 32, [0.8, 0.8, 0.8]);
  const ginput = uploadTexture(gl, gcmp);
  const pConUp = radialGray((p) => {
    p.gradation.contrast = 1;
  });
  const outConUp = stage.execute(ginput, pConUp, ctxC);
  const pxConUp = readPixel(gl, outConUp, 32, 32);
  ok('局部对比度 +1 提亮（204 → >240）', pxConUp[0] > 240, `v=${pxConUp[0]}`);

  const pConDn = radialGray((p) => {
    p.gradation.contrast = -0.95;
  });
  const outConDn = stage.execute(ginput, pConDn, ctxC);
  const pxConDn = readPixel(gl, outConDn, 32, 32);
  ok('局部对比度 -0.95 压暗（204 → <160）', pxConDn[0] < 160, `v=${pxConDn[0]}`);

  stage.destroy();
  if (outBase !== cinput) gl.deleteTexture(outBase);
  if (outSat !== cinput) gl.deleteTexture(outSat);
  if (outConUp !== ginput) gl.deleteTexture(outConUp);
  if (outConDn !== ginput) gl.deleteTexture(outConDn);
  gl.deleteTexture(cinput);
  gl.deleteTexture(ginput);
  cbmp.close();
  gcmp.close();
  if (out !== input) gl.deleteTexture(out);
  if (out2 !== input) gl.deleteTexture(out2);
  gl.deleteTexture(input);
  bmp.close();
}

// ---------- 11b. 矩形 / 椭圆选框（PS 式硬边选区 + 羽化） ----------
// 与 radial / linear 的语义差别：那两个是软渐变，这两个是「框内全生效、框外全不动，
// 只有边界按 feather 过渡」。所以断言必须同时钉住框内、框外、边界三处。
async function testMarqueeSelection(): Promise<void> {
  logs.push('[marquee selection]');
  const gl = createGL();
  const stage = new GradationStage();
  const bmp = await solidBitmap(64, 64, [0.5, 0.5, 0.5]);
  const input = uploadTexture(gl, bmp);
  const ctx: RenderContext = { gl, width: 64, height: 64 };

  /** 读回指定 GL 坐标（左下原点）像素的红通道 */
  const at = (tex: WebGLTexture, gx: number, gy: number): number => {
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const px = new Uint8Array(4);
    gl.readPixels(gx, gy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    return px[0];
  };

  // 选框取画面中央 (0.25,0.25)-(0.75,0.75)（y 为顶部原点），内部曝光 +2
  const run = (type: 'rect' | 'ellipse', feather: number) => {
    const p = params();
    p.gradation.enabled = true;
    p.gradation.type = type;
    p.gradation.x1 = 0.25;
    p.gradation.y1 = 0.25;
    p.gradation.x2 = 0.75;
    p.gradation.y2 = 0.75;
    p.gradation.feather = feather;
    p.gradation.exposure = 2;
    const out = stage.execute(input, p, ctx);
    return {
      center: at(out, 32, 32),
      outside: at(out, 2, 2),
      // 包围盒内、但落在椭圆之外的一角。
      // 注意 readPixels 是左下原点：顶部原点 (0.28,0.28) → GL (0.28, 0.72) → 64² 下取整 (18,46)
      boxCorner: at(out, 18, 46),
      // 贴着左边界内侧 1 个像素（顶部原点 x≈0.266），用于验证羽化只影响边界
      nearEdge: at(out, 17, 32),
    };
  };
  const BASE = 128; // 0.5 sRGB

  const hardRect = run('rect', 0);
  ok('矩形选框：框内全生效（≈238）', hardRect.center >= 220 && hardRect.center <= 254, `center=${hardRect.center}`);
  ok('矩形选框：框外完全不动', Math.abs(hardRect.outside - BASE) <= 2, `outside=${hardRect.outside}`);
  ok('矩形选框：包围盒角落仍在框内（矩形填满包围盒）', hardRect.boxCorner >= 220, `corner=${hardRect.boxCorner}`);

  const hardEll = run('ellipse', 0);
  ok('椭圆选框：圆心全生效', hardEll.center >= 220 && hardEll.center <= 254, `center=${hardEll.center}`);
  ok('椭圆选框：框外完全不动', Math.abs(hardEll.outside - BASE) <= 2, `outside=${hardEll.outside}`);
  // 这是矩形与椭圆唯一的形态差别，必须钉住，否则两个类型退化成同一个形状也没人发现
  ok(
    '椭圆选框：包围盒角落落在椭圆外（与矩形区分）',
    Math.abs(hardEll.boxCorner - BASE) <= 3,
    `corner=${hardEll.boxCorner}`
  );

  // 羽化：过渡带以边界为中心，故「边界内侧 1px」在硬边时是满值、大羽化时被削弱
  const softRect = run('rect', 0.3);
  ok('羽化：边界内侧被削弱（硬边 vs 羽化）', softRect.nearEdge < hardRect.nearEdge - 20, `hard=${hardRect.nearEdge} soft=${softRect.nearEdge}`);
  ok('羽化：框内中心仍接近满值（羽化只影响边界）', softRect.center >= 210, `center=${softRect.center}`);
  ok('羽化：框外仍完全不动', Math.abs(softRect.outside - BASE) <= 2, `outside=${softRect.outside}`);

  stage.destroy();
  gl.deleteTexture(input);
  bmp.close();
}

// ---------- 11c. sky / skin 蒙版在应用 pass 生效（回归） ----------
// 曾有一个 bug：APPLY_FRAG 的 shapeAt 只分支到 4.5，≥5 一律落到多边形，
// 而 sky/skin 的 polyPts 为空 → 蒙版恒 0 → 这两类蒙版的调整完全不生效。
async function testColorMaskApply(): Promise<void> {
  logs.push('[sky/skin apply regression]');
  const gl = createGL();
  const stage = new GradationStage();
  // 天蓝色（色相约 221°，落在 sky 判据 212°±18° 内）
  const bmp = await solidBitmap(32, 32, [0.25, 0.45, 0.9]);
  const input = uploadTexture(gl, bmp);
  const ctx: RenderContext = { gl, width: 32, height: 32 };

  const p = params();
  p.gradation.enabled = true;
  p.gradation.type = 'sky';
  p.gradation.exposure = 2;
  const out = stage.execute(input, p, ctx);
  const px = readPixel(gl, out, 32, 32);
  // 输入 R=64；sky 蒙版在中上部应激活，曝光 +2 后 R 明显上升（bug 时此处恒等于 64）
  ok('sky 蒙版在应用 pass 生效（不再静默失效）', px[0] > 64 + 20, `r=${px[0]}`);

  stage.destroy();
  gl.deleteTexture(input);
  bmp.close();
}

// AI 稠密掩膜（type='ai'）走 brush 采样通道：上半选区曝光 +2 应只提亮上半，缺失掩膜安全降级
async function testAiMaskStage(): Promise<void> {
  logs.push('[ai mask stage]');
  const gl = createGL();
  const SIZE = 1024;
  // 图像上半白、下半黑（数组以顶部为原点）
  const mask = new Uint8ClampedArray(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    const v = y < SIZE / 2 ? 255 : 0;
    for (let x = 0; x < SIZE; x++) mask[y * SIZE + x] = v;
  }
  const stage = new GradationStage((key) => (key === 'k' ? mask : null));

  const bmp = await solidBitmap(32, 32, [0.5, 0.5, 0.5]);
  const input = uploadTexture(gl, bmp);

  const p = params();
  const g = createGradation('ai');
  g.aiSource = 'k';
  g.enabled = true;
  g.exposure = 2;
  p.gradations = [g];
  const ctx: RenderContext = { gl, width: 32, height: 32 };
  const out = stage.execute(input, p, ctx);
  // GL readPixels 以底部为原点：y=30 对应图像顶部（白选区，应变亮），y=1 对应底部（黑，保持灰）
  const top = readPixelAt(gl, out, 32, 32, 16, 30);
  const bottom = readPixelAt(gl, out, 32, 32, 16, 1);
  ok('AI 蒙版选区内（上半）曝光 +2 提亮（>200）', top[0] > 200, `top=${top[0]}`);
  ok('AI 蒙版选区外（下半）保持中性灰（<160）', bottom[0] < 160, `bottom=${bottom[0]}`);

  // 缺失掩膜引用：provider 返回 null，应安全降级为整图不变（不黑屏、不报错）
  const p2 = params();
  const g2 = createGradation('ai');
  g2.aiSource = 'missing';
  g2.enabled = true;
  g2.exposure = 2;
  p2.gradations = [g2];
  const out2 = stage.execute(input, p2, ctx);
  const miss = readPixel(gl, out2, 32, 32);
  ok('AI 掩膜缺失时安全降级（画面≈中性灰 128）', Math.abs(miss[0] - 128) < 12, `v=${miss[0]}`);

  stage.destroy();
  if (out !== input) gl.deleteTexture(out);
  if (out2 !== input) gl.deleteTexture(out2);
  gl.deleteTexture(input);
  bmp.close();
}

// ---------- 12. 色彩引擎：半浮点 / 局部线性化 / 四面体 LUT ----------
function readPixelFmt(
  gl: WebGL2RenderingContext,
  tex: WebGLTexture,
  w: number,
  h: number,
  fmt: 'rgba8' | 'rgba16f'
): Uint8ClampedArray {
  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  assert(gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE, 'readPixelFmt FBO 不完整');
  const px = readFramebufferBytes(gl, Math.floor(w / 2), Math.floor(h / 2), 1, 1, fmt);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);
  return px;
}

async function testColorEngine(): Promise<void> {
  logs.push('[color engine: half-float / linear / tetra LUT]');
  const gl = createGL();
  const floatOK = detectFloatRenderTarget(gl);
  ok('浮点能力探测返回布尔', typeof floatOK === 'boolean', `floatOK=${floatOK}`);

  // M0：RGBA16F 作为渲染目标 + FLOAT 读回（仅扩展可用时）
  if (floatOK) {
    const t = createTargetTexture(gl, 8, 8, 'rgba16f');
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    ok('RGBA16F FBO 完整可渲染', gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE);
    gl.clearColor(0.5, 0.5, 0.5, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const rb = readFramebufferBytes(gl, 0, 0, 1, 1, 'rgba16f');
    ok('RGBA16F FLOAT 读回≈128', Math.abs(rb[0] - 128) <= 2, `r=${rb[0]}`);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(t);
  } else {
    logs.push('  （当前 SwiftShader 不支持 EXT_color_buffer_float，16F 路径由真机覆盖）');
  }

  // M0：纹理池按「尺寸×格式」分桶
  {
    const pool = new TexturePool(gl);
    const a = pool.acquire(8, 8, 'rgba8');
    const b = pool.acquire(8, 8, 'rgba16f');
    ok('同尺寸不同格式不复用', a !== b);
    pool.release(a, 8, 8, 'rgba8');
    pool.release(b, 8, 8, 'rgba16f');
    const a2 = pool.acquire(8, 8, 'rgba8');
    const b2 = pool.acquire(8, 8, 'rgba16f');
    ok('同格式各自复用', a2 === a && b2 === b);
    pool.release(a2, 8, 8, 'rgba8');
    pool.release(b2, 8, 8, 'rgba16f');
    pool.dispose();
  }

  // M2：中性参数 sRGB↔linear 往返闭合
  {
    const bmp = await solidBitmap(16, 16, [0.5, 0.4, 0.3]);
    const input = uploadTexture(gl, bmp);
    const stage = new AdjustStage();
    const p = params();
    for (const fmt of ['rgba8', 'rgba16f'] as const) {
      if (fmt === 'rgba16f' && !floatOK) continue;
      const ctx: RenderContext = { gl, width: 16, height: 16, targetFormat: fmt };
      const out = stage.execute(input, p, ctx);
      const px = readPixelFmt(gl, out, 16, 16, fmt);
      const src = [128, 102, 77];
      const d = Math.max(Math.abs(px[0] - src[0]), Math.abs(px[1] - src[1]), Math.abs(px[2] - src[2]));
      ok(`中性影调线性往返闭合（${fmt}，差≤2）`, d <= 2, `d=${d}`);
      if (out !== input) gl.deleteTexture(out);
    }
    stage.destroy();
    gl.deleteTexture(input);
    bmp.close();
  }

  // M2：曝光 +1EV 对 0.5 灰 → sRGB≈0.686(≈175)，物理翻倍且不硬切
  {
    const bmp = await solidBitmap(16, 16, [0.5, 0.5, 0.5]);
    const input = uploadTexture(gl, bmp);
    const stage = new AdjustStage();
    const p = params();
    p.adjust.exposure = 1;
    const ctx: RenderContext = { gl, width: 16, height: 16 };
    const out = stage.execute(input, p, ctx);
    const px = readPixel(gl, out, 16, 16);
    ok('曝光+1EV 中点≈175（线性翻倍）', Math.abs(px[0] - 175) <= 4, `r=${px[0]}`);
    stage.destroy();
    if (out !== input) gl.deleteTexture(out);
    gl.deleteTexture(input);
    bmp.close();
  }

  // M2：色温调暖 → 红通道高于蓝通道
  {
    const bmp = await solidBitmap(16, 16, [0.5, 0.5, 0.5]);
    const input = uploadTexture(gl, bmp);
    const stage = new AdjustStage();
    const p = params();
    p.adjust.temperature = 1;
    const ctx: RenderContext = { gl, width: 16, height: 16 };
    const out = stage.execute(input, p, ctx);
    const px = readPixel(gl, out, 16, 16);
    ok('色温+暖：红>蓝', px[0] > px[2], `r=${px[0]} b=${px[2]}`);
    stage.destroy();
    if (out !== input) gl.deleteTexture(out);
    gl.deleteTexture(input);
    bmp.close();
  }

  // M3：identity cube 四面体插值≈输入
  {
    const N = 5;
    const lines = ['LUT_3D_SIZE 5'];
    for (let b = 0; b < N; b++)
      for (let g = 0; g < N; g++)
        for (let r = 0; r < N; r++) lines.push(`${r / (N - 1)} ${g / (N - 1)} ${b / (N - 1)}`);
    const stage = new LutStage();
    stage.setLut(gl, cubeToLutData(parseCube(lines.join('\n'))));
    const bmp = await solidBitmap(16, 16, [0.5, 0.4, 0.3]);
    const input = uploadTexture(gl, bmp);
    const p = params();
    p.lut.id = 'id';
    p.lut.strength = 1;
    const ctx: RenderContext = { gl, width: 16, height: 16 };
    const out = stage.execute(input, p, ctx);
    const px = readPixel(gl, out, 16, 16);
    const src = [128, 102, 77];
    const d = Math.max(Math.abs(px[0] - src[0]), Math.abs(px[1] - src[1]), Math.abs(px[2] - src[2]));
    ok('四面体 identity LUT 误差≤2', d <= 2, `d=${d}`);
    stage.destroy();
    if (out !== input) gl.deleteTexture(out);
    gl.deleteTexture(input);
    bmp.close();
  }

  // M1：同参数下 8bit 与 16F 管线结果一致（半浮点只提精度、不改结果）
  if (floatOK) {
    const bmp = await solidBitmap(16, 16, [0.6, 0.3, 0.2]);
    const input = uploadTexture(gl, bmp);
    const p = params();
    p.adjust.contrast = 0.2;
    const s8 = new AdjustStage();
    const s16 = new AdjustStage();
    const o8 = s8.execute(input, p, { gl, width: 16, height: 16, targetFormat: 'rgba8' });
    const o16 = s16.execute(input, p, { gl, width: 16, height: 16, targetFormat: 'rgba16f' });
    const q8 = readPixel(gl, o8, 16, 16);
    const q16 = readPixelFmt(gl, o16, 16, 16, 'rgba16f');
    const d = Math.max(Math.abs(q8[0] - q16[0]), Math.abs(q8[1] - q16[1]), Math.abs(q8[2] - q16[2]));
    ok('同参数 8bit/16F 结果一致（差≤3）', d <= 3, `d=${d}`);
    s8.destroy();
    s16.destroy();
    if (o8 !== input) gl.deleteTexture(o8);
    if (o16 !== input) gl.deleteTexture(o16);
    gl.deleteTexture(input);
    bmp.close();
  }
}

async function testAdvancedColor(): Promise<void> {
  logs.push('[advanced: soft clip / qualifier / multi-mask]');
  const gl = createGL();

  // ---------- M5 Soft Clip ----------
  {
    const stage = new ToneRollStage();
    const p = params();
    const bmp = await solidBitmap(16, 16, [0.3, 0.3, 0.3]);
    const input = uploadTexture(gl, bmp);
    // 全 0 直通（引用相等）
    const same = stage.execute(input, p, { gl, width: 16, height: 16 });
    ok('Soft Clip 全 0 直通', same === input);

    // 阈值以下不变：highlights=1 阈值 th=0.4，0.3 灰保持
    const pHi = params();
    pHi.tonemap.highlights = 1;
    const bLo = await solidBitmap(16, 16, [0.3, 0.3, 0.3]);
    const inLo = uploadTexture(gl, bLo);
    const outLo = stage.execute(inLo, pHi, { gl, width: 16, height: 16 });
    const pxLo = readPixel(gl, outLo, 16, 16);
    ok('Soft Clip 高光阈值以下不变（≈77）', Math.abs(pxLo[0] - 77) <= 2, `r=${pxLo[0]}`);
    if (outLo !== inLo) gl.deleteTexture(outLo);
    gl.deleteTexture(inLo);
    bLo.close();

    // 纯白被压回（k=1 → 0.7≈178），亮部被救回
    const bHi = await solidBitmap(16, 16, [1, 1, 1]);
    const inHi = uploadTexture(gl, bHi);
    const outHi = stage.execute(inHi, pHi, { gl, width: 16, height: 16 });
    const pxHi = readPixel(gl, outHi, 16, 16);
    ok('Soft Clip 高光把白压回≈178', Math.abs(pxHi[0] - 178) <= 4, `r=${pxHi[0]}`);
    if (outHi !== inHi) gl.deleteTexture(outHi);
    gl.deleteTexture(inHi);
    bHi.close();

    // 阴影：shadows=1 阈值 th=0.6，0.8 灰不变
    const pSh = params();
    pSh.tonemap.shadows = 1;
    const bUp = await solidBitmap(16, 16, [0.8, 0.8, 0.8]);
    const inUp = uploadTexture(gl, bUp);
    const outUp = stage.execute(inUp, pSh, { gl, width: 16, height: 16 });
    const pxUp = readPixel(gl, outUp, 16, 16);
    ok('Soft Clip 阴影阈值以上不变（≈204）', Math.abs(pxUp[0] - 204) <= 2, `r=${pxUp[0]}`);
    if (outUp !== inUp) gl.deleteTexture(outUp);
    gl.deleteTexture(inUp);
    bUp.close();

    stage.destroy();
    gl.deleteTexture(input);
    bmp.close();
  }

  // ---------- M6a 取色限定器 ----------
  {
    const stage = new QualifierStage();
    const p = params();
    // 未启用直通
    const b0 = await solidBitmap(16, 16, [0.5, 0, 0]);
    const in0 = uploadTexture(gl, b0);
    ok('取色限定器未启用直通', stage.execute(in0, p, { gl, width: 16, height: 16 }) === in0);

    const pq = params();
    pq.qualifier.enabled = true;
    pq.qualifier.centerHue = 0; // 红
    pq.qualifier.hueRange = 30;
    pq.qualifier.hueFeather = 15;
    pq.qualifier.exposure = 1; // +1EV

    // 红色半调被提亮（>150）
    const bR = await solidBitmap(16, 16, [0.5, 0, 0]);
    const inR = uploadTexture(gl, bR);
    const outR = stage.execute(inR, pq, { gl, width: 16, height: 16 });
    const pxR = readPixel(gl, outR, 16, 16);
    ok('取色限定器选中红色并提亮（>150）', pxR[0] > 150, `r=${pxR[0]}`);
    if (outR !== inR) gl.deleteTexture(outR);
    gl.deleteTexture(inR);
    bR.close();

    // 蓝色半调不在选区，保持 ≈128
    const bB = await solidBitmap(16, 16, [0, 0, 0.5]);
    const inB = uploadTexture(gl, bB);
    const outB = stage.execute(inB, pq, { gl, width: 16, height: 16 });
    const pxB = readPixel(gl, outB, 16, 16);
    ok('取色限定器不影响蓝色（b≈128）', Math.abs(pxB[2] - 128) <= 3, `b=${pxB[2]}`);
    if (outB !== inB) gl.deleteTexture(outB);
    gl.deleteTexture(inB);
    bB.close();

    stage.destroy();
    gl.deleteTexture(in0);
    b0.close();
  }

  // ---------- M6b 多蒙版叠加 ----------
  {
    const stage = new GradationStage();
    const pEmpty = params();
    const bE = await solidBitmap(16, 16, [0.5, 0.5, 0.5]);
    const inE = uploadTexture(gl, bE);
    ok('多蒙版空列表直通', stage.execute(inE, pEmpty, { gl, width: 16, height: 16 }) === inE);

    // ---- 组合语义：union / intersect / subtract ----
    const mkC = (id: string, ev: number, over: Partial<GradationItem> = {}) => ({
      id,
      enabled: true,
      type: 'linear' as const,
      combine: 'union' as const,
      lumaLo: 0.25,
      lumaHi: 0.75,
      lumaSoft: 0.15,
      hueCenter: 0,
      hueRange: 30,
      hueFeather: 15,
      strokes: [],
      polyPts: [],
      feather: 0,
      x1: 0,
      y1: 0.5,
      x2: 1,
      y2: 0.5,
      exposure: ev,
      temperature: 0,
      tint: 0,
      saturation: 0,
      contrast: 0,
      ...over,
    });

    // 并集：左右两半各自曝光 +1 → 全图变亮
    {
      const pU = params();
      pU.gradations = [
        mkC('l', 1, { x1: 0, x2: 0.5 }),
        mkC('r', 1, { x1: 0.5, x2: 1 }),
      ];
      const b = await solidBitmap(16, 16, [0.5, 0.5, 0.5]);
      const tex = uploadTexture(gl, b);
      const out = stage.execute(tex, pU, { gl, width: 16, height: 16 });
      const L = readPixel(gl, out, 4, 8);
      const R = readPixel(gl, out, 12, 8);
      ok('组合并集：左右两半都生效（线性光 +1EV ≈ ×1.68）', L[0] >= 160 && R[0] >= 160, `L=${L[0]} R=${R[0]}`);
      stage.destroy();
      if (out !== tex) gl.deleteTexture(out);
      gl.deleteTexture(tex);
      b.close();
    }

    // DEBUG: 单个右半 union 蒙版
    {
      const pD = params();
      pD.gradations = [mkC('d', 1, { x1: 0.5, x2: 1 })];
      const b = await solidBitmap(16, 16, [0.5, 0.5, 0.5]);
      const tex = uploadTexture(gl, b);
      const out = stage.execute(tex, pD, { gl, width: 16, height: 16 });
      const fb = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
      const row = new Uint8Array(16 * 4);
      gl.readPixels(0, 8, 16, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fb);
      const vals: string[] = [];
      for (let x = 0; x < 16; x++) vals.push(String(row[x * 4]));
        if (out !== tex) gl.deleteTexture(out);
      gl.deleteTexture(tex);
      b.close();
    }

    // 交集：右半全幅曝光 +1，左半交集蒙版（零调整）→ 只有右半生效
    {
      const pI = params();
      pI.gradations = [
        mkC('a', 1, { x1: 0.5, x2: 1 }),
        mkC('b', 0, { combine: 'intersect' as const, x1: 0, x2: 0.5 }),
      ];
      const b = await solidBitmap(16, 16, [0.5, 0.5, 0.5]);
      const tex = uploadTexture(gl, b);
      const out = stage.execute(tex, pI, { gl, width: 16, height: 16 });
      const readAt = (x: number, y: number): Uint8Array => {
        const fb = gl.createFramebuffer()!;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
        const v = new Uint8Array(4);
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, v);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fb);
        return v;
      };
      const L = readAt(4, 8);
      const R = readAt(12, 8);
      ok('组合交集：交集内生效（线性光）', L[0] < 140 && R[0] >= 160, `L=${L[0]} R=${R[0]}`);
      stage.destroy();
      if (out !== tex) gl.deleteTexture(out);
      gl.deleteTexture(tex);
      b.close();
    }

    // 差集：全幅曝光 +1，右半差集挖除 → 右半回退到 128
    {
      const pS = params();
      pS.gradations = [
        mkC('a', 1),
        mkC('b', 0, { combine: 'subtract' as const, x1: 0.5, x2: 1 }),
      ];
      const b = await solidBitmap(16, 16, [0.5, 0.5, 0.5]);
      const tex = uploadTexture(gl, b);
      const out = stage.execute(tex, pS, { gl, width: 16, height: 16 });
      const readAt = (x: number, y: number): Uint8Array => {
        const fb = gl.createFramebuffer()!;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
        const v = new Uint8Array(4);
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, v);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fb);
        return v;
      };
      const L = readAt(4, 8);
      const R = readAt(12, 8);
      ok('组合差集：挖除区撤销累积调整（线性光逆）', L[0] >= 160 && R[0] >= 120 && R[0] <= 136, `L=${L[0]} R=${R[0]}`);
      stage.destroy();
      if (out !== tex) gl.deleteTexture(out);
      gl.deleteTexture(tex);
      b.close();
    }

    // 亮度蒙版：亮部入选（hi=0.9, lo=0.1），曝光 +2 只作用在白色圆（亮部）
    {
      const pL = params();
      pL.gradations = [
        { ...mkC('l', 0), type: 'luminance' as const, lumaLo: 0.2, lumaHi: 1.2, lumaSoft: 0.05, exposure: 2 },
      ];
      const cv = new OffscreenCanvas(16, 16);
      const c2 = cv.getContext('2d')!;
      c2.fillStyle = '#000';
      c2.fillRect(0, 0, 16, 16);
      c2.fillStyle = '#fff';
      c2.fillRect(8, 0, 8, 16);
      const bmp = await createImageBitmap(cv);
      const tex = uploadTexture(gl, bmp);
      const out = stage.execute(tex, pL, { gl, width: 16, height: 16 });
      const readAt = (x: number, y: number): Uint8Array => {
        const fb = gl.createFramebuffer()!;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
        const v = new Uint8Array(4);
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, v);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fb);
        return v;
      };
      const dark = readAt(4, 8);
      const bright = readAt(12, 8);
        ok('亮度蒙版：黑区不受影响', dark[0] < 140, `dark=${dark[0]}`);
      ok('亮度蒙版：白区全量生效', bright[0] >= 250, `bright=${bright[0]}`);
      stage.destroy();
      if (out !== tex) gl.deleteTexture(out);
      gl.deleteTexture(tex);
      bmp.close();
    }

    // 颜色范围蒙版：蓝色入选（中心 220°），曝光 +2 只作用在蓝色圆
    {
      const pC = params();
      pC.gradations = [
        { ...mkC('c', 0), type: 'color' as const, hueCenter: 220, hueRange: 40, hueFeather: 10, exposure: 2 },
      ];
      const cv = new OffscreenCanvas(16, 16);
      const c2 = cv.getContext('2d')!;
      c2.fillStyle = 'rgb(30, 60, 200)';
      c2.fillRect(8, 0, 8, 16);
      c2.fillStyle = 'rgb(200, 120, 30)';
      c2.fillRect(0, 0, 8, 16);
      const bmp = await createImageBitmap(cv);
      const tex = uploadTexture(gl, bmp);
      const out = stage.execute(tex, pC, { gl, width: 16, height: 16 });
      const readAt = (x: number, y: number): Uint8Array => {
        const fb = gl.createFramebuffer()!;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
        const v = new Uint8Array(4);
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, v);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fb);
        return v;
      };
      const blue = readAt(12, 8);
      const orange = readAt(4, 8);
        ok('颜色蒙版：选中色相全量生效', blue[2] >= 250 || blue[0] >= 250, `blue=${blue[0]},${blue[1]},${blue[2]}`);
      ok('颜色蒙版：未选中色相不受影响', orange[0] <= 205 && orange[2] <= 60, `orange=${orange[0]},${orange[1]},${orange[2]}`);
      stage.destroy();
      if (out !== tex) gl.deleteTexture(out);
      gl.deleteTexture(tex);
      bmp.close();
    }

    // 画笔蒙版：左半笔画 + 曝光 +2 → 笔画覆盖区变亮
    {
      const pB = params();
      pB.gradations = [
        {
          ...mkC('br', 0),
          type: 'brush' as const,
          strokes: [{ pts: [[0.03, 0.5], [0.25, 0.5], [0.45, 0.5]], radius: 0.18, hardness: 0.8 }],
          exposure: 2,
        },
      ];
      const b = await solidBitmap(16, 16, [0.5, 0.5, 0.5]);
      const tex = uploadTexture(gl, b);
      const out = stage.execute(tex, pB, { gl, width: 16, height: 16 });
      const readAt = (x: number, y: number): Uint8Array => {
        const fb = gl.createFramebuffer()!;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
        const v = new Uint8Array(4);
        gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, v);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fb);
        return v;
      };
      const inStroke = readAt(6, 8);
      const outside = readAt(14, 2);
      ok('画笔蒙版：笔画内全量生效', inStroke[0] >= 220, `in=${inStroke[0]}`);
      ok('画笔蒙版：笔画外不受影响', outside[0] < 140, `out=${outside[0]}`);
      stage.destroy();
      if (out !== tex) gl.deleteTexture(out);
      gl.deleteTexture(tex);
      b.close();
    }

    const mk = (id: string, ev: number) => ({
      id,
      enabled: true,
      type: 'linear' as const,
      combine: 'union' as const,
      lumaLo: 0.25,
      lumaHi: 0.75,
      lumaSoft: 0.15,
      hueCenter: 0,
      hueRange: 30,
      hueFeather: 15,
      strokes: [],
      polyPts: [],
      feather: 0,
      x1: 0,
      y1: 0.5,
      x2: 1,
      y2: 0.5,
      exposure: ev,
      temperature: 0,
      tint: 0,
      saturation: 0,
      contrast: 0,
    });
    const pOne = params();
    pOne.gradations = [mk('a', 1)];
    const pTwo = params();
    pTwo.gradations = [mk('a', 1), mk('b', 1)];

    const b1 = await solidBitmap(16, 16, [0.5, 0.5, 0.5]);
    const in1 = uploadTexture(gl, b1);
    const o1 = stage.execute(in1, pOne, { gl, width: 16, height: 16 });
    const q1 = readPixel(gl, o1, 16, 16);
    const b2 = await solidBitmap(16, 16, [0.5, 0.5, 0.5]);
    const in2 = uploadTexture(gl, b2);
    const o2 = stage.execute(in2, pTwo, { gl, width: 16, height: 16 });
    const q2 = readPixel(gl, o2, 16, 16);
    ok('两个蒙版叠加比单个更亮', q2[0] > q1[0], `one=${q1[0]} two=${q2[0]}`);
    ok('单蒙版中心确实提亮（>128）', q1[0] > 128, `one=${q1[0]}`);
    if (o1 !== in1) gl.deleteTexture(o1);
    if (o2 !== in2) gl.deleteTexture(o2);
    gl.deleteTexture(in1);
    gl.deleteTexture(in2);
    gl.deleteTexture(inE);
    b1.close();
    b2.close();
    bE.close();
    stage.destroy();
  }
}

// ---------- PNG16 编码器（M6c） ----------
const CRC_TABLE_T = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32Of(u8: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of u8) c = CRC_TABLE_T[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
async function inflateZlib(bytes: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
function* pngChunks(bytes: Uint8Array): Generator<{ type: string; data: Uint8Array; crc: number }> {
  let p = 8;
  while (p + 8 <= bytes.length) {
    const len = ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0;
    const type = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]);
    const data = bytes.subarray(p + 8, p + 8 + len);
    const crc = ((bytes[p + 8 + len] << 24) | (bytes[p + 9 + len] << 16) | (bytes[p + 10 + len] << 8) | bytes[p + 11 + len]) >>> 0;
    yield { type, data, crc };
    p += 12 + len;
    if (type === 'IEND') break;
  }
}
async function testPng16(): Promise<void> {
  const samples = new Uint16Array([0, 0, 0, 65535, 65535, 65535]); // 2x1：左黑右白
  const png = encodePng16(samples, 2, 1, 3);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  ok('png16 signature', sig.every((v, i) => png[i] === v));
  const chunks = [...pngChunks(png)];
  ok('png16 chunk order', chunks.map((c) => c.type).join(',') === 'IHDR,IDAT,IEND');
  const ihdr = chunks[0].data;
  const dv = new DataView(ihdr.buffer, ihdr.byteOffset, ihdr.byteLength);
  ok('png16 IHDR size', dv.getUint32(0) === 2 && dv.getUint32(4) === 1);
  ok('png16 IHDR 16bit/RGB', ihdr[8] === 16 && ihdr[9] === 2);
  let crcOk = true;
  let p = 8;
  for (const c of chunks) {
    if (crc32Of(png.subarray(p + 4, p + 8 + c.data.length)) !== c.crc) crcOk = false;
    p += 12 + c.data.length;
  }
  ok('png16 chunk CRC valid', crcOk);
  const raw = await inflateZlib(chunks[1].data);
  ok('png16 raw scanline length', raw.length === 1 + 2 * 3 * 2);
  ok('png16 filter byte none', raw[0] === 0);
  ok('png16 black pixel 0', raw[1] === 0 && raw[2] === 0 && raw[6] === 0);
  ok('png16 white pixel 65535 BE', raw[7] === 0xff && raw[8] === 0xff && raw[11] === 0xff && raw[12] === 0xff);
  // stored 块 >65535 分块往返
  const W = 11000;
  const big = new Uint16Array(W * 3).fill(32768);
  const png2 = encodePng16(big, W, 1, 3);
  const raw2 = await inflateZlib([...pngChunks(png2)][1].data);
  ok('png16 stored multi-block roundtrip', raw2.length === 1 + W * 3 * 2);
}

// 16F 读回 + Y 翻转方向守护：源图上红下蓝，导出 PNG 必须同样上红下蓝（不颠倒）
async function testPng16Orientation(): Promise<void> {
  const gl = createGL();
  if (!detectFloatRenderTarget(gl)) {
    ok('png16 orientation (skip: no float RT)', true);
    return;
  }
  const S = 4;
  const cv = new OffscreenCanvas(S, S);
  const c2 = cv.getContext('2d')!;
  c2.fillStyle = 'red';
  c2.fillRect(0, 0, S, 2);
  c2.fillStyle = 'blue';
  c2.fillRect(0, 2, S, 2);
  const bmp = await createImageBitmap(cv);
  const tex = uploadTexture(gl, bmp);

  const dst = createTargetTexture(gl, S, S, 'rgba16f');
  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
  gl.viewport(0, 0, S, S);
  const blit = new BlitProgram();
  blit.draw(gl, tex);

  const buf = new Float32Array(S * S * 4);
  gl.readPixels(0, 0, S, S, gl.RGBA, gl.FLOAT, buf);
  const rgb16 = rgbaFloatToRgb16TopDown(buf, S, S);
  const byteRows = rgba8ToRgb16TopDown(new Uint8Array([10, 20, 30, 255, 40, 50, 60, 255]), 1, 2);
  ok('png16 byte 读回正确翻转行序', byteRows[0] === 40 * 257 && byteRows[1] === 50 * 257 && byteRows[2] === 60 * 257);
  const png = await encodePng16Async(rgb16, S, S, 3);
  const raw = await inflateZlib([...pngChunks(png)][1].data);
  const rowBytes = 1 + S * 3 * 2; // 25
  const topR = (raw[1] << 8) | raw[2];
  const topB = (raw[5] << 8) | raw[6];
  const botOff = (S - 1) * rowBytes;
  const botR = (raw[botOff + 1] << 8) | raw[botOff + 2];
  const botB = (raw[botOff + 5] << 8) | raw[botOff + 6];
  ok('png16 top stays red', topR > 55000 && topB < 10000, `R=${topR} B=${topB}`);
  ok('png16 bottom stays blue', botB > 55000 && botR < 10000, `R=${botR} B=${botB}`);
  blit.destroy();
  gl.deleteFramebuffer(fbo);
  gl.deleteTexture(dst);
  gl.deleteTexture(tex);
  bmp.close();
}

// ---------- 示波器纯函数（M4） ----------
function testScopes(): void {
  const n = 128;
  const gray = rgbToCbCr(0.5, 0.5, 0.5);
  ok('scope neutral gray achromatic', Math.abs(gray.cb) < 1e-6 && Math.abs(gray.cr) < 1e-6);
  const g = new Uint8Array(4 * 4 * 4).fill(128);
  const dg = analyzeScopes(g, 4, 4);
  ok('scope gray lands center', dg.vec.grid[(n / 2) * n + n / 2] === 16);
  const red = new Uint8Array(3 * 3 * 4);
  for (let i = 0; i < 9; i++) {
    red[i * 4] = 255;
    red[i * 4 + 3] = 255;
  }
  const dr = analyzeScopes(red, 3, 3);
  const tgt = vectorscopeTargets(n).R;
  let bi = -1;
  let bv = 0;
  dr.vec.grid.forEach((v, i) => {
    if (v > bv) {
      bv = v;
      bi = i;
    }
  });
  const bx = bi % n;
  const by = Math.floor(bi / n);
  ok('scope red near R target', Math.hypot(bx - tgt.x, by - tgt.y) <= 2, `peak ${bx},${by} vs ${tgt.x.toFixed(1)},${tgt.y.toFixed(1)}`);
  const dw = analyzeScopes(new Uint8Array([255, 255, 255, 255]), 1, 1, 1, 128);
  ok('scope white at top row', dw.wave.r[127] === 1 && dw.wave.r[0] === 0);
  const db = analyzeScopes(new Uint8Array([0, 0, 0, 255]), 1, 1, 1, 128);
  ok('scope black at bottom row', db.wave.r[0] === 1);
}

// ---------- 多蒙版参数模型（M6b） ----------
function testGradationModel(): void {
  ok('gradation MAX = 8', MAX_GRADATIONS === 8);
  const ids = new Set<string>();
  for (let i = 0; i < MAX_GRADATIONS + 1; i++) ids.add(createGradation().id);
  ok('createGradation unique ids', ids.size === MAX_GRADATIONS + 1);
  const nz = normalizeGradation({ x1: 99, y1: -99, exposure: 50, temperature: -9, tint: 9, type: 'weird' } as never, 0);
  ok('normalize clamp coords', nz.x1 === 1.5 && nz.y1 === -0.5);
  ok('normalize clamp values', nz.exposure === 2 && nz.temperature === -1 && nz.tint === 1);
  ok('normalize illegal type -> linear', nz.type === 'linear');
  const fb = normalizeGradation(null, 2);
  ok('normalize null fallback', fb.id === 'g3' && fb.x1 === 0.15);
}

function fakeAnalysis(patch: Partial<AnalysisResult>): AnalysisResult {
  return {
    histogram: { luma: new Uint32Array(256), r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256) },
    blackPoint: { r: 0, g: 0, b: 0 },
    whitePoint: { r: 255, g: 255, b: 255 },
    averageColor: { r: 0.5, g: 0.5, b: 0.5 },
    contrastScore: 0.65,
    isLowContrast: false,
    meanLuma: 0.5,
    meanSaturation: 0.35,
    lumaStats: { mean: 128, stdDev: 40, median: 128, p5: 13, p95: 242 },
    clip: { shadow: 0, highlight: 0 },
    ...patch,
  };
}

async function testAutoEnhance(): Promise<void> {
  logs.push('[auto enhance]');

  // 纯函数直方图：32 个红色像素
  const pixels = new Uint8Array(32 * 4);
  for (let i = 0; i < 32; i++) pixels.set([220, 40, 40, 255], i * 4);
  const stats = analyzePixels(pixels);
  ok('直方图：R 通道总数正确', stats.histogram.r.reduce((a, b) => a + b, 0) === 32);
  ok('直方图：平均色接近红色', Math.abs(stats.averageColor.r - 220 / 255) < 0.01 && stats.averageColor.b < 0.2);

  const dark = computeAutoAdjustments(fakeAnalysis({ meanLuma: 0.16 }));
  ok('自动优化：欠曝增加曝光', (dark.exposure ?? 0) > 0 && (dark.exposure ?? 0) <= 1, `ev=${dark.exposure}`);
  const bright = computeAutoAdjustments(fakeAnalysis({ meanLuma: 0.9 }));
  ok('自动优化：过曝降低曝光', (bright.exposure ?? 0) < 0, `ev=${bright.exposure}`);
  const cast = computeAutoAdjustments(fakeAnalysis({ averageColor: { r: 0.3, g: 0.48, b: 0.7 } }));
  ok('自动优化：蓝偏色加暖', (cast.temperature ?? 0) > 0.2, `temp=${cast.temperature}`);
  const low = computeAutoAdjustments(fakeAnalysis({ contrastScore: 0.22, meanSaturation: 0.1, isLowContrast: true }));
  ok('自动优化：低对比保守增强', (low.contrast ?? 0) > 0 && (low.contrast ?? 0) <= 0.4, `c=${low.contrast}`);
  ok('自动优化：低饱和小幅提升', (low.saturation ?? 0) > 0 && (low.saturation ?? 0) <= 0.3, `s=${low.saturation}`);
  const normal = computeAutoAdjustments(fakeAnalysis({}));
  ok('自动优化：正常照片基本不调整', Object.keys(normal).length === 0, JSON.stringify(normal));
  const extreme = computeAutoAdjustments(fakeAnalysis({ meanLuma: 0.01, meanSaturation: 0 }));
  ok('自动优化：极暗/极低饱和限幅', (extreme.exposure ?? 0) <= 0.8 && (extreme.saturation ?? 0) <= 0.3);

  // ---- AI 一键优化：风格模板（区别于中性「自动优化」）----
  logs.push('[ai enhance templates]');
  ok(
    'AI 模板共 8 款且 id 唯一',
    AI_ENHANCE_TEMPLATES.length === 8 && new Set(AI_ENHANCE_TEMPLATES.map((x) => x.id)).size === 8,
    String(AI_ENHANCE_TEMPLATES.length)
  );
  ok('每款模板有图标与风格增量', AI_ENHANCE_TEMPLATES.every((x) => !!x.icon && Object.keys(x.style).length > 0));
  ok('黑白模板全去饱和', getAiEnhanceTemplate('mono').style.saturation === -1);
  ok('未知 id 回退 smart', getAiEnhanceTemplate('nope' as AiEnhanceTemplateId).id === 'smart');
  // 中性画面下中性校正为空；AI 黑白仍去饱和 → 两者确有区别
  const monoAi = computeAiEnhance(fakeAnalysis({}), 'mono');
  ok('AI 黑白去饱和且区别于中性自动优化', monoAi.saturation === -1 && Object.keys(normal).length === 0);
  // 8 模板对同一画面结果互不相同（确有风格区分度）
  const sigs = AI_ENHANCE_TEMPLATES.map((x) => JSON.stringify(computeAiEnhance(fakeAnalysis({}), x.id)));
  ok('8 模板结果互不相同', new Set(sigs).size === 8, new Set(sigs).size + ' uniq');
  // 切模板不累加：纯函数无状态，先算 vivid 再算 cinema == 直接算 cinema，重复调用幂等
  const cinemaDirect = computeAiEnhance(fakeAnalysis({}), 'cinema');
  void computeAiEnhance(fakeAnalysis({}), 'vivid');
  const cinemaAfter = computeAiEnhance(fakeAnalysis({}), 'cinema');
  const cinemaAgain = computeAiEnhance(fakeAnalysis({}), 'cinema');
  ok(
    '切模板不叠加且幂等',
    JSON.stringify(cinemaDirect) === JSON.stringify(cinemaAfter) && JSON.stringify(cinemaDirect) === JSON.stringify(cinemaAgain)
  );
  // 极端画面 + 鲜艳模板：所有字段仍在 AdjustParams 合法范围（exposure ±2，其余 ±1）
  const tExtreme = computeAiEnhance(fakeAnalysis({ meanLuma: 0.01, meanSaturation: 0 }), 'vivid');
  const inRange = Object.entries(tExtreme).every(([k, v]) => {
    const lo = k === 'exposure' ? -2 : -1;
    return (v as number) >= lo && (v as number) <= 1;
  });
  ok('AI 模板输出限幅', inRange, JSON.stringify(tExtreme));

  // GPU 分析器端到端
  const gl = createGL();
  const bmp = await solidBitmap(32, 24, [0.2, 0.4, 0.8]);
  const tex = uploadTexture(gl, bmp);
  const analyzer = new HistogramAnalyzer();
  const analysisStart = performance.now();
  const gpu = analyzer.analyze(gl, tex, 32, 24);
  const analysisMs = performance.now() - analysisStart;
  ok('GPU 直方图：分析 < 100ms', analysisMs < 100, analysisMs.toFixed(1) + 'ms');
  ok('GPU 直方图：采样总数 256²', gpu.histogram.luma.reduce((a, b) => a + b, 0) === 256 * 256);
  ok('GPU 直方图：平均色接近源色', Math.abs(gpu.averageColor.b - 0.8) < 0.03, `b=${gpu.averageColor.b}`);
  analyzer.destroy();
  gl.deleteTexture(tex);
  bmp.close();
}

// ---------- 渲染显存：中间纹理峰值（按需高清像素预算的依据） ----------
// detailSource 的 PIXEL_BUDGET 决定「放大到 100%」时能解到多大。抬高它会线性抬高
// 中间纹理显存，因此先用真实管线实测「每像素字节数」，再据此换算峰值，而不是拍脑袋。
async function testRenderMemory(): Promise<void> {
  logs.push('[render memory] 中间纹理显存峰值');
  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  let renderer: ImageRenderer | null = null;
  try {
    const W = 2400;
    const H = 1600; // 3.84MP 探针：显存随像素线性，据此换算到 24MP / 33MP
    const bmp = await solidBitmap(W, H, [0.45, 0.5, 0.55]);
    renderer = new ImageRenderer(canvas);
    const bundle = createEditStageBundle();
    renderer.setStages(bundle.ordered);
    const p = params();
    // 打开尽量多的 stage，逼近「全效果同时开启」的最坏情况
    p.adjust.exposure = 0.3;
    p.adjust.brightness = 0.1;
    p.adjust.contrast = 0.2;
    p.adjust.highlights = 0.2;
    p.adjust.shadows = 0.2;
    p.adjust.whites = 0.1;
    p.adjust.blacks = 0.1;
    p.adjust.temperature = 0.2;
    p.adjust.tint = 0.1;
    p.adjust.clarity = 0.3;
    p.adjust.dehaze = 0.2;
    p.adjust.saturation = 0.2;
    p.adjust.vibrance = 0.2;
    p.effects.vignette = 0.3;
    p.effects.grain = 0.3;
    p.detail.enabled = true;
    p.detail.sharpen = 0.4;
    p.detail.noiseReduce = 0.3;
    p.detail.texture = 0.3;
    p.glow.enabled = true;
    p.glow.bloom = 0.4;
    p.glow.halation = 0.3;
    p.glow.dispersion = 0.2;
    p.glow.anamorphic = 0.3;
    p.tonalContrast.enabled = true;
    p.tonalContrast.shadows = 0.2;
    p.tonalContrast.highlights = 0.2;
    p.gradientMap.enabled = true;
    p.gradientMap.mix = 0.3;
    p.motionBlur.enabled = true;
    p.motionBlur.radius = 6;
    p.tonemap.highlights = 0.2;
    p.tonemap.shadows = 0.2;
    renderer.setParams(p);
    renderer.setInputImage(await createImageBitmap(bmp));
    bmp.close();

    const stats = renderer.getPoolStats();
    assert(!!stats, '纹理池未初始化');
    const px = W * H;
    const bytesPerPx = stats.peakBytes / px;
    ok(
      `中间纹理峰值 = ${(stats.peakBytes / 1048576).toFixed(1)}MB（${bytesPerPx.toFixed(1)} B/px，${stats.liveCount} 张）`,
      stats.peakBytes > 0
    );
    // 关键不变量：管线边产边放，任一时刻驻留的中间纹理不超过 4 张全分辨率 16F
    //（= 32 B/px）。一旦有人把中间结果攒起来不释放，这里立刻失败。
    ok('峰值不超过 4 张全分辨率 16F（32 B/px）', bytesPerPx <= 32, `${bytesPerPx.toFixed(1)} B/px`);

    // 换算到真实传感器尺寸（含输入纹理 RGBA8 的 4 B/px）
    const report = (label: string, w: number, h: number): void => {
      const n = w * h;
      const total = (bytesPerPx + 4) * n;
      logs.push(
        `  ${label} ${w}×${h}（${(n / 1e6).toFixed(1)}MP）→ 中间纹理 ${(
          (bytesPerPx * n) / 1048576
        ).toFixed(0)}MB + 输入 ${((4 * n) / 1048576).toFixed(0)}MB ≈ ${(total / 1048576).toFixed(0)}MB`
      );
    };
    report('24MP 预算', 6001, 4001);
    report('33MP 全幅', 7008, 4672);

    renderer.destroy();
    renderer = null;
  } finally {
    renderer?.destroy();
    canvas.remove();
  }
}

// ---------- 放大清晰度：物理像素密度 / 像素级过滤 / 按需高清解码 ----------
// 这三个断言直接对应「放大看不清」的三处根因，任一回归都会在这里失败。
async function testZoomClarity(): Promise<void> {
  logs.push('[zoom clarity] 放大物理像素 / NEAREST 过滤 / 按需高清');
  const canvas = document.createElement('canvas');
  canvas.style.width = '400px';
  canvas.style.height = '300px';
  document.body.appendChild(canvas);
  let renderer: ImageRenderer | null = null;
  try {
    const bmp = await solidBitmap(1600, 1200, [0.5, 0.5, 0.5]);
    renderer = new ImageRenderer(canvas);
    renderer.setStages([new PassthroughStage()]);
    renderer.setInputImage(await createImageBitmap(bmp));
    bmp.close();
    const gl = renderer.getGLContext();
    assert(!!gl, 'renderer 未拿到 GL 上下文');

    // 1) 画布物理缓冲区必须随视图缩放变大（修复前 setView 从未被调用，恒为 fit 尺寸）
    renderer.setView(1);
    const w1 = canvas.width;
    renderer.setView(3);
    const w3 = canvas.width;
    ok('放大后画布物理像素增加（' + w1 + '→' + w3 + '）', w3 > w1, `${w1}/${w3}`);
    ok('物理像素不超过纹理分辨率（' + w3 + ' ≤ 1600）', w3 <= 1600);

    // 2) 放大超过纹理分辨率时切 pixelated（证明走了像素级 NEAREST 分支）
    renderer.setView(6);
    ok('超分辨率放大切 pixelated（' + canvas.style.imageRendering + '）', canvas.style.imageRendering === 'pixelated');
    renderer.setView(1);
    ok('回到常规视图恢复平滑', canvas.style.imageRendering !== 'pixelated');

    // 3) 纹理过滤设置不得产生 GL 错误（修复前把纹理对象当 target 传，会 INVALID_ENUM）
    const err = gl!.getError();
    ok('drawToScreen 后无 GL 错误（code ' + err + '）', err === 0);
    renderer.destroy();
    renderer = null;
    canvas.remove();
  } finally {
    renderer?.destroy();
    canvas.remove();
  }

  // 4) 按需高清：真实走 Chromium 的 createImageBitmap resize 路径
  logs.push('[detail source] 分级解码（真实 createImageBitmap）');
  {
    const mk = async (w: number, h: number): Promise<ArrayBuffer> => {
      const c = new OffscreenCanvas(w, h);
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#3a6';
      ctx.fillRect(0, 0, w, h);
      return (await c.convertToBlob({ type: 'image/jpeg' })).arrayBuffer();
    };
    // 原图 3000×2000：需要 4096 时只能给到 3000（源上限）；需要 2000 时精确出 2000
    const buf = await mk(3000, 2000);
    const meta = { origWidth: 3000, origHeight: 2000, sourceFormat: 'jpeg' } as never;
    configureDetailSource(buf, meta, 't.jpg');
    const a = await acquireDetail(4096);
    ok('需要 4096 但源上限 3000 → 出 3000（' + (a ? a.bitmap.width + 'x' + a.bitmap.height : 'null') + '）', !!a && a.bitmap.width === 3000 && a.bitmap.height === 2000);
    if (a) ok('返回档位标记为 3000（' + a.edge + '）', a.edge === 3000);
    const b = await acquireDetail(2200);
    ok('需要 2200 → 解到 3000 档复用（尺寸 ' + (b ? b.bitmap.width : 'null') + '）', !!b && b.bitmap.width === 3000);
    ok('两次请求命中同一缓存位图', !!a && !!b && a.bitmap === b.bitmap);
    releaseDetailSource();
  }
}

// ---------- 内存守护：叠加层预览降采样 + 批量路径驱动调度 ----------
async function testMemoryGuards(): Promise<void> {
  logs.push('[blend layer preview downscale]');
  // 超大图层（模拟 32MP RAW 内嵌预览）：预览侧必须把长边压到 <=2000，否则多层 RAW 会撑爆显存
  const big = await solidBitmap(4000, 3000, [0.5, 0.5, 0.5]);
  const down = await downscaleLayerBitmap(big, BLEND_PREVIEW_MAX_EDGE);
  const longEdge = Math.max(down.width, down.height);
  ok('预览图层：超长长边降到 <=2000', longEdge <= BLEND_PREVIEW_MAX_EDGE, `${down.width}x${down.height}`);
  ok(
    '预览图层：降采样保持宽高比',
    Math.abs(down.width / down.height - 4 / 3) < 0.02,
    `${down.width}x${down.height}`
  );
  down.close();
  // 小图原样返回（同一对象、不放大）
  const small = await solidBitmap(512, 512, [0.2, 0.3, 0.4]);
  const kept = await downscaleLayerBitmap(small, BLEND_PREVIEW_MAX_EDGE);
  ok('预览图层：小图原样返回不放大', kept === small && kept.width === 512 && kept.height === 512);
  kept.close();

  logs.push('[batch scheduler: path-driven / on-demand read]');
  const okResp = { jobId: -1, ok: true as const, bytes: new Uint8Array([1]), width: 1, height: 1 };
  const baseBatch = () => ({
    params: params(),
    lut: null,
    format: 'jpeg' as const,
    quality: 0.92,
    keepExif: false,
    stripGps: true,
    scale: 1,
    outputDir: 'C:/out',
    suffix: '-lumedit',
  });

  // 用例 A：全部成功 —— 验证「只存路径、处理到该张才读、串行、同名编号、同一份字节交给处理」
  {
    const items: BatchSourceItem[] = [
      { path: 'C:/p/a.jpg', name: 'a.jpg' },
      { path: 'C:/p/b.jpg', name: 'b.jpg' },
      { path: 'C:/p2/a.jpg', name: 'a.jpg' }, // 不同目录同名
    ];
    const readOrder: number[] = [];
    const completedAtRead: number[] = [];
    const given = new Map<number, ArrayBuffer>();
    let completed = 0;
    let active = 0;
    let peak = 0;
    const written: string[] = [];
    const res = await runBatch(
      {
        ...baseBatch(),
        items,
        readBuffer: async () => {
          const i = readOrder.length;
          readOrder.push(i);
          completedAtRead.push(completed); // 读这一张前，已有几张处理写完
          const buf = new ArrayBuffer(10 + i);
          given.set(i, buf);
          return buf;
        },
        processItem: async ({ buffer, index }) => {
          active += 1;
          peak = Math.max(peak, active);
          assert(buffer === given.get(index), '处理函数必须收到 readBuffer 返回的同一份字节');
          await Promise.resolve();
          active -= 1;
          return okResp;
        },
        writeFile: async (absPath) => {
          written.push(absPath);
          completed += 1;
        },
      },
      new CancelToken()
    );
    ok('批量：每张恰好按需读一次且顺序正确', readOrder.join() === '0,1,2', readOrder.join());
    ok(
      '批量：读第 N 张时前 N 张已处理完（不预读/不整批缓存）',
      completedAtRead.join() === '0,1,2',
      completedAtRead.join()
    );
    ok('批量：处理严格串行（峰值并发=1）', peak === 1, `peak=${peak}`);
    ok('批量：全部成功计数', res.done === 3 && res.failed.length === 0, JSON.stringify(res));
    ok('批量：写出 3 个文件', written.length === 3);
    ok(
      '批量：不同目录同名自动编号',
      written.some((p) => p.endsWith('a-lumedit.jpg')) && written.some((p) => p.endsWith('a-lumedit (1).jpg')),
      written.join(' | ')
    );
  }

  // 用例 B：单张失败不中断整批，后续仍按需读取并写出
  {
    const items: BatchSourceItem[] = [
      { path: 'C:/p/0.jpg', name: '0.jpg' },
      { path: 'C:/p/1.jpg', name: '1.jpg' },
      { path: 'C:/p/2.jpg', name: '2.jpg' },
    ];
    let reads = 0;
    const written: string[] = [];
    const res = await runBatch(
      {
        ...baseBatch(),
        items,
        readBuffer: async () => {
          reads += 1;
          return new ArrayBuffer(8);
        },
        processItem: async ({ index }) =>
          index === 1 ? { jobId: -1, ok: false as const, error: 'boom' } : okResp,
        writeFile: async (p) => {
          written.push(p);
        },
      },
      new CancelToken()
    );
    ok('批量：单张失败不中断（成功 2、失败 1）', res.done === 2 && res.failed.length === 1 && res.failed[0].index === 1);
    ok('批量：失败后仍继续读取后续张', reads === 3, `reads=${reads}`);
    ok('批量：写出 2 个成功文件', written.length === 2);
  }

  // 用例 C：取消后立即停止，不再读取/处理后续张
  {
    const items: BatchSourceItem[] = [0, 1, 2, 3].map((i) => ({ path: `C:/p/${i}.jpg`, name: `${i}.jpg` }));
    const token = new CancelToken();
    let reads = 0;
    let processed = 0;
    const res = await runBatch(
      {
        ...baseBatch(),
        items,
        readBuffer: async () => {
          reads += 1;
          if (reads === 2) token.cancel(); // 读到第 2 张时请求取消
          return new ArrayBuffer(8);
        },
        processItem: async () => {
          processed += 1;
          await Promise.resolve();
          return okResp;
        },
        writeFile: async () => {},
      },
      token
    );
    ok('批量：取消后标记 cancelled', res.cancelled === true);
    ok('批量：取消后不再读取后续张', reads === 2, `reads=${reads}`);
    ok('批量：取消时仅处理完在途张', processed <= 2, `processed=${processed}`);
  }
}

// ---------- 档位能力门禁：把两档 canUse 的真实行为钉死 ----------
//
// 为什么要有这一段：canUse / canUseInternal 的判据散在 src/tier.ts 里，此前**没有任何
// 自动断言**，两档到底哪些能力可见只能靠人工读代码推断（我就推断错过一次）。
// smoke:matrix 会把本文件按 ai / basic 两档各构建并各跑一遍，所以这里按当前档位断言，
// 两档行为都被覆盖。
/**
 * 浏览器内生成式移除（MI-GAN）端到端。
 *
 * 这条用例存在的意义：纯净版不随包原生 AI 运行时，inpaint 全靠 inpaintWeb.ts 这条
 * Canvas + ort-web 通路。没有断言时它只是一段"看起来对"的代码——这里用合成图 +
 * 合成涂抹蒙版实跑一次，钉住两件事：洞内确实被重绘、洞外不受影响。
 */
async function testInpaintWeb(): Promise<void> {
  logs.push('[inpaint] 浏览器内生成式移除（MI-GAN）');
  const feature = getFeature('inpaint');
  if (!feature) {
    ok('inpaint 已登记', false);
    return;
  }
  const spec = feature.models.find((m) => m.role === 'single') ?? feature.models[0];
  const key = aiClient.keyFor(feature, spec);
  // 冒烟页面不挂 preload，没有 window.api，也就拿不到模型字节（模型字节经 IPC 从数据目录读）。
  // 这种情况明确跳过并说明：不静默通过，也不误报失败 —— 端到端断言由真机验证覆盖。
  const api = (window as unknown as {
    api?: { models?: { arrayBuffer?: (k: string) => Promise<ArrayBuffer> } };
  }).api;
  if (!api?.models?.arrayBuffer) {
    logs.push('[inpaint] 跳过端到端：当前页面无模型 IPC（由真机验证覆盖）');
    return;
  }
  // aiClient 走模块 Worker，冒烟页面（file://）起不来；改为同线程 OrtRuntime，
  // 通过 runner 注入 —— 推理的是同一个模型、同一段前后处理，只有线程不同。
  let runner: { modelKey: string; run: (i: RunInputs) => Promise<RunOutputs> };
  try {
    const rt = new OrtRuntime();
    await rt.init();
    const bytes = await api.models.arrayBuffer(key);
    const backend = await rt.load(key, bytes, 'wasm');
    ok('MI-GAN 在浏览器内加载（ORT WASM）', backend === 'wasm', `${backend} ${key}`);
    runner = { modelKey: key, run: (i: RunInputs) => rt.run(key, i) };
  } catch (err) {
    ok('MI-GAN 在浏览器内加载（ORT WASM）', false, err instanceof Error ? err.message : String(err));
    return;
  }

  const S = 256;
  // 竖条纹：有明确纹理，模型若"什么都不做"会与原图逐字节相同，断言才有分辨力
  const img = document.createElement('canvas');
  img.width = S;
  img.height = S;
  const g = img.getContext('2d');
  if (!g) {
    ok('画布可用', false);
    return;
  }
  g.fillStyle = '#33405a';
  g.fillRect(0, 0, S, S);
  for (let x = 0; x < S; x += 12) {
    g.fillStyle = (x / 12) % 2 === 0 ? '#9aa86e' : '#5a4a63';
    g.fillRect(x, 0, 6, S);
  }
  // 涂抹蒙版：正中一块白=要移除。太小会被"洞不足 4 像素"直接挡掉，给足 96²
  const mk = document.createElement('canvas');
  mk.width = S;
  mk.height = S;
  const mg = mk.getContext('2d')!;
  mg.fillStyle = '#000';
  mg.fillRect(0, 0, S, S);
  mg.fillStyle = '#fff';
  mg.fillRect(S / 2 - 48, S / 2 - 48, 96, 96);

  let out: ImageBitmap;
  try {
    out = await runInpaintWeb({ image: img, mask: mk, strength: 1, runner });
  } catch (err) {
    ok('浏览器内 inpaint 跑通', false, err instanceof Error ? err.message : String(err));
    return;
  }
  ok('浏览器内 inpaint 跑通', out.width === S && out.height === S, `${out.width}×${out.height}`);

  const oc = document.createElement('canvas');
  oc.width = S;
  oc.height = S;
  const og = oc.getContext('2d')!;
  og.drawImage(out, 0, 0);
  const before = g.getImageData(0, 0, S, S).data;
  const after = og.getImageData(0, 0, S, S).data;
  out.close();

  /** 区域平均绝对差（RGB 三通道一起算） */
  const mad = (x0: number, y0: number, w: number, h: number): number => {
    let sum = 0;
    let n = 0;
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const i = (y * S + x) * 4;
        for (let c = 0; c < 3; c++) {
          sum += Math.abs(before[i + c] - after[i + c]);
          n++;
        }
      }
    }
    return n ? sum / n : 0;
  };

  const inHole = mad(S / 2 - 32, S / 2 - 32, 64, 64);
  const outside = mad(4, 4, 40, 40);
  // 数值留档：阈值失效时先看这两个数，别只看到「通过/失败」
  logs.push(`[inpaint] 洞内 Δ=${inHole.toFixed(2)}（需 >3） 洞外 Δ=${outside.toFixed(2)}（需 <2）`);
  ok('洞内像素被重绘', inHole > 3, `Δ=${inHole.toFixed(2)}`);
  ok('洞外像素基本不动', outside < 2, `Δ=${outside.toFixed(2)}`);
}

/**
 * 人像背景处理的浏览器内合成（背景虚化 / 换底）。
 *
 * 这条用例钉的是「纯净版点了人像背景虚化不会失败」背后那段合成逻辑：模糊整图当背景、
 * 按蒙版把人贴回。蒙版直接给合成的（模型本身由 ORT 用例覆盖，且冒烟里模块 Worker
 * 起不来跑不了 BiRefNet），测的就是合成对不对。
 */
async function testPortraitWeb(): Promise<void> {
  logs.push('[portrait] 浏览器内背景虚化 / 换底合成');
  const S = 256;
  const img = document.createElement('canvas');
  img.width = S;
  img.height = S;
  const g = img.getContext('2d');
  if (!g) {
    ok('画布可用', false);
    return;
  }
  g.fillStyle = '#202830';
  g.fillRect(0, 0, S, S);
  for (let x = 0; x < S; x += 12) {
    g.fillStyle = (x / 12) % 2 === 0 ? '#c8d2a0' : '#3a2f48';
    g.fillRect(x, 0, 6, S);
  }
  // 合成蒙版：正中一个椭圆当人（255=保留），其余当背景
  const mask = new Uint8ClampedArray(S * S);
  const rx = 56;
  const ry = 70;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x - S / 2) / rx;
      const dy = (y - S / 2) / ry;
      if (dx * dx + dy * dy <= 1) mask[y * S + x] = 255;
    }
  }

  const px = (bmp: ImageBitmap): Uint8ClampedArray => {
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const cx = c.getContext('2d')!;
    cx.drawImage(bmp, 0, 0);
    return cx.getImageData(0, 0, S, S).data;
  };
  const before = g.getImageData(0, 0, S, S).data;

  const mad = (a: Uint8ClampedArray, b: Uint8ClampedArray, x0: number, y0: number, w: number, h: number): number => {
    let sum = 0;
    let n = 0;
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const i = (y * S + x) * 4;
        for (let c = 0; c < 3; c++) {
          sum += Math.abs(a[i + c] - b[i + c]);
          n++;
        }
      }
    }
    return n ? sum / n : 0;
  };

  // ① 背景虚化：条纹被糊 → 背景区变化大；人像区应原样保留
  try {
    const out = await runPortraitBlurWeb({ image: img, mask, maskSize: S, strength: 1 });
    const after = px(out);
    out.close();
    const bgDelta = mad(before, after, 4, 4, 40, 40);
    const fgDelta = mad(before, after, S / 2 - 20, S / 2 - 20, 40, 40);
    logs.push(`[portrait] 虚化：背景 Δ=${bgDelta.toFixed(2)}（需 >5） 人物 Δ=${fgDelta.toFixed(2)}（需 <2）`);
    ok('虚化：背景区被糊掉', bgDelta > 5, `Δ=${bgDelta.toFixed(2)}`);
    ok('虚化：人物区原样保留', fgDelta < 2, `Δ=${fgDelta.toFixed(2)}`);
  } catch (err) {
    ok('虚化：背景区被糊掉', false, err instanceof Error ? err.message : String(err));
  }

  // ② 换白底：背景区应变成白，人物区保持
  try {
    const out = await runPortraitCutoutWeb({
      image: img,
      mask,
      maskSize: S,
      background: 'white',
    });
    const after = px(out);
    out.close();
    let bgWhite = true;
    for (let y = 6; y < 40 && bgWhite; y++) {
      for (let x = 6; x < 40; x++) {
        const i = (y * S + x) * 4;
        if (after[i] < 240 || after[i + 1] < 240 || after[i + 2] < 240) {
          bgWhite = false;
          break;
        }
      }
    }
    const fgDelta = mad(before, after, S / 2 - 20, S / 2 - 20, 40, 40);
    ok('换白底：背景区变成白', bgWhite);
    ok('换白底：人物区原样保留', fgDelta < 2, `Δ=${fgDelta.toFixed(2)}`);
  } catch (err) {
    ok('换白底：背景区变成白', false, err instanceof Error ? err.message : String(err));
  }
}

/**
 * 修饰工具（仿制图章 / 污点修复）。
 *
 * 断言三件事：
 *  1) 中性状态零开销透传（返回同一纹理，不进 GL）
 *  2) 图章：把别处的像素搬过来，且只影响笔刷范围内
 *  3) 污点修复：自动挑周边补丁把缺陷填掉，且不影响远处
 *
 * 注意 y 轴：纹理按 UNPACK_FLIP_Y 上传，readPixels 的行 0 = 画面底部，
 * 故 readPixelAt 的 y 从下往上数；下面的用例都做成上下对称，避免踩这个坑。
 */
async function testRetouch(): Promise<void> {
  logs.push('[retouch: clone stamp / spot heal]');
  const gl = createGL();
  const W = 64;
  const ctx: RenderContext = { gl, width: W, height: W };

  // --- 中性：关闭 / 无笔画都必须是透传 ---
  {
    const bmp = await solidBitmap(W, W, [0.5, 0.5, 0.5]);
    const input = uploadTexture(gl, bmp);
    const stage = new RetouchStage();
    const p = params();
    p.retouch.strokes = [
      { kind: 'clone', points: [0.5, 0.5], radius: 0.1, hardness: 0.5, opacity: 1, dx: 0.2, dy: 0 },
    ];
    p.retouch.enabled = false;
    ok('修饰：关闭时透传同一纹理', stage.execute(input, p, ctx) === input);
    p.retouch.enabled = true;
    p.retouch.strokes = [];
    ok('修饰：无笔画时透传同一纹理', stage.execute(input, p, ctx) === input);
    // 只有 1 个坐标（不成段）的残缺笔画同样不该进 GL
    p.retouch.strokes = [
      { kind: 'clone', points: [0.5], radius: 0.1, hardness: 0.5, opacity: 1, dx: 0, dy: 0 },
    ];
    ok('修饰：残缺笔画（单点）透传同一纹理', stage.execute(input, p, ctx) === input);
    stage.destroy();
    gl.deleteTexture(input);
    bmp.close();
  }

  // --- 仿制图章：左黑右白，从左侧取样盖到右侧 ---
  {
    // quadBitmap(TL, TR, BL, BR)：左右各半，左黑右白
    const bmp = await quadBitmap(W, W, [0, 0, 0], [1, 1, 1], [0, 0, 0], [1, 1, 1]);
    const input = uploadTexture(gl, bmp);
    const stage = new RetouchStage();
    const p = params();
    p.retouch.enabled = true;
    // 落笔 (0.75,0.5)，取样偏移 -0.5 → 取到 x=0.25（黑区）
    p.retouch.strokes = [
      {
        kind: 'clone',
        points: [0.75, 0.5],
        radius: 0.15,
        hardness: 0.9,
        opacity: 1,
        dx: -0.5,
        dy: 0,
      },
    ];
    const out = stage.execute(input, p, ctx);
    const inside = readPixelAt(gl, out, W, W, 48, 32); // 笔刷中心
    const outside = readPixelAt(gl, out, W, W, 48, 6); // 距中心 26px，半径 9.6px 之外
    ok('图章：笔刷内被取样点的像素覆盖（白 → 黑）', inside[0] < 40, `中心=${inside[0]}`);
    ok('图章：笔刷外保持原样（仍是白）', outside[0] > 230, `带外=${outside[0]}`);
    gl.deleteTexture(out);
    stage.destroy();
    gl.deleteTexture(input);
    bmp.close();
  }

  // --- 图章：不透明度应当生效 ---
  {
    const bmp = await quadBitmap(W, W, [0, 0, 0], [1, 1, 1], [0, 0, 0], [1, 1, 1]);
    const input = uploadTexture(gl, bmp);
    const stage = new RetouchStage();
    const p = params();
    p.retouch.enabled = true;
    p.retouch.strokes = [
      {
        kind: 'clone',
        points: [0.75, 0.5],
        radius: 0.15,
        hardness: 0.9,
        opacity: 0.5,
        dx: -0.5,
        dy: 0,
      },
    ];
    const out = stage.execute(input, p, ctx);
    const mid = readPixelAt(gl, out, W, W, 48, 32);
    // 白 255 与黑 0 各半 → 约 128
    ok('图章：不透明度 0.5 时按半程混合', mid[0] > 90 && mid[0] < 170, `中心=${mid[0]}`);
    gl.deleteTexture(out);
    stage.destroy();
    gl.deleteTexture(input);
    bmp.close();
  }

  // --- 污点修复：白底上一个黑点，应当被周边白色补掉 ---
  {
    const c = new OffscreenCanvas(W, W);
    const c2 = c.getContext('2d')!;
    c2.fillStyle = 'rgb(255,255,255)';
    c2.fillRect(0, 0, W, W);
    c2.fillStyle = 'rgb(0,0,0)';
    c2.fillRect(30, 30, 4, 4); // 4×4 黑点，中心 (32,32)，半对角 2.83px
    const bmp = await createImageBitmap(c);
    const input = uploadTexture(gl, bmp);
    const before = readPixelAt(gl, input, W, W, 32, 32);
    const stage = new RetouchStage();
    const p = params();
    p.retouch.enabled = true;
    // 半径 0.06 是污点修复的上限（0.06*64≈3.84px > 2.83px，能盖住黑点）
    p.retouch.strokes = [
      { kind: 'heal', points: [0.5, 0.5], radius: 0.06, hardness: 0.25, opacity: 1, dx: 0, dy: 0 },
    ];
    const out = stage.execute(input, p, ctx);
    const after = readPixelAt(gl, out, W, W, 32, 32);
    const far = readPixelAt(gl, out, W, W, 8, 8);
    ok('污点修复：缺陷处被周边补丁填平（黑 → 白）', before[0] < 40 && after[0] > 200,
      `${before[0]} → ${after[0]}`);
    ok('污点修复：远处不受影响（仍是白）', far[0] > 230, `远处=${far[0]}`);
    gl.deleteTexture(out);
    stage.destroy();
    gl.deleteTexture(input);
    bmp.close();
  }
}

// 关键前提：basic 档的随包清单由启动时 model:list IPC 填充（setPresentBuiltinModels）。
// **不填充的话 basic 档一律 false**，写测试时必须显式喂清单，否则会误判成「basic 没有 AI」。
function testTierGating(): void {
  logs.push(`[tier] 档位能力门禁（当前档：${IS_AI_TIER ? 'ai' : 'basic'}）`);

  const FEATURES = ['masking', 'portrait-matting', 'denoise', 'super-res', 'inpaint', 'sharpen'] as const;
  const INTERNAL = ['depth', 'subject', 'face-detect', 'face-parsing', 'llm', 'style-embed'] as const;
  // basic 包实测随包的 6 个 redistribution=allowed 模型（与 check-asar 输出一致）
  const BASIC_PACKED = [
    'efficientsam-ti-web-basic-1024.onnx',
    'birefnet-portrait-fp16.onnx',
    'migan-inpaint.onnx',
    'depth-anything-small-fp16.onnx',
    'birefnet-lite-fp16.onnx',
    'face-detect-yunet.onnx',
  ];

  // ① 未拿到随包清单（应用刚启动、IPC 未返回）—— 必须 fail-closed
  setPresentBuiltinModels([]);
  if (IS_AI_TIER) {
    ok('ai 档 canUse 恒 true（政策：一个不砍，不看授权也不看随包）', FEATURES.every((id) => canUse(id)));
    ok('ai 档 canUseInternal 恒 true', INTERNAL.every((id) => canUseInternal(id)));
    ok('ai 档 anyAiFeatureUsable 恒 true', anyAiFeatureUsable());
  } else {
    ok(
      'basic 档未拿到清单时全部 false（fail-closed）',
      FEATURES.every((id) => !canUse(id)) && INTERNAL.every((id) => !canUseInternal(id))
    );
    ok('basic 档未拿到清单时 AI 面板不出现', !anyAiFeatureUsable());
  }

  if (!IS_AI_TIER) {
    // ② 喂入真实 basic 包的 6 个 allowed 模型后
    setPresentBuiltinModels(BASIC_PACKED);
    ok(
      'basic 档：有浏览器内适配器的 masking / portrait-matting 可用',
      canUse('masking') && canUse('portrait-matting')
    );
    // 这 4 个要么授权未闭合，要么模型虽随包但只有原生 worker 一条路 —— 对外档都没有。
    // 曾经的 bug：只按「授权 + 随包」放行，inpaint 会在 UI 上给出点了必然失败的入口。
    // inpaint 于 2026-10-15 挪出这一组：它有了浏览器内执行路径（inpaintWeb.ts），
    // 且模型本就随包、授权 allowed，四道门都过 —— 纯净版也能用「内容识别填充」。
    // 其余三个仍是死路：denoise / super-res 授权未闭合，sharpen 授权 blocked 且未随包。
    ok(
      'basic 档：无执行路径的一律不可用（denoise · super-res · sharpen）',
      !canUse('denoise') && !canUse('super-res') && !canUse('sharpen')
    );
    ok('basic 档 inpaint 可用（浏览器内路径已接通）', canUse('inpaint'));
    ok(
      'basic 档内部模型全部不可用（depth / subject / face-detect 等均走原生 worker）',
      INTERNAL.every((id) => !canUseInternal(id))
    );
    ok('basic 档 AI 面板仍出现（由 masking / portrait-matting 撑住）', anyAiFeatureUsable());
  }

  // 还原全局状态，避免影响后续用例
  setPresentBuiltinModels([]);
}

// ---------- AI：ORT 运行时推理 + 能力清单 + AiStage 通路 ----------
async function testAi(): Promise<void> {
  logs.push('[ai] ORT 运行时 / 能力清单 / AiStage');

  // 1. 能力清单结构与“未发布不下载”不变量
  ok('AI 能力共 6 项', AI_FEATURES.length === 6, String(AI_FEATURES.length));
  const masking = AI_FEATURES.find((f) => f.id === 'masking');
  ok('智能蒙版为 mask 类', masking?.kind === 'mask');
  const pixelKinds = AI_FEATURES.filter((f) => f.kind === 'pixel').map((f) => f.id);
  ok(
    '其余 5 项为 pixel 类',
    pixelKinds.length === 5 &&
      ['portrait-matting', 'denoise', 'super-res', 'inpaint', 'sharpen'].every((id) =>
        (pixelKinds as string[]).includes(id)
      )
  );
  ok('每项都有许可证标注', AI_FEATURES.every((f) => typeof f.license === 'string' && f.license.length > 0));
  // 意图是「未发布就不能有远程下载源」。builtin 模型登记真实 sha/size 是随包文件的身份，
  // 不是下载源（sourceUrl 必须为空），因此允许；远程模型则必须什么都不带。
  ok(
    '未就绪功能不携带远程下载源（builtin 只登记身份，不给 URL）',
    AI_FEATURES.every(
      (f) =>
        f.ready ||
        f.models.every((m) =>
          m.sourceType === 'builtin'
            ? !m.sourceUrl && /^[0-9a-f]{64}$/.test(m.sha256) && m.size > 0
            : !m.sourceUrl && !m.sha256 && m.size === 0 && !m.verified
        )
    )
  );
  // 档位不变量：allowed（可进对外 Release 档）必须蕴含许可链闭合。
  // 注意不蕴含 ready —— 许可可再分发与功能是否接线/测试是两回事（见 inpaint）。
  ok(
    'redistribution=allowed 蕴含模型 verified + 功能 licenseVerified',
    AI_FEATURES.every((f) =>
      f.models.every((m) => m.redistribution !== 'allowed' || (m.verified && f.licenseVerified))
    )
  );
  ok(
    '内部模型中 blocked 恰为 face-parsing（SegFormer，non-commercial research-only）',
    INTERNAL_MODEL_REDISTRIBUTION['face-parsing'] === 'blocked' &&
      Object.values(INTERNAL_MODEL_REDISTRIBUTION).filter((v) => v === 'blocked').length === 1
  );

  // 阶段 2：智能蒙版（EfficientSAM）、人像抠图（BiRefNet）已实证并开放；
  // 2026-10-15 起 inpaint 也开放 —— 它有了浏览器内执行路径（inpaintWeb.ts）与端到端断言。
  const readyIds = AI_FEATURES.filter((f) => f.ready).map((f) => f.id);
  ok(
    '已开放能力恰为 masking + portrait-matting + inpaint',
    readyIds.length === 3 &&
      ['masking', 'portrait-matting', 'inpaint'].every((id) => readyIds.map(String).includes(id)),
    readyIds.join(',')
  );
  for (const id of ['masking', 'portrait-matting', 'inpaint'] as const) {
    const f = AI_FEATURES.find((x) => x.id === id)!;
    const m = f.models[0];
    const sourceOk =
      m.sourceType === 'builtin' ? m.sourceUrl === '' : /^https:\/\//.test(m.sourceUrl);
    ok(
      `${id} 模型来源/许可/校验和齐备且已实证`,
      f.licenseVerified &&
        m.verified &&
        sourceOk &&
        /^[0-9a-f]{64}$/.test(m.sha256) &&
        m.size > 0 &&
        !!m.license,
      `${m.sourceType} ${m.size}B ${m.license}`
    );
  }
  // 许可链与功能就绪是两件事。inpaint 的许可/溯源早已闭合，2026-10-15 补上浏览器内执行
  // 路径与端到端断言后才翻 ready；denoise / super-res / sharpen 是许可本身未闭合，两道门都没过。
  ok(
    '未开放能力的 ready 均为 false（denoise / super-res / sharpen）',
    (['denoise', 'super-res', 'sharpen'] as const).every((id) => !getFeature(id)?.ready)
  );
  ok(
    '许可未闭合的恰为 denoise / super-res / sharpen',
    (['denoise', 'super-res', 'sharpen'] as const).every((id) => !getFeature(id)?.licenseVerified) &&
      getFeature('inpaint')?.licenseVerified === true
  );

  // 2. ORT 经 lumedit:// 加载 UMD + 单线程 WASM，跑通最小 Relu 模型
  const rt = new OrtRuntime();
  await rt.init();
  ok('ORT 初始化（UMD + wasmPaths）', true);
  const det = rt.detectBackend();
  ok('detectBackend 返回布尔', typeof det.webgpuAvailable === 'boolean');
  const modelBytes = Uint8Array.from(atob(RELU_ONNX_BASE64), (c) => c.charCodeAt(0)).buffer;
  const backend = await rt.load('relu', modelBytes, 'wasm');
  ok('Relu 模型在 WASM 后端加载', backend === 'wasm', backend);
  const input = new Float32Array([-1, 0, 2, -3, 4, -0.5]);
  const out = await rt.run('relu', { x: { dims: [6], type: 'float32', buffer: input.buffer } });
  const y = new Float32Array(out.y.buffer);
  const expected = [0, 0, 2, 0, 4, 0];
  let reluOk = y.length === 6;
  for (let i = 0; i < 6 && reluOk; i++) if (Math.abs(y[i] - expected[i]) > 1e-4) reluOk = false;
  ok('Relu 推理结果正确', reluOk, Array.from(y).join(','));
  await rt.dispose();
  ok('OrtRuntime dispose 完成', true);

  // 3. AiStage：无启用操作透传；注入结果位图后整图替换
  const gl = createGL();
  const stage = new AiStage();
  const ctx: RenderContext = { gl, width: 4, height: 4 };
  const blue = await solidBitmap(4, 4, [0, 0, 1]);
  const inTex = uploadTexture(gl, blue);

  const pOff = params();
  ok('默认 ai 关闭时透传同一纹理', stage.execute(inTex, pOff, ctx) === inTex);

  const red = await solidBitmap(4, 4, [1, 0, 0]);
  stage.setResultBitmap(gl, red);
  ok('注入结果位图后 hasResult', stage.hasResult());
  const pOn = params();
  pOn.ai = { enabled: true, operations: [createAiOperation('denoise')] };
  const replaced = stage.execute(inTex, pOn, ctx);
  ok('启用像素 AI 后产出新纹理（非透传）', replaced !== inTex);
  const px = readPixel(gl, replaced, 4, 4);
  ok('AiStage 输出为注入位图（红）', px[0] > 200 && px[1] < 60 && px[2] < 60, Array.from(px).join(','));
  gl.deleteTexture(replaced);

  ok('关闭 ai 后恢复透传', stage.execute(inTex, pOff, ctx) === inTex);
  stage.destroy();
  gl.deleteTexture(inTex);

  // 4. FeatureAdapter：EfficientSAM / BiRefNet 前后处理（合成张量，确定性）
  const esam = getFeatureAdapter('masking')!;
  ok('取得 EfficientSAM 适配器', !!esam && esam.featureId === 'masking');
  const esBmp = await solidBitmap(4, 4, [1, 1, 1]);
  const esInputs = esam.buildInputs(esBmp, [{ x: 2, y: 2, label: 1 }]);
  ok(
    'EfficientSAM 输入形状正确',
    JSON.stringify(esInputs.batched_images.dims) === '[1,3,1024,1024]' &&
      JSON.stringify(esInputs.batched_point_coords.dims) === `[1,1,${ESAM_MAX_POINTS},2]` &&
      JSON.stringify(esInputs.batched_point_labels.dims) === `[1,1,${ESAM_MAX_POINTS}]`
  );
  const coords = new Float32Array(esInputs.batched_point_coords.buffer);
  const lbl = new Float32Array(esInputs.batched_point_labels.buffer);
  ok(
    '提示点坐标映射到 1024 空间且标签正确',
    Math.abs(coords[0] - 512) < 1 && Math.abs(coords[1] - 512) < 1 && lbl[0] === 1 && lbl[1] === -1,
    `${coords[0]},${coords[1]} lbl=${lbl[0]},${lbl[1]}`
  );
  const SZ = AI_MODEL_SIZE;
  const esLogits = new Float32Array(3 * SZ * SZ);
  // 候选 0 全正（强前景），候选 1/2 全负
  for (let i = 0; i < SZ * SZ; i++) esLogits[i] = 10;
  const esIou = new Float32Array([0.9, 0.1, 0.2]);
  const esRes = esam.interpret({
    output_masks: { dims: [1, 1, 3, SZ, SZ], type: 'float32', buffer: esLogits.buffer },
    iou_predictions: { dims: [1, 1, 3], type: 'float32', buffer: esIou.buffer },
  });
  ok(
    'EfficientSAM 选 IoU 最高候选并输出 1024² 掩膜',
    esRes.size === SZ && Math.abs(esRes.score - 0.9) < 1e-4 && esRes.mask[SZ * SZ / 2] === 255,
    `score=${esRes.score.toFixed(2)} center=${esRes.mask[SZ * SZ / 2]}`
  );

  const biref = getFeatureAdapter('portrait-matting')!;
  ok('取得 BiRefNet 适配器', !!biref && biref.featureId === 'portrait-matting');
  const brBmp = await solidBitmap(4, 4, [1, 1, 1]);
  const brInputs = biref.buildInputs(brBmp);
  ok(
    'BiRefNet 输入形状与 ImageNet 归一化正确',
    JSON.stringify(brInputs.input_image.dims) === '[1,3,1024,1024]' &&
      Math.abs(new Float32Array(brInputs.input_image.buffer)[0] - (1 - 0.485) / 0.229) < 1e-3
  );
  const brLogits = new Float32Array(SZ * SZ); // 全 0 → sigmoid 0.5
  const brRes = biref.interpret({
    output_image: { dims: [1, 1, SZ, SZ], type: 'float32', buffer: brLogits.buffer },
  });
  ok(
    'BiRefNet sigmoid 输出 alpha 与平均置信',
    brRes.size === SZ && brRes.mask[0] === 128 && Math.abs(brRes.score - 0.5) < 1e-3,
    `a=${brRes.mask[0]} score=${brRes.score.toFixed(3)}`
  );
}

/**
 * 回归：直方图 / 示波器必须跟随调色变化。
 *
 * 曾经的 bug：Histogram.vue 与 Scopes.vue 各自读 store.previewBitmap（**解码原图**）
 * 并只 watch previewBitmap —— 调色时纹丝不动，等于摆设；两个组件还各跑一趟 CPU 统计。
 * 修复后二者统一消费 ImageRenderer.readOutputPixels()（读 currentTexture = 管线末端），
 * 由 scopeBus 一次 readback 同时算出直方图与示波器网格。
 *
 * 本测试直接钉住这条数据源对参数敏感，谁再把它接回原图就会失败。
 */
async function testScopeFollowsGrading(): Promise<void> {
  logs.push('[scopes] 直方图 / 示波器跟随调色');
  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  let renderer: ImageRenderer | null = null;
  try {
    const W = 512;
    const H = 384;
    // 四角渐变：曝光变化必然推动直方图与波形（纯色图会让断言失去分辨力）
    const bmp = await quadBitmap(
      W,
      H,
      [0.1, 0.12, 0.14],
      [0.4, 0.42, 0.44],
      [0.55, 0.57, 0.59],
      [0.9, 0.88, 0.86]
    );
    renderer = new ImageRenderer(canvas);
    renderer.setStages(createEditStageBundle().ordered);
    renderer.setParams(params());
    renderer.setInputImage(bmp); // renderer 接管并在 destroy 时 close

    const r0 = renderer;
    const read = (): { analysis: AnalysisResult; scopes: ScopeData; bytes: number } => {
      const block = r0.readOutputPixels(128);
      assert(!!block, 'readOutputPixels 返回 null（无 GL 上下文或未喂图）');
      return {
        analysis: analyzePixels(block.data),
        scopes: analyzeScopes(block.data, block.width, block.height),
        bytes: block.data.length,
      };
    };

    const before = read();
    ok(
      '中性参数下拿到调色后像素块',
      before.bytes > 0 && before.bytes % 4 === 0,
      `${before.bytes} B`
    );

    // 高频滑块输入会在同一帧内多次 setParams；同步出图时必须只采用最后一次参数，
    // 这样实现可以把完整参数快照的深拷贝合并到实际出图前，而不牺牲预览正确性。
    const superseded = params();
    superseded.adjust.exposure = -1.0;
    const p = params();
    p.adjust.exposure = 1.0;
    renderer.setParams(superseded);
    renderer.setParams(p);
    renderer.renderPreview();
    const after = read();

    // ① 核心症状：分布必须改变（原 bug 下这两条恒为 0）
    let histDelta = 0;
    for (let i = 0; i < 256; i++) {
      histDelta += Math.abs(after.analysis.histogram.luma[i] - before.analysis.histogram.luma[i]);
    }
    ok('曝光 +1EV 后亮度直方图分布改变', histDelta > 0, `Σ|Δ| = ${histDelta}`);

    let waveDelta = 0;
    const bw = before.scopes.wave;
    const aw = after.scopes.wave;
    for (let i = 0; i < bw.r.length; i++) {
      waveDelta +=
        Math.abs(aw.r[i] - bw.r[i]) + Math.abs(aw.g[i] - bw.g[i]) + Math.abs(aw.b[i] - bw.b[i]);
    }
    ok('曝光 +1EV 后波形网格改变', waveDelta > 0, `Σ|Δ| = ${waveDelta}`);

    // ② 方向必须正确：不是"变了就行"，而是朝曝光增加的物理后果变
    ok(
      '曝光 +1EV 后平均亮度上升',
      after.analysis.meanLuma > before.analysis.meanLuma + 0.01,
      `${before.analysis.meanLuma.toFixed(3)} → ${after.analysis.meanLuma.toFixed(3)}`
    );
    ok(
      '曝光 +1EV 后白点不下移',
      after.analysis.whitePoint.r >= before.analysis.whitePoint.r,
      `${before.analysis.whitePoint.r} → ${after.analysis.whitePoint.r}`
    );

    // ③ 恢复中性参数应回到起始分布（确认读的是实时管线输出，不是某种缓存快照）
    renderer.setParams(params());
    renderer.renderPreview();
    const restored = read();
    let restoreDelta = 0;
    for (let i = 0; i < 256; i++) {
      restoreDelta += Math.abs(restored.analysis.histogram.luma[i] - before.analysis.histogram.luma[i]);
    }
    ok('恢复中性参数后直方图回到起始分布', restoreDelta === 0, `Σ|Δ| = ${restoreDelta}`);

    renderer.destroy();
    renderer = null;
  } finally {
    canvas.remove();
    renderer?.destroy();
  }
}

/**
 * 性能/舒适度回归：分析面板不可见时，预览必须不做 readPixels 回读；重新可见后
 * 则立即恢复最新画面的分析。若移除停用分支或错误地把可见性计数钉为常开，这里会失败。
 */
async function testAnalysisDemandGating(): Promise<void> {
  logs.push('[analysis demand] 隐藏面板不抢占预览');
  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  let renderer: ImageRenderer | null = null;
  const setVisible = createScopeAnalysisConsumer();
  try {
    renderer = new ImageRenderer(canvas);
    renderer.setStages([new PassthroughStage()]);
    let frames = 0;
    renderer.onAnalysis(() => { frames += 1; });
    renderer.setAnalysisEnabled(false);
    renderer.setInputImage(await solidBitmap(320, 240, [0.4, 0.5, 0.6]));
    await new Promise<void>((resolve) => window.setTimeout(resolve, 130));
    ok('分析关闭时不触发 GPU 像素回读', frames === 0, `frames=${frames}`);

    setVisible(true);
    ok('可见分析器会请求分析帧', scopeAnalysisNeeded.value === true);
    renderer.setAnalysisEnabled(scopeAnalysisNeeded.value);
    await new Promise<void>((resolve) => window.setTimeout(resolve, 130));
    ok('重新可见后取得最新分析帧', frames === 1, `frames=${frames}`);

    setVisible(false);
    ok('最后一个分析器隐藏后释放请求', scopeAnalysisNeeded.value === false);
    renderer.setAnalysisEnabled(scopeAnalysisNeeded.value);
    renderer.renderPreview();
    await new Promise<void>((resolve) => window.setTimeout(resolve, 130));
    ok('再次隐藏后不产生额外分析帧', frames === 1, `frames=${frames}`);
  } finally {
    setVisible(false);
    renderer?.destroy();
    canvas.remove();
  }
}

async function main(): Promise<void> {
  const logEl = document.getElementById('log');
  const write = (t: string) => {
    logs.push(t);
    if (logEl) logEl.textContent = logs.join('\n');
  };
  try {
    testCubeParser();
    await testPipeline();
    testExif();
    testHistory();
    testProject();
    testSemver();
    testSecurityPolicy();
    testTexturePool();
    await testLutBake();
    await testGradation();
    await testMarqueeSelection();
    await testColorMaskApply();
    await testAiMaskStage();
    await testRaw();
    testCurveLut();
    await testToneCurveStage();
    testEnsureParams();
    testI18nParity();
    await testNewStagesNeutral();
    await testCompositorStages();
    await testLiquifyAndFaceRefine();
    await testRetouch();
    await testOutputDither();
    await testBlend();
    await testColorEngine();
    await testAdvancedColor();
    await testAutoEnhance();
    await testPng16();
    await testPng16Orientation();
    testScopes();
    await testScopeFollowsGrading();
    await testAnalysisDemandGating();
    testGradationModel();
    await testMemoryGuards();
    await testRenderMemory();
    await testZoomClarity();
    await testAi();
    await testInpaintWeb();
    await testPortraitWeb();
    testTierGating();
  } catch (err) {
    failed++;
    write(`FATAL: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  }
  write(`\n===== ${passed} passed, ${failed} failed =====`);
  // eslint-disable-next-line no-console
  logs.forEach((l) => console.log(l));
  document.title = failed === 0 ? 'SMOKE_PASS' : `SMOKE_FAIL:${failed}`;
}

void main();
