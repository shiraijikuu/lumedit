import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import './styles/global.css';
import { useEditorStore } from './stores/editor';
import { useAiEditStore } from './stores/aiEdit';
import { runExport } from './core/export/exporter';
import { cloneParams } from './types/EditParams';
import { createMcpInvoker, mcpToolDefs } from './core/mcp/executor';

const app = createApp(App);
const pinia = createPinia();
app.use(pinia);
app.mount('#app');

// 隐藏的本地自动化 / 真机自检钩子（不出现在 UI 中，仅本地页面可访问）：
// 供 CDP 冒烟在真实打包应用里驱动 store 与导出，不连接任何网络。
const w = window as unknown as Record<string, unknown>;
// 真机自检用的可切换取消令牌：每次导出开始复位，cancelExport() 置位并中止原生推理。
let testCancel = false;
w.__lumedit = {
  editor: () => useEditorStore(pinia),
  ai: () => useAiEditStore(pinia),
  exportPng: async (format: 'png' | 'jpeg' | 'webp' = 'png') => {
    const e = useEditorStore(pinia);
    if (!e.sourceBuffer || !e.meta) return { ok: false, error: 'no image' };
    testCancel = false;
    return runExport(
      {
        buffer: e.sourceBuffer.slice(0),
        meta: e.meta,
        params: cloneParams(e.params),
        lut: e.lutData,
        format,
        quality: format === 'png' ? 1 : 0.92,
        keepExif: false,
        stripGps: true,
        scale: 1,
        nativePixel: e.buildNativePixel(1),
      },
      { isCancelled: () => testCancel }
    );
  },
  // 真机自检：按倍率走全分辨率原生 AI 两阶段导出（1/2/4）
  exportUpscaled: async (scale: 1 | 2 | 4 = 2) => {
    const e = useEditorStore(pinia);
    if (!e.sourceBuffer || !e.meta) return { ok: false, error: 'no image' };
    testCancel = false;
    return runExport(
      {
        buffer: e.sourceBuffer.slice(0),
        meta: e.meta,
        params: cloneParams(e.params),
        lut: e.lutData,
        format: 'png',
        quality: 1,
        keepExif: false,
        stripGps: true,
        scale: 1,
        nativePixel: e.buildNativePixel(scale),
      },
      { isCancelled: () => testCancel }
    );
  },
  // 真机自检：请求取消正在进行的导出（阶段间令牌 + 原生推理 abort）
  cancelExport: () => {
    testCancel = true;
    const api = (window as unknown as { api?: { aiNative?: { cancel: () => Promise<void> } } }).api;
    return api?.aiNative?.cancel?.().catch(() => undefined);
  },
};

// ---------------------------------------------------------------------------
// MCP 执行端：把外部智能体的调用落到真实 store / api 上
//
// 主进程只做管道（electron/mcpBridge.ts），真正的执行在这里，因此智能体与用户
// 操作共用同一套撤销、门禁与授权逻辑。未开启桥接时这里只是空挂，不产生副作用。
// ---------------------------------------------------------------------------
const mcpInvoker = createMcpInvoker(pinia);
const lw = window as unknown as Record<string, unknown>;
const lumeditHook = lw.__lumedit as Record<string, unknown>;
lumeditHook.invoke = mcpInvoker.invoke;
lumeditHook.listTools = mcpToolDefs;

const bridgeApi = (window as unknown as {
  api?: {
    mcp?: {
      onInvoke?: (
        cb: (p: { id: string; method: string; args?: Record<string, unknown> }) => void
      ) => () => void;
      reply?: (p: { id: string; ok: boolean; result?: unknown; error?: string }) => void;
    };
  };
}).api;

bridgeApi?.mcp?.onInvoke?.((payload) => {
  void (async () => {
    const r = await mcpInvoker.invoke(payload.method, payload.args ?? {});
    bridgeApi?.mcp?.reply?.({
      id: payload.id,
      ok: r.ok,
      result: r.ok ? r.result : undefined,
      error: r.ok ? undefined : r.error,
    });
  })();
});
