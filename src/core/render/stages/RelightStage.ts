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
import type { AiMaskProvider } from './GradationStage';

const VERT = /* glsl */ `#version 300 es
in vec2 aPos;
out vec2 vTexCoord;
void main() {
  vTexCoord = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// AI 重照明：深度（近=白）中心差分重建法线 → 方向光/环境光重新打光。
// 以「正面光」为基准归一化，光源在正前方时结果≈原图，移动光源产生方向性明暗；含光色/高光/背光阴影。
const FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uSource;
uniform sampler2D uDepth;
uniform vec2 uDepthPx;
uniform float uNStrength;
uniform float uAzimuth;
uniform float uElevation;
uniform float uIntensity;
uniform float uAmbient;
uniform float uWarmth;
uniform float uSpecular;
uniform float uShadows;

vec3 calcNormal(vec2 uv) {
  vec2 px = uDepthPx;
  float hL = texture(uDepth, uv - vec2(px.x, 0.0)).r;
  float hR = texture(uDepth, uv + vec2(px.x, 0.0)).r;
  float hD = texture(uDepth, uv - vec2(0.0, px.y)).r;
  float hU = texture(uDepth, uv + vec2(0.0, px.y)).r;
  return normalize(vec3(hL - hR, hD - hU, uNStrength));
}

void main() {
  vec2 uv = vTexCoord;
  vec4 base = texture(uSource, uv);
  vec3 n = calcNormal(uv);

  float az = radians(uAzimuth);
  float el = radians(uElevation);
  vec3 L = normalize(vec3(
    sin(az),
    sin(el) * cos(az),
    max(cos(el) * cos(az), 0.05)
  ));

  float diff = max(dot(n, L), 0.0);
  float front = max(n.z, 0.0);
  float num = uAmbient + diff * uIntensity;
  float den = max(uAmbient + front * uIntensity, 1e-3);
  vec3 col = base.rgb * (num / den);

  vec3 warm = vec3(1.0, 0.9, 0.72);
  vec3 cold = vec3(0.78, 0.87, 1.0);
  vec3 lc = uWarmth >= 0.0 ? mix(vec3(1.0), warm, uWarmth) : mix(vec3(1.0), cold, -uWarmth);
  col *= lc;

  float away = 1.0 - smoothstep(-0.05, 0.25, dot(n, L));
  col *= 1.0 - away * uShadows * 0.55;

  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(n, H), 0.0), 30.0);
  col += spec * uSpecular * lc;

  outColor = vec4(clamp(col, 0.0, 1.0), base.a);
}`;

export class RelightStage implements RenderStage {
  public readonly name = 'relight';
  private readonly getDepth: AiMaskProvider;
  private gl: WebGL2RenderingContext | null = null;
  private bundle: ProgramBundle | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  /** depthSource key → 已上传深度纹理 */
  private depthTex = new Map<string, WebGLTexture>();
  private depthSize = 1024;

  constructor(getDepth: AiMaskProvider = () => null) {
    this.getDepth = getDepth;
  }

  private ensure(gl: WebGL2RenderingContext): void {
    if (this.bundle) return;
    this.gl = gl;
    this.bundle = createProgram(gl, VERT, FRAG, 'RelightStage');
    const quad = createFullscreenQuad(gl, this.bundle.program);
    this.vao = quad.vao;
    this.vbo = quad.vbo;
    this.fbo = attachTextureToFBO(gl, createRGBA8Texture(gl, 1, 1));
    this.loc = {
      uSource: this.bundle.uniform('uSource'),
      uDepth: this.bundle.uniform('uDepth'),
      uDepthPx: this.bundle.uniform('uDepthPx'),
      uNStrength: this.bundle.uniform('uNStrength'),
      uAzimuth: this.bundle.uniform('uAzimuth'),
      uElevation: this.bundle.uniform('uElevation'),
      uIntensity: this.bundle.uniform('uIntensity'),
      uAmbient: this.bundle.uniform('uAmbient'),
      uWarmth: this.bundle.uniform('uWarmth'),
      uSpecular: this.bundle.uniform('uSpecular'),
      uShadows: this.bundle.uniform('uShadows'),
    };
  }

  private uploadDepth(gl: WebGL2RenderingContext, key: string): WebGLTexture | null {
    const cached = this.depthTex.get(key);
    if (cached) return cached;
    const mask = this.getDepth(key);
    if (!mask) return null;
    const size = Math.round(Math.sqrt(mask.length));
    this.depthSize = size;
    const tex = gl.createTexture();
    if (!tex) throw new Error('[RelightStage] create depth texture failed');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, size, size, 0, gl.RED, gl.UNSIGNED_BYTE, mask);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.depthTex.set(key, tex);
    return tex;
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const r = params.relight;
    if (!r?.enabled || !r.depthSource) return input;
    const gl = ctx.gl;
    this.ensure(gl);
    const depth = this.uploadDepth(gl, r.depthSource);
    if (!depth) return input;

    const { width, height } = ctx;
    const dst = acquireTarget(ctx, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      releaseTarget(ctx, dst, width, height);
      throw new Error('[RelightStage] FBO incomplete');
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.bundle!.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.loc.uSource, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, depth);
    gl.uniform1i(this.loc.uDepth, 1);
    gl.uniform2f(this.loc.uDepthPx, 1 / this.depthSize, 1 / this.depthSize);
    gl.uniform1f(this.loc.uNStrength, 1.4);
    gl.uniform1f(this.loc.uAzimuth, r.azimuth);
    gl.uniform1f(this.loc.uElevation, r.elevation);
    gl.uniform1f(this.loc.uIntensity, r.intensity);
    gl.uniform1f(this.loc.uAmbient, r.ambient);
    gl.uniform1f(this.loc.uWarmth, r.warmth);
    gl.uniform1f(this.loc.uSpecular, r.specular);
    gl.uniform1f(this.loc.uShadows, r.shadows);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.useProgram(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return dst;
  }

  destroy(): void {
    if (!this.gl) return;
    this.depthTex.forEach((t) => this.gl!.deleteTexture(t));
    this.depthTex.clear();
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
