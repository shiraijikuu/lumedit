<template>
  <div>
    <div class="panel-section">
      <div class="panel-title">{{ t('exportPanel.format') }}</div>
      <div class="segmented">
        <button
          v-for="f in formats"
          :key="f.v"
          :class="{ active: store.exportOptions.format === f.v }"
          @click="store.exportOptions.format = f.v"
        >
          {{ f.label }}
        </button>
      </div>
      <p v-if="is16" class="hint">{{ t('exportPanel.png16Hint') }}</p>
      <p v-else-if="isTiff" class="hint">{{ t('exportPanel.tiffHint') }}</p>
      <SliderRow
        v-if="store.exportOptions.format !== 'png' && !is16 && !isTiff"
        :label="t('exportPanel.quality')"
        :model-value="store.exportOptions.quality"
        :min="0.3"
        :max="1"
        :step="0.01"
        :decimals="2"
        style="margin-top: 12px"
        @update:model-value="store.exportOptions.quality = $event"
      />
    </div>

    <div class="panel-section" :class="{ disabled: is16 || isUpscaled }">
      <div class="panel-title">{{ t('exportPanel.outputSize') }}</div>
      <div class="segmented">
        <button
          v-for="s in scales"
          :key="s.v"
          :disabled="is16 || isUpscaled"
          :class="{ active: !isUpscaled && store.exportOptions.scale === s.v }"
          @click="setScale(s.v)"
        >
          {{ s.label }}
        </button>
      </div>
      <div class="segmented" style="margin-top: 8px">
        <button
          v-for="t2 in [1080, 2000]"
          :key="t2"
          :disabled="!longEdge || is16 || isUpscaled"
          :class="{ active: !isUpscaled && isLongEdgeActive(t2) }"
          @click="setLongEdge(t2)"
        >
          {{ t('exportPanel.longEdge', { v: t2 }) }}
        </button>
      </div>
      <p v-if="is16" class="hint">{{ t('exportPanel.png16FullRes') }}</p>
      <p v-else-if="isUpscaled" class="hint">{{ t('exportPanel.aiUpscaleActive') }}</p>
      <p v-else-if="longEdge && store.exportOptions.scale < 1" class="hint">
        {{ t('exportPanel.outPx', { w: Math.round(store.meta!.origWidth * store.exportOptions.scale), h: Math.round(store.meta!.origHeight * store.exportOptions.scale) }) }}
      </p>
    </div>

    <div v-if="canUse('super-res')" class="panel-section" :class="{ disabled: is16 }">
      <div class="panel-title">{{ t('exportPanel.aiUpscale') }}</div>
      <div class="segmented">
        <button
          v-for="u in [1, 2, 4]"
          :key="u"
          :disabled="is16"
          :class="{ active: store.exportOptions.upscale === u }"
          @click="setUpscale(u)"
        >
          {{ u === 1 ? t('exportPanel.aiOff') : `${u}×` }}
        </button>
      </div>
      <p class="hint">{{ t('exportPanel.aiUpscaleHint') }}</p>
    </div>

    <div class="panel-section">
      <div class="panel-title">{{ t('exportPanel.metadata') }}</div>
      <div class="opt-row">
        <span>{{ t('exportPanel.keepExif') }}</span>
        <ToggleSwitch
          :model-value="store.exportOptions.keepExif"
          @update:model-value="store.exportOptions.keepExif = $event"
        />
      </div>
      <div class="opt-row">
        <span>
          {{ t('exportPanel.stripGps') }}
          <i v-if="store.meta?.hasGps" class="gps-warn">{{ t('exportPanel.gpsInSrc') }}</i>
        </span>
        <ToggleSwitch
          :model-value="store.exportOptions.stripGps"
          @update:model-value="store.exportOptions.stripGps = $event"
        />
      </div>
      <p class="hint">{{ t('exportPanel.hint') }}</p>
      <div class="sidecar-row">
        <button class="ghost export-btn" :disabled="!store.hasImage" @click="store.exportParamsXmp()">
          {{ t('xmp.exportBtn') }}
        </button>
        <button class="ghost export-btn" :disabled="!store.hasImage" @click="store.importParamsXmp()">
          {{ t('xmp.importBtn') }}
        </button>
      </div>
      <p class="hint">{{ t('xmp.hint') }}</p>
    </div>

    <div class="panel-section">
      <div class="panel-title">{{ t('softProof.title') }}</div>
      <div class="opt-row">
        <span>{{ t('softProof.enable') }}</span>
        <ToggleSwitch
          :model-value="store.params.softProof.enabled"
          @update:model-value="setSoft({ enabled: $event })"
        />
      </div>
      <template v-if="store.params.softProof.enabled">
        <div class="segmented" style="margin-top: 8px">
          <button
            v-for="tp in proofTargets"
            :key="tp.v"
            :class="{ active: store.params.softProof.target === tp.v }"
            @click="setSoft({ target: tp.v })"
          >
            {{ tp.label }}
          </button>
        </div>
        <div class="opt-row" style="margin-top: 8px">
          <span>{{ t('softProof.gamutWarn') }}</span>
          <ToggleSwitch
            :model-value="store.params.softProof.gamutWarning"
            @update:model-value="setSoft({ gamutWarning: $event })"
          />
        </div>
        <p class="hint">{{ t('softProof.hint') }}</p>
      </template>
    </div>

    <div class="panel-section">
      <p v-if="estBytes != null" class="hint est-size">
        {{ t('exportPanel.estSize', { v: formatBytes(estBytes) }) }}
      </p>
      <p v-else-if="estimating" class="hint">{{ t('exportPanel.estimating') }}</p>
      <button class="primary export-btn" :disabled="!store.hasImage || store.exporting" @click="store.exportCurrent()">
        {{ store.exporting ? t('exportPanel.exporting') : t('exportPanel.exportBtn') }}
      </button>
      <div v-if="store.exporting && store.exportProgress" class="ai-export-progress">
        <div class="bar"><div class="fill" :style="{ width: progressPct + '%' }" /></div>
        <span class="prog-label">{{ progressLabel }}</span>
      </div>
      <button
        v-if="store.exporting && store.exportProgress"
        class="ghost export-btn"
        style="margin-top: 8px"
        @click="store.cancelExport()"
      >
        {{ t('common.cancel') }}
      </button>
      <button
        v-else
        class="ghost export-btn"
        style="margin-top: 8px"
        :disabled="!store.hasImage || store.exporting"
        @click="store.copyToClipboard()"
      >
        {{ t('exportPanel.clipboardBtn') }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import { canUse } from '@/tier';
import { cloneParams, SOFT_PROOF_TARGETS } from '@/types/EditParams';
import type { SoftProofTarget } from '@/types/EditParams';
import type { ExportFormat } from '@/core/export/exportWorker';
import { runExport } from '@/core/export/exporter';
import SliderRow from '../ui/SliderRow.vue';
import ToggleSwitch from '../ui/ToggleSwitch.vue';

const store = useEditorStore();
const isUpscaled = computed(() => store.exportOptions.upscale > 1);

const proofTargetLabels: Record<SoftProofTarget, string> = {
  srgb: 'sRGB',
  'adobe-rgb': 'Adobe RGB',
  'display-p3': 'Display P3',
  cmyk: 'CMYK',
};
const proofTargets = computed(() =>
  SOFT_PROOF_TARGETS.map((v) => ({ v, label: proofTargetLabels[v] }))
);
function setSoft(patch: Partial<{ enabled: boolean; target: SoftProofTarget; gamutWarning: boolean }>): void {
  store.setSoftProof(patch);
}

// 导出大小估算：按 480px 长边实跑一次同格式同质量的编码，再按面积外推。
// 比公式估算准（JPEG/PNG 的每像素字节数随分辨率变化不大），代价是一次几十毫秒的渲染。
const SAMPLE_LONG_EDGE = 480;
const estBytes = ref<number | null>(null);
const estimating = ref(false);
let estTimer: ReturnType<typeof setTimeout> | null = null;
let estToken = 0;

function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  return Math.max(1, Math.round(n / 1024)) + ' KB';
}

async function computeEstimate(): Promise<void> {
  const st = store;
  if (!st.hasImage || st.exporting || !st.sourceBuffer || !st.meta) {
    estBytes.value = null;
    estimating.value = false;
    return;
  }
  const token = ++estToken;
  estimating.value = true;
  try {
    const longEdge = Math.max(st.meta.origWidth, st.meta.origHeight) || 1;
    const sampleScale = Math.min(1, SAMPLE_LONG_EDGE / longEdge);
    const res = await runExport(
      {
        buffer: st.sourceBuffer.slice(0),
        meta: st.meta,
        params: cloneParams(st.params),
        lut: st.lutData,
        format: st.exportOptions.format as ExportFormat,
        quality: st.exportOptions.quality,
        keepExif: st.exportOptions.keepExif,
        stripGps: st.exportOptions.stripGps,
        scale: sampleScale,
      },
      { isCancelled: () => token !== estToken }
    );
    if (token !== estToken) return;
    if (!res.ok || !res.bytes || !res.width || !res.height) {
      estBytes.value = null;
      return;
    }
    const up = st.exportOptions.upscale > 1 ? st.exportOptions.upscale : 1;
    const outW = Math.max(1, Math.round(st.meta.origWidth * st.exportOptions.scale * up));
    const outH = Math.max(1, Math.round(st.meta.origHeight * st.exportOptions.scale * up));
    const areaRatio = (outW * outH) / Math.max(1, res.width * res.height);
    estBytes.value = Math.round(res.bytes.byteLength * areaRatio);
  } catch {
    if (token === estToken) estBytes.value = null;
  } finally {
    if (token === estToken) estimating.value = false;
  }
}

function scheduleEstimate(): void {
  if (estTimer) clearTimeout(estTimer);
  estTimer = setTimeout(() => {
    estTimer = null;
    void computeEstimate();
  }, 500);
}

watch(
  () => [
    store.hasImage,
    store.exportOptions.format,
    store.exportOptions.quality,
    store.exportOptions.scale,
    store.exportOptions.upscale,
    store.exportOptions.keepExif,
  ],
  scheduleEstimate,
  { immediate: true }
);
onUnmounted(() => {
  estToken++;
  if (estTimer) clearTimeout(estTimer);
});

function setUpscale(raw: number): void {
  const u = (raw === 2 || raw === 4 ? raw : 1) as 1 | 2 | 4;
  store.exportOptions.upscale = u;
  // 原生 AI 输出为 8bit，超分放大不与 16bit PNG 组合
  if (u > 1 && store.exportOptions.format === 'png16') store.exportOptions.format = 'png';
}
function setScale(v: number): void {
  store.exportOptions.scale = v;
  store.exportOptions.upscale = 1;
}

const progressPct = computed(() => {
  const p = store.exportProgress?.ratio;
  if (p == null || p < 0) return 12;
  return Math.round(Math.min(1, Math.max(0, p)) * 100);
});
const progressLabel = computed(() => {
  const f = store.exportProgress?.feature ?? '';
  const map: Record<string, string> = {
    'portrait-matting': t('ai.portrait'),
    denoise: t('ai.denoise'),
    'super-res': t('ai.superRes'),
    inpaint: t('ai.inpaint'),
    sharpen: t('ai.sharpen'),
  };
  return t('exportPanel.aiProcessing', { v: map[f] ?? f });
});
const formats = [
  { v: 'jpeg' as const, label: 'JPG' },
  { v: 'png' as const, label: 'PNG' },
  { v: 'png16' as const, label: 'PNG 16' },
  { v: 'webp' as const, label: 'WebP' },
  { v: 'tiff' as const, label: 'TIFF' },
];
const is16 = computed(() => store.exportOptions.format === 'png16');
// TIFF 为无损（zlib deflate），质量滑杆对它无意义
const isTiff = computed(() => store.exportOptions.format === 'tiff');
const scales = [
  { v: 1, label: '100%' },
  { v: 0.75, label: '75%' },
  { v: 0.5, label: '50%' },
];

// 长边快捷尺寸：按源图尺寸换算 scale（横向比较用 1080/2000 等）
const longEdge = computed(() => Math.max(store.meta?.origWidth ?? 0, store.meta?.origHeight ?? 0));
function setLongEdge(target: number): void {
  if (!longEdge.value) return;
  store.exportOptions.scale = Math.min(1, target / longEdge.value);
}
function isLongEdgeActive(target: number): boolean {
  if (!longEdge.value) return false;
  return Math.abs(store.exportOptions.scale * longEdge.value - target) < 1;
}
</script>

<style scoped>
.opt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 0;
  color: var(--txt-1);
  font-size: 12.5px;
}
.gps-warn {
  font-style: normal;
  color: var(--warn);
  font-size: 11px;
  margin-left: 6px;
}
.hint {
  margin-top: 8px;
  font-size: 11px;
  color: var(--txt-2);
  line-height: 1.5;
}
.export-btn {
  width: 100%;
  padding: 9px;
  font-size: 13px;
}
.panel-section.disabled {
  opacity: 0.55;
}
.ai-export-progress {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ai-export-progress .bar {
  height: 4px;
  border-radius: 2px;
  background: var(--separator, rgba(255, 255, 255, 0.12));
  overflow: hidden;
}
.ai-export-progress .fill {
  height: 100%;
  border-radius: 2px;
  background: var(--accent, #0a84ff);
  transition: width 0.2s ease;
}
.ai-export-progress .prog-label {
  font-size: 11px;
  color: var(--txt-2);
  text-align: center;
}
.sidecar-row {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}
.sidecar-row .export-btn {
  flex: 1;
  margin-top: 0;
}
</style>
