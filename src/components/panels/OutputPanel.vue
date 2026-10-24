<template>
  <div class="color-panel">
    <p class="group-label">{{ t('output.toneOp') }}</p>
    <div class="chip-wrap">
      <span
        v-for="op in toneOps"
        :key="op.v"
        class="chip"
        :class="{ active: store.params.output.toneOp === op.v }"
        @click="set('toneOp', op.v)"
      >
        {{ t(op.label) }}
      </span>
    </div>

    <SliderRow
      :label="t('output.sceneExposure')"
      :model-value="store.params.output.exposure"
      :min="-3"
      :max="3"
      :step="0.01"
      :decimals="2"
      @update:model-value="store.params.output.exposure = $event"
      @scrub-start="store.mutate(() => {}, true)"
      @scrub-end="store.endScrub()"
      @reset="store.params.output.exposure = 0"
    />

    <p class="group-label">{{ t('output.gamut') }}</p>
    <div class="chip-wrap">
      <span
        v-for="g in gamuts"
        :key="g.v"
        class="chip"
        :class="{ active: store.params.output.gamut === g.v }"
        @click="set('gamut', g.v)"
      >
        {{ g.label }}
      </span>
    </div>

    <p class="group-label">{{ t('output.hdr') }}</p>
    <div class="chip-wrap">
      <span
        v-for="h in hdrModes"
        :key="h.v"
        class="chip"
        :class="{ active: store.params.output.hdr === h.v }"
        @click="set('hdr', h.v)"
      >
        {{ h.label }}
      </span>
    </div>
    <p class="group-label">{{ t('output.dither') }}</p>
    <div class="chip-wrap">
      <span
        class="chip"
        :class="{ active: !store.params.output.dither }"
        @click="setDither(false)"
      >
        {{ t('output.ditherOff') }}
      </span>
      <span
        class="chip"
        :class="{ active: store.params.output.dither }"
        @click="setDither(true)"
      >
        {{ t('output.ditherOn') }}
      </span>
    </div>
    <p class="hint">{{ t('output.hint') }}</p>
  </div>
</template>

<script setup lang="ts">
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import SliderRow from '../ui/SliderRow.vue';
import type { HdrMode, OutputGamut, ToneMapOperator } from '@/types/EditParams';

const store = useEditorStore();

const toneOps: Array<{ v: ToneMapOperator; label: string }> = [
  { v: 'none', label: 'output.opNone' },
  { v: 'aces', label: 'output.opAces' },
  { v: 'filmic', label: 'output.opFilmic' },
  { v: 'agx', label: 'output.opAgx' },
  { v: 'reinhard', label: 'output.opReinhard' },
];
const gamuts: Array<{ v: OutputGamut; label: string }> = [
  { v: 'srgb', label: 'sRGB' },
  { v: 'display-p3', label: 'P3' },
  { v: 'adobe-rgb', label: 'Adobe' },
  { v: 'rec2020', label: 'Rec2020' },
];
const hdrModes: Array<{ v: HdrMode; label: string }> = [
  { v: 'off', label: 'SDR' },
  { v: 'pq', label: 'PQ' },
  { v: 'hlg', label: 'HLG' },
];

function set<K extends 'toneOp' | 'gamut' | 'hdr'>(key: K, v: string): void {
  store.mutate((p) => {
    (p.output[key] as string) = v;
  });
}

function setDither(v: boolean): void {
  store.mutate((p) => {
    p.output.dither = v;
  });
}
</script>

<style scoped>
.color-panel {
  padding: 14px 16px 4px;
}
.group-label {
  margin: 12px 0 6px;
  font-size: 11px;
  font-weight: 600;
  color: var(--txt-2);
  letter-spacing: 0.5px;
}
.group-label:first-child {
  margin-top: 0;
}
.hint {
  margin-top: 12px;
  font-size: 10.5px;
  color: var(--txt-2);
  line-height: 1.5;
}
</style>
