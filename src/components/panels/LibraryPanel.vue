<template>
  <div class="lib-panel">
    <CollapseSection default-open>
      <template #title>{{ t('library.stills') }}</template>
      <template #actions>
        <button class="mini-btn" @click="store.grabStill()">{{ t('library.grab') }}</button>
      </template>
      <div v-if="store.stills.length" class="still-grid">
        <div v-for="(s, i) in store.stills" :key="s.createdAt" class="still-cell">
          <img v-if="s.thumb" :src="s.thumb" :alt="''" @click="store.applyStill(i)" />
          <div v-else class="still-empty" @click="store.applyStill(i)"></div>
          <button class="cell-x" @click.stop="store.removeStill(i)">
            <svg viewBox="0 0 10 10" width="8" height="8"><path d="M1 1 L9 9 M9 1 L1 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" fill="none"/></svg>
          </button>
        </div>
      </div>
      <p v-else class="empty-tip">{{ t('library.stillsEmpty') }}</p>
    </CollapseSection>

    <CollapseSection default-open>
      <template #title>{{ t('library.versions') }}</template>
      <div class="save-row">
        <input v-model="versionName" class="name-input" :placeholder="t('library.namePlaceholder')" @keyup.enter="save" />
        <button class="mini-btn" @click="save">{{ t('library.save') }}</button>
      </div>
      <div v-if="store.versions.length" class="version-list">
        <div v-for="(v, i) in store.versions" :key="v.createdAt" class="version-row">
          <span class="v-name" @click="store.loadVersion(i)">{{ v.name }}</span>
          <button class="cell-x" @click.stop="store.removeVersion(i)">
            <svg viewBox="0 0 10 10" width="8" height="8"><path d="M1 1 L9 9 M9 1 L1 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" fill="none"/></svg>
          </button>
        </div>
      </div>
      <p v-else class="empty-tip">{{ t('library.versionsEmpty') }}</p>
    </CollapseSection>
    <p class="hint">{{ t('library.hint') }}</p>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import CollapseSection from '../ui/CollapseSection.vue';

const store = useEditorStore();
const versionName = ref('');

function save(): void {
  store.saveVersion(versionName.value);
  versionName.value = '';
}
</script>

<style scoped>
.lib-panel {
  padding: 14px 16px 4px;
}
.mini-btn {
  padding: 5px 11px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-2);
  color: var(--txt-1);
  font-size: 11px;
  cursor: pointer;
}
.mini-btn:hover { background: var(--hover); }
.still-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin-top: 4px;
}
.still-cell {
  position: relative;
  aspect-ratio: 1;
  border-radius: 9px;
  overflow: hidden;
  border: 1px solid var(--border);
  background: var(--panel-2);
  cursor: pointer;
}
.still-cell img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.still-empty {
  width: 100%;
  height: 100%;
}
.cell-x {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  border: none;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s;
}
.still-cell:hover .cell-x,
.version-row:hover .cell-x {
  opacity: 1;
}
.empty-tip {
  margin-top: 6px;
  font-size: 11px;
  color: var(--txt-2);
  line-height: 1.5;
}
.save-row {
  display: flex;
  gap: 8px;
  margin: 4px 0 8px;
}
.name-input {
  flex: 1;
  min-width: 0;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-2);
  color: var(--txt-1);
  font-size: 11.5px;
  outline: none;
}
.name-input:focus { border-color: var(--accent); }
.version-list {
  display: flex;
  flex-direction: column;
}
.version-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 7px 2px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
}
.v-name {
  font-size: 11.5px;
  color: var(--txt-1);
  cursor: pointer;
}
.v-name:hover { color: var(--accent); }
.hint {
  margin-top: 10px;
  font-size: 10.5px;
  color: var(--txt-2);
  line-height: 1.5;
}
</style>
