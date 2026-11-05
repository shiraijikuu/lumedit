<!--
  命令面板（Ctrl+K）。
  存在的理由：右栏 18 个子面板，功能名和面板名对不上号，找「降噪」得先猜它在哪个大类。
  这里按名字直接搜，跳到面板或者直接执行动作。
  键盘事件全部在本组件的输入框里拦掉（stopPropagation），
  否则 App.vue 的 Ctrl+S / Ctrl+E 会在打字时把保存和导出顺手触发。
-->
<template>
  <div v-if="open" class="cp-backdrop" @click.self="$emit('close')">
    <div class="cp glass">
      <div class="cp-head">
        <svg class="cp-icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" stroke-width="1.4" />
          <path d="M10.6 10.6 L14 14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
        </svg>
        <input
          ref="inputEl"
          v-model="query"
          class="cp-input"
          type="text"
          :placeholder="t('palette.placeholder')"
          spellcheck="false"
          autocomplete="off"
          @keydown="onInputKey"
        />
        <span class="cp-kbd">Esc</span>
      </div>

      <div v-if="rows.length === 0" class="cp-empty">{{ t('palette.empty') }}</div>

      <div v-else class="cp-body" ref="bodyEl">
        <template v-for="(r, i) in rows" :key="r.cmd.id">
          <p v-if="i === 0 || rows[i - 1].group !== r.group" class="cp-group">{{ r.group }}</p>
          <button
            class="cp-row"
            :class="{ active: i === activeIdx }"
            @mouseenter="activeIdx = i"
            @click="run(r.cmd)"
          >
            <span class="cp-label">{{ r.cmd.label }}</span>
            <span v-if="r.cmd.hint" class="cp-hint">{{ r.cmd.hint }}</span>
          </button>
        </template>
      </div>

      <p class="cp-foot">{{ t('palette.hint') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { useEditorStore } from '@/stores/editor';
import { usePresetStore } from '@/stores/presets';
import { anyAiFeatureUsable } from '@/tier';
import { ALL_PANEL_TABS } from '@/core/ui/panels';
import { t } from '@/i18n';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'history'): void;
  (e: 'shortcuts'): void;
  (e: 'about'): void;
  (e: 'check-update'): void;
}>();

const store = useEditorStore();
const presets = usePresetStore();

const query = ref('');
const activeIdx = ref(0);
const inputEl = ref<HTMLInputElement | null>(null);
const bodyEl = ref<HTMLElement | null>(null);

interface Cmd {
  id: string;
  label: string;
  group: string;
  hint?: string;
  /** 别名：搜「降噪」「锐化」这类参数名也要能落到所属面板上，只按面板标题搜是搜不到的 */
  keywords?: string;
  run: () => void;
}

/**
 * 面板别名表。
 * 用户脑子里想的是「降噪在哪」，不是「降噪属于哪个面板」，
 * 所以要把参数名、功能名、英文名都挂到面板上，否则搜出来是空的。
 */
const TAB_KEYWORDS: Record<string, string> = {
  geometry: '裁剪 旋转 翻转 拉直 比例 液化 修饰 仿制图章 crop rotate flip straighten aspect liquify retouch',
  lens: '镜头 畸变 色差 暗角 lens distortion chromatic aberration vignette',
  raw: 'raw 转档 位深 解码 缓存 develop bit depth',
  adjust: '曝光 亮度 对比 饱和 色温 色调 高光 阴影 降噪 锐化 清晰 白平衡 去雾 自然饱和 exposure brightness contrast saturation temperature tint highlights shadows denoise sharpen clarity white balance dehaze vibrance',
  primary: '一级调色 lift gamma gain offset cdl',
  colorPad: '色盘 拖动 强度 color pad',
  lut: '滤镜 预设 cube 3d lut filter preset',
  match: '追色 参考图 匹配 color match reference',
  colorWarp: '色彩扭曲 色相 饱和度 曲线 hue sat warp curve',
  filter: '滤镜 效果 经典 filter fx classic',
  effectsPlus: '辉光 细节 磨皮 人脸 重照明 纹理 glow detail relight face refine texture',
  library: '图库 素材 历史 library asset',
  blend: '叠加 混合 图层 纹理 blend layer overlay',
  watermark: '水印 文字 签名 边框 watermark text signature',
  ai: 'ai 抠图 超分 修复 移除 降噪 人脸 inpaint super resolution matting denoise',
  export: '导出 格式 质量 尺寸 长边 export format quality size',
  batch: '批量 队列 batch queue',
  plugins: '插件 模型 存储 plugin model storage',
};

/** 动作别名：搜「保存」「另存」「存一下」都能落到保存工程上 */
const ACT_KEYWORDS: Record<string, string> = {
  openImage: '打开 载入 open load import',
  openProject: '工程 项目 project',
  saveProject: '保存 存盘 save',
  export: '导出 输出 存图 export output',
  undo: '撤销 回退 undo back',
  redo: '重做 前进 redo forward',
  copyEdits: '复制 调整 参数 copy',
  pasteEdits: '粘贴 套用 paste apply',
  copyClipboard: '剪贴板 复制 clipboard',
  fitView: '适配 全图 缩放 fit zoom',
  zoomIn: '放大 缩放 zoom in',
  zoomOut: '缩小 缩放 zoom out',
  clip: '剪裁警告 溢出 高光 阴影 clipping warning',
  split: '分屏 对比 前后 split compare before after',
  autoEnhance: '一键优化 自动 优化 auto enhance',
  resetAdjust: '重置 还原 调色 reset',
  resetColor: '重置 还原 颜色 reset color',
  resetGeometry: '重置 还原 几何 裁剪 reset geometry',
  liquify: '液化 塑形 推挤 liquify',
  retouch: '修饰 图章 修复 retouch clone heal',
  wbPicker: '白平衡 吸管 中性灰 white balance picker',
  saveVersion: '版本 快照 version snapshot',
  grabStill: '静帧 参考 抓取 still reference',
  history: '历史 撤销栈 步骤 history undo stack',
  shortcuts: '快捷键 按键 keys shortcuts',
  checkUpdate: '更新 升级 update upgrade',
  about: '关于 版本 信息 about version',
};

/** 当前档位下真正存在的面板。basic 档没有 ai，搜出来点了也没反应，直接不列。 */
const visibleTabs = computed(() =>
  anyAiFeatureUsable() ? ALL_PANEL_TABS : ALL_PANEL_TABS.filter((x) => x.v !== 'ai')
);

function act(key: string, run: () => void): Cmd {
  return {
    id: 'act:' + key,
    label: t('palette.act.' + key),
    group: t('palette.groupAction'),
    keywords: ACT_KEYWORDS[key],
    run,
  };
}

const commands = computed<Cmd[]>(() => {
  const out: Cmd[] = [];

  for (const tb of visibleTabs.value) {
    out.push({
      id: 'tab:' + tb.v,
      label: t(tb.labelKey),
      group: t('palette.groupTab'),
      keywords: TAB_KEYWORDS[tb.v],
      run: () => {
        store.uiTab = tb.v;
      },
    });
  }

  out.push(
    act('openImage', () => void store.openPicker()),
    act('openProject', () => void store.openProjectFile()),
    act('saveProject', () => void store.saveProjectFile()),
    act('export', () => void store.exportCurrent()),
    act('undo', () => store.undoEdit()),
    act('redo', () => store.redoEdit()),
    act('copyEdits', () => store.copyEdits()),
    act('pasteEdits', () => store.pasteEdits()),
    act('copyClipboard', () => void store.copyToClipboard()),
    act('fitView', () => store.resetView()),
    act('zoomIn', () => store.zoomBy(1.2)),
    act('zoomOut', () => store.zoomBy(1 / 1.2)),
    act('clip', () => store.toggleClipWarn()),
    act('split', () => store.toggleSplitCompare()),
    act('autoEnhance', () => void store.applyAutoEnhance()),
    act('resetAdjust', () => store.resetAdjust()),
    act('resetColor', () => store.resetColorAll()),
    act('resetGeometry', () => store.resetGeometryAll()),
    act('liquify', () => store.toggleLiquifyActive()),
    act('retouch', () => store.toggleRetouchActive()),
    act('wbPicker', () => store.togglePicker()),
    act('saveVersion', () => store.saveVersion()),
    act('grabStill', () => void store.grabStill()),
    act('history', () => emit('history')),
    act('shortcuts', () => emit('shortcuts')),
    act('checkUpdate', () => emit('check-update')),
    act('about', () => emit('about'))
  );

  for (const l of store.builtinLuts) {
    out.push({
      id: 'lut:' + l.id,
      label: l.name,
      group: t('palette.groupLut'),
      hint: l.category,
      run: () => void store.selectBuiltin(l.id),
    });
  }
  for (const l of store.userLuts) {
    out.push({
      id: 'userlut:' + l.id,
      label: l.name,
      group: t('palette.groupLut'),
      hint: l.category,
      run: () => void store.selectUserLut(l.id),
    });
  }

  for (const p of presets.list) {
    out.push({
      id: 'preset:' + p.id,
      label: p.name,
      group: t('palette.groupPreset'),
      run: () => void store.applyPreset(p.name, p.params),
    });
  }

  return out;
});

/** 子串匹配，前缀命中排前面。够用就行，不做拼音和模糊编辑距离。 */
const rows = computed<{ cmd: Cmd; group: string }[]>(() => {
  const q = query.value.trim().toLowerCase();
  const all = commands.value;
  if (!q) return all.slice(0, 40).map((c) => ({ cmd: c, group: c.group }));
  const hit: { cmd: Cmd; score: number }[] = [];
  for (const c of all) {
    const label = c.label.toLowerCase();
    const hint = (c.hint ?? '').toLowerCase();
    const kw = (c.keywords ?? '').toLowerCase();
    if (label.startsWith(q)) hit.push({ cmd: c, score: 0 });
    else if (label.includes(q)) hit.push({ cmd: c, score: 1 });
    else if (hint.includes(q)) hit.push({ cmd: c, score: 2 });
    else if (kw.includes(q)) hit.push({ cmd: c, score: 3 });
  }
  hit.sort((a, b) => a.score - b.score);
  return hit.slice(0, 60).map((h) => ({ cmd: h.cmd, group: h.cmd.group }));
});

function run(cmd: Cmd): void {
  cmd.run();
  emit('close');
}

function move(delta: number): void {
  const n = rows.value.length;
  if (n === 0) return;
  activeIdx.value = (activeIdx.value + delta + n) % n;
  void nextTick(() => {
    const el = bodyEl.value?.querySelector('.cp-row.active') as HTMLElement | null;
    el?.scrollIntoView({ block: 'nearest' });
  });
}

/**
 * 全部按键 stopPropagation：App.vue 的 Ctrl+S / Ctrl+E / Ctrl+Shift+O 不检查焦点，
 * 不拦的话在搜索框里按 Ctrl+S 会把工程存一遍。
 */
function onInputKey(e: KeyboardEvent): void {
  e.stopPropagation();
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    move(1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    move(-1);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const r = rows.value[activeIdx.value];
    if (r) run(r.cmd);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    emit('close');
  }
}

/**
 * 焦点跑掉时（点了列表外的空白、或者被别的浮层抢走）Esc 也要能关，
 * 所以除了输入框自己的 keydown，再挂一个 window 级的兜底。
 * 只认 Escape，其余按键放行给输入框。
 */
let escGuard: ((e: KeyboardEvent) => void) | null = null;
function setEscGuard(on: boolean): void {
  if (on && !escGuard) {
    escGuard = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        emit('close');
      }
    };
    window.addEventListener('keydown', escGuard, { capture: true });
  } else if (!on && escGuard) {
    window.removeEventListener('keydown', escGuard, { capture: true });
    escGuard = null;
  }
}

watch(query, () => {
  activeIdx.value = 0;
});

watch(
  () => props.open,
  (v) => {
    setEscGuard(v);
    if (!v) return;
    query.value = '';
    activeIdx.value = 0;
    if (!presets.loaded) void presets.load();
    void nextTick(() => inputEl.value?.focus());
  },
  { immediate: true }
);

onUnmounted(() => setEscGuard(false));
</script>

<style scoped>
.cp-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(0, 0, 0, 0.35);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding-top: 12vh;
}
.cp {
  width: min(560px, 82vw);
  max-height: 62vh;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  overflow: hidden;
  box-shadow: 0 26px 64px rgba(0, 0, 0, 0.5);
}
.cp-head {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 12px 14px;
  border-bottom: 0.5px solid rgba(255, 255, 255, 0.1);
}
.cp-icon {
  width: 15px;
  height: 15px;
  flex: none;
  opacity: 0.55;
}
.cp-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: inherit;
  font-size: 14px;
  font-family: inherit;
}
.cp-kbd {
  flex: none;
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.1);
  opacity: 0.65;
}
.cp-body {
  overflow-y: auto;
  padding: 6px 0 8px;
}
.cp-group {
  margin: 8px 14px 3px;
  font-size: 10.5px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  opacity: 0.42;
}
.cp-row {
  width: 100%;
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 7px 14px;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.cp-row.active {
  background: rgba(90, 160, 255, 0.2);
}
.cp-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cp-hint {
  flex: none;
  font-size: 11px;
  opacity: 0.45;
}
.cp-empty {
  padding: 22px 14px;
  font-size: 13px;
  opacity: 0.55;
}
.cp-foot {
  margin: 0;
  padding: 8px 14px;
  border-top: 0.5px solid rgba(255, 255, 255, 0.08);
  font-size: 10.5px;
  opacity: 0.45;
}
</style>
