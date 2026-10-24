// ============================================================
// 直方图 / 示波器数据总线
//
// 单一数据源是 ImageRenderer.readOutputPixels()：读的是 currentTexture
// （管线末端，即**调色后**的结果），所以调色时直方图与波形会实时跟随；
// 按住 \ 看原图时 currentTexture 就是 inputTexture，两者也会同步显示原图分布。
//
// 早先 Histogram.vue 与 Scopes.vue 各自读 store.previewBitmap（解码原图）、
// 各跑一趟 CPU 统计，且只 watch previewBitmap —— 调色时纹丝不动，等于摆设。
//
// 为什么是独立模块而不是 editor store 的字段：
//   1. 这是渲染器出图后以 ~10Hz 推送的瞬时视图状态，放进主 store 会让
//      .lightedit 工程序列化与撤销快照都得刻意绕开它；
//   2. 直方图与示波器共享同一次 readback，需要一个双方都能订阅的单一来源，
//      而 renderer 不应反向依赖 UI 层。
//
// 两趟统计都复用已有纯函数（analyzePixels / analyzeScopes），无 DOM 依赖，
// 可被冒烟测试直接断言。
// ============================================================

import { computed, ref, shallowRef } from 'vue';
import type { OutputPixelBlock } from '../render/ImageRenderer';
import { analyzePixels, type AnalysisResult } from './HistogramAnalyzer';
import { analyzeScopes, type ScopeData } from '../scope/scopes';

export interface ScopeFrame {
  /** 降采样后的调色结果像素（顶部原点 RGBA8） */
  pixels: OutputPixelBlock;
  /** 直方图与图像指标 */
  analysis: AnalysisResult;
  /** 波形 / Parade / 矢量示波器网格 */
  scopes: ScopeData;
  /** 单调递增序号，供消费方丢弃过期帧 */
  seq: number;
}

export const scopeFrame = shallowRef<ScopeFrame | null>(null);

/**
 * 目前實際可見的直方圖 / 示波器數量。
 *
 * 右側工具面板為了保留表單狀態使用 v-show，隱藏元件仍會掛載；因此不能以元件是否
 * 存在來判斷是否需要昂貴的 GPU readback，而要由可見的畫布主動聲明需求。
 */
const scopeAnalysisConsumers = ref(0);
export const scopeAnalysisNeeded = computed(() => scopeAnalysisConsumers.value > 0);

/** 为一个分析画布创建可见性控制器；重复写入相同状态不会重复计数。 */
export function createScopeAnalysisConsumer(): (visible: boolean) => void {
  let visible = false;
  return (nextVisible: boolean): void => {
    if (visible === nextVisible) return;
    visible = nextVisible;
    scopeAnalysisConsumers.value = Math.max(0, scopeAnalysisConsumers.value + (visible ? 1 : -1));
  };
}

let seq = 0;

/**
 * 渲染器出图后调用：一次 readback，同时算出直方图与示波器网格。
 * block 为 null 表示无图可分析（上下文丢失 / 尚未喂图），此时清空。
 */
export function publishScopeFrame(block: OutputPixelBlock | null): void {
  if (!block || block.width <= 0 || block.height <= 0 || block.data.length === 0) {
    clearScopeFrame();
    return;
  }
  scopeFrame.value = {
    pixels: block,
    analysis: analyzePixels(block.data),
    scopes: analyzeScopes(block.data, block.width, block.height),
    seq: ++seq,
  };
}

/** 关图 / 渲染器销毁 / 上下文丢失时清空，避免 UI 继续显示上一张图的分布。 */
export function clearScopeFrame(): void {
  if (scopeFrame.value !== null) scopeFrame.value = null;
}
