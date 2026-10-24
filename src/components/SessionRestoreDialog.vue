<template>
  <Teleport to="body">
    <div v-if="open" class="mask" @pointerdown.self="$emit('no')">
      <div class="sr-card fade-in">
        <div class="sr-head">
          <span class="sr-badge">↺</span>
          <div class="sr-title">{{ t('session.restoreTitle') }}</div>
        </div>

        <p class="sr-desc">
          {{ t('session.restoreDesc', { name }) }}
        </p>

        <div class="sr-actions">
          <button type="button" class="ghost" @click="$emit('no')">
            {{ t('session.restoreNo') }}
          </button>
          <button type="button" class="primary" @click="$emit('yes')">
            {{ t('session.restoreYes') }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { t } from '@/i18n';

defineProps<{
  open: boolean;
  /** 上次编辑的图片文件名，展示给用户判断 */
  name: string;
}>();

defineEmits<{
  (e: 'yes'): void;
  (e: 'no'): void;
}>();
</script>

<style scoped>
/* 遮罩与卡片沿用 AboutModal 的既有视觉，不引入新配色 */
.mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}
.sr-card {
  width: 380px;
  background: #202129;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 16px;
  padding: 22px;
  box-shadow: var(--shadow-pop);
}
.sr-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.sr-badge {
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  color: #fff;
  background: linear-gradient(135deg, #0a84ff, #5e5ce6);
  box-shadow: 0 4px 12px rgba(10, 132, 255, 0.32);
}
.sr-title {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--txt-0);
}
.sr-desc {
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--txt-1);
  margin-bottom: 18px;
  word-break: break-all;
}
.sr-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
.sr-actions button {
  min-width: 96px;
}
</style>
