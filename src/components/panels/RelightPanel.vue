<template>
  <div class="relight-panel">
    <CollapseSection default-open>
      <template #title>{{ t('relight.title') }}</template>
      <template #actions>
        <ToggleSwitch
          :model-value="store.params.relight.enabled"
          :disabled="!store.params.relight.depthSource"
          @update:model-value="store.setRelightEnabled($event)"
        />
      </template>

      <button v-if="!store.params.relight.depthSource" type="button" class="analyze-btn" :disabled="store.relightBusy" @click="store.startRelight()">
        {{ store.relightBusy ? t('relight.analyzing') : t('relight.analyze') }}
      </button>
      <p v-else class="hint">{{ t('relight.hint') }}</p>

      <template v-if="store.params.relight.depthSource">
        <SliderRow
          :label="t('relight.azimuth')"
          :model-value="store.params.relight.azimuth"
          :min="-180" :max="180" :step="1" :decimals="0"
          @update:model-value="store.setRelightField('azimuth', $event)"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="store.setRelightField('azimuth', -35)"
        />
        <SliderRow
          :label="t('relight.elevation')"
          :model-value="store.params.relight.elevation"
          :min="0" :max="90" :step="1" :decimals="0"
          @update:model-value="store.setRelightField('elevation', $event)"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="store.setRelightField('elevation', 45)"
        />
        <SliderRow
          :label="t('relight.intensity')"
          :model-value="store.params.relight.intensity"
          :min="0" :max="2" :step="0.01" :decimals="2"
          @update:model-value="store.setRelightField('intensity', $event)"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="store.setRelightField('intensity', 0.8)"
        />
        <SliderRow
          :label="t('relight.ambient')"
          :model-value="store.params.relight.ambient"
          :min="0" :max="1" :step="0.01" :decimals="2"
          @update:model-value="store.setRelightField('ambient', $event)"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="store.setRelightField('ambient', 0.35)"
        />
        <SliderRow
          :label="t('relight.warmth')"
          :model-value="store.params.relight.warmth"
          :min="-1" :max="1" :step="0.01" :decimals="2"
          @update:model-value="store.setRelightField('warmth', $event)"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="store.setRelightField('warmth', 0)"
        />
        <SliderRow
          :label="t('relight.specular')"
          :model-value="store.params.relight.specular"
          :min="0" :max="1" :step="0.01" :decimals="2"
          @update:model-value="store.setRelightField('specular', $event)"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="store.setRelightField('specular', 0.25)"
        />
        <SliderRow
          :label="t('relight.shadows')"
          :model-value="store.params.relight.shadows"
          :min="0" :max="1" :step="0.01" :decimals="2"
          @update:model-value="store.setRelightField('shadows', $event)"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="store.setRelightField('shadows', 0.3)"
        />
      </template>
    </CollapseSection>
  </div>
</template>

<script setup lang="ts">
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import CollapseSection from '../ui/CollapseSection.vue';
import ToggleSwitch from '../ui/ToggleSwitch.vue';
import SliderRow from '../ui/SliderRow.vue';

const store = useEditorStore();
</script>

<style scoped>
.relight-panel {
  padding: 14px 16px 4px;
}
.analyze-btn {
  width: 100%;
  margin: 8px 0 4px;
  padding: 9px 12px;
  border-radius: 10px;
  border: none;
  background: var(--accent);
  color: #fff;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.analyze-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.hint {
  margin: 8px 0 4px;
  font-size: 11px;
  color: var(--txt-2);
  line-height: 1.5;
}
</style>
