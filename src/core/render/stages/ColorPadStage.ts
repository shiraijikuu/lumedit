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

// OPPO 风方形调色盘：
//  X 轴 = 饱和度（左低右高），Y 轴 = 明度（上亮下暗），滤镜强度缩放二者；
//  右侧柔光 = Orton 效应（亮部高斯漫射后 screen 叠加，营造高光柔焦/空气感）。
//  单 pass：在同一输入纹理上做 3x3 邻域采样近似亮部高斯，无需额外 ping-pong。
const FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform float uSat;    // 饱和作用量 -1~1（已乘滤镜强度）
uniform float uLight;  // 明度作用量 -1~1（已乘滤镜强度）
uniform float uGlow;   // 柔光 0~1
uniform vec2 uTexel;   // 1/width, 1/height
uniform float uHue;    // 画面主体色相 0~1
uniform float uChroma; // 画面主体饱和 0~1

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

vec3 setSaturation(vec3 c, float amt) {
  float l = dot(c, LUMA);
  // amt>0 增饱和，<0 去饱和；clamp 防过曝区溢色
  return clamp(mix(vec3(l), c, 1.0 + amt), 0.0, 1.0);
}

// HSL → RGB（h,s,l 均 0~1）
vec3 hsl2rgb(float h, float s, float l) {
  vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  float c = (1.0 - abs(2.0 * l - 1.0)) * s;
  return l + c * (rgb - 0.5);
}

// 亮部层：只保留中高光并轻微提亮，供 Orton 漫射
vec3 brightPart(vec3 c) {
  float l = dot(c, LUMA);
  float m = smoothstep(0.42, 0.92, l);
  return c * m * 1.25;
}

void main() {
  vec4 src = texture(uSource, vTexCoord);
  vec3 c = src.rgb;

  // 1) 明度（上亮下暗）：加性灰阶 + 极轻对比，保持中点稳定
  c += uLight * 0.5;
  c = (c - 0.5) * (1.0 + 0.12 * abs(uLight)) + 0.5;

  // 2) 饱和度（左低右高）
  c = setSaturation(c, uSat);
  c = clamp(c, 0.0, 1.0);

  // 2.5) 主体色锚定：向右增饱和时，把画面朝「主体色」轻微染色（OPPO 滤镜色调感）；
  //      向左去饱和不染色。主体色按像素自身明度做亮度匹配，不改变整体明暗。
  float tintAmt = clamp(max(uSat, 0.0), 0.0, 1.0) * 0.20 * clamp(uChroma, 0.0, 1.0);
  if (tintAmt > 0.0005) {
    vec3 subj = hsl2rgb(fract(uHue), clamp(uChroma, 0.3, 0.95), 0.5);
    float cl = dot(c, LUMA);
    float sl = max(dot(subj, LUMA), 1e-3);
    vec3 subjL = subj * clamp(cl / sl, 0.0, 2.0);
    c = mix(c, clamp(subjL, 0.0, 1.0), tintAmt);
  }

  // 3) Orton 柔光：3x3 高斯亮部，screen 叠加。
  //    采样半径按画面高度归一化（约 2.2%），预览/导出、任意分辨率下光晕范围一致且可见。
  if (uGlow > 0.001) {
    float k0 = 0.40;
    float k1 = 0.30;
    float radPx = 0.022 / uTexel.y;
    vec2 step4 = vec2(radPx * uTexel.x, radPx * uTexel.y);
    vec3 glow = vec3(0.0);
    float wsum = 0.0;
    for (int iy = -1; iy <= 1; iy++) {
      for (int ix = -1; ix <= 1; ix++) {
        float wx = ix == 0 ? k0 : k1;
        float wy = iy == 0 ? k0 : k1;
        float w = wx * wy;
        vec2 off = vec2(float(ix), float(iy)) * step4;
        glow += brightPart(texture(uSource, vTexCoord + off).rgb) * w;
        wsum += w;
      }
    }
    glow /= wsum;
    vec3 screened = 1.0 - (1.0 - c) * (1.0 - clamp(glow, 0.0, 1.0));
    c = mix(c, screened, clamp(uGlow * 0.85, 0.0, 1.0));
  }

  outColor = vec4(clamp(c, 0.0, 1.0), src.a);
}`;

/** 方形调色盘 Stage：挂在效果组之后、LUT 之前；中性参数直通 */
export class ColorPadStage implements RenderStage {
  public readonly name = 'colorPad';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  // 画面主体色（由渲染层分析当前图像后注入），用于盘底色与色调锚定
  private dominantHue = 28 / 360;
  private dominantChroma = 0.55;

  /** 注入主体色：hue 为 0~360 色相，chroma 为 0~1 饱和 */
  setDominant(hue: number, chroma: number): void {
    this.dominantHue = ((hue % 360) + 360) % 360 / 360;
    this.dominantChroma = Math.max(0, Math.min(1, chroma));
  }

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'ColorPadStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uSat: this.bundle.uniform('uSat'),
      uLight: this.bundle.uniform('uLight'),
      uGlow: this.bundle.uniform('uGlow'),
      uTexel: this.bundle.uniform('uTexel'),
      uHue: this.bundle.uniform('uHue'),
      uChroma: this.bundle.uniform('uChroma'),
    };
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const pad = params.colorPad;
    const sat = pad.enabled ? pad.x * pad.strength : 0;
    const light = pad.enabled ? pad.y * pad.strength : 0;
    const glow = pad.enabled ? pad.glow : 0;
    if (Math.abs(sat) < 0.001 && Math.abs(light) < 0.001 && glow < 0.001) return input;

    const gl = ctx.gl;
    this.ensure(gl);
    const { width, height } = ctx;
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[ColorPadStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.uniform1f(this.loc.uSat, Math.max(-1, Math.min(1, sat)));
    gl.uniform1f(this.loc.uLight, Math.max(-1, Math.min(1, light)));
    gl.uniform1f(this.loc.uGlow, Math.max(0, Math.min(1, glow)));
    gl.uniform1f(this.loc.uHue, this.dominantHue);
    gl.uniform1f(this.loc.uChroma, this.dominantChroma);
    gl.uniform2f(this.loc.uTexel, 1 / width, 1 / height);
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
