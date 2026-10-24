<template>
  <canvas ref="canvasRef" class="histogram"></canvas>
</template>

<script setup lang="ts">
import { onUnmounted, ref, watch, nextTick } from 'vue';
import { createScopeAnalysisConsumer, scopeFrame } from '@/core/analysis/scopeBus';

const canvasRef = ref<HTMLCanvasElement | null>(null);
const BINS = 256;
let raf = 0;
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

function drawChannel(
  ctx: CanvasRenderingContext2D,
  hist: Uint32Array,
  max: number,
  fill: string,
  w: number,
  h: number
): void {
  ctx.beginPath();
  ctx.moveTo(0, h);
  for (let i = 0; i < BINS; i++) {
    const v = Math.sqrt(hist[i] / max); // sqrt 压缩，暗部更易读
    const x = (i / (BINS - 1)) * w;
    const y = h - v * h;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function render(): void {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 260;
  const cssH = canvas.clientHeight || 72;
  const W = Math.round(cssW * dpr);
  const H = Math.round(cssH * dpr);
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, W, H);

  // 数据源是 scopeBus（渲染器 readOutputPixels 读的 currentTexture = 管线末端），
  // 所以拖动任何调色滑块都会重绘。无图 / 上下文丢失时 hist 为 null，只留空底，
  // 不能继续显示上一张的分布。
  const hist = scopeFrame.value?.analysis.histogram;
  if (!hist) return;

  const { r, g, b, luma } = hist;
  let max = 1;
  for (let i = 0; i < BINS; i++) max = Math.max(max, r[i], g[i], b[i], luma[i]);

  // 两端溢出警示条：有像素压在最边缘才画，深浅随溢出比例（>2% 视为明显）
  const clip = scopeFrame.value?.analysis.clip;
  if (clip) {
    const bar = Math.max(2, Math.round(3 * dpr));
    if (clip.shadow > 0.001) {
      ctx.fillStyle = 'rgba(10,132,255,' + Math.min(0.5, 0.12 + clip.shadow * 4).toFixed(3) + ')';
      ctx.fillRect(0, 0, bar, H);
    }
    if (clip.highlight > 0.001) {
      ctx.fillStyle = 'rgba(255,69,58,' + Math.min(0.5, 0.12 + clip.highlight * 4).toFixed(3) + ')';
      ctx.fillRect(W - bar, 0, bar, H);
    }
  }
  drawChannel(ctx, r, max, 'rgba(255,69,58,0.28)', W, H);
  drawChannel(ctx, g, max, 'rgba(48,209,88,0.28)', W, H);
  drawChannel(ctx, b, max, 'rgba(10,132,255,0.32)', W, H);
  // 明度轮廓
  ctx.beginPath();
  for (let i = 0; i < BINS; i++) {
    const v = Math.sqrt(luma[i] / max);
    const x = (i / (BINS - 1)) * W;
    const y = H - v * H;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = 1 * dpr;
  ctx.stroke();
}

function schedule(): void {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => nextTick(render));
}

watch(scopeFrame, schedule, { immediate: true });
if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(schedule);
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
.histogram {
  width: 100%;
  height: 72px;
  display: block;
  border-radius: 8px;
  background: var(--bg-0);
  border: 1px solid var(--line);
}
</style>
