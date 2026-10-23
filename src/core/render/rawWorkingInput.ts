import { createProgram, createFullscreenQuad, type ProgramBundle } from './gpuUtils';
import { acquireTarget, releaseTarget } from './texturePool';
import type { RenderContext } from './RenderStage';

const VERT = `#version 300 es
in vec2 aPos; out vec2 vUV;
void main() { vUV = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;
const FRAG = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUV; out vec4 outColor; uniform sampler2D uSource;
vec3 encodeExtendedSRGB(vec3 v) {
  vec3 a = abs(v);
  return sign(v) * mix(12.92 * a, 1.055 * pow(a, vec3(1.0 / 2.4)) - 0.055,
    step(vec3(0.0031308), a));
}
void main() {
  vec4 source = texture(uSource, vUV);
  // Linear Rec.2020/D65 -> linear sRGB/D65, then signed extended sRGB.
  // Existing edit stages operate in encoded sRGB. Preserve excursions; only
  // the display/export output is allowed to quantize to the display range.
  vec3 rgb = vec3(
    dot(source.rgb, vec3(1.660491, -0.587641, -0.072850)),
    dot(source.rgb, vec3(-0.124550, 1.132900, -0.008349)),
    dot(source.rgb, vec3(-0.018151, -0.100579, 1.118730)));
  outColor = vec4(encodeExtendedSRGB(rgb), source.a);
}`;

class RawWorkingInput {
  private bundle: ProgramBundle;
  private quad: { vao: WebGLVertexArrayObject; vbo: WebGLBuffer };
  private fbo: WebGLFramebuffer;
  constructor(private gl: WebGL2RenderingContext) {
    this.bundle = createProgram(gl, VERT, FRAG, 'RawWorkingInput');
    this.quad = createFullscreenQuad(gl, this.bundle.program);
    const fbo = gl.createFramebuffer();
    if (!fbo) { this.destroy(); throw new Error('RAW input FBO allocation failed'); }
    this.fbo = fbo;
  }
  draw(input: WebGLTexture, ctx: RenderContext): WebGLTexture {
    if (ctx.targetFormat !== 'rgba16f') throw new Error('RAW linear input requires a float render target');
    const gl = this.gl, texture = acquireTarget(ctx, ctx.width, ctx.height);
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('RAW working-input FBO incomplete');
      gl.viewport(0, 0, ctx.width, ctx.height);
      gl.useProgram(this.bundle.program); gl.bindVertexArray(this.quad.vao);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, input);
      gl.uniform1i(this.bundle.uniform('uSource'), 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return texture;
    } catch (error) { releaseTarget(ctx, texture, ctx.width, ctx.height); throw error; }
    finally {
      gl.bindVertexArray(null); gl.bindTexture(gl.TEXTURE_2D, null);
      gl.useProgram(null); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  }
  destroy(): void {
    this.gl.deleteProgram(this.bundle.program); this.gl.deleteBuffer(this.quad.vbo);
    this.gl.deleteVertexArray(this.quad.vao); if (this.fbo) this.gl.deleteFramebuffer(this.fbo);
  }
}
const adapters = new WeakMap<WebGL2RenderingContext, RawWorkingInput>();
export function convertRawWorkingInput(input: WebGLTexture, ctx: RenderContext): WebGLTexture {
  let adapter = adapters.get(ctx.gl);
  if (!adapter) {
    adapter = new RawWorkingInput(ctx.gl); adapters.set(ctx.gl, adapter);
    const gl = ctx.gl;
    gl.canvas.addEventListener('webglcontextlost', () => disposeRawWorkingInput(gl), { once: true });
  }
  return adapter.draw(input, ctx);
}
export function disposeRawWorkingInput(gl: WebGL2RenderingContext): void {
  adapters.get(gl)?.destroy(); adapters.delete(gl);
}
