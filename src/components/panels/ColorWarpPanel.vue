<template>
  <div class="color-panel">
    <CollapseSection>
      <template #title>{{ t('colorWarp.title') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.colorWarp.enabled" @update:model-value="enableWarp" />
      </template>
      <WarpGridEditor
        :dh="store.params.colorWarp.dh"
        :ds="store.params.colorWarp.ds"
        @update="onGrid"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
      />
      <div class="row" style="margin-top: 8px">
        <button type="button" class="ghost" style="flex: 1" @click="resetWarp">{{ t('common.reset') }}</button>
      </div>
    </CollapseSection>

    <CollapseSection>
      <template #title>{{ t('denseCurves.title') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.denseCurves.enabled" @update:model-value="enableCurves" />
      </template>
      <div class="segmented curve-switch">
        <button
          v-for="cv in curveList"
          :key="cv.v"
          :class="{ active: sel === cv.v }"
          @click="sel = cv.v"
        >
          {{ t(cv.label) }}
        </button>
      </div>
      <OffsetCurveEditor
        :model-value="store.params.denseCurves[sel].points"
        color="#0a84ff"
        @update:model-value="onCurve"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
      />
      <div class="row" style="margin-top: 8px">
        <button type="button" class="ghost" style="flex: 1" @click="resetCurve">{{ t('common.reset') }}</button>
      </div>
    </CollapseSection>
    <p class="hint">{{ t('colorWarp.hint') }}</p>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import CollapseSection from '../ui/CollapseSection.vue';
import ToggleSwitch from '../ui/ToggleSwitch.vue';
import WarpGridEditor from '../color/WarpGridEditor.vue';
import OffsetCurveEditor from '../color/OffsetCurveEditor.vue';
import { WARP_COLS } from '@/types/EditParams';
import type { CurvePoint } from '@/types/EditParams';

const store = useEditorStore();

const curveList = [
  { v: 'hueVsHue', label: 'denseCurves.hueVsHue' },
  { v: 'hueVsSat', label: 'denseCurves.hueVsSat' },
  { v: 'hueVsLum', label: 'denseCurves.hueVsLum' },
  { v: 'lumVsSat', label: 'denseCurves.lumVsSat' },
  { v: 'satVsSat', label: 'denseCurves.satVsSat' },
] as const;
type SelCurve = (typeof curveList)[number]['v'];
const sel = ref<SelCurve>('hueVsHue');

function enableWarp(on: boolean): void {
  store.mutate((p) => {
    p.colorWarp.enabled = on;
  });
}
function enableCurves(on: boolean): void {
  store.mutate((p) => {
    p.denseCurves.enabled = on;
  });
}
function onGrid(c: number, r: number, dh: number, ds: number): void {
  const i = r * WARP_COLS + c;
  store.params.colorWarp.dh[i] = dh;
  store.params.colorWarp.ds[i] = ds;
}
function resetWarp(): void {
  store.mutate((p) => {
    p.colorWarp.dh = p.colorWarp.dh.map(() => 0);
    p.colorWarp.ds = p.colorWarp.ds.map(() => 0);
  });
}
function onCurve(pts: CurvePoint[]): void {
  store.params.denseCurves[sel.value].points = pts;
}
function resetCurve(): void {
  store.mutate((p) => {
    p.denseCurves[sel.value].points = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
    ];
  });
}
</script>

<style scoped>
.color-panel {
  padding: 14px 16px 4px;
}
.curve-switch {
  margin: 4px 0 8px;
  display: flex;
  flex-wrap: wrap;
}
.curve-switch button {
  flex: 1 1 30%;
  font-size: 10px;
  padding: 5px 2px;
}
.hint {
  margin-top: 10px;
  font-size: 10.5px;
  color: var(--txt-2);
  line-height: 1.5;
}
</style>
