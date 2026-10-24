// 安全 IPC 桥：contextIsolation 下只暴露白名单方法
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { RawHighBitDepthRequest, RawHighBitDepthResponse } from '../src/core/raw/rawDecodeTypes';
import type { RawCacheConsent, RawCacheOffer, RawCacheUsage } from '../src/core/raw/rawWorkflow';
import type { RawDevelopmentRef } from '../src/core/raw/rawDevelopment';
import type { RawLocator, RawDevelopResponse, RawDraftDecodeRequest, RawDraftDecodeResponse } from '../src/core/raw/rawDecodeTypes';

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
  },
  recent: {
    list: () => ipcRenderer.invoke('recent:list'),
    push: (path: string, name: string) => ipcRenderer.invoke('recent:push', path, name),
    open: (index: number) => ipcRenderer.invoke('recent:open', index),
  },
  // 剪贴板：把导出位图写入系统剪贴板
  writeClipboardImage: (bytes: ArrayBuffer | Uint8Array) =>
    ipcRenderer.invoke('clipboard:writeImage', bytes),
  readBuffer: (p: string) => ipcRenderer.invoke('fs:readBuffer', p),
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
};

contextBridge.exposeInMainWorld('api', api);

export type LumeditBridge = typeof api;
