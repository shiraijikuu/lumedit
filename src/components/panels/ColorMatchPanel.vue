<template>
  <div class="match-panel">
    <div class="panel-section">
      <div class="panel-title">{{ t('match.title') }}</div>

      <div class="ref-box" @click="pick">
        <img v-if="store.matchRefThumb" class="ref-thumb" :src="store.matchRefThumb" alt="" />
        <span v-else class="ref-empty">{{ t('match.refEmpty') }}</span>
        <span v-if="store.matchActive" class="ref-badge">{{ t('match.active') }}</span>
      </div>

      <button class="pick-btn" :disabled="store.matchBusy" @click="pick">
        {{ store.matchBusy ? t('match.picking') : t('match.pick') }}
      </button>

      <SliderRow
        :label="t('match.strength')"
        :model-value="store.matchStrength"
        :min="0"
        :max="1"
        :step="0.01"
        :decimals="2"
        @update:modelValue="onStrength"
      />

      <div class="btn-row">
        <button class="ghost" :disabled="!store.matchActive || store.matchBusy" @click="store.applyColorMatch()">
          {{ t('match.reapply') }}
        </button>
        <button class="ghost" :disabled="!store.matchActive" @click="store.clearColorMatch()">
          {{ t('match.clear') }}
        </button>
      </div>

      <p class="hint">{{ t('match.hint') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import SliderRow from '../ui/SliderRow.vue';

const store = useEditorStore();

function pick(): void {
  void store.pickMatchReference();
}

// 拖动滑条时不逐帧重建 33³ LUT：防抖 160ms，停手后再算
let timer: number | null = null;
function onStrength(v: number): void {
  store.matchStrength = v;
  if (timer !== null) window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    timer = null;
    void store.applyColorMatch();
  }, 160);
}
</script>

<style scoped>
.match-panel {
  padding: 14px 16px 4px;
}
.panel-title {
  font-size: 12px;
  color: var(--txt-1);
  margin-bottom: 10px;
}
.ref-box {
  position: relative;
  width: 100%;
  height: 132px;
  border-radius: 12px;
  border: 1px dashed var(--border);
  background: var(--panel-2);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  cursor: pointer;
  margin-bottom: 10px;
}
.ref-thumb {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.ref-empty {
  font-size: 11.5px;
  color: var(--txt-2);
  padding: 0 18px;
  text-align: center;
  line-height: 1.5;
}
.ref-badge {
  position: absolute;
  left: 8px;
  bottom: 8px;
  font-size: 10.5px;
  padding: 3px 8px;
  border-radius: 6px;
  color: #fff;
  background: color-mix(in srgb, var(--accent) 85%, #000);
}
.pick-btn {
  width: 100%;
  padding: 9px;
  border: none;
  border-radius: 10px;
  background: var(--accent);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  margin-bottom: 12px;
}
.pick-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.btn-row {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}
.btn-row button {
  flex: 1;
  padding: 8px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--panel-1);
  color: var(--txt-1);
  font-size: 11.5px;
  cursor: pointer;
}
.btn-row button:disabled {
  opacity: 0.5;
  cursor: default;
}
.hint {
  margin-top: 10px;
  font-size: 10.5px;
  color: var(--txt-2);
  line-height: 1.55;
}
</style>
