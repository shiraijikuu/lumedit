// 色阶（Photoshop Levels）：输入黑场 / 白场定动态范围，gamma 调中间调，输出黑场 / 白场压最终范围。
// 三个吸管（黑场 / 白场 / 灰场）由面板从画布取色后写回 inputBlack / inputWhite / gamma，
// 本 stage 只负责按值算，不含交互。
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
uniform float uInBlack;
uniform float uInWhite;
uniform float uGamma;
uniform float uOutBlack;
uniform float uOutWhite;
uniform vec3 uChInBlack;
uniform vec3 uChInWhite;
uniform vec3 uChGamma;
uniform vec3 uChOutBlack;
uniform vec3 uChOutWhite;

vec3 applyLevels(vec3 c, vec3 inBlack, vec3 inWhite, vec3 gamma, vec3 outBlack, vec3 outWhite) {
  vec3 span = max(vec3(1e-4), inWhite - inBlack);
  c = clamp((c - inBlack) / span, 0.0, 1.0);
  c = pow(c, gamma);
  return outBlack + c * (outWhite - outBlack);
}

void main() {
  vec4 src = texture(uSource, vTexCoord);
  vec3 c = applyLevels(src.rgb, vec3(uInBlack), vec3(uInWhite), vec3(uGamma), vec3(uOutBlack), vec3(uOutWhite));
  c = applyLevels(c, uChInBlack, uChInWhite, uChGamma, uChOutBlack, uChOutWhite);
  outColor = vec4(clamp(c, 0.0, 1.0), src.a);
}`;

export class LevelsStage implements RenderStage {
  public readonly name = 'levels';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'LevelsStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uInBlack: this.bundle.uniform('uInBlack'),
      uInWhite: this.bundle.uniform('uInWhite'),
      uGamma: this.bundle.uniform('uGamma'),
      uOutBlack: this.bundle.uniform('uOutBlack'),
      uOutWhite: this.bundle.uniform('uOutWhite'),
      uChInBlack: this.bundle.uniform('uChInBlack'),
      uChInWhite: this.bundle.uniform('uChInWhite'),
      uChGamma: this.bundle.uniform('uChGamma'),
      uChOutBlack: this.bundle.uniform('uChOutBlack'),
      uChOutWhite: this.bundle.uniform('uChOutWhite'),
    };
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const lv = params.levels;
    if (!lv?.enabled) return input;
    const inB = Math.max(0, Math.min(254, lv.inputBlack ?? 0)) / 255;
    const inW = Math.max(1, Math.min(255, lv.inputWhite ?? 255)) / 255;
    const outB = Math.max(0, Math.min(255, lv.outputBlack ?? 0)) / 255;
    const outW = Math.max(0, Math.min(255, lv.outputWhite ?? 255)) / 255;
    const gamma = Math.max(0.1, Math.min(10, lv.gamma ?? 1));
    const channels = [lv.red, lv.green, lv.blue];
    const chInB = channels.map((c) => Math.max(0, Math.min(254, c.inputBlack ?? 0)) / 255);
    const chInW = channels.map((c, i) => Math.max(chInB[i] + 1e-4, Math.min(255, c.inputWhite ?? 255) / 255));
    const chGamma = channels.map((c) => Math.max(0.1, Math.min(10, c.gamma ?? 1)));
    const chOutB = channels.map((c) => Math.max(0, Math.min(255, c.outputBlack ?? 0)) / 255);
    const chOutW = channels.map((c) => Math.max(0, Math.min(255, c.outputWhite ?? 255)) / 255);
    // 恒等组合直接短路，省一趟全屏 pass
    const identity =
      Math.abs(inB) < 1e-4 &&
      Math.abs(inW - 1) < 1e-4 &&
      Math.abs(gamma - 1) < 1e-4 &&
      Math.abs(outB) < 1e-4 &&
      Math.abs(outW - 1) < 1e-4 &&
      chInB.every((v) => Math.abs(v) < 1e-4) &&
      chInW.every((v) => Math.abs(v - 1) < 1e-4) &&
      chGamma.every((v) => Math.abs(v - 1) < 1e-4) &&
      chOutB.every((v) => Math.abs(v) < 1e-4) &&
      chOutW.every((v) => Math.abs(v - 1) < 1e-4);
    if (identity) return input;

    const gl = ctx.gl;
    this.ensure(gl);
    const { width, height } = ctx;
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[LevelsStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.uniform1f(this.loc.uInBlack, inB);
    gl.uniform1f(this.loc.uInWhite, Math.max(inB + 1e-4, inW));
    gl.uniform1f(this.loc.uGamma, gamma);
    gl.uniform1f(this.loc.uOutBlack, outB);
    gl.uniform1f(this.loc.uOutWhite, outW);
    gl.uniform3f(this.loc.uChInBlack, chInB[0], chInB[1], chInB[2]);
    gl.uniform3f(this.loc.uChInWhite, chInW[0], chInW[1], chInW[2]);
    gl.uniform3f(this.loc.uChGamma, chGamma[0], chGamma[1], chGamma[2]);
    gl.uniform3f(this.loc.uChOutBlack, chOutB[0], chOutB[1], chOutB[2]);
    gl.uniform3f(this.loc.uChOutWhite, chOutW[0], chOutW[1], chOutW[2]);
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
