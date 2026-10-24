<template>
  <Transition name="ai-pop">
    <div v-if="ai.busy" class="ai-progress-pop" role="status" aria-live="polite">
      <div class="pop-head">
        <span class="pop-spinner" />
        <span class="pop-label">{{ ai.busyText || t('ai.processing') }}</span>
        <span class="pop-pct" v-if="ai.progressRatio >= 0">{{ Math.round(ai.progressRatio * 100) }}%</span>
        <button type="button" class="pop-cancel" @click="ai.cancelRunning()">{{ t('ai.cancelRun') }}</button>
      </div>
      <div class="pop-track">
        <div v-if="ai.progressRatio >= 0" class="pop-fill" :style="{ width: Math.round(ai.progressRatio * 100) + '%' }" />
        <div v-else class="pop-indet" />
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { useAiEditStore } from '@/stores/aiEdit';
import { t } from '@/i18n';

const ai = useAiEditStore();
</script>

<style scoped>
.ai-progress-pop {
  position: fixed;
  left: 50%;
  bottom: 30px;
  transform: translateX(-50%);
  width: min(440px, calc(100vw - 48px));
  padding: 13px 16px 14px;
  border-radius: 16px;
  background: rgba(30, 30, 32, 0.82);
  backdrop-filter: saturate(180%) blur(22px);
  -webkit-backdrop-filter: saturate(180%) blur(22px);
  border: 1px solid rgba(255, 255, 255, 0.1);
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.5);
  color: #f5f5f7;
  z-index: 1200;
  display: flex;
  flex-direction: column;
  gap: 10px;
  pointer-events: auto;
}
.pop-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.pop-spinner {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.25);
  border-top-color: #0a84ff;
  animation: ai-spin 0.8s linear infinite;
  flex: none;
}
@keyframes ai-spin {
  to {
    transform: rotate(360deg);
  }
}
.pop-label {
  font-size: 13px;
  font-weight: 600;
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pop-pct {
  font-size: 12.5px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  color: #0a84ff;
}
.pop-cancel {
  border: none;
  background: transparent;
  color: #ff453a;
  font-size: 12.5px;
  cursor: pointer;
  padding: 2px 4px;
}
.pop-track {
  height: 5px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.16);
  overflow: hidden;
  position: relative;
}
.pop-fill {
  height: 100%;
  border-radius: 3px;
  background: linear-gradient(90deg, #0a84ff, #5e5ce6);
  transition: width 0.18s linear;
}
.pop-indet {
  position: absolute;
  top: 0;
  left: 0;
  height: 100%;
  width: 38%;
  border-radius: 3px;
  background: linear-gradient(90deg, #0a84ff, #5e5ce6);
  animation: ai-slide 1.1s ease-in-out infinite;
}
@keyframes ai-slide {
  0% {
    left: -38%;
  }
  100% {
    left: 100%;
  }
}
.ai-pop-enter-active,
.ai-pop-leave-active {
  transition: opacity 0.22s ease, transform 0.22s cubic-bezier(0.2, 0.9, 0.3, 1.2);
}
.ai-pop-enter-from,
.ai-pop-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(18px);
}
</style>
