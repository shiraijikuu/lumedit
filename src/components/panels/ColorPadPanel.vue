<template>
  <div class="color-panel">
    <div class="head">
      <span class="title">{{ t('colorPad.title') }}</span>
      <ToggleSwitch :model-value="pad.enabled" @update:model-value="onEnable" />
    </div>

    <div class="pad-area" :class="{ disabled: !store.hasImage }">
      <!-- 方形二维调色盘：X=饱和（左淡右浓），Y=明度（上亮下暗），底色取画面主体色 -->
      <div
        ref="padEl"
        class="pad"
        :class="{ active: pad.enabled }"
        :style="padBackground"
        @pointerdown="onPadDown"
        @pointermove="onPadMove"
        @pointerup="onPadUp"
        @pointercancel="onPadUp"
        @dblclick="recenter"
      >
        <span class="corner tl">{{ t('colorPad.light') }}·{{ t('colorPad.muted') }}</span>
        <span class="corner tr">{{ t('colorPad.light') }}·{{ t('colorPad.vivid') }}</span>
        <span class="corner bl">{{ t('colorPad.dark') }}·{{ t('colorPad.muted') }}</span>
        <span class="corner br">{{ t('colorPad.dark') }}·{{ t('colorPad.vivid') }}</span>

        <!-- 十字准星：向四边延伸的虚线定位 + 中心实线十字 -->
        <span class="guide-v" :style="{ left: handlePos.left }"></span>
        <span class="guide-h" :style="{ top: handlePos.top }"></span>
        <span class="cross" :style="handlePos">
          <span class="cross-h"></span>
          <span class="cross-v"></span>
          <span class="cross-dot"></span>
        </span>
      </div>

      <!-- 右侧竖向柔光（Orton），iOS 风竖滑条 -->
      <div class="glow-col">
        <div class="vtrack">
          <input
            class="vrange"
            type="range"
            min="0"
            max="1"
            step="0.01"
            :value="pad.glow"
            :aria-label="t('colorPad.glow')"
            @pointerdown="beginScrub"
            @pointerup="endScrub"
            @input="onGlowInput"
            @dblclick="resetGlow"
          />
        </div>
        <span class="glow-label">{{ t('colorPad.glow') }}</span>
      </div>
    </div>

    <!-- 滤镜强度：自定义 iOS 风胶囊滑条 -->
    <div class="isl">
      <span class="isl-label">{{ t('colorPad.strength') }}</span>
      <div
        ref="strengthEl"
        class="isl-track"
        :class="{ dragging: strengthDrag }"
        role="slider"
        tabindex="0"
        :aria-label="t('colorPad.strength')"
        :aria-valuemin="0"
        :aria-valuemax="100"
        :aria-valuenow="strengthPct"
        @pointerdown="onStrengthDown"
        @pointermove="onStrengthMove"
        @pointerup="onStrengthUp"
        @pointercancel="onStrengthUp"
        @dblclick="resetStrength"
        @keydown="onStrengthKey"
      >
        <span class="isl-cap left"></span>
        <span class="isl-cap right"></span>
        <div class="isl-fill" :style="fillStyle"></div>
        <div class="isl-thumb" :style="{ left: strengthPct + '%' }">
          <span class="isl-bubble" :class="{ show: strengthDrag }">{{ strengthPct }}</span>
        </div>
      </div>
      <span class="isl-val">{{ strengthPct }}</span>
    </div>

    <div class="row-actions">
      <button type="button" class="ghost mini" @click="resetAll">{{ t('colorPad.reset') }}</button>
      <span class="center-tip">{{ t('colorPad.center') }}</span>
    </div>

    <p class="hint">{{ t('colorPad.hint') }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import ToggleSwitch from '../ui/ToggleSwitch.vue';

const store = useEditorStore();
const pad = computed(() => store.params.colorPad);
const padEl = ref<HTMLDivElement | null>(null);
let dragging = false;

const handlePos = computed(() => ({
  left: `${((pad.value.x + 1) / 2) * 100}%`,
  top: `${((1 - pad.value.y) / 2) * 100}%`,
}));

// 盘底色：明度渐变（上亮下暗）叠加 左灰→主体色 的饱和渐变
const padBackground = computed(() => {
  const h = Math.round(store.dominantHue);
  const c = Math.round(store.dominantChroma * 100);
  return {
    backgroundImage:
      'linear-gradient(to top, rgba(0,0,0,0.86), rgba(255,255,255,0.42)),' +
      `linear-gradient(to right, hsl(${h}, ${Math.round(c * 0.16)}%, 50%), hsl(${h}, ${c}%, 52%))`,
  };
});

// 滤镜强度自定义滑条
const strengthEl = ref<HTMLDivElement | null>(null);
const strengthDrag = ref(false);
const strengthPct = computed(() => Math.round(pad.value.strength * 100));
// 已填充段跟随色盘主体色（而非固定紫蓝），带同色发光
const fillStyle = computed(() => {
  const h = Math.round(store.dominantHue);
  return {
    width: `${strengthPct.value}%`,
    background: `linear-gradient(90deg, hsl(${h}, 58%, 52%), hsl(${h}, 82%, 63%))`,
    boxShadow: `0 0 8px hsla(${h}, 85%, 60%, 0.45)`,
  };
});

function setStrengthFromClient(clientX: number): void {
  const el = strengthEl.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const v = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  store.params.colorPad.strength = Math.round(v * 100) / 100;
}

function onStrengthDown(e: PointerEvent): void {
  if (!store.hasImage) return;
  e.preventDefault();
  strengthDrag.value = true;
  strengthEl.value?.setPointerCapture(e.pointerId);
  beginScrub(); // 一次拖动只压一次撤销栈
  setStrengthFromClient(e.clientX);
}
function onStrengthMove(e: PointerEvent): void {
  if (!strengthDrag.value) return;
  setStrengthFromClient(e.clientX);
}
function onStrengthUp(e: PointerEvent): void {
  if (!strengthDrag.value) return;
  strengthDrag.value = false;
  try {
    strengthEl.value?.releasePointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }
  endScrub();
}
let keyScrubTimer: ReturnType<typeof setTimeout> | null = null;
function onStrengthKey(e: KeyboardEvent): void {
  if (!store.hasImage) return;
  const step = e.shiftKey ? 0.1 : 0.01;
  let v = pad.value.strength;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') v -= step;
  else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') v += step;
  else if (e.key === 'Home') v = 0;
  else if (e.key === 'End') v = 1;
  else return;
  e.preventDefault();
  if (keyScrubTimer === null) beginScrub(); // 连续按键合并为一次撤销步
  else clearTimeout(keyScrubTimer);
  store.params.colorPad.strength = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
  keyScrubTimer = setTimeout(() => {
    keyScrubTimer = null;
    endScrub();
  }, 300);
}

function clamp1(v: number): number {
  return Math.min(1, Math.max(-1, v));
}

function posFromEvent(e: PointerEvent): { nx: number; ny: number } {
  const el = padEl.value;
  if (!el) return { nx: 0, ny: 0 };
  const rect = el.getBoundingClientRect();
  const nx = clamp1(((e.clientX - rect.left) / rect.width) * 2 - 1);
  const ny = clamp1(1 - ((e.clientY - rect.top) / rect.height) * 2);
  return { nx, ny };
}

function onPadDown(e: PointerEvent): void {
  if (!store.hasImage) return;
  e.preventDefault();
  dragging = true;
  padEl.value?.setPointerCapture(e.pointerId);
  // 一次拖动压一次栈，并在落点即启用
  store.mutate((p) => {
    p.colorPad.enabled = true;
  }, true);
  const { nx, ny } = posFromEvent(e);
  store.params.colorPad.x = nx;
  store.params.colorPad.y = ny;
}

function onPadMove(e: PointerEvent): void {
  if (!dragging) return;
  const { nx, ny } = posFromEvent(e);
  store.params.colorPad.x = nx;
  store.params.colorPad.y = ny;
}

function onPadUp(): void {
  if (!dragging) return;
  dragging = false;
  store.endScrub();
}

function recenter(): void {
  if (!store.hasImage) return;
  store.mutate((p) => {
    p.colorPad.x = 0;
    p.colorPad.y = 0;
  });
}

function onEnable(on: boolean): void {
  store.mutate((p) => {
    p.colorPad.enabled = on;
  });
}

function beginScrub(): void {
  store.mutate(() => {}, true);
}
function endScrub(): void {
  store.endScrub();
}
function resetStrength(): void {
  store.mutate((p) => {
    p.colorPad.strength = 0.8;
  });
}
function onGlowInput(e: Event): void {
  store.params.colorPad.glow = Number((e.target as HTMLInputElement).value);
}
function resetGlow(): void {
  store.mutate((p) => {
    p.colorPad.glow = 0;
  });
}
function resetAll(): void {
  store.mutate((p) => {
    p.colorPad.enabled = false;
    p.colorPad.x = 0;
    p.colorPad.y = 0;
    p.colorPad.strength = 0.8;
    p.colorPad.glow = 0;
  });
}
</script>

<style scoped>
.color-panel {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--txt-0);
}
.pad-area {
  display: flex;
  gap: 12px;
  align-items: stretch;
}
.pad-area.disabled {
  opacity: 0.5;
  pointer-events: none;
}
.pad {
  position: relative;
  flex: 1;
  aspect-ratio: 1 / 1;
  border-radius: 16px;
  cursor: crosshair;
  touch-action: none;
  overflow: hidden;
  border: 1px solid var(--line);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.04), 0 4px 16px rgba(0, 0, 0, 0.18);
}
.pad.active {
  border-color: var(--accent);
}
.corner {
  position: absolute;
  font-size: 9.5px;
  letter-spacing: 0.3px;
  color: rgba(255, 255, 255, 0.92);
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.7);
  pointer-events: none;
  white-space: nowrap;
}
.corner.tl { top: 7px; left: 9px; }
.corner.tr { top: 7px; right: 9px; }
.corner.bl { bottom: 7px; left: 9px; }
.corner.br { bottom: 7px; right: 9px; }

/* 四边虚线定位 */
.guide-v,
.guide-h {
  position: absolute;
  pointer-events: none;
  z-index: 1;
}
.guide-v {
  top: 5px;
  bottom: 5px;
  border-left: 1.5px dashed rgba(255, 255, 255, 0.66);
}
.guide-h {
  left: 5px;
  right: 5px;
  border-top: 1.5px dashed rgba(255, 255, 255, 0.66);
}
/* 中心实线十字准星 */
.cross {
  position: absolute;
  width: 24px;
  height: 24px;
  transform: translate(-50%, -50%);
  pointer-events: none;
  z-index: 2;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.55));
}
.cross-h,
.cross-v {
  position: absolute;
  background: #fff;
  border-radius: 1px;
}
.cross-h {
  left: 50%;
  top: 50%;
  width: 20px;
  height: 2px;
  transform: translate(-50%, -50%);
}
.cross-v {
  left: 50%;
  top: 50%;
  width: 2px;
  height: 20px;
  transform: translate(-50%, -50%);
}
.cross-dot {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--accent, #0a84ff);
  transform: translate(-50%, -50%);
  box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.9);
}

/* 右侧柔光竖滑条 */
.glow-col {
  flex: none;
  width: 36px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
}
.vtrack {
  flex: 1;
  width: 6px;
  border-radius: 3px;
  background: rgba(120, 128, 128, 0.28);
  position: relative;
  overflow: hidden;
}
.vrange {
  position: absolute;
  inset: 0;
  width: 30px;
  height: 100%;
  margin-left: -12px;
  -webkit-appearance: none;
  appearance: none;
  background: transparent;
  writing-mode: vertical-lr;
  direction: rtl;
  cursor: pointer;
}
.glow-label {
  font-size: 10.5px;
  color: var(--txt-1);
  writing-mode: vertical-lr;
  letter-spacing: 1px;
}

/* iOS 风自定义横向胶囊滑条（滤镜强度） */
.isl {
  display: flex;
  align-items: center;
  gap: 10px;
}
.isl-label {
  font-size: 12.5px;
  color: var(--txt-1);
  flex: none;
}
.isl-val {
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--txt-0);
  width: 30px;
  text-align: right;
  flex: none;
}
.isl-track {
  position: relative;
  flex: 1;
  height: 28px;
  margin: 0 2px;
  cursor: pointer;
  touch-action: none;
  outline: none;
}
.isl-track::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  height: 3px;
  transform: translateY(-50%);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.12);
  box-shadow: inset 0 1px 1.5px rgba(0, 0, 0, 0.35);
}
.isl-track:focus-visible::before {
  box-shadow: inset 0 1px 1.5px rgba(0, 0, 0, 0.35), 0 0 0 3px rgba(10, 132, 255, 0.22);
}
/* 两端刻度圆点 */
.isl-cap {
  position: absolute;
  top: 50%;
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.3);
  transform: translateY(-50%);
  pointer-events: none;
}
.isl-cap.left {
  left: 0;
}
.isl-cap.right {
  right: 0;
}
.isl-fill {
  position: absolute;
  left: 0;
  top: 50%;
  height: 3px;
  transform: translateY(-50%);
  border-radius: 2px;
  transition: width 0.12s ease-out, background 0.2s ease;
}
.isl-track.dragging .isl-fill {
  transition: none;
}
.isl-thumb {
  position: absolute;
  top: 50%;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.82);
  backdrop-filter: blur(8px) saturate(160%);
  -webkit-backdrop-filter: blur(8px) saturate(160%);
  border: 0.5px solid rgba(255, 255, 255, 0.55);
  box-shadow:
    0 2px 6px rgba(0, 0, 0, 0.32),
    0 0.5px 1.5px rgba(0, 0, 0, 0.18),
    inset 0 1px 1px rgba(255, 255, 255, 0.95),
    0 0 6px rgba(255, 255, 255, 0.25);
  transform: translate(-50%, -50%);
  transition: transform 0.14s cubic-bezier(0.34, 1.56, 0.64, 1);
  pointer-events: none;
  display: flex;
  align-items: center;
  justify-content: center;
}
.isl-track.dragging .isl-thumb {
  transform: translate(-50%, -50%) scale(0.9);
  transition: transform 0.08s ease-out;
}
.isl-bubble {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 50%;
  transform: translateX(-50%) translateY(4px) scale(0.9);
  transform-origin: bottom center;
  background: rgba(28, 28, 32, 0.72);
  backdrop-filter: blur(14px) saturate(160%);
  -webkit-backdrop-filter: blur(14px) saturate(160%);
  border: 0.5px solid rgba(255, 255, 255, 0.14);
  color: #fff;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  padding: 3px 8px;
  border-radius: 8px;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.14s ease, transform 0.14s ease;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
}
.isl-bubble::after {
  content: '';
  position: absolute;
  top: 100%;
  left: 50%;
  transform: translateX(-50%);
  border: 4px solid transparent;
  border-top-color: rgba(28, 28, 32, 0.72);
}
.isl-bubble.show {
  opacity: 1;
  transform: translateX(-50%) translateY(0) scale(1);
}

/* 右侧柔光竖滑条的原生 thumb（横滑条已自定义，不再使用 .hrange） */
.vrange::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #fff;
  border: none;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35), 0 0 0 rgba(0, 0, 0, 0.08);
  cursor: pointer;
}
.vrange::-moz-range-thumb {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #fff;
  border: none;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
  cursor: pointer;
}

.row-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.ghost.mini {
  padding: 6px 14px;
  font-size: 12px;
  border-radius: 9px;
  border: 1px solid rgba(120, 128, 128, 0.28);
  background: transparent;
  color: var(--txt-0);
  cursor: pointer;
}
.center-tip {
  font-size: 10.5px;
  color: var(--txt-2);
}
.hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.55;
  color: var(--txt-2);
}
</style>
