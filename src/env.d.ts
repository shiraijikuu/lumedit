/// <reference types="vite/client" />
import type { RawHighBitDepthRequest, RawHighBitDepthResponse } from './core/raw/rawDecodeTypes';
import type { RawCacheConsent, RawCacheOffer, RawCacheSettingsView, RawCacheUsage } from './core/raw/rawWorkflow';
import type { RawDevelopmentRef } from './core/raw/rawDevelopment';
import type { RawLocator, RawDevelopResponse, RawDraftDecodeRequest, RawDraftDecodeResponse } from './core/raw/rawDecodeTypes';

import type {
  DiagnosticIssue,
  DataInfo,
  ModelDescriptorDTO,
  ModelIndexDTO,
  ModelRecordDTO,
  PluginManifest,
  ScannedPlugin,
  StorageUsage,
  StoreManifest,
  StorePlugin,
} from './shared/pluginTypes';
import type { RawFrameRequest } from './core/image/rawFrame';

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
    /** Enable at the built-in (or previously saved) location. No picker, no token. */
    enableDefault(quotaBytes?: number): Promise<RawCacheUsage>;
    setQuota(quotaBytes: number): Promise<RawCacheUsage>;
    /** Move back to the built-in location, discarding the cache left elsewhere. */
    resetLocation(): Promise<RawCacheUsage>;
    settings(): Promise<RawCacheSettingsView>;
    /** Pins a committed entry against quota eviction; returns an opaque lease. */
    pin(entryId: string): Promise<string>;
    unpin(lease: string): Promise<void>;
    /** Tile descriptors only; grants no read authority and contains no path. */
    manifest(entryId: string): Promise<import('./core/raw/rawTypes').RawSourceManifest>;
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
  decodeRawFull: (
    rawPath: string,
    quality?: 'fast' | 'high',
    frame?: RawFrameRequest | null
  ) => Promise<{
    ok: boolean;
    png?: ArrayBuffer;
    width?: number;
    height?: number;
    error?: string;
  }>;
  onRawProgress: (cb: (v: { phase: string; ratio: number }) => void) => () => void;
  presets: {
    list: () => Promise<{ id: string; name: string; createdAt: number; params: unknown }[]>;
    save: (name: string, params: unknown) => Promise<{ id: string; name: string; createdAt: number; params: unknown }[]>;
    remove: (id: string) => Promise<{ id: string; name: string; createdAt: number; params: unknown }[]>;
  };
  writeClipboardImage: (bytes: ArrayBuffer | Uint8Array) => Promise<{ ok: boolean }>;
  session: {
    load: () => Promise<{ path: string; name: string; buffer: ArrayBuffer; params: unknown } | null>;
    save: (payload: { imagePath: string; imageName: string; params: unknown }) => Promise<void>;
    peek: () => Promise<{ path: string; name: string } | null>;
    clear: () => Promise<void>;
  };
  recent: {
    list: () => Promise<{ path: string; name: string; at: number }[]>;
    push: (path: string, name: string) => Promise<{ path: string; name: string; at: number }[]>;
    open: (index: number) => Promise<{ path: string; name: string; buffer: ArrayBuffer } | null>;
  };
  // AI 风格匹配（语义向量）
  styleMatch: (text: string) => Promise<{ key: string; label: string; score: number } | null>;
  styleMatchTopN: (text: string, n: number) => Promise<{ key: string; label: string; score: number }[]>;
  // AI 修图助手
  parseEditPlan: (text: string) => Promise<{
    globalStyle: string | null;
    regionalAdjusts: {
      region: { key: string; label: string; labelEn: string; point: { x: number; y: number }; inverse?: boolean };
      adjustments: { field: string; value: number }[];
    }[];
    rawInput: string;
  } | null>;
  isComplexInstruction: (text: string) => Promise<boolean>;
  // LLM 修图助手（本地大模型）
  llmParseEditInstruction: (instruction: string) => Promise<{
    globalStyle: Record<string, string>;
    regions: Array<{
      description: string;
      adjustments: Record<string, string>;
    }>;
    /** 要跑的 AI 功能（降噪/超分/锐化/抠图/移除），与区域调色可同时出现 */
    ops: Array<{ op: string; strength?: number; background?: string }>;
    /** 确定性动作（几何/一键优化/滤镜/追色/导出/重置） */
    actions: Array<{ action: string; value?: string; strength?: number; size?: number }>;
  } | null>;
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

  // 数据目录 / 插件 / AI 模型（插件化 AI）
  data: {
    info: () => Promise<DataInfo>;
    usage: () => Promise<StorageUsage>;
    openDir: (sub?: string) => Promise<{ ok: boolean }>;
    pickCustom: () => Promise<string | null>;
    setCustom: (dir: string) => Promise<{ ok: boolean; error?: string }>;
    clearModels: () => Promise<number>;
  };
  plugins: {
    scan: () => Promise<ScannedPlugin[]>;
    diagnose: () => Promise<DiagnosticIssue[]>;
    fetchStore: (url: string) => Promise<StoreManifest>;
    install: (
      remote: StorePlugin
    ) => Promise<{ ok: boolean; manifest: PluginManifest; dir: string }>;
    uninstall: (id: string) => Promise<{ ok: boolean }>;
    repair: (
      remote: StorePlugin
    ) => Promise<{
      ok: boolean;
      repaired: boolean;
      issues: DiagnosticIssue[];
      manifest?: PluginManifest;
    }>;
  };
  models: {
    list: () => Promise<ModelIndexDTO>;
    isDownloaded: (key: string) => Promise<boolean>;
    download: (desc: ModelDescriptorDTO) => Promise<{ key: string; record: ModelRecordDTO }>;
    remove: (key: string) => Promise<{ ok: boolean }>;
    arrayBuffer: (key: string) => Promise<ArrayBuffer>;
    onProgress: (
      cb: (ev: { featureId: string; ratio: number; received: number; total: number }) => void
    ) => () => void;
  };
  // 原生像素 AI（主进程 onnxruntime-node + sharp）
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
    }) => Promise<
      | {
          ok: true;
          buffer: ArrayBuffer;
          mime: string;
          width: number;
          height: number;
          channels: number;
          score?: number;
          /** face-parsing：人脸几何与覆盖率 */
          face?: {
            rect?: [number, number, number, number];
            skin: number;
            fine: number;
            face: number;
            cropped: boolean;
            /** 人脸框来源：yunet=检测模型，centroid=质心估框兜底，none=未定位 */
            detector: 'yunet' | 'centroid' | 'none';
            /** YuNet 检测置信度 */
            detectScore?: number;
            /** 人脸占画幅宽度比例（用于提示"人脸过小"） */
            faceWidthRatio?: number;
            /** 5 关键点，归一化 0..1：右眼/左眼/鼻尖/右嘴角/左嘴角 */
            landmarks?: number[];
          };
        }
      | { ok: false; error: string }
    >;
    cancel: () => Promise<{ ok: boolean }>;
    features: () => Promise<{ backend: string; features: string[] }>;
    onProgress: (
      cb: (ev: {
        requestId?: string;
        phase: 'load' | 'process' | 'tile';
        feature: string;
        ratio: number;
        message?: string;
      }) => void
    ) => () => void;
  };
  /** MCP 桥接开关（外部智能体接入）：默认关闭，开启后本机回环端口才监听 */
  mcp?: {
    status: () => Promise<{ enabled: boolean; port: number; listening: boolean; configPath: string }>;
    setEnabled: (on: boolean) => Promise<{ enabled: boolean; port: number; token: string }>;
  };
}

declare global {
  interface Window {
    api: LumeditAPI;
  }
  // 构建期注入（vite.config.ts 按 LUMEDIT_TIER 区分 AI 自用版 / 无 AI 纯净版）
  const __APP_TIER__: 'ai' | 'basic';
  const __APP_VERSION__: string;
  const __APP_BUILD__: number;
}
