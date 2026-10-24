/// <reference types="vite/client" />
import type { RawHighBitDepthRequest, RawHighBitDepthResponse } from './core/raw/rawDecodeTypes';
import type { RawCacheConsent, RawCacheOffer, RawCacheUsage } from './core/raw/rawWorkflow';
import type { RawDevelopmentRef } from './core/raw/rawDevelopment';
import type { RawLocator, RawDevelopResponse, RawDraftDecodeRequest, RawDraftDecodeResponse } from './core/raw/rawDecodeTypes';

export {};

// camera-watermark 编辑窗初始化载荷（主窗口 → studio 窗口）
export interface CwmStudioInit {
  /** LumEdit 调色后预览底图（长边 ≤ 2200，dataURL） */
  baseDataUrl: string;
  /** 原始文件字节，供 camera-watermark 读取完整 EXIF（可选） */
  origBuffer?: ArrayBuffer | null;
  fileName: string;
  mime?: string;
  /** LumEdit 已解析好的 EXIF；RAW 等原文件无法二次解码时由工作室直接使用 */
  meta?: Record<string, unknown> | null;
  /** 上次应用保存的 camera-watermark state（可选） */
  savedState?: Record<string, unknown> | null;
}

// camera-watermark「应用」回传载荷（studio 窗口 → 主窗口）
export interface CwmApplyResult {
  state: Record<string, unknown>;
  meta: Record<string, unknown>;
  previewDataUrl: string;
  width: number;
  height: number;
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  export default component;
}

// Vite ?raw 文本导入（.cube LUT 文件）
declare module '*?raw' {
  const content: string;
  export default content;
}

export interface OpenImageResult {
  path: string;
  name: string;
  buffer: ArrayBuffer;
}

// 用户自建 LUT 库记录
export interface UserLutRecord {
  id: string;
  name: string;
  category: string;
  file: string;
  addedAt: number;
}

export interface UpdaterEvent {
  type: 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error';
  version?: string;
  percent?: number;
  message?: string;
}

// preload 暴露的安全 IPC 桥（contextBridge）
export interface LumeditAPI {
  selectRawSource(): Promise<RawDevelopResponse<{ locator: RawLocator | null }>>;
  /** Converts a native picker/recent/drag authorized path into an opaque locator; never grants read itself. */
  authorizeRawSource(authorizedPath: string): Promise<RawDevelopResponse<{ locator: RawLocator }>>;
  resolveRawLocator(ref: RawDevelopmentRef): Promise<RawDevelopResponse<{ locator: RawLocator }>>;
  relocateRawSource(ref: RawDevelopmentRef): Promise<RawDevelopResponse<{ locator: RawLocator }>>;
  decodeRawDraft(jobId: string, request: RawDraftDecodeRequest): Promise<RawDraftDecodeResponse>;
  decodeRawHighBitDepth: (jobId: string, request: RawHighBitDepthRequest) => Promise<RawHighBitDepthResponse>;
  rawCache: {
    select(): Promise<RawCacheOffer | null>;
    configure(config: RawCacheConsent): Promise<RawCacheUsage>;
    usage(): Promise<RawCacheUsage>;
    purge(): Promise<{ reclaimedBytes: number }>;
  };
  cancelRawHighBitDepth: (jobId: string) => Promise<boolean>;
  readRawTile: (entryId: string, tileId: string) => Promise<Uint8Array>;
  onRawHighBitDepthProgress: (cb: (value: { jobId: string; phase: string; ratio: number }) => void) => () => void;
  openImages: (multi: boolean) => Promise<OpenImageResult[] | null>;
  /** 拖拽 File → 真实绝对路径（Electron 33 webUtils） */
  getPathForFile: (file: File) => string;
  /** 用户主动拖入文件的读授权 */
  grantDragRead: (path: string) => Promise<boolean>;
  openCube: () => Promise<{ path: string; name: string; text: string } | null>;
  lutLib: {
    list: () => Promise<UserLutRecord[]>;
    import: () => Promise<{ lib: UserLutRecord[]; imported: UserLutRecord[] } | null>;
    read: (id: string) => Promise<{ record: UserLutRecord; text: string } | null>;
    update: (id: string, patch: { name?: string; category?: string }) => Promise<UserLutRecord[]>;
    remove: (id: string) => Promise<UserLutRecord[]>;
  };
  readBuffer: (path: string) => Promise<ArrayBuffer>;
  presets: {
    list: () => Promise<{ id: string; name: string; createdAt: number; params: unknown }[]>;
    save: (name: string, params: unknown) => Promise<{ id: string; name: string; createdAt: number; params: unknown }[]>;
    remove: (id: string) => Promise<{ id: string; name: string; createdAt: number; params: unknown }[]>;
  };
  writeClipboardImage: (bytes: ArrayBuffer | Uint8Array) => Promise<{ ok: boolean }>;
  session: {
    load: () => Promise<{ path: string; name: string; buffer: ArrayBuffer; params: unknown } | null>;
    save: (payload: { imagePath: string; imageName: string; params: unknown }) => Promise<void>;
  };
  recent: {
    list: () => Promise<{ path: string; name: string; at: number }[]>;
    push: (path: string, name: string) => Promise<{ path: string; name: string; at: number }[]>;
    open: (index: number) => Promise<{ path: string; name: string; buffer: ArrayBuffer } | null>;
  };
  saveBuffer: (
    defaultName: string,
    filters: { name: string; extensions: string[] }[],
    buffer: ArrayBuffer | Uint8Array
  ) => Promise<string | null>;
  saveProject: (defaultName: string, json: string) => Promise<string | null>;
  saveText: (defaultName: string, filters: { name: string; extensions: string[] }[], text: string) => Promise<string | null>;
  openProject: () => Promise<{ path: string; text: string } | null>;
  pickDir: () => Promise<string | null>;
  writeFile: (absPath: string, buffer: ArrayBuffer | Uint8Array) => Promise<void>;
  appMeta: () => Promise<{ version: string; build: number }>;
  setLocale: (locale: 'zh-CN' | 'en') => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  checkAutoUpdater: () => Promise<{ ok: boolean; error?: string }>;
  installUpdate: () => Promise<void>;
  fetchRemoteUpdate: () => Promise<{
    version: string;
    build?: number;
    releaseDate?: string;
    downloads?: { windows?: string };
    download_url?: string;
    notes?: { zh?: string; en?: string };
  } | null>;
  onUpdaterEvent: (cb: (ev: UpdaterEvent) => void) => () => void;
  onMenuAction: (cb: (action: string) => void) => () => void;
  // camera-watermark 水印工作室
  openCwm: (payload: CwmStudioInit) => Promise<boolean>;
  composeCwm: (payload: {
    baseDataUrl: string;
    state: unknown;
    meta: unknown;
    format: string;
    quality: number;
  }) => Promise<{ buffer: ArrayBuffer; width: number; height: number }>;
  onCwmApplied: (cb: (payload: CwmApplyResult) => void) => () => void;
  cwmRequestInit: () => Promise<CwmStudioInit | null>;
  cwmApply: (result: CwmApplyResult) => Promise<void>;
  cwmCancel: () => Promise<void>;
  cwmComposeResult: (result: { buffer: ArrayBuffer; width: number; height: number }) => Promise<void>;
}

declare global {
  interface Window {
    api: LumeditAPI;
  }
}
