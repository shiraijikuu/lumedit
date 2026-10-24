// 软打样 + 色域警告：预览专用，绝不进导出。
//
// 做法：把最终显示值解码回线性 → 转到目标色彩空间 → 裁到合法范围 → 转回来重新编码。
// 被裁掉（或被量化挪动）的部分就是目标设备印不出来的颜色，往返后与原始值偏离超过
// 阈值即判定为色域外，按洋红高亮。
//
// 说明：这是「无 ICC 的矩阵近似」——Adobe RGB / Display P3 用的是标准原色矩阵，
// CMYK 用的是朴素 GCR 分离（无黑版曲线、无总墨量限制、无纸张特性）。它回答的是
// 「哪里有风险」，不是色彩管理，不能替代 ICC 打样。
import type { RenderStage, RenderContext } from '../RenderStage';
import type { EditParams, SoftProofTarget } from '@/types/EditParams';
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

const FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform int uTarget;      // 0=srgb 1=adobe-rgb 2=display-p3 3=cmyk
uniform float uGamut;     // 是否高亮色域外
uniform mat3 uXyzToTarget;
uniform mat3 uTargetToXyz;
uniform mat3 uSrgbToXyz;
uniform mat3 uXyzToSrgb;
${SRGB_TRANSFER_GLSL}

// 刻意**不做 8bit 量化**：量化误差（尤其 K 通道在暗部）会被误判成「印不出来」，
// 而色域是连续空间的事、位深是另一件事（导出格式里已经能选）。这里只判真正的裁切。

// UCR 分离：K 取「最亮通道的补」，CMY 按比例从剩余量里出。
// 再叠两条真实约束——总墨量上限（TIC 290%，超了只能减 CMY）与 8bit 量化。
// 注意这个模型是**乐观**的：它假设理想油墨（Beer 定律），不做网点扩大与纸白，
// 所以会**漏报**一部分（纯 sRGB 红/绿/蓝其实印不太准，这里不报）。
// 真正稳定报出来的是「深而饱和的暗部」——印刷的实际死穴。
vec4 rgbToCmyk(vec3 lin) {
  float mx = max(max(lin.r, lin.g), lin.b);
  float k = 1.0 - mx;
  float d = max(mx, 1e-4);
  return vec4((mx - lin.r) / d, (mx - lin.g) / d, (mx - lin.b) / d, k);
}
vec3 cmykToRgb(vec4 c) {
  float w = 1.0 - c.w;
  return vec3((1.0 - c.x) * w, (1.0 - c.y) * w, (1.0 - c.z) * w);
}

// 往返一次：进目标空间 → 裁到合法范围 → 量化 → 回线性
vec3 roundTrip(vec3 lin) {
  if (uTarget == 3) {
    vec4 c = clamp(rgbToCmyk(lin), 0.0, 1.0);
    // 总墨量上限：超了只能压 CMY（K 不动，否则纯黑会浮成深灰）
    float s = c.x + c.y + c.z + c.w;
    if (s > 2.9) {
      float f = min(1.0, max(2.9 - c.w, 0.0) / max(c.x + c.y + c.z, 1e-4));
      c.x *= f; c.y *= f; c.z *= f;
    }
    return cmykToRgb(c);
  }
  if (uTarget == 0) return lin;
  // 进目标空间 → 裁到合法立方体 → 回来。被裁掉的就是目标设备印不出来的颜色
  vec3 tgt = clamp(uXyzToTarget * (uSrgbToXyz * lin), 0.0, 1.0);
  return uXyzToSrgb * (uTargetToXyz * tgt);
}

void main() {
  vec4 src = texture(uSource, vTexCoord);
  vec3 enc = src.rgb;
  vec3 lin = srgbToLinear(enc);
  vec3 back = roundTrip(lin);
  vec3 outEnc = linearToSrgb(clamp(back, 0.0, 1.0));
  if (uGamut > 0.5) {
    // 在编码域比差值：和「人眼能不能看出区别」对齐，暗部不会被线性差放大。
    // 阈值 0.5/255 —— 不做量化后，色域内的往返在数学上是精确的（灰 = 纯 K、原色 = 单/双墨，
    // 都能原样回来），噪声地板只有 float 误差，所以可以是「有没有偏离」这种严格判定。
    vec3 diff = abs(outEnc - enc);
    float d = max(max(diff.r, diff.g), diff.b);
    if (d > 0.002) {
      outEnc = mix(outEnc, vec3(1.0, 0.0, 1.0), 0.85);
    }
  }
  outColor = vec4(clamp(outEnc, 0.0, 1.0), src.a);
}`;

type Mat3 = number[][];

function mul(a: Mat3, b: Mat3): Mat3 {
  const out: Mat3 = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let k = 0; k < 3; k++) s += a[r][k] * b[k][c];
      out[r][c] = s;
    }
  }
  return out;
}

function inv(m: Mat3): Mat3 {
  const [a, b, c] = m[0];
  const [d, e, f] = m[1];
  const [g, h, i] = m[2];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const s = 1 / (det || 1e-12);
  return [
    [A * s, -(b * i - c * h) * s, (b * f - c * e) * s],
    [B * s, (a * i - c * g) * s, -(a * f - c * d) * s],
    [C * s, -(a * h - b * g) * s, (a * e - b * d) * s],
  ];
}

/** GLSL mat3 按列存储：把行主序矩阵摊成 column-major 数组 */
function flatten(m: Mat3): Float32Array {
  return new Float32Array([m[0][0], m[1][0], m[2][0], m[0][1], m[1][1], m[2][1], m[0][2], m[1][2], m[2][2]]);
}

const SRGB_TO_XYZ: Mat3 = [
  [0.4123908, 0.3575843, 0.1804808],
  [0.212639, 0.7151687, 0.0721923],
  [0.0193308, 0.1191948, 0.9505322],
];
const XYZ_TO_SRGB: Mat3 = [
  [3.2409699, -1.5373832, -0.4986108],
  [-0.9692436, 1.8759675, 0.0415551],
  [0.0556301, -0.203977, 1.0569715],
];
const ADOBE_TO_XYZ: Mat3 = [
  [0.5767309, 0.185554, 0.1881852],
  [0.2973769, 0.6273491, 0.0752741],
  [0.0270343, 0.0706872, 0.9911085],
];
const P3_TO_XYZ: Mat3 = [
  [0.4865709, 0.2656677, 0.1982173],
  [0.2289746, 0.6917385, 0.0792869],
  [0.0, 0.0451134, 1.0439444],
];

const XYZ_TO_TARGET: Record<SoftProofTarget, Mat3> = {
  srgb: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  'adobe-rgb': inv(ADOBE_TO_XYZ),
  'display-p3': inv(P3_TO_XYZ),
  cmyk: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
};
const TARGET_TO_XYZ: Record<SoftProofTarget, Mat3> = {
  srgb: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  'adobe-rgb': ADOBE_TO_XYZ,
  'display-p3': P3_TO_XYZ,
  cmyk: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
};

const TARGET_INDEX: Record<SoftProofTarget, number> = { srgb: 0, 'adobe-rgb': 1, 'display-p3': 2, cmyk: 3 };

export class SoftProofStage implements RenderStage {
  public readonly name = 'softProof';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private mats: Record<string, Float32Array> = {};

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'SoftProofStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uTarget: this.bundle.uniform('uTarget'),
      uGamut: this.bundle.uniform('uGamut'),
      uXyzToTarget: this.bundle.uniform('uXyzToTarget'),
      uTargetToXyz: this.bundle.uniform('uTargetToXyz'),
      uSrgbToXyz: this.bundle.uniform('uSrgbToXyz'),
      uXyzToSrgb: this.bundle.uniform('uXyzToSrgb'),
    };
    this.mats = {
      srgbToXyz: flatten(SRGB_TO_XYZ),
      xyzToSrgb: flatten(XYZ_TO_SRGB),
    };
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    // 只认显式声明的预览上下文：软打样是「看」的辅助，绝不能污染出图
    if (ctx.purpose !== 'preview') return input;
    const sp = params.softProof;
    if (!sp?.enabled) return input;
    const target: SoftProofTarget =
      sp.target && sp.target in TARGET_INDEX ? sp.target : 'adobe-rgb';
    const gl = ctx.gl;
    this.ensure(gl);

    const { width, height } = ctx;
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[SoftProofStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.uniform1i(this.loc.uTarget, TARGET_INDEX[target]);
    gl.uniform1f(this.loc.uGamut, sp.gamutWarning === false ? 0 : 1);
    gl.uniformMatrix3fv(this.loc.uXyzToTarget, false, flatten(XYZ_TO_TARGET[target]));
    gl.uniformMatrix3fv(this.loc.uTargetToXyz, false, flatten(TARGET_TO_XYZ[target]));
    gl.uniformMatrix3fv(this.loc.uSrgbToXyz, false, this.mats.srgbToXyz);
    gl.uniformMatrix3fv(this.loc.uXyzToSrgb, false, this.mats.xyzToSrgb);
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
    this.mats = {};
    this.gl = null;
  }
}

/** 供测试/文档使用：目标空间的标准原色矩阵（行主序） */
export const SOFT_PROOF_MATRICES = {
  SRGB_TO_XYZ,
  XYZ_TO_SRGB,
  ADOBE_TO_XYZ,
  P3_TO_XYZ,
  mul,
  inv,
};
