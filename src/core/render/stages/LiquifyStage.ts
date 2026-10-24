import type { RenderStage, RenderContext } from '../RenderStage';
import type { EditParams, LiquifyParams } from '@/types/EditParams';
import { createFullscreenQuad, createProgram, type ProgramBundle } from '../gpuUtils';
import { acquireTarget, releaseTarget } from '../texturePool';
import { buildWarpField } from './liquifyWarp';

const VERT = /* glsl */ `#version 300 es
in vec2 aPos;
out vec2 vTexCoord;
void main() {
  vTexCoord = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform sampler2D uWarp;

void main() {
  vec2 d = texture(uWarp, vTexCoord).rg;
  vec2 src = vTexCoord - d;
  // 越界处夹回边缘，避免位移把画面拉出黑边
  outColor = texture(uSource, clamp(src, vec2(0.0), vec2(1.0)));
}`;

/** 位移场网格长边上限：位移场本身是平滑场，1024 已足够（6000px 图约 6px/格） */
const WARP_MAX = 1024;

/**
 * 液化 / 身形塑形 Stage。
 *
 * 全部笔画累积成一张位移场纹理（RG32F，RG = dx/dy），着色器反向采样：
 *   out(p) = src(p - d(p))
 * 位移场在 CPU 上按笔画列表重建，用「笔画签名」做缓存键，
 * 参数不变时不重算（拖动中的每帧只在上一条笔画变化时才重建）。
 *
 * 位移场使用浮点纹理 + LINEAR 过滤，保证相邻网格间平滑过渡；
 * 若设备不支持浮点纹理线性过滤，退回 NEAREST（会有轻微块状，但功能不受影响）。
 */
export class LiquifyStage implements RenderStage {
  public readonly name = 'liquify';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private warpTex: WebGLTexture | null = null;
  private warpW = 0;
  private warpH = 0;
  /** 位移场缓存签名：变化时才重建 */
  private warpSig = '';
  /** 浮点纹理能否线性过滤（决定位移场是否平滑插值） */
  private linearOk = false;

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'LiquifyStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = gl.createFramebuffer();
    if (!this.fbo) throw new Error('[LiquifyStage] createFramebuffer failed');
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uWarp: this.bundle.uniform('uWarp'),
    };
    this.linearOk = !!gl.getExtension('OES_texture_float_linear');
  }

  /** 笔画列表 → 签名。点数是精度关键：拖动中每加一个点都会变。 */
  private static signature(lq: LiquifyParams): string {
    let s = `${lq.amount}|${lq.strokes.length}`;
    for (const st of lq.strokes) {
      // 旧工程只有归一化 radius，新字段是 size（文档像素直径）+ density。
      // density 必须进指纹，否则改密度不会触发位移场重建。
      s += `;${st.mode},${(st.size ?? st.radius ?? 0).toFixed(2)},${(st.density ?? 50).toFixed(1)},${st.strength.toFixed(4)},${st.points.length}`;
      // 只取首尾与中点做指纹，避免长笔画每帧拼大字符串
      const n = st.points.length;
      const picks = [0, Math.max(0, (n >> 2) << 1), Math.max(0, (n >> 1) & ~1), Math.max(0, n - 2)];
      for (const i of picks) {
        s += `,${st.points[i]?.toFixed(5) ?? ''},${st.points[i + 1]?.toFixed(5) ?? ''}`;
      }
    }
    return s;
  }


  private uploadWarp(gl: WebGL2RenderingContext, data: Float32Array, LW: number, LH: number): void {
    if (!this.warpTex) {
      this.warpTex = gl.createTexture();
      if (!this.warpTex) throw new Error('[LiquifyStage] create warp texture failed');
    }
    gl.bindTexture(gl.TEXTURE_2D, this.warpTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, LW, LH, 0, gl.RG, gl.FLOAT, data);
    const filter = this.linearOk ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.warpW = LW;
    this.warpH = LH;
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const lq = params.liquify;
    if (!lq?.enabled || !lq.strokes?.length || lq.amount <= 0.001) return input;
    const gl = ctx.gl;
    this.ensure(gl);

    const { width, height } = ctx;
    // 位移场网格：按画布长边取 WARP_MAX，短边等比
    const long = Math.max(width, height);
    const k = Math.min(1, WARP_MAX / long);
    const LW = Math.max(8, Math.round(width * k));
    const LH = Math.max(8, Math.round(height * k));

    const sig = `${LiquifyStage.signature(lq)}|${LW}x${LH}`;
    if (sig !== this.warpSig || this.warpW !== LW || this.warpH !== LH) {
      const warp = buildWarpField(lq, LW, LH, k);
      this.uploadWarp(gl, warp, LW, LH);
      this.warpSig = sig;
    }

    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[LiquifyStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.warpTex);
    gl.uniform1i(this.loc.uWarp, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE1);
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
    if (this.warpTex) this.gl.deleteTexture(this.warpTex);
    if (this.bundle) this.gl.deleteProgram(this.bundle.program);
    this.vbo = null;
    this.vao = null;
    this.fbo = null;
    this.warpTex = null;
    this.bundle = null;
    this.loc = {};
    this.gl = null;
    this.warpSig = '';
  }
}
