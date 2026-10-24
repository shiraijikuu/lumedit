<template>
  <div class="filmstrip glass">
    <div
      v-for="(it, i) in store.sessionImages"
      :key="it.path + i"
      class="thumb"
      :class="{ current: it.path === store.imagePath }"
      :title="it.name"
      @click="store.openSessionImage(i)"
    >
      <img :src="it.thumb" alt="" draggable="false" />
      <button class="rm" :title="t('filmstrip.remove')" @click.stop="store.removeSessionImage(i)">
        <svg viewBox="0 0 12 12" width="9" height="9" aria-hidden="true">
          <path d="M2.5 2.5 L9.5 9.5 M9.5 2.5 L2.5 9.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none" />
        </svg>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';

const store = useEditorStore();
</script>

<style scoped>
.filmstrip {
  display: flex;
  gap: 8px;
  padding: 8px 12px;
  overflow-x: auto;
  flex: none;
}
.thumb {
  position: relative;
  flex: none;
  width: 72px;
  height: 54px;
  border-radius: 6px;
  overflow: hidden;
  border: 2px solid transparent;
  cursor: pointer;
  background: rgba(255, 255, 255, 0.06);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}
.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.thumb.current {
  border-color: var(--accent);
}
.thumb .rm {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
  display: none;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.thumb:hover .rm {
  display: flex;
}
</style>
