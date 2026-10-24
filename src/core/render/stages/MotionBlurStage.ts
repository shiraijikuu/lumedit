// 动感模糊（对标 Compositor 的 Motion Blur）：沿指定角度做定向平均，模拟运动拖影，
// 也常用于给静物加速度感。半径以像素为单位、按当前渲染尺寸换算成 uv 步长，
// 因此预览与导出在任意缩放下观感一致。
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

const SAMPLES = 24;

const FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform vec2 uStep;   // 全跨度（uv），采样在 ±uStep/2 之间均匀分布

void main() {
  vec4 src = texture(uSource, vTexCoord);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${SAMPLES}; i++) {
    float t = (float(i) + 0.5) / float(${SAMPLES}) - 0.5;
    sum += texture(uSource, vTexCoord + uStep * t).rgb;
  }
  outColor = vec4(sum / float(${SAMPLES}), src.a);
}`;

export class MotionBlurStage implements RenderStage {
  public readonly name = 'motionBlur';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'MotionBlurStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uStep: this.bundle.uniform('uStep'),
    };
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const mb = params.motionBlur;
    if (!mb?.enabled || !(mb.radius > 0)) return input;
    const gl = ctx.gl;
    this.ensure(gl);

    const { width, height } = ctx;
    const rad = ((Number(mb.angle) || 0) * Math.PI) / 180;
    // radius 以「画面宽度的百分比」计（而非固定像素），这样预览与导出在不同渲染尺寸下
    // 观感一致；y 方向按宽高比换算，保证视觉上的角度不因画布比例而偏斜。
    const p = mb.radius / 100;
    const stepX = Math.cos(rad) * p;
    const stepY = (Math.sin(rad) * p * width) / Math.max(1, height);

    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[MotionBlurStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.uniform2f(this.loc.uStep, stepX, stepY);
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
