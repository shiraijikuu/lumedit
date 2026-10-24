// 插件 / AI 能力共享类型（type-only，主进程与渲染层共同引用，编译期擦除，无运行时耦合）。

/** 插件包内 manifest.json：描述插件身份与其提供的 AI 能力/模型 */
export interface PluginFeatureModel {
  /** 能力 id：masking | portrait-matting | denoise | super-res | inpaint | sharpen ... */
  id: string;
  /** 模型在数据目录中的逻辑文件名（models/<file>） */
  file: string;
  /** 模型下载地址（必须 https）；为空表示该能力不依赖模型或内置 */
  url?: string;
  /** sha256（小写 hex），下载校验 */
  sha256?: string;
  /** 模型字节数，用于空间预检与展示 */
  size?: number;
  /** 许可证（展示与合规） */
  license?: string;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  /** 要求的最低主程序版本（semver） */
  minAppVersion?: string;
  license?: string;
  author?: string;
  description?: string;
  /** 预留：通用 JS 插件入口（第一版不执行远程/动态 JS，AI 走内置 Worker） */
  main?: string;
  /** 该插件提供的 AI 能力及其模型 */
  features?: PluginFeatureModel[];
}

/** 远程商店清单中的一个条目（对齐 camera-watermark plugins.json 契约） */
export interface StorePlugin {
  id: string;
  name: string;
  description?: string;
  author?: string;
  repo?: string;
  license?: string;
  version: string;
  tags?: string[];
  /** 插件 zip 下载地址（必须 https，GitHub release 资产） */
  install_url: string;
  /** zip 的 sha256（大小写不敏感比较） */
  checksum: string;
  updated_at?: string;
}

export interface StoreManifest {
  schema_version: number;
  plugins: StorePlugin[];
}

/** 已安装插件元信息（plugins/.installed.json） */
export interface InstalledRecord {
  version: string;
  checksum: string;
  installedAt: number;
}
export type InstalledMeta = Record<string, InstalledRecord>;

export type PluginStatusCode =
  | 'ok'
  | 'manifest-missing'
  | 'manifest-invalid'
  | 'version-incompatible'
  | 'unregistered';

export interface ScannedPlugin {
  id: string;
  dir: string;
  status: PluginStatusCode;
  manifest: PluginManifest | null;
  installed: InstalledRecord | null;
  error?: string;
}

export type DiagnosticCode =
  | 'DIR_NOT_WRITABLE'
  | 'MANIFEST_MISSING'
  | 'MANIFEST_INVALID'
  | 'VERSION_INCOMPATIBLE'
  | 'DIR_MISSING'
  | 'UNREGISTERED'
  | 'MODEL_MISSING';

export interface DiagnosticIssue {
  code: DiagnosticCode;
  id: string;
  message?: string;
  repairable: boolean;
}

// ---------------- 模型缓存 / 数据目录（渲染层 DTO，结构与主进程一致） ----------------

/** 模型来源类型（决定可信级别与下载通道；当前仅允许 https） */
export type AiModelSourceType = 'hf-mirror' | 'github-release' | 'builtin';

/** 外部权重文件（如 ONNX 的 .onnx_data）；当前已接入模型均为单文件，此字段为预留 */
export interface ModelExternalDataDTO {
  file: string;
  sourceUrl: string;
  sha256?: string;
  size?: number;
}

export interface ModelDescriptorDTO {
  featureId: string;
  version: string;
  file: string;
  /** 来源类型与下载地址（verified 模型必填，https） */
  sourceType?: AiModelSourceType | string;
  sourceUrl?: string;
  /** 期望 sha256（小写 hex）；下载后校验，不符即删残片 */
  sha256?: string;
  size?: number;
  license?: string;
  licenseUrl?: string;
  /** 源许可证文件地址（用于随包 NOTICE / 合规存档，可选） */
  licenseFile?: string;
  /** 来源、许可、签名、校验和是否已实证；未实证模型不开放下载 */
  verified?: boolean;
  /** 预留：外部权重（与主文件一起下载、校验） */
  externalData?: ModelExternalDataDTO[];
  /** 旧字段兼容（新代码请用 sourceUrl / sha256） */
  hash?: string;
  url?: string;
}
export interface ModelRecordDTO extends ModelDescriptorDTO {
  downloadedAt: number;
  lastUsed: number;
  actualSize: number;
}
export interface ModelIndexDTO {
  version: 1;
  models: Record<string, ModelRecordDTO>;
}
export interface DataInfo {
  root: string;
  mode: 'portable' | 'custom' | 'default' | 'fallback';
}
export interface DirSizeInfo {
  /** 该目录（不含 index.json）的总字节数 */
  bytes: number;
  /** 文件数（不含 index.json） */
  count: number;
}
export interface StorageUsage {
  total: number;
  /** 数据目录本身（8 个分类 + 根目录散落文件）的占用；total 还包含内置模型与运行期数据 */
  dataRoot: number;
  byDir: Record<string, DirSizeInfo>;
}
