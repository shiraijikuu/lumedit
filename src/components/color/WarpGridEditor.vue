<template>
  <div class="warp-grid">
    <canvas ref="bgRef" class="bg" width="480" height="280"></canvas>
    <svg
      ref="svgRef"
      class="overlay"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
    >
      <!-- 变形网格连线 -->
      <g class="mesh" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="0.35" vector-effect="non-scaling-stroke">
        <polyline v-for="r in ROWS" :key="'h' + r" :points="rowPoints(r - 1)" />
        <polyline v-for="c in COLS" :key="'v' + c" :points="colPoints(c - 1)" />
      </g>
      <circle
        v-for="p in positions"
        :key="p.c + '_' + p.r"
        :cx="p.sx"
        :cy="p.sy"
        r="1.6"
        class="wpt"
        :class="{ active: dragC === p.c && dragR === p.r }"
        @pointerdown.stop="onDown($event, p.c, p.r)"
        @dblclick.stop="resetPoint(p.c, p.r)"
      />
    </svg>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { WARP_COLS, WARP_ROWS } from '@/types/EditParams';

const props = defineProps<{
  dh: number[];
  ds: number[];
}>();
const emit = defineEmits<{
  (e: 'update', c: number, r: number, dh: number, ds: number): void;
  (e: 'scrubStart'): void;
  (e: 'scrubEnd'): void;
}>();

const COLS = WARP_COLS;
const ROWS = WARP_ROWS;
const bgRef = ref<HTMLCanvasElement | null>(null);
const svgRef = ref<SVGSVGElement | null>(null);
const dragC = ref<number | null>(null);
const dragR = ref<number | null>(null);

function origU(c: number): number {
  return (c + 0.5) / COLS;
}
function origV(r: number): number {
  return r / (ROWS - 1);
}
function idx(c: number, r: number): number {
  return r * COLS + c;
}

const positions = computed(() => {
  const arr: Array<{ c: number; r: number; sx: number; sy: number }> = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const i = idx(c, r);
      const dh = props.dh[i] ?? 0;
      const ds = props.ds[i] ?? 0;
      arr.push({
        c,
        r,
        sx: (origU(c) + dh / 6) * 100,
        sy: (1 - (origV(r) + ds)) * 100,
      });
    }
  }
  return arr;
});

function posAt(c: number, r: number): { sx: number; sy: number } {
  return positions.value.find((p) => p.c === c && p.r === r)!;
}
function rowPoints(r: number): string {
  const pts: string[] = [];
  for (let c = 0; c < COLS; c++) {
    const p = posAt(c, r);
    pts.push(`${p.sx.toFixed(2)},${p.sy.toFixed(2)}`);
  }
  return pts.join(' ');
}
function colPoints(c: number): string {
  const pts: string[] = [];
  for (let r = 0; r < ROWS; r++) {
    const p = posAt(c, r);
    pts.push(`${p.sx.toFixed(2)},${p.sy.toFixed(2)}`);
  }
  return pts.join(' ');
}

function drawBackground(): void {
  const cv = bgRef.value;
  if (!cv) return;
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  const cw = cv.width / COLS;
  const ch = cv.height / ROWS;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const hue = ((c + 0.5) / COLS) * 360;
      const sat = origV(r);
      ctx.fillStyle = `hsl(${hue}, ${sat * 100}%, 50%)`;
      ctx.fillRect(c * cw, (ROWS - 1 - r) * ch, cw + 1, ch + 1);
    }
  }
}
onMounted(drawBackground);

function toLocal(e: PointerEvent): { x: number; y: number } {
  const rect = svgRef.value!.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) / rect.width,
    y: (e.clientY - rect.top) / rect.height,
  };
}

function onDown(e: PointerEvent, c: number, r: number): void {
  (e.target as Element).setPointerCapture?.(e.pointerId);
  dragC.value = c;
  dragR.value = r;
  emit('scrubStart');
}

function onMove(e: PointerEvent): void {
  if (dragC.value === null || dragR.value === null) return;
  const local = toLocal(e);
  const c = dragC.value;
  const r = dragR.value;
  const dh = Math.min(1, Math.max(-1, (local.x - origU(c)) * 6));
  const ds = Math.min(1, Math.max(-1, 1 - local.y - origV(r)));
  emit('update', c, r, dh, ds);
}

function onUp(): void {
  if (dragC.value === null) return;
  dragC.value = null;
  dragR.value = null;
  emit('scrubEnd');
}

function resetPoint(c: number, r: number): void {
  emit('update', c, r, 0, 0);
}
</script>

<style scoped>
.warp-grid {
  position: relative;
  width: 100%;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--line);
}
.bg,
.overlay {
  display: block;
  width: 100%;
}
.bg {
  height: auto;
}
.overlay {
  position: absolute;
  inset: 0;
  height: 100%;
  touch-action: none;
}
.wpt {
  fill: #fff;
  stroke: #0b0c0f;
  stroke-width: 0.5;
  cursor: grab;
}
.wpt.active {
  fill: var(--accent);
  r: 2.4;
}
</style>
