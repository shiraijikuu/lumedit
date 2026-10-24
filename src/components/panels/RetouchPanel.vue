<template>
  <div class="retouch-panel">
    <CollapseSection default-open>
      <template #title>{{ t('retouch.title') }}</template>
      <template #actions>
        <ToggleSwitch
          :model-value="store.params.retouch.enabled"
          @update:model-value="store.setRetouchEnabled($event)"
        />
      </template>

      <button
        type="button"
        class="draw-btn"
        :class="{ on: store.retouchActive }"
        :disabled="!store.hasImage"
        @click="store.toggleRetouchActive()"
      >
        {{ store.retouchActive ? t('retouch.drawing') : t('retouch.startDraw') }}
      </button>

      <p class="group-label">{{ t('retouch.tool') }}</p>
      <div class="tools">
        <button
          v-for="m in TOOLS"
          :key="m"
          type="button"
          class="tool"
          :class="{ on: store.retouchKind === m }"
          @click="store.setRetouchKind(m)"
        >
          {{ t('retouch.tool_' + m) }}
        </button>
      </div>

      <p class="hint">{{ isHeal ? t('retouch.hintHeal') : t('retouch.hintClone') }}</p>

      <template v-if="!isHeal">
        <div class="sample-row">
          <span class="sample-label">{{ t('retouch.sample') }}</span>
          <span class="sample-state" :class="{ on: !!store.retouchAnchor }">
            {{ store.retouchAnchor ? t('retouch.sampleSet') : t('retouch.sampleNone') }}
          </span>
          <button
            type="button"
            class="mini"
            :disabled="!store.retouchAnchor"
            @click="store.clearRetouchAnchor()"
          >
            {{ t('retouch.clearSample') }}
          </button>
        </div>
      </template>

      <SliderRow
        :label="t('retouch.radius')"
        :model-value="store.retouchRadius"
        :min="radiusMin"
        :max="radiusMax"
        :step="radiusStep"
        :decimals="3"
        @update:model-value="store.setRetouchRadius($event)"
        @reset="store.setRetouchRadius(radiusDefault)"
      />
      <SliderRow
        v-if="!isHeal"
        :label="t('retouch.hardness')"
        :model-value="store.retouchHardness"
        :min="0"
        :max="1"
        :step="0.05"
        :decimals="2"
        @update:model-value="store.setRetouchHardness($event)"
        @reset="store.setRetouchHardness(0.4)"
      />
      <SliderRow
        v-if="!isHeal"
        :label="t('retouch.opacity')"
        :model-value="store.retouchOpacity"
        :min="0.05"
        :max="1"
        :step="0.05"
        :decimals="2"
        @update:model-value="store.setRetouchOpacity($event)"
        @reset="store.setRetouchOpacity(1)"
      />

      <div class="actions">
        <span class="count">{{ t('retouch.strokes', { n: strokeCount }) }}</span>
        <button type="button" class="mini" :disabled="!strokeCount" @click="store.undoRetouchStroke()">
          {{ t('retouch.undo') }}
        </button>
        <button type="button" class="mini" :disabled="!strokeCount" @click="store.clearRetouch()">
          {{ t('retouch.clear') }}
        </button>
      </div>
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
import type { RetouchKind } from '@/types/EditParams';

const store = useEditorStore();
const TOOLS: RetouchKind[] = ['clone', 'heal'];
const strokeCount = computed(() => store.params.retouch.strokes.length);
const isHeal = computed(() => store.retouchKind === 'heal');

// 污点修复：上限扩大到 1.5，支持大面积修饰；仿制图章可以更大。
const radiusMin = computed(() => (isHeal.value ? 0.002 : 0.005));
const radiusMax = computed(() => (isHeal.value ? 0.8 : 1.5));
const radiusStep = computed(() => (isHeal.value ? 0.001 : 0.005));
const radiusDefault = computed(() => (isHeal.value ? 0.012 : 0.02));
</script>

<style scoped>
.retouch-panel {
  display: flex;
  flex-direction: column;
}
.group-label {
  margin: 10px 0 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--txt-2);
}
.draw-btn {
  width: 100%;
  margin-top: 6px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--line, rgba(127, 127, 127, 0.3));
  background: var(--bg-2, rgba(127, 127, 127, 0.1));
  color: var(--txt-1);
  font-size: 12px;
  cursor: pointer;
}
.draw-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.draw-btn.on {
  border-color: #3d8bfd;
  background: rgba(61, 139, 253, 0.16);
  color: #3d8bfd;
  font-weight: 600;
}
.hint {
  margin: 6px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--txt-3, var(--txt-2));
  opacity: 0.8;
}
.tools {
  display: flex;
  gap: 4px;
}
.tool {
  flex: 1;
  padding: 5px 4px;
  border-radius: 6px;
  border: 1px solid var(--line, rgba(127, 127, 127, 0.3));
  background: transparent;
  color: var(--txt-2);
  font-size: 11px;
  cursor: pointer;
}
.tool.on {
  border-color: #3d8bfd;
  background: rgba(61, 139, 253, 0.16);
  color: #3d8bfd;
  font-weight: 600;
}
.sample-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  font-size: 11px;
  color: var(--txt-2);
}
.sample-state {
  flex: 1;
  opacity: 0.7;
}
.sample-state.on {
  color: #3d8bfd;
  opacity: 1;
}
.actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
}
.count {
  flex: 1;
  font-size: 11px;
  color: var(--txt-2);
}
.mini {
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--line, rgba(127, 127, 127, 0.3));
  background: transparent;
  color: var(--txt-2);
  font-size: 11px;
  cursor: pointer;
}
.mini:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
</style>
