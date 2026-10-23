import assert from 'node:assert/strict';
import { chooseRawRenderMode, detectRenderCapabilities } from '../../src/core/render/gpuCapabilities';
import { detectFloatRenderTarget } from '../../src/core/render/gpuUtils';

function fakeGL(options: { extension?: boolean; maxTextureSize?: number; failAllocation?: boolean } = {}) {
  let textures = 0;
  let framebufferChecks = 0;
  let allocatedWidth = 0;
  const gl = {
    MAX_TEXTURE_SIZE: 0x0d33,
    TEXTURE_2D: 0x0de1,
    TEXTURE_BINDING_2D: 0x8069,
    FRAMEBUFFER: 0x8d40,
    FRAMEBUFFER_BINDING: 0x8ca6,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    COLOR_ATTACHMENT0: 0x8ce0,
    RGBA16F: 0x881a,
    RGBA: 0x1908,
    HALF_FLOAT: 0x140b,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    NEAREST: 0x2600,
    NO_ERROR: 0,
    OUT_OF_MEMORY: 0x0505,
    getParameter(name: number) {
      if (name === this.MAX_TEXTURE_SIZE) return options.maxTextureSize ?? 2048;
      return null;
    },
    getExtension(name: string) {
      return name === 'EXT_color_buffer_float' && options.extension !== false ? {} : null;
    },
    createTexture() { textures += 1; return { id: textures }; },
    createFramebuffer() { return {}; },
    bindTexture() {},
    bindFramebuffer() {},
    texImage2D(_target: number, _level: number, _format: number, width: number) {
      allocatedWidth = width;
    },
    texParameteri() {},
    framebufferTexture2D() {},
    checkFramebufferStatus() {
      framebufferChecks += 1;
      return options.failAllocation && allocatedWidth > 1 ? 0 : this.FRAMEBUFFER_COMPLETE;
    },
    getError() {
      return options.failAllocation && allocatedWidth > 1 ? this.OUT_OF_MEMORY : this.NO_ERROR;
    },
    deleteFramebuffer() {},
    deleteTexture() {},
  };
  return { gl: gl as unknown as WebGL2RenderingContext, stats: () => ({ textures, framebufferChecks }) };
}

const enough = { maxBytes: 16 * 1024 * 1024, tileSize: 64 };

{
  const fake = fakeGL();
  const capabilities = detectRenderCapabilities(fake.gl);
  const decision = chooseRawRenderMode(capabilities, { width: 64, height: 64 }, enough);
  assert.equal(decision.mode, 'rgba16f', 'renderable float FBO selects float mode');
  assert.ok(capabilities.allocationBudgetBytes >= 64 * 64 * 8);
  assert.equal(detectRenderCapabilities(fake.gl), capabilities, 'report is cached per context');
  assert.equal(fake.stats().textures, 2, 'one support probe and one bounded allocation probe');
}

{
  const capabilities = detectRenderCapabilities(fakeGL({ extension: false }).gl);
  const decision = chooseRawRenderMode(capabilities, { width: 64, height: 64 }, enough);
  assert.equal(decision.mode, 'rgba8-fallback', 'missing extension retains legacy 8-bit path');
  assert.equal(decision.reason, 'float-extension-missing');
}

{
  const capabilities = detectRenderCapabilities(fakeGL({ maxTextureSize: 128 }).gl);
  const decision = chooseRawRenderMode(capabilities, { width: 512, height: 512 }, { maxBytes: enough.maxBytes });
  assert.equal(decision.mode, 'tiled-rgba16f', 'oversized image selects bounded tiles');
  assert.equal(decision.reason, 'texture-size-exceeded');
  assert.equal(decision.tileSize, 128, 'tile edge obeys the reported texture limit');
}

{
  const capabilities = detectRenderCapabilities(fakeGL({ failAllocation: true }).gl);
  const decision = chooseRawRenderMode(capabilities, { width: 64, height: 64 }, enough);
  assert.equal(decision.mode, 'rgba8-fallback', 'failed allocation probe never selects float');
  assert.equal(decision.reason, 'float-allocation-failed');
}

{
  const fake = fakeGL({ failAllocation: true });
  detectRenderCapabilities(fake.gl);
  const before = fake.stats().textures;
  assert.equal(detectFloatRenderTarget(fake.gl), false, 'legacy target selection respects failed allocation');
  assert.equal(fake.stats().textures, before, 'legacy caller reuses the context report');
}

{
  const capabilities = detectRenderCapabilities(fakeGL().gl);
  const constrained = chooseRawRenderMode(capabilities, { width: 512, height: 512 }, { maxBytes: 64 * 64 * 8 * 4, tileSize: 64 });
  assert.equal(constrained.mode, 'tiled-rgba16f', 'memory budget selects tiles');
  assert.equal(constrained.reason, 'memory-budget-exceeded');
  const unavailable = chooseRawRenderMode(capabilities, { width: 0, height: 64 }, enough);
  assert.equal(unavailable.mode, 'unavailable');
  assert.match(unavailable.reason, /^[a-z]+(?:-[a-z]+)+$/);
}

console.log('raw capability decisions: PASS');
