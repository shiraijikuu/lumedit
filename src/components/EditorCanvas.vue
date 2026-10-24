<template>
  <div
    ref="vpRef"
    class="canvas-viewport checkerboard"
    :class="{
      grabbing: panning,
      picking: store.pickerActive || store.qualifierPicker || !!store.paintBrushId,
      'ai-picking': ai.mode === 'masking' || ai.mode === 'inpaint',
      retouching: store.retouchActive,
    }"
    @wheel.prevent="onWheel"
    @pointerdown="onViewportPointerDown"
    @pointermove="onViewportHover"
    @pointerleave="onViewportLeave"
    @contextmenu="onViewportContextMenu"
    @dblclick="store.resetView()"
  >
    <div v-if="store.hasImage && fitRect" class="stage" :style="stageStyle">
      <!-- :key 绑定 renderEpoch：上下文永久丢失时换一个 canvas 元素重建 GL 上下文 -->
      <canvas :key="renderEpoch" ref="canvasRef" class="gl-canvas"></canvas>

      <!-- 裁剪层 -->
      <div v-if="isCrop" class="overlay-layer" @pointerdown.self="cropDrawStart">
        <div class="crop-box" :style="cropBoxStyle" @pointerdown.stop="cropMoveStart">
          <div class="crop-guides" :data-mode="store.cropGuide">
            <i v-for="n in guideV" :key="'v' + n" class="gv" :style="{ left: `${(n / (guideV + 1)) * 100}%` }"></i>
            <i v-for="n in guideH" :key="'h' + n" class="gh" :style="{ top: `${(n / (guideH + 1)) * 100}%` }"></i>
            <template v-if="store.cropGuide === 'golden'">
              <i class="gv golden" style="left: 38.2%"></i>
              <i class="gv golden" style="left: 61.8%"></i>
              <i class="gh golden" style="top: 38.2%"></i>
              <i class="gh golden" style="top: 61.8%"></i>
            </template>
          </div>
          <span
            v-for="h in HANDLES"
            :key="h"
            class="crop-handle"
            :class="h"
            @pointerdown.stop="cropHandleStart($event, h)"
          ></span>
        </div>
      </div>

      <!-- camera-watermark 整图水印层（覆盖在调色结果上，不拦截交互）；
           只在水印确实启用且有预览图时存在，重建期间 stale 淡出露出底层实时画面。
           注意：必须用 wmShow（enabled && url），不能只看 url——撤销/重做/加载工程可能
           让水印关闭却残留旧 url，若仍渲染会以不透明整图永久盖住 GL，表现为“调任何参数都无效” -->
      <img
        v-else-if="wmShow"
        class="wm-overlay"
        :class="{ stale: store.wmPreviewStale }"
        :src="store.wmPreviewUrl ?? ''"
        alt=""
        draggable="false"
        @load="onWmPreviewLoad"
      />

      <!-- 局部渐变蒙版叠加（多蒙版）：PS 式箭头线，选中项可拖动位置/方向/范围 -->
      <svg
        v-if="gradOverlays.length && !isCrop"
        class="grad-overlay"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <g v-for="o in gradOverlays" :key="o.id" class="grad-group" :class="{ selected: o.selected }">
          <template v-if="o.shape === 'line'">
            <line
              :x1="o.x1" :y1="o.y1" :x2="o.x2" :y2="o.y2"
              class="grad-hit"
              @pointerdown.stop="gradMoveStart(o.id, $event)"
            />
            <line
              :x1="o.x1" :y1="o.y1" :x2="o.x2" :y2="o.y2"
              class="grad-line"
            />
            <polygon v-if="o.selected" :points="arrowOf(o)" class="grad-arrow" />
          </template>
          <ellipse
            v-else-if="o.shape === 'radial'"
            :cx="o.x1" :cy="o.y1" :rx="o.r" :ry="o.r"
            class="grad-ellipse"
            @pointerdown.stop="gradMoveStart(o.id, $event)"
          />
          <!-- 选框：矩形 / 椭圆（内切于拖出的包围盒） -->
          <rect
            v-else-if="o.shape === 'rect'"
            :x="o.bx" :y="o.by" :width="o.bw" :height="o.bh"
            class="grad-marquee"
            @pointerdown.stop="gradMoveStart(o.id, $event)"
          />
          <ellipse
            v-else
            :cx="o.bx + o.bw / 2" :cy="o.by + o.bh / 2"
            :rx="o.bw / 2" :ry="o.bh / 2"
            class="grad-marquee"
            @pointerdown.stop="gradMoveStart(o.id, $event)"
          />
          <span
            v-if="o.selected"
            class="grad-handle"
            :style="{ left: o.x1 + '%', top: o.y1 + '%' }"
            @pointerdown.stop="gradEndStart(o.id, 'p1', $event)"
          ></span>
          <span
            v-if="o.selected"
            class="grad-handle"
            :style="{ left: o.x2 + '%', top: o.y2 + '%' }"
            @pointerdown.stop="gradEndStart(o.id, 'p2', $event)"
          ></span>
        </g>
      </svg>

      <!-- AI 智能蒙版：红色/蓝色选区预览（不拦截交互）；
           用户一旦在会话内调整曝光/色温/色调，红罩自动变淡露出实时局部调色结果 -->
      <img
        v-if="ai.previewUrl && !isCrop"
        class="ai-overlay"
        :class="{ tuned: sessionTuned }"
        :src="ai.previewUrl"
        alt=""
        draggable="false"
      />
      <!-- AI 点选提示点：前景(绿)/背景(红) -->
      <svg
        v-if="ai.mode === 'masking' && !isCrop"
        class="ai-points"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <circle
          v-for="(p, i) in ai.points"
          :key="i"
          :cx="p.x * 100"
          :cy="p.y * 100"
          r="1.5"
          class="ai-point"
          :class="p.label === 1 ? 'fg' : 'bg'"
        />
      </svg>

      <!-- AI 生成式移除涂抹区：红=要移除，暗=橡皮擦除（屏幕等宽，不随图拉伸变形） -->
      <svg
        v-if="ai.mode === 'inpaint' && !isCrop"
        class="ai-inpaint"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <polyline
          v-for="(s, i) in ai.inpaintStrokes"
          :key="i"
          :points="strokePoints(s.pts)"
          fill="none"
          class="inpaint-stroke"
          :class="s.label === 1 ? 'hole' : 'erase'"
        />
      </svg>

      <!-- 修饰 / 液化工具的光标层（不拦截交互）。液化也要走这里，
           所以条件是「任一工具激活」而不是只看 retouchActive -->
      <div v-if="(store.retouchActive || store.liquifyActive) && !isCrop" class="retouch-layer">
        <div v-if="brushStyle" class="retouch-brush" :style="brushStyle"></div>
        <div v-if="liquifyBrushStyle" class="liquify-brush" :style="liquifyBrushStyle"></div>
        <div v-if="anchorStyle" class="retouch-anchor" :style="anchorStyle">
          <i></i><i></i>
        </div>
        <div v-if="dragSrcStyle" class="retouch-live" :style="dragSrcStyle"></div>
      </div>

      <!-- 剪裁警告蒙版（高光红 / 阴影蓝） -->
      <canvas v-if="store.clipWarn && !isCrop" ref="clipCanvasRef" class="clip-overlay"></canvas>

      <!-- 分屏对比分割线（可拖动） -->
      <div
        v-if="store.splitCompare && !isCrop"
        class="split-divider"
        :style="{ left: `${store.splitX * 100}%` }"
        @pointerdown.stop="splitDragStart"
      >
        <span class="split-knob">↔</span>
      </div>
    </div>

    <!-- 裁剪确认条 -->
    <div v-if="isCrop" class="crop-toolbar glass fade-in">
      <button class="ghost" @click="store.cycleCropGuide()">{{ t('canvas.guide') }}：{{ t(`canvas.${store.cropGuide}`) }}</button>
      <span class="crop-tip">{{ t('canvas.cropTip') }}</span>
      <button class="ghost" @click="cancelCrop">{{ t('canvas.cancelCrop') }}</button>
      <button class="primary" @click="applyCrop">{{ t('canvas.applyCrop') }}</button>
    </div>

    <!-- 原图对比提示 -->
    <div v-if="store.showOriginal && store.hasImage" class="compare-badge glass">{{ t('canvas.original') }}</div>

    <!-- 按需高清状态：放大后从源重新解码更高分辨率，is-hd 表示已生效 -->
    <div v-if="detailState.loading || detailState.edge > 2000" class="detail-badge glass" :class="{ hd: !detailState.loading }">
      {{ detailState.loading ? t('canvas.detailLoading') : t('canvas.detailHd') }}
    </div>

    <!-- 白平衡吸管提示 -->
    <div v-if="store.pickerActive && store.hasImage" class="compare-badge glass">{{ t('canvas.pickerTip') }}</div>

    <!-- 取色限定器吸管提示 -->
    <div v-if="store.qualifierPicker && store.hasImage" class="compare-badge glass">{{ t('qualifier.pickerTip') }}</div>

    <!-- 色阶吸管提示 -->
    <div v-if="store.levelsPicker && store.hasImage" class="compare-badge glass">{{ t('classic.levelsPickerTip') }}</div>

    <!-- 空状态 -->
    <div v-if="!store.hasImage" class="empty-state">
      <AppLogo :size="76" class="empty-logo" />
      <p class="empty-title">{{ t('canvas.title') }}</p>
      <p class="empty-sub">{{ t('canvas.empty1') }}</p>
      <p class="empty-sub">{{ t('canvas.empty2') }}</p>
    </div>

    <!-- WebGL2 不支持 -->
    <div v-if="webglFailed" class="empty-state">
      <p class="empty-title">{{ t('canvas.webglFail') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useEditorStore } from '@/stores/editor';
import { t } from '@/i18n';
import { ImageRenderer } from '@/core/render/ImageRenderer';
import { publishScopeFrame, clearScopeFrame, scopeAnalysisNeeded } from '@/core/analysis/scopeBus';
import { createEditStageBundle } from '@/core/render/editStages';
import { PassthroughStage } from '@/core/render/stages/PassthroughStage';
import { getAiMask } from '@/core/ai/aiMaskStore';
import { useAiEditStore } from '@/stores/aiEdit';
import { loadLayerBitmap } from '@/core/blend/layerImages';
import {
  acquireDetail,
  configureDetailSource,
  detailMaxEdge,
  releaseDetailSource,
} from '@/core/image/detailSource';
import AppLogo from '@/components/ui/AppLogo.vue';
import type { EditParams } from '@/types/EditParams';

const store = useEditorStore();
const ai = useAiEditStore();
// 用于仿制图章取样（在 onViewportPointerDown 中直接使用 e.altKey 判断）

const vpRef = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);
const webglFailed = ref(false);
const panning = ref(false);
/** canvas 重建纪元：上下文永久丢失时自增，触发 v-if 内 canvas 换新元素 */
const renderEpoch = ref(0);
/** 渲染器健康看门狗定时器 */
let healthTimer: number | null = null;
/** 上次重建渲染器的时刻（防抖，避免看门狗连环重建） */
let lastRebuildAt = 0;

let renderer: ImageRenderer | null = null;
const passthrough = new PassthroughStage();
// 统一按档位组装编辑管线（几何→影调→曲线→[二档]→LUT），预览/导出同源；
// 注入 AI 掩膜 provider，使 type='ai' 的局部蒙版在预览即可见（导出 Worker 端同源注入）
const editBundle = createEditStageBundle(getAiMask);
const lutStage = editBundle.lut;
const blendStage = editBundle.blend;
// 已喂入纹理的叠加图层 id（参数层增删/换图时据此增量同步）
const fedBlendIds = new Set<string>();
const fedBlendPaths = new Map<string, string | null>();
// 每个图层的加载代次与正在加载的路径：参数抖动不会无意义地取消同一个图层加载，换图时旧结果会被丢弃
const blendLoadGeneration = new Map<string, number>();
const blendPendingPaths = new Map<string, string | null>();
// 上下文恢复纪元：避免丢失上下文时未完成的旧加载把纹理上传到失效 GL。
let blendEpoch = 0;
// 读取失败的图层 id -> 上次失败时间戳：不永久标记为“已喂”，允许 3s 后自愈重试
const blendFeedFailAt = new Map<string, number>();

const clipCanvasRef = ref<HTMLCanvasElement | null>(null);
let clipTimer: number | null = null;
const viewportSize = reactive({ w: 0, h: 0 });
const stageBaseSize = reactive({ w: 0, h: 0 });
// camera-watermark 预览整图的自然尺寸（画框/模糊卡片可能改变输出比例）
const wmNatural = reactive({ w: 0, h: 0 });
let resizeObserver: ResizeObserver | null = null;

const isCrop = computed(() => store.mode === 'crop');
// 智能蒙版会话内：用户一旦改动调整量（曝光离开会话默认 0.4，或动了色温/色调），
// 选区红罩变淡以露出正在实时变化的局部调色；回到默认则恢复红罩便于确认选区。
const SESSION_DEFAULT_EXPOSURE = 0.4;
const sessionTuned = computed(
  () =>
    ai.mode === 'masking' &&
    (Math.abs(ai.sessionAdj.exposure - SESSION_DEFAULT_EXPOSURE) > 1e-3 ||
      ai.sessionAdj.temperature !== 0 ||
      ai.sessionAdj.tint !== 0)
);
// 裁剪参考线：三分(2+2) / 网格(3+3) / 黄金比例(独立) / 关闭
const guideV = computed(() => (store.cropGuide === 'grid' ? 3 : store.cropGuide === 'thirds' ? 2 : 0));
const guideH = computed(() => guideV.value);
// 舞台比例只要存在水印整图就按其走（含重建期间，避免尺寸跳变）；显隐由 CSS 透明度控制
const wmShow = computed(
  () => !!store.params.watermark?.enabled && !!store.wmPreviewUrl
);

function onWmPreviewLoad(e: Event): void {
  const img = e.target as HTMLImageElement;
  wmNatural.w = img.naturalWidth;
  wmNatural.h = img.naturalHeight;
  refreshStageSize();
}

// fit contain 矩形（CSS 像素，相对 viewport）
const fitRect = computed(() => {
  if (!viewportSize.w || !stageBaseSize.w) return null;
  const { w: vw, h: vh } = viewportSize;
  const pad = 48;
  const aw = vw - pad * 2;
  const ah = vh - pad * 2;
  const scale = Math.min(aw / stageBaseSize.w, ah / stageBaseSize.h);
  const w = stageBaseSize.w * scale;
  const h = stageBaseSize.h * scale;
  return { x: (vw - w) / 2, y: (vh - h) / 2, w, h, scale };
});

const stageStyle = computed(() => {
  const r = fitRect.value;
  if (!r) return {};
  const v = store.view;
  return {
    left: `${r.x}px`,
    top: `${r.y}px`,
    width: `${r.w}px`,
    height: `${r.h}px`,
    transform: `translate(${v.tx}px, ${v.ty}px) scale(${v.scale})`,
  };
});

function refreshStageSize(): void {
  if (!renderer) return;
  // 启用水印且已有整图预览时，舞台按水印整图比例（画框/模糊可能改变构图）
  if (wmShow.value && wmNatural.w > 0) {
    stageBaseSize.w = wmNatural.w;
    stageBaseSize.h = wmNatural.h;
  } else {
    const size = isCrop.value ? renderer.getInputSize() : renderer.getOutputSize();
    if (size.width > 0) {
      stageBaseSize.w = size.width;
      stageBaseSize.h = size.height;
    }
  }
  nextTick(() => renderer?.resize());
}

function applyStages(): void {
  if (!renderer) return;
  // 水印不在 WebGL 管线内：camera-watermark 整图在主线程离屏合成后以 overlay 叠加；
  // 多重叠加 blend 在 GL 管线内，按其 position 决定相对 LUT 的位置。
  if (isCrop.value) {
    renderer.setStages([passthrough]);
  } else {
    const pos = store.params.blend?.position ?? 'after-lut';
    renderer.setStages(editBundle.orderedFor(pos));
  }
  renderer.setParams(store.params);
  feedLut();
  void feedBlendLayers();
  refreshStageSize();
}

// 增量同步叠加图层位图到 BlendStage：新增/换图则读文件上传，删除则移除纹理
async function feedBlendLayers(): Promise<void> {
  const gl = renderer?.getGLContext();
  if (!gl) return;
  const epoch = blendEpoch;
  const layers = store.params.blend?.layers ?? [];
  const live = new Set(layers.map((l) => l.id));

  // 移除已删除图层，并用当前上下文释放纹理。
  for (const id of [...fedBlendIds]) {
    if (!live.has(id)) {
      blendStage.removeLayer(id, gl);
      fedBlendIds.delete(id);
      fedBlendPaths.delete(id);
      blendFeedFailAt.delete(id);
      blendPendingPaths.delete(id);
      blendLoadGeneration.delete(id);
    }
  }

  for (const layer of layers) {
    if (!layer.imagePath) {
      if (fedBlendIds.has(layer.id)) {
        blendStage.removeLayer(layer.id, gl);
        fedBlendIds.delete(layer.id);
        fedBlendPaths.delete(layer.id);
        blendPendingPaths.delete(layer.id);
        blendLoadGeneration.delete(layer.id);
      }
      continue;
    }
    // 同一 id 换图时先释放旧纹理，避免新图加载失败时预览继续显示旧图。
    if (fedBlendIds.has(layer.id) && fedBlendPaths.get(layer.id) !== layer.imagePath) {
      blendStage.removeLayer(layer.id, gl);
      fedBlendIds.delete(layer.id);
      fedBlendPaths.delete(layer.id);
    }
    if (fedBlendIds.has(layer.id) && fedBlendPaths.get(layer.id) === layer.imagePath) continue;
    if (blendPendingPaths.get(layer.id) === layer.imagePath) continue;

    // 失败节流：3s 内不重复读同一坏路径，避免每次参数变化都刷 IPC / 报错。
    const failAt = blendFeedFailAt.get(layer.id);
    if (failAt && Date.now() - failAt < 3000) continue;

    const generation = (blendLoadGeneration.get(layer.id) ?? 0) + 1;
    blendLoadGeneration.set(layer.id, generation);
    blendPendingPaths.set(layer.id, layer.imagePath);
    let bmp: ImageBitmap | null = null;
    try {
      bmp = await loadLayerBitmap(layer.imagePath);
      // 同一图层或 GL 上下文的旧加载结果：关闭位图并丢弃，不能让过期协程覆盖新图。
      if (epoch !== blendEpoch || blendLoadGeneration.get(layer.id) !== generation) {
        bmp.close();
        bmp = null;
        continue;
      }
      const still = store.params.blend?.layers.find((l) => l.id === layer.id);
      if (!still || still.imagePath !== layer.imagePath) {
        bmp.close();
        bmp = null;
        continue;
      }
      blendStage.setLayerBitmap(layer.id, gl, bmp);
      fedBlendIds.add(layer.id);
      fedBlendPaths.set(layer.id, layer.imagePath);
      blendFeedFailAt.delete(layer.id);
      bmp.close();
      bmp = null;
      renderer?.setParams(store.params);
    } catch (err) {
      if (bmp) {
        bmp.close();
        bmp = null;
      }
      // 失败绝不能标记为“已喂”；下次参数变化或 3s 后会重试。
      blendFeedFailAt.set(layer.id, Date.now());
      console.warn('[blend] 叠加图层加载失败，稍后自动重试:', layer.imagePath, err);
    } finally {
      if (blendPendingPaths.get(layer.id) === layer.imagePath) {
        blendPendingPaths.delete(layer.id);
      }
    }
  }
}

function feedLut(): void {
  const gl = renderer?.getGLContext();
  if (!gl) return;
  lutStage.setLut(gl, store.lutData);
  // 纹理替换本身不触发渲染，必须让管线带着新 3D 纹理重绘一次
  renderer?.setParams(store.params);
}

// 分析当前画面的主体色（平均色相 + 平均饱和），喂给调色盘做底色与色调锚定。每张图分析一次。
async function analyzeDominant(): Promise<void> {
  if (!renderer) return;
  try {
    const a = await renderer.analyzeImage();
    const { r, g, b } = a.averageColor; // 0~1
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const d = mx - mn;
    let hue = 30; // 近灰时回退中性暖色
    if (d > 1e-4) {
      if (mx === r) hue = ((g - b) / d) % 6;
      else if (mx === g) hue = (b - r) / d + 2;
      else hue = (r - g) / d + 4;
      hue *= 60;
      if (hue < 0) hue += 360;
    }
    // 平均 HSV 饱和通常偏低，做一次温和放大，保证盘底色与色调倾向可见
    const chroma = Math.max(0.14, Math.min(0.95, a.meanSaturation * 1.7));
    store.setDominantColor(hue, chroma);
    editBundle.colorPad.setDominant(hue, chroma);
  } catch {
    /* 分析失败沿用默认主体色 */
  }
}

// ---------- 局部渐变蒙版叠加（多蒙版，PS 式箭头线） ----------
interface GradOverlay {
  id: string;
  x1: number; y1: number; x2: number; y2: number;
  shape: 'line' | 'radial' | 'rect' | 'ellipse';
  /** 选框包围盒（min/max 归一，供 rect / ellipse 绘制；直线与径向不用） */
  bx: number; by: number; bw: number; bh: number;
  r: number; selected: boolean;
}
const gradOverlays = computed<GradOverlay[]>(() => {
  if (isCrop.value) return [];
  const items = store.params.gradations
    .filter(
      (g) =>
        g.enabled &&
        (g.type === 'linear' || g.type === 'radial' || g.type === 'rect' || g.type === 'ellipse')
    )
    .map((g) => {
      const ax = Math.min(g.x1, g.x2) * 100;
      const ay = Math.min(g.y1, g.y2) * 100;
      const bx = Math.max(g.x1, g.x2) * 100;
      const by = Math.max(g.y1, g.y2) * 100;
      return {
        id: g.id,
        x1: g.x1 * 100,
        y1: g.y1 * 100,
        x2: g.x2 * 100,
        y2: g.y2 * 100,
        bx: ax,
        by: ay,
        bw: bx - ax,
        bh: by - ay,
        shape: (g.type === 'radial'
          ? 'radial'
          : g.type === 'rect'
            ? 'rect'
            : g.type === 'ellipse'
              ? 'ellipse'
              : 'line') as GradOverlay['shape'],
        r: Math.hypot(g.x2 - g.x1, g.y2 - g.y1) * 100,
        selected: store.selectedGradId === g.id,
      };
    });
  // 选中项最后绘制，保证重叠蒙版时拖拽命中当前选中的蒙版。
  return items.sort((a, b) => Number(a.selected) - Number(b.selected));
});

function arrowOf(o: GradOverlay): string {
  if (o.shape !== 'line') return '';
  const ang = Math.atan2(o.y2 - o.y1, o.x2 - o.x1);
  const back = ang + Math.PI;
  const wing = 0.42;
  const len = 4.2;
  const p1 = `${o.x2 + Math.cos(back - wing) * len},${o.y2 + Math.sin(back - wing) * len}`;
  const p2 = `${o.x2 + Math.cos(back + wing) * len},${o.y2 + Math.sin(back + wing) * len}`;
  return `${o.x2},${o.y2} ${p1} ${p2}`;
}

/**
 * 拖动状态：记录被拖蒙版 id、模式、按下时指针比例坐标与两端点原值。
 * 端点拖拽 = 端点直接跟随指针（天然对称，向哪个方向都能拖到边界）。
 */
let gradDrag: {
  id: string;
  mode: 'move' | 'p1' | 'p2';
  fx: number;
  fy: number;
  ox1: number;
  oy1: number;
  ox2: number;
  oy2: number;
} | null = null;

function gradClamp(v: number): number {
  return Math.min(1.5, Math.max(-0.5, v));
}

function gradDragMove(e: PointerEvent): void {
  if (!gradDrag) return;
  const g = store.params.gradations.find((x) => x.id === gradDrag!.id);
  if (!g) return;
  const p = stageNorm(e);
  const dx = p.x - gradDrag.fx;
  const dy = p.y - gradDrag.fy;
  if (gradDrag.mode === 'move') {
    g.x1 = gradClamp(gradDrag.ox1 + dx);
    g.y1 = gradClamp(gradDrag.oy1 + dy);
    g.x2 = gradClamp(gradDrag.ox2 + dx);
    g.y2 = gradClamp(gradDrag.oy2 + dy);
  } else if (gradDrag.mode === 'p1') {
    g.x1 = gradClamp(p.x);
    g.y1 = gradClamp(p.y);
  } else {
    g.x2 = gradClamp(p.x);
    g.y2 = gradClamp(p.y);
  }
}

function gradDragUp(): void {
  if (!gradDrag) return;
  gradDrag = null;
  store.endScrub();
}

/** 拖动整条线：平移两端点（同时选中该蒙版） */
function gradMoveStart(id: string, e: PointerEvent): void {
  const g = store.params.gradations.find((x) => x.id === id);
  if (!g) return;
  store.selectGradation(id);
  const p = stageNorm(e);
  gradDrag = { id, mode: 'move', fx: p.x, fy: p.y, ox1: g.x1, oy1: g.y1, ox2: g.x2, oy2: g.y2 };
  store.mutate(() => {}, true);
  (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
}

/** 拖动端点：该端点直接跟随指针 */
function gradEndStart(id: string, which: 'p1' | 'p2', e: PointerEvent): void {
  const g = store.params.gradations.find((x) => x.id === id);
  if (!g) return;
  store.selectGradation(id);
  const p = stageNorm(e);
  gradDrag = { id, mode: which, fx: p.x, fy: p.y, ox1: g.x1, oy1: g.y1, ox2: g.x2, oy2: g.y2 };
  store.mutate(() => {}, true);
  (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
}

// ---------- 分屏对比 / 剪裁警告 ----------
function splitDragStart(e: PointerEvent): void {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const move = (ev: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    store.setSplitX((ev.clientX - r.left) / r.width);
    renderer?.setSplit(true, store.splitX);
    renderer?.repaint();
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  move(e);
}

watch(
  () => store.splitCompare,
  (v) => {
    renderer?.setSplit(v, store.splitX);
    renderer?.repaint();
  }
);
watch(
  () => store.splitX,
  (x) => {
    renderer?.setSplit(store.splitCompare, x);
    renderer?.repaint();
  }
);
watch(
  () => store.clipWarn,
  (on) => {
    if (clipTimer !== null) {
      window.clearInterval(clipTimer);
      clipTimer = null;
    }
    if (on) {
      const refresh = () => {
        if (clipCanvasRef.value && renderer) renderer.renderClipMask(clipCanvasRef.value);
      };
      refresh();
      clipTimer = window.setInterval(refresh, 500);
    }
  }
);

// ---------- 修饰工具光标 ----------
const retouchCursor = ref<{ x: number; y: number } | null>(null);
const retouchDragSrc = ref<{ x: number; y: number } | null>(null);
/** 液化笔刷光圈位置（归一化舞台坐标）。液化此前完全没有光标，用户看不见笔刷多大 */
const liquifyCursor = ref<{ x: number; y: number } | null>(null);

function onViewportHover(e: PointerEvent): void {
  // 液化：笔刷光圈
  if (store.liquifyActive && !isCrop.value) {
    liquifyCursor.value = stageNorm(e);
  } else if (liquifyCursor.value) {
    liquifyCursor.value = null;
  }
  if (!store.retouchActive || isCrop.value) {
    if (retouchCursor.value) retouchCursor.value = null;
    return;
  }
  retouchCursor.value = stageNorm(e);
}
function onViewportLeave(): void {
  retouchCursor.value = null;
  retouchDragSrc.value = null;
  liquifyCursor.value = null;
}

/**
 * 液化笔刷光圈：直径 = liquifyBrushSize（文档像素）→ 舞台百分比。
 * 修饰笔刷的半径是归一化的，液化是文档像素，必须乘「舞台长边 / 图像长边」换算。
 */
const liquifyBrushStyle = computed<Record<string, string> | null>(() => {
  const c = liquifyCursor.value;
  if (!c) return null;
  const w = stageBaseSize.w || 1;
  const h = stageBaseSize.h || 1;
  const iw = store.meta?.origWidth || w;
  const ih = store.meta?.origHeight || h;
  const pxToStage = Math.max(w, h) / (Math.max(iw, ih) || 1);
  const r = (store.liquifyBrushSize / 2) * pxToStage;
  return {
    left: `${c.x * 100}%`,
    top: `${c.y * 100}%`,
    width: `${((2 * r) / w) * 100}%`,
    height: `${((2 * r) / h) * 100}%`,
    transform: 'translate(-50%, -50%)',
  };
});

/** 归一化圆 → 舞台百分比定位（半径按长边计，故横竖百分比不同） */
function circleStyle(x: number, y: number, rNorm: number): Record<string, string> {
  const w = stageBaseSize.w || 1;
  const h = stageBaseSize.h || 1;
  const r = rNorm * Math.max(w, h);
  return {
    left: `${x * 100}%`,
    top: `${y * 100}%`,
    width: `${((2 * r) / w) * 100}%`,
    height: `${((2 * r) / h) * 100}%`,
    transform: 'translate(-50%, -50%)',
  };
}

const brushStyle = computed(() => {
  const c = retouchCursor.value;
  return c ? circleStyle(c.x, c.y, store.retouchRadius) : null;
});
const anchorStyle = computed(() => {
  const a = store.retouchAnchor;
  return a && store.retouchKind === 'clone' ? circleStyle(a.x, a.y, 0.006) : null;
});
const dragSrcStyle = computed(() => {
  const s = retouchDragSrc.value;
  return s ? circleStyle(s.x, s.y, 0.006) : null;
});
/** 拖动中「实际在从哪儿取像素」的位置 = 光标 + 当前笔的取样偏移 */
function liveSrcOf(x: number, y: number): { x: number; y: number } | null {
  const sts = store.params.retouch.strokes;
  const st = sts[sts.length - 1];
  if (!st || st.kind !== 'clone') return null;
  return { x: x + st.dx, y: y + st.dy };
}

// ---------- 缩放 / 平移 ----------
// 与 camera-watermark 完全一致：以鼠标指针为不动点缩放（transform-origin 为舞台中心）
const MIN_SCALE = 0.1;
const MAX_SCALE = 16;

function onWheel(e: WheelEvent): void {
  if (!store.hasImage) return;
  const vp = vpRef.value;
  if (!vp) return;
  const v = store.view;
  const old = v.scale;
  // 步进对齐 camera-watermark：上滚 ×1.1，下滚 ×0.9
  const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, old * (e.deltaY < 0 ? 1.1 : 0.9)));
  if (next === old) return;
  const r = fitRect.value;
  if (!r) return;
  const viewRect = vp.getBoundingClientRect();
  // 指针相对「舞台未缩放中心」的偏移
  const sx = e.clientX - viewRect.left - (r.x + r.w / 2);
  const sy = e.clientY - viewRect.top - (r.y + r.h / 2);
  const k = next / old;
  // 保持指针下的内容点不动：pan = s - k*(s - pan)
  v.tx = sx - k * (sx - v.tx);
  v.ty = sy - k * (sy - v.ty);
  v.scale = next;
}

function onViewportContextMenu(e: MouseEvent): void {
  // AI 蒙版/移除时右键用于背景点或橡皮擦，屏蔽浏览器菜单
  if (ai.mode === 'masking' || ai.mode === 'inpaint') e.preventDefault();
}

function onViewportPointerDown(e: PointerEvent): void {
  // AI 智能蒙版：点选工具左键=前景(或当前标签)/右键=背景；笔刷工具拖动直接加减选区
  if (ai.mode === 'masking') {
    if (isCrop.value) return;
    e.preventDefault();
    const p = stageNorm(e);
    if (ai.maskTool === 'point') {
      ai.addPoint(p.x, p.y, e.button === 2 ? 0 : ai.pointLabel);
    } else {
      ai.brushBegin(p.x, p.y, e.button === 2 ? 0 : undefined);
      bindStroke(e, (ev) => {
        const q = stageNorm(ev);
        ai.brushAdd(q.x, q.y);
      }, () => ai.brushEnd());
    }
    return;
  }
  // AI 生成式移除：左键拖动涂抹移除区，右键拖动用橡皮还原
  if (ai.mode === 'inpaint') {
    if (isCrop.value) return;
    e.preventDefault();
    const p = stageNorm(e);
    ai.inpaintBegin(p.x, p.y, e.button === 2 ? 0 : undefined);
    bindStroke(e, (ev) => {
      const q = stageNorm(ev);
      ai.inpaintAdd(q.x, q.y);
    });
    return;
  }
  if (e.button === 2) return;
  // 液化 / 身形塑形：在画布上按住拖动即绘制一笔位移（笔刷中心跟随指针）
  if (store.liquifyActive) {
    if (isCrop.value) return;
    e.preventDefault();
    const p = stageNorm(e);
    store.liquifyBeginStroke(p.x, p.y);
    bindStroke(
      e,
      (ev) => {
        const q = stageNorm(ev);
        store.liquifyAddPoint(q.x, q.y);
      },
      () => store.liquifyEndStroke()
    );
    return;
  }
  // 修饰（仿制图章 / 污点修复）：Alt+点击取样，之后在画布上拖动落笔
  if (store.retouchActive) {
    if (isCrop.value) return;
    if (e.button === 2) return;
    e.preventDefault();
    const p = stageNorm(e);
    // 未取样时的首次点击也当作取样，避免用户不知道要 Alt
    if (store.retouchKind === 'clone' && (e.altKey || !store.retouchAnchor)) {
      store.setRetouchAnchor(p.x, p.y);
      return;
    }
    store.retouchBeginStroke(p.x, p.y);
    bindStroke(
      e,
      (ev) => {
        const q = stageNorm(ev);
        retouchCursor.value = q;
        retouchDragSrc.value = liveSrcOf(q.x, q.y);
        store.retouchAddPoint(q.x, q.y);
      },
      () => {
        store.retouchEndStroke();
        retouchDragSrc.value = null;
      }
    );
    return;
  }
  // 画笔蒙版：在画布上按住拖动，按一次笔画进入撤销栈
  if (store.paintBrushId) {
    e.preventDefault();
    const id = store.paintBrushId;
    const p = stageNorm(e);
    store.brushBeginStroke(id, p.x, p.y);
    const move = (ev: PointerEvent) => {
      const q = stageNorm(ev);
      store.brushAddPoint(id, q.x, q.y);
    };
    const up = () => {
      store.brushEndStroke();
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return;
  }
  // 吸管取样（白平衡 / 取色限定器）：点击取样，不触发平移
  if (store.pickerActive || store.qualifierPicker || store.levelsPicker) {
    if (isCrop.value) {
      store.cancelPicker();
      return;
    }
    const canvas = canvasRef.value;
    if (canvas && renderer) {
      const rect = canvas.getBoundingClientRect();
      const scale = store.view.scale || 1;
      // rect 含舞台 CSS transform scale，换回布局坐标再映射纹理
      const c = renderer.pickColor((e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale);
      if (c) {
        if (store.pickerActive) store.applyWhiteBalance(c.r, c.g, c.b);
        else if (store.qualifierPicker) store.applyQualifierHue(c.r, c.g, c.b);
        else store.applyLevelsSample(c.r, c.g, c.b);
      }
    }
    return;
  }
  if (isCrop.value) return;
  const vp = vpRef.value;
  if (!vp) return;
  const startX = e.clientX;
  const startY = e.clientY;
  const origTx = store.view.tx;
  const origTy = store.view.ty;
  panning.value = true;
  (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  const move = (ev: PointerEvent) => {
    store.view.tx = origTx + ev.clientX - startX;
    store.view.ty = origTy + ev.clientY - startY;
  };
  const up = () => {
    panning.value = false;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

// ---------- 裁剪 ----------
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
type HandleName = (typeof HANDLES)[number];
const cropDraft = reactive({ x: 0, y: 0, w: 1, h: 1 });
let cropDrag:
  | { kind: 'draw' | 'move' | 'handle'; handle?: HandleName; sx: number; sy: number; orig: typeof cropDraft }
  | null = null;

const cropBoxStyle = computed(() => ({
  left: `${cropDraft.x * 100}%`,
  top: `${cropDraft.y * 100}%`,
  width: `${cropDraft.w * 100}%`,
  height: `${cropDraft.h * 100}%`,
}));

function stageNorm(e: PointerEvent): { x: number; y: number } {
  const el = canvasRef.value;
  if (!el) return { x: 0, y: 0 };
  const r = el.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
    y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
  }
}

/** 归一化笔画点 → SVG polyline points（百分比坐标） */
function strokePoints(pts: Array<[number, number]>): string {
  return pts.map(([x, y]) => `${x * 100},${y * 100}`).join(' ');
}

/** 绑定一次「按下-拖动-抬起」的连续笔画回调（返回的 up 用于注销） */
function bindStroke(
  e: PointerEvent,
  onMove: (ev: PointerEvent) => void,
  onUp?: () => void
): void {
  const move = (ev: PointerEvent): void => onMove(ev);
  const up = (): void => {
    onUp?.();
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  void e;
}

function startCropDrag(e: PointerEvent, kind: 'draw' | 'move' | 'handle', handle?: HandleName): void {
  const p = stageNorm(e);
  cropDrag = { kind, handle, sx: p.x, sy: p.y, orig: { ...cropDraft } };
  const move = (ev: PointerEvent) => onCropDrag(ev);
  const up = () => {
    cropDrag = null;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}
function cropDrawStart(e: PointerEvent): void {
  const p = stageNorm(e);
  Object.assign(cropDraft, { x: p.x, y: p.y, w: 0.001, h: 0.001 });
  startCropDrag(e, 'draw');
}
function cropMoveStart(e: PointerEvent): void {
  startCropDrag(e, 'move');
}
function cropHandleStart(e: PointerEvent, h: HandleName): void {
  startCropDrag(e, 'handle', h);
}

function constrainAspect(d: { x: number; y: number; w: number; h: number }): void {
  const a = store.cropAspect;
  if (!a || !stageBaseSize.w) return;
  // 归一化坐标下的屏幕宽高比换算
  const target = a * (stageBaseSize.h / stageBaseSize.w);
  d.h = d.w / target;
}

/** 计算指定比例下、居中且尽量大的裁剪框（归一化，左上原点） */
function centeredLargestBox(): { x: number; y: number; w: number; h: number } {
  const a = store.cropAspect;
  if (!a || !stageBaseSize.w) return { x: 0, y: 0, w: 1, h: 1 };
  // 归一化框的 宽/高 = 目标比例 × (图高/图宽)
  const normWH = a * (stageBaseSize.h / stageBaseSize.w);
  let w: number;
  let h: number;
  if (normWH >= 1) { w = 1; h = 1 / normWH; } else { h = 1; w = normWH; }
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

function onCropDrag(e: PointerEvent): void {
  if (!cropDrag) return;
  const p = stageNorm(e);
  const o = cropDrag.orig;
  const d = { ...cropDraft };
  if (cropDrag.kind === 'draw') {
    d.x = Math.min(cropDrag.sx, p.x);
    d.y = Math.min(cropDrag.sy, p.y);
    d.w = Math.abs(p.x - cropDrag.sx);
    d.h = Math.abs(p.y - cropDrag.sy);
    constrainAspect(d);
  } else if (cropDrag.kind === 'move') {
    let nx = o.x + (p.x - cropDrag.sx);
    let ny = o.y + (p.y - cropDrag.sy);
    nx = Math.min(1 - o.w, Math.max(0, nx));
    ny = Math.min(1 - o.h, Math.max(0, ny));
    d.x = nx;
    d.y = ny;
  } else {
    const h = cropDrag.handle!;
    let { x, y, w, h: hh } = o;
    const dx = p.x - cropDrag.sx;
    const dy = p.y - cropDrag.sy;
    if (h.includes('w')) { x = o.x + dx; w = o.w - dx; }
    if (h.includes('e')) { w = o.w + dx; }
    if (h.includes('n')) { y = o.y + dy; hh = o.h - dy; }
    if (h.includes('s')) { hh = o.h + dy; }
    // 翻转保护
    if (w <= 0.005) { w = 0.005; if (h.includes('w')) x = o.x + o.w - 0.005; }
    if (hh <= 0.005) { hh = 0.005; if (h.includes('n')) y = o.y + o.h - 0.005; }
    d.x = x; d.y = y; d.w = w; d.h = hh;
  }
  Object.assign(cropDraft, d);
}

function applyCrop(): void {
  if (cropDraft.w < 0.02 || cropDraft.h < 0.02) {
    store.setMode('edit');
    return;
  }
  store.mutate((p: EditParams) => {
    p.geometry.x = cropDraft.x;
    p.geometry.y = cropDraft.y;
    p.geometry.width = cropDraft.w;
    p.geometry.height = cropDraft.h;
  });
  store.setMode('edit');
}
function cancelCrop(): void {
  store.setMode('edit');
}

// ---------- 生命周期 / watch ----------
function onKey(e: KeyboardEvent): void {
  if ((store.pickerActive || store.qualifierPicker) && e.key === 'Escape') {
    store.cancelPicker();
    return;
  }
  if (!isCrop.value) return;
  if (e.key === 'Escape') cancelCrop();
  if (e.key === 'Enter') applyCrop();
}

// canvas 受 v-if="hasImage && fitRect" 控制，首帧无图时并不存在；
// 因此 renderer 必须在 canvas 真正挂载后懒初始化，否则用户首次打开图片画布会空白
function ensureRenderer(): boolean {
  if (renderer) return true;
  if (!ImageRenderer.isSupported()) {
    webglFailed.value = true;
    return false;
  }
  if (!canvasRef.value) return false;
  try {
    renderer = new ImageRenderer(canvasRef.value);
  } catch (err) {
    console.error(err);
    webglFailed.value = true;
    return false;
  }
  renderer.onRestored(() => {
    // 上下文丢失时 BlendStage 已释放纹理；清空喂入缓存，恢复后必须重新上传全部图层。
    blendEpoch += 1;
    fedBlendIds.clear();
    fedBlendPaths.clear();
    blendLoadGeneration.clear();
    blendPendingPaths.clear();
    blendFeedFailAt.clear();
    applyStages();
    // AI 像素结果位图随上下文失效，恢复后用最近提交位图重新喂 AiStage
    ai.resinkLast();
    if (store.rawSource) {
      fedRawSource = null; feedingRawSource = null;
      void syncRendererImage().catch(() => store.reportRawRender('rgba8-fallback', 'raw-context-restore-failed'));
    }
  });
  // 直方图 / 示波器：出图后节流推送「调色后」的降采样像素，两个组件共享同一次 readback
  renderer.onAnalysis(publishScopeFrame);
  renderer.setAnalysisEnabled(scopeAnalysisNeeded.value);
  // 供水印工作室 / 离屏合成获取「调色后无水印」底图
  store.registerEditedCapture(() => renderer?.captureEdited(2000) ?? '');
  // 自动优化分析当前预览纹理
  store.registerAnalyzeCapture(() => renderer?.analyzeImage() ?? Promise.reject(new Error('renderer not ready')));
  store.registerRawRendererPreflight(async (candidate, preview) => {
    if (!candidate.source) return;
    if (!(await ensureRendererWhenReady()) || !renderer) throw new Error('RAW renderer unavailable');
    await renderer.preflightRawSource({
      manifest: { ...candidate.source.manifest, tiles: candidate.source.manifest.tiles.map(tile => ({ ...tile })) },
      preview,
      readTile: (entryId, tileId) => window.api.readRawTile(entryId, tileId),
    });
  });
  // AI 像素修复输入：几何后、调色前（AiStage 前）的正向位图；预览长边 1280 提速，人像导出可传更大值
  store.registerAiInputCapture((maxEdge = 1280) => renderer?.captureAtStage(maxEdge, 'geometry') ?? null);
  // AI 像素结果回灌：位图交给 AiStage 并触发一帧渲染（null 清空）
  store.registerAiResultSink((bmp) => {
    if (!renderer) return;
    const gl = renderer.getGLContext();
    if (!gl) return;
    editBundle.ai.setResultBitmap(gl, bmp);
    renderer.setParams(store.params);
  });
  applyStages();
  feedLut();
  renderer.setParams(store.params);
  renderer.setCompareOriginal(store.showOriginal);
  // 物理像素密度随视图缩放联动（放大时 canvas 缓冲区跟着变大，否则放大只是拉伸位图）
  renderer.setView(store.view.scale);
  return true;
}

let mounted = false;
let rendererReadyPromise: Promise<boolean> | null = null;
// 已喂给 renderer 的预览位图与正在喂入的位图：用于跨 watch / ResizeObserver 去重，避免重复建图
let fedBitmap: ImageBitmap | null = null;
let feedingBitmap: ImageBitmap | null = null;

/**
 * canvas 受 v-if="hasImage && fitRect" 控制，而 fitRect 依赖 ResizeObserver 首次回调
 * 给出的 viewportSize。会话恢复（启动即还原上次图片）可能早于布局，单次 nextTick 时
 * canvas 尚未挂载，旧逻辑一次失败后再无重试，renderer 永不初始化、AI 取图回调永不注册。
 * 这里逐帧等待 canvas 挂载并初始化 renderer，多个调用方共享同一个 promise。
 */
function ensureRendererWhenReady(): Promise<boolean> {
  if (renderer) return Promise.resolve(true);
  if (rendererReadyPromise) return rendererReadyPromise;
  rendererReadyPromise = (async () => {
    for (let i = 0; i < 600 && mounted; i++) {
      if (renderer) return true;
      // 主动同步视口尺寸：页面 hidden / 窗口最小化时 ResizeObserver 与 rAF 都可能不触发，
      // 不能只依赖它们，否则会话恢复早于布局时 fitRect 永不成立、renderer 永不初始化。
      const vp = vpRef.value;
      if (vp && (viewportSize.w !== vp.clientWidth || viewportSize.h !== vp.clientHeight)) {
        viewportSize.w = vp.clientWidth;
        viewportSize.h = vp.clientHeight;
      }
      // nextTick（微任务，hidden 也执行）让 v-if 的 canvas 完成挂载
      await nextTick();
      if (canvasRef.value && ensureRenderer()) return true;
      // 可见时跟帧；隐藏时降级 setTimeout（rAF 在后台会被暂停）
      await new Promise<void>((resolve) => {
        if (document.visibilityState === 'visible') requestAnimationFrame(() => resolve());
        else setTimeout(resolve, 30);
      });
    }
    return !!renderer;
  })();
  void rendererReadyPromise.finally(() => {
    rendererReadyPromise = null;
  });
  return rendererReadyPromise;
}

// ---------- 按需高清（放大看清细节） ----------
// 导入时预览被压到长边 2000，放大后只有插值模糊。这里按「视口真正需要的像素」
// 从源字节重新解码更高级别的位图替换输入纹理，整图归一化语义不变，Stage 无需改动。
const detailState = reactive({ edge: 0, loading: false });
/** 当前生效的高清位图（本体由 detailSource 缓存持有）与其对应的基础预览位图 */
let detailBitmap: ImageBitmap | null = null;
let detailBase: ImageBitmap | null = null;
let detailTimer: number | null = null;
let detailToken = 0;
let fedRawSource: object | null = null;
let feedingRawSource: object | null = null;

function releaseDetail(): void {
  detailBitmap = null;
  detailBase = null;
  detailState.edge = 0;
}

/** 视口实际需要的输入长边（物理像素，含 DPR 与裁剪缩放比） */
function requiredEdge(): number {
  const r = fitRect.value;
  if (!r || !renderer || !viewportSize.w) return 0;
  const dpr = window.devicePixelRatio || 1;
  const input = renderer.getInputSize();
  const out = renderer.getOutputSize();
  // 放大后图像大于视口，只有视口那块需要真实像素
  const visibleCss = Math.min(r.w * store.view.scale, viewportSize.w);
  // 裁剪会让输出小于输入，换算回输入侧所需像素
  const ratio = out.width > 0 ? input.width / out.width : 1;
  return visibleCss * dpr * ratio;
}

/** 防抖调度：连续滚轮缩放只在停下后解码一次，避免反复重建纹理 */
function scheduleDetail(immediate = false): void {
  if (detailTimer !== null) {
    window.clearTimeout(detailTimer);
    detailTimer = null;
  }
  const run = (): void => {
    detailTimer = null;
    void ensureDetail();
  };
  if (immediate) run();
  else detailTimer = window.setTimeout(run, 220);
}

async function ensureDetail(): Promise<void> {
  // A committed float source must never be replaced by embedded-JPEG detail.
  if (store.rawSource) return;
  if (!renderer || !mounted) return;
  const base = store.previewBitmap;
  if (!base) return;
  const input = renderer.getInputSize();
  const curEdge = Math.max(input.width, input.height);
  const maxEdge = detailMaxEdge();
  if (maxEdge <= 0) return;
  const need = requiredEdge();
  detailState.edge = curEdge;
  // 已满足需求（留 5% 余量避免反复升级）或已到源上限
  if (need <= curEdge * 1.05 || curEdge >= maxEdge) return;

  const token = ++detailToken;
  detailState.loading = true;
  try {
    const res = await acquireDetail(need);
    if (!res || store.rawSource || token !== detailToken || !mounted || !renderer || store.previewBitmap !== base) return;
    // renderer 会 close 喂入的位图，缓存本体必须克隆后交付
    const clone = await createImageBitmap(res.bitmap);
    if (store.rawSource || token !== detailToken || !mounted || !renderer || store.previewBitmap !== base) {
      clone.close();
      return;
    }
    renderer.trimPool();
    renderer.setInputImage(clone);
    detailBitmap = res.bitmap;
    detailBase = base;
    detailState.edge = res.edge;
    fedBitmap = detailBitmap; // 让 syncRendererImage 的位图去重认这份高清位图
    refreshStageSize();
    renderer.setView(store.view.scale);
  } catch (err) {
    console.warn('[detail] 高清解码失败，沿用当前预览:', err);
  } finally {
    if (token === detailToken) detailState.loading = false;
  }
}

/**建好 renderer 后把当前预览位图喂入（带去重）；watch 与 ResizeObserver 兜底共用。 */
async function syncRendererImage(): Promise<void> {
  const bmp = store.previewBitmap;
  if (!bmp) return;
  const raw = store.rawSource;
  if (raw) {
    if (!(await ensureRendererWhenReady()) || store.rawSource !== raw || !renderer) return;
    if (fedRawSource === raw || feedingRawSource === raw) return;
    feedingRawSource = raw;
    const activeRenderer = renderer;
    try {
      await activeRenderer.setRawSource({ manifest: raw.manifest, preview: bmp,
        readTile: (entryId, tileId) => window.api.readRawTile(entryId, tileId) });
      if (store.rawSource !== raw || renderer !== activeRenderer || !mounted) return;
      fedRawSource = raw; fedBitmap = null;
      const decision = activeRenderer.getRawRenderDecision();
      if (decision) store.reportRawRender(decision.mode, decision.reason);
      refreshStageSize();
    } catch {
      if (store.rawSource !== raw || renderer !== activeRenderer || !mounted) return;
      store.reportRawRender('rgba8-fallback', 'raw-render-unavailable');
      const fallback = await createImageBitmap(bmp);
      if (store.rawSource !== raw || renderer !== activeRenderer || !mounted) { fallback.close(); return; }
      activeRenderer.setInputImage(fallback); fedRawSource = raw;
    } finally { if (feedingRawSource === raw) feedingRawSource = null; }
    return;
  }
  if (fedRawSource || feedingRawSource) {
    fedRawSource = null; feedingRawSource = null; fedBitmap = null; ++detailToken;
  }
  // 高清已生效时用高清位图重建纹理（上下文恢复 / fitRect 兜底触发），否则会掉回 2000 预览
  const target = detailBitmap && detailBase === bmp ? detailBitmap : bmp;
  if (target !== bmp) {
    // 高清路径：直接交付克隆，避免与上面的去重逻辑重复
    if (fedBitmap === target) return;
    feedingBitmap = target;
    try {
      const clone = await createImageBitmap(target);
      if (!mounted || !renderer) {
        clone.close();
        return;
      }
      renderer.setInputImage(clone);
      fedBitmap = target;
      refreshStageSize();
    } finally {
      feedingBitmap = null;
    }
    return;
  }
  // 仅在首帧布局尚未解锁时用位图尺寸引导；之后舞台比例统一由 refreshStageSize 按输出尺寸维护。
  // 不能每次无条件重写为位图全尺寸，否则会与 refreshStageSize 的裁剪输出尺寸经 watch(fitRect) 形成无限振荡（满核 + 内存暴涨）。
  if (!stageBaseSize.w) {
    stageBaseSize.w = bmp.width;
    stageBaseSize.h = bmp.height;
  }
  if (!(await ensureRendererWhenReady())) return;
  if (fedBitmap === bmp || feedingBitmap === bmp) {
    return;
  }
  feedingBitmap = bmp;
  let clone: ImageBitmap | null = null;
  try {
    clone = await createImageBitmap(bmp);
    if (!mounted || !renderer) {
      clone.close();
      return;
    }
    renderer.setInputImage(clone);
    fedBitmap = bmp;
    refreshStageSize();
    void analyzeDominant();
  } finally {
    feedingBitmap = null;
  }
}

/**
 * 渲染器自愈：WebGL 上下文丢失后长时间未恢复（GPU 进程崩溃 / 驱动 TDR）时，
 * 同一个 canvas 元素再 getContext 只会拿回那个已失效的上下文，必须换一个 canvas 元素重建。
 * 这里自增 renderEpoch 让 v-if 内的 canvas 重新挂载，再重跑初始化与喂图。
 * 没有这层兜底时，该场景表现为「画布永久全黑、UI 正常、控制台无报错」。
 */
function rebuildRenderer(): void {
  const now = performance.now();
  if (now - lastRebuildAt < 5000) return; // 重建本身要时间，防抖避免连环触发
  lastRebuildAt = now;
  console.warn('[canvas] WebGL 上下文丢失后未恢复，重建渲染器');
  const old = renderer;
  renderer = null;
  // 旧渲染器的纹理即将失效，直方图/示波器不能继续显示它的输出
  clearScopeFrame();
  fedBitmap = null;
  feedingBitmap = null;
  fedRawSource = null; feedingRawSource = null;
  detailBitmap = null;
  detailBase = null;
  try {
    old?.destroy();
  } catch (err) {
    console.warn('[canvas] 旧渲染器销毁失败（忽略）:', err);
  }
  renderEpoch.value += 1; // 换 canvas 元素
  void nextTick(() => {
    void ensureRendererWhenReady()
      .then(() => syncRendererImage())
      .then(() => {
        refreshStageSize();
        scheduleDetail();
      })
      .catch((err) => console.error('[canvas] 渲染器重建后喂图失败:', err));
  });
}

onMounted(() => {
  mounted = true;
  window.addEventListener('pointermove', gradDragMove);
  window.addEventListener('pointerup', gradDragUp);
  window.addEventListener('pointercancel', gradDragUp);
  resizeObserver = new ResizeObserver(() => {
    if (!vpRef.value) return;
    const prevW = viewportSize.w;
    viewportSize.w = vpRef.value.clientWidth;
    viewportSize.h = vpRef.value.clientHeight;
    nextTick(() => renderer?.resize());
    // 首次布局回调给出 viewportSize 后 fitRect 才成立：若启动时已在还原图片，
    // 借此兜底完成 renderer 初始化与喂图（syncRendererImage 内部按位图去重）。
    if (!prevW && store.hasImage)
      void syncRendererImage().catch((err) => console.error('[canvas] 布局兜底喂图失败:', err));
    else nextTick(() => renderer?.resize());
  });
  if (vpRef.value) resizeObserver.observe(vpRef.value);
  window.addEventListener('keydown', onKey);
  void ensureRendererWhenReady();
  // 渲染器健康看门狗：上下文丢失且 3s 内未恢复（GPU 进程崩溃 / 驱动 TDR）→ 重建 canvas + renderer。
  // 没有这层兜底，该场景就是「画布永久全黑、UI 正常、控制台无报错」。
  healthTimer = window.setInterval(() => {
    if (!mounted || !renderer || !store.previewBitmap) return;
    if (renderer.isDead()) rebuildRenderer();
  }, 1500);
});

onUnmounted(() => {
  mounted = false;
  if (healthTimer !== null) {
    window.clearInterval(healthTimer);
    healthTimer = null;
  }
  if (detailTimer !== null) {
    window.clearTimeout(detailTimer);
    detailTimer = null;
  }
  releaseDetail();
  releaseDetailSource();
  window.removeEventListener('pointermove', gradDragMove);
  window.removeEventListener('pointerup', gradDragUp);
  window.removeEventListener('pointercancel', gradDragUp);
  if (clipTimer !== null) window.clearInterval(clipTimer);
  resizeObserver?.disconnect();
  window.removeEventListener('keydown', onKey);
  store.registerEditedCapture(null);
  store.registerAnalyzeCapture(null);
  store.registerRawRendererPreflight(null);
  store.registerAiInputCapture(null);
  store.registerAiResultSink(null);
  renderer?.destroy();
  renderer = null;
  clearScopeFrame();
  fedBitmap = null;
  feedingBitmap = null;
  editBundle.dispose();
});

// 隐藏的右侧面板仍会保留组件实例；只让实际可见的直方图/示波器请求 GPU readback。
watch(
  scopeAnalysisNeeded,
  (needed) => {
    renderer?.setAnalysisEnabled(needed);
    if (!needed) clearScopeFrame();
  },
  { immediate: true }
);

// 输入图切换：克隆一份 bitmap 给 renderer（renderer 销毁纹理时会 close）。
// 经 syncRendererImage 逐帧等待 v-if 的 canvas 挂载，避免会话恢复早于布局时 renderer 死锁。
watch(
    () => [store.previewBitmap, store.rawSource] as const,
  () => {
    // 换图：旧高清缓存作废，按新的源字节重新配置（RAW 解拜耳后也会走到这里）
    releaseDetail();
    // 关图时不能让直方图/示波器留着上一张的分布（换图时新帧会自然覆盖）
    if (!store.previewBitmap) clearScopeFrame();
    configureDetailSource(store.sourceBuffer, store.meta, store.imageName);
    void syncRendererImage()
      .then(() => scheduleDetail())
      .catch((err) => console.error('[canvas] 换图喂图失败:', err));
  }
);

// 放大 / 缩小：先按当前纹理重设物理密度，再按需升级到更高分辨率的源
watch(
  () => store.view.scale,
  (s) => {
    renderer?.setView(s);
    scheduleDetail();
  }
);

// 确定性兜底：fitRect 依赖 viewportSize（ResizeObserver）与 stageBaseSize（图片尺寸），
// 二者齐备、v-if 的 canvas 挂载后必然触发一次；据此完成 renderer 初始化与喂图，
// 不依赖固定轮询时长，页面 hidden / 慢会话恢复下也能闭环（syncRendererImage 按位图去重）。
watch(
  fitRect,
  (r) => {
    if (r && store.previewBitmap) {
      void syncRendererImage().catch((err) => console.error('[canvas] fitRect 兜底喂图失败:', err));
      scheduleDetail();
    }
  }
);

watch(
  () => store.params,
  () => {
    renderer?.setParams(store.params);
    refreshStageSize();
    // 新增叠加图层时增量喂入位图（内部按 id 去重，已喂入则空转）
    void feedBlendLayers();
    // 调色/几何/LUT 变化后，防抖让 camera-watermark 按新底图重建水印预览
    if (store.params.watermark?.enabled) store.scheduleWmPreview();
  },
  { deep: true }
);

// 叠加层相对 LUT 的位置变化：重组管线顺序
watch(
  () => store.params.blend?.position,
  () => {
    if (!isCrop.value) applyStages();
  }
);

// 水印整图预览替换时（应用工作室 / 离屏重建完成）刷新舞台比例
watch(
  () => store.wmPreviewUrl,
  (url) => {
    if (!url) {
      wmNatural.w = 0;
      wmNatural.h = 0;
      refreshStageSize();
    }
  }
);

// LUT 异步加载/替换到位后：先把 3D 纹理上传并重绘，再按新底图重建水印整图预览。
// 关键：内置 LUT 首次为动态 import，可能晚于 params deep watch 的 500ms 防抖，
// 必须在 LUT 真正上屏后再 schedule 一次，否则水印图会停留在「无 LUT 底图」上。
watch(
  () => [store.lutVersion, store.lutData] as const,
  () => {
    feedLut();
    if (store.params.watermark?.enabled) store.scheduleWmPreview();
  }
);
watch(
  () => store.showOriginal,
  (v) => renderer?.setCompareOriginal(v)
);
watch(
  () => store.mode,
  () => {
    if (isCrop.value) {
      // 固定比例下直接给居中最大框做实时预览；自由模式沿用当前裁剪几何
      const box = store.cropAspect
        ? centeredLargestBox()
        : {
            x: store.params.geometry.x,
            y: store.params.geometry.y,
            w: store.params.geometry.width,
            h: store.params.geometry.height,
          };
      Object.assign(cropDraft, box);
    }
    applyStages();
  }
);
// 已在裁剪中切换比例：立即刷新为该比例的居中最大框
watch(
  () => store.cropAspect,
  () => {
    if (isCrop.value) Object.assign(cropDraft, centeredLargestBox());
  }
);

// 智能蒙版会话内实时预览：分割结果 + 选区调整量（曝光/色温/色调）实时注入
// GradationStage 的会话通道（走 GL、不进撤销栈/工程）；退出/应用后由正式蒙版层接管。
watch(
  () =>
    [
      ai.mode,
      ai.previewMask,
      ai.sessionAdj.exposure,
      ai.sessionAdj.temperature,
      ai.sessionAdj.tint,
      isCrop.value,
    ] as const,
  () => {
    const g = editBundle.gradation;
    if (!g) return;
    if (ai.mode === 'masking' && ai.previewMask && !isCrop.value) {
      g.setSession(ai.previewMask, {
        exposure: ai.sessionAdj.exposure,
        temperature: ai.sessionAdj.temperature,
        tint: ai.sessionAdj.tint,
      });
    } else {
      g.clearSession();
    }
    // 必须重跑整条管线（repaint 只 blit 旧纹理，不会执行会话 pass）
    renderer?.renderPreview();
  },
  { flush: 'post' }
);
</script>

<style scoped>
.canvas-viewport {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  contain: layout style;
  border: 0.5px solid rgba(255, 255, 255, 0.06);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
}
.canvas-viewport.grabbing {
  cursor: grabbing;
}
.canvas-viewport.picking {
  cursor: crosshair;
}
/* 不隐藏系统光标：修饰层还没拿到首个 pointermove 时笔刷圈是空的，
   cursor:none 会让用户完全找不到指针 */
.canvas-viewport.retouching {
  cursor: crosshair;
}
.stage {
  position: absolute;
  transform-origin: center center;
  /* 不做补间：滚轮/拖拽需逐帧跟手，补间会产生黏滞和锚点漂移 */
  box-shadow: 0 12px 60px rgba(0, 0, 0, 0.6);
}
.gl-canvas {
  width: 100%;
  height: 100%;
  display: block;
  border-radius: 2px;
}
.clip-overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.canvas-viewport.ai-picking {
  cursor: crosshair;
}
.ai-overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  mix-blend-mode: normal;
  opacity: 1;
  transition: opacity 0.16s ease;
}
.ai-overlay.tuned {
  /* 调色时把选区红罩压到很淡，让用户直接看到局部曝光/色温/色调的实时效果 */
  opacity: 0.14;
}
.retouch-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.retouch-brush {
  position: absolute;
  border: 1px solid rgba(61, 139, 253, 0.9);
  border-radius: 50%;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45), inset 0 0 0 1px rgba(0, 0, 0, 0.35);
}
/* 液化笔刷光圈：直径 = 面板上的文档像素值。加十字准线便于定位笔刷中心 */
.liquify-brush {
  position: absolute;
  border: 1px solid rgba(255, 196, 78, 0.9);
  border-radius: 50%;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45), inset 0 0 0 1px rgba(0, 0, 0, 0.35);
}
.liquify-brush::before,
.liquify-brush::after {
  content: '';
  position: absolute;
  background: rgba(255, 196, 78, 0.75);
}
.liquify-brush::before {
  left: 50%;
  top: 46%;
  width: 1px;
  height: 8%;
  transform: translateX(-50%);
}
.liquify-brush::after {
  top: 50%;
  left: 46%;
  height: 1px;
  width: 8%;
  transform: translateY(-50%);
}
.retouch-anchor,
.retouch-live {
  position: absolute;
}
.retouch-anchor i {
  position: absolute;
  background: #ffd23f;
  box-shadow: 0 0 2px rgba(0, 0, 0, 0.6);
}
.retouch-anchor i:nth-child(1) {
  left: 0;
  top: 48%;
  width: 100%;
  height: 4%;
}
.retouch-anchor i:nth-child(2) {
  left: 48%;
  top: 0;
  width: 4%;
  height: 100%;
}
.retouch-live {
  border: 1px dashed #ffd23f;
  border-radius: 50%;
}

.ai-points {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: visible;
}
.ai-point {
  stroke: #fff;
  stroke-width: 0.5;
  vector-effect: non-scaling-stroke;
}
.ai-point.fg {
  fill: #30d158;
}
.ai-point.bg {
  fill: #ff453a;
}
.ai-inpaint {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: visible;
}
.inpaint-stroke {
  stroke-linecap: round;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
  stroke-width: 20;
}
.inpaint-stroke.hole {
  stroke: rgba(255, 69, 58, 0.55);
  outline: none;
}
.inpaint-stroke.erase {
  stroke: rgba(255, 255, 255, 0.35);
  stroke-dasharray: 4 4;
}
.grad-overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  cursor: move;
  pointer-events: none;
}
.grad-overlay .grad-hit {
  stroke: transparent;
  stroke-width: 18;
  vector-effect: non-scaling-stroke;
  pointer-events: stroke;
}
.grad-overlay .grad-line {
  pointer-events: none;
  stroke: var(--accent, #4da3ff);
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
}
.grad-overlay .grad-line-dim {
  opacity: 0.45;
  stroke-dasharray: 5 4;
}
.grad-overlay .grad-arrow {
  fill: var(--accent, #4da3ff);
}
.grad-overlay .grad-ellipse {
  fill: rgba(0, 0, 0, 0.001);
  stroke: var(--accent, #4da3ff);
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
  stroke-dasharray: 6 4;
  pointer-events: all;
}
/* 矩形 / 椭圆选框：PS 式蚂蚁线（描边不随拉伸变形，故用 non-scaling-stroke） */
.grad-overlay .grad-marquee {
  fill: rgba(77, 163, 255, 0.06);
  stroke: var(--accent, #4da3ff);
  stroke-width: 1.5;
  stroke-dasharray: 5 4;
  vector-effect: non-scaling-stroke;
  pointer-events: all;
  cursor: move;
}
.grad-overlay .grad-handle {
  position: absolute;
  pointer-events: auto;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: #fff;
  border: 2px solid var(--accent, #4da3ff);
  transform: translate(-50%, -50%);
  cursor: pointer;
}
.crop-guides {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.crop-guides .gv {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: rgba(255, 255, 255, 0.45);
}
.crop-guides .gh {
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  background: rgba(255, 255, 255, 0.45);
}
.crop-guides .golden {
  background: rgba(255, 214, 120, 0.6);
}
.split-divider {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  margin-left: -1px;
  background: #fff;
  cursor: ew-resize;
  z-index: 5;
}
.split-knob {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #fff;
  color: #111;
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.5);
}
.overlay-layer {
  position: absolute;
  inset: 0;
  cursor: crosshair;
}
.crop-box {
  position: absolute;
  border: 1.5px solid #fff;
  box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.45);
  cursor: move;
}
.crop-handle {
  position: absolute;
  width: 11px;
  height: 11px;
  background: #fff;
  border: 1.5px solid var(--accent);
  border-radius: 50%;
}
.crop-handle.nw { left: -6px; top: -6px; cursor: nwse-resize; }
.crop-handle.n { left: calc(50% - 6px); top: -6px; cursor: ns-resize; }
.crop-handle.ne { right: -6px; top: -6px; cursor: nesw-resize; }
.crop-handle.e { right: -6px; top: calc(50% - 6px); cursor: ew-resize; }
.crop-handle.se { right: -6px; bottom: -6px; cursor: nwse-resize; }
.crop-handle.s { left: calc(50% - 6px); bottom: -6px; cursor: ns-resize; }
.crop-handle.sw { left: -6px; bottom: -6px; cursor: nesw-resize; }
.crop-handle.w { left: -6px; top: calc(50% - 6px); cursor: ew-resize; }

.wm-overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
  user-select: none;
  opacity: 1;
  transition: opacity 0.18s ease;
}
.wm-overlay.stale {
  opacity: 0;
}

.crop-toolbar {
  position: absolute;
  bottom: 22px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border-radius: 12px;
  border: 1px solid var(--line);
  box-shadow: var(--shadow-pop);
}
.crop-tip {
  color: var(--txt-1);
  font-size: 12px;
  margin-right: 4px;
}
.compare-badge {
  position: absolute;
  top: 16px;
  left: 16px;
  padding: 5px 12px;
  border-radius: 8px;
  font-size: 12px;
  border: 1px solid var(--line);
  letter-spacing: 2px;
}
.detail-badge {
  position: absolute;
  top: 16px;
  right: 16px;
  padding: 4px 10px;
  border-radius: 8px;
  font-size: 11px;
  letter-spacing: 1px;
  color: var(--txt-2);
  border: 1px solid var(--line);
  pointer-events: none;
}
.detail-badge.hd {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 45%, var(--line));
}
.empty-state {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--txt-2);
  pointer-events: none;
  background:
    radial-gradient(600px 400px at 50% 45%, rgba(64, 104, 255, 0.06), transparent 70%),
    radial-gradient(400px 300px at 30% 60%, rgba(170, 86, 255, 0.04), transparent 60%);
}
.empty-logo {
  width: 76px;
  height: 76px;
  border-radius: 17px;
  margin-bottom: 14px;
  box-shadow: 0 10px 30px rgba(10, 132, 255, 0.35);
}
.empty-title {
  font-size: 14px;
  color: var(--txt-1);
}
.empty-sub {
  font-size: 12px;
}
</style>
