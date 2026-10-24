<template>
  <div class="panel">
    <!-- 色阶 -->
    <CollapseSection>
      <template #title>{{ t('classic.levels') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.levels.enabled" @update:model-value="enableLevels" />
      </template>
      <Histogram />
      <div class="hue-row levels-channels">
        <button
          v-for="ch in LEVEL_CHANNELS"
          :key="ch.key"
          class="hue-chip"
          :class="{ active: store.params.levels.channel === ch.key }"
          @click="store.params.levels.channel = ch.key"
        >
          {{ t(ch.labelKey) }}
        </button>
      </div>
      <div class="picker-row">
        <button
          v-for="p in LEVEL_PICKS"
          :key="p.key"
          class="picker-btn"
          :class="{ active: store.levelsPicker === p.key }"
          :title="t(p.tipKey)"
          @click="store.toggleLevelsPicker(p.key)"
        >
          <span class="dot" :style="{ background: p.color }"></span>
          {{ t(p.labelKey) }}
        </button>
      </div>
      <SliderRow
        :label="t('classic.inBlack')"
        :model-value="activeLevels.inputBlack"
        :min="0" :max="254" :step="1" :decimals="0"
        @update:model-value="setLevels('inputBlack', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setLevels('inputBlack', 0)"
      />
      <SliderRow
        :label="t('classic.inWhite')"
        :model-value="activeLevels.inputWhite"
        :min="1" :max="255" :step="1" :decimals="0"
        @update:model-value="setLevels('inputWhite', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setLevels('inputWhite', 255)"
      />
      <SliderRow
        :label="t('classic.gamma')"
        :model-value="activeLevels.gamma"
        :min="0.1" :max="10" :step="0.01" :decimals="2"
        :hint="t('classic.gammaHint')"
        @update:model-value="setLevels('gamma', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setLevels('gamma', 1)"
      />
      <SliderRow
        :label="t('classic.outBlack')"
        :model-value="activeLevels.outputBlack"
        :min="0" :max="255" :step="1" :decimals="0"
        @update:model-value="setLevels('outputBlack', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setLevels('outputBlack', 0)"
      />
      <SliderRow
        :label="t('classic.outWhite')"
        :model-value="activeLevels.outputWhite"
        :min="0" :max="255" :step="1" :decimals="0"
        @update:model-value="setLevels('outputWhite', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setLevels('outputWhite', 255)"
      />
    </CollapseSection>

    <!-- 通道混合器 -->
    <CollapseSection>
      <template #title>{{ t('classic.mixer') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.channelMixer.enabled" @update:model-value="enableMixer" />
      </template>
      <template v-for="out in MIXER_OUTS" :key="out.key">
        <div class="zone-label">{{ t(out.labelKey) }}</div>
        <SliderRow
          v-for="(src, i) in MIXER_SRCS"
          :key="out.key + i"
          :label="t(src)"
          :model-value="store.params.channelMixer[out.key][i]"
          :min="-200" :max="200" :step="1" :decimals="0"
          @update:model-value="setMix(out.key, i, $event)"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="setMix(out.key, i, i === MIXER_OUTS.indexOf(out) ? 100 : 0)"
        />
        <SliderRow
          :label="t('classic.mixerConst')"
          :model-value="store.params.channelMixer.constant[MIXER_OUTS.indexOf(out)]"
          :min="-100" :max="100" :step="1" :decimals="0"
          @update:model-value="setConst(MIXER_OUTS.indexOf(out), $event)"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="setConst(MIXER_OUTS.indexOf(out), 0)"
        />
      </template>
      <div class="check-row">
        <label class="check">
          <input type="checkbox" :checked="store.params.channelMixer.monochrome" @change="setMono(($event.target as HTMLInputElement).checked)" />
          <span>{{ t('classic.mixerMono') }}</span>
        </label>
        <label class="check">
          <input type="checkbox" :checked="store.params.channelMixer.preserveLuminosity" @change="setMixPreserve(($event.target as HTMLInputElement).checked)" />
          <span>{{ t('classic.mixerPreserve') }}</span>
        </label>
      </div>
    </CollapseSection>

    <!-- 可选颜色 -->
    <CollapseSection>
      <template #title>{{ t('classic.selective') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.selectiveColor.enabled" @update:model-value="enableSelective" />
      </template>
      <div class="hue-row">
        <button
          v-for="hue in SELECTIVE_HUES"
          :key="hue"
          class="hue-chip"
          :class="{ active: activeHue === hue }"
          @click="activeHue = hue"
        >
          <span class="swatch" :style="{ background: HUE_SWATCH[hue] }"></span>
          {{ t('classic.hue_' + hue) }}
        </button>
      </div>
      <div class="method-row">
        <button class="method-btn" :class="{ active: store.params.selectiveColor.method === 'relative' }" @click="setMethod('relative')">
          {{ t('classic.relative') }}
        </button>
        <button class="method-btn" :class="{ active: store.params.selectiveColor.method === 'absolute' }" @click="setMethod('absolute')">
          {{ t('classic.absolute') }}
        </button>
      </div>
      <SliderRow
        v-for="ink in INK_KEYS"
        :key="ink.key"
        :label="t(ink.labelKey)"
        :model-value="store.params.selectiveColor.colors[activeHue][ink.key]"
        :min="-100" :max="100" :step="1" :decimals="0"
        @update:model-value="setInk(ink.key, $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setInk(ink.key, 0)"
      />
    </CollapseSection>

    <!-- 照片滤镜 -->
    <CollapseSection>
      <template #title>{{ t('classic.filter') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.photoFilter.enabled" @update:model-value="enableFilter" />
      </template>
      <div class="hue-row">
        <button
          v-for="p in FILTER_PRESETS"
          :key="p.key"
          class="hue-chip"
          :class="{ active: store.params.photoFilter.preset === p.key }"
          @click="setPreset(p.key)"
        >
          <span class="swatch" :style="{ background: p.css }"></span>
          {{ t('classic.' + p.key) }}
        </button>
      </div>
      <div v-if="store.params.photoFilter.preset === 'custom'" class="opt-row">
        <span>{{ t('classic.filterColor') }}</span>
        <input
          type="color"
          class="color-input"
          :value="hexOf(store.params.photoFilter.color)"
          @input="setCustomColor(($event.target as HTMLInputElement).value)"
        />
      </div>
      <SliderRow
        :label="t('classic.filterDensity')"
        :model-value="store.params.photoFilter.density"
        :min="0" :max="100" :step="1" :decimals="0"
        @update:model-value="setDensity($event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setDensity(25)"
      />
      <div class="check-row">
        <label class="check">
          <input type="checkbox" :checked="store.params.photoFilter.preserveLuminosity" @change="setFilterPreserve(($event.target as HTMLInputElement).checked)" />
          <span>{{ t('classic.filterPreserve') }}</span>
        </label>
      </div>
    </CollapseSection>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import {
  PHOTO_FILTER_PRESETS,
  SELECTIVE_HUES,
  type PhotoFilterPreset,
  type LevelsChannel,
  type SelectiveHue,
} from '@/types/EditParams';
import CollapseSection from '../ui/CollapseSection.vue';
import SliderRow from '../ui/SliderRow.vue';
import ToggleSwitch from '../ui/ToggleSwitch.vue';
import Histogram from '../ui/Histogram.vue';

const store = useEditorStore();

const LEVEL_CHANNELS: { key: LevelsChannel; labelKey: string }[] = [
  { key: 'rgb', labelKey: 'classic.channelRgb' },
  { key: 'red', labelKey: 'classic.channelRed' },
  { key: 'green', labelKey: 'classic.channelGreen' },
  { key: 'blue', labelKey: 'classic.channelBlue' },
];
const activeLevels = computed(() => {
  const lv = store.params.levels;
  return lv.channel === 'rgb' ? lv : lv[lv.channel];
});

const LEVEL_PICKS = [
  { key: 'black' as const, labelKey: 'classic.pickBlack', tipKey: 'classic.pickBlackTip', color: '#1b1b1f' },
  { key: 'gray' as const, labelKey: 'classic.pickGray', tipKey: 'classic.pickGrayTip', color: '#8a8f9c' },
  { key: 'white' as const, labelKey: 'classic.pickWhite', tipKey: 'classic.pickWhiteTip', color: '#f2f2f4' },
];

const MIXER_OUTS = [
  { key: 'red' as const, labelKey: 'classic.mixerOutR' },
  { key: 'green' as const, labelKey: 'classic.mixerOutG' },
  { key: 'blue' as const, labelKey: 'classic.mixerOutB' },
];
const MIXER_SRCS = ['classic.mixerSrcR', 'classic.mixerSrcG', 'classic.mixerSrcB'] as const;

const INK_KEYS = [
  { key: 'c' as const, labelKey: 'classic.inkC' },
  { key: 'm' as const, labelKey: 'classic.inkM' },
  { key: 'y' as const, labelKey: 'classic.inkY' },
  { key: 'k' as const, labelKey: 'classic.inkK' },
];

const HUE_SWATCH: Record<SelectiveHue, string> = {
  red: '#d8443c',
  yellow: '#e6c34a',
  green: '#4aa85a',
  cyan: '#3fb3c4',
  blue: '#3f6fd1',
  magenta: '#c2519f',
  white: '#f2f2f4',
  neutral: '#9a9a9a',
  black: '#232327',
};

const FILTER_PRESETS: { key: PhotoFilterPreset; css: string }[] = (
  Object.keys(PHOTO_FILTER_PRESETS) as PhotoFilterPreset[]
).map((key) => {
  const c = PHOTO_FILTER_PRESETS[key];
  return { key, css: `rgb(${c[0]}, ${c[1]}, ${c[2]})` };
});

const activeHue = ref<SelectiveHue>('red');

function hexOf(rgb: readonly number[]): string {
  const to2 = (v: number): string =>
    Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return '#' + to2(rgb[0] ?? 0) + to2(rgb[1] ?? 0) + to2(rgb[2] ?? 0);
}

// 所有写入都直接改 store.params：撤销快照由 SliderRow 的 scrub-start 统一压一次，
// 与 FilterFxPanel 的既有做法保持一致。
function enableLevels(on: boolean): void {
  store.mutate((p) => {
    p.levels.enabled = on;
  });
}
function setLevels(key: 'inputBlack' | 'inputWhite' | 'gamma' | 'outputBlack' | 'outputWhite', v: number): void {
  const lv = store.params.levels;
  const values = lv.channel === 'rgb' ? lv : lv[lv.channel];
  values[key] = v;
  if (values.inputWhite <= values.inputBlack) values.inputWhite = Math.min(255, values.inputBlack + 1);
}

function enableMixer(on: boolean): void {
  store.mutate((p) => {
    p.channelMixer.enabled = on;
  });
}
function setMix(out: 'red' | 'green' | 'blue', i: number, v: number): void {
  store.params.channelMixer[out][i] = v;
}
function setConst(i: number, v: number): void {
  store.params.channelMixer.constant[i] = v;
}
function setMono(on: boolean): void {
  store.mutate((p) => {
    p.channelMixer.monochrome = on;
  });
}
function setMixPreserve(on: boolean): void {
  store.mutate((p) => {
    p.channelMixer.preserveLuminosity = on;
  });
}

function enableSelective(on: boolean): void {
  store.mutate((p) => {
    p.selectiveColor.enabled = on;
  });
}
function setMethod(m: 'relative' | 'absolute'): void {
  store.mutate((p) => {
    p.selectiveColor.method = m;
  });
}
function setInk(key: 'c' | 'm' | 'y' | 'k', v: number): void {
  store.params.selectiveColor.colors[activeHue.value][key] = v;
}

function enableFilter(on: boolean): void {
  store.mutate((p) => {
    p.photoFilter.enabled = on;
  });
}
function setPreset(p: PhotoFilterPreset): void {
  store.mutate((q) => {
    q.photoFilter.preset = p;
    if (p !== 'custom') {
      const c = PHOTO_FILTER_PRESETS[p];
      q.photoFilter.color = [c[0], c[1], c[2]];
    }
  });
}
function setCustomColor(hex: string): void {
  const n = parseInt(hex.replace('#', ''), 16);
  if (!Number.isFinite(n)) return;
  store.mutate((p) => {
    p.photoFilter.color = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  });
}
function setDensity(v: number): void {
  store.params.photoFilter.density = v;
}
function setFilterPreserve(on: boolean): void {
  store.mutate((p) => {
    p.photoFilter.preserveLuminosity = on;
  });
}
</script>

<style scoped>
.panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.zone-label {
  font-size: 11px;
  color: var(--text-2);
  margin: 6px 0 2px;
}
.picker-row {
  display: flex;
  gap: 6px;
  margin: 6px 0 2px;
}
.picker-btn {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 4px;
  font-size: 11px;
  border-radius: 7px;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}
.picker-btn.active {
  border-color: var(--accent);
  color: var(--accent);
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1px solid var(--line);
}
.hue-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin: 4px 0;
}
.hue-chip {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 7px;
  font-size: 11px;
  border-radius: 7px;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}
.hue-chip.active {
  border-color: var(--accent);
  color: var(--accent);
}
.swatch {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  border: 1px solid var(--line);
}
.method-row {
  display: flex;
  gap: 6px;
  margin-bottom: 4px;
}
.method-btn {
  flex: 1;
  padding: 5px 0;
  font-size: 11px;
  border-radius: 7px;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}
.method-btn.active {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.check-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 6px;
}
.check {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-2);
  cursor: pointer;
}
.opt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-2);
  margin: 4px 0;
}
.color-input {
  width: 44px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: transparent;
  cursor: pointer;
}
</style>
