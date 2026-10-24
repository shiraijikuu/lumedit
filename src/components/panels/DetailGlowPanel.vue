<template>
  <div class="fx-panel">
    <CollapseSection default-open>
      <template #title>{{ t('detail.title') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.detail.enabled" @update:model-value="enableDetail" />
      </template>
      <SliderRow
        :label="t('detail.sharpen')"
        :model-value="store.params.detail.sharpen"
        :min="0" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setD('sharpen', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setD('sharpen', 0)"
      />
      <SliderRow
        :label="t('detail.noiseReduce')"
        :model-value="store.params.detail.noiseReduce"
        :min="0" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setD('noiseReduce', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setD('noiseReduce', 0)"
      />
      <SliderRow
        :label="t('detail.texture')"
        :model-value="store.params.detail.texture"
        :min="0" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setD('texture', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setD('texture', 0)"
      />
    </CollapseSection>

    <CollapseSection default-open>
      <template #title>{{ t('glow.title') }}</template>
      <template #actions>
        <ToggleSwitch :model-value="store.params.glow.enabled" @update:model-value="enableGlow" />
      </template>
      <SliderRow
        :label="t('glow.bloom')"
        :model-value="store.params.glow.bloom"
        :min="0" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setG('bloom', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setG('bloom', 0)"
      />
      <SliderRow
        :label="t('glow.halation')"
        :model-value="store.params.glow.halation"
        :min="0" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setG('halation', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setG('halation', 0)"
      />
      <SliderRow
        :label="t('glow.dispersion')"
        :model-value="store.params.glow.dispersion"
        :min="0" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setG('dispersion', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setG('dispersion', 0)"
      />
      <SliderRow
        :label="t('glow.anamorphic')"
        :model-value="store.params.glow.anamorphic"
        :min="0" :max="1" :step="0.01" :decimals="2"
        @update:model-value="setG('anamorphic', $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="setG('anamorphic', 0)"
      />
    </CollapseSection>
  </div>
</template>

<script setup lang="ts">
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import CollapseSection from '../ui/CollapseSection.vue';
import ToggleSwitch from '../ui/ToggleSwitch.vue';
import SliderRow from '../ui/SliderRow.vue';
import type { DetailParams, GlowParams } from '@/types/EditParams';

const store = useEditorStore();

function enableDetail(on: boolean): void {
  store.mutate((p) => { p.detail.enabled = on; });
}
function enableGlow(on: boolean): void {
  store.mutate((p) => { p.glow.enabled = on; });
}
function setD(k: Exclude<keyof DetailParams, 'enabled'>, v: number): void {
  store.params.detail[k] = v;
}
function setG(k: Exclude<keyof GlowParams, 'enabled'>, v: number): void {
  store.params.glow[k] = v;
}
</script>

<style scoped>
.fx-panel {
  padding: 14px 16px 4px;
}
</style>
