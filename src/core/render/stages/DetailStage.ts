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

// 细节：亮度 USM 锐化（高频）+ 纹理（中频）+ 边缘保持空域降噪（平坦区向邻域收敛）。
const FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform float uSharpen;
uniform float uNR;
uniform float uTexture;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main() {
  vec2 uv = vTexCoord;
  vec4 src = texture(uSource, uv);
  vec3 col = src.rgb;
  float l = luma(col);

  // 3x3 gaussian color blur (9 taps, weights /16)
  vec3 bC = vec3(0.0);
  bC += texture(uSource, uv + uTexel * vec2(-1.0, -1.0)).rgb * 1.0;
  bC += texture(uSource, uv + uTexel * vec2( 0.0, -1.0)).rgb * 2.0;
  bC += texture(uSource, uv + uTexel * vec2( 1.0, -1.0)).rgb * 1.0;
  bC += texture(uSource, uv + uTexel * vec2(-1.0,  0.0)).rgb * 2.0;
  bC += texture(uSource, uv                              ).rgb * 4.0;
  bC += texture(uSource, uv + uTexel * vec2( 1.0,  0.0)).rgb * 2.0;
  bC += texture(uSource, uv + uTexel * vec2(-1.0,  1.0)).rgb * 1.0;
  bC += texture(uSource, uv + uTexel * vec2( 0.0,  1.0)).rgb * 2.0;
  bC += texture(uSource, uv + uTexel * vec2( 1.0,  1.0)).rgb * 1.0;
  bC /= 16.0;
  float b3 = luma(bC);

  // wider cross blur (5 taps) for mid-frequency
  vec3 bW = texture(uSource, uv + vec2(uTexel.x * -2.0, 0.0)).rgb * 1.0
          + texture(uSource, uv + vec2(0.0, uTexel.y * -2.0)).rgb * 1.0
          + texture(uSource, uv                              ).rgb * 4.0
          + texture(uSource, uv + vec2(uTexel.x *  2.0, 0.0)).rgb * 1.0
          + texture(uSource, uv + vec2(0.0, uTexel.y *  2.0)).rgb * 1.0;
  bW /= 8.0;

  // USM sharpen (high frequency)
  float high = l - b3;
  col += high * uSharpen * 2.2;
  // texture (mid frequency)
  float mid = b3 - luma(bW);
  col += mid * uTexture * 1.6;
  // spatial noise reduction: flat regions (small edge) pull toward neighborhood
  float edge = abs(l - b3);
  float w = 1.0 - smoothstep(0.012, 0.09, edge);
  col = mix(col, bC, uNR * w);

  outColor = vec4(clamp(col, 0.0, 1.0), src.a);
}`;

export class DetailStage implements RenderStage {
  public readonly name = 'detail';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'DetailStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uTexel: this.bundle.uniform('uTexel'),
      uSharpen: this.bundle.uniform('uSharpen'),
      uNR: this.bundle.uniform('uNR'),
      uTexture: this.bundle.uniform('uTexture'),
    };
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const d = params.detail;
    if (!d?.enabled || (d.sharpen === 0 && d.noiseReduce === 0 && d.texture === 0)) return input;
    const gl = ctx.gl;
    this.ensure(gl);
    const { width, height } = ctx;
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[DetailStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.uniform2f(this.loc.uTexel, 1 / width, 1 / height);
    gl.uniform1f(this.loc.uSharpen, d.sharpen);
    gl.uniform1f(this.loc.uNR, d.noiseReduce);
    gl.uniform1f(this.loc.uTexture, d.texture);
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
