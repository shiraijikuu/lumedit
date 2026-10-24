<template>
  <div class="ai">
    <!-- AI 一键优化（多风格模板，纯本地算法，瞬时；切换模板只占一个撤销步） -->
    <div class="panel-section hero">
      <div class="hero-head">
        <span class="hero-badge">✦</span>
        <div class="hero-title">
          <strong>{{ t('ai.oneTap') }}</strong>
          <small>{{ t('ai.oneTapHint') }}</small>
        </div>
      </div>
      <div class="tpl-grid">
        <button
          v-for="tpl in ed.aiEnhanceTemplates"
          :key="tpl.id"
          type="button"
          class="tpl-chip"
          :class="{ on: ed.autoEnhanceApplied && ed.aiEnhanceTemplate === tpl.id }"
          :disabled="!ed.hasImage || ed.autoEnhancing"
          @click="ed.applyAiEnhance(tpl.id)"
        >
          <span class="tpl-ico">{{ tpl.icon }}</span>
          <span class="tpl-name">{{ t(`ai.tpl.${tpl.id}`) }}</span>
        </button>
      </div>

      <!-- 自然语言风格已抽为独立 PromptStylePanel（调整 tab 顶部，basic/ai 两档可用） -->

      <template v-if="ed.autoEnhanceApplied">
        <SliderRow
          class="one-tap-strength"
          :label="t('ai.oneTapStrength')"
          :model-value="ed.autoEnhanceStrength"
          :min="0"
          :max="1.5"
          :step="0.05"
          :decimals="2"
          @update:model-value="ed.setAutoEnhanceStrength($event)"
          @reset="ed.setAutoEnhanceStrength(1)"
        />
        <button type="button" class="ghost-btn slim" @click="ed.resetAutoEnhance()">
          {{ t('ai.oneTapRemove') }}
        </button>
      </template>
    </div>

    <!-- 后端状态 -->
    <div class="panel-section">
      <div class="panel-title">{{ t('ai.title') }}</div>
      <div class="backend-row">
        <span class="backend-dot" :class="ai.nativeReady ? 'gpu' : ai.nativeReady === false ? 'cpu' : 'idle'" />
        <span class="backend-text">{{ backendLabel }}</span>
      </div>
      <p class="local-badge">🔒 {{ t('ai.localOnly') }}</p>
    </div>

    <!-- 运行中进度已移到全局底部弹出条（AiProgressBar），切换面板也可见 -->

    <!-- 智能蒙版 -->
    <div class="panel-section">
      <div class="ai-card">
        <div class="ai-card-head">
          <span class="ai-name">{{ t('ai.feature.masking.name') }}</span>
          <span class="ai-kind mask">{{ t('ai.kind.mask') }}</span>
        </div>
        <p class="ai-summary">{{ t('ai.feature.masking.summary') }}</p>
        <button type="button" class="primary ai-btn block" :disabled="ai.busy || !ed.hasImage" @click="ai.startMasking()">
          {{ ai.mode === 'masking' ? t('ai.maskInProgress') : t('ai.startMasking') }}
        </button>
      </div>
    </div>

    <!-- 蒙版点选 / 笔刷会话 -->
    <div class="panel-section ai-session" v-if="ai.mode === 'masking'">
      <div class="panel-title">{{ t('ai.maskSessionTitle') }}</div>
      <p class="hint">{{ t('ai.howToMask') }}</p>
      <div class="seg">
        <button type="button" :class="{ on: ai.maskTool === 'point' }" @click="ai.setMaskTool('point')">
          {{ t('ai.toolPoint') }}
        </button>
        <button type="button" :class="{ on: ai.maskTool === 'keep' }" @click="ai.setMaskTool('keep')">
          {{ t('ai.toolKeep') }}
        </button>
        <button type="button" :class="{ on: ai.maskTool === 'drop' }" @click="ai.setMaskTool('drop')">
          {{ t('ai.toolDrop') }}
        </button>
      </div>
      <div class="seg" v-if="ai.maskTool === 'point'">
        <button type="button" :class="{ on: ai.pointLabel === 1 }" @click="ai.setPointLabel(1)">
          {{ t('ai.foreground') }}
        </button>
        <button type="button" :class="{ on: ai.pointLabel === 0 }" @click="ai.setPointLabel(0)">
          {{ t('ai.background') }}
        </button>
      </div>
      <SliderRow
        v-else
        :label="t('gradation.brushSize')"
        :model-value="ai.brushRadius"
        :min="0.02"
        :max="0.25"
        :step="0.005"
        :decimals="3"
        @update:model-value="(v) => (ai.brushRadius = v)"
      />
      <div class="btn-row">
        <button type="button" class="ghost-btn" :disabled="!ai.points.length" @click="ai.undoPoint()">
          {{ t('ai.undoPoint') }}
        </button>
        <button type="button" class="ghost-btn" :disabled="!ai.points.length && !ai.brushStrokes.length" @click="ai.clearPoints()">
          {{ t('ai.clearPoints') }}
        </button>
      </div>
      <div class="btn-row" v-if="ai.maskTool !== 'point'">
        <button type="button" class="ghost-btn" :disabled="!ai.brushStrokes.length" @click="ai.undoBrush()">
          {{ t('ai.undoBrush') }}
        </button>
        <button type="button" class="ghost-btn" :disabled="!ai.brushStrokes.length" @click="ai.clearBrush()">
          {{ t('ai.clearBrush') }}
        </button>
      </div>
      <!-- 选区调整：分割当下即在主画布实时预览（不压栈），应用后成为正式局部蒙版层 -->
      <div class="session-adj" v-if="ai.previewMask">
        <p class="group-label">{{ t('ai.maskAdjust') }}</p>
        <SliderRow
          :label="t('adjust.exposure')"
          :model-value="ai.sessionAdj.exposure"
          :min="-2"
          :max="2"
          :step="0.02"
          :decimals="2"
          @update:model-value="(v) => ai.setSessionAdj({ exposure: v })"
          @reset="ai.setSessionAdj({ exposure: 0 })"
        />
        <SliderRow
          :label="t('adjust.temperature')"
          :model-value="ai.sessionAdj.temperature"
          :min="-1"
          :max="1"
          :step="0.02"
          :decimals="2"
          @update:model-value="(v) => ai.setSessionAdj({ temperature: v })"
          @reset="ai.setSessionAdj({ temperature: 0 })"
        />
        <SliderRow
          :label="t('adjust.tint')"
          :model-value="ai.sessionAdj.tint"
          :min="-1"
          :max="1"
          :step="0.02"
          :decimals="2"
          @update:model-value="(v) => ai.setSessionAdj({ tint: v })"
          @reset="ai.setSessionAdj({ tint: 0 })"
        />
      </div>
      <div class="btn-row">
        <button type="button" class="primary ai-btn grow" :disabled="!ai.previewMask || ai.busy" @click="ai.applyAsGradation()">
          {{ t('ai.applyAsMask') }}
        </button>
        <button type="button" class="ghost-btn" @click="ai.exit()">{{ t('ai.cancel') }}</button>
      </div>
    </div>

    <!-- 人像抠图 -->
    <div class="panel-section">
      <div class="ai-card">
        <div class="ai-card-head">
          <span class="ai-name">{{ t('ai.feature.portraitMatting.name') }}</span>
          <span class="ai-kind pixel">{{ t('ai.kind.pixel') }}</span>
        </div>
        <p class="ai-summary">{{ t('ai.feature.portraitMatting.summary') }}</p>
        <div class="switch-row">
          <span>{{ t('ai.portraitBlur') }}</span>
          <ToggleSwitch
            :model-value="ai.isFeatureOn('portrait-matting')"
            :disabled="ai.busy || !ed.hasImage"
            @update:model-value="(on) => ai.togglePixel('portrait-matting', on)"
          />
        </div>
        <SliderRow
          v-if="ai.isFeatureOn('portrait-matting')"
          :label="t('ai.strength')"
          :model-value="ai.featureStrength('portrait-matting', 0.9)"
          :min="0"
          :max="1"
          :step="0.01"
          :decimals="2"
          @update:model-value="strengthMove('portrait-matting', $event)"
          @scrub-start="strengthStart('portrait-matting', 0.9)"
          @scrub-end="ai.commitStrength()"
          @reset="strengthReset('portrait-matting', 0.9)"
        />
        <p class="card-label">{{ t('ai.exportPortrait') }}</p>
        <div class="btn-row three">
          <button type="button" class="ghost-btn" :disabled="ai.busy || !ed.hasImage" @click="ai.exportPortrait('transparent')">
            {{ t('ai.bgTransparent') }}
          </button>
          <button type="button" class="ghost-btn" :disabled="ai.busy || !ed.hasImage" @click="ai.exportPortrait('white')">
            {{ t('ai.bgWhite') }}
          </button>
          <button type="button" class="ghost-btn" :disabled="ai.busy || !ed.hasImage" @click="ai.exportPortrait('black')">
            {{ t('ai.bgBlack') }}
          </button>
        </div>
      </div>
    </div>

    <!-- AI 降噪 -->
    <div class="panel-section">
      <div class="ai-card">
        <div class="ai-card-head">
          <span class="ai-name">{{ t('ai.feature.denoise.name') }}</span>
          <span class="ai-kind pixel">{{ t('ai.kind.pixel') }}</span>
          <ToggleSwitch
            class="head-switch"
            :model-value="ai.isFeatureOn('denoise')"
            :disabled="ai.busy || !ed.hasImage"
            @update:model-value="(on) => ai.togglePixel('denoise', on)"
          />
        </div>
        <p class="ai-summary">{{ t('ai.feature.denoise.summary') }}</p>
        <SliderRow
          v-if="ai.isFeatureOn('denoise')"
          :label="t('ai.strength')"
          :model-value="ai.featureStrength('denoise', 0.8)"
          :min="0"
          :max="1"
          :step="0.01"
          :decimals="2"
          @update:model-value="strengthMove('denoise', $event)"
          @scrub-start="strengthStart('denoise', 0.8)"
          @scrub-end="ai.commitStrength()"
          @reset="strengthReset('denoise', 0.8)"
        />
      </div>
    </div>

    <!-- AI 锐化 -->
    <div class="panel-section">
      <div class="ai-card">
        <div class="ai-card-head">
          <span class="ai-name">{{ t('ai.feature.sharpen.name') }}</span>
          <span class="ai-kind pixel">{{ t('ai.kind.pixel') }}</span>
          <ToggleSwitch
            class="head-switch"
            :model-value="ai.isFeatureOn('sharpen')"
            :disabled="ai.busy || !ed.hasImage"
            @update:model-value="(on) => ai.togglePixel('sharpen', on)"
          />
        </div>
        <p class="ai-summary">{{ t('ai.feature.sharpen.summary') }}</p>
        <SliderRow
          v-if="ai.isFeatureOn('sharpen')"
          :label="t('ai.strength')"
          :model-value="ai.featureStrength('sharpen', 0.8)"
          :min="0"
          :max="1"
          :step="0.01"
          :decimals="2"
          @update:model-value="strengthMove('sharpen', $event)"
          @scrub-start="strengthStart('sharpen', 0.8)"
          @scrub-end="ai.commitStrength()"
          @reset="strengthReset('sharpen', 0.8)"
        />
      </div>
    </div>

    <!-- AI 超分 -->
    <div class="panel-section">
      <div class="ai-card">
        <div class="ai-card-head">
          <span class="ai-name">{{ t('ai.feature.superRes.name') }}</span>
          <span class="ai-kind pixel">{{ t('ai.kind.pixel') }}</span>
          <ToggleSwitch
            class="head-switch"
            :model-value="ai.isFeatureOn('super-res')"
            :disabled="ai.busy || !ed.hasImage"
            @update:model-value="(on) => ai.togglePixel('super-res', on)"
          />
        </div>
        <p class="ai-summary">{{ t('ai.feature.superRes.summary') }}</p>
        <SliderRow
          v-if="ai.isFeatureOn('super-res')"
          :label="t('ai.strength')"
          :model-value="ai.featureStrength('super-res', 0.8)"
          :min="0"
          :max="1"
          :step="0.01"
          :decimals="2"
          @update:model-value="strengthMove('super-res', $event)"
          @scrub-start="strengthStart('super-res', 0.8)"
          @scrub-end="ai.commitStrength()"
          @reset="strengthReset('super-res', 0.8)"
        />
        <p class="hint">{{ t('ai.superResHint') }}</p>
      </div>
    </div>

    <!-- 生成式移除 -->
    <div class="panel-section">
      <div class="ai-card">
        <div class="ai-card-head">
          <span class="ai-name">{{ t('ai.feature.inpaint.name') }}</span>
          <span class="ai-kind pixel">{{ t('ai.kind.pixel') }}</span>
        </div>
        <p class="ai-summary">{{ t('ai.feature.inpaint.summary') }}</p>
        <button type="button" class="primary ai-btn block" :disabled="ai.busy || !ed.hasImage" @click="ai.startInpaint()">
          {{ ai.mode === 'inpaint' ? t('ai.inpaintInProgress') : t('ai.startInpaint') }}
        </button>
      </div>
    </div>

    <!-- 移除涂抹会话 -->
    <div class="panel-section ai-session" v-if="ai.mode === 'inpaint'">
      <div class="panel-title">{{ t('ai.inpaintSessionTitle') }}</div>
      <p class="hint">{{ t('ai.howToInpaint') }}</p>
      <div class="seg">
        <button type="button" :class="{ on: ai.inpaintTool === 1 }" @click="ai.setInpaintTool(1)">
          {{ t('ai.brushPaint') }}
        </button>
        <button type="button" :class="{ on: ai.inpaintTool === 0 }" @click="ai.setInpaintTool(0)">
          {{ t('ai.brushErase') }}
        </button>
      </div>
      <SliderRow
        :label="t('ai.strength')"
        :model-value="inpaintStrength"
        :min="0"
        :max="1"
        :step="0.01"
        :decimals="2"
        @update:model-value="(v) => (inpaintStrength = v)"
      />
      <div class="btn-row">
        <button type="button" class="ghost-btn" :disabled="!ai.inpaintStrokes.length" @click="ai.inpaintUndo()">
          {{ t('ai.undoPoint') }}
        </button>
        <button type="button" class="ghost-btn" :disabled="!ai.inpaintStrokes.length" @click="ai.inpaintClear()">
          {{ t('ai.clearPoints') }}
        </button>
      </div>
      <div class="btn-row">
        <button type="button" class="primary ai-btn grow" :disabled="ai.busy" @click="ai.applyInpaint(inpaintStrength)">
          {{ t('ai.applyRemove') }}
        </button>
        <button type="button" class="ghost-btn" @click="ai.exit()">{{ t('ai.cancel') }}</button>
      </div>
    </div>

    <!-- 底部操作 -->
    <div class="panel-section footer-actions">
      <button type="button" class="ghost-btn" :disabled="ai.busy" @click="ai.clearAllPixel()">{{ t('ai.clearAll') }}</button>
      <button type="button" class="ghost-btn" @click="goStorage">{{ t('ai.storage') }}</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { t } from '@/i18n';
import { useAiEditStore } from '@/stores/aiEdit';
import { useEditorStore } from '@/stores/editor';
import SliderRow from '../ui/SliderRow.vue';
import ToggleSwitch from '../ui/ToggleSwitch.vue';

type StrengthFeature = 'denoise' | 'sharpen' | 'super-res' | 'portrait-matting';

const ai = useAiEditStore();
const ed = useEditorStore();
const inpaintStrength = ref(1);

const backendLabel = computed(() => {
  if (ai.nativeReady === null) return t('ai.backendDetecting');
  return ai.nativeReady ? t('ai.nativeReady') : t('ai.nativeUnavailable');
});

function strengthStart(f: StrengthFeature, def: number): void {
  ai.scrubStrength(f, ai.featureStrength(f, def), true);
}
function strengthMove(f: StrengthFeature, v: number): void {
  ai.scrubStrength(f, v, true);
  ai.scheduleStrengthRerun();
}
function strengthReset(f: StrengthFeature, def: number): void {
  ai.scrubStrength(f, def, true);
  ai.commitStrength();
}

function goStorage(): void {
  window.dispatchEvent(new CustomEvent('lumedit:tab', { detail: 'plugins' }));
}
</script>

<style scoped>
.ai {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.panel-section {
  margin: 0;
}
.panel-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--txt-0);
}
.hint {
  font-size: 11px;
  line-height: 1.5;
  color: var(--txt-2);
  margin: 6px 0;
}
/* 一键优化大卡 */
.hero {
  border-radius: 16px;
  padding: 14px;
  background: linear-gradient(135deg, rgba(10, 132, 255, 0.16), rgba(191, 90, 242, 0.14));
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.hero-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.hero-badge {
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  color: #fff;
  background: linear-gradient(135deg, #0a84ff, #5e5ce6);
  box-shadow: 0 4px 12px rgba(10, 132, 255, 0.32);
}
.hero-title {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.hero-title strong {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--txt-0);
  white-space: nowrap;
}
.hero-title small {
  font-size: 10.5px;
  line-height: 1.35;
  color: var(--txt-2);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.tpl-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px;
}
.tpl-chip {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  padding: 8px 10px;
  border-radius: 11px;
  border: 1px solid rgba(120, 128, 128, 0.24);
  background: var(--panel-card, rgba(120, 120, 128, 0.1));
  color: var(--txt-0);
  cursor: pointer;
  transition: transform 0.12s ease, border-color 0.12s ease, background 0.12s ease;
}
.tpl-chip:hover {
  transform: translateY(-1px);
  border-color: rgba(10, 132, 255, 0.5);
}
.tpl-chip:active {
  transform: translateY(0) scale(0.97);
}
.tpl-chip.on {
  border-color: #0a84ff;
  background: linear-gradient(135deg, rgba(10, 132, 255, 0.22), rgba(94, 92, 230, 0.2));
  box-shadow: inset 0 0 0 1px rgba(10, 132, 255, 0.35);
}
.tpl-chip:disabled {
  opacity: 0.5;
  cursor: default;
  transform: none;
}
.tpl-ico {
  flex: none;
  font-size: 15px;
  line-height: 1;
}
.tpl-name {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.one-tap-strength {
  margin-top: 2px;
}
.group-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--txt-2);
  margin: 8px 0 2px;
}
.session-adj {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 4px;
  padding-top: 6px;
  border-top: 1px solid rgba(120, 128, 128, 0.18);
}
/* 后端 */
.backend-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0 4px;
}
.backend-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex: none;
}
.backend-dot.gpu {
  background: #34c759;
  box-shadow: 0 0 6px rgba(52, 199, 89, 0.6);
}
.backend-dot.cpu {
  background: #ff9f0a;
}
.backend-dot.idle {
  background: rgba(120, 128, 128, 0.5);
}
.backend-text {
  font-size: 12.5px;
  font-weight: 600;
}
.local-badge {
  font-size: 11px;
  opacity: 0.62;
  margin: 2px 0 0;
}
/* 运行进度改由全局底部弹出条 AiProgressBar 呈现 */
/* 卡片 */
.ai-card {
  border-radius: 14px;
  padding: 12px 14px;
  background: var(--panel-card, rgba(120, 120, 128, 0.12));
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ai-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ai-name {
  font-size: 14px;
  font-weight: 650;
  flex: 1;
}
.head-switch {
  flex: none;
}
.ai-kind {
  font-size: 10px;
  padding: 2px 8px;
  border-radius: 999px;
  font-weight: 600;
  flex: none;
}
.ai-kind.mask {
  background: rgba(10, 132, 255, 0.18);
  color: #0a84ff;
}
.ai-kind.pixel {
  background: rgba(191, 90, 242, 0.18);
  color: #bf5af2;
}
.ai-summary {
  font-size: 11.5px;
  line-height: 1.5;
  opacity: 0.7;
  margin: 2px 0 6px;
}
.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
  margin: 4px 0;
}
.card-label {
  font-size: 11.5px;
  color: var(--txt-1);
  margin: 8px 0 2px;
}
.ai-btn {
  flex: none;
  padding: 8px 16px;
  font-size: 13px;
  border-radius: 10px;
}
.ai-btn.block {
  width: 100%;
  margin-top: 6px;
}
.ai-btn.grow,
.ghost-btn.grow {
  flex: 1;
}
/* 会话 */
.ai-session {
  border-radius: 14px;
  background: var(--panel-card, rgba(120, 120, 128, 0.12));
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.seg {
  display: flex;
  gap: 6px;
  margin: 8px 0;
}
.seg button {
  flex: 1;
  padding: 7px;
  border-radius: 9px;
  border: 1px solid rgba(120, 128, 128, 0.28);
  background: transparent;
  font-size: 12.5px;
  cursor: pointer;
  color: var(--txt-0);
}
.seg button.on {
  background: #0a84ff;
  border-color: #0a84ff;
  color: #fff;
}
.btn-row {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}
.btn-row.three .ghost-btn {
  font-size: 12px;
  padding: 8px 4px;
}
.btn-row .ghost-btn {
  flex: 1;
}
.ghost-btn {
  width: 100%;
  padding: 9px;
  border-radius: 10px;
  border: 1px solid rgba(120, 128, 128, 0.28);
  background: transparent;
  font-size: 13px;
  cursor: pointer;
  color: var(--txt-0);
}
.ghost-btn:hover {
  background: rgba(120, 128, 128, 0.1);
}
.ghost-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.ghost-btn.slim {
  padding: 6px;
  font-size: 12px;
}
.footer-actions {
  display: flex;
  gap: 8px;
}
.footer-actions .ghost-btn {
  flex: 1;
}
</style>
