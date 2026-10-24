<template>
  <div class="fx-panel">
    <!-- 渐变映射 -->
    <CollapseSection default-open>
      <template #title>{{ t('fx.gmTitle') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.gradientMap.enabled" @update:model-value="enableGm" />
      </template>
      <div class="preset-row">
        <button
          v-for="p in PRESETS"
          :key="p.key"
          type="button"
          class="preset-btn"
          @click="applyPreset(p)"
        >
          {{ t(p.labelKey) }}
        </button>
      </div>
      <div class="stop-row">
        <label class="stop">
          <span>{{ t('fx.gmDark') }}</span>
          <input type="color" :value="stop(0)" @input="setStop(0, $event)" />
        </label>
        <label class="stop">
          <span>{{ t('fx.gmMid') }}</span>
          <input type="color" :value="stop(1)" @input="setStop(1, $event)" />
        </label>
        <label class="stop">
          <span>{{ t('fx.gmLight') }}</span>
          <input type="color" :value="stop(2)" @input="setStop(2, $event)" />
        </label>
      </div>
      <SliderRow
        :label="t('fx.gmMix')"
        :model-value="store.params.gradientMap.mix"
        :min="0" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setGm('mix', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setGm('mix', 1)"
      />
    </CollapseSection>

    <!-- 黑白 -->
    <CollapseSection>
      <template #title>{{ t('fx.bwTitle') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.blackWhite.enabled" @update:model-value="enableBw" />
      </template>
      <SliderRow
        v-for="(lbl, i) in BW_LABELS"
        :key="'bw' + i"
        :label="t(lbl)"
        :model-value="store.params.blackWhite.weights[i]"
        :min="-1" :max="2" :step="0.01" :decimals="2"
        @update:model-value="setBwWeight(i, $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setBwWeight(i, DEFAULT_BW[i])"
      />
      <div class="check-row">
        <label class="check">
          <input
            type="checkbox"
            :checked="store.params.blackWhite.tint"
            @change="setBw('tint', ($event.target as HTMLInputElement).checked)"
          />
          <span>{{ t('fx.bwTint') }}</span>
        </label>
      </div>
      <template v-if="store.params.blackWhite.tint">
        <SliderRow
          :label="t('fx.bwTintHue')"
          :model-value="store.params.blackWhite.tintHue"
          :min="0" :max="360" :step="1" :decimals="0"
          @update:model-value="setBw('tintHue', $event)"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="setBw('tintHue', 40)"
        />
        <SliderRow
          :label="t('fx.bwTintSat')"
          :model-value="store.params.blackWhite.tintSaturation"
          :min="0" :max="1" :step="0.01" :decimals="2"
          @update:model-value="setBw('tintSaturation', $event)"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="setBw('tintSaturation', 0.2)"
        />
      </template>
      <SliderRow
        :label="t('fx.bwMix')"
        :model-value="store.params.blackWhite.mix"
        :min="0" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setBw('mix', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setBw('mix', 1)"
      />
    </CollapseSection>

    <!-- 色彩平衡 -->
    <CollapseSection>
      <template #title>{{ t('fx.cbTitle') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.colorBalance.enabled" @update:model-value="enableCb" />
      </template>
      <template v-for="zone in CB_ZONES" :key="zone.key">
        <div class="zone-label">{{ t(zone.labelKey) }}</div>
        <SliderRow
          v-for="(axis, i) in CB_AXES"
          :key="zone.key + i"
          :label="t(axis)"
          :model-value="store.params.colorBalance[zone.key][i]"
          :min="-1" :max="1" :step="0.01" :decimals="2"
          @update:model-value="setCb(zone.key, i, $event)"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="setCb(zone.key, i, 0)"
        />
      </template>
      <div class="check-row">
        <label class="check">
          <input
            type="checkbox"
            :checked="store.params.colorBalance.preserveLuminosity"
            @change="setCbPreserve(($event.target as HTMLInputElement).checked)"
          />
          <span>{{ t('fx.cbPreserve') }}</span>
        </label>
      </div>
    </CollapseSection>

    <!-- 动感模糊 -->
    <CollapseSection>
      <template #title>{{ t('fx.mbTitle') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.motionBlur.enabled" @update:model-value="enableMb" />
      </template>
      <SliderRow
        :label="t('fx.mbAngle')"
        :model-value="store.params.motionBlur.angle"
        :min="0" :max="360" :step="1" :decimals="0"
        @update:model-value="setMb('angle', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setMb('angle', 0)"
      />
      <SliderRow
        :label="t('fx.mbRadius')"
        :model-value="store.params.motionBlur.radius"
        :min="0" :max="50" :step="1" :decimals="0"
        @update:model-value="setMb('radius', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setMb('radius', 0)"
      />
    </CollapseSection>

    <p class="hint">{{ t('fx.hint') }}</p>
  </div>
</template>

<script setup lang="ts">
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import CollapseSection from '../ui/CollapseSection.vue';
import ToggleSwitch from '../ui/ToggleSwitch.vue';
import SliderRow from '../ui/SliderRow.vue';
import type { BlackWhiteParams, GradientMapParams, MotionBlurParams } from '@/types/EditParams';

const store = useEditorStore();

// ---- 渐变映射 ----
const PRESETS = [
  { key: 'mono', labelKey: 'fx.presetMono', colors: ['#000000', '#808080', '#ffffff'] },
  { key: 'teal', labelKey: 'fx.presetTeal', colors: ['#0a2a43', '#6b7280', '#ffb066'] },
  { key: 'gold', labelKey: 'fx.presetGold', colors: ['#10203a', '#7a6a52', '#f5d9a0'] },
  { key: 'film', labelKey: 'fx.presetFilm', colors: ['#1a1a2e', '#8a7f8f', '#e8dcc8'] },
];

function stop(i: number): string {
  return store.params.gradientMap.stops[i]?.color ?? '#808080';
}
function setStop(i: number, e: Event): void {
  const v = (e.target as HTMLInputElement).value;
  store.mutate((p) => {
    const s = p.gradientMap.stops;
    while (s.length <= i) s.push({ pos: i === 1 ? 0.5 : i === 0 ? 0 : 1, color: '#808080' });
    s[i].color = v;
    if (!p.gradientMap.enabled) p.gradientMap.enabled = true;
  });
}
function applyPreset(p: { colors: string[] }): void {
  store.mutate((pp) => {
    pp.gradientMap.stops = [
      { pos: 0, color: p.colors[0] },
      { pos: 0.5, color: p.colors[1] },
      { pos: 1, color: p.colors[2] },
    ];
    pp.gradientMap.enabled = true;
  });
}
function enableGm(on: boolean): void {
  store.mutate((p) => { p.gradientMap.enabled = on; });
}
function setGm(k: Exclude<keyof GradientMapParams, 'enabled' | 'stops'>, v: number): void {
  store.params.gradientMap[k] = v;
}

// ---- 黑白 ----
const BW_LABELS = ['fx.bwRed', 'fx.bwYellow', 'fx.bwGreen', 'fx.bwCyan', 'fx.bwBlue', 'fx.bwMagenta'];
// Photoshop 默认 40 / 60 / 40 / 60 / 20 / 80
const DEFAULT_BW = [0.4, 0.6, 0.4, 0.6, 0.2, 0.8];
function enableBw(on: boolean): void {
  store.mutate((p) => { p.blackWhite.enabled = on; });
}
function setBwWeight(i: number, v: number): void {
  store.params.blackWhite.weights[i] = v;
}
function setBw(k: Exclude<keyof BlackWhiteParams, 'enabled' | 'weights'>, v: number | boolean): void {
  if (k === 'tint') store.params.blackWhite.tint = !!v;
  else store.params.blackWhite[k] = v as number;
}

// ---- 色彩平衡 ----
const CB_ZONES = [
  { key: 'shadows' as const, labelKey: 'fx.cbShadows' },
  { key: 'midtones' as const, labelKey: 'fx.cbMidtones' },
  { key: 'highlights' as const, labelKey: 'fx.cbHighlights' },
];
const CB_AXES = ['fx.cbCR', 'fx.cbMG', 'fx.cbYB'];
function enableCb(on: boolean): void {
  store.mutate((p) => { p.colorBalance.enabled = on; });
}
function setCb(zone: 'shadows' | 'midtones' | 'highlights', i: number, v: number): void {
  store.params.colorBalance[zone][i] = v;
}
function setCbPreserve(on: boolean): void {
  store.params.colorBalance.preserveLuminosity = on;
}

// ---- 动感模糊 ----
function enableMb(on: boolean): void {
  store.mutate((p) => { p.motionBlur.enabled = on; });
}
function setMb(k: Exclude<keyof MotionBlurParams, 'enabled'>, v: number): void {
  store.params.motionBlur[k] = v;
}
</script>

<style scoped>
.fx-panel {
  padding: 14px 16px 4px;
}
.preset-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
.preset-btn {
  padding: 4px 9px;
  font-size: 11px;
  border: 1px solid var(--bd-1, #d0d0d0);
  border-radius: 5px;
  background: transparent;
  color: var(--txt-1, #333);
  cursor: pointer;
}
.preset-btn:hover {
  border-color: var(--acc, #4a90d9);
  color: var(--acc, #4a90d9);
}
.stop-row {
  display: flex;
  gap: 10px;
  margin-bottom: 10px;
}
.stop {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  color: var(--txt-2, #888);
}
.stop input[type='color'] {
  width: 100%;
  min-width: 52px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--bd-1, #d0d0d0);
  border-radius: 4px;
  background: none;
  cursor: pointer;
}
.zone-label {
  margin: 8px 0 2px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--txt-2, #888);
}
.check-row {
  margin: 6px 0;
}
.check {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--txt-1, #333);
  cursor: pointer;
}
.hint {
  margin-top: 10px;
  font-size: 10.5px;
  color: var(--txt-2, #888);
  line-height: 1.5;
}
</style>
