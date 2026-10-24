// 照片滤镜（Photoshop Photo Filter）：镜头前加一块有色玻璃。
// 默认按滤镜色自身亮度归一后再染色，并且把像素亮度拉回原值，做到「只染色、不改明暗」；
// 关掉保持明度则是直接乘滤镜色，暗部会被一起压住（做旧、做暖时反而常用）。
import type { RenderStage, RenderContext } from '../RenderStage';
import type { EditParams } from '@/types/EditParams';
import { PHOTO_FILTER_PRESETS } from '@/types/EditParams';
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
uniform vec3 uFilter;
uniform float uDensity;
uniform float uPreserve;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

void main() {
  vec4 src = texture(uSource, vTexCoord);
  vec3 rgb = src.rgb;
  if (uDensity > 0.0001) {
    // 归一到自身亮度，避免滤镜色偏暗时整幅图一起变暗
    float lf = dot(uFilter, LUMA);
    vec3 tint = lf > 1e-4 ? rgb * (uFilter / lf) : rgb * uFilter;
    if (uPreserve > 0.5) {
      float l0 = dot(rgb, LUMA);
      float l1 = dot(tint, LUMA);
      tint *= l1 > 1e-4 ? l0 / l1 : 1.0;
    }
    rgb = mix(rgb, tint, uDensity);
  }
  outColor = vec4(clamp(rgb, 0.0, 1.0), src.a);
}`;

export class PhotoFilterStage implements RenderStage {
  public readonly name = 'photoFilter';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'PhotoFilterStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uFilter: this.bundle.uniform('uFilter'),
      uDensity: this.bundle.uniform('uDensity'),
      uPreserve: this.bundle.uniform('uPreserve'),
    };
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const pf = params.photoFilter;
    if (!pf?.enabled) return input;
    const density = Math.max(0, Math.min(100, pf.density ?? 0)) / 100;
    if (density <= 0) return input;
    const gl = ctx.gl;
    this.ensure(gl);

    const preset = pf.preset && pf.preset in PHOTO_FILTER_PRESETS ? pf.preset : 'custom';
    const raw = preset === 'custom' ? pf.color ?? [255, 255, 255] : PHOTO_FILTER_PRESETS[preset];
    const filter: [number, number, number] = [
      Math.max(0, Math.min(255, raw[0] ?? 255)) / 255,
      Math.max(0, Math.min(255, raw[1] ?? 255)) / 255,
      Math.max(0, Math.min(255, raw[2] ?? 255)) / 255,
    ];

    const { width, height } = ctx;
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[PhotoFilterStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.uniform3fv(this.loc.uFilter, filter);
    gl.uniform1f(this.loc.uDensity, density);
    gl.uniform1f(this.loc.uPreserve, pf.preserveLuminosity === false ? 0 : 1);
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
