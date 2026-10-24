<template>
  <div v-if="store.state.open" class="raw-develop-backdrop" role="presentation">
    <section class="raw-develop-dialog" role="dialog" aria-modal="true" :aria-label="t('raw.highTitle')">
      <h2>{{ t('raw.highTitle') }}</h2>
      <p class="source">{{ store.state.locator?.name }}</p>

      <label class="field">
        <span>{{ t('raw.highQuality') }}</span>
        <select data-testid="raw-draft-quality" :value="store.state.quality" :disabled="busy"
          @change="store.setQuality(($event.target as HTMLSelectElement).value as 'fast' | 'high')">
          <option value="fast">{{ t('raw.highQualityFast') }}</option>
          <option value="high">{{ t('raw.highQualityBest') }}</option>
        </select>
      </label>
      <label class="check">
        <input data-testid="raw-draft-high-bit" type="checkbox" :checked="store.state.highBitDepth" :disabled="busy"
          @change="store.setHighBitDepth(($event.target as HTMLInputElement).checked)" />
        <span>{{ t('raw.highTitle') }}</span>
      </label>
      <p class="hint">{{ t('raw.highDefaultHint') }}</p>
      <div v-if="store.state.highBitDepth" class="actions">
        <template v-if="store.state.cacheOffer">
          <span>{{ store.state.cacheOffer.location }}</span>
          <input v-model.number="store.state.cacheQuotaBytes" type="number" min="1048576" step="1048576" aria-label="Cache quota bytes" />
          <button type="button" @click="store.confirmCacheConsent()">{{ t('raw.highConfirm') }}</button>
        </template>
        <span v-else-if="store.state.cacheUsage?.enabled">{{ t('raw.highUsed', { used: String(store.state.cacheUsage.committedBytes), quota: String(store.state.cacheUsage.quotaBytes) }) }}</span>
        <button v-else type="button" :disabled="busy" data-testid="raw-draft-change-location" @click="store.chooseCacheLocation()">{{ t('raw.highLocation') }}</button>
      </div>

      <p v-if="store.state.status === 'decoding'" data-testid="raw-draft-status">{{ t('raw.highStatePreparing') }}</p>
      <p v-else-if="store.state.status === 'ready'" data-testid="raw-draft-status">{{ t('raw.highStateReady') }}</p>
      <p v-else-if="store.state.status === 'compatibility'" data-testid="raw-draft-status">{{ t('raw.highStatePreview') }}</p>
      <div v-if="store.state.failure" class="error" data-testid="raw-draft-error">
        <strong>{{ t('raw.failTitle') }}</strong>
        <span v-if="store.state.failure.code" class="error-code" data-testid="raw-draft-error-code">{{ store.state.failure.code }}</span>
        <div class="actions">
          <button v-for="action in store.actionsForFailure()" :key="action" type="button" @click="recover(action)">
            {{ actionLabel(action) }}
          </button>
        </div>
      </div>

      <div class="actions footer">
        <button v-if="store.state.highBitDepth && !busy && store.state.status !== 'ready'" data-testid="raw-draft-decode" type="button" @click="store.decodeDraft()">
          {{ t('raw.highConfirm') }}
        </button>
        <button v-if="store.state.candidate && (store.state.status === 'ready' || store.state.status === 'compatibility')" data-testid="raw-draft-confirm" type="button" @click="confirm">
          {{ t('common.confirm') }}
        </button>
        <button data-testid="raw-draft-cancel" type="button" @click="cancel">{{ t('common.cancel') }}</button>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { t } from '@/i18n';
import { useRawDevelopStore, type RawDraftAction } from '@/stores/rawDevelop';
import type { RawDevelopedSource } from '@/core/raw/rawDevelopment';

const emit = defineEmits<{ confirm: [candidate: RawDevelopedSource]; cancel: [] }>();
const store = useRawDevelopStore();
const busy = computed(() => store.state.status === 'decoding');

function actionLabel(action: RawDraftAction): string {
  if (action === 'retry') return t('raw.draftRetry');
  if (action === 'relocate') return t('raw.highLocation');
  if (action === 'compatibility') return t('raw.highDisable');
  return t('common.cancel');
}
async function recover(action: RawDraftAction): Promise<void> {
  if (action === 'retry') await store.retryDraft();
  else if (action === 'relocate') await store.relocateDraft();
  else if (action === 'compatibility') store.chooseCompatibilityPreview();
  else await store.cancelDraft();
}
function confirm(): void {
  const candidate = store.confirmDraft();
  if (candidate) emit('confirm', candidate);
}
async function cancel(): Promise<void> {
  await store.cancelDraft();
  emit('cancel');
}
</script>

<style scoped>
.raw-develop-backdrop { position: fixed; inset: 0; z-index: 900; display: grid; place-items: center; background: rgb(5 8 13 / 72%); }
.raw-develop-dialog { width: min(440px, calc(100vw - 32px)); border: 1px solid var(--line-strong); border-radius: 16px; padding: 20px; background: var(--bg-1); color: var(--txt-1); box-shadow: 0 24px 80px rgb(0 0 0 / 45%); }
h2 { margin: 0 0 12px; font-size: 17px; }.source, .hint { color: var(--txt-2); font-size: 12px; line-height: 1.55; }.source span { margin-right: 8px; }.field, .check { display: flex; align-items: center; gap: 10px; margin-top: 12px; font-size: 13px; }.field select { margin-left: auto; }.check { cursor: pointer; }.error { margin-top: 12px; padding: 10px; border: 1px solid #b95b5b; border-radius: 10px; color: var(--txt-1); }.error-code { display: block; margin-top: 4px; color: var(--txt-2); font-size: 11px; letter-spacing: 0.02em; }.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }.footer { justify-content: flex-end; }button, select { border: 1px solid var(--line); border-radius: 8px; padding: 7px 10px; color: var(--txt-1); background: var(--bg-2); cursor: pointer; }button:first-child { border-color: var(--accent); }
</style>
