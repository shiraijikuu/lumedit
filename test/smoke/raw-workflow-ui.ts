import { createApp, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import Controls from '../../src/components/panels/RawHighBitDepthControls.vue';
import { useEditorStore } from '../../src/stores/editor';
import { t } from '../../src/i18n';

async function main() {
  const check = (v: unknown, text: string) => { if (!v) throw new Error(text); };
  let writes = 0, purged = 0, capacity = true;
  let progress: ((value: any) => void) | undefined;
  let resolveDecode: ((value: any) => void) | undefined;
  const usage = { enabled: false, quotaBytes: 2048 * 1048576, committedBytes: 0, stagingBytes: 0, entries: 0 };
  Object.assign(window, { api: {
    session: { save: async () => {} },
    rawCache: {
      select: async () => ({ token: 'native-offer', location: 'display-only selected location' }),
      configure: async (c: any) => { if (c.enabled) { writes++; if (capacity) throw new Error('RAW_CACHE_CAPACITY'); } return { ...usage, enabled: c.enabled }; },
      usage: async () => usage, purge: async () => { purged++; return { reclaimedBytes: 5242880 }; },
    },
    decodeRawHighBitDepth: async () => new Promise(resolve => { resolveDecode = resolve; }),
    cancelRawHighBitDepth: async () => true,
    onRawHighBitDepthProgress: (cb: typeof progress) => { progress = cb; return () => {}; },
  } });
  const pinia = createPinia(); setActivePinia(pinia); const store = useEditorStore();
  store.imagePath = '/authorized/raw.dng';
  store.meta = { sourceFormat: 'raw', origWidth: 1, origHeight: 1, values: {} } as any;
  const preview = await createImageBitmap(new ImageData(1, 1));
  store.previewBitmap = preview; store.params.adjust.exposure = 1.25;
  const app = createApp(Controls).use(pinia); app.mount(document.querySelector('#app')!);
  const click = async (id: string) => {
    const button = document.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement;
    check(button && !button.disabled, `enabled control: ${id}`); button.click();
    for (let i = 0; i < 8; i++) await nextTick();
  };
  check(!store.rawHigh.enabled && !writes, 'mount is opt-out and has no cache writes');
  await click('raw-high-enable');
  check(document.querySelector('[data-testid="raw-cache-confirmation"]'), 'actual confirmation rendered');
  check(!writes, 'selecting does not configure');
  await click('raw-cache-deny'); check(!store.rawHigh.setup && !writes, 'denial stays legacy');
  await click('raw-high-enable'); await click('raw-cache-confirm');
  check(store.rawHigh.status === 'fallback', 'capacity error has visible fallback');
  check(document.querySelector('[data-testid="raw-high-reason"]')?.textContent, 'failure remains visible');
  check(store.previewBitmap === preview && store.params.adjust.exposure === 1.25, 'failure preserves preview and edits');
  capacity = false;
  await click('raw-high-enable'); await click('raw-cache-confirm');
  check(store.rawHigh.status === 'preparing', 'decode preparing status is visible');
  progress?.({ jobId: store.rawHigh.jobId, phase: 'tile', ratio: 0.5 }); await nextTick();
  check(document.querySelector('progress')?.value === 0.5, 'actual progress element tracks current job');
  await click('raw-high-disable');
  resolveDecode?.({ ok: false, error: 'RAW_DECODE_CANCELLED' });
  for (let i = 0; i < 8; i++) await nextTick();
  check(!store.rawHigh.enabled && store.rawHigh.status === 'disabled', 'stop wins over pending decode');
  await click('raw-high-enable'); await click('raw-cache-confirm');
  resolveDecode?.({ ok: true, preview: { png: new ArrayBuffer(0), width: 1, height: 1 }, source: {
    state: 'ready', decode: {}, manifest: {
      version: 1, cacheEntryId: 'ready1', width: 1, height: 1, tileSize: 256,
      workingSpace: 'linear-rec2020-d65', pixelFormat: 'rgb16le',
      tiles: [{ id: 'tile1', x: 0, y: 0, width: 1, height: 1, byteLength: 6, sha256: 'a'.repeat(64) }],
    },
  } });
  for (let i = 0; i < 8; i++) await nextTick();
  for (const [mode, renderReason] of [
    ['rgba16f', 'float-ready'], ['tiled-rgba16f', 'texture-size-exceeded'],
    ['tiled-rgba16f', 'allocation-budget-exceeded'], ['tiled-rgba16f', 'memory-budget-exceeded'],
  ]) {
    store.reportRawRender(mode, renderReason); await nextTick();
    const explanation = document.querySelector('[data-testid="raw-high-reason"]')?.textContent ?? '';
    check(store.rawHigh.status === 'ready', `${mode} keeps a ready source`);
    check(!explanation.includes(t('raw.highFallback')), `${mode}/${renderReason} must not claim unavailable fallback`);
    check(explanation.includes(t(mode === 'tiled-rgba16f' ? 'raw.highAtlasHint' : 'raw.highStateReady')),
      `${mode}/${renderReason} shows successful status-specific explanation`);
  }
  store.reportRawRender('rgba8-fallback', 'float-extension-missing'); await nextTick();
  check(document.querySelector('[data-testid="raw-high-reason"]')?.textContent?.includes(t('raw.highFallback')),
    'actual compatibility rendering explains unavailable high-bit-depth preview');
  await click('raw-cache-purge');
  check(purged === 1 && document.querySelector('[data-testid="raw-cache-reclaimed"]')?.textContent?.includes('5.0 MiB'), 'purge displays actual reclaimed bytes');
  store.previewBitmap = null; store.imagePath = null; app.unmount(); preview.close();
  console.log('RAW_WORKFLOW_UI_PASS actual Vue controls, confirmation, denial, capacity, progress, stop, successful float/tiled status, fallback, purge');
}
main().then(() => { document.title = 'RAW_WORKFLOW_UI_PASS'; }).catch(e => { console.error(e.stack || e); document.title = 'RAW_WORKFLOW_UI_FAIL'; });
