<template>
  <div class="collapse-section" :class="{ open }">
    <button type="button" class="collapse-head" @click="open = !open">
      <svg class="chevron" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M4 2.5 L8 6 L4 9.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <span class="collapse-title"><slot name="title">{{ title }}</slot></span>
      <span class="collapse-actions" @pointerdown.stop @click.stop>
        <slot name="actions" />
      </span>
    </button>
    <div v-show="open" class="collapse-body">
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';

const props = defineProps<{ title?: string; defaultOpen?: boolean }>();
const open = ref(props.defaultOpen ?? true);

// 允许父组件在外部事件（如 AI 蒙版应用后）强制展开并定位
function setOpen(v: boolean): void {
  open.value = v;
}
defineExpose({ setOpen, open });
</script>

<style scoped>
.collapse-section {
  margin: 8px 10px;
  border-radius: 12px;
  border: 0.5px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.05);
  backdrop-filter: blur(22px) saturate(175%);
  -webkit-backdrop-filter: blur(22px) saturate(175%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 4px 16px rgba(0, 0, 0, 0.22);
  overflow: hidden;
}
.collapse-head {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 11px 13px;
  background: transparent;
  border: none;
  border-radius: 12px;
  text-align: left;
  box-shadow: none;
}
.collapse-head:hover {
  background: rgba(255, 255, 255, 0.06);
}
.collapse-head:active {
  transform: none;
}
.chevron {
  width: 11px;
  height: 11px;
  color: var(--txt-2);
  transition: transform 0.18s var(--ease);
  flex: none;
}
.collapse-section:not(.open) .chevron {
  transform: rotate(-90deg);
}
.collapse-title {
  flex: 1;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 1px;
  text-transform: uppercase;
  color: var(--txt-2);
}
.collapse-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.collapse-body {
  padding: 2px 13px 13px;
}
</style>
