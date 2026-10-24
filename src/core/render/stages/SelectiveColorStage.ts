// 可选颜色（Photoshop Selective Color）：按像素所属色系（红/黄/绿/青/蓝/洋红 + 白/中性/黑）
// 分别施加 CMYK 偏移。relative 按该分量现有量缩放（不会越过 0/1，Photoshop 默认），
// absolute 直接加减（跨色系迁移时更可预期，但容易撞到极值）。
// 色系判定用 HSL：饱和度低于阈值归白/中性/黑，其余按色相落入六个彩色扇区。
import type { RenderStage, RenderContext } from '../RenderStage';
import type { EditParams } from '@/types/EditParams';
import { SELECTIVE_HUES } from '@/types/EditParams';
import {
  attachTextureToFBO,
  createFullscreenQuad,
  createProgram,
  createRGBA8Texture,
  type ProgramBundle,
} from '../gpuUtils';
import { acquireTarget, releaseTarget } from '../texturePool';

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
uniform vec4 uInk[9];
uniform float uMethod;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

float hueDeg(vec3 c) {
  float mx = max(max(c.r, c.g), c.b);
  float mn = min(min(c.r, c.g), c.b);
  float d = mx - mn;
  if (d < 1e-5) return 0.0;
  float h;
  if (mx == c.r) h = mod((c.g - c.b) / d, 6.0);
  else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
  else h = (c.r - c.g) / d + 4.0;
  return h * 60.0;
}

int pickHue(vec3 rgb) {
  float mx = max(max(rgb.r, rgb.g), rgb.b);
  float mn = min(min(rgb.r, rgb.g), rgb.b);
  float sat = mx > 1e-4 ? (mx - mn) / mx : 0.0;
  float l = dot(rgb, LUMA);
  if (sat < 0.12) {
    if (l > 0.72) return 6;
    if (l < 0.28) return 8;
    return 7;
  }
  float h = hueDeg(rgb);
  if (h < 30.0 || h >= 330.0) return 0;
  if (h < 90.0) return 1;
  if (h < 150.0) return 2;
  if (h < 210.0) return 3;
  if (h < 270.0) return 4;
  return 5;
}

float applyInk(float v, float amt) {
  if (uMethod < 0.5) {
    return amt >= 0.0 ? v + amt * (1.0 - v) : v + amt * v;
  }
  return clamp(v + amt, 0.0, 1.0);
}

void main() {
  vec4 src = texture(uSource, vTexCoord);
  vec3 rgb = src.rgb;
  int idx = pickHue(rgb);
  vec4 ink = uInk[idx];
  // C = 1-R, M = 1-G, Y = 1-B（不计 K 的简化模型，已足够还原 Photoshop 的手感）
  vec3 cmy = vec3(1.0 - rgb.r, 1.0 - rgb.g, 1.0 - rgb.b);
  cmy.x = applyInk(cmy.x, ink.x);
  cmy.y = applyInk(cmy.y, ink.y);
  cmy.z = applyInk(cmy.z, ink.z);
  vec3 o = clamp(1.0 - cmy, 0.0, 1.0) - ink.w;
  outColor = vec4(clamp(o, 0.0, 1.0), src.a);
}`;

export class SelectiveColorStage implements RenderStage {
  public readonly name = 'selectiveColor';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private inkBuf = new Float32Array(SELECTIVE_HUES.length * 4);

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'SelectiveColorStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uInk: this.bundle.uniform('uInk[0]'),
      uMethod: this.bundle.uniform('uMethod'),
    };
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const sc = params.selectiveColor;
    if (!sc?.enabled) return input;
    const gl = ctx.gl;
    this.ensure(gl);

    // 全零（刚启用还没动任何色系）直接短路，避免多跑一趟全屏 pass
    let anyInk = false;
    for (let i = 0; i < SELECTIVE_HUES.length; i++) {
      const ink = sc.colors?.[SELECTIVE_HUES[i]];
      const c = (ink?.c ?? 0) / 100;
      const m = (ink?.m ?? 0) / 100;
      const y = (ink?.y ?? 0) / 100;
      const k = (ink?.k ?? 0) / 100;
      this.inkBuf[i * 4] = c;
      this.inkBuf[i * 4 + 1] = m;
      this.inkBuf[i * 4 + 2] = y;
      this.inkBuf[i * 4 + 3] = k;
      if (Math.abs(c) + Math.abs(m) + Math.abs(y) + Math.abs(k) > 1e-4) anyInk = true;
    }
    if (!anyInk) return input;

    const { width, height } = ctx;
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[SelectiveColorStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.uniform4fv(this.loc.uInk, this.inkBuf);
    gl.uniform1f(this.loc.uMethod, sc.method === 'absolute' ? 1 : 0);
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
