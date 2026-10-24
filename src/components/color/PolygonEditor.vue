<template>
  <div class="poly-editor">
    <img v-if="bg" :src="bg" class="bg" alt="" />
    <svg
      ref="svgRef"
      class="overlay"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @dblclick.prevent="onAdd"
    >
      <polygon :points="polyPoints" class="poly-shape" />
      <circle
        v-for="(pt, i) in points"
        :key="i"
        :cx="pt[0] * 100"
        :cy="pt[1] * 100"
        r="2.4"
        class="poly-pt"
        :class="{ active: drag === i }"
        @pointerdown.stop="onDown($event, i)"
        @dblclick.stop="onRemove(i)"
      />
    </svg>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useEditorStore } from '@/stores/editor';

const props = defineProps<{
  modelValue: Array<[number, number]>;
}>();
const emit = defineEmits<{
  (e: 'update:modelValue', v: Array<[number, number]>): void;
  (e: 'scrubStart'): void;
  (e: 'scrubEnd'): void;
}>();

const store = useEditorStore();
const svgRef = ref<SVGSVGElement | null>(null);
const drag = ref<number | null>(null);
const bg = ref<string>('');

const points = computed(() => props.modelValue);
const polyPoints = computed(() => props.modelValue.map((q) => `${(q[0] * 100).toFixed(2)},${(q[1] * 100).toFixed(2)}`).join(' '));

onMounted(() => {
  try {
    bg.value = store.captureAiInputDataUrl(600) ?? '';
  } catch {
    bg.value = '';
  }
});

function toLocal(e: PointerEvent): [number, number] {
  const rect = svgRef.value!.getBoundingClientRect();
  return [
    Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
    Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
  ];
}

function emitNext(next: Array<[number, number]>): void {
  emit('update:modelValue', next);
}

function onDown(e: PointerEvent, i: number): void {
  (e.target as Element).setPointerCapture?.(e.pointerId);
  drag.value = i;
  emit('scrubStart');
}
function onMove(e: PointerEvent): void {
  if (drag.value === null) return;
  const local = toLocal(e);
  const next = props.modelValue.map((q) => [...q] as [number, number]);
  next[drag.value] = local;
  emitNext(next);
}
function onUp(): void {
  if (drag.value === null) return;
  drag.value = null;
  emit('scrubEnd');
}

/** 双击空白：在该位置插入顶点，并按相对重心的极角重排，保持多边形环绕顺序 */
function onAdd(e: MouseEvent): void {
  if (props.modelValue.length >= 24) return;
  const rect = svgRef.value!.getBoundingClientRect();
  const x = (e.clientX - rect.left) / rect.width;
  const y = (e.clientY - rect.top) / rect.height;
  const next = props.modelValue.map((q) => [...q] as [number, number]);
  next.push([x, y]);
  let cx = 0, cy = 0;
  next.forEach((q) => { cx += q[0]; cy += q[1]; });
  cx /= next.length;
  cy /= next.length;
  next.sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  emit('scrubStart');
  emitNext(next);
  emit('scrubEnd');
}

/** 双击顶点：删除（至少保留 3 个） */
function onRemove(i: number): void {
  if (props.modelValue.length <= 3) return;
  emit('scrubStart');
  emitNext(props.modelValue.filter((_, k) => k !== i));
  emit('scrubEnd');
}
</script>

<style scoped>
.poly-editor {
  position: relative;
  width: 100%;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--line);
  background: var(--bg-0);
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
  cursor: crosshair;
}
.poly-shape {
  fill: rgba(10, 132, 255, 0.18);
  stroke: #0a84ff;
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
}
.poly-pt {
  fill: #fff;
  stroke: #0b0c0f;
  stroke-width: 0.6;
  cursor: grab;
}
.poly-pt.active {
  fill: var(--accent);
  r: 3.2;
}
</style>
