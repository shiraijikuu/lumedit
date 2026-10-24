<template>
  <section class="raw-high" aria-live="polite" data-testid="raw-high-depth">
    <h3>{{ t('raw.highTitle') }}</h3>
    <p data-testid="raw-high-status">{{ t(`raw.highState${state.status.charAt(0).toUpperCase()}${state.status.slice(1)}`) }}</p>
    <p v-if="state.renderMode" class="hint">{{ state.renderMode }} · {{ t('raw.highAtlasHint') }}</p>
    <p v-if="reason" :class="state.status === 'ready' ? 'hint' : 'reason'" data-testid="raw-high-reason">{{ reason }}</p>
    <p v-if="error" class="reason">{{ error }}</p>
    <div v-if="state.status === 'preparing'">
      <progress :value="state.progress" max="1"></progress>
      <span>{{ Math.round(state.progress * 100) }}% · {{ state.phase }}</span>
    </div>

    <button v-if="!state.enabled && !pending" type="button" data-testid="raw-high-enable" @click="run(store.prepareRawHighBitDepth)">{{ t('raw.highEnable') }}</button>
    <button v-if="state.enabled || pending" type="button" data-testid="raw-high-disable" @click="run(store.disableRawHighBitDepth)">{{ t('raw.highDisable') }}</button>

    <!-- 只有主动「更改位置」之后才出现：默认路径根本不需要这一步 -->
    <div v-if="state.setup" class="setup" data-testid="raw-cache-confirmation">
      <p>{{ t('raw.highCacheExplanation') }}</p>
      <p class="location">{{ state.setup.location }}</p>
      <label>{{ t('raw.highQuota') }} <input v-model.number="pendingQuotaGb" type="number" min="1" max="200" step="1" /> GB</label>
      <label>{{ t('raw.highQuality') }} <select v-model="pendingQuality"><option value="high">{{ t('raw.highQualityBest') }}</option><option value="fast">{{ t('raw.highQualityFast') }}</option></select></label>
      <button type="button" data-testid="raw-cache-confirm" :disabled="!validPendingQuota || pending" @click="run(() => store.confirmRawHighBitDepth(pendingQuotaGb * GIB, pendingQuality))">{{ t('raw.highConfirm') }}</button>
      <button type="button" data-testid="raw-cache-deny" @click="store.denyRawHighBitDepth()">{{ t('raw.highDeny') }}</button>
    </div>

    <!-- 常驻配置区：默认值已经生效，这里只是给人改的地方 -->
    <div class="config" data-testid="raw-cache-config">
      <div class="cfg-row">
        <span class="cfg-label">{{ t('raw.highLocationLabel') }}</span>
        <span class="cfg-value location" data-testid="raw-cache-location">{{ locationLabel }}</span>
      </div>
      <div class="cfg-row">
        <button type="button" :disabled="pending" @click="run(store.changeRawCacheLocation)">{{ t('raw.highLocation') }}</button>
        <button v-if="!isBuiltIn" type="button" :disabled="pending" data-testid="raw-cache-reset-location" @click="run(store.resetRawCacheLocation)">{{ t('raw.highLocationReset') }}</button>
      </div>
      <div class="cfg-row">
        <label>{{ t('raw.highQuota') }} <input v-model.number="quotaGb" type="number" min="1" max="200" step="1" :disabled="pending" /> GB</label>
        <button type="button" data-testid="raw-cache-apply-quota" :disabled="!validQuota || pending || quotaGb === currentQuotaGb" @click="run(() => store.setRawCacheQuota(quotaGb * GIB))">{{ t('raw.highApply') }}</button>
      </div>
      <div class="cfg-row">
        <button type="button" :disabled="pending" @click="run(store.refreshRawCacheUsage)">{{ t('raw.highUsage') }}</button>
        <button type="button" data-testid="raw-cache-purge" :disabled="pending" @click="run(store.purgeRawCache)">{{ t('raw.highPurge') }}</button>
      </div>
    </div>

    <p class="hint">{{ t('raw.highDefaultHint') }}</p>
    <p class="hint">{{ t('raw.highExportHint') }}</p>
    <p v-if="usageLine" class="hint">{{ usageLine }}</p>
    <p v-if="state.reclaimedBytes !== null" data-testid="raw-cache-reclaimed">{{ t('raw.highReclaimed', { bytes: formatBytes(state.reclaimedBytes) }) }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
const GIB = 1024 * 1024 * 1024;
const store = useEditorStore();
const state = store.rawHigh;
const pending = ref(false);
const error = ref('');
const quotaGb = ref(8);
const pendingQuotaGb = ref(8);
const pendingQuality = ref<'fast' | 'high'>('high');
const validQuota = computed(() => Number.isSafeInteger(quotaGb.value) && quotaGb.value >= 1 && quotaGb.value <= 200);
const validPendingQuota = computed(() => Number.isSafeInteger(pendingQuotaGb.value) && pendingQuotaGb.value >= 1 && pendingQuotaGb.value <= 200);
const settings = computed(() => store.rawCacheSettings);
const isBuiltIn = computed(() => settings.value?.builtIn !== false);
const currentQuotaGb = computed(() => Math.round((settings.value?.quotaBytes ?? 0) / GIB));
const locationLabel = computed(() => {
  const s = settings.value;
  if (!s) return t('raw.highLocationUnknown');
  return s.builtIn ? t('raw.highLocationBuiltIn') : s.location;
});
const usageLine = computed(() => {
  const u = settings.value?.usage ?? state.usage;
  if (!u || !u.quotaBytes) return '';
  return t('raw.highUsed', { used: formatBytes(u.committedBytes + u.stagingBytes), quota: formatBytes(u.quotaBytes) });
});
const reason = computed(() => {
  const code = state.reason || store.params.raw?.fallbackReason;
  if (!code) return '';
  if (state.status === 'ready') return `${t(state.renderMode === 'tiled-rgba16f'
    ? 'raw.highAtlasHint' : 'raw.highStateReady')} (${code})`;
  if (code === 'RAW_CACHE_CAPACITY') return t('raw.highCapacity');
  if (code === 'RAW_CACHE_CONFIRMATION_REQUIRED') return t('raw.highNeedsConfirmation');
  return `${t('raw.highFallback')} (${code})`;
});
function formatBytes(bytes: number): string {
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GiB`;
  return `${(bytes / 1048576).toFixed(1)} MiB`;
}
async function run(action: () => Promise<void>): Promise<void> {
  error.value = ''; pending.value = true;
  try { await action(); } catch { error.value = t('raw.highFallback'); }
  finally {
    pending.value = false;
    if (settings.value) quotaGb.value = Math.max(1, Math.round(settings.value.quotaBytes / GIB));
  }
}
onMounted(async () => {
  await store.refreshRawCacheSettings();
  quotaGb.value = Math.max(1, currentQuotaGb.value || 8);
});
</script>

<style scoped>
.raw-high { border: 1px solid var(--border); border-radius: 12px; padding: 12px; margin-bottom: 12px; color: var(--txt-1); font-size: 12px; }
h3 { font-size: 13px; margin: 0 0 8px; }
p { line-height: 1.5; margin: 8px 0; }
.hint { color: var(--txt-2); font-size: 11px; }
.reason { color: #e9b468; overflow-wrap: anywhere; }
.location { overflow-wrap: anywhere; user-select: text; }
.setup { border-top: 1px solid var(--border); margin-top: 10px; }
.config { border-top: 1px solid var(--border); margin-top: 10px; padding-top: 8px; }
.cfg-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin: 6px 0; }
.cfg-label { color: var(--txt-2); }
.cfg-value { flex: 1 1 120px; min-width: 0; }
label { display: inline-block; margin: 4px 0; }
input { width: 64px; }
button, input, select { color: var(--txt-1); background: var(--panel-2); border: 1px solid var(--border); border-radius: 6px; padding: 6px; margin: 3px 4px 3px 0; font-size: 11px; }
button { cursor: pointer; }
button:disabled { opacity: 0.5; cursor: default; }
progress { width: 100%; }
</style>
