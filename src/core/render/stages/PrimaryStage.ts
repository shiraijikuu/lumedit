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
import { SRGB_TRANSFER_GLSL } from '../chunks/colorSpace.glsl';

const VERT = /* glsl */ `#version 300 es
in vec2 aPos;
out vec2 vTexCoord;
void main() {
  vTexCoord = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// 一级调色条：RGB 分通道 Lift / Gamma / Gain / Offset（ASC CDL 思路，在场景线性光执行）。
// gain=slope（乘性）、lift 抬暗部、gamma=power、offset 加性。
const FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform vec3 uLift;
uniform vec3 uGamma;
uniform vec3 uGain;
uniform vec3 uOffset;
${SRGB_TRANSFER_GLSL}

vec3 cdl(vec3 lin) {
  vec3 slope = 1.0 + uGain;
  vec3 liftV = uLift * 0.6;
  vec3 x = slope * lin + liftV * (1.0 - lin) + uOffset * 0.6;
  x = clamp(x, 0.0, 1.0);
  vec3 power = 1.0 / max(1.0 + uGamma * 0.8, 0.05);
  return pow(x, power);
}

void main() {
  vec4 src = texture(uSource, vTexCoord);
  vec3 lin = srgbToLinear(src.rgb);
  lin = cdl(lin);
  outColor = vec4(linearToSrgb(lin), src.a);
}`;

export class PrimaryStage implements RenderStage {
  public readonly name = 'primary';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'PrimaryStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uLift: this.bundle.uniform('uLift'),
      uGamma: this.bundle.uniform('uGamma'),
      uGain: this.bundle.uniform('uGain'),
      uOffset: this.bundle.uniform('uOffset'),
    };
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const pr = params.primary;
    if (!pr?.enabled) return input;
    const gl = ctx.gl;
    this.ensure(gl);
    const { width, height } = ctx;

    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[PrimaryStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);

    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.uniform3f(this.loc.uLift, pr.lift.r, pr.lift.g, pr.lift.b);
    gl.uniform3f(this.loc.uGamma, pr.gamma.r, pr.gamma.g, pr.gamma.b);
    gl.uniform3f(this.loc.uGain, pr.gain.r, pr.gain.g, pr.gain.b);
    gl.uniform3f(this.loc.uOffset, pr.offset.r, pr.offset.g, pr.offset.b);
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
