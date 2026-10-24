<template>
  <div class="lens-panel">
    <CollapseSection default-open>
      <template #title>{{ t('lens.title') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.lens.enabled" @update:model-value="enableLens" />
      </template>
      <SliderRow
        :label="t('lens.distortion')"
        :model-value="store.params.lens.distortion"
        :min="-1" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setLens('distortion', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setLens('distortion', 0)"
      />
      <SliderRow
        :label="t('lens.chromatic')"
        :model-value="store.params.lens.chromatic"
        :min="-1" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setLens('chromatic', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setLens('chromatic', 0)"
      />
      <SliderRow
        :label="t('lens.devignette')"
        :model-value="store.params.lens.devignette"
        :min="-1" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setLens('devignette', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setLens('devignette', 0)"
      />
    </CollapseSection>

    <CollapseSection default-open>
      <template #title>{{ t('tonalContrast.title') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.tonalContrast.enabled" @update:model-value="enableTc" />
      </template>
      <SliderRow
        :label="t('tonalContrast.shadows')"
        :model-value="store.params.tonalContrast.shadows"
        :min="-1" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setTc('shadows', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setTc('shadows', 0)"
      />
      <SliderRow
        :label="t('tonalContrast.midtones')"
        :model-value="store.params.tonalContrast.midtones"
        :min="-1" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setTc('midtones', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setTc('midtones', 0)"
      />
      <SliderRow
        :label="t('tonalContrast.highlights')"
        :model-value="store.params.tonalContrast.highlights"
        :min="-1" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setTc('highlights', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setTc('highlights', 0)"
      />
    </CollapseSection>
    <p class="hint">{{ t('lens.hint') }}</p>
  </div>
</template>

<script setup lang="ts">
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import CollapseSection from '../ui/CollapseSection.vue';
import ToggleSwitch from '../ui/ToggleSwitch.vue';
import SliderRow from '../ui/SliderRow.vue';
import type { LensParams, TonalContrastParams } from '@/types/EditParams';

const store = useEditorStore();

function enableLens(on: boolean): void {
  store.mutate((p) => { p.lens.enabled = on; });
}
function enableTc(on: boolean): void {
  store.mutate((p) => { p.tonalContrast.enabled = on; });
}
function setLens(k: Exclude<keyof LensParams, 'enabled'>, v: number): void {
  store.params.lens[k] = v;
}
function setTc(k: Exclude<keyof TonalContrastParams, 'enabled'>, v: number): void {
  store.params.tonalContrast[k] = v;
}
</script>

<style scoped>
.lens-panel {
  padding: 14px 16px 4px;
}
.hint {
  margin-top: 10px;
  font-size: 10.5px;
  color: var(--txt-2);
  line-height: 1.5;
}
</style>
