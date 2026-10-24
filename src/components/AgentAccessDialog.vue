<template>
  <Teleport to="body">
    <div v-if="open" class="mask" @pointerdown.self="$emit('close')">
      <div class="access-card fade-in">
        <div class="head">
          <span class="dot" :class="{ on: enabled }"></span>
          <div class="title">{{ t('agentAccess.title') }}</div>
        </div>

        <p class="desc">{{ t('agentAccess.desc') }}</p>

        <div class="row">
          <span class="label">{{ t('agentAccess.state') }}</span>
          <span class="val">{{ stateText }}</span>
        </div>
        <div class="row">
          <span class="label">{{ t('agentAccess.addr') }}</span>
          <span class="val mono">127.0.0.1:{{ port }}</span>
        </div>

        <p class="note">{{ t('agentAccess.note') }}</p>

        <div class="btns">
          <button class="toggle" :class="{ on: enabled }" :disabled="busy" @click="onToggle">
            {{ busy ? t('agentAccess.working') : enabled ? t('agentAccess.turnOff') : t('agentAccess.turnOn') }}
          </button>
          <button class="ghost close-btn" @click="$emit('close')">{{ t('common.close') }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { t } from '@/i18n';

const props = defineProps<{ open: boolean }>();
defineEmits<{ (e: 'close'): void }>();

const enabled = ref(false);
const listening = ref(false);
const port = ref(17821);
const busy = ref(false);

const stateText = computed(() =>
  busy.value
    ? t('agentAccess.working')
    : listening.value
      ? t('agentAccess.listening')
      : t('agentAccess.idle')
);

async function refresh(): Promise<void> {
  try {
    const s = await window.api.mcp?.status();
    if (!s) return;
    enabled.value = s.enabled;
    listening.value = s.listening;
    port.value = s.port;
  } catch {
    /* 桥接未初始化（老版本主进程）时保持默认值，不弹错 */
  }
}

async function onToggle(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    const r = await window.api.mcp?.setEnabled(!enabled.value);
    if (r) {
      enabled.value = r.enabled;
      port.value = r.port;
    }
  } catch {
    /* 忽略：状态以刷新结果为准 */
  }
  await refresh();
  busy.value = false;
}

// 弹层每次打开都重新读一次状态，避免显示与真实监听状态不一致
watch(
  () => props.open,
  (v) => {
    if (v) void refresh();
  },
  { immediate: true }
);
</script>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}
.access-card {
  width: 400px;
  background: #202129;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 16px;
  padding: 22px;
  box-shadow: var(--shadow-pop);
}
.head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #6b7280;
  flex: none;
}
.dot.on {
  background: #34d399;
  box-shadow: 0 0 8px rgba(52, 211, 153, 0.7);
}
.title {
  font-size: 16px;
  font-weight: 650;
}
.desc {
  font-size: 12.5px;
  line-height: 1.75;
  color: #c9cedb;
}
.row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
  font-size: 12.5px;
}
.label {
  color: #9aa1b2;
  width: 62px;
  flex: none;
}
.val {
  color: #e6e9f0;
}
.mono {
  font-family: ui-monospace, Consolas, monospace;
}
.note {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
  font-size: 11.5px;
  line-height: 1.7;
  color: #9aa1b2;
}
.btns {
  display: flex;
  gap: 10px;
  margin-top: 16px;
}
.toggle {
  flex: 1;
  padding: 9px;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 600;
  background: rgba(255, 255, 255, 0.08);
  color: #e6e9f0;
}
.toggle.on {
  background: rgba(52, 211, 153, 0.18);
  color: #6ee7b7;
}
.close-btn {
  width: 92px;
  padding: 9px;
}
</style>
