// 渐变映射（对标 Compositor / Photoshop 的 Gradient Map）：
// 按像素亮度在一张自定义渐变色带上取色替换，是电影感调色与双色调（duotone）的核心手法。
// 色带在 CPU 端按色标插值为 256×1 查找纹理，GPU 只做一次采样，开销与单 pass 滤镜相同。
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
import { buildGradientRamp, GRADIENT_RAMP_SIZE as RAMP_SIZE } from '../gradientRamp';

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
uniform sampler2D uRamp;
uniform float uMix;

void main() {
  vec4 src = texture(uSource, vTexCoord);
  float l = dot(src.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 mapped = texture(uRamp, vec2(clamp(l, 0.0, 1.0), 0.5)).rgb;
  outColor = vec4(mix(src.rgb, mapped, uMix), src.a);
}`;

// 色带插值（buildGradientRamp）与黑白 / 色彩平衡的 CPU 参考实现统一放在
// ../gradientRamp.ts —— 纯算法、不依赖 WebGL，可在 Node 侧直接断言。

export class GradientMapStage implements RenderStage {
  public readonly name = 'gradientMap';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private rampTex: WebGLTexture | null = null;
  private rampKey = '';
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'GradientMapStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uRamp: this.bundle.uniform('uRamp'),
      uMix: this.bundle.uniform('uMix'),
    };
    this.rampTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.rampTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      RAMP_SIZE,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      buildGradientRamp([
        { pos: 0, color: '#000000' },
        { pos: 1, color: '#ffffff' },
      ]),
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private syncRamp(gl: WebGL2RenderingContext, params: EditParams): void {
    const stops = params.gradientMap?.stops ?? [];
    const key = JSON.stringify(stops);
    if (key === this.rampKey) return;
    this.rampKey = key;
    gl.bindTexture(gl.TEXTURE_2D, this.rampTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, RAMP_SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, buildGradientRamp(stops));
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const gm = params.gradientMap;
    if (!gm?.enabled) return input;
    const gl = ctx.gl;
    this.ensure(gl);
    this.syncRamp(gl, params);

    const { width, height } = ctx;
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[GradientMapStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.rampTex);
    gl.uniform1i(this.loc.uRamp, 1);
    gl.uniform1f(this.loc.uMix, gm.mix);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.useProgram(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return dst;
  }

  destroy(): void {
    if (!this.gl) return;
    if (this.rampTex) this.gl.deleteTexture(this.rampTex);
    if (this.vbo) this.gl.deleteBuffer(this.vbo);
    if (this.vao) this.gl.deleteVertexArray(this.vao);
    if (this.fbo) this.gl.deleteFramebuffer(this.fbo);
    if (this.bundle) this.gl.deleteProgram(this.bundle.program);
    this.rampTex = null;
    this.vbo = null;
    this.vao = null;
    this.fbo = null;
    this.bundle = null;
    this.loc = {};
    this.gl = null;
  }
}
