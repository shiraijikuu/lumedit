<template>
  <div class="color-panel">
    <div class="enable-row">
      <span>{{ t('primary.title') }}</span>
      <ToggleSwitch :model-value="store.params.primary.enabled" @update:model-value="onEnable" />
    </div>

    <template v-for="g in groups" :key="g.key">
      <p class="group-label">
        {{ t(g.label) }}
        <button type="button" class="ghost mini reset-g" @click="resetGroup(g.key)">{{ t('common.reset') }}</button>
      </p>
      <SliderRow
        v-for="ch in channels"
        :key="g.key + ch"
        :label="ch.toUpperCase()"
        :label-class="'ch-' + ch"
        :model-value="store.params.primary[g.key][ch]"
        :min="-1"
        :max="1"
        :step="0.01"
        :decimals="2"
        @update:model-value="onSlider(g.key, ch, $event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="onSlider(g.key, ch, 0)"
      />
    </template>
    <p class="hint">{{ t('primary.hint') }}</p>
  </div>
</template>

<script setup lang="ts">
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import SliderRow from '../ui/SliderRow.vue';
import ToggleSwitch from '../ui/ToggleSwitch.vue';
import type { RgbTriplet } from '@/types/EditParams';

const store = useEditorStore();
const channels: Array<keyof RgbTriplet> = ['r', 'g', 'b'];
const groups = [
  { key: 'lift', label: 'primary.lift' },
  { key: 'gamma', label: 'primary.gamma' },
  { key: 'gain', label: 'primary.gain' },
  { key: 'offset', label: 'primary.offset' },
] as const;

function onEnable(on: boolean): void {
  store.mutate((p) => {
    p.primary.enabled = on;
  });
}
function onSlider(g: 'lift' | 'gamma' | 'gain' | 'offset', ch: keyof RgbTriplet, v: number): void {
  store.params.primary[g][ch] = v;
}
function resetGroup(g: 'lift' | 'gamma' | 'gain' | 'offset'): void {
  store.mutate((p) => {
    p.primary[g] = { r: 0, g: 0, b: 0 };
  });
}
</script>

<style scoped>
.color-panel {
  padding: 14px 16px 4px;
}
.enable-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--txt-1);
  margin-bottom: 6px;
}
.group-label {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 12px 0 2px;
  font-size: 11px;
  font-weight: 600;
  color: var(--txt-2);
  letter-spacing: 0.5px;
}
.reset-g {
  margin-left: auto;
}
.hint {
  margin-top: 12px;
  font-size: 10.5px;
  color: var(--txt-2);
  line-height: 1.5;
}
:deep(.ch-r) {
  color: #ff6b6b;
}
:deep(.ch-g) {
  color: #5bd97a;
}
:deep(.ch-b) {
  color: #5ea2ff;
}
</style>
