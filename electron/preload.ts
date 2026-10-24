// 安全 IPC 桥：contextIsolation 下只暴露白名单方法
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { RawHighBitDepthRequest, RawHighBitDepthResponse } from '../src/core/raw/rawDecodeTypes';
import type { RawFrameRequest } from '../src/core/image/rawFrame';
import type { RawCacheConsent, RawCacheOffer, RawCacheSettingsView, RawCacheUsage } from '../src/core/raw/rawWorkflow';
import type { RawDevelopmentRef } from '../src/core/raw/rawDevelopment';
import type { RawLocator, RawDevelopResponse, RawDraftDecodeRequest, RawDraftDecodeResponse } from '../src/core/raw/rawDecodeTypes';
import type { RawSourceManifest } from '../src/core/raw/rawTypes';

const api = {
  selectRawSource: (): Promise<RawDevelopResponse<{ locator: RawLocator | null }>> => ipcRenderer.invoke('rawSource:select'),
  authorizeRawSource: (authorizedPath: string): Promise<RawDevelopResponse<{ locator: RawLocator }>> =>
    ipcRenderer.invoke('rawSource:authorize', authorizedPath),
  resolveRawLocator: (ref: RawDevelopmentRef): Promise<RawDevelopResponse<{ locator: RawLocator }>> =>
    ipcRenderer.invoke('rawSource:resolve', ref),
  relocateRawSource: (ref: RawDevelopmentRef): Promise<RawDevelopResponse<{ locator: RawLocator }>> =>
    ipcRenderer.invoke('rawSource:relocate', ref),
  decodeRawDraft: (jobId: string, request: RawDraftDecodeRequest): Promise<RawDraftDecodeResponse> =>
    ipcRenderer.invoke('raw:decodeDraft', jobId, request),
  rawCache: {
    select: (): Promise<RawCacheOffer | null> => ipcRenderer.invoke('rawCache:select'),
    configure: (config: RawCacheConsent): Promise<RawCacheUsage> => ipcRenderer.invoke('rawCache:configure', config),
    usage: (): Promise<RawCacheUsage> => ipcRenderer.invoke('rawCache:usage'),
    purge: (): Promise<{ reclaimedBytes: number }> => ipcRenderer.invoke('rawCache:purge'),
    enableDefault: (quotaBytes?: number): Promise<RawCacheUsage> => ipcRenderer.invoke('rawCache:enableDefault', quotaBytes),
    setQuota: (quotaBytes: number): Promise<RawCacheUsage> => ipcRenderer.invoke('rawCache:setQuota', quotaBytes),
    resetLocation: (): Promise<RawCacheUsage> => ipcRenderer.invoke('rawCache:resetLocation'),
    settings: (): Promise<RawCacheSettingsView> => ipcRenderer.invoke('rawCache:settings'),
    // Opaque eviction lease for the active/prospective source during re-development.
    pin: (entryId: string): Promise<string> => ipcRenderer.invoke('rawCache:pin', entryId),
    unpin: (lease: string): Promise<void> => ipcRenderer.invoke('rawCache:unpin', lease),
    manifest: (entryId: string): Promise<RawSourceManifest> => ipcRenderer.invoke('rawCache:manifest', entryId),
  },
  decodeRawHighBitDepth: (jobId: string, request: RawHighBitDepthRequest): Promise<RawHighBitDepthResponse> =>
    ipcRenderer.invoke('raw:decodeHighBitDepth', jobId, request),
  cancelRawHighBitDepth: (jobId: string): Promise<boolean> => ipcRenderer.invoke('raw:cancelHighBitDepth', jobId),
  readRawTile: (entryId: string, tileId: string): Promise<Uint8Array> =>
    ipcRenderer.invoke('rawCache:readTile', entryId, tileId),
  onRawHighBitDepthProgress: (cb: (value: { jobId: string; phase: string; ratio: number }) => void) => {
    const handler = (_event: unknown, value: Parameters<typeof cb>[0]) => cb(value);
    ipcRenderer.on('raw:highBitDepthProgress', handler);
    return () => ipcRenderer.removeListener('raw:highBitDepthProgress', handler);
  },
  // 文件
  openImages: (multi: boolean) => ipcRenderer.invoke('dialog:openImages', multi),
  // Electron 33 拖拽 File 不再带 path，必须经 webUtils 取真实绝对路径（拖入 RAW/图片用于最近打开、会话恢复与路径引用）
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  // 用户主动拖入文件的读授权
  grantDragRead: (p: string) => ipcRenderer.invoke('file:grantFromDrag', p),
  openCube: () => ipcRenderer.invoke('dialog:openCube'),
  // 用户自建 LUT 库（命名 / 分类 / 持久化）
  lutLib: {
    list: () => ipcRenderer.invoke('lut:list'),
    import: () => ipcRenderer.invoke('lut:import'),
    read: (id: string) => ipcRenderer.invoke('lut:read', id),
    update: (id: string, patch: { name?: string; category?: string }) =>
      ipcRenderer.invoke('lut:update', { id, ...patch }),
    remove: (id: string) => ipcRenderer.invoke('lut:delete', id),
  },
  // 调色预设（保存 / 应用 / 删除，持久化到 userData）
  presets: {
    list: () => ipcRenderer.invoke('presets:list'),
    save: (name: string, params: unknown) => ipcRenderer.invoke('presets:save', name, params),
    remove: (id: string) => ipcRenderer.invoke('presets:delete', id),
  },
  // 会话恢复 / 最近打开
  session: {
    load: () => ipcRenderer.invoke('session:load'),
    save: (payload: { imagePath: string; imageName: string; params: unknown }) =>
      ipcRenderer.invoke('session:save', payload),
    peek: (): Promise<{ path: string; name: string } | null> => ipcRenderer.invoke('session:peek'),
    clear: (): Promise<void> => ipcRenderer.invoke('session:clear'),
  },
  recent: {
    list: () => ipcRenderer.invoke('recent:list'),
    push: (path: string, name: string) => ipcRenderer.invoke('recent:push', path, name),
    open: (index: number) => ipcRenderer.invoke('recent:open', index),
  },
  // AI 风格匹配（用语义向量理解用户意图）
  styleMatch: (text: string) => ipcRenderer.invoke('style:match', text),
  styleMatchTopN: (text: string, n: number) => ipcRenderer.invoke('style:matchTopN', text, n),
  // AI 修图助手
  parseEditPlan: (text: string) => ipcRenderer.invoke('ai:parseEditPlan', text),
  isComplexInstruction: (text: string) => ipcRenderer.invoke('ai:isComplexInstruction', text),
  // LLM 修图助手（本地大模型理解任意指令）
  llmParseEditInstruction: (instruction: string) => ipcRenderer.invoke('llm:parseEditInstruction', instruction),
  // 剪贴板：把导出位图写入系统剪贴板
  writeClipboardImage: (bytes: ArrayBuffer | Uint8Array) =>
    ipcRenderer.invoke('clipboard:writeImage', bytes),
  readBuffer: (p: string) => ipcRenderer.invoke('fs:readBuffer', p),
  // RAW 全分辨率 demosaic（LibRaw，独立 utilityProcess；quality fast/high；frame 为目标机身标准画幅）
  decodeRawFull: (rawPath: string, quality?: 'fast' | 'high', frame?: RawFrameRequest | null) =>
    ipcRenderer.invoke('raw:decodeFull', rawPath, quality, frame ?? null),
  onRawProgress: (cb: (v: { phase: string; ratio: number }) => void) => {
    const handler = (_e: unknown, v: unknown) => cb(v as Parameters<typeof cb>[0]);
    ipcRenderer.on('raw:progress', handler);
    return () => ipcRenderer.removeListener('raw:progress', handler);
  },

  saveBuffer: (
    defaultName: string,
    filters: { name: string; extensions: string[] }[],
    bytes: ArrayBuffer | Uint8Array
  ) => ipcRenderer.invoke('dialog:saveBuffer', { defaultName, filters, bytes }),
  saveProject: (defaultName: string, text: string) =>
    ipcRenderer.invoke('dialog:saveProject', { defaultName, text }),
  saveText: (defaultName: string, filters: { name: string; extensions: string[] }[], text: string) =>
    ipcRenderer.invoke('dialog:saveText', { defaultName, filters, text }),
  openProject: () => ipcRenderer.invoke('dialog:openProject'),
  pickDir: () => ipcRenderer.invoke('dialog:pickDir'),
  writeFile: (absPath: string, bytes: ArrayBuffer | Uint8Array) =>
    ipcRenderer.invoke('fs:writeFile', absPath, bytes),

  // 应用 / 更新
  appMeta: () => ipcRenderer.invoke('app:meta'),
  setLocale: (locale: 'zh-CN' | 'en') => ipcRenderer.invoke('app:setLocale', locale),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  checkAutoUpdater: () => ipcRenderer.invoke('updater:check'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  fetchRemoteUpdate: () => ipcRenderer.invoke('update:fetchRemote'),
  onUpdaterEvent: (cb: (ev: { type: string; version?: string; percent?: number; message?: string }) => void) => {
    const handler = (_e: unknown, v: unknown) => cb(v as Parameters<typeof cb>[0]);
    ipcRenderer.on('updater:event', handler);
    return () => ipcRenderer.removeListener('updater:event', handler);
  },

  // 菜单动作
  relayMenuAction: (action: string) => ipcRenderer.send('menu:relay', action),
  onMenuAction: (cb: (action: string) => void) => {
    const handler = (_e: unknown, action: string) => cb(action);
    ipcRenderer.on('menu:action', handler);
    return () => ipcRenderer.removeListener('menu:action', handler);
  },

  // camera-watermark 水印工作室（主窗口发起 / studio 窗口消费）
  openCwm: (payload: unknown) => ipcRenderer.invoke('cwm:open', payload),
  composeCwm: (payload: {
    baseDataUrl: string;
    state: unknown;
    meta: unknown;
    format: string;
    quality: number;
  }) =>
    ipcRenderer.invoke('cwm:compose', payload) as Promise<{
      buffer: ArrayBuffer;
      width: number;
      height: number;
    }>,
  onCwmApplied: (cb: (result: unknown) => void) => {
    const handler = (_e: unknown, result: unknown) => cb(result);
    ipcRenderer.on('cwm:applied', handler);
    return () => ipcRenderer.removeListener('cwm:applied', handler);
  },
  // studio 页面使用
  cwmRequestInit: () => ipcRenderer.invoke('cwm:requestInit'),
  cwmApply: (result: unknown) => ipcRenderer.invoke('cwm:apply', result),
  cwmCancel: () => ipcRenderer.invoke('cwm:cancel'),
  cwmComposeResult: (result: { buffer: ArrayBuffer; width: number; height: number }) =>
    ipcRenderer.invoke('cwm:composeResult', result),

  // MCP 桥接通道（本地自动化用）：主进程转发调用请求，渲染进程回传结果。
  // 不暴露任何编辑能力本身，只是一条受令牌保护的管道；默认关闭，见 electron/mcpBridge.ts。
  mcp: {
    // 开关仅供设置界面调用（mcp:status / mcp:setEnabled），不经过桥接管道本身
    status: () => ipcRenderer.invoke('mcp:status'),
    setEnabled: (on: boolean) => ipcRenderer.invoke('mcp:setEnabled', !!on),
    onInvoke: (cb: (payload: { id: string; method: string; args?: Record<string, unknown> }) => void) => {
      const handler = (_e: unknown, v: unknown) => cb(v as Parameters<typeof cb>[0]);
      ipcRenderer.on('mcp:invoke', handler);
      return () => ipcRenderer.removeListener('mcp:invoke', handler);
    },
    reply: (payload: { id: string; ok: boolean; result?: unknown; error?: string }) =>
      ipcRenderer.send('mcp:result', payload),
  },

  // 数据目录 / 插件 / AI 模型（插件化 AI）
  data: {
    info: () => ipcRenderer.invoke('data:info'),
    usage: () => ipcRenderer.invoke('data:usage'),
    openDir: (sub?: string) => ipcRenderer.invoke('data:openDir', sub),
    pickCustom: () => ipcRenderer.invoke('data:pickCustom'),
    setCustom: (dir: string) => ipcRenderer.invoke('data:setCustom', dir),
    clearModels: () => ipcRenderer.invoke('data:clearModels'),
  },
  plugins: {
    scan: () => ipcRenderer.invoke('plugin:scan'),
    diagnose: () => ipcRenderer.invoke('plugin:diagnose'),
    fetchStore: (url: string) => ipcRenderer.invoke('plugin:fetchStore', url),
    install: (remote: unknown) => ipcRenderer.invoke('plugin:install', remote),
    uninstall: (id: string) => ipcRenderer.invoke('plugin:uninstall', id),
    repair: (remote: unknown) => ipcRenderer.invoke('plugin:repair', remote),
  },
  models: {
    list: () => ipcRenderer.invoke('model:list'),
    isDownloaded: (key: string) => ipcRenderer.invoke('model:isDownloaded', key),
    download: (desc: unknown) => ipcRenderer.invoke('model:download', desc),
    remove: (key: string) => ipcRenderer.invoke('model:remove', key),
    arrayBuffer: (key: string) => ipcRenderer.invoke('model:arrayBuffer', key),
    onProgress: (
      cb: (ev: { featureId: string; ratio: number; received: number; total: number }) => void
    ) => {
      const handler = (_e: unknown, v: unknown) => cb(v as Parameters<typeof cb>[0]);
      ipcRenderer.on('model:progress', handler);
      return () => ipcRenderer.removeListener('model:progress', handler);
    },
  },
  // 原生像素 AI（主进程 onnxruntime-node + sharp，全分辨率，进度/取消）
  aiNative: {
    process: (payload: {
      requestId?: string;
      input: ArrayBuffer | Uint8Array;
      ops: Array<{
        feature: 'masking' | 'portrait-matting' | 'denoise' | 'super-res' | 'inpaint' | 'sharpen' | 'depth' | 'subject' | 'face-parsing';
        strength?: number;
        scale?: 1 | 2 | 4;
        longEdge?: number;
        background?: 'transparent' | 'white' | 'black' | 'blur';
        mask?: ArrayBuffer | Uint8Array;
        points?: Array<{ x: number; y: number; label: 1 | 0 }>;
      }>;
    }) =>
      ipcRenderer.invoke('aiNative:process', payload) as Promise<
        | {
            ok: true;
            buffer: ArrayBuffer;
            mime: string;
            width: number;
            height: number;
            channels: number;
            score?: number;
            face?: {
              rect?: [number, number, number, number];
              skin: number;
              fine: number;
              face: number;
              cropped: boolean;
              detector: 'yunet' | 'centroid' | 'none';
              detectScore?: number;
              faceWidthRatio?: number;
              landmarks?: number[];
            };
          }
        | { ok: false; error: string }
      >,
    cancel: () => ipcRenderer.invoke('aiNative:cancel'),
    features: () =>
      ipcRenderer.invoke('aiNative:features') as Promise<{ backend: string; features: string[] }>,
    onProgress: (
      cb: (ev: {
        requestId?: string;
        phase: 'load' | 'process' | 'tile';
        feature: string;
        ratio: number;
        message?: string;
      }) => void
    ) => {
      const handler = (_e: unknown, v: unknown) => cb(v as Parameters<typeof cb>[0]);
      ipcRenderer.on('aiNative:progress', handler);
      return () => ipcRenderer.removeListener('aiNative:progress', handler);
    },
  },
};

contextBridge.exposeInMainWorld('api', api);

// 无边框窗口控制（frame:false）：最小化 / 最大化 / 关闭 / 订阅最大化状态
contextBridge.exposeInMainWorld('electronWindowCtrl', {
  minimize: () => ipcRenderer.send('win:minimize'),
  maximize: () => ipcRenderer.send('win:maximize'),
  close: () => ipcRenderer.send('win:close'),
  isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
  setSize: (w: number, h: number) => ipcRenderer.invoke('win:set-size', w, h),
  getBounds: () => ipcRenderer.invoke('win:get-bounds'),
  onMaximizedChanged: (cb: (v: boolean) => void) => {
    const handler = (_e: unknown, value: boolean) => cb(value);
    ipcRenderer.on('win:maximized-changed', handler);
    return () => ipcRenderer.removeListener('win:maximized-changed', handler);
  },
});

export type LumeditBridge = typeof api;
