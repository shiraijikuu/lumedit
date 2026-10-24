<template>
  <div class="color-panel">
    <div class="auto-bar">
      <button class="auto-btn" type="button" :disabled="!store.hasImage || store.autoEnhancing" @click="store.applyAutoEnhance()">
        <span class="auto-icon">✦</span>
        <span>{{ store.autoEnhancing ? t('adjust.autoRunning') : t('adjust.autoEnhance') }}</span>
      </button>
      <p>{{ t('adjust.autoHint') }}</p>
      <div v-if="store.autoEnhanceApplied" class="auto-reset">
        <span>{{ t('adjust.autoApplied') }}</span>
        <ToggleSwitch :model-value="store.autoEnhanceApplied" @update:model-value="onAutoEnhanceSwitch" />
      </div>
    </div>

    <CollapseSection :default-open="false">
      <template #title>{{ t('scope.title') }}</template>
      <Scopes />
    </CollapseSection>

    <CollapseSection :default-open="false">
      <template #title>{{ t('preset.title') }}</template>
      <template #actions>
        <button type="button" class="ghost mini" :disabled="saveName.trim() === '' || !store.hasImage" @click="savePreset">
          {{ t('preset.save') }}
        </button>
      </template>
      <div class="preset-save">
        <input
          v-model="saveName"
          class="preset-input"
          :placeholder="t('preset.namePlaceholder')"
          maxlength="40"
          @keydown.enter="savePreset"
        />
      </div>
      <div v-if="!presetStore.list.length" class="preset-empty">{{ t('preset.empty') }}</div>
      <div v-for="p in presetStore.list" :key="p.id" class="preset-row">
        <button type="button" class="preset-apply" :title="t('preset.applyTip')" @click="store.applyPreset(p.name, p.params)">
          {{ p.name }}
        </button>
        <button type="button" class="ghost mini" @click="presetStore.remove(p.id)">×</button>
      </div>
      <p class="preset-hint">{{ t('preset.hint') }}</p>
    </CollapseSection>

    <CollapseSection>
      <template #title>
        {{ t('adjust.tone') }}
      </template>
      <template #actions>
        <button type="button" class="ghost mini" @click="store.resetAdjust()">{{ t('common.reset') }}</button>
      </template>
      <ToneSection />
    </CollapseSection>

    <CollapseSection>
      <template #title>{{ t('adjust.curve') }}</template>
      <template #actions>
        <button type="button" class="ghost mini" @click="resetCurve">{{ t('common.reset') }}</button>
      </template>
      <CurveSection />
    </CollapseSection>

      <CollapseSection :default-open="false">
        <template #title>
          {{ t('adjust.hsl') }}<span class="pro-badge">{{ t('adjust.proBadge') }}</span>
        </template>
        <template #actions>
          <button type="button" class="ghost mini" @click="resetHsl">{{ t('common.reset') }}</button>
        </template>
        <HslSection />
      </CollapseSection>

      <CollapseSection :default-open="false">
        <template #title>
          {{ t('adjust.grade') }}<span class="pro-badge">{{ t('adjust.proBadge') }}</span>
        </template>
        <template #actions>
          <button type="button" class="ghost mini" @click="resetGrade">{{ t('common.reset') }}</button>
        </template>
        <GradeSection />
      </CollapseSection>

      <CollapseSection :default-open="false">
        <template #title>
          {{ t('adjust.logWheels') }}<span class="pro-badge">{{ t('adjust.proBadge') }}</span>
        </template>
        <template #actions>
          <button type="button" class="ghost mini" @click="resetLogWheels">{{ t('common.reset') }}</button>
        </template>
        <LogWheelsSection />
      </CollapseSection>

      <CollapseSection :default-open="false">
        <template #title>
          {{ t('qualifier.title') }}<span class="pro-badge">{{ t('adjust.proBadge') }}</span>
        </template>
        <template #actions>
          <button type="button" class="ghost mini" @click="resetQualifier">{{ t('common.reset') }}</button>
        </template>
        <QualifierSection />
      </CollapseSection>

      <CollapseSection ref="gradationCollapseRef" :default-open="false">
        <template #title>{{ t('gradation.title') }}<span class="pro-badge">{{ t('adjust.proBadge') }}</span></template>
        <template #actions>
          <button type="button" class="ghost mini" @click="resetGradation">{{ t('common.reset') }}</button>
        </template>
        <GradationSection />
      </CollapseSection>

      <CollapseSection :default-open="false">
        <template #title>
          {{ t('adjust.effects') }}<span class="pro-badge">{{ t('adjust.proBadge') }}</span>
        </template>
        <template #actions>
          <button type="button" class="ghost mini" @click="resetEffects">{{ t('common.reset') }}</button>
        </template>
        <EffectsSection />
      </CollapseSection>

      <CollapseSection :default-open="false">
        <template #title>
          {{ t('tonemap.title') }}<span class="pro-badge">{{ t('adjust.proBadge') }}</span>
        </template>
        <template #actions>
          <button type="button" class="ghost mini" @click="resetTonemap">{{ t('common.reset') }}</button>
        </template>
        <ToneRollSection />
      </CollapseSection>

    <div class="panel-foot">
      <button type="button" class="ghost" @click="resetAll">{{ t('common.resetAll') }}</button>
    </div>
    <p class="hint">{{ t('adjust.hint') }}</p>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from 'vue';
import { defaultEditParams, linearCurve, pickPresetParams } from '@/types/EditParams';
import { useEditorStore } from '@/stores/editor';
import { usePresetStore } from '@/stores/presets';
import { t } from '@/i18n';
import CollapseSection from '../ui/CollapseSection.vue';
import ToggleSwitch from '../ui/ToggleSwitch.vue';
import Scopes from '../ui/Scopes.vue';
import ToneSection from './color/ToneSection.vue';
import CurveSection from './color/CurveSection.vue';
import HslSection from './color/HslSection.vue';
import GradeSection from './color/GradeSection.vue';
import LogWheelsSection from './color/LogWheelsSection.vue';
import QualifierSection from './color/QualifierSection.vue';
import EffectsSection from './color/EffectsSection.vue';
import GradationSection from './color/GradationSection.vue';
import ToneRollSection from './color/ToneRollSection.vue';

const store = useEditorStore();
const presetStore = usePresetStore();
const saveName = ref('');

// AI 智能蒙版应用后：自动展开「局部蒙版」分组并滚动定位到刚生成的 AI 层
const gradationCollapseRef = ref<InstanceType<typeof CollapseSection> | null>(null);
function onGradationApplied(): void {
  gradationCollapseRef.value?.setOpen(true);
  // 分组 v-show 展开后再滚动定位到处于选中态的 AI 蒙版 chip
  void nextTick(() => {
    setTimeout(() => {
      const root = (gradationCollapseRef.value as unknown as { $el?: HTMLElement } | null)?.$el;
      root?.querySelector?.('.mask-chip.active')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 90);
  });
}
onMounted(() => window.addEventListener('lumedit:gradation-applied', onGradationApplied));
onUnmounted(() => window.removeEventListener('lumedit:gradation-applied', onGradationApplied));

function onAutoEnhanceSwitch(on: boolean): void {
  if (!on) store.resetAutoEnhance();
}

function savePreset(): void {
  const name = saveName.value.trim();
  if (!name || !store.hasImage) return;
  void presetStore.save(name, pickPresetParams(store.params)).then((ok) => {
    if (ok) saveName.value = '';
  });
}

void presetStore.load();

function resetCurve(): void {
  store.mutate((p) => {
    p.curve = {
      master: linearCurve(),
      red: linearCurve(),
      green: linearCurve(),
      blue: linearCurve(),
    };
  });
}
function resetHsl(): void {
  store.mutate((p) => {
    p.hsl = JSON.parse(JSON.stringify(defaultEditParams.hsl));
  });
}
function resetGrade(): void {
  store.mutate((p) => {
    p.colorGrade = JSON.parse(JSON.stringify(defaultEditParams.colorGrade));
  });
}
function resetLogWheels(): void {
  store.mutate((p) => {
    p.logWheels = JSON.parse(JSON.stringify(defaultEditParams.logWheels));
  });
}
const GRADATION_DEFAULT = JSON.parse(JSON.stringify(defaultEditParams.gradation));

function resetGradation(): void {
  store.mutate((p) => {
    p.gradation = { ...GRADATION_DEFAULT };
    p.gradations = [];
  });
  store.selectGradation(null);
}
function resetQualifier(): void {
  store.mutate((p) => {
    p.qualifier = JSON.parse(JSON.stringify(defaultEditParams.qualifier));
  });
}
function resetTonemap(): void {
  store.mutate((p) => {
    p.tonemap = { ...defaultEditParams.tonemap };
  });
}

function resetEffects(): void {
  store.mutate((p) => {
    p.effects = { ...defaultEditParams.effects };
  });
}
function resetAll(): void {
  store.resetColorAll();
}
</script>

<style scoped>
.color-panel {
  padding-bottom: 4px;
}
.auto-bar {
  padding: 12px 16px 0;
}
.auto-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 9px 12px;
  border-radius: 10px;
  border: 1px solid var(--accent);
  background: linear-gradient(135deg, var(--accent-soft), var(--bg-2));
  color: var(--txt-0);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: filter .15s ease, opacity .15s ease;
}
.auto-btn:hover:not(:disabled) {
  filter: brightness(1.08);
}
.auto-btn:disabled {
  opacity: .45;
  cursor: not-allowed;
}
.auto-icon {
  color: var(--accent);
  font-size: 15px;
  line-height: 1;
}
.auto-bar p {
  margin: 7px 2px 0;
  color: var(--txt-2);
  font-size: 10.5px;
  line-height: 1.45;
}
.auto-reset {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
  color: var(--txt-1);
  font-size: 11.5px;
}
button.mini {
  padding: 2px 8px;
  font-size: 11px;
}
.panel-foot {
  padding: 12px 16px 0;
}
.panel-foot button {
  width: 100%;
}
.hint {
  padding: 10px 16px 4px;
  font-size: 11px;
  color: var(--txt-2);
  line-height: 1.5;
}

.preset-save {
  margin-bottom: 8px;
}
.preset-input {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 9px;
  border-radius: 7px;
  border: 1px solid var(--bg-3);
  background: var(--bg-2);
  color: var(--txt-1);
  font-size: 12px;
  outline: none;
}
.preset-input:focus {
  border-color: var(--accent);
}
.preset-empty {
  text-align: center;
  color: var(--txt-2);
  font-size: 11.5px;
  padding: 10px 0;
}
.preset-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 0;
}
.preset-apply {
  flex: 1;
  text-align: left;
  padding: 6px 9px;
  border-radius: 7px;
  background: var(--bg-2);
  color: var(--txt-1);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.preset-apply:hover {
  background: var(--bg-3);
  color: var(--accent);
}
.preset-hint {
  margin-top: 8px;
  font-size: 11px;
  color: var(--txt-2);
  line-height: 1.5;
}
.pro-badge {
  margin-left: 6px;
  padding: 1px 6px;
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.5px;
  color: #7db8ff;
  background: var(--accent-soft);
  border-radius: 5px;
  text-transform: none;
}
</style>
