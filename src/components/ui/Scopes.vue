<template>
  <div class="scopes">
    <div class="scope-tabs">
      <button
        v-for="m in MODES"
        :key="m.id"
        class="scope-tab"
        :class="{ active: mode === m.id }"
        @click="mode = m.id"
      >
        {{ t(m.labelKey) }}
      </button>
    </div>
    <canvas ref="canvasRef" class="scope-canvas"></canvas>
    <div class="scope-readout">
      <span class="ro-item" :title="t('scope.mean')">{{ t('scope.meanShort') }} {{ meanText }}</span>
      <span class="ro-item" :title="t('scope.stdDev')">{{ t('scope.stdDevShort') }} {{ stdText }}</span>
      <span class="ro-item" :title="t('scope.median')">{{ t('scope.medianShort') }} {{ medianText }}</span>
      <span class="ro-spacer"></span>
      <span class="ro-item" :class="{ warn: shadowWarn }" :title="t('scope.clipShadow')">
        {{ t('scope.clipShadowShort') }} {{ shadowText }}
      </span>
      <span class="ro-item" :class="{ warn: highlightWarn }" :title="t('scope.clipHighlight')">
        {{ t('scope.clipHighlightShort') }} {{ highlightText }}
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch, nextTick } from 'vue';
import { t } from '@/i18n';
import { vectorscopeTargets, type ScopeData, type WaveformGrid } from '@/core/scope/scopes';
import { createScopeAnalysisConsumer, scopeFrame } from '@/core/analysis/scopeBus';

const MODES = [
  { id: 'waveform', labelKey: 'scope.waveform' },
  { id: 'vectorscope', labelKey: 'scope.vectorscope' },
  { id: 'parade', labelKey: 'scope.parade' },
] as const;
type Mode = (typeof MODES)[number]['id'];
const mode = ref<Mode>('waveform');

const canvasRef = ref<HTMLCanvasElement | null>(null);
let raf = 0;
let cached: ScopeData | null = null;
const setAnalysisVisible = createScopeAnalysisConsumer();
let analysisObserver: IntersectionObserver | null = null;

watch(
  canvasRef,
  (canvas) => {
    analysisObserver?.disconnect();
    analysisObserver = null;
    setAnalysisVisible(false);
    if (!canvas) return;
    if (typeof IntersectionObserver === 'undefined') {
      setAnalysisVisible(true);
      return;
    }
    analysisObserver = new IntersectionObserver((entries) => {
      setAnalysisVisible(entries.some((entry) => entry.isIntersecting));
    });
    analysisObserver.observe(canvas);
  },
  { flush: 'post' }
);

// 明度读数与溢出：数据由 HistogramAnalyzer 在出图时算好，这里只取用（不重算统计）
const CLIP_WARN = 0.005;
const analysis = computed(() => scopeFrame.value?.analysis ?? null);
const meanText = computed(() => Math.round(analysis.value?.lumaStats.mean ?? 0).toString());
const stdText = computed(() => (analysis.value?.lumaStats.stdDev ?? 0).toFixed(1));
const medianText = computed(() => Math.round(analysis.value?.lumaStats.median ?? 0).toString());
const shadowText = computed(() => ((analysis.value?.clip.shadow ?? 0) * 100).toFixed(1) + '%');
const highlightText = computed(() => ((analysis.value?.clip.highlight ?? 0) * 100).toFixed(1) + '%');
const shadowWarn = computed(() => (analysis.value?.clip.shadow ?? 0) > CLIP_WARN);
const highlightWarn = computed(() => (analysis.value?.clip.highlight ?? 0) > CLIP_WARN);

// 在 cols×rows 离屏画布上按密度成像，再整体放大（避免上万 fillRect）
function gridImage(grid: WaveformGrid, parade: boolean): HTMLCanvasElement {
  const { cols, rows, r, g, b } = grid;
  const cv = document.createElement('canvas');
  cv.width = cols;
  cv.height = rows;
  const c = cv.getContext('2d')!;
  const img = c.createImageData(cols, rows);
  // 列内最大计数（密度归一，波形按列更易读）
  const colMax = new Float32Array(cols);
  if (parade) {
    const block = cols / 3;
    for (let ox = 0; ox < cols; ox++) {
      const blockIdx = Math.min(2, Math.floor(ox / block));
      const srcCol = Math.min(cols - 1, Math.floor(((ox % block) / block) * cols));
      const chan = blockIdx === 0 ? r : blockIdx === 1 ? g : b;
      let mx = 1;
      for (let row = 0; row < rows; row++) mx = Math.max(mx, chan[srcCol * rows + row]);
      for (let row = 0; row < rows; row++) {
        const v = Math.min(255, Math.round(255 * Math.sqrt(chan[srcCol * rows + row] / mx) * 1.5));
        const oi = (row * cols + ox) * 4;
        if (blockIdx === 0) img.data[oi] = v;
        else if (blockIdx === 1) img.data[oi + 1] = v;
        else img.data[oi + 2] = v;
        img.data[oi + 3] = v ? 255 : 0;
      }
      colMax[ox] = mx;
    }
  } else {
    for (let cx = 0; cx < cols; cx++) {
      let mx = 1;
      for (let row = 0; row < rows; row++) {
        mx = Math.max(mx, r[cx * rows + row], g[cx * rows + row], b[cx * rows + row]);
      }
      for (let row = 0; row < rows; row++) {
        const k = cx * rows + row;
        const rr = Math.min(255, Math.round(255 * Math.sqrt(r[k] / mx) * 1.6));
        const gg = Math.min(255, Math.round(255 * Math.sqrt(g[k] / mx) * 1.6));
        const bb = Math.min(255, Math.round(255 * Math.sqrt(b[k] / mx) * 1.6));
        const oi = k * 4;
        img.data[oi] = rr;
        img.data[oi + 1] = gg;
        img.data[oi + 2] = bb;
        img.data[oi + 3] = rr | gg | bb ? 255 : 0;
      }
      colMax[cx] = mx;
    }
  }
  c.putImageData(img, 0, 0);
  return cv;
}

function vecImage(data: ScopeData): HTMLCanvasElement {
  const n = data.vec.n;
  const cv = document.createElement('canvas');
  cv.width = n;
  cv.height = n;
  const c = cv.getContext('2d')!;
  const img = c.createImageData(n, n);
  let mx = 1;
  for (let i = 0; i < data.vec.grid.length; i++) mx = Math.max(mx, data.vec.grid[i]);
  for (let i = 0; i < data.vec.grid.length; i++) {
    const v = Math.min(255, Math.round(255 * Math.sqrt(data.vec.grid[i] / mx) * 1.8));
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = v ? 230 : 0;
  }
  c.putImageData(img, 0, 0);
  return cv;
}

function drawGridlines(ctx: CanvasRenderingContext2D, W: number, H: number): void {
  ctx.strokeStyle = 'rgba(255,255,255,0.10)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < 4; i++) {
    const y = (i / 4) * H;
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
  }
  ctx.stroke();
}

function render(): void {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 260;
  const cssH = canvas.clientHeight || 120;
  const W = Math.round(cssW * dpr);
  const H = Math.round(cssH * dpr);
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.fillStyle = '#0a0a0c';
  ctx.fillRect(0, 0, W, H);
  // 无图 / 上下文丢失：只留空底，不能继续显示上一张的波形
  if (!cached) return;

  if (mode.value === 'vectorscope') {
    const src = vecImage(cached);
    // 留出安全边距，目标色标签不贴边裁切
    const pad = Math.max(8, Math.round(8 * dpr));
    const side = Math.max(1, Math.min(W, H) - pad * 2);
    const originX = (W - side) / 2;
    const originY = (H - side) / 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(originX, originY, side, side);
    ctx.clip();
    ctx.translate(originX, originY);
    // 参考圆 + 十字
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.beginPath();
    ctx.arc(side / 2, side / 2, side * 0.46, 0, Math.PI * 2);
    ctx.moveTo(0, side / 2);
    ctx.lineTo(side, side / 2);
    ctx.moveTo(side / 2, 0);
    ctx.lineTo(side / 2, side);
    ctx.stroke();
    ctx.drawImage(src, 0, 0, side, side);
    // 目标色标记：坐标钳制在绘制区内，避免 R/B 等边缘色标被裁掉
    const targets = vectorscopeTargets(cached.vec.n);
    const scale = side / cached.vec.n;
    const labelPad = 7 * dpr;
    ctx.font = `${10 * dpr}px system-ui`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const [name, p] of Object.entries(targets)) {
      const x = Math.min(side - labelPad, Math.max(labelPad, p.x * scale));
      const y = Math.min(side - labelPad, Math.max(labelPad, p.y * scale));
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.fillText(name, x, y);
    }
    ctx.restore();
  } else {
    const src = gridImage(mode.value === 'parade' ? cached.parade : cached.wave, mode.value === 'parade');
    drawGridlines(ctx, W, H);
    ctx.save();
    ctx.translate(0, H);
    ctx.scale(1, -1); // 波形底部为黑、顶部为白
    ctx.drawImage(src, 0, 0, W, H);
    ctx.restore();
    if (mode.value === 'parade') {
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.beginPath();
      ctx.moveTo(W / 3, 0); ctx.lineTo(W / 3, H);
      ctx.moveTo((2 * W) / 3, 0); ctx.lineTo((2 * W) / 3, H);
      ctx.stroke();
    }
  }
}

/**
 * 网格已由 scopeBus 在渲染器出图后算好（readOutputPixels 读的是 currentTexture，
 * 即**调色后**的结果），这里只是取用 —— 不再自己读 previewBitmap（解码原图）跑一趟
 * OffscreenCanvas 统计，因此也不需要 cacheToken 那套异步过期丢弃机制。
 */
function recompute(): void {
  const frame = scopeFrame.value;
  cached = frame ? frame.scopes : null;
  render();
}

function schedule(): void {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => nextTick(recompute));
}

// 调色后输出变化即重算：拖动任何调色滑块，波形 / Parade / 矢量示波器都会跟随
watch(scopeFrame, schedule, { immediate: true });
watch(mode, () => requestAnimationFrame(render));
if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(() => requestAnimationFrame(render));
  watch(canvasRef, (el, _, onCleanup) => {
    if (el) ro.observe(el);
    onCleanup(() => ro.disconnect());
  }, { immediate: true });
}
onUnmounted(() => {
  cancelAnimationFrame(raf);
  analysisObserver?.disconnect();
  setAnalysisVisible(false);
});
</script>

<style scoped>
.scopes {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}
.scope-tabs {
  display: flex;
  gap: 4px;
}
.scope-tab {
  flex: 1;
  min-width: 0;
  padding: 5px 0;
  font-size: 11px;
  line-height: 1.2;
  white-space: normal;
  overflow-wrap: anywhere;
  border-radius: 7px;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  /* 不用 transition: all —— 会连带触发不必要的合成；只过渡实际变化的三项 */
  transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.scope-tab.active {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
}
.scope-canvas {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  height: 120px;
  box-sizing: border-box;
  display: block;
  border-radius: 8px;
  background: #0a0a0c;
  border: 1px solid var(--line);
}
.scope-readout {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
  min-width: 0;
  overflow: hidden;
}
.ro-item {
  white-space: nowrap;
}
.ro-spacer {
  flex: 1;
}
.ro-item.warn {
  color: #ff6b5e;
}
</style>
