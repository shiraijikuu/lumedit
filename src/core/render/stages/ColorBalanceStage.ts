// 色彩平衡（对标 Compositor / Photoshop 的 Color Balance）：
// 阴影 / 中间调 / 高光三段各有 [青↔红, 品↔绿, 黄↔蓝] 三个滑块，像素按自身亮度归属于各段的
// 权重决定偏移多少。三个偏移按「目标通道 +d、其余两通道 −d/2」施加，本身亮度中性；
// 开启保持明度后还会把亮度补偿回原值，做到只动颜色不动明暗。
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
uniform vec3 uShadows;
uniform vec3 uMidtones;
uniform vec3 uHighlights;
uniform float uPreserve;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

void main() {
  vec4 src = texture(uSource, vTexCoord);
  float l = dot(src.rgb, LUMA);
  // 三段权重：阴影（暗部）、中间调（三角权重）、高光（亮部）
  float wS = clamp(1.0 - l * 2.0, 0.0, 1.0);
  float wH = clamp(l * 2.0 - 1.0, 0.0, 1.0);
  float wM = clamp(1.0 - wS - wH, 0.0, 1.0);

  vec3 adj = wS * uShadows + wM * uMidtones + wH * uHighlights;
  // 目标通道 +d，其余两通道 -d/2（合计为 0，亮度中性）
  vec3 delta = vec3(
    adj.x - 0.5 * adj.y - 0.5 * adj.z,
    adj.y - 0.5 * adj.x - 0.5 * adj.z,
    adj.z - 0.5 * adj.x - 0.5 * adj.y
  );
  vec3 rgb = src.rgb + delta;

  // 补偿回原亮度。通道被截断到 0/1 后单次补偿仍有残差（超出色域时），迭代两次收敛更好。
  if (uPreserve > 0.5) {
    float l0 = dot(src.rgb, LUMA);
    for (int i = 0; i < 2; i++) {
      float l1 = dot(rgb, LUMA);
      float d = l0 - l1;
      if (abs(d) < 1e-4) break;
      rgb = clamp(rgb + d, 0.0, 1.0);
    }
  }
  outColor = vec4(clamp(rgb, 0.0, 1.0), src.a);
}`;

function vec3Of(v: number[] | undefined): [number, number, number] {
  if (!v || v.length < 3) return [0, 0, 0];
  return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
}

export class ColorBalanceStage implements RenderStage {
  public readonly name = 'colorBalance';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'ColorBalanceStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uShadows: this.bundle.uniform('uShadows'),
      uMidtones: this.bundle.uniform('uMidtones'),
      uHighlights: this.bundle.uniform('uHighlights'),
      uPreserve: this.bundle.uniform('uPreserve'),
    };
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const cb = params.colorBalance;
    if (!cb?.enabled) return input;
    const gl = ctx.gl;
    this.ensure(gl);

    const { width, height } = ctx;
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[ColorBalanceStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.uniform3fv(this.loc.uShadows, vec3Of(cb.shadows));
    gl.uniform3fv(this.loc.uMidtones, vec3Of(cb.midtones));
    gl.uniform3fv(this.loc.uHighlights, vec3Of(cb.highlights));
    gl.uniform1f(this.loc.uPreserve, cb.preserveLuminosity ? 1 : 0);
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
