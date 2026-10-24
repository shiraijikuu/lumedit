<template>
  <section class="prompt-style">
    <div class="ps-head">
      <span class="ps-badge">✦</span>
      <div class="ps-titles">
        <strong>{{ t('ai.promptTitle') }}</strong>
        <small>{{ canUseInternal('style-embed') ? t('ai.promptHint') : t('ai.promptHintBasic') }}</small>
      </div>
    </div>

    <!-- 语义能力可用：自由描述 -->
    <template v-if="canUseInternal('style-embed')">
      <div class="ps-row">
        <input
          v-model="text"
          type="text"
          class="ps-input"
          :placeholder="t('ai.promptPlaceholder')"
          :disabled="!ed.hasImage"
          @keydown.enter="submit"
        />
        <button type="button" class="ps-go" :disabled="!ed.hasImage || !text.trim()" @click="submit">
          {{ t('ai.promptApply') }}
        </button>
      </div>

      <div class="ps-examples">
        <button
          v-for="ex in PROMPT_EXAMPLES"
          :key="ex"
          type="button"
          class="ps-chip"
          :disabled="!ed.hasImage"
          @click="useExample(ex)"
        >
          {{ ex }}
        </button>
      </div>
    </template>

    <!-- 基础版：列出所有风格 -->
    <template v-else>
      <div class="ps-style-grid">
        <button
          v-for="style in ALL_STYLES"
          :key="style.key"
          type="button"
          class="ps-style-btn"
          :disabled="!ed.hasImage"
          @click="useExample(style.label)"
        >
          {{ style.label }}
        </button>
      </div>
    </template>

    <template v-if="ed.promptEnhanceActive">
      <p class="ps-label">✦ {{ ed.promptLabel }}</p>
      <SliderRow
        :label="t('ai.promptStrength')"
        :model-value="ed.promptStrength"
        :min="0"
        :max="1.5"
        :step="0.05"
        :decimals="2"
        @update:model-value="ed.setPromptStrength($event)"
        @reset="ed.setPromptStrength(1)"
      />
      <button type="button" class="ps-remove" @click="remove">
        {{ t('ai.promptRemove') }}
      </button>
    </template>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { t } from '@/i18n';
import { useEditorStore } from '@/stores/editor';
import { PROMPT_EXAMPLES, ALL_STYLES } from '@/core/analysis/PromptStyleEngine';
import { canUseInternal } from '@/tier';
import SliderRow from '../ui/SliderRow.vue';

const ed = useEditorStore();
const text = ref('');

async function submit(): Promise<void> {
  const v = text.value.trim();
  if (!v) return;
  const ok = await ed.applyPromptStyle(v);
  if (ok) text.value = '';
}

async function useExample(ex: string): Promise<void> {
  text.value = ex;
  const ok = await ed.applyPromptStyle(ex);
  if (ok) text.value = '';
}

function remove(): void {
  ed.resetPromptStyle();
}
</script>

<style scoped>
.prompt-style {
  margin: 10px 12px 4px;
  padding: 13px 13px 12px;
  border-radius: 16px;
  border: 1px solid rgba(120, 128, 144, 0.22);
  background: linear-gradient(135deg, rgba(10, 132, 255, 0.14), rgba(191, 90, 242, 0.12));
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
  backdrop-filter: blur(18px) saturate(160%);
}
.ps-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.ps-badge {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 17px;
  color: #fff;
  background: linear-gradient(135deg, #0a84ff, #5e5ce6);
  box-shadow: 0 4px 12px rgba(10, 132, 255, 0.32);
}
.ps-titles {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.ps-titles strong {
  font-size: 14px;
  font-weight: 700;
  color: var(--txt-0);
  white-space: nowrap;
}
.ps-titles small {
  font-size: 10.5px;
  line-height: 1.35;
  color: var(--txt-2);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.ps-row {
  display: flex;
  gap: 7px;
}
.ps-input {
  flex: 1;
  min-width: 0;
  padding: 8px 11px;
  font-size: 12.5px;
  background: rgba(255, 255, 255, 0.09);
  border: 1px solid rgba(255, 255, 255, 0.13);
  border-radius: 10px;
  color: var(--txt-0);
  outline: none;
}
.ps-input::placeholder {
  color: var(--txt-2);
}
.ps-input:focus {
  border-color: rgba(10, 132, 255, 0.6);
  background: rgba(255, 255, 255, 0.13);
}
.ps-go {
  flex: none;
  padding: 8px 15px;
  border-radius: 10px;
  border: none;
  background: linear-gradient(135deg, #0a84ff, #5e5ce6);
  color: #fff;
  font-weight: 600;
  font-size: 12.5px;
  box-shadow: 0 3px 10px rgba(10, 132, 255, 0.32);
  cursor: pointer;
}
.ps-go:disabled {
  opacity: 0.4;
  box-shadow: none;
  cursor: default;
}
.ps-examples {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ps-chip {
  padding: 5px 10px;
  font-size: 11.5px;
  border-radius: 999px;
  border: 1px solid rgba(120, 128, 144, 0.26);
  background: rgba(255, 255, 255, 0.07);
  color: var(--txt-1);
  cursor: pointer;
  transition: color 0.12s, background 0.12s, border-color 0.12s;
}
.ps-chip:hover {
  color: var(--txt-0);
  border-color: rgba(10, 132, 255, 0.5);
  background: rgba(10, 132, 255, 0.12);
}
.ps-chip:disabled {
  opacity: 0.45;
  cursor: default;
}
.ps-label {
  font-size: 12.5px;
  font-weight: 600;
  color: #7db8ff;
  margin: 1px 0 0;
}
.ps-remove {
  align-self: flex-start;
  padding: 6px 13px;
  font-size: 12px;
  border-radius: 9px;
  border: 1px solid rgba(120, 128, 144, 0.28);
  background: transparent;
  color: var(--txt-0);
  cursor: pointer;
}
.ps-remove:hover {
  background: rgba(120, 128, 144, 0.12);
}

/* 基础版风格网格 */
.ps-style-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}
.ps-style-btn {
  padding: 10px 8px;
  font-size: 12px;
  font-weight: 500;
  border-radius: 10px;
  border: 1px solid rgba(120, 128, 144, 0.22);
  background: rgba(255, 255, 255, 0.06);
  color: var(--txt-1);
  cursor: pointer;
  transition: all 0.15s var(--ease);
  text-align: center;
}
.ps-style-btn:hover:not(:disabled) {
  color: var(--txt-0);
  border-color: rgba(10, 132, 255, 0.5);
  background: rgba(10, 132, 255, 0.12);
}
.ps-style-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
