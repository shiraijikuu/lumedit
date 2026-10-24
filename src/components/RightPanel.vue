<template>
  <aside class="right-panel">
    <div class="tab-bar">
      <!-- 列数跟随大类数量：AI 档 6 个（含 AI），basic 档 5 个，不留空格位 -->
      <div class="segmented tabs" :style="{ gridTemplateColumns: `repeat(${cats.length}, 1fr)` }">
        <button
          v-for="c in cats"
          :key="c.id"
          :class="{ active: curCat === c.id }"
          :title="t('cat.' + c.id)"
          @click="setCat(c.id)"
        >
          {{ t('cat.' + c.id) }}
        </button>
      </div>
      <!-- 子 tab 行：大类下的每一个旧 tab 都必须有可点击入口。
           没有这一行时，18 个 tab 里只有各大类的第一个能到达（LUT / 色盘 / 追色
           / 扭曲 / 一级 / 镜头 / RAW / 图库 / 批量 / 插件 全部点不到）。 -->
      <div class="segmented tabs sub-tabs">
        <button
          v-for="it in curTabs"
          :key="it.v"
          :class="{ active: activeTab === it.v }"
          @click="activeTab = it.v"
        >
          {{ t(it.labelKey) }}
        </button>
      </div>
    </div>
    <div class="tab-body">
      <!-- 5 大类分组的子面板：全部 v-show，组件实例常驻 → 状态不丢、store 订阅不重连
           旧 tab 名作为 v-show 条件保留，向后兼容 lumedit:tab 自定义事件。
           AI 档门控（IS_AI_TIER）原样保留，basic tier 不会渲染 AI 组件实例。 -->
      <GeometryPanel v-show="activeTab === 'geometry'" />
      <LiquifyPanel v-show="activeTab === 'geometry'" />
      <RetouchPanel v-show="activeTab === 'geometry'" />
      <LensPanel v-show="activeTab === 'lens'" />
      <RawPanel v-show="activeTab === 'raw'" />
      <PromptStylePanel v-show="activeTab === 'adjust'" />
      <AdjustPanel v-show="activeTab === 'adjust'" />
      <PrimaryPanel v-show="activeTab === 'primary'" />
      <ColorPadPanel v-show="activeTab === 'colorPad'" />
      <LutPanel v-show="activeTab === 'lut'" />
      <ColorMatchPanel v-show="activeTab === 'match'" />
      <ColorWarpPanel v-show="activeTab === 'colorWarp'" />
      <FilterFxPanel v-show="activeTab === 'filter'" />
      <ClassicPanel v-show="activeTab === 'filter'" />
      <DetailGlowPanel v-show="activeTab === 'effectsPlus'" />
      <RelightPanel v-if="canUseInternal('depth')" v-show="activeTab === 'effectsPlus'" />
      <!-- 人脸精修依赖 Segformer 的 label 图（解剖带兜底也要 label 判皮肤），
           因此门禁是 face-parsing 而非 face-detect；face-detect 只是定位增强 -->
      <FaceRefinePanel v-if="canUseInternal('face-parsing')" v-show="activeTab === 'effectsPlus'" />
      <BlendPanel v-show="activeTab === 'blend'" />
      <WatermarkPanel v-show="activeTab === 'watermark'" />
      <AiPanel v-if="anyAiFeatureUsable()" v-show="activeTab === 'ai'" />
      <OutputPanel v-show="activeTab === 'export'" />
      <ExportPanel v-show="activeTab === 'export'" />
      <BatchPanel v-show="activeTab === 'batch'" />
      <PluginPanel v-show="activeTab === 'plugins'" />
      <LibraryPanel v-show="activeTab === 'library'" />
    </div>

    <!-- 作者主页入口（保持原样） -->
    <div class="social-bar">
      <span class="social-author">shiraijikuu</span>
      <div class="social-links">
        <button class="social-btn" type="button" :title="t('about.douyin')" :aria-label="t('about.douyin')" @click="openLink(SOCIAL.douyin)">
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64c.29 0 .58.05.85.13V9.4a6.33 6.33 0 1 0 5.77 6.3V8.84a8.16 8.16 0 0 0 4.77 1.52V6.91l-1.28-.22z"/></svg>
        </button>
        <button class="social-btn" type="button" :title="t('about.bilibili')" :aria-label="t('about.bilibili')" @click="openLink(SOCIAL.bilibili)">
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.813 4.653h.854c1.51.054 2.769.578 3.773 1.573 1.004.995 1.524 2.249 1.56 3.76v7.36c-.036 1.51-.556 2.769-1.56 3.773s-2.262 1.524-3.773 1.56H5.333c-1.51-.036-2.769-.556-3.773-1.56S.036 18.858 0 17.347v-7.36c.036-1.511.556-2.765 1.56-3.76 1.004-.995 2.262-1.519 3.773-1.574h.774l-1.174-1.12a1.234 1.234 0 0 1-.373-.906c0-.356.124-.658.373-.907l.027-.027c.267-.249.573-.373.92-.373.347 0 .653.124.92.373L9.653 4.44c.071.071.134.142.187.213h4.267a.836.836 0 0 1 .16-.213l2.853-2.747c.267-.249.573-.373.92-.373.347 0 .662.151.929.4.267.249.391.551.391.907 0 .355-.124.657-.373.906zM5.333 7.24c-.746.018-1.373.276-1.88.773-.506.498-.769 1.13-.786 1.894v7.52c.017.764.28 1.395.786 1.893.507.498 1.134.756 1.88.773h13.334c.746-.017 1.373-.275 1.88-.773.506-.498.769-1.129.786-1.893v-7.52c-.017-.765-.28-1.396-.786-1.894-.507-.497-1.134-.755-1.88-.773zM8 11.107c.373 0 .684.124.933.373.25.249.383.569.4.96v1.173c-.017.391-.15.711-.4.96-.249.25-.56.374-.933.374s-.684-.125-.933-.374c-.25-.249-.383-.569-.4-.96V12.44c0-.373.129-.689.386-.947.258-.257.574-.386.947-.386zm8 0c.373 0 .684.124.933.373.25.249.383.569.4.96v1.173c-.017.391-.15.711-.4.96-.249.25-.56.374-.933.374s-.684-.125-.933-.374c-.25-.249-.383-.569-.4-.96V12.44c.017-.391.15-.711.4-.96.249-.249.56-.373.933-.373z"/></svg>
        </button>
        <button class="social-btn" type="button" title="GitHub" aria-label="GitHub" @click="openLink(SOCIAL.github)">
          <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>
        </button>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted } from 'vue';
import GeometryPanel from './panels/GeometryPanel.vue';
import LiquifyPanel from './panels/LiquifyPanel.vue';
import RetouchPanel from './panels/RetouchPanel.vue';
import LensPanel from './panels/LensPanel.vue';
import FilterFxPanel from './panels/FilterFxPanel.vue';
import ClassicPanel from './panels/ClassicPanel.vue';
import RawPanel from './panels/RawPanel.vue';
import AdjustPanel from './panels/AdjustPanel.vue';
import PromptStylePanel from './panels/PromptStylePanel.vue';
import PrimaryPanel from './panels/PrimaryPanel.vue';
import OutputPanel from './panels/OutputPanel.vue';
import ColorPadPanel from './panels/ColorPadPanel.vue';
import LutPanel from './panels/LutPanel.vue';
import ColorMatchPanel from './panels/ColorMatchPanel.vue';
import ColorWarpPanel from './panels/ColorWarpPanel.vue';
import DetailGlowPanel from './panels/DetailGlowPanel.vue';
import RelightPanel from './panels/RelightPanel.vue';
import FaceRefinePanel from './panels/FaceRefinePanel.vue';
import LibraryPanel from './panels/LibraryPanel.vue';
import BlendPanel from './panels/BlendPanel.vue';
import WatermarkPanel from './panels/WatermarkPanel.vue';
import AiPanel from './panels/AiPanel.vue';
import ExportPanel from './panels/ExportPanel.vue';
import BatchPanel from './panels/BatchPanel.vue';
import PluginPanel from './panels/PluginPanel.vue';
import { t } from '@/i18n';
import { anyAiFeatureUsable, canUseInternal } from '@/tier';

interface TabDef {
  v: string;
  labelKey: string;
}

/** 全部 18 个旧 tab 的「值 → 文案键」映射。子 tab 行与 v-show 条件都用它，
 *  保证「渲染出来的按钮」和「面板挂载条件」永远一一对应，不会出现有面板无入口。 */
const ALL_TABS: TabDef[] = [
  { v: 'geometry', labelKey: 'tabs.geometry' },
  { v: 'lens', labelKey: 'tabs.lens' },
  { v: 'raw', labelKey: 'tabs.raw' },
  { v: 'adjust', labelKey: 'tabs.adjust' },
  { v: 'primary', labelKey: 'tabs.primary' },
  { v: 'colorPad', labelKey: 'tabs.colorPad' },
  { v: 'lut', labelKey: 'tabs.lut' },
  { v: 'match', labelKey: 'tabs.match' },
  { v: 'colorWarp', labelKey: 'tabs.colorWarp' },
  { v: 'filter', labelKey: 'tabs.filter' },
  { v: 'effectsPlus', labelKey: 'tabs.effectsPlus' },
  { v: 'library', labelKey: 'tabs.library' },
  { v: 'blend', labelKey: 'tabs.blend' },
  { v: 'watermark', labelKey: 'tabs.watermark' },
  { v: 'ai', labelKey: 'tabs.ai' },
  { v: 'export', labelKey: 'tabs.exportTab' },
  { v: 'batch', labelKey: 'tabs.batch' },
  { v: 'plugins', labelKey: 'tabs.plugins' },
];

/** 5 大类分组。每个大类下的 `tabs` 沿用旧 tab 名作为 v-show 条件，
 *  这样 lumedit:tab 事件 / store 跳转 / 历史 URL 都不需要改。 */
const CATS: { id: string; tabs: string[] }[] = [
  { id: 'color', tabs: ['adjust', 'primary', 'colorPad', 'lut', 'match', 'colorWarp'] },
  { id: 'effects', tabs: ['filter', 'effectsPlus'] },
  { id: 'correct', tabs: ['geometry', 'lens', 'raw'] },
  { id: 'compose', tabs: ['blend', 'watermark'] },
  // AI 单独成大类：原版 18 tab 里 ai 就是独立入口，塞进「输出」会让它看起来像消失。
  // basic 档因为 allTabs 里没有 'ai'，这个大类会被下面的 cats 过滤掉。
  { id: 'ai', tabs: ['ai'] },
  { id: 'output', tabs: ['export', 'batch', 'plugins', 'library'] },
];

/** 没有任何可用 AI 能力时，「AI」大类没有可见子 tab，整个大类一并隐藏 */
const cats = computed(() => CATS.filter((c) => c.tabs.some((t) => allTabs.value.includes(t))));
/** 当前档位下可见的 tab 值（无可用 AI 能力时不含 ai） */
const allTabs = computed<string[]>(() =>
  anyAiFeatureUsable() ? ALL_TABS.map((x) => x.v) : ALL_TABS.filter((x) => x.v !== 'ai').map((x) => x.v),
);

/** 当前显示的面板：用旧 tab 名，事件 / store 兼容。默认调色大类的第一个子 tab。 */
const activeTab = ref('adjust');

const curCat = computed(() => {
  for (const c of cats.value) {
    if (c.tabs.includes(activeTab.value)) return c.id;
  }
  return 'color';
});

/** 当前大类下的子 tab（用于第二行按钮）。basic tier 自动剔除 ai。 */
const curTabs = computed<TabDef[]>(() => {
  const c = cats.value.find((x) => x.id === curCat.value);
  if (!c) return [];
  return ALL_TABS.filter((t) => c.tabs.includes(t.v) && allTabs.value.includes(t.v));
});

function setCat(id: string): void {
  const c = cats.value.find((x) => x.id === id);
  if (!c) return;
  // 切大类时落点到该类下首个可见子 tab（basic tier 下跳过 ai）
  for (const tb of c.tabs) {
    if (allTabs.value.includes(tb)) {
      activeTab.value = tb;
      return;
    }
  }
}

// 面板间跳转（如 AI 面板 → 插件与存储）：兼容旧 tab 名
const onTabRequest = (e: Event): void => {
  const detail = (e as CustomEvent<string>).detail;
  if (allTabs.value.includes(detail)) activeTab.value = detail;
};
onMounted(() => window.addEventListener('lumedit:tab', onTabRequest));
onUnmounted(() => window.removeEventListener('lumedit:tab', onTabRequest));

// 与 camera-watermark 一致的作者主页链接
const SOCIAL = {
  douyin: 'https://v.douyin.com/aySgkT0fxTQ/',
  bilibili: 'https://b23.tv/yJr6O00',
  github: 'https://github.com/shiraijikuu/lumedit',
};

function openLink(url: string): void {
  if (!url) return;
  if (window.api?.openExternal) void window.api.openExternal(url);
  else window.open(url, '_blank');
}
</script>

<style scoped>
.right-panel {
  position: relative;
  flex: none;
  width: 308px;
  display: flex;
  flex-direction: column;
  background: rgba(255, 255, 255, 0.045);
  backdrop-filter: blur(28px) saturate(180%);
  -webkit-backdrop-filter: blur(28px) saturate(180%);
  border-left: 0.5px solid rgba(255, 255, 255, 0.13);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
  z-index: 5;
  contain: layout style;
}
.tab-bar {
  padding: 10px 12px;
  border-bottom: 0.5px solid rgba(255, 255, 255, 0.09);
  background: rgba(255, 255, 255, 0.03);
}
.tabs {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  row-gap: 4px;
}
.tabs button {
  font-size: 11.5px;
  padding: 5px 0;
}
/* 子 tab 行：沿用与大类行一致的字号与内距；各大类子 tab 数 2~6 不等，
   用 auto-fit 让它们始终单行排满，不产生半空的网格格位。 */
.sub-tabs {
  margin-top: 4px;
  grid-template-columns: repeat(auto-fit, minmax(48px, 1fr));
}
.tab-body {
  flex: 1;
  overflow-y: auto;
}

/* 底部作者主页栏（保持原样） */
.social-bar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  border-top: 0.5px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.04);
  backdrop-filter: blur(20px) saturate(170%);
  -webkit-backdrop-filter: blur(20px) saturate(170%);
}
.social-author {
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.4px;
  color: var(--dim, #9aa1b2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.social-links {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.social-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--dim, #9aa1b2);
  cursor: pointer;
  transition: color 0.15s, background 0.15s, border-color 0.15s;
}
.social-btn:hover {
  color: var(--accent, #0a84ff);
  background: var(--soft, rgba(120, 120, 130, 0.14));
  border-color: var(--line);
}
.social-btn svg {
  width: 18px;
  height: 18px;
  display: block;
}
</style>
