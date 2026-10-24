<template>
  <div class="custom-title-bar drag-region" @dblclick="onTitleBarDblClick">
    <!-- 菜单栏（@dblclick.stop 阻止双击冒泡触发最大化） -->
    <div class="menu-bar no-drag-region" @dblclick.stop>
      <div
        v-for="menu in menus"
        :key="menu.label"
        class="menu-item"
        @mouseenter="openMenu(menu.label)"
        @mouseleave="scheduleClose"
      >
        <button class="menu-trigger" :class="{ active: activeMenu === menu.label }" @click.stop="toggleMenu(menu.label)">
          {{ menu.label }}
        </button>
        <div v-if="activeMenu === menu.label" class="menu-dropdown liquid-glass-panel">
          <button
            v-for="item in menu.items"
            :key="item.action"
            class="menu-dropdown-item"
            @click="onMenuAction(item.action)"
          >
            {{ item.label }}
          </button>
        </div>
      </div>
    </div>

    <div class="title-text">{{ appTitle }}</div>

    <div class="window-controls no-drag-region">
      <button class="wc-btn" :title="t('menu.fit')" @click="onMin">
        <svg viewBox="0 0 12 12" width="12" height="12"><path d="M2 6h8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" /></svg>
      </button>
      <button class="wc-btn" @click="onToggleMax" @dblclick.stop>
        <svg v-if="!isMax" viewBox="0 0 12 12" width="11" height="11"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.2" /></svg>
        <svg v-else viewBox="0 0 12 12" width="11" height="11">
          <rect x="3.4" y="1.8" width="6.4" height="6.4" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.1" />
          <path d="M2.2 4.2V9a1 1 0 0 0 1 1h4.8" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" />
        </svg>
      </button>
      <button class="wc-btn close" @click="onClose">
        <svg viewBox="0 0 12 12" width="12" height="12">
          <path d="M2.6 2.6l6.8 6.8M9.4 2.6l-6.8 6.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
        </svg>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { t } from '@/i18n';

defineProps({
  appTitle: {
    type: String,
    default: 'LumEdit',
  },
});

const isMax = ref(false);
const activeMenu = ref('');

const menus = computed(() => [
  {
    label: t('menu.file'),
    items: [
      { label: t('menu.openImage'), action: 'open-image' },
      { label: t('menu.openLut'), action: 'open-lut' },
      { label: t('menu.saveProject'), action: 'save-project' },
      { label: t('menu.openProject'), action: 'open-project' },
      { label: t('menu.export'), action: 'export' },
    ],
  },
  {
    label: t('menu.edit'),
    items: [
      { label: t('menu.undo'), action: 'undo' },
      { label: t('menu.redo'), action: 'redo' },
    ],
  },
  {
    label: t('menu.view'),
    items: [
      { label: t('menu.fit'), action: 'fit-view' },
      { label: t('menu.zoomIn'), action: 'zoom-in' },
      { label: t('menu.zoomOut'), action: 'zoom-out' },
    ],
  },
  {
    label: t('menu.help'),
    items: [
      { label: t('menu.shortcuts'), action: 'shortcuts' },
      { label: t('menu.checkUpdate'), action: 'check-update' },
      { label: t('menu.about'), action: 'about' },
    ],
  },
]);

let closeTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribeMaxChange: (() => void) | null = null;

const ctrl = (window as unknown as { electronWindowCtrl?: Record<string, (...a: never[]) => unknown> }).electronWindowCtrl;
const bridge = (window as unknown as { api?: { relayMenuAction?: (a: string) => void } }).api;

function openMenu(label: string): void {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  if (activeMenu.value !== label) {
    activeMenu.value = label;
  }
}
function scheduleClose(): void {
  if (closeTimer) clearTimeout(closeTimer);
  closeTimer = setTimeout(() => {
    activeMenu.value = '';
    closeTimer = null;
  }, 250);
}
function toggleMenu(label: string): void {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
  activeMenu.value = activeMenu.value === label ? '' : label;
}
function onMenuAction(action: string): void {
  activeMenu.value = '';
  bridge?.relayMenuAction?.(action);
}

function onMin(): void {
  (ctrl?.minimize as (() => void) | undefined)?.();
}
function onClose(): void {
  (ctrl?.close as (() => void) | undefined)?.();
}
function onToggleMax(): void {
  (ctrl?.maximize as (() => void) | undefined)?.();
}
function onTitleBarDblClick(): void {
  onToggleMax();
}

function applyMaxState(v: boolean): void {
  isMax.value = v;
  document.body.classList.toggle('win-max', v);
}

onMounted(() => {
  const c = ctrl as
    | { isMaximized?: () => Promise<boolean>; onMaximizedChanged?: (cb: (v: boolean) => void) => () => void }
    | undefined;
  c?.isMaximized?.()
    .then((v) => applyMaxState(!!v))
    .catch(() => applyMaxState(false));
  if (c?.onMaximizedChanged) {
    unsubscribeMaxChange = c.onMaximizedChanged((v) => applyMaxState(!!v));
  }
});

onBeforeUnmount(() => {
  if (closeTimer) clearTimeout(closeTimer);
  if (unsubscribeMaxChange) unsubscribeMaxChange();
  document.body.classList.remove('win-max');
});
</script>

<style scoped>
.menu-bar {
  display: flex;
  align-items: center;
  gap: 1px;
}
.menu-item {
  position: relative;
}
.menu-trigger {
  border: none;
  background: transparent;
  color: var(--txt-1);
  padding: 4px 9px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 12.5px;
  font-weight: 500;
  box-shadow: none;
  letter-spacing: 0.2px;
}
.menu-trigger:hover,
.menu-trigger.active {
  background: rgba(255, 255, 255, 0.12);
  color: var(--txt-0);
}
.menu-dropdown {
  position: absolute;
  top: calc(100% + 3px);
  left: 0;
  min-width: 172px;
  padding: 5px;
  border-radius: 11px;
  z-index: 9999;
  will-change: opacity, transform;
  contain: layout style;
  animation: menuFadeIn 0.12s ease-out;
  background: rgba(255, 255, 255, 0.08);
  backdrop-filter: blur(20px) saturate(170%);
  -webkit-backdrop-filter: blur(20px) saturate(170%);
  border: 0.5px solid rgba(255, 255, 255, 0.14);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.16),
    0 8px 28px rgba(0, 0, 0, 0.35);
}
@keyframes menuFadeIn {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
.menu-dropdown-item {
  display: block;
  width: 100%;
  text-align: left;
  border: none;
  background: transparent;
  color: var(--txt-0);
  padding: 6px 10px;
  border-radius: 7px;
  cursor: pointer;
  font-size: 12.5px;
  box-shadow: none;
}
.menu-dropdown-item:hover {
  background: rgba(255, 255, 255, 0.12);
}
.title-text {
  flex: 1;
  text-align: center;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--txt-2);
  pointer-events: none;
  letter-spacing: 0.3px;
}
.window-controls {
  display: flex;
  align-items: center;
  gap: 3px;
}
.wc-btn {
  width: 30px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--txt-1);
  box-shadow: none;
  padding: 0;
}
.wc-btn:hover {
  background: rgba(255, 255, 255, 0.14);
  color: var(--txt-0);
}
.wc-btn.close:hover {
  background: rgba(232, 17, 35, 0.9);
  color: #fff;
}
</style>
