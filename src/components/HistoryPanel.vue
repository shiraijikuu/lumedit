<!--
  编辑历史面板。
  数据来自 store.historyRows：store 里 pastLabels 与撤销栈一一对应，
  所以这里列出来的就是「你做过哪些步」，点哪一行就回到那一步之后。
  用浮层而不是模态：点历史的同时还想看着画面变化，模态会把画布盖住。
-->
<template>
  <div v-if="open" class="hp-wrap" @click.self="$emit('close')">
    <div class="hp glass">
      <div class="hp-head">
        <span class="hp-title">{{ t('history.title') }}</span>
        <span class="hp-count">{{ store.historyIndex }}</span>
        <button class="ghost mini" @click="$emit('close')">{{ t('common.close') }}</button>
      </div>

      <div v-if="store.historyRows.length <= 1" class="hp-empty">{{ t('history.empty') }}</div>

      <div v-else class="hp-body">
        <button
          v-for="(r, i) in store.historyRows"
          :key="i"
          class="hp-row"
          :class="{
            current: !r.future && r.keep === store.historyIndex,
            future: r.future,
          }"
          :title="r.future ? t('history.undone') : ''"
          @click="store.jumpToHistory(r.keep)"
        >
          <span class="hp-dot" />
          <span class="hp-label">{{ r.label }}</span>
          <span v-if="!r.future && r.keep === store.historyIndex" class="hp-now">{{ t('history.current') }}</span>
        </button>
      </div>

      <p class="hp-hint">{{ t('history.hint') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { watch } from 'vue';
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const store = useEditorStore();

/**
 * 打开期间只拦 Esc，其余按键放行。
 * 不能用 stopPropagation 全拦：用户在历史面板开着的时候还想按 Ctrl+Z 一步步退，
 * 全拦会把撤销吃掉，反而更难用。
 */
let guard: ((e: KeyboardEvent) => void) | null = null;
function setGuard(on: boolean): void {
  if (on && !guard) {
    guard = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        emit('close');
      }
    };
    window.addEventListener('keydown', guard, { capture: true });
  } else if (!on && guard) {
    window.removeEventListener('keydown', guard, { capture: true });
    guard = null;
  }
}
watch(() => props.open, setGuard, { immediate: true });
</script>

<style scoped>
/* 浮层本身不挡画布：wrap 透明、pointer-events 只在面板上开启 */
.hp-wrap {
  position: fixed;
  inset: 0;
  z-index: 40;
  pointer-events: none;
}
.hp {
  position: absolute;
  top: 92px;
  right: 320px;
  width: 252px;
  max-height: min(58vh, 520px);
  display: flex;
  flex-direction: column;
  padding: 10px;
  border-radius: 12px;
  pointer-events: auto;
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.45);
}
.hp-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 2px 8px;
  border-bottom: 0.5px solid rgba(255, 255, 255, 0.1);
}
.hp-title {
  font-size: 12px;
  font-weight: 600;
  flex: 1;
}
.hp-count {
  font-size: 11px;
  opacity: 0.55;
  font-variant-numeric: tabular-nums;
}
.hp-body {
  overflow-y: auto;
  padding: 6px 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.hp-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 7px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.hp-row:hover {
  background: rgba(255, 255, 255, 0.08);
}
.hp-row.current {
  background: rgba(90, 160, 255, 0.18);
}
.hp-row.future {
  opacity: 0.4;
}
.hp-dot {
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.4;
}
.hp-row.current .hp-dot {
  background: var(--accent, #5aa0ff);
  opacity: 1;
}
.hp-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hp-now {
  font-size: 10px;
  opacity: 0.7;
}
.hp-empty {
  padding: 14px 6px;
  font-size: 12px;
  opacity: 0.6;
}
.hp-hint {
  margin: 6px 2px 0;
  padding-top: 8px;
  border-top: 0.5px solid rgba(255, 255, 255, 0.08);
  font-size: 10.5px;
  line-height: 1.5;
  opacity: 0.5;
}
</style>
