<!--
  快捷键一览。
  数据来源是代码本身（App.vue 的 onKeydown + EditorCanvas.vue 的 onKey + electron/main.ts
  的 accelerator），不是文档：文档会过期，而这张表一旦和实现对不上，用户按了没反应
  比没有这张表更糟。改动快捷键时必须同步这里的 rows。
-->
<template>
  <div v-if="open" class="modal-backdrop" @click.self="$emit('close')">
    <div class="sc-modal glass">
      <div class="sc-head">
        <span class="sc-title">{{ t('shortcuts.title') }}</span>
        <button class="ghost mini" @click="$emit('close')">{{ t('common.close') }}</button>
      </div>
      <div class="sc-body">
        <template v-for="g in groups" :key="g.title">
          <p class="sc-group">{{ g.title }}</p>
          <div v-for="r in g.rows" :key="r.k" class="sc-row">
            <span class="k">{{ r.k }}</span>
            <span class="v">{{ r.v }}</span>
          </div>
        </template>
        <p class="sc-hint">{{ t('shortcuts.typingHint') }}</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue';
import { t } from '@/i18n';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();

/**
 * 弹层打开期间接管键盘。必须用捕获阶段：
 * App.vue 与 EditorCanvas.vue 的按键都注册在 window 冒泡阶段，
 * 冒泡阶段再拦已经晚了 —— 按 Enter 会顺手把裁剪应用掉、按 0 会重置视图。
 * 捕获阶段在 window 上 stopPropagation，事件根本走不到目标和那些监听器。
 */
let guard: ((e: KeyboardEvent) => void) | null = null;
function setGuard(on: boolean): void {
  if (on && !guard) {
    guard = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        emit('close');
      }
      e.stopPropagation();
    };
    window.addEventListener('keydown', guard, { capture: true });
  } else if (!on && guard) {
    window.removeEventListener('keydown', guard, { capture: true });
    guard = null;
  }
}
watch(
  () => props.open,
  (v) => setGuard(v),
  { immediate: true },
);

/** 与 App.vue / EditorCanvas.vue 的实际按键一一对应 */
const groups = computed(() => [
  {
    title: t('shortcuts.groupFile'),
    rows: [
      { k: 'Ctrl + O', v: t('shortcuts.openImage') },
      { k: 'Ctrl + Shift + O', v: t('shortcuts.openProject') },
      { k: 'Ctrl + S', v: t('shortcuts.saveProject') },
      { k: 'Ctrl + E', v: t('shortcuts.export') },
      { k: 'Ctrl + Shift + C', v: t('shortcuts.copyClipboard') },
    ],
  },
  {
    title: t('shortcuts.groupEdit'),
    rows: [
      { k: 'Ctrl + Alt + C', v: t('shortcuts.copyEdits') },
      { k: 'Ctrl + Alt + V', v: t('shortcuts.pasteEdits') },
      { k: 'Ctrl + Z', v: t('shortcuts.undo') },
      { k: 'Ctrl + Y', v: t('shortcuts.redo') },
      { k: 'Ctrl + Shift + Z', v: t('shortcuts.redo') },
    ],
  },
  {
    title: t('shortcuts.groupView'),
    rows: [
      { k: 'J', v: t('shortcuts.clip') },
      { k: 'Ctrl + 0', v: t('shortcuts.fit') },
      { k: 'Ctrl + =', v: t('shortcuts.zoomIn') },
      { k: 'Ctrl + -', v: t('shortcuts.zoomOut') },
      { k: '0 / + / -', v: t('shortcuts.zoomBare') },
      { k: '\\', v: t('shortcuts.original') },
    ],
  },
  {
    title: t('shortcuts.groupTool'),
    rows: [
      { k: 'Ctrl + Shift + X', v: t('shortcuts.liquify') },
      { k: '[ / ]', v: t('shortcuts.resizeBrush') },
      { k: 'T', v: t('shortcuts.cycleLiquifyTool') },
      { k: 'S', v: t('shortcuts.cloneStamp') },
      { k: 'Shift + J', v: t('shortcuts.heal') },
      { k: 'C', v: t('shortcuts.toggleRetouchTool') },
      { k: 'Alt + Click', v: t('shortcuts.sampleClone') },
    ],
  },
  {
    title: t('shortcuts.groupCrop'),
    rows: [
      { k: 'Enter', v: t('shortcuts.cropApply') },
      { k: 'Esc', v: t('shortcuts.cropCancel') },
    ],
  },
  {
    title: t('shortcuts.groupGeneral'),
    rows: [
      { k: 'Ctrl + K', v: t('shortcuts.palette') },
      { k: 'F1', v: t('shortcuts.showShortcuts') },
    ],
  },
]);
</script>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 900;
}
.sc-modal {
  width: 540px;
  max-width: calc(100vw - 48px);
  max-height: 78vh;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  background: #1d2026;
  border: 1px solid rgba(255, 255, 255, 0.08);
  overflow: hidden;
}
.sc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}
.sc-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--txt-1);
}
.sc-body {
  padding: 8px 16px 14px;
  overflow-y: auto;
}
.sc-group {
  margin: 12px 0 4px;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--txt-2);
}
.sc-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  padding: 6px 0;
  border-bottom: 1px dashed rgba(255, 255, 255, 0.05);
  font-size: 12.5px;
}
.sc-row:last-child {
  border-bottom: none;
}
.sc-row .k {
  flex: none;
  white-space: nowrap;
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
  color: var(--txt-1);
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 4px;
  padding: 1px 7px;
}
.sc-row .v {
  min-width: 0;
  color: var(--txt-2);
  text-align: right;
  line-height: 1.45;
}
.sc-hint {
  margin-top: 12px;
  font-size: 11.5px;
  color: var(--txt-2);
  line-height: 1.5;
}
</style>
