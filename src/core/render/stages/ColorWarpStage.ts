import type { RenderStage, RenderContext } from '../RenderStage';
import type { CurvePoint, EditParams } from '@/types/EditParams';
import { WARP_COLS, WARP_ROWS } from '@/types/EditParams';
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

// 色彩扭曲器（2D 色相×饱和变形网格 uWarpGrid，x 环绕/clamp y）
// + 五条连续专用曲线（uCurveLut：hueVsHue/Sat/Lum、lumVsSat、satVsSat）。
const FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform sampler2D uWarpGrid;
uniform sampler2D uCurveLut;

vec3 rgb2hsl(vec3 c) {
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float l = (mx + mn) * 0.5;
  float d = mx - mn;
  float h = 0.0, s = 0.0;
  if (d > 1e-5) {
    s = d / (1.0 - abs(2.0 * l - 1.0) + 1e-5);
    if (mx == c.r) h = mod((c.g - c.b) / d, 6.0);
    else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
    h *= 60.0;
  }
  return vec3(h, s, l);
}
float hue2rgb(float p, float q, float t) {
  t = mod(t, 1.0);
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}
vec3 hsl2rgb(vec3 hsl) {
  float h = hsl.x, s = hsl.y, l = hsl.z;
  if (s <= 1e-5) return vec3(l);
  float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
  float p = 2.0 * l - q;
  float hk = h / 360.0;
  return vec3(hue2rgb(p, q, hk + 1.0 / 3.0), hue2rgb(p, q, hk), hue2rgb(p, q, hk - 1.0 / 3.0));
}

void main() {
  vec4 src = texture(uSource, vTexCoord);
  vec3 hsl = rgb2hsl(src.rgb);
  float hN = hsl.x / 360.0;
  float sN = hsl.y;
  float lN = hsl.z;

  // 色彩扭曲器（x 色相环绕，y 饱和 clamp）
  vec2 gw = texture(uWarpGrid, vec2(hN, sN)).rg;

  // 五条专用曲线（row0 RGBA = hueVsHue/Sat/Lum + lumVsSat，row1 R = satVsSat）
  vec4 c0 = texture(uCurveLut, vec2(hN, 0.25));
  float lumVsSat = texture(uCurveLut, vec2(lN, 0.25)).a;
  float satVsSat = texture(uCurveLut, vec2(sN, 0.75)).r;

  float totalDh = gw.r + c0.r;
  hsl.x = mod(hsl.x + totalDh * 60.0 + 360.0, 360.0);
  float satMul = 1.0 + gw.g + c0.g + lumVsSat + satVsSat;
  hsl.y = clamp(hsl.y * satMul, 0.0, 1.0);
  hsl.z = clamp(hsl.z + c0.b * 0.5, 0.0, 1.0);

  outColor = vec4(clamp(hsl2rgb(hsl), 0.0, 1.0), src.a);
}`;

function bakeCurve(points: CurvePoint[], n = 256): Float32Array {
  const out = new Float32Array(n);
  const pts = points.slice().sort((a, b) => a.x - b.x);
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    let y: number;
    if (x <= pts[0].x) y = pts[0].y;
    else if (x >= pts[pts.length - 1].x) y = pts[pts.length - 1].y;
    else {
      y = 0;
      for (let k = 0; k < pts.length - 1; k++) {
        if (x >= pts[k].x && x <= pts[k + 1].x) {
          const dt = (x - pts[k].x) / (pts[k + 1].x - pts[k].x || 1e-6);
          y = pts[k].y + (pts[k + 1].y - pts[k].y) * dt;
          break;
        }
      }
    }
    out[i] = y as number;
  }
  return out;
}

export class ColorWarpStage implements RenderStage {
  public readonly name = 'colorWarp';
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private gridTex: WebGLTexture | null = null;
  private curveTex: WebGLTexture | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'ColorWarpStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uWarpGrid: this.bundle.uniform('uWarpGrid'),
      uCurveLut: this.bundle.uniform('uCurveLut'),
    };
  }

  private uploadGrid(gl: WebGL2RenderingContext, params: EditParams): void {
    const cw = params.colorWarp;
    const data = new Float32Array(WARP_COLS * WARP_ROWS * 4);
    for (let r = 0; r < WARP_ROWS; r++) {
      for (let c = 0; c < WARP_COLS; c++) {
        const idx = r * WARP_COLS + c;
        const o = idx * 4;
        data[o] = cw.dh[idx] ?? 0;
        data[o + 1] = cw.ds[idx] ?? 0;
        data[o + 2] = 0;
        data[o + 3] = 1;
      }
    }
    if (!this.gridTex) {
      this.gridTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.gridTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this.gridTex);
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, WARP_COLS, WARP_ROWS, 0, gl.RGBA, gl.HALF_FLOAT, data);
  }

  private uploadCurves(gl: WebGL2RenderingContext, params: EditParams): void {
    const dc = params.denseCurves;
    const bHH = bakeCurve(dc.hueVsHue.points);
    const bHS = bakeCurve(dc.hueVsSat.points);
    const bHL = bakeCurve(dc.hueVsLum.points);
    const bLS = bakeCurve(dc.lumVsSat.points);
    const bSS = bakeCurve(dc.satVsSat.points);
    const data = new Float32Array(256 * 2 * 4);
    for (let i = 0; i < 256; i++) {
      const r0 = i * 4;
      data[r0] = bHH[i];
      data[r0 + 1] = bHS[i];
      data[r0 + 2] = bHL[i];
      data[r0 + 3] = bLS[i];
      const r1 = (256 + i) * 4;
      data[r1] = bSS[i];
      data[r1 + 1] = 0;
      data[r1 + 2] = 0;
      data[r1 + 3] = 1;
    }
    if (!this.curveTex) {
      this.curveTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 256, 2, 0, gl.RGBA, gl.HALF_FLOAT, data);
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const warpOn = params.colorWarp?.enabled;
    const curveOn = params.denseCurves?.enabled;
    if (!warpOn && !curveOn) return input;
    const gl = ctx.gl;
    this.ensure(gl);
    const { width, height } = ctx;

    this.uploadGrid(gl, params);
    this.uploadCurves(gl, params);

    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[ColorWarpStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);

    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.gridTex);
    gl.uniform1i(this.loc.uWarpGrid, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    gl.uniform1i(this.loc.uCurveLut, 2);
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
    if (this.gridTex) this.gl.deleteTexture(this.gridTex);
    if (this.curveTex) this.gl.deleteTexture(this.curveTex);
    if (this.bundle) this.gl.deleteProgram(this.bundle.program);
    this.vbo = null;
    this.vao = null;
    this.fbo = null;
    this.gridTex = null;
    this.curveTex = null;
    this.bundle = null;
    this.loc = {};
    this.gl = null;
  }
}
