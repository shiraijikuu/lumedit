import type { RenderStage, RenderContext } from '../RenderStage';
import type { EditParams, RetouchStroke } from '@/types/EditParams';
import {
  createFullscreenQuad,
  createProgram,
  createTargetTexture,
  type ProgramBundle,
} from '../gpuUtils';
import { acquireTarget, releaseTarget } from '../texturePool';
import { buildCloneField, retouchGrid, retouchSignature } from '../retouchField';
import { findHealOffsets, HEAL_MAX_RADIUS, HEAL_SEARCH_MAX, type HealOffset } from '../healSearch';

const VERT = /* glsl */ `#version 300 es
in vec2 aPos;
out vec2 vTexCoord;
void main() {
  vTexCoord = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

/** 修饰合成：按覆盖度把「偏移处取来的像素」混回原处 */
const FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform sampler2D uField;

void main() {
  vec4 base = texture(uSource, vTexCoord);
  vec4 f = texture(uField, vTexCoord);
  float cov = clamp(f.a, 0.0, 1.0);
  if (cov <= 0.001) { outColor = base; return; }
  // 越界处夹回边缘，避免取样点落在画外时拉出黑边
  vec2 s = clamp(vTexCoord + f.rg, vec2(0.0), vec2(1.0));
  outColor = mix(base, texture(uSource, s), cov);
}`;

/** 降采样到搜索网格：按目标像素覆盖面积做 2×2 盒式平均，避免点采样混叠 */
const DOWN_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform vec2 uStep;

void main() {
  vec4 s = texture(uSource, vTexCoord + vec2(-uStep.x, -uStep.y))
         + texture(uSource, vTexCoord + vec2( uStep.x, -uStep.y))
         + texture(uSource, vTexCoord + vec2(-uStep.x,  uStep.y))
         + texture(uSource, vTexCoord + vec2( uStep.x,  uStep.y));
  outColor = s * 0.25;
}`;

/**
 * 场网格长边上限。
 *
 * 场里只有「覆盖度」和「分段恒定的取样偏移」两类信息，都是平滑量，
 * 1280 已足够（4000px 图约 3px/格）；真正的内容仍按全分辨率从源图取样，
 * 所以最终画面不降质。用 RGBA32F 保证偏移是 float32 精度（16F 在大偏移下
 * 会退化到 1~2px 误差，仿制图章对对齐很敏感，不接受）。
 */
const FIELD_MAX = 1280;

/**
 * 修饰 Stage：仿制图章 + 污点修复。
 *
 *   out(p) = mix( src(p), src(p + offset(p)), coverage(p) )
 *
 * 两者共用同一个着色器与同一张场，区别只在 offset 从哪来：
 *   - 仿制图章：offset 在落笔瞬间由「取样点 − 落笔点」确定，整笔恒定
 *   - 污点修复：offset 由 CPU 在降采样网格上做补丁搜索求得（见 healSearch.ts）
 *
 * 不生成像素、不依赖任何模型，两个档位行为完全一致，且天然可撤销、可进工程。
 */
export class RetouchStage implements RenderStage {
  public readonly name = 'retouch';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private down: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  // 降采样程序各自一套 quad：属性槽位由链接器分配，不能假设两个程序一致
  private downVao: WebGLVertexArrayObject | null = null;
  private downVbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private searchFbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private downLoc: Record<string, WebGLUniformLocation | null> = {};

  private fieldTex: WebGLTexture | null = null;
  private fieldW = 0;
  private fieldH = 0;
  private fieldSig = '';
  /** RGBA32F 能否线性过滤（决定覆盖度边缘是否平滑） */
  private linearOk = false;
  /** 复用的覆盖度暂存，避免每次重建都新分配 */
  private scratch: Float32Array | null = null;

  private searchTex: WebGLTexture | null = null;
  private searchW = 0;
  private searchH = 0;
  private searchBuf: Uint8Array | null = null;
  private healSig = '';
  private healOffsets: HealOffset[] = [];

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'RetouchStage');
    this.down = createProgram(gl, VERT, DOWN_FRAG, 'RetouchStage.down');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    const dq = createFullscreenQuad(gl, this.down.program);
    this.downVao = dq.vao;
    this.downVbo = dq.vbo;
    this.fbo = gl.createFramebuffer();
    this.searchFbo = gl.createFramebuffer();
    if (!this.fbo || !this.searchFbo) throw new Error('[RetouchStage] createFramebuffer failed');
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uField: this.bundle.uniform('uField'),
    };
    this.downLoc = {
      uSource: this.down.uniform('uSource'),
      uStep: this.down.uniform('uStep'),
    };
    this.linearOk = !!gl.getExtension('OES_texture_float_linear');
  }

  private uploadField(gl: WebGL2RenderingContext, data: Float32Array, w: number, h: number): void {
    if (!this.fieldTex) {
      this.fieldTex = gl.createTexture();
      if (!this.fieldTex) throw new Error('[RetouchStage] create field texture failed');
    }
    gl.bindTexture(gl.TEXTURE_2D, this.fieldTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, data);
    const filter = this.linearOk ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.fieldW = w;
    this.fieldH = h;
  }

  /** 把输入降采样到搜索网格并回读到 CPU（污点修复挑选补丁用） */
  private readSearch(gl: WebGL2RenderingContext, input: WebGLTexture, sw: number, sh: number): void {
    if (!this.searchTex || this.searchW !== sw || this.searchH !== sh) {
      if (this.searchTex) gl.deleteTexture(this.searchTex);
      this.searchTex = createTargetTexture(gl, sw, sh, 'rgba8');
      this.searchW = sw;
      this.searchH = sh;
      this.searchBuf = new Uint8Array(sw * sh * 4);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.searchFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.searchTex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      throw new Error('[RetouchStage] search FBO incomplete');
    }
    gl.viewport(0, 0, sw, sh);
    gl.useProgram(this.down!.program);
    gl.bindVertexArray(this.downVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.downLoc.uSource, 0);
    gl.uniform2f(this.downLoc.uStep, 0.25 / sw, 0.25 / sh);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readPixels(0, 0, sw, sh, gl.RGBA, gl.UNSIGNED_BYTE, this.searchBuf!);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.useProgram(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const rt = params.retouch;
    if (!rt?.enabled || !rt.strokes?.length) return input;
    const usable = rt.strokes.filter((s) => s.points && s.points.length >= 2);
    if (!usable.length) return input;

    const gl = ctx.gl;
    this.ensure(gl);
    const { width, height } = ctx;

    const clones: RetouchStroke[] = [];
    const heals: RetouchStroke[] = [];
    for (const s of usable) {
      if (s.kind === 'heal') heals.push(s);
      else clones.push(s);
    }

    // 污点修复：先在搜索网格上求出每笔的取样偏移，再退化成「自动偏移的图章」
    let synth: RetouchStroke[] = clones;
    if (heals.length) {
      const sg = retouchGrid(width, height, HEAL_SEARCH_MAX);
      const sig = `${retouchSignature(heals)}|${sg.gw}x${sg.gh}`;
      if (sig !== this.healSig || this.healOffsets.length !== heals.length) {
        this.readSearch(gl, input, sg.gw, sg.gh);
        this.healOffsets = findHealOffsets(this.searchBuf!, sg.gw, sg.gh, heals);
        this.healSig = sig;
      }
      synth = clones.concat(
        heals.map((s, i) => ({
          ...s,
          kind: 'clone' as const,
          opacity: 1,
          radius: Math.min(Math.max(0.0015, s.radius), HEAL_MAX_RADIUS),
          dx: this.healOffsets[i]?.dx ?? 0,
          dy: this.healOffsets[i]?.dy ?? 0,
        }))
      );
    }

    const { gw, gh } = retouchGrid(width, height, FIELD_MAX);
    const sig = `${retouchSignature(synth)}|${gw}x${gh}`;
    if (sig !== this.fieldSig || this.fieldW !== gw || this.fieldH !== gh) {
      if (!this.scratch || this.scratch.length < gw * gh) this.scratch = new Float32Array(gw * gh);
      const field = buildCloneField(synth, gw, gh, this.scratch);
      this.uploadField(gl, field, gw, gh);
      this.fieldSig = sig;
    }

    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[RetouchStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.fieldTex);
    gl.uniform1i(this.loc.uField, 1);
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
    if (this.downVbo) this.gl.deleteBuffer(this.downVbo);
    if (this.downVao) this.gl.deleteVertexArray(this.downVao);
    if (this.fbo) this.gl.deleteFramebuffer(this.fbo);
    if (this.searchFbo) this.gl.deleteFramebuffer(this.searchFbo);
    if (this.fieldTex) this.gl.deleteTexture(this.fieldTex);
    if (this.searchTex) this.gl.deleteTexture(this.searchTex);
    if (this.bundle) this.gl.deleteProgram(this.bundle.program);
    if (this.down) this.gl.deleteProgram(this.down.program);
    this.vbo = null;
    this.vao = null;
    this.downVbo = null;
    this.downVao = null;
    this.fbo = null;
    this.searchFbo = null;
    this.fieldTex = null;
    this.searchTex = null;
    this.bundle = null;
    this.down = null;
    this.loc = {};
    this.downLoc = {};
    this.gl = null;
    this.fieldSig = '';
    this.healSig = '';
    this.healOffsets = [];
    this.scratch = null;
    this.searchBuf = null;
  }
}
