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

// pass1：bright-pass（亮度阈值）+ 水平高斯，输出到半分辨率 bloomTex。
const FRAG_H = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform vec2 uTexel;
float luma(vec3 c){ return dot(c, vec3(0.2126,0.7152,0.0722)); }
void main() {
  vec2 uv = vTexCoord;
  vec3 acc = vec3(0.0);
  float ws = 0.0;
  float w[5];
  w[0]=0.227027; w[1]=0.1945946; w[2]=0.1216216; w[3]=0.054054; w[4]=0.016216;
  for (int i = -4; i <= 4; i++) {
    float fi = float(i);
    float wi = w[abs(i)];
    vec3 c = texture(uSource, uv + vec2(uTexel.x * fi * 2.0, 0.0)).rgb;
    c *= smoothstep(0.62, 1.0, luma(c));
    acc += c * wi;
    ws += wi;
  }
  outColor = vec4(acc / ws, 1.0);
}`;

// pass2：垂直高斯得 bloom，水平宽 blur 得变形拉丝，合成 dispersion / halation / bloom / streak。
const FRAG_C = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
// 注意：采样器必须与强度 uniform 分开命名。此前二者都叫 uBloom，
// 既触发 GLSL 重定义编译失败，JS 侧的 location 也会互相覆盖 —— 一开辉光就抛异常。
uniform sampler2D uBloomTex;
uniform vec2 uBloomTexel;
uniform vec2 uTexel;
uniform float uBloom;
uniform float uHalation;
uniform float uDispersion;
uniform float uAnamorphic;
float luma(vec3 c){ return dot(c, vec3(0.2126,0.7152,0.0722)); }
vec3 screenB(vec3 a, vec3 b){ return 1.0 - (1.0-a)*(1.0-b); }
void main() {
  vec2 uv = vTexCoord;
  vec2 d = uv - 0.5;
  float r2 = dot(d, d);

  // dispersion：径向 RGB 分离
  float disp = uDispersion * 0.012 * r2;
  vec3 base;
  base.r = texture(uSource, 0.5 + d * (1.0 + disp)).r;
  base.g = texture(uSource, uv).g;
  base.b = texture(uSource, 0.5 + d * (1.0 - disp)).b;
  float a0 = texture(uSource, uv).a;

  // vertical gaussian bloom
  float w[5];
  w[0]=0.227027; w[1]=0.1945946; w[2]=0.1216216; w[3]=0.054054; w[4]=0.016216;
  vec3 bloom = vec3(0.0); float ws=0.0;
  vec3 streak = vec3(0.0);
  for (int i = -4; i <= 4; i++) {
    float fi = float(i);
    float wi = w[abs(i)];
    bloom += texture(uBloomTex, uv + vec2(0.0, uBloomTexel.y * fi)).rgb * wi;
    ws += wi;
  }
  // horizontal wide streak (anamorphic), blue tint
  for (int i = -6; i <= 6; i++) {
    float fi = float(i);
    float wi = exp(-fi*fi/24.0);
    streak += texture(uBloomTex, uv + vec2(uBloomTexel.x * fi * 1.6, 0.0)).rgb * wi;
  }
  bloom /= ws;

  vec3 out3 = base;
  out3 = screenB(out3, bloom * uBloom * 1.2);
  // halation：高光边缘红/品红光晕
  vec3 hal = bloom * vec3(1.0, 0.32, 0.42);
  out3 = screenB(out3, hal * uHalation * 1.1);
  // anamorphic streak
  out3 = screenB(out3, streak * vec3(0.55, 0.78, 1.0) * uAnamorphic * 1.4);

  outColor = vec4(clamp(out3, 0.0, 1.0), a0);
}`;

export class GlowStage implements RenderStage {
  public readonly name = 'glow';
  private gl: WebGL2RenderingContext | null = null;
  private bH: ProgramBundle | null = null;
  private bC: ProgramBundle | null = null;
  private vaoH: WebGLVertexArrayObject | null = null;
  private vboH: WebGLBuffer | null = null;
  private vaoC: WebGLVertexArrayObject | null = null;
  private vboC: WebGLBuffer | null = null;
  private fboH: WebGLFramebuffer | null = null;
  private fboC: WebGLFramebuffer | null = null;
  private bloomTex: WebGLTexture | null = null;
  private bloomW = 0;
  private bloomH = 0;
  private locH: Record<string, WebGLUniformLocation | null> = {};
  private locC: Record<string, WebGLUniformLocation | null> = {};

  private ensure(gl: WebGL2RenderingContext, width: number, height: number): void {
    const bw = Math.max(1, Math.floor(width / 2));
    const bh = Math.max(1, Math.floor(height / 2));
    if (!this.bH) {
      this.gl = gl;
      this.bH = createProgram(gl, VERT, FRAG_H, 'GlowH');
      const qH = createFullscreenQuad(gl, this.bH.program);
      this.vaoH = qH.vao;
      this.vboH = qH.vbo;
      this.fboH = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
      this.locH = { uSource: this.bH.uniform('uSource'), uTexel: this.bH.uniform('uTexel') };

      this.bC = createProgram(gl, VERT, FRAG_C, 'GlowC');
      const qC = createFullscreenQuad(gl, this.bC.program);
      this.vaoC = qC.vao;
      this.vboC = qC.vbo;
      this.fboC = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
      this.locC = {
        uSource: this.bC.uniform('uSource'),
        uBloomTex: this.bC.uniform('uBloomTex'),
        uBloomTexel: this.bC.uniform('uBloomTexel'),
        uTexel: this.bC.uniform('uTexel'),
        uBloom: this.bC.uniform('uBloom'),
        uHalation: this.bC.uniform('uHalation'),
        uDispersion: this.bC.uniform('uDispersion'),
        uAnamorphic: this.bC.uniform('uAnamorphic'),
      };
    }
    // rebuild bloom texture on size change
    if (this.bloomTex && (this.bloomW !== bw || this.bloomH !== bh)) {
      gl.deleteTexture(this.bloomTex);
      this.bloomTex = null;
    }
    if (!this.bloomTex) {
      this.bloomTex = createRGBA8Texture(gl, bw, bh);
      this.bloomW = bw;
      this.bloomH = bh;
    }
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const g = params.glow;
    if (!g?.enabled || (g.bloom === 0 && g.halation === 0 && g.dispersion === 0 && g.anamorphic === 0)) {
      return input;
    }
    const gl = ctx.gl;
    const { width, height } = ctx;
    this.ensure(gl, width, height);

    // pass1 → bloomTex
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboH);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.bloomTex, 0);
    gl.viewport(0, 0, this.bloomW, this.bloomH);
    gl.useProgram(this.bH!.program);
    gl.bindVertexArray(this.vaoH);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.locH.uSource, 0);
    gl.uniform2f(this.locH.uTexel, 1 / width, 1 / height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // pass2 → full-res dst
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboC);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[GlowStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bC!.program);
    gl.bindVertexArray(this.vaoC);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.locC.uSource, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomTex);
    gl.uniform1i(this.locC.uBloomTex, 1);
    gl.uniform2f(this.locC.uBloomTexel, 1 / this.bloomW, 1 / this.bloomH);
    gl.uniform2f(this.locC.uTexel, 1 / width, 1 / height);
    gl.uniform1f(this.locC.uBloom, g.bloom);
    gl.uniform1f(this.locC.uHalation, g.halation);
    gl.uniform1f(this.locC.uDispersion, g.dispersion);
    gl.uniform1f(this.locC.uAnamorphic, g.anamorphic);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindVertexArray(null);
    gl.useProgram(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return dst;
  }

  destroy(): void {
    if (!this.gl) return;
    if (this.vboH) this.gl.deleteBuffer(this.vboH);
    if (this.vaoH) this.gl.deleteVertexArray(this.vaoH);
    if (this.vboC) this.gl.deleteBuffer(this.vboC);
    if (this.vaoC) this.gl.deleteVertexArray(this.vaoC);
    if (this.fboH) this.gl.deleteFramebuffer(this.fboH);
    if (this.fboC) this.gl.deleteFramebuffer(this.fboC);
    if (this.bloomTex) this.gl.deleteTexture(this.bloomTex);
    if (this.bH) this.gl.deleteProgram(this.bH.program);
    if (this.bC) this.gl.deleteProgram(this.bC.program);
    this.vboH = this.vaoH = this.vboC = this.vaoC = null;
    this.fboH = this.fboC = null;
    this.bloomTex = null;
    this.bH = this.bC = null;
    this.locH = this.locC = {};
    this.gl = null;
  }
}
