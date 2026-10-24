// AI 像素处理 Stage：降噪 / 锐化 / 移除 / 背景虚化等“像素替换类”结果在此进入管线。
// 位置：几何之后、调色之前（先修复后调色）。结果位图由原生 AI Worker 对整图以「全效果(strength=1)」
// 推理一次产出，主线程上传为长期持有的 resultTexture；本 Stage 用 mix 着色器按 UI 强度在
// 「原图 ↔ 全效果结果」间实时混合——拖动强度滑杆只改 uniform、触发重绘，不再重跑模型。
//
// 关键：结果位图必须经 bitmapToTextureSource() 画到 OffscreenCanvas 再上传。ANGLE(D3D11) 对
// ImageBitmap 的零拷贝快速上传会忽略 UNPACK_FLIP_Y_WEBGL，直接传 bitmap 会导致结果上下颠倒
// （虚化/移除/超分/锐化倒转的根因）；Canvas 源走逐像素上传，flipY 正常生效。
import type { RenderStage, RenderContext } from '../RenderStage';
import type { EditParams } from '@/types/EditParams';
import { AI_PIXEL_FEATURES } from '@/types/EditParams';
import { bitmapToTextureSource } from '../gpuUtils';

const VERT_SRC = /* glsl */ `#version 300 es
in vec2 aPos;
out vec2 vTexCoord;
void main() {
  vTexCoord = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG_SRC = /* glsl */ `#version 300 es
precision highp float;
in vec2 vTexCoord;
out vec4 outColor;
uniform sampler2D uBase;    // 几何后的原图
uniform sampler2D uResult;  // AI 全效果结果
uniform float uStrength;    // 0=原图，1=全效果
void main() {
  vec4 b = texture(uBase, vTexCoord);
  vec4 r = texture(uResult, vTexCoord);
  // 进入本 Stage 的像素类结果均为不透明位图（虚化/降噪/超分/锐化/移除）；透底抠图走独立导出
  vec3 rgb = mix(b.rgb, r.rgb, clamp(uStrength, 0.0, 1.0));
  outColor = vec4(rgb, b.a);
}`;

export class AiStage implements RenderStage {
  public readonly name = 'ai';
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private uBaseLoc: WebGLUniformLocation | null = null;
  private uResultLoc: WebGLUniformLocation | null = null;
  private uStrengthLoc: WebGLUniformLocation | null = null;

  private resultTexture: WebGLTexture | null = null;
  private resultBitmap: ImageBitmap | null = null;

  private static enabledPixelOps(params: EditParams) {
    const ai = params.ai;
    if (!ai?.enabled || !ai.operations.length) return [];
    return ai.operations.filter(
      (o) => o.enabled && (AI_PIXEL_FEATURES as readonly string[]).includes(o.feature)
    );
  }

  /** UI 强度：单个像素 op 时由 shader 在原图↔结果间混合；多个 op 串联时 native 已按强度合成，取 1 */
  private static mixStrength(params: EditParams): number {
    const ops = AiStage.enabledPixelOps(params);
    if (ops.length === 1) {
      const s = ops[0].options?.strength;
      return typeof s === 'number' ? Math.max(0, Math.min(1, s)) : 1;
    }
    return 1;
  }

  /** 注入 AI 全效果位图（与几何后图像同尺寸）；传 null 清空（关闭所有像素 AI） */
  setResultBitmap(gl: WebGL2RenderingContext, bitmap: ImageBitmap | null): void {
    this.releaseTexture(gl);
    if (!bitmap) return;
    const tex = gl.createTexture();
    if (!tex) throw new Error('[AiStage] createTexture failed');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    // 经 OffscreenCanvas 中转，确保 UNPACK_FLIP_Y 在 ANGLE/D3D11 上真正生效
    const source = bitmapToTextureSource(bitmap);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);

    this.gl = gl;
    this.resultTexture = tex;
    this.resultBitmap = bitmap;
  }

  hasResult(): boolean {
    return !!this.resultTexture;
  }

  private ensureProgram(gl: WebGL2RenderingContext): void {
    if (this.program) return;
    const compile = (type: number, src: string): WebGLShader => {
      const sh = gl.createShader(type);
      if (!sh) throw new Error('[AiStage] createShader failed');
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(sh);
        gl.deleteShader(sh);
        throw new Error(`[AiStage] shader compile failed: ${log}`);
      }
      return sh;
    };
    const vert = compile(gl.VERTEX_SHADER, VERT_SRC);
    const frag = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    const program = gl.createProgram();
    if (!program) throw new Error('[AiStage] createProgram failed');
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`[AiStage] link failed: ${gl.getProgramInfoLog(program)}`);
    }
    gl.deleteShader(vert);
    gl.deleteShader(frag);

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) throw new Error('[AiStage] create VAO/VBO failed');
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    const aPos = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    this.program = program;
    this.vao = vao;
    this.vbo = vbo;
    this.uBaseLoc = gl.getUniformLocation(program, 'uBase');
    this.uResultLoc = gl.getUniformLocation(program, 'uResult');
    this.uStrengthLoc = gl.getUniformLocation(program, 'uStrength');
    this.gl = gl;
  }

  private releaseTexture(gl: WebGL2RenderingContext | null): void {
    if (this.resultTexture && gl) gl.deleteTexture(this.resultTexture);
    this.resultTexture = null;
    if (this.resultBitmap) {
      this.resultBitmap.close?.();
      this.resultBitmap = null;
    }
  }

  execute(input: WebGLTexture, params: EditParams, ctx: RenderContext): WebGLTexture {
    const { gl, width, height } = ctx;
    if (AiStage.enabledPixelOps(params).length === 0 || !this.resultTexture) return input;

    this.ensureProgram(gl);
    if (!this.fbo) {
      const fbo = gl.createFramebuffer();
      if (!fbo) throw new Error('[AiStage] createFramebuffer failed');
      this.fbo = fbo;
    }

    const dst = gl.createTexture();
    if (!dst) throw new Error('[AiStage] create dst texture failed');
    gl.bindTexture(gl.TEXTURE_2D, dst);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteTexture(dst);
      throw new Error(`[AiStage] framebuffer incomplete: 0x${status.toString(16)}`);
    }
    gl.viewport(0, 0, width, height);

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(this.uBaseLoc, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.resultTexture);
    gl.uniform1i(this.uResultLoc, 1);
    gl.uniform1f(this.uStrengthLoc, AiStage.mixStrength(params));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.useProgram(null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return dst;
  }

  destroy(): void {
    const gl = this.gl;
    if (this.program && gl) gl.deleteProgram(this.program);
    if (this.vbo && gl) gl.deleteBuffer(this.vbo);
    if (this.vao && gl) gl.deleteVertexArray(this.vao);
    if (this.fbo && gl) gl.deleteFramebuffer(this.fbo);
    this.program = null;
    this.vao = null;
    this.vbo = null;
    this.fbo = null;
    this.uBaseLoc = null;
    this.uResultLoc = null;
    this.uStrengthLoc = null;
    this.releaseTexture(gl);
    this.gl = null;
  }
}
