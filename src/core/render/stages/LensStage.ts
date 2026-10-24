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

// 镜头校正：径向畸变重映射（RGB 分通道径向偏移实现横向色差）+ 径向去暗角。
const FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform float uDistortion;
uniform float uChromatic;
uniform float uDevignette;

void main() {
  vec2 d = vTexCoord - 0.5;
  float r2 = dot(d, d);
  float distScale = 1.0 + uDistortion * 0.6 * r2;
  vec2 baseUV = 0.5 + d * distScale;
  // 横向色差：红/蓝通道径向缩放略不同
  float ca = uChromatic * 0.02 * r2;
  float rC = texture(uSource, 0.5 + d * (distScale + ca)).r;
  float gC = texture(uSource, baseUV).g;
  float bC = texture(uSource, 0.5 + d * (distScale - ca)).b;
  float aC = texture(uSource, baseUV).a;
  vec3 col = vec3(rC, gC, bC);
  // 去暗角：边缘（r2 大）按 uDevignette 提亮
  float edge = smoothstep(0.05, 0.5, r2);
  col *= 1.0 + uDevignette * 0.7 * edge;
  outColor = vec4(clamp(col, 0.0, 1.0), aC);
}`;

export class LensStage implements RenderStage {
  public readonly name = 'lens';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'LensStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uDistortion: this.bundle.uniform('uDistortion'),
      uChromatic: this.bundle.uniform('uChromatic'),
      uDevignette: this.bundle.uniform('uDevignette'),
    };
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const lens = params.lens;
    if (!lens?.enabled) return input;
    const gl = ctx.gl;
    this.ensure(gl);
    const { width, height } = ctx;
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[LensStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.uniform1f(this.loc.uDistortion, lens.distortion);
    gl.uniform1f(this.loc.uChromatic, lens.chromatic);
    gl.uniform1f(this.loc.uDevignette, lens.devignette);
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
