<template>
  <div class="raw-panel">
    <template v-if="isRaw">
      <RawHighBitDepthControls />
      <button v-if="store.params.rawDevelopment" type="button" class="redevelop-btn" @click="store.openCurrentRawDevelopment()">
        {{ t('raw.redevelop') }}
      </button>
      <div class="mode-card" :class="{ full: demosaiced }">
        <div class="mode-top">
          <span class="mode-dot"></span>
          <span class="mode-name">{{ demosaiced ? t('raw.modeFull') : t('raw.modeEmbedded') }}</span>
        </div>
        <p class="mode-desc">{{ demosaiced ? t('raw.modeFullDesc') : t('raw.modeEmbeddedDesc') }}</p>

        <template v-if="!demosaiced">
          <div v-if="!busy" class="quality-seg">
            <button class="q-btn" :class="{ on: quality === 'fast' }" @click="quality = 'fast'">
              <span class="q-title">{{ t('raw.fast') }}</span>
              <span class="q-sub">PPG</span>
            </button>
            <button class="q-btn" :class="{ on: quality === 'high' }" @click="quality = 'high'">
              <span class="q-title">{{ t('raw.high') }}</span>
              <span class="q-sub">AHD</span>
            </button>
          </div>

          <button class="upgrade-btn" :disabled="busy" @click="upgrade">
            {{ busy ? t('raw.upgrading') : t('raw.upgrade') }}
          </button>

          <div v-if="busy" class="prog-wrap">
            <div class="prog-bar">
              <div class="prog-fill" :style="{ width: Math.round(progress * 100) + '%' }"></div>
            </div>
            <span class="prog-pct">{{ Math.round(progress * 100) }}%</span>
            <span class="prog-phase">{{ phaseText }}</span>
          </div>

          <!-- 失败原因常驻：以前只有一个一闪而过的 toast，用户看到的就是「点了没反应」 -->
          <div v-if="rawError" class="raw-fail">
            <span class="rf-title">{{ t('raw.failTitle') }}</span>
            <span class="rf-msg">{{ rawError }}</span>
            <span class="rf-hint">{{ t('raw.failRetry') }}</span>
          </div>
        </template>
      </div>

      <div class="auto-row">
        <span class="auto-label">{{ t('raw.autoLoad') }}</span>
        <ToggleSwitch :model-value="store.autoRawFull" @update:modelValue="store.setAutoRawFull" />
      </div>
      <p class="hint">{{ t('raw.autoLoadHint') }}</p>

      <CollapseSection default-open>
        <template #title>{{ t('raw.info') }}</template>
        <div class="info-list">
          <InfoRow v-if="meta?.make || meta?.model" :label="t('raw.camera')" :value="meta?.cameraText ?? `${meta?.make ?? ''} ${meta?.model ?? ''}`" />
          <InfoRow v-if="meta?.lens" :label="t('raw.lens')" :value="meta.lens" />
          <InfoRow :label="t('raw.size')" :value="`${meta?.origWidth} × ${meta?.origHeight}`" />
          <InfoRow v-if="meta?.values.iso" :label="t('raw.iso')" :value="meta.values.iso" />
          <InfoRow v-if="meta?.values.aperture" :label="t('raw.aperture')" :value="meta.values.aperture" />
          <InfoRow v-if="meta?.values.shutter" :label="t('raw.shutter')" :value="meta.values.shutter" />
          <InfoRow v-if="meta?.values.focal" :label="t('raw.focal')" :value="meta.values.focal" />
          <InfoRow v-if="meta?.values.date" :label="t('raw.date')" :value="`${meta.values.date} ${meta.values.time}`" />
        </div>
      </CollapseSection>
      <p class="hint">{{ t('raw.hint') }}</p>
    </template>

    <div v-else class="not-raw">
      <span class="nr-icon">RAW</span>
      <p>{{ t('raw.notRaw') }}</p>
    </div>

    <!-- 影调：参数化曲线 + 一键转档（对任何图都可用，不只是 RAW） -->
    <div class="tone-card">
      <div class="tone-top">
        <span class="tone-title">{{ t('raw.toneTitle') }}</span>
        <button class="convert-btn" :disabled="store.autoEnhancing" @click="convert">
          {{ store.autoEnhancing ? t('raw.converting') : t('raw.convert') }}
        </button>
      </div>
      <p class="hint">{{ t('raw.convertHint') }}</p>

      <div class="tone-row">
        <span class="auto-label">{{ t('raw.toneEnable') }}</span>
        <ToggleSwitch :model-value="tone.enabled" @update:model-value="setEnabled" />
      </div>

      <SliderRow
        :label="t('raw.toneHighlights')"
        :model-value="tone.highlights"
        :min="-100" :max="100" :step="1" :decimals="0"
        @update:model-value="set((c) => (c.highlights = $event))"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="set((c) => (c.highlights = 0))"
      />
      <SliderRow
        :label="t('raw.toneLights')"
        :model-value="tone.lights"
        :min="-100" :max="100" :step="1" :decimals="0"
        @update:model-value="set((c) => (c.lights = $event))"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="set((c) => (c.lights = 0))"
      />
      <SliderRow
        :label="t('raw.toneDarks')"
        :model-value="tone.darks"
        :min="-100" :max="100" :step="1" :decimals="0"
        @update:model-value="set((c) => (c.darks = $event))"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="set((c) => (c.darks = 0))"
      />
      <SliderRow
        :label="t('raw.toneShadows')"
        :model-value="tone.shadows"
        :min="-100" :max="100" :step="1" :decimals="0"
        @update:model-value="set((c) => (c.shadows = $event))"
        @scrub-start="store.mutate(() => {}, true)"
        @scrub-end="store.endScrub()"
        @reset="set((c) => (c.shadows = 0))"
      />

      <CollapseSection>
        <template #title>{{ t('raw.toneSplit') }}</template>
        <SliderRow
          :label="t('raw.toneSplit1')"
          :model-value="tone.split1"
          :min="0.05" :max="0.9" :step="0.01" :decimals="2"
          @update:model-value="set((c) => (c.split1 = Math.min($event, c.split2 - 0.05)))"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="set((c) => (c.split1 = 0.25))"
        />
        <SliderRow
          :label="t('raw.toneSplit2')"
          :model-value="tone.split2"
          :min="0.1" :max="0.9" :step="0.01" :decimals="2"
          @update:model-value="setSplit2"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="set((c) => (c.split2 = 0.5))"
        />
        <SliderRow
          :label="t('raw.toneSplit3')"
          :model-value="tone.split3"
          :min="0.15" :max="0.95" :step="0.01" :decimals="2"
          @update:model-value="set((c) => (c.split3 = Math.max($event, c.split2 + 0.05)))"
          @scrub-start="store.mutate(() => {}, true)"
          @scrub-end="store.endScrub()"
          @reset="set((c) => (c.split3 = 0.75))"
        />
      </CollapseSection>

      <div class="tone-foot">
        <button type="button" class="ghost mini" @click="store.resetToneCurve()">
          {{ t('raw.toneReset') }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import CollapseSection from '../ui/CollapseSection.vue';
import InfoRow from '../ui/InfoRow.vue';
import SliderRow from '../ui/SliderRow.vue';
import ToggleSwitch from '../ui/ToggleSwitch.vue';
import RawHighBitDepthControls from './RawHighBitDepthControls.vue';
import type { ToneCurveParams } from '@/types/EditParams';

const store = useEditorStore();
const meta = computed(() => store.meta);
const isRaw = computed(() => store.meta?.sourceFormat === 'raw');
const demosaiced = computed(() => store.meta?.rawDemosaiced === true);
const busy = computed(() => store.rawBusy);
const progress = computed(() => store.rawProgress);
const rawError = computed(() => store.rawError);
/** 进度条旁的阶段名：让「在跑但慢」和「根本没跑」一眼可分 */
const phaseText = computed(() => {
  const p = store.rawPhase;
  if (!p) return '';
  return t(`raw.phase${p.charAt(0).toUpperCase()}${p.slice(1)}`);
});
const quality = ref<'fast' | 'high'>('fast');
const tone = computed(() => store.params.toneCurve);

/** 分区边界最小间隔：与 normalizeToneCurve 的 TONE_SPLIT_GAP 保持一致 */
const GAP = 0.05;

function set(fn: (c: ToneCurveParams) => void): void {
  store.mutateToneCurve(fn);
}
function setEnabled(v: boolean): void {
  store.mutateToneCurve((c) => {
    c.enabled = v;
  });
}
/** 中间边界两侧都要留间隔，故比两端多夹一次 */
function setSplit2(v: number): void {
  store.mutateToneCurve((c) => {
    c.split2 = Math.min(Math.max(v, c.split1 + GAP), c.split3 - GAP);
  });
}

async function convert(): Promise<void> {
  await store.applyRawToneConvert();
}

async function upgrade(): Promise<void> {
  await store.upgradeRawToFull(quality.value);
}
</script>

<style scoped>
.raw-panel {
  padding: 14px 16px 4px;
}
.redevelop-btn {
  width: 100%;
  margin-bottom: 12px;
  padding: 9px;
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  background: var(--bg-2);
  color: var(--txt-1);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.redevelop-btn:hover { border-color: var(--accent); }
.mode-card {
  border: 1px solid var(--border);
  background: var(--panel-2);
  border-radius: 14px;
  padding: 14px;
  margin-bottom: 12px;
}
.mode-card.full {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
}
.mode-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.mode-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 8px color-mix(in srgb, var(--accent) 70%, transparent);
}
.mode-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--txt-1);
}
.mode-desc {
  margin: 8px 0 12px;
  font-size: 11px;
  line-height: 1.55;
  color: var(--txt-2);
}
.quality-seg {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
}
.q-btn {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 8px 4px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--panel-1);
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.q-btn.on {
  border-color: color-mix(in srgb, var(--accent) 70%, var(--border));
  background: color-mix(in srgb, var(--accent) 14%, var(--panel-1));
}
.q-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--txt-1);
}
.q-sub {
  font-size: 9.5px;
  letter-spacing: 0.5px;
  color: var(--txt-2);
}
.upgrade-btn {
  width: 100%;
  padding: 9px;
  border: none;
  border-radius: 10px;
  background: var(--accent);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.upgrade-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.prog-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}
.prog-bar {
  flex: 1;
  height: 5px;
  border-radius: 3px;
  background: var(--panel-1);
  overflow: hidden;
}
.prog-fill {
  height: 100%;
  border-radius: 3px;
  background: var(--accent);
  transition: width 0.12s ease;
}
.prog-pct {
  font-size: 11px;
  font-weight: 600;
  color: var(--txt-2);
  min-width: 34px;
  text-align: right;
}
.prog-phase {
  font-size: 11px;
  color: var(--txt-2);
  min-width: 52px;
}
.raw-fail {
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, #ff5a5a 55%, var(--border));
  background: color-mix(in srgb, #ff5a5a 10%, var(--panel-1));
  border-radius: 9px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.rf-title {
  font-size: 11.5px;
  font-weight: 600;
  color: #ff8080;
}
.rf-msg {
  font-size: 11px;
  line-height: 1.45;
  color: var(--txt-1);
  word-break: break-word;
}
.rf-hint {
  font-size: 10.5px;
  line-height: 1.45;
  color: var(--txt-2);
}
.info-list {
  display: flex;
  flex-direction: column;
}
.auto-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 0 2px 6px;
}
.auto-label {
  font-size: 11.5px;
  color: var(--txt-1);
}
.hint {
  margin-top: 10px;
  font-size: 10.5px;
  color: var(--txt-2);
  line-height: 1.5;
}
.tone-card {
  border: 1px solid var(--border);
  background: var(--panel-2);
  border-radius: 14px;
  padding: 12px 14px 6px;
  margin-bottom: 12px;
}
.tone-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.tone-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--txt-1);
}
.convert-btn {
  padding: 7px 12px;
  border: none;
  border-radius: 9px;
  background: var(--accent);
  color: #fff;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.convert-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.tone-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 10px 2px 4px;
}
.tone-foot {
  display: flex;
  justify-content: flex-end;
  margin: 4px 0 2px;
}
.not-raw {
  margin-top: 40px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  color: var(--txt-2);
}
.nr-icon {
  font-size: 11px;
  letter-spacing: 1px;
  font-weight: 700;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--txt-2);
}
.not-raw p {
  font-size: 11.5px;
  text-align: center;
  line-height: 1.5;
  max-width: 200px;
}
</style>
