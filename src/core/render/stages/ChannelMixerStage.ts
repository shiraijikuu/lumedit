// 通道混合器（Photoshop Channel Mixer）：输出通道 = 源 RGB 三通道的加权和 + 常数。
// 权重 -200~200，默认对角 100（恒等）。开启单色时按亮度取灰度，是黑白转换最可控的做法。
// 「保持明度」把每行权重归一到和 100，避免调完整体变亮或变暗（Photoshop 的默认行为）。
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
uniform mat3 uMix;
uniform vec3 uConst;
uniform float uMono;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

void main() {
  vec4 src = texture(uSource, vTexCoord);
  vec3 o = uMix * src.rgb + uConst;
  if (uMono > 0.5) {
    float g = dot(o, LUMA);
    o = vec3(g);
  }
  outColor = vec4(clamp(o, 0.0, 1.0), src.a);
}`;

type Triple = [number, number, number];

/** 每行权重归一到和 100（行和近 0 时不动，避免放大噪声） */
function normalizeRow(row: Triple, preserve: boolean): Triple {
  if (!preserve) return row;
  const sum = row[0] + row[1] + row[2];
  if (Math.abs(sum) < 1e-3) return row;
  const k = 100 / sum;
  return [row[0] * k, row[1] * k, row[2] * k];
}

export class ChannelMixerStage implements RenderStage {
  public readonly name = 'channelMixer';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'ChannelMixerStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uMix: this.bundle.uniform('uMix'),
      uConst: this.bundle.uniform('uConst'),
      uMono: this.bundle.uniform('uMono'),
    };
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const cm = params.channelMixer;
    if (!cm?.enabled) return input;
    const gl = ctx.gl;
    this.ensure(gl);

    const preserve = cm.preserveLuminosity !== false;
    const r = normalizeRow((cm.red ?? [100, 0, 0]) as Triple, preserve);
    const g = normalizeRow((cm.green ?? [0, 100, 0]) as Triple, preserve);
    const b = normalizeRow((cm.blue ?? [0, 0, 100]) as Triple, preserve);
    const cv = (cm.constant ?? [0, 0, 0]) as Triple;

    // 行 = 输出通道（R/G/B），列 = 源通道；uniformMatrix3fv 按列主序上传
    const mix = new Float32Array([
      r[0] / 100, g[0] / 100, b[0] / 100,
      r[1] / 100, g[1] / 100, b[1] / 100,
      r[2] / 100, g[2] / 100, b[2] / 100,
    ]);
    const constant = new Float32Array([cv[0] / 100, cv[1] / 100, cv[2] / 100]);

    const { width, height } = ctx;
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[ChannelMixerStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.uniformMatrix3fv(this.loc.uMix, false, mix);
    gl.uniform3fv(this.loc.uConst, constant);
    gl.uniform1f(this.loc.uMono, cm.monochrome ? 1 : 0);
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
