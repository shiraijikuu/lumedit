import type { RenderStage, RenderContext } from '../RenderStage';
import type { EditParams, GradationParams, MaskStroke } from '@/types/EditParams';
import {
  attachTextureToFBO,
  createFullscreenQuad,
  createProgram,
  createRGBA8Texture,
  type ProgramBundle,
} from '../gpuUtils';
import { acquireTarget, releaseTarget } from '../texturePool';
import { SRGB_TRANSFER_GLSL } from '../chunks/colorSpace.glsl';

const VERT = /* glsl */ `#version 300 es
in vec2 aPos;
out vec2 vTexCoord;
void main() {
  vTexCoord = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// 画笔光柵化：每笔画线段展开为带 SDF 的四边形，片段计算到线段的距离（纵横比修正空间）。
const VERT_BRUSH = /* glsl */ `#version 300 es
in vec2 aA;
in vec2 aB;
in vec2 aPos;
in float aRad;
in float aHard;
uniform float uAspect;
out vec2 vP;
out vec2 vA;
out vec2 vB;
out float vRad;
out float vHard;
void main() {
  vP = aPos;
  vA = aA;
  vB = aB;
  vRad = aRad;
  vHard = aHard;
  vec2 uv = vec2(aPos.x / uAspect, aPos.y);
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG_BRUSH = /* glsl */ `#version 300 es
precision highp float;
in vec2 vP;
in vec2 vA;
in vec2 vB;
in float vRad;
in float vHard;
out vec4 outColor;
float distSeg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}
void main() {
  float d = distSeg(vP, vA, vB);
  float soft = clamp((1.0 - vHard) * vRad, 0.002, vRad);
  float m = 1.0 - smoothstep(vRad - soft, vRad, d);
  outColor = vec4(vec3(m), 1.0);
}`;

// 形状着色器：把一个蒙版形状写入累积蒙版纹理（R = 覆盖率 0~1）。
// 0 线性（起点侧半平面软边界）/ 1 径向（椭圆衰减）/ 2 亮度区间 / 3 色相范围 / 4 画笔纹理。
// uInvert=1 时输出反相（差集组合用）。
// 选框（矩形 / 椭圆）与色彩型蒙版（天空 / 皮肤）的公共 GLSL，形状 pass 与应用 pass 共用。
// 必须在 hueOf 之后插入（依赖它）；uP1 / uP2 由宿主 shader 声明，此处不再重复声明。
// 距离统一换算到「以画面高度为 1」的等比空间：故羽化宽度在像素上是各向同性的，
// 不会出现横边羽化宽、竖边羽化窄的畸变。
const MARQUEE_GLSL = /* glsl */ `
uniform float uFeather;   // 羽化带宽度，单位 = 画面高度
uniform float uAspect;    // 宽 / 高

float rectSD(vec2 uv) {
  vec2 p = vec2(uv.x * uAspect, uv.y);
  vec2 a = vec2(min(uP1.x, uP2.x) * uAspect, min(uP1.y, uP2.y));
  vec2 b = vec2(max(uP1.x, uP2.x) * uAspect, max(uP1.y, uP2.y));
  vec2 d = min(p - a, b - p);
  return min(d.x, d.y);
}

float ellipseSD(vec2 uv) {
  vec2 p = vec2(uv.x * uAspect, uv.y);
  vec2 c = vec2((uP1.x + uP2.x) * 0.5 * uAspect, (uP1.y + uP2.y) * 0.5);
  vec2 r = max(vec2(abs(uP2.x - uP1.x) * 0.5 * uAspect, abs(uP2.y - uP1.y) * 0.5), vec2(1e-5));
  return (1.0 - length((p - c) / r)) * length(r);
}

// 过渡带以边界为中心（一半在内、一半在外），与 PS「羽化」语义一致
float featherEdge(float sd) {
  float f = max(uFeather, 1e-4);
  return smoothstep(-f * 0.5, f * 0.5, sd);
}

float skyMask(vec2 uv, vec3 c) {
  float topW = smoothstep(0.12, 0.7, uv.y);
  float hh = hueOf(c);
  float ll = dot(c, vec3(0.299, 0.587, 0.114));
  float mmx = max(c.r, max(c.g, c.b));
  float mmn = min(c.r, min(c.g, c.b));
  float sat = (mmx - mmn) / max(mmx, 1e-4);
  float dhue = min(abs(hh - 212.0), 360.0 - abs(hh - 212.0));
  float blueSky = 1.0 - smoothstep(18.0, 55.0, dhue);
  float overcast = smoothstep(0.62, 0.9, ll) * (1.0 - smoothstep(0.08, 0.32, sat));
  return topW * clamp(max(blueSky * 1.15, overcast), 0.0, 1.0);
}

float skinMask(vec3 c) {
  float hh = hueOf(c);
  float ll = dot(c, vec3(0.299, 0.587, 0.114));
  float dhue = min(abs(hh - 17.0), 360.0 - abs(hh - 17.0));
  float skinHue = 1.0 - smoothstep(7.0, 26.0, dhue);
  float lOk = smoothstep(0.2, 0.36, ll) * (1.0 - smoothstep(0.93, 1.0, ll));
  float order = (c.r > c.g ? 1.0 : 0.0) * (c.g > c.b ? 1.0 : 0.0);
  float rg = smoothstep(0.015, 0.05, c.r - c.g) * (1.0 - smoothstep(0.22, 0.38, c.r - c.g));
  return skinHue * lOk * clamp(max(order, rg), 0.0, 1.0);
}`;

const SHAPE_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform sampler2D uBrush;
uniform vec2 uP1;
uniform vec2 uP2;
uniform float uType;
uniform float uInvert;
uniform float uLumaLo;
uniform float uLumaHi;
uniform float uLumaSoft;
uniform float uHueCenter;
uniform float uHueRange;
uniform float uHueFeather;
uniform vec2 uPoly[24];
uniform int uPolyCount;
float pointInPoly(vec2 p) {
  bool inside = false;
  for (int i = 0; i < 24; i++) {
    if (i >= uPolyCount) break;
    int j = (i == uPolyCount - 1) ? 0 : i + 1;
    vec2 a = uPoly[i];
    vec2 b = uPoly[j];
    if ((a.y > p.y) != (b.y > p.y)) {
      float xi = a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x);
      if (p.x < xi) inside = !inside;
    }
  }
  return inside ? 1.0 : 0.0;
}
float inPolygonAA(vec2 uv) {
  vec2 e = fwidth(uv) * 0.5;
  return (pointInPoly(uv + vec2(-e.x, -e.y)) + pointInPoly(uv + vec2(e.x, -e.y))
    + pointInPoly(uv + vec2(-e.x, e.y)) + pointInPoly(uv + vec2(e.x, e.y))) * 0.25;
}

float hueOf(vec3 c) {
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float d = mx - mn;
  if (d < 1e-5) return 0.0;
  float h;
  if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
  else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
  else h = (c.r - c.g) / d + 4.0;
  return h * 60.0;
}
${MARQUEE_GLSL}

void main() {
  float m = 0.0;
  if (uType < 0.5) {
    vec2 dir = uP2 - uP1;
    float len2 = max(dot(dir, dir), 1e-6);
    float t = dot(vTexCoord - uP1, dir) / len2;
    m = smoothstep(0.0, 0.03, t);
  } else if (uType < 1.5) {
    float r = sqrt(max(dot(uP2 - uP1, uP2 - uP1), 1e-6));
    m = 1.0 - smoothstep(0.55, 1.0, length(vTexCoord - uP1) / r);
  } else if (uType < 2.5) {
    float l = dot(texture(uSource, vTexCoord).rgb, vec3(0.299, 0.587, 0.114));
    m = smoothstep(uLumaLo - uLumaSoft, uLumaLo + uLumaSoft, l)
      * (1.0 - smoothstep(uLumaHi - uLumaSoft, uLumaHi + uLumaSoft, l));
  } else if (uType < 3.5) {
    vec3 c = texture(uSource, vTexCoord).rgb;
    float h = hueOf(c);
    float d = min(abs(h - uHueCenter), 360.0 - abs(h - uHueCenter));
    m = 1.0 - smoothstep(uHueRange, uHueRange + uHueFeather, d);
  } else if (uType < 4.5) {
    m = texture(uBrush, vTexCoord).r;
  } else if (uType < 5.5) {
    m = inPolygonAA(vTexCoord);
  } else if (uType < 6.5) {
    m = skyMask(vTexCoord, texture(uSource, vTexCoord).rgb);
  } else if (uType < 7.5) {
    m = skinMask(texture(uSource, vTexCoord).rgb);
  } else if (uType < 8.5) {
    m = featherEdge(rectSD(vTexCoord));
  } else {
    m = featherEdge(ellipseSD(vTexCoord));
  }
  outColor = vec4(vec3(mix(m, 1.0 - m, uInvert)), 1.0);
}`;

// 应用着色器：按组合模式取有效蒙版，套用本蒙版层的曝光/色温/色调（线性光域）。
// 差集模式：蒙版=形状×累积，调整=累积调整的精确逆（曝光为 EV 和、色温/色调为通道乘积）。
const APPLY_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform sampler2D uAcc;
uniform sampler2D uBrush;
uniform vec2 uP1;
uniform vec2 uP2;
uniform float uType;       // 0 linear / 1 radial / 2 luminance / 3 color / 4 brush
uniform float uApplyMode;  // 0 union / 1 intersect / 2 subtract
uniform float uInvert;     // 差集=形状反相；并集/交集=用户「反选」（把作用区翻到形状外）
uniform float uExposure;
uniform float uTemperature;
uniform float uTint;
uniform float uSaturation;
uniform float uContrast;
uniform float uAccEv;
uniform vec3 uAccMul;
// 累积的饱和度乘子（∏(1+sat)）与对比度斜率（∏(1+con)）。
// 对比度以同一中灰支点 0.18 作用，复合后偏移恒为 0，故只需累积斜率。
uniform float uAccSat;
uniform float uAccCon;
uniform float uLumaLo;
uniform float uLumaHi;
uniform float uLumaSoft;
uniform float uHueCenter;
uniform float uHueRange;
uniform float uHueFeather;
uniform vec2 uPoly[24];
uniform int uPolyCount;
${SRGB_TRANSFER_GLSL}

// 局部调整（渐变/蒙版）公共常量
#define GRAD_PIVOT 0.18          // 对比度支点（线性光域中灰）
#define LUMA_W vec3(0.2126, 0.7152, 0.0722)  // Rec.709 亮度权重

float pointInPoly(vec2 p) {
  bool inside = false;
  for (int i = 0; i < 24; i++) {
    if (i >= uPolyCount) break;
    int j = (i == uPolyCount - 1) ? 0 : i + 1;
    vec2 a = uPoly[i];
    vec2 b = uPoly[j];
    if ((a.y > p.y) != (b.y > p.y)) {
      float xi = a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x);
      if (p.x < xi) inside = !inside;
    }
  }
  return inside ? 1.0 : 0.0;
}
float inPolygonAA(vec2 uv) {
  vec2 e = fwidth(uv) * 0.5;
  return (pointInPoly(uv + vec2(-e.x, -e.y)) + pointInPoly(uv + vec2(e.x, -e.y))
    + pointInPoly(uv + vec2(-e.x, e.y)) + pointInPoly(uv + vec2(e.x, e.y))) * 0.25;
}

float hueOf(vec3 c) {
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float d = mx - mn;
  if (d < 1e-5) return 0.0;
  float h;
  if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
  else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
  else h = (c.r - c.g) / d + 4.0;
  return h * 60.0;
}
${MARQUEE_GLSL}

float shapeAt(vec2 uv, vec3 srcRgb) {
  if (uType < 0.5) {
    vec2 dir = uP2 - uP1;
    float len2 = max(dot(dir, dir), 1e-6);
    float t = dot(uv - uP1, dir) / len2;
    return smoothstep(0.0, 0.03, t);
  }
  if (uType < 1.5) {
    float r = sqrt(max(dot(uP2 - uP1, uP2 - uP1), 1e-6));
    return 1.0 - smoothstep(0.55, 1.0, length(uv - uP1) / r);
  }
  if (uType < 2.5) {
    float l = dot(srcRgb, vec3(0.299, 0.587, 0.114));
    return smoothstep(uLumaLo - uLumaSoft, uLumaLo + uLumaSoft, l)
      * (1.0 - smoothstep(uLumaHi - uLumaSoft, uLumaHi + uLumaSoft, l));
  }
  if (uType < 3.5) {
    float h = hueOf(srcRgb);
    float d = min(abs(h - uHueCenter), 360.0 - abs(h - uHueCenter));
    return 1.0 - smoothstep(uHueRange, uHueRange + uHueFeather, d);
  }
  if (uType < 4.5) return texture(uBrush, uv).r;
  if (uType < 5.5) return inPolygonAA(uv);
  // 6/7/8/9 原先一律落到多边形分支：sky / skin 的调整因此完全不生效
  // （polyPts 为空 → 蒙版恒 0）。改为与形状 pass 共用同一套实现。
  if (uType < 6.5) return skyMask(uv, srcRgb);
  if (uType < 7.5) return skinMask(srcRgb);
  if (uType < 8.5) return featherEdge(rectSD(uv));
  return featherEdge(ellipseSD(uv));
}

void main() {
  vec4 src = texture(uSource, vTexCoord);
  vec3 c = src.rgb;
  float acc = texture(uAcc, vTexCoord).r;
  float shape = shapeAt(vTexCoord, c);
  float mask;
  vec3 al;
  if (uApplyMode < 1.5) {
    // 并集/交集：本层自己的调整。
    // uInvert（用户反选）在这里才真正生效：把作用区翻到形状之外。
    // 差集分支**不能**用同一个 flag——那里的 uInvert 是差集自己的形状反相，
    // 语义不同，混用会把「从累积里挖掉」变成「在形状外挖掉」。
    float sh = mix(shape, 1.0 - shape, uInvert);
    mask = uApplyMode < 0.5 ? sh : sh * acc;
    al = srgbToLinear(c) * exp2(uExposure);
    al.r *= 1.0 + uTemperature * 0.12;
    al.b *= 1.0 - uTemperature * 0.12;
    al.r *= 1.0 + uTint * 0.10;
    al.b *= 1.0 + uTint * 0.10;
    al.g *= 1.0 - uTint * 0.10;
    // 对比度：以中灰 0.18 为支点的仿射（多层复合后偏移恒为 0，斜率相乘）
    al = (al - vec3(GRAD_PIVOT)) * (1.0 + uContrast) + vec3(GRAD_PIVOT);
    // 饱和度：按 Rec.709 亮度混合，保持亮度不变（故可精确求逆）
    float lgF = dot(al, LUMA_W);
    al = mix(vec3(lgF), al, 1.0 + uSaturation);
    al = max(al, vec3(0.0));
    outColor = vec4(mix(c, linearToSrgb(al), clamp(mask, 0.0, 1.0)), src.a);
    return;
  }
  // 差集：撤销累积调整（线性光域精确逆），并把该区域从累积蒙版中排除。
  // 必须严格按正向的逆序执行：饱和度 → 对比度 → 色温/色调 → 曝光。
  // （对比度/饱和度是仿射与亮度混合，与逐通道乘法不可交换，顺序颠倒会算错。）
  mask = shape * acc;
  al = srgbToLinear(c);
  float lgB = dot(al, LUMA_W);
  al = mix(vec3(lgB), al, 1.0 / max(uAccSat, 0.05));
  al = (al - vec3(GRAD_PIVOT)) / max(uAccCon, 1e-4) + vec3(GRAD_PIVOT);
  al.r /= max(uAccMul.r, 1e-4);
  al.g /= max(uAccMul.g, 1e-4);
  al.b /= max(uAccMul.b, 1e-4);
  al *= exp2(-uAccEv);
  al = max(al, vec3(0.0));
  outColor = vec4(mix(c, linearToSrgb(al), clamp(mask, 0.0, 1.0)), src.a);
}`;

/**
 * 蒙版 Stage：多蒙版（线性/径向/亮度/颜色/画笔）+ 组合语义（并集/交集/差集）。
 * 每个有效蒙版两个 pass：
 *   1) 形状写入累积蒙版纹理（并集=MAX、交集=乘、差集=乘反相；首个蒙版直接替换）
 *   2) 应用调整到画面（并集=自身形状；交集=形状×累积；差集=撤销累积调整）
 * 画笔形状先光柵化到独立纹理（干净无混合），再以组合混合并入累积。
 * 无有效蒙版直通。兼容旧版单渐变字段。
 */
/** AI 稠密掩膜提供者：按引用 key 返回 1024² 单通道位图（0..255），无则 null */
export type AiMaskProvider = (key: string) => Uint8ClampedArray | null;

export class GradationStage implements RenderStage {
  public readonly name = 'gradation';
  private gl: WebGL2RenderingContext | null = null;
  private shapeProg: ProgramBundle | null = null;
  private applyProg: ProgramBundle | null = null;
  private brushProg: ProgramBundle | null = null;
  private brushVao: WebGLVertexArrayObject | null = null;
  private brushVbo: WebGLBuffer | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private sLoc: Record<string, WebGLUniformLocation | null> = {};
  private aLoc: Record<string, WebGLUniformLocation | null> = {};
  private bLoc: Record<string, number> = {};
  private bAspectLoc: WebGLUniformLocation | null = null;
  /** 1×1 空画笔纹理占位（画笔蒙版未绘制时的中性空纹理） */
  private emptyTex: WebGLTexture | null = null;
  /** 当前画面宽高比（选框羽化需要等比方化，避免横竖边羽化宽度不一致） */
  private aspect = 1;
  /** AI 稠密掩膜提供者（按 aiSource key 取 1024² 单通道位图）；预览主线程注入，导出 Worker 注入 */
  private readonly getAiMask: AiMaskProvider;
  /** aiSource → 已上传的 1024 掩膜纹理（固定尺寸，采样时双线性放大，不随管线尺寸重建） */
  private readonly aiTexCache = new Map<string, WebGLTexture>();

  /** 智能蒙版会话内实时预览：1024² 单通道掩膜（不进撤销栈/工程），应用后清空 */
  private sessionMask: Uint8ClampedArray | null = null;
  private sessionTex: WebGLTexture | null = null;
  private sessionDirty = false;
  private sessionAdj = { exposure: 0, temperature: 0, tint: 0 };

  constructor(getAiMask: AiMaskProvider = () => null) {
    this.getAiMask = getAiMask;
  }

  /**
   * 设置智能蒙版会话预览。
   * @param mask 1024² 单通道掩膜；传 null 清除会话预览
   * @param adj 选区调整量（曝光/色温/色调），拖动时实时更新
   */
  setSession(
    mask: Uint8ClampedArray | null,
    adj?: { exposure: number; temperature: number; tint: number }
  ): void {
    if (mask) {
      this.sessionMask = mask;
      this.sessionDirty = true;
      if (adj) this.sessionAdj = { ...adj };
    } else {
      this.sessionMask = null;
      this.sessionDirty = false;
    }
  }

  clearSession(): void {
    this.setSession(null);
  }

  /** 会话掩膜上传/刷新为固定 1024² RGBA8 纹理（r=g=b=a=掩膜），带 Y 翻转 */
  private uploadSessionTexture(gl: WebGL2RenderingContext): void {
    const mask = this.sessionMask;
    if (!mask) return;
    const size = Math.round(Math.sqrt(mask.length));
    if (!size || size * size !== mask.length) return;
    const rgba = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      const v = mask[i];
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    }
    if (!this.sessionTex) {
      const tex = gl.createTexture();
      if (!tex) throw new Error('[GradationStage] create session texture failed');
      this.sessionTex = tex;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this.sessionTex);
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** 对会话选区做一次 union 调整 pass，返回新纹理（调用方负责释放旧纹理） */
  private applySession(ctx: RenderContext, inputTex: WebGLTexture): WebGLTexture {
    const gl = ctx.gl;
    if (this.sessionDirty) {
      this.uploadSessionTexture(gl);
      this.sessionDirty = false;
    }
    const dst = acquireTarget(ctx, ctx.width, ctx.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, ctx.width, ctx.height);
      throw new Error('[GradationStage] session FBO incomplete');
    }
    gl.viewport(0, 0, ctx.width, ctx.height);
    gl.useProgram(this.applyProg!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inputTex);
    gl.uniform1i(this.aLoc.uSource, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.emptyTex);
    gl.uniform1i(this.aLoc.uAcc, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.sessionTex);
    gl.uniform1i(this.aLoc.uBrush, 2);
    gl.uniform2f(this.aLoc.uP1, 0, 0);
    gl.uniform2f(this.aLoc.uP2, 1, 1);
    gl.uniform1f(this.aLoc.uType, 4); // 稠密掩膜：shape = texture(uBrush).r
    gl.uniform1f(this.aLoc.uApplyMode, 0); // union（不读 uAcc）
    gl.uniform1f(this.aLoc.uInvert, 0);
    gl.uniform1f(this.aLoc.uExposure, this.sessionAdj.exposure);
    gl.uniform1f(this.aLoc.uTemperature, this.sessionAdj.temperature);
    gl.uniform1f(this.aLoc.uTint, this.sessionAdj.tint);
    // 会话实时预览只用曝光/色温/色调，饱和度与对比度保持中性（0 = 无效果）
    gl.uniform1f(this.aLoc.uSaturation, 0);
    gl.uniform1f(this.aLoc.uContrast, 0);
    gl.uniform1f(this.aLoc.uAccEv, 0);
    gl.uniform3f(this.aLoc.uAccMul, 1, 1, 1);
    gl.uniform1f(this.aLoc.uAccSat, 1);
    gl.uniform1f(this.aLoc.uAccCon, 1);
    gl.uniform1f(this.aLoc.uLumaLo, 0);
    gl.uniform1f(this.aLoc.uLumaHi, 1);
    gl.uniform1f(this.aLoc.uLumaSoft, 0.25);
    gl.uniform1f(this.aLoc.uHueCenter, 0);
    gl.uniform1f(this.aLoc.uHueRange, 0.2);
    gl.uniform1f(this.aLoc.uHueFeather, 0.1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return dst;
  }

  /** 把 AI 掩膜位图上传为 RGBA8 纹理（r=g=b=a=掩膜），结果按 key 缓存 */
  private aiMaskTexture(source: string | undefined): WebGLTexture | null {
    const gl = this.gl;
    if (!gl || !source) return null;
    const cached = this.aiTexCache.get(source);
    if (cached) return cached;
    const mask = this.getAiMask(source);
    if (!mask) return null;
    const size = Math.round(Math.sqrt(mask.length));
    if (!size || size * size !== mask.length) return null;
    const rgba = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      const v = mask[i];
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    }
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    // 掩膜数组以图像顶部为原点：上传时翻转 Y，使其与输入图像纹理朝向一致
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.aiTexCache.set(source, tex);
    return tex;
  }

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.applyProg) return;
    this.gl = gl;
    this.shapeProg = createProgram(gl, VERT, SHAPE_FRAG, 'GradationShape');
    this.applyProg = createProgram(gl, VERT, APPLY_FRAG, 'GradationApply');
    this.brushProg = createProgram(gl, VERT_BRUSH, FRAG_BRUSH, 'GradationBrush');
    this.bAspectLoc = this.brushProg.uniform('uAspect');
    const quad = createFullscreenQuad(gl, this.applyProg.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    // 画笔程序专属 VAO（多属性 + 动态 VBO）
    this.brushVao = gl.createVertexArray();
    this.brushVbo = gl.createBuffer();
    gl.bindVertexArray(this.brushVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.brushVbo);
    const bl = this.brushProg!;
    const layout: Array<[string, number, number]> = [
      ['aPos', 2, 0],
      ['aA', 2, 8],
      ['aB', 2, 16],
      ['aRad', 1, 24],
      ['aHard', 1, 28],
    ];
    for (const [name, size, offset] of layout) {
      const loc = bl.attrib(name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 32, offset);
      this.bLoc[name] = loc;
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.emptyTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.emptyTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, null);
    const sl = this.shapeProg;
    this.sLoc = {
      uSource: sl.uniform('uSource'),
      uBrush: sl.uniform('uBrush'),
      uP1: sl.uniform('uP1'),
      uP2: sl.uniform('uP2'),
      uType: sl.uniform('uType'),
      uInvert: sl.uniform('uInvert'),
      uLumaLo: sl.uniform('uLumaLo'),
      uLumaHi: sl.uniform('uLumaHi'),
      uLumaSoft: sl.uniform('uLumaSoft'),
      uHueCenter: sl.uniform('uHueCenter'),
      uHueRange: sl.uniform('uHueRange'),
      uHueFeather: sl.uniform('uHueFeather'),
      uPoly: sl.uniform('uPoly'),
      uPolyCount: sl.uniform('uPolyCount'),
      uFeather: sl.uniform('uFeather'),
      uAspect: sl.uniform('uAspect'),
    };
    const al = this.applyProg;
    this.aLoc = {
      uSource: al.uniform('uSource'),
      uAcc: al.uniform('uAcc'),
      uBrush: al.uniform('uBrush'),
      uP1: al.uniform('uP1'),
      uP2: al.uniform('uP2'),
      uType: al.uniform('uType'),
      uApplyMode: al.uniform('uApplyMode'),
      uInvert: al.uniform('uInvert'),
      uExposure: al.uniform('uExposure'),
      uTemperature: al.uniform('uTemperature'),
      uTint: al.uniform('uTint'),
      uSaturation: al.uniform('uSaturation'),
      uContrast: al.uniform('uContrast'),
      uAccEv: al.uniform('uAccEv'),
      uAccMul: al.uniform('uAccMul'),
      uAccSat: al.uniform('uAccSat'),
      uAccCon: al.uniform('uAccCon'),
      uLumaLo: al.uniform('uLumaLo'),
      uLumaHi: al.uniform('uLumaHi'),
      uLumaSoft: al.uniform('uLumaSoft'),
      uHueCenter: al.uniform('uHueCenter'),
      uHueRange: al.uniform('uHueRange'),
      uHueFeather: al.uniform('uHueFeather'),
      uPoly: al.uniform('uPoly'),
      uPolyCount: al.uniform('uPolyCount'),
      uFeather: al.uniform('uFeather'),
      uAspect: al.uniform('uAspect'),
    };
  }

  /** 收集当前生效的蒙版（新数组优先，回退旧单字段）；仅要求 enabled（零调整的形状仍参与组合） */
  private activeMasks(params: EditParams): GradationParams[] {
    const source: GradationParams[] =
      Array.isArray(params.gradations) && params.gradations.length
        ? params.gradations
        : params.gradation?.enabled
          ? [params.gradation]
          : [];
    return source.filter((g) => g.enabled);
  }

  private typeIndex(type: GradationParams['type']): number {
    if (type === 'polygon') return 5;
    if (type === 'sky') return 6;
    if (type === 'skin') return 7;
    if (type === 'rect') return 8;
    if (type === 'ellipse') return 9;
    // ai 与 brush 都采样稠密掩膜纹理（uBrush.r），复用同一形状通道
    return type === 'radial' ? 1 : type === 'luminance' ? 2 : type === 'color' ? 3 : type === 'brush' || type === 'ai' ? 4 : 0;
  }

  private polyUniform(gl: WebGL2RenderingContext, loc: Record<string, WebGLUniformLocation | null>, g: GradationParams): void {
    const polyArr = new Float32Array(24 * 2);
    const cnt = Math.min(g.polyPts.length, 24);
    for (let k = 0; k < cnt; k++) {
      polyArr[k * 2] = g.polyPts[k][0];
      polyArr[k * 2 + 1] = 1 - g.polyPts[k][1]; // 顶部原点 → shader 底部原点
    }
    gl.uniform2fv(loc.uPoly, polyArr);
    gl.uniform1i(loc.uPolyCount, cnt);
  }

  private bindShape(g: GradationParams, invert: number, srcTex: WebGLTexture, brushTex?: WebGLTexture | null): void {
    const gl = this.gl!;
    gl.useProgram(this.shapeProg!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(this.sLoc.uSource, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, brushTex ?? this.emptyTex!);
    gl.uniform1i(this.sLoc.uBrush, 1);
    gl.uniform2f(this.sLoc.uP1, g.x1, 1 - g.y1);
    gl.uniform2f(this.sLoc.uP2, g.x2, 1 - g.y2);
    gl.uniform1f(this.sLoc.uType, this.typeIndex(g.type));
    gl.uniform1f(this.sLoc.uInvert, invert);
    gl.uniform1f(this.sLoc.uLumaLo, g.lumaLo);
    gl.uniform1f(this.sLoc.uLumaHi, g.lumaHi);
    gl.uniform1f(this.sLoc.uLumaSoft, g.lumaSoft);
    gl.uniform1f(this.sLoc.uHueCenter, g.hueCenter);
    gl.uniform1f(this.sLoc.uHueRange, g.hueRange);
    gl.uniform1f(this.sLoc.uHueFeather, g.hueFeather);
    gl.uniform1f(this.sLoc.uFeather, g.feather ?? 0);
    gl.uniform1f(this.sLoc.uAspect, this.aspect);
    this.polyUniform(gl, this.sLoc, g);
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const masks = this.activeMasks(params);
    const sessionOn = !!this.sessionMask &&
      (this.sessionAdj.exposure !== 0 || this.sessionAdj.temperature !== 0 || this.sessionAdj.tint !== 0);
    if (masks.length === 0 && !sessionOn) return input;
    const gl = ctx.gl;
    this.ensure(gl);
    this.aspect = ctx.height > 0 ? ctx.width / ctx.height : 1;

    let tex: WebGLTexture = input;
    if (masks.length > 0) {
    const acc = acquireTarget(ctx, ctx.width, ctx.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, acc, 0);
    gl.viewport(0, 0, ctx.width, ctx.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    let accEv = 0;
    let accR = 1, accG = 1, accB = 1;
    // 饱和度复合即乘子相乘；对比度同支点复合后偏移恒为 0，斜率相乘
    let accSat = 1;
    let accCon = 1;
    let first = true;
    gl.bindVertexArray(this.vao);

    for (const g of masks) {
      const subtract = g.combine === 'subtract';
      // 反选与差集共用同一个 flag：差集是「对已有累加做减法」的隐式反选，
      // 用户手上的「反选」则是显式的。两者同时命中时反选回来（异或）。
      const invert = (subtract && !first ? 1 : 0) ^ (g.invert ? 1 : 0);
      const isBrush = g.type === 'brush';
      const isAi = g.type === 'ai';
      const selfNonZero =
        g.exposure !== 0 ||
        g.temperature !== 0 ||
        g.tint !== 0 ||
        (g.saturation ?? 0) !== 0 ||
        (g.contrast ?? 0) !== 0;
      const hasAccEffect =
        accEv !== 0 || accR !== 1 || accG !== 1 || accB !== 1 || accSat !== 1 || accCon !== 1;

      // 0) 画笔光柵化：笔画 → brushTex（干净无混合，供组合与应用取样）
      let brushTex: WebGLTexture | null = null;
      if (isBrush && g.strokes.length) {
        brushTex = acquireTarget(ctx, ctx.width, ctx.height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, brushTex, 0);
        gl.viewport(0, 0, ctx.width, ctx.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        const verts = brushVerts(g.strokes, ctx.width / ctx.height);
        if (verts.length) {
          gl.disable(gl.CULL_FACE);
          gl.useProgram(this.brushProg!.program);
          gl.bindVertexArray(this.brushVao);
          gl.bindBuffer(gl.ARRAY_BUFFER, this.brushVbo);
          gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
          gl.uniform1f(this.bAspectLoc, ctx.width / ctx.height);
          gl.drawArrays(gl.TRIANGLES, 0, verts.length / 8);
          gl.bindVertexArray(null);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, acc, 0);
        gl.viewport(0, 0, ctx.width, ctx.height);
        gl.bindVertexArray(this.vao);
      } else if (isAi) {
        // AI 稠密掩膜：直接取 1024 掩膜纹理（采样时双线性放大到当前管线尺寸）；位图缺失则为空
        brushTex = this.aiMaskTexture(g.aiSource);
      }

      // 1) 应用 pass：并集/交集=自身调整；差集=撤销累积调整（无累积可撤则跳过）
      const doApply = subtract ? !first && hasAccEffect : selfNonZero;
      if (doApply) {
        const dst = acquireTarget(ctx, ctx.width, ctx.height);
        gl.bindVertexArray(this.vao);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          releaseTarget(ctx, dst, ctx.width, ctx.height);
          throw new Error('[GradationStage] FBO incomplete');
        }
        gl.viewport(0, 0, ctx.width, ctx.height);
        gl.useProgram(this.applyProg!.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(this.aLoc.uSource, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, acc);
        gl.uniform1i(this.aLoc.uAcc, 1);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, brushTex ?? this.emptyTex!);
        gl.uniform1i(this.aLoc.uBrush, 2);
        gl.uniform2f(this.aLoc.uP1, g.x1, 1 - g.y1);
        gl.uniform2f(this.aLoc.uP2, g.x2, 1 - g.y2);
        gl.uniform1f(this.aLoc.uType, this.typeIndex(g.type));
        gl.uniform1f(this.aLoc.uApplyMode, subtract ? 2 : g.combine === 'intersect' ? 1 : 0);
        gl.uniform1f(this.aLoc.uInvert, invert);
        gl.uniform1f(this.aLoc.uExposure, g.exposure);
        gl.uniform1f(this.aLoc.uTemperature, g.temperature);
        gl.uniform1f(this.aLoc.uTint, g.tint);
        gl.uniform1f(this.aLoc.uSaturation, g.saturation ?? 0);
        gl.uniform1f(this.aLoc.uContrast, g.contrast ?? 0);
        gl.uniform1f(this.aLoc.uAccEv, accEv);
        gl.uniform3f(this.aLoc.uAccMul, accR, accG, accB);
        gl.uniform1f(this.aLoc.uAccSat, accSat);
        gl.uniform1f(this.aLoc.uAccCon, accCon);
        gl.uniform1f(this.aLoc.uLumaLo, g.lumaLo);
        gl.uniform1f(this.aLoc.uLumaHi, g.lumaHi);
        gl.uniform1f(this.aLoc.uLumaSoft, g.lumaSoft);
        gl.uniform1f(this.aLoc.uHueCenter, g.hueCenter);
        gl.uniform1f(this.aLoc.uHueRange, g.hueRange);
        gl.uniform1f(this.aLoc.uHueFeather, g.hueFeather);
        gl.uniform1f(this.aLoc.uFeather, g.feather ?? 0);
        gl.uniform1f(this.aLoc.uAspect, this.aspect);
        this.polyUniform(gl, this.aLoc, g);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        if (tex !== input) releaseTarget(ctx, tex, ctx.width, ctx.height);
        tex = dst;
      }

      // 2) 累积蒙版更新：形状以组合混合模式写入 acc
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, acc, 0);
      gl.viewport(0, 0, ctx.width, ctx.height);
      if (first && !subtract) {
        gl.disable(gl.BLEND);
      } else if (subtract) {
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_COLOR);
      } else if (g.combine === 'intersect') {
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
      } else {
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.MAX);
        gl.blendFunc(gl.ONE, gl.ONE);
      }
      this.bindShape(g, invert, tex, brushTex);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.ZERO);

      // 累积调整量（差集层不计入）
      if (!subtract) {
        accEv += g.exposure;
        accR *= 1.0 + g.temperature * 0.12;
        accB *= 1.0 - g.temperature * 0.12;
        accR *= 1.0 + g.tint * 0.10;
        accB *= 1.0 + g.tint * 0.10;
        accG *= 1.0 - g.tint * 0.10;
        // 饱和度乘子下限 0.05：保证差集求逆不除零（对应饱和度量下限 -0.95）
        accSat *= Math.max(1.0 + (g.saturation ?? 0), 0.05);
        // 同样下限 0.05：与饱和度量限一致，保证差集求逆不除零
        accCon *= Math.max(1.0 + (g.contrast ?? 0), 0.05);
      }
      first = false;
    }

    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    releaseTarget(ctx, acc, ctx.width, ctx.height);
    } // end masks.length > 0

    // 智能蒙版会话内实时预览（不进撤销栈/工程），在已累积蒙版之后再叠加一次选区调整
    if (sessionOn) {
      const prev = tex;
      tex = this.applySession(ctx, tex);
      if (prev !== input) releaseTarget(ctx, prev, ctx.width, ctx.height);
    }
    return tex;
  }

  destroy(): void {
    if (!this.gl) return;
    for (const tex of this.aiTexCache.values()) this.gl.deleteTexture(tex);
    this.aiTexCache.clear();
    if (this.sessionTex) this.gl.deleteTexture(this.sessionTex);
    this.sessionTex = null;
    this.sessionMask = null;
    this.sessionDirty = false;
    if (this.vbo) this.gl.deleteBuffer(this.vbo);
    if (this.vao) this.gl.deleteVertexArray(this.vao);
    if (this.fbo) this.gl.deleteFramebuffer(this.fbo);
    if (this.shapeProg) this.gl.deleteProgram(this.shapeProg.program);
    if (this.applyProg) this.gl.deleteProgram(this.applyProg.program);
    if (this.brushProg) this.gl.deleteProgram(this.brushProg.program);
    if (this.brushVao) this.gl.deleteVertexArray(this.brushVao);
    if (this.brushVbo) this.gl.deleteBuffer(this.brushVbo);
    if (this.emptyTex) this.gl.deleteTexture(this.emptyTex);
    this.vbo = null;
    this.vao = null;
    this.fbo = null;
    this.shapeProg = null;
    this.applyProg = null;
    this.brushProg = null;
    this.brushVao = null;
    this.brushVbo = null;
    this.emptyTex = null;
    this.sLoc = {};
    this.aLoc = {};
    this.bLoc = {};
    this.bAspectLoc = null;
    this.gl = null;
  }
}

/** 笔画 → 胶囊四边形顶点（纵横比修正空间；6 顶点/线段；单点=圆点） */
function brushVerts(strokes: MaskStroke[], aspect: number): Float32Array {
  const out: number[] = [];
  for (const st of strokes) {
    const pts = st.pts.length === 1 ? [st.pts[0], st.pts[0]] : st.pts;
    const uv = pts.map(([x, y]) => [x * aspect, 1 - y]);
    for (let i = 0; i + 1 < uv.length; i++) {
      const [ax, ay] = uv[i];
      const [bx, by] = uv[i + 1];
      let dx = bx - ax;
      let dy = by - ay;
      const dl = Math.hypot(dx, dy);
      if (dl < 1e-5) continue;
      dx /= dl;
      dy /= dl;
      const px = -dy * st.radius;
      const py = dx * st.radius;
      const rr = st.radius;
      const corners: Array<[number, number]> = [
        [ax + px + dx * rr, ay + py + dy * rr],
        [ax - px + dx * rr, ay - py + dy * rr],
        [bx + px - dx * rr, by + py - dy * rr],
        [bx - px - dx * rr, by - py - dy * rr],
      ];
      for (const [cx, cy] of [corners[0], corners[1], corners[2], corners[1], corners[3], corners[2]]) {
        out.push(cx, cy, ax, ay, bx, by, st.radius, st.hardness);
      }
    }
  }
  return new Float32Array(out);
}
