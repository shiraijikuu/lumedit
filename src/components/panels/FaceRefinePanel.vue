<template>
  <div class="face-panel">
    <CollapseSection default-open>
      <template #title>{{ t('faceRefine.title') }}</template>
      <template #actions>
        <ToggleSwitch
          :model-value="store.params.faceRefine.enabled"
          :disabled="!store.params.faceRefine.faceSource"
          @update:model-value="store.setFaceRefineEnabled($event)"
        />
      </template>

      <button v-if="!store.params.faceRefine.faceSource" type="button" class="analyze-btn" :disabled="store.faceRefineBusy" @click="store.startFaceRefine()">
        {{ store.faceRefineBusy ? t('faceRefine.analyzing') : t('faceRefine.analyze') }}
      </button>

      <template v-if="store.params.faceRefine.faceSource">
        <p v-if="store.faceDetectInfo" class="detect-info" :class="{ warn: detectWeak }">
          {{
            t('faceRefine.detectInfo', {
              face: (store.faceDetectInfo.face * 100).toFixed(1) + '%',
              fine: (store.faceDetectInfo.fine * 100).toFixed(2) + '%',
            })
          }}
          <span class="by">{{ t('faceRefine.detectBy', { v: byLabel }) }}</span>
          <button type="button" class="relink" :disabled="store.faceRefineBusy" @click="store.startFaceRefine()">
            {{ t('faceRefine.reanalyze') }}
          </button>
        </p>

        <p class="group-label">{{ t('faceRefine.skinGroup') }}</p>
        <SliderRow :label="t('faceRefine.smoothSkin')" :model-value="f.smoothSkin" :min="0" :max="1" :step="0.01" :decimals="2" @update:model-value="set('smoothSkin', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('smoothSkin', 0)" />
        <SliderRow :label="t('faceRefine.freqSeparation')" :hint="t('faceRefine.freqSeparationHint')" :model-value="f.freqSeparation" :min="0" :max="1" :step="0.01" :decimals="2" @update:model-value="set('freqSeparation', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('freqSeparation', 0)" />
        <SliderRow :label="t('faceRefine.textureKeep')" :hint="t('faceRefine.textureKeepHint')" :model-value="f.textureKeep" :min="0" :max="1" :step="0.01" :decimals="2" @update:model-value="set('textureKeep', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('textureKeep', 1)" />
        <SliderRow :label="t('faceRefine.faceGlow')" :model-value="f.faceGlow" :min="0" :max="1" :step="0.01" :decimals="2" @update:model-value="set('faceGlow', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('faceGlow', 0)" />
        <SliderRow :label="t('faceRefine.skinTone')" :model-value="f.skinTone" :min="-1" :max="1" :step="0.01" :decimals="2" @update:model-value="set('skinTone', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('skinTone', 0)" />
        <SliderRow :label="t('faceRefine.skinSaturation')" :model-value="f.skinSaturation" :min="-1" :max="1" :step="0.01" :decimals="2" @update:model-value="set('skinSaturation', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('skinSaturation', 0)" />

        <p class="group-label">{{ t('faceRefine.eyeGroup') }}</p>
        <SliderRow :label="t('faceRefine.brightenEyes')" :model-value="f.brightenEyes" :min="0" :max="1" :step="0.01" :decimals="2" @update:model-value="set('brightenEyes', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('brightenEyes', 0)" />
        <SliderRow :label="t('faceRefine.sharpenEyes')" :model-value="f.sharpenEyes" :min="0" :max="1" :step="0.01" :decimals="2" @update:model-value="set('sharpenEyes', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('sharpenEyes', 0)" />

        <p class="group-label">{{ t('faceRefine.lipGroup') }}</p>
        <SliderRow :label="t('faceRefine.lipHue')" :model-value="f.lipHue" :min="-1" :max="1" :step="0.01" :decimals="2" @update:model-value="set('lipHue', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('lipHue', 0)" />
        <SliderRow :label="t('faceRefine.lipSaturation')" :model-value="f.lipSaturation" :min="-1" :max="1" :step="0.01" :decimals="2" @update:model-value="set('lipSaturation', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('lipSaturation', 0)" />
        <SliderRow :label="t('faceRefine.lipBrightness')" :model-value="f.lipBrightness" :min="-1" :max="1" :step="0.01" :decimals="2" @update:model-value="set('lipBrightness', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('lipBrightness', 0)" />

        <p class="group-label">{{ t('faceRefine.miscGroup') }}</p>
        <SliderRow :label="t('faceRefine.darkenBrows')" :model-value="f.darkenBrows" :min="0" :max="1" :step="0.01" :decimals="2" @update:model-value="set('darkenBrows', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('darkenBrows', 0)" />
        <SliderRow :label="t('faceRefine.faceContrast')" :model-value="f.faceContrast" :min="-1" :max="1" :step="0.01" :decimals="2" @update:model-value="set('faceContrast', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('faceContrast', 0)" />
        <SliderRow :label="t('faceRefine.blush')" :model-value="f.blush" :min="0" :max="1" :step="0.01" :decimals="2" @update:model-value="set('blush', $event)" @scrub-start="store.mutate(() => {}, true)" @scrub-end="store.endScrub()" @reset="set('blush', 0)" />
      </template>
    </CollapseSection>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import CollapseSection from '../ui/CollapseSection.vue';
import ToggleSwitch from '../ui/ToggleSwitch.vue';
import SliderRow from '../ui/SliderRow.vue';
import type { FaceRefineParams } from '@/types/EditParams';

const store = useEditorStore();
const f = computed<FaceRefineParams>(() => store.params.faceRefine);

/** 五官类覆盖率过低时提示：此时唇/眉等依赖几何先验近似生效 */
const detectWeak = computed(() => {
  const d = store.faceDetectInfo;
  return !!d && (d.face < 0.01 || d.fine < 0.002 || d.detector === 'none');
});

/** 人脸框来源标签：让用户知道是"检测模型定位"还是"退回整帧" */
const byLabel = computed(() => {
  const k = store.faceDetectInfo?.detector;
  if (k === 'yunet') return t('faceRefine.byYunet');
  if (k === 'centroid') return t('faceRefine.byCentroid');
  return t('faceRefine.byNone');
});

function set(
  k: Exclude<keyof FaceRefineParams, 'enabled' | 'faceSource' | 'faceRect' | 'landmarks'>,
  v: number
): void {
  store.setFaceRefineField(k, v);
}
</script>

<style scoped>
.face-panel {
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
.group-label {
  margin: 12px 0 2px;
  font-size: 11px;
  font-weight: 600;
  color: var(--txt-2);
}
.detect-info {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 8px 0 2px;
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--bg-2, rgba(127, 127, 127, 0.1));
  font-size: 11px;
  color: var(--txt-2);
}
.detect-info.warn {
  color: #d08a1e;
}
.detect-info .by {
  flex: none;
  margin-left: auto;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.16);
  font-size: 10px;
  opacity: 0.85;
}
.relink {
  flex: none;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--line, rgba(127, 127, 127, 0.3));
  background: transparent;
  color: inherit;
  font-size: 11px;
  cursor: pointer;
}
.relink:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
