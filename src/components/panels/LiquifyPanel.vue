<template>
  <div class="liquify-panel">
    <CollapseSection default-open>
      <template #title>{{ t('liquify.title') }}</template>
      <template #actions>
        <ToggleSwitch
          :model-value="store.params.liquify.enabled"
          @update:model-value="store.setLiquifyEnabled($event)"
        />
      </template>

      <button
        type="button"
        class="draw-btn"
        :class="{ on: store.liquifyActive }"
        :disabled="!store.hasImage"
        @click="store.toggleLiquifyActive()"
      >
        {{ store.liquifyActive ? t('liquify.drawing') : t('liquify.startDraw') }}
      </button>
      <p class="hint">{{ t('liquify.hint') }}</p>

      <p class="group-label">{{ t('liquify.tool') }}</p>
      <div class="tools">
        <button
          v-for="m in TOOLS"
          :key="m"
          type="button"
          class="tool"
          :class="{ on: store.liquifyTool === m }"
          @click="store.setLiquifyTool(m)"
        >
          {{ t('liquify.tool_' + m) }}
        </button>
      </div>

      <!-- 笔刷直径，文档像素（对齐 Photoshop Liquify 的 Brush Size）。
           上限按当前图长边收缩：PS 硬上限是 15000，但在 6000px 的图上把滑杆拉满到 15000
           等于只能用最左边 0.7% 的行程，没法调。值本身仍是绝对像素，与图像尺寸无关。 -->
      <SliderRow
        :label="t('liquify.brushSize')"
        :model-value="store.liquifyBrushSize"
        :min="1"
        :max="maxBrushSize"
        :step="1"
        :decimals="0"
        :hint="t('liquify.brushSizeHint')"
        @update:model-value="store.setLiquifyBrushSize($event)"
        @reset="store.setLiquifyBrushSize(100)"
      />
      <SliderRow
        :label="t('liquify.density')"
        :model-value="store.liquifyDensity"
        :min="0"
        :max="100"
        :step="1"
        :decimals="0"
        :hint="t('liquify.densityHint')"
        @update:model-value="store.setLiquifyDensity($event)"
        @reset="store.setLiquifyDensity(50)"
      />
      <SliderRow
        :label="t('liquify.strength')"
        :model-value="store.liquifyStrength"
        :min="0.05"
        :max="1"
        :step="0.05"
        :decimals="2"
        @update:model-value="store.setLiquifyStrength($event)"
        @reset="store.setLiquifyStrength(0.6)"
      />
      <SliderRow
        :label="t('liquify.amount')"
        :model-value="store.params.liquify.amount"
        :min="0"
        :max="2"
        :step="0.01"
        :decimals="2"
        @update:model-value="store.setLiquifyAmount($event)"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="store.setLiquifyAmount(1)"
      />

      <div class="actions">
        <span class="count">{{ t('liquify.strokes', { n: strokeCount }) }}</span>
        <button type="button" class="mini" :disabled="!strokeCount" @click="store.undoLiquifyStroke()">
          {{ t('liquify.undo') }}
        </button>
        <button type="button" class="mini" :disabled="!strokeCount" @click="store.clearLiquify()">
          {{ t('liquify.clear') }}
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
import type { LiquifyMode } from '@/types/EditParams';

const store = useEditorStore();
const TOOLS: LiquifyMode[] = ['push', 'bloat', 'pucker'];
const strokeCount = computed(() => store.params.liquify.strokes.length);

/**
 * 滑杆上限：PS / photocraft 的硬上限是 15000 文档像素，但线性滑杆拉满到 15000 时，
 * 常用的 100 只占最左边 0.7% 行程，根本没法拖。这里按当前图长边收缩上限
 * （值仍是绝对像素，语义不变），数值框仍可直接输入任意 1..15000。
 */
const maxBrushSize = computed(() => {
  const long = Math.max(store.meta?.origWidth ?? 0, store.meta?.origHeight ?? 0);
  return Math.max(200, Math.min(15000, long || 15000));
});
</script>

<style scoped>
.liquify-panel {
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
