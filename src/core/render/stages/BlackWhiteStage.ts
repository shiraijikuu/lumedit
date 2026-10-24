// 黑白（对标 Compositor / Photoshop 的 Black & White）：
// 不是简单去饱和，而是 Photoshop 的六色权重混合——把颜色拆成「它包含的灰」+ 主色（红/绿/蓝）
// + 次色（黄/青/品），六段各有独立权重，所以能单独压暗蓝天或提亮肤色。
// 参考 Compositor Rendering/AdjustPixels.h：纯红在默认 40% 权重下输出 40% 灰，与 PS 一致。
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
uniform float uWeights[6];   // 红 / 黄 / 绿 / 青 / 蓝 / 品
uniform float uMix;
uniform float uTint;         // 0/1 是否为灰度着色
uniform float uTintHue;      // 0~360
uniform float uTintSat;      // 0~1

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

// Photoshop 式黑白：灰度基底（min 通道）+ 彩度按色相在相邻两色权重间插值
float psBlackWhite(vec3 c) {
  float maxc = max(max(c.r, c.g), c.b);
  float minc = min(min(c.r, c.g), c.b);
  float chroma = maxc - minc;
  if (chroma <= 1e-6) return minc;
  float h;
  if (c.r >= c.g && c.r >= c.b) h = (c.g - c.b) / chroma;
  else if (c.g >= c.r && c.g >= c.b) h = (c.b - c.r) / chroma + 2.0;
  else h = (c.r - c.g) / chroma + 4.0;
  h *= 60.0;
  if (h < 0.0) h += 360.0;
  if (h >= 360.0) h -= 360.0;
  float sector = h / 60.0;
  int i = int(floor(sector));
  if (i > 5) i = 5;
  if (i < 0) i = 0;
  float f = sector - floor(sector);
  float wi = uWeights[i];
  float wj = uWeights[i == 5 ? 0 : i + 1];
  return minc + chroma * (wi + (wj - wi) * f);
}

void main() {
  vec4 src = texture(uSource, vTexCoord);
  float g = clamp(psBlackWhite(src.rgb), 0.0, 1.0);
  vec3 bw = vec3(g);
  if (uTint > 0.5) {
    bw = hsv2rgb(vec3(uTintHue / 360.0, uTintSat, g));
  }
  outColor = vec4(mix(src.rgb, bw, uMix), src.a);
}`;

export class BlackWhiteStage implements RenderStage {
  public readonly name = 'blackWhite';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'BlackWhiteStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uWeights: this.bundle.uniform('uWeights[0]'),
      uMix: this.bundle.uniform('uMix'),
      uTint: this.bundle.uniform('uTint'),
      uTintHue: this.bundle.uniform('uTintHue'),
      uTintSat: this.bundle.uniform('uTintSat'),
    };
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const bw = params.blackWhite;
    if (!bw?.enabled) return input;
    const gl = ctx.gl;
    this.ensure(gl);

    const w = bw.weights && bw.weights.length === 6 ? bw.weights : [0.4, 0.6, 0.4, 0.6, 0.2, 0.8];
    const { width, height } = ctx;
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[BlackWhiteStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.uniform1fv(this.loc.uWeights, new Float32Array(w));
    gl.uniform1f(this.loc.uMix, bw.mix);
    gl.uniform1f(this.loc.uTint, bw.tint ? 1 : 0);
    gl.uniform1f(this.loc.uTintHue, bw.tintHue);
    gl.uniform1f(this.loc.uTintSat, bw.tintSaturation);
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
