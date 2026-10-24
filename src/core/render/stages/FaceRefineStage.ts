import type { RenderStage, RenderContext } from '../RenderStage';
import type { EditParams } from '@/types/EditParams';
import {
  attachTextureToFBO,
  createFullscreenQuad,
  createProgram,
  createRGBA8Texture,
  type ProgramBundle,
} from '../gpuUtils';
import { acquireTarget, releaseTarget } from '../texturePool';
import type { AiMaskProvider } from './GradationStage';

const VERT = /* glsl */ `#version 300 es
in vec2 aPos;
out vec2 vTexCoord;
void main() {
  vTexCoord = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// 人脸精修：label map（0~18）3x3 软分区 → 皮肤磨皮/提亮/色调饱和、亮眼/眼部锐化、
// 眉加深、唇色（色相/饱和/明度）、面部对比、腮红。
//
// 两个关键设计（都是实测倒逼出来的）：
// 1) 保边多尺度磨皮。原来只有半径 1px 的 3×3，在 6000px 长边上等于没磨皮
//    （实测皮肤区均值 Δ 仅 0.82/255）。现改为半径随长边归一化 + 8 方向 × 2 环采样，
//    并用亮度差做保边权重，避免糊掉睫毛/唇缘/发丝。
// 2) 几何先验兜底。实拍人像上 face-parsing 的「眉」「唇」类经常整张图为 0
//    （实测 8 张漫展人像，眉类 100% 为 0.00%），对应滑块数学上恒等于零。
//    因此用回传的人脸框，在"脸框上带/下带 + label 判为皮肤"处补一个软权重。
const FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform sampler2D uFace;
uniform vec2 uTexel;
uniform vec2 uFacePx;
uniform vec4 uFaceRect;
uniform float uHasRect;
// 5 关键点（右眼/左眼/鼻尖/右嘴角/左嘴角），归一化 0..1、y 轴向下；uHasLm=0 时忽略
uniform vec2 uLm[5];
uniform float uHasLm;
uniform float uBlurR;
uniform float uSmooth;
uniform float uGlow;
uniform float uSkinTone;
uniform float uSkinSat;
uniform float uBrightEye;
uniform float uSharpEye;
uniform float uLipHue;
uniform float uLipSat;
uniform float uLipBright;
uniform float uDarkBrow;
uniform float uFaceContrast;
uniform float uBlush;
uniform float uFreqSep;
uniform float uTexKeep;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

vec3 rgb2hsl(vec3 c) {
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float l = (mx + mn) * 0.5;
  float h = 0.0;
  float s = 0.0;
  float d = mx - mn;
  if (d > 1e-5) {
    s = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn);
    if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
    else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
    h /= 6.0;
  }
  return vec3(h, s, l);
}
float hue2rgb(float p, float q, float t) {
  if (t < 0.0) t += 1.0;
  if (t > 1.0) t -= 1.0;
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}
vec3 hsl2rgb(vec3 hsl) {
  float h = hsl.x;
  float s = hsl.y;
  float l = hsl.z;
  if (s == 0.0) return vec3(l);
  float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
  float p = 2.0 * l - q;
  return vec3(hue2rgb(p, q, h + 1.0 / 3.0), hue2rgb(p, q, h), hue2rgb(p, q, h - 1.0 / 3.0));
}

// 3x3 高斯：眼部 USM 的高频基准
vec3 gauss3(vec2 uv) {
  vec3 c = vec3(0.0);
  c += texture(uSource, uv + uTexel * vec2(-1.0, -1.0)).rgb * 1.0;
  c += texture(uSource, uv + uTexel * vec2(0.0, -1.0)).rgb * 2.0;
  c += texture(uSource, uv + uTexel * vec2(1.0, -1.0)).rgb * 1.0;
  c += texture(uSource, uv + uTexel * vec2(-1.0, 0.0)).rgb * 2.0;
  c += texture(uSource, uv).rgb * 4.0;
  c += texture(uSource, uv + uTexel * vec2(1.0, 0.0)).rgb * 2.0;
  c += texture(uSource, uv + uTexel * vec2(-1.0, 1.0)).rgb * 1.0;
  c += texture(uSource, uv + uTexel * vec2(0.0, 1.0)).rgb * 2.0;
  c += texture(uSource, uv + uTexel * vec2(1.0, 1.0)).rgb * 1.0;
  return c / 16.0;
}

// 保边多尺度模糊：12 方向 × 2 环（r / 2.2r）+ 中心，共 25 taps。
// 亮度差越大权重越低 → 保留睫毛、唇缘、发丝等高频边界。
vec3 skinBlur(vec2 uv, float r, float centerL) {
  vec3 sum = texture(uSource, uv).rgb;
  float wsum = 1.0;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 0.5235987756; // PI/6
    vec2 dir = vec2(cos(a), sin(a));
    for (int k = 0; k < 2; k++) {
      float rr = (k == 0) ? r : r * 2.2;
      vec3 c = texture(uSource, uv + dir * uTexel * rr).rgb;
      float dl = luma(c) - centerL;
      float w = exp(-dl * dl * 90.0) * ((k == 0) ? 1.0 : 0.55);
      sum += c * w;
      wsum += w;
    }
  }
  return sum / wsum;
}

// 以 c 为中心、r 为半径的软椭圆选区（1=中心，0=边缘外）
float ellipseMask(vec2 uv, vec2 c, vec2 r) {
  return 1.0 - smoothstep(0.70, 1.0, length((uv - c) / max(r, vec2(1e-5))));
}

void main() {
  vec2 uv = vTexCoord;
  vec4 base = texture(uSource, uv);
  vec3 col = base.rgb;

  // label map 3x3 软分区
  float cSkin = 0.0;
  float cEye = 0.0;
  float cBrow = 0.0;
  float cLip = 0.0;
  for (int xi = -1; xi <= 1; xi++) {
    for (int yi = -1; yi <= 1; yi++) {
      float l = round(texture(uFace, uv + vec2(float(xi), float(yi)) * uFacePx).r * 255.0);
      cSkin += (l == 1.0 || l == 2.0 || l == 17.0) ? 1.0 : 0.0;
      cEye += (l == 3.0 || l == 4.0 || l == 5.0) ? 1.0 : 0.0;
      cBrow += (l == 6.0 || l == 7.0) ? 1.0 : 0.0;
      cLip += (l >= 10.0 && l <= 12.0) ? 1.0 : 0.0;
    }
  }
  cSkin /= 9.0;
  cEye /= 9.0;
  cBrow /= 9.0;
  cLip /= 9.0;

  // ---- 几何先验：脸框内的相对坐标（fuv.y: 0=下巴, 1=额头） ----
  vec2 fuv = (uv - uFaceRect.xy) / max(uFaceRect.zw, vec2(1e-4));
  vec2 em = vec2(0.06);
  float inFace = uHasRect
    * smoothstep(0.0, em.x, fuv.x) * smoothstep(0.0, em.x, 1.0 - fuv.x)
    * smoothstep(0.0, em.y, fuv.y) * smoothstep(0.0, em.y, 1.0 - fuv.y);
  float cxMask = 1.0 - smoothstep(0.30, 0.45, abs(fuv.x - 0.5));
  // 只在 label 判为脸部的位置生效，避免在头发/衣服上乱涂。
  // 但实拍人像（尤其 cosplay）里假发/刘海/手会遮住眉唇，标签稀疏时 faceGate 归零，
  // 导致"唇色/眉"滑块数学上恒等于零。人脸框可信时（检测模型实测五官 100% 落在框内）
  // 用框内信任度兜底，保证先验至少以 0.4 的强度生效。
  float faceGate = max(smoothstep(0.0, 0.35, max(cSkin, max(cBrow, cLip))), inFace * 0.40);
  float browBand = smoothstep(0.64, 0.71, fuv.y) * (1.0 - smoothstep(0.79, 0.86, fuv.y)) * cxMask;
  float lipBand = smoothstep(0.18, 0.24, fuv.y) * (1.0 - smoothstep(0.30, 0.37, fuv.y)) * cxMask;
  float eyeBand = smoothstep(0.47, 0.55, fuv.y) * (1.0 - smoothstep(0.65, 0.73, fuv.y))
    * smoothstep(0.05, 0.15, abs(fuv.x - 0.5)) * (1.0 - smoothstep(0.26, 0.38, abs(fuv.x - 0.5)));
  float prior = inFace * faceGate;
  // 检测到就用检测结果，检测不到才退化到先验（权重压低，避免过度）
  float wBrow = max(cBrow, prior * browBand * 0.70);
  float wLip = max(cLip, prior * lipBand * 0.70);
  float wEye = max(cEye, prior * eyeBand * 0.50);

  // ---- 关键点精确选区（YuNet 5 点）----
  // 横向解剖带只约束"高度"，无法反映左右眼间距/嘴角位置；侧脸或低头时带内会落到鼻梁、脸颊上。
  // 有了关键点就把每个器官收窄成以关键点为中心的软椭圆，比 band 贴合得多。
  // 与 band 取 max：关键点可用时椭圆占优，不可用时自动退回 band。
  if (uHasLm > 0.5) {
    vec2 fr = uFaceRect.zw;
    // 眼：分别以左右眼关键点为中心
    float eW = 0.16 * fr.x;
    float eH = 0.10 * fr.y;
    float eyeLm = max(ellipseMask(uv, uLm[0], vec2(eW, eH)), ellipseMask(uv, uLm[1], vec2(eW, eH)));
    // 眉：位于眼上方约 0.11 倍脸高处（解剖比例，与标定的眉 y≈0.26 / 眼 y≈0.365 差一致）
    vec2 up = vec2(0.0, 0.11 * fr.y);
    float brW = 0.17 * fr.x;
    float brH = 0.075 * fr.y;
    float browLm = max(ellipseMask(uv, uLm[0] + up, vec2(brW, brH)),
                       ellipseMask(uv, uLm[1] + up, vec2(brW, brH)));
    // 唇：以两嘴角中点为心，宽度随实际嘴角间距自适应
    vec2 lipC = (uLm[3] + uLm[4]) * 0.5;
    float lipW = max(length(uLm[4] - uLm[3]) * 0.95, 0.14 * fr.x);
    float lipLm = ellipseMask(uv, lipC, vec2(lipW, 0.095 * fr.y));
    wEye = max(wEye, eyeLm * faceGate * 0.55);
    wLip = max(wLip, lipLm * faceGate * 0.75);
    wBrow = max(wBrow, browLm * faceGate * 0.75);
  }

  // ---- 中性灰 / 频率分离磨皮（对标像素蛋糕）----
  // 低频层承载光影与颜色，高频层承载毛孔与纹理。
  // 磨皮策略：
  //   lowFreq  = 用原图（uSource）大半径保边模糊得到——保留光照、滤掉高频瑕疵
  //   highFreq = 原图减 lowFreq（高频残差）
  //   lowSmooth= 用原图小半径保边模糊、参考 lowFreq 亮度作边缘阈值——去除"光影级"瑕疵
  //   重建     = mix(lowFreq, lowSmooth, freqSep) + highFreq * textureKeep
  // ⚠️ lowSmooth 仍是 skinBlur(uSource, …) 不是 skinBlur(lowFreq, …)：
  //   实现细节是"以 lowFreq 亮度为权重参考、对原图做小半径保边模糊"，
  //   与"对低频层再平滑一次"的效果接近但实现路径不同（见 DeepSeek v4.1 质疑 + HANDOFF 7.3）。
  if (uFreqSep > 0.001) {
    vec3 lowFreq = skinBlur(uv, uBlurR * 3.0, luma(base.rgb));
    vec3 highFreq = base.rgb - lowFreq;
    vec3 lowSmooth = skinBlur(uv, uBlurR * 0.8, luma(lowFreq));
    vec3 freqCol = mix(lowFreq, lowSmooth, uFreqSep) + highFreq * mix(1.0, uTexKeep, uFreqSep);
    col = mix(col, freqCol, cSkin);
  }

  // 磨皮（保边多尺度）
  if (uSmooth > 0.001) {
    vec3 bSkin = skinBlur(uv, uBlurR, luma(base.rgb));
    col = mix(col, bSkin, cSkin * uSmooth * 0.85);
  }
  // 面部提亮（保护高光）
  col += cSkin * uGlow * 0.16 * (1.0 - smoothstep(0.7, 1.0, luma(col)));
  // 亮眼
  col = mix(col, min(col * 1.22, vec3(1.0)), wEye * uBrightEye * 0.7);
  // 眼部锐化（USM）
  if (uSharpEye > 0.001) {
    vec3 bFine = gauss3(uv);
    float high = luma(base.rgb) - luma(bFine);
    col += vec3(high * wEye * uSharpEye * 2.0);
  }
  // 眉加深
  col *= 1.0 - wBrow * uDarkBrow * 0.32;
  // 面部对比
  col += (luma(col) - 0.5) * cSkin * uFaceContrast * 0.5;
  // 腮红（皮肤红润）
  col += vec3(0.14, 0.04, 0.03) * cSkin * uBlush * 0.5;

  // HSL 域：皮肤色调/饱和、唇色
  vec3 hsl = rgb2hsl(col);
  hsl.x = fract(hsl.x + cSkin * uSkinTone * 0.03 + wLip * uLipHue * 0.08);
  hsl.y = clamp(hsl.y * (1.0 + cSkin * uSkinSat * 0.5) + wLip * uLipSat * 0.25, 0.0, 1.0);
  hsl.z = clamp(hsl.z + wLip * uLipBright * 0.12, 0.0, 1.0);
  col = hsl2rgb(hsl);

  outColor = vec4(clamp(col, 0.0, 1.0), base.a);
}`;

export class FaceRefineStage implements RenderStage {
  public readonly name = 'faceRefine';
  private readonly getFace: AiMaskProvider;
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private faceTex = new Map<string, WebGLTexture>();
  private faceSize = 1024;

  constructor(getFace: AiMaskProvider = () => null) {
    this.getFace = getFace;
  }

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'FaceRefineStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    const keys = [
      'uSource', 'uFace', 'uTexel', 'uFacePx', 'uFaceRect', 'uHasRect', 'uBlurR',
      'uSmooth', 'uGlow', 'uSkinTone', 'uSkinSat',
      'uBrightEye', 'uSharpEye', 'uLipHue', 'uLipSat', 'uLipBright', 'uDarkBrow', 'uFaceContrast', 'uBlush',
      'uLm', 'uHasLm', 'uFreqSep', 'uTexKeep',
    ];
    for (const k of keys) this.loc[k] = this.bundle.uniform(k);
  }

  private uploadFace(gl: WebGL2RenderingContext, key: string): WebGLTexture | null {
    const cached = this.faceTex.get(key);
    if (cached) return cached;
    const mask = this.getFace(key);
    if (!mask) return null;
    const size = Math.round(Math.sqrt(mask.length));
    this.faceSize = size;
    const tex = gl.createTexture();
    if (!tex) throw new Error('[FaceRefineStage] create face texture failed');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, size, size, 0, gl.RED, gl.UNSIGNED_BYTE, mask);
    // label map 必须 NEAREST：LINEAR 会在 8×8 标签块边界插值出并不存在的类别
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.faceTex.set(key, tex);
    return tex;
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const f = params.faceRefine;
    if (!f?.enabled || !f.faceSource) return input;
    const gl = ctx.gl;
    this.ensure(gl);
    const face = this.uploadFace(gl, f.faceSource);
    if (!face) return input;

    const { width, height } = ctx;
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[FaceRefineStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, face);
    gl.uniform1i(this.loc.uFace, 1);
    gl.uniform2f(this.loc.uTexel, 1 / width, 1 / height);
    gl.uniform2f(this.loc.uFacePx, 1 / this.faceSize, 1 / this.faceSize);
    // 人脸框：图像坐标（y 向下）→ uv 坐标（y 向上）
    const rect = f.faceRect;
    if (rect && rect[2] > 0 && rect[3] > 0) {
      gl.uniform4f(this.loc.uFaceRect, rect[0], 1 - (rect[1] + rect[3]), rect[2], rect[3]);
      gl.uniform1f(this.loc.uHasRect, 1);
    } else {
      gl.uniform4f(this.loc.uFaceRect, 0, 0, 1, 1);
      gl.uniform1f(this.loc.uHasRect, 0);
    }
    // 磨皮半径按分辨率归一化：长边 2000 → ~2.2px，6000 → ~6.7px
    gl.uniform1f(this.loc.uBlurR, Math.max(1.5, Math.min(8, Math.max(width, height) / 900)));
    gl.uniform1f(this.loc.uSmooth, f.smoothSkin);
    gl.uniform1f(this.loc.uGlow, f.faceGlow);
    gl.uniform1f(this.loc.uSkinTone, f.skinTone);
    gl.uniform1f(this.loc.uSkinSat, f.skinSaturation);
    gl.uniform1f(this.loc.uBrightEye, f.brightenEyes);
    gl.uniform1f(this.loc.uSharpEye, f.sharpenEyes);
    gl.uniform1f(this.loc.uLipHue, f.lipHue);
    gl.uniform1f(this.loc.uLipSat, f.lipSaturation);
    gl.uniform1f(this.loc.uLipBright, f.lipBrightness);
    gl.uniform1f(this.loc.uDarkBrow, f.darkenBrows);
    gl.uniform1f(this.loc.uFaceContrast, f.faceContrast);
    gl.uniform1f(this.loc.uBlush, f.blush);
    // 关键点：图像坐标（y 向下）→ uv 坐标（y 向上）。数组 uniform 用第一个元素的位置一次性上传。
    const lm = f.landmarks;
    if (lm && lm.length >= 10) {
      const flat = new Float32Array(10);
      for (let i = 0; i < 5; i++) {
        flat[i * 2] = lm[i * 2];
        flat[i * 2 + 1] = 1 - lm[i * 2 + 1];
      }
      gl.uniform2fv(this.loc.uLm, flat);
      gl.uniform1f(this.loc.uHasLm, 1);
    } else {
      gl.uniform1f(this.loc.uHasLm, 0);
    }
    gl.uniform1f(this.loc.uFreqSep, f.freqSeparation);
    gl.uniform1f(this.loc.uTexKeep, f.textureKeep);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.useProgram(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return dst;
  }

  destroy(): void {
    if (!this.gl) return;
    this.faceTex.forEach((t) => this.gl!.deleteTexture(t));
    this.faceTex.clear();
    if (this.vbo) this.gl.deleteBuffer(this.vbo);
    if (this.vao) this.gl.deleteVertexArray(this.vao);
    if (this.fbo) this.gl.deleteFramebuffer(this.fbo);
    if (this.bundle) this.gl.deleteProgram(this.bundle.program);
    this.vbo = null;
    this.vao = null;
    this.fbo = null;
    this.bundle = null;
    this.loc = {};
    this.gl = null;
  }
}
