import type { RenderStage, RenderContext } from '../RenderStage';
import type { EditParams, OutputGamut, ToneMapOperator } from '@/types/EditParams';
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

// 输出色彩管理：场景线性曝光 → 场景→显示 tone map（none/ACES/filmic/AgX/Reinhard）
// → HDR 时转目标色域并做 PQ/HLG 编码，SDR 编码回 sRGB。
const FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform float uExposure;
uniform int uOp;
uniform int uHdr;
uniform mat3 uRec709ToXyz;
uniform mat3 uXyzToGamut;
uniform float uHdrScale;
uniform float uDither;
${SRGB_TRANSFER_GLSL}

// 白噪声：用于 8bit 输出抖动。平滑渐变（天空、影棚背景）量化到 8bit 时会出现色带，
// 在量化前叠加 ±0.5/255 的噪声可把色带打散成人眼不可见的颗粒。
float ditherNoise(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

// ACES (Narkowicz fitted)
vec3 tmACES(vec3 x) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
// Filmic (GTM / Unreal-style)
vec3 tmFilmic(vec3 x) {
  vec3 c = max(vec3(0.0), x - 0.004);
  return (c * (6.2 * c + 0.5)) / (c * (6.2 * c + 1.7) + 0.06);
}
// AgX 近似：log2 sigmoid，柔和肩部、自然去饱和
vec3 tmAgX(vec3 x) {
  vec3 c = log2(max(x, 1e-4));
  c = c * 0.59 + 0.52;
  return smoothstep(0.0, 1.0, c);
}
vec3 tmReinhard(vec3 x) { return x / (1.0 + x); }

vec3 tonemap(vec3 x, int op) {
  if (op == 1) return tmACES(x);
  if (op == 2) return tmFilmic(x);
  if (op == 3) return tmAgX(x);
  if (op == 4) return tmReinhard(x);
  return clamp(x, 0.0, 1.0);
}

// PQ ST.2084（1 = 10000 nit）
float pqEncode(float L) {
  const float m1 = 0.1593017578125, m2 = 78.84375;
  const float c1 = 0.8359375, c2 = 18.8515625, c3 = 18.6875;
  float Lm = pow(max(L, 0.0), m1);
  return pow((c1 + c2 * Lm) / (1.0 + c3 * Lm), m2);
}
// HLG ARIB STD-B67 OETF
float hlgEncode(float x) {
  const float a = 0.17883277, b = 0.28466892, c = 0.55991073;
  return x <= 1.0 / 12.0 ? sqrt(max(3.0 * x, 0.0)) : a * log(max(12.0 * x - b, 1e-4)) + c;
}

void main() {
  vec4 src = texture(uSource, vTexCoord);
  vec3 lin = srgbToLinear(src.rgb);
  lin *= exp2(uExposure);
  vec3 disp = tonemap(lin, uOp);

  vec3 outc;
  if (uHdr == 0) {
    outc = linearToSrgb(disp);
  } else {
    // HDR：Rec709 显示线性 → XYZ → 目标色域
    vec3 wide = uXyzToGamut * (uRec709ToXyz * disp);
    if (uHdr == 1) {
      outc = vec3(pqEncode(wide.r * uHdrScale), pqEncode(wide.g * uHdrScale), pqEncode(wide.b * uHdrScale));
    } else {
      outc = vec3(hlgEncode(wide.r), hlgEncode(wide.g), hlgEncode(wide.b));
    }
  }
  // 抖动：量化到 8bit 之前叠加白噪声，打散色带
  if (uDither > 0.5) {
    outc += (ditherNoise(gl_FragCoord.xy) - 0.5) / 255.0;
  }
  outColor = vec4(outc, src.a);
}`;

const TONE_OPS: ToneMapOperator[] = ['none', 'aces', 'filmic', 'agx', 'reinhard'];

// 线性 RGB→XYZ（column-major）
const M709_TO_XYZ = [
  0.4123908, 0.212639, 0.0193308, 0.3575843, 0.7151687, 0.1191948, 0.1804808, 0.0721923, 0.9505322,
];
const XYZ_TO_P3 = [
  2.4934969, -0.829489, 0.0358458, -0.9313836, 1.7626641, -0.0761724, -0.4027108, 0.0236247, 0.9568845,
];
const XYZ_TO_ADOBE = [
  2.0415879, -0.9692436, 0.0134443, -0.5650069, 1.8759675, -0.1183624, -0.3447314, 0.0415551, 1.0151775,
];
const XYZ_TO_2020 = [
  1.7166512, -0.6666844, 0.0176399, -0.3556708, 1.6164812, -0.0427706, -0.2533663, 0.0157685, 0.9421031,
];

function gamutMatrix(g: OutputGamut): number[] {
  if (g === 'display-p3') return XYZ_TO_P3;
  if (g === 'adobe-rgb') return XYZ_TO_ADOBE;
  if (g === 'rec2020') return XYZ_TO_2020;
  // sRGB 用 Rec709 逆矩阵
  return [3.2409699, -0.9692436, 0.0556301, -1.5373832, 1.8759675, -0.203977, -0.4986108, 0.0415551, 1.0569715];
}

export class OutputStage implements RenderStage {
  public readonly name = 'output';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'OutputStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uExposure: this.bundle.uniform('uExposure'),
      uOp: this.bundle.uniform('uOp'),
      uHdr: this.bundle.uniform('uHdr'),
      uRec709ToXyz: this.bundle.uniform('uRec709ToXyz'),
      uXyzToGamut: this.bundle.uniform('uXyzToGamut'),
      uHdrScale: this.bundle.uniform('uHdrScale'),
      uDither: this.bundle.uniform('uDither'),
    };
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const o = params.output;
    if (!o) return input;
    const isActive =
      o.toneOp !== 'none' || o.exposure !== 0 || o.hdr !== 'off' || o.dither === true;
    if (!isActive) return input;
    const gl = ctx.gl;
    this.ensure(gl);
    const { width, height } = ctx;

    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[OutputStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);

    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.uniform1f(this.loc.uExposure, o.exposure);
    gl.uniform1i(this.loc.uOp, TONE_OPS.indexOf(o.toneOp));
    gl.uniform1i(this.loc.uHdr, o.hdr === 'off' ? 0 : o.hdr === 'pq' ? 1 : 2);
    gl.uniformMatrix3fv(this.loc.uRec709ToXyz, false, M709_TO_XYZ);
    gl.uniformMatrix3fv(this.loc.uXyzToGamut, false, gamutMatrix(o.gamut));
    // PQ：SDR 参考白（1.0 display-linear）映射到约 203 nit → 0.203*... 用 0.26 让高光到 ~1000nit
    gl.uniform1f(this.loc.uHdrScale, 0.26);
    gl.uniform1f(this.loc.uDither, o.dither ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.useProgram(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return dst;
  }

  destroy(): void {
    if (!this.gl) return;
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
