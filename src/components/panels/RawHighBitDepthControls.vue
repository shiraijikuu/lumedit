<template>
  <section class="raw-high" aria-live="polite" data-testid="raw-high-depth">
    <h3>{{ t('raw.highTitle') }}</h3>
    <p data-testid="raw-high-status">{{ t(`raw.highState${state.status.charAt(0).toUpperCase()}${state.status.slice(1)}`) }}</p>
    <p v-if="state.renderMode" class="hint">{{ state.renderMode }} · {{ t('raw.highAtlasHint') }}</p>
    <p v-if="state.location" class="location">{{ state.location }}</p>
    <p v-if="reason" :class="state.status === 'ready' ? 'hint' : 'reason'" data-testid="raw-high-reason">{{ reason }}</p>
    <p v-if="error" class="reason">{{ error }}</p>
    <div v-if="state.status === 'preparing'">
      <progress :value="state.progress" max="1"></progress>
      <span>{{ Math.round(state.progress * 100) }}% · {{ state.phase }}</span>
    </div>
    <button v-if="!state.enabled && !pending" type="button" data-testid="raw-high-enable" @click="run(store.prepareRawHighBitDepth)">{{ t('raw.highEnable') }}</button>
    <button v-if="state.enabled || pending" type="button" data-testid="raw-high-disable" @click="run(store.disableRawHighBitDepth)">{{ t('raw.highDisable') }}</button>
    <div v-if="state.setup" class="setup" data-testid="raw-cache-confirmation">
      <p>{{ t('raw.highCacheExplanation') }}</p>
      <p class="location">{{ state.setup.location }}</p>
      <label>{{ t('raw.highQuota') }} <input v-model.number="quotaMiB" type="number" min="64" max="1048576" step="64" /> MiB</label>
      <label>{{ t('raw.highQuality') }} <select v-model="quality"><option value="fast">{{ t('raw.highQualityFast') }}</option><option value="high">{{ t('raw.highQualityBest') }}</option></select></label>
      <p class="hint">{{ t('raw.highTemporaryHint') }}</p>
      <button type="button" data-testid="raw-cache-confirm" :disabled="!validQuota || pending" @click="run(() => store.confirmRawHighBitDepth(quotaMiB * 1048576, quality))">{{ t('raw.highConfirm') }}</button>
      <button type="button" data-testid="raw-cache-deny" @click="store.denyRawHighBitDepth()">{{ t('raw.highDeny') }}</button>
    </div>
    <p class="hint">{{ t('raw.highExportHint') }}</p>
    <div class="actions">
      <button type="button" @click="run(store.refreshRawCacheUsage)">{{ t('raw.highUsage') }}</button>
      <button type="button" :disabled="pending" @click="run(store.prepareRawHighBitDepth)">{{ t('raw.highLocation') }}</button>
      <button type="button" data-testid="raw-cache-purge" @click="run(store.purgeRawCache)">{{ t('raw.highPurge') }}</button>
    </div>
    <p v-if="state.usage" class="hint">{{ t('raw.highUsed', { used: formatBytes(state.usage.committedBytes + state.usage.stagingBytes), quota: formatBytes(state.usage.quotaBytes) }) }}</p>
    <p v-if="state.reclaimedBytes !== null" data-testid="raw-cache-reclaimed">{{ t('raw.highReclaimed', { bytes: formatBytes(state.reclaimedBytes) }) }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
const store = useEditorStore();
const state = store.rawHigh;
const pending = ref(false);
const error = ref('');
const quotaMiB = ref(Math.max(64, Math.round((store.params.raw?.cachePolicy?.quotaBytes ?? 2147483648) / 1048576)));
const quality = ref<'fast' | 'high'>('fast');
const validQuota = computed(() => Number.isSafeInteger(quotaMiB.value) && quotaMiB.value >= 64 && quotaMiB.value <= 1048576);
const reason = computed(() => {
  const code = state.reason || store.params.raw?.fallbackReason;
  if (!code) return '';
  if (state.status === 'ready') return `${t(state.renderMode === 'tiled-rgba16f'
    ? 'raw.highAtlasHint' : 'raw.highStateReady')} (${code})`;
  if (code === 'RAW_CACHE_CAPACITY') return t('raw.highCapacity');
  if (code === 'RAW_CACHE_CONFIRMATION_REQUIRED') return t('raw.highNeedsConfirmation');
  return `${t('raw.highFallback')} (${code})`;
});
function formatBytes(bytes: number): string { return `${(bytes / 1048576).toFixed(1)} MiB`; }
async function run(action: () => Promise<void>): Promise<void> {
  error.value = ''; pending.value = true;
  try { await action(); } catch { error.value = t('raw.highFallback'); }
  finally { pending.value = false; }
}
</script>

<style scoped>
.raw-high { border: 1px solid var(--border); border-radius: 12px; padding: 12px; margin-bottom: 12px; color: var(--txt-1); font-size: 12px; }
h3 { font-size: 13px; margin: 0 0 8px; }
p { line-height: 1.5; margin: 8px 0; }
.hint { color: var(--txt-2); font-size: 11px; }
.reason { color: #e9b468; overflow-wrap: anywhere; }
.location { overflow-wrap: anywhere; user-select: text; }
.setup { border-top: 1px solid var(--border); margin-top: 10px; }
label { display: block; margin: 8px 0; }
input { width: 80px; }
button, input, select { color: var(--txt-1); background: var(--panel-2); border: 1px solid var(--border); border-radius: 6px; padding: 6px; margin: 3px 4px 3px 0; font-size: 11px; }
button { cursor: pointer; }
button:disabled { opacity: 0.5; cursor: default; }
progress { width: 100%; }
.actions { display: flex; flex-wrap: wrap; }
</style>
