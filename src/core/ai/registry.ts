// AI 能力清单（内置 lumedit-ai 插件的能力 manifest，纯静态描述）。
//
// 事实校正（2026-10-13 授权核查后）：内置模型**随安装包分发**（sourceType: 'builtin'，
// 见 build/ai-models/manifest.json 与 scripts/gen-ai-manifest.mjs），并非按需下载。
// 本清单是 UI 启用、下载开放与「对外 Release 档能装哪些模型」的唯一门禁来源；
// 每个模型的 redistribution 字段与 manifest.json 保持一致：
//   allowed  = 可进对外 Release 档
//   pending  = 授权/溯源链未闭合，只能留在自用 AI 档
//   blocked  = 禁止再分发（如 face-parsing 的 non-commercial research-only），只能自用
// 只有「来源 + 许可证 + 输入输出签名 + 校验和」全部实证（verified:true）的模型才开放下载。
import type { AiFeatureId } from '@/types/EditParams';
import type { AiModelSourceType, ModelExternalDataDTO } from '@/shared/pluginTypes';

export type AiFeatureKind = 'mask' | 'pixel';

export interface AiModelSpec {
  role: 'single' | 'encoder' | 'decoder';
  version: string;
  /** 数据目录 models/ 下的逻辑文件名 */
  file: string;
  /** 来源类型（hf-mirror / github-release / builtin） */
  sourceType: AiModelSourceType;
  /** 下载地址（https）；verified 模型必填 */
  sourceUrl: string;
  /** 期望 sha256（小写 hex）；verified 模型必填，下载后强校验 */
  sha256: string;
  /** 字节数（空间预检与展示）；未就绪模型为 0，用 approxSizeMB 估算展示 */
  size: number;
  /** 许可证 SPDX（如 MIT / Apache-2.0） */
  license: string;
  /** 许可证说明链接 */
  licenseUrl: string;
  /** 源 LICENSE 文件地址（NOTICE / 合规存档，可选） */
  licenseFile?: string;
  /** 来源、许可、签名、校验和是否已实证；false 时不开放下载 */
  verified: boolean;
  /** 再分发状态：allowed 可进对外 Release 档 / pending 链条未闭合仅自用 / blocked 禁止再分发 */
  redistribution: 'allowed' | 'pending' | 'blocked';
  /** 预留：外部权重（.onnx_data 等）；当前已接入模型均为单文件 */
  externalData?: ModelExternalDataDTO[];
  /** 未就绪时的估算体积（MB，仅展示） */
  approxSizeMB?: number;
}

export interface AiFeatureDef {
  id: AiFeatureId;
  /** i18n 文案键（ai.feature.<id>.name / .summary） */
  nameKey: string;
  kind: AiFeatureKind;
  /** 模型源是否已配置并通过许可证门（false = 框架就绪、模型待发布） */
  ready: boolean;
  /** 实现顺序，越小越早 */
  stage: number;
  license: string;
  licenseUrl?: string;
  /** 许可证尚需复核，接真模型前阻断 */
  licenseVerified: boolean;
  models: AiModelSpec[];
}

// 已实证的可达镜像（huggingface.co 在大陆不可达，hf-mirror 实测可达）。
const HF_MIRROR = 'https://hf-mirror.com';

export const AI_FEATURES: AiFeatureDef[] = [
  {
    // 智能蒙版：EfficientSAM-Ti（OpenCV Zoo，单文件整模型，单次 forward，输出 1024 掩膜）
    id: 'masking',
    nameKey: 'masking',
    kind: 'mask',
    ready: true,
    stage: 1,
    license: 'Apache-2.0',
    licenseUrl: 'https://github.com/yformer/EfficientSAM',
    licenseVerified: true,
    models: [
      {
        // 内置模型：EfficientSAM-Ti（2025 April）经 ORT basic 图优化重保存，补全 Tile 节点
        // 形状声明（Web ORT 严格形状推断要求，原始 ONNX 在 Web 版报 ShapeInferenceError）。
        // 随安装包分发（resources/ai-models），无需下载、不可删除；权重数值不变，Apache-2.0。
        role: 'single',
        version: '1.0.1',
        file: 'efficientsam-ti-web-basic-1024.onnx',
        sourceType: 'builtin',
        sourceUrl: '',
        sha256: '73ac01622c2c40b17c2759c3278a31f87c0c6acf5e4c008f09526aaf1cfa7539',
        size: 48_339_177,
        license: 'Apache-2.0',
        licenseUrl: 'https://github.com/yformer/EfficientSAM',
        verified: true,
        // ORT 重保存 = 对 Apache-2.0 作品的修改；§4(b) 改动声明已写入 THIRD_PARTY_NOTICES.md
        redistribution: 'allowed',
      },
    ],
  },
  {
    // 人像抠图：BiRefNet-portrait fp16（onnx-community 转换，权重源自 ZhengPeng7/BiRefNet-portrait，MIT）
    id: 'portrait-matting',
    nameKey: 'portraitMatting',
    kind: 'pixel',
    ready: true,
    stage: 2,
    license: 'MIT',
    licenseUrl: 'https://github.com/ZhengPeng7/BiRefNet/blob/main/LICENSE',
    licenseVerified: true,
    models: [
      {
        role: 'single',
        version: '1.0.0',
        file: 'birefnet-portrait-fp16.onnx',
        sourceType: 'hf-mirror',
        sourceUrl: `${HF_MIRROR}/onnx-community/BiRefNet-portrait-ONNX/resolve/main/onnx/model_fp16.onnx`,
        // 下载后实测 sha256
        sha256: '4c05930c0b6f1418d02eb1de81c46fe37638ba54f5a93adeb5c674521db10110',
        size: 489_666_272,
        license: 'MIT',
        licenseUrl: 'https://github.com/ZhengPeng7/BiRefNet/blob/main/LICENSE',
        verified: true,
        // MIT 全文 + 归属 + onnx-community 转换来源已写入 THIRD_PARTY_NOTICES.md
        redistribution: 'allowed',
      },
    ],
  },
  {
    // AI 降噪：候选 SCUNet（替代许可存疑的 NAFNet），许可证 / 签名 / 分发待实证，暂不开放
    id: 'denoise',
    nameKey: 'denoise',
    kind: 'pixel',
    ready: false,
    stage: 3,
    license: '许可证待实证（候选 SCUNet）',
    licenseUrl: 'https://github.com/cszn/SCUNet',
    licenseVerified: false,
    models: [
      {
        // 实际随包文件（此前登记为占位名 scunet-denoise.onnx，与安装包脱节）
        role: 'single', version: '1.0.0', file: 'scunet_color_real_psnr.onnx',
        sourceType: 'builtin', sourceUrl: '',
        sha256: '231be201ab413dbc999d7951caa9844846b93a12a40a41e037d6b5888ed4e88c',
        size: 3_798_678,
        license: 'Apache-2.0（代码）/ MIT（KAIR v1.0 权重）', licenseUrl: 'https://github.com/cszn/SCUNet',
        verified: false, redistribution: 'pending',
        externalData: [
          {
            file: 'scunet_color_real_psnr.onnx.data', sourceUrl: '',
            sha256: '98825ea1210b641c71e5f052f582c70c49fd44b35387ebe2c034268c17df3feb',
            size: 73_138_176,
          },
        ],
      },
    ],
  },
  {
    // AI 超分：Real-ESRGAN（BSD-3），但 ONNX 分发源、校验和与算子兼容尚未实证，暂不开放
    id: 'super-res',
    nameKey: 'superRes',
    kind: 'pixel',
    ready: false,
    stage: 3,
    license: 'BSD-3-Clause（分发待实证）',
    licenseUrl: 'https://github.com/xinntao/Real-ESRGAN/blob/master/LICENSE',
    licenseVerified: false,
    models: [
      {
        // 实际随包是 RealESRGAN_x4plus（RRDBNet 16.7M）的 fp16 导出，非占位名 realesrgan-x4.onnx，
        // 也不是 checklist §2.4 核过的 realesr-general-x4v3（SRVGGNetCompact 1.2M）
        role: 'single', version: '1.0.0', file: 'realesrgan-x4-fp16.onnx',
        sourceType: 'builtin', sourceUrl: '',
        sha256: 'ed7e4ad8b911499dd26742c4a49dca5e25d24e8b24d00295e19a3e64fa4b85bf',
        size: 33_749_677,
        license: 'BSD-3-Clause（代码）；权重范围未明示',
        licenseUrl: 'https://github.com/xinntao/Real-ESRGAN/blob/master/LICENSE',
        verified: false, redistribution: 'pending',
      },
    ],
  },
  {
    // 生成式移除：实际随包为 MI-GAN（MIT）。许可链与溯源均已闭合：
    // 权利人仓库有 LICENSE-WEIGHTS（MIT），作者 HF 仓库带 MIT LICENSE 且
    // migan_pipeline_v2.onnx 与随包文件 sha256 逐字节一致。
    // ready 于 2026-10-15 翻为 true：此前卡在「没有浏览器内执行路径、也没有自动断言」——
    // 现在两件事都成立了：`src/core/ai/inpaintWeb.ts` 用 Canvas + ort-web 复刻了原生
    // ROI 流程（纯净版也跑得通，不再依赖 onnxruntime-node），冒烟里有端到端断言
    // （涂抹 → 推理 → 洞内像素确实被重绘）。注意：可再分发与功能启用是两件事。
    id: 'inpaint',
    nameKey: 'inpaint',
    kind: 'pixel',
    ready: true,
    stage: 4,
    license: 'MIT',
    licenseUrl: 'https://github.com/Picsart-AI-Research/MI-GAN',
    licenseVerified: true,
    models: [
      {
        role: 'single', version: '1.0.0', file: 'migan-inpaint.onnx',
        sourceType: 'builtin', sourceUrl: '',
        sha256: '6f1f3530a1a2324b19752018ce756088b07973cda8d7d890034ace5c8a48c40b',
        size: 28_079_181,
        license: 'MIT', licenseUrl: 'https://github.com/Picsart-AI-Research/MI-GAN',
        verified: true, redistribution: 'allowed',
      },
    ],
  },
  {
    // AI 锐化：等待新的候选模型（QuickSRNet 许可待复核），暂不开放
    id: 'sharpen',
    nameKey: 'sharpen',
    kind: 'pixel',
    ready: false,
    stage: 5,
    license: '等待新候选模型',
    licenseUrl: '',
    licenseVerified: false,
    models: [
      {
        // 实际随包是 QuickSRNetSmall（Qualcomm AI Hub Model License，非 SPDX，禁止再分发风险高），
        // 不是占位名 ai-sharpen.onnx
        role: 'single', version: '1.0.0', file: 'quicksrnetsmall.onnx',
        sourceType: 'builtin', sourceUrl: '',
        sha256: '6271cbb65cd1f617f09ac2e7fbcc7d15865451fdc21e27b149a272adca447ae9',
        size: 20_268,
        license: 'Qualcomm AI Hub Model License（非 SPDX）', licenseUrl: '',
        verified: false, redistribution: 'blocked',
        externalData: [
          {
            file: 'quicksrnetsmall.data', sourceUrl: '',
            sha256: 'e377c1bfc040561b28b4931e7c4b27e6df39d8848addb25ebdeee3071b45dd64',
            size: 132_480,
          },
        ],
      },
    ],
  },
];

export function getFeature(id: AiFeatureId): AiFeatureDef | undefined {
  return AI_FEATURES.find((f) => f.id === id);
}

/** 已实证可用的能力（UI 据此启用按钮）：内置模型无需下载地址，远程模型必须有 https 地址 */
export function isFeatureReady(id: AiFeatureId): boolean {
  const f = getFeature(id);
  return (
    !!f &&
    f.ready &&
    f.licenseVerified &&
    f.models.some((m) => m.verified && (m.sourceType === 'builtin' || !!m.sourceUrl))
  );
}

export type RedistributionState = 'allowed' | 'pending' | 'blocked';

/**
 * 非用户可直接调用的内置模型（被面板 / Stage 内部使用），不在 AiFeatureId 联合里，
 * 但同样随安装包分发，因此档位与发布门禁必须覆盖它们。
 * 取值与 build/ai-models/manifest.json 的 redistribution 字段保持一致。
 */
export const INTERNAL_MODEL_REDISTRIBUTION: Record<string, RedistributionState> = {
  /** Depth Anything V2 Small：代码/权重/转换仓库三环闭合，sha256 与 onnx-community 逐字节一致 */
  depth: 'allowed',
  /** BiRefNet-lite：转换仓库 onnx-community/BiRefNet_lite-ONNX 声明 mit + base_model，sha256 逐字节一致 */
  subject: 'allowed',
  /** Segformer face parsing：non-commercial research/educational only，禁止再分发 */
  'face-parsing': 'blocked',
  /** YuNet：上游 LICENSE 实读为 MIT（Copyright (c) 2020 Shiqi Yu），未修改再分发，已合规 */
  'face-detect': 'allowed',
  /** Qwen2.5-1.5B q4f16：上游 Apache-2.0 已实证、溯源已闭合，但转换仓库未声明 license */
  llm: 'pending',
  /** multilingual-e5-small int8：上游仅 model card 声明 MIT 且无版权行，转换仓库未声明 license */
  'style-embed': 'pending',
};

/** 内部模型 id → 随包文件名（与 build/ai-models/ 磁盘一致），供运行时「包里有没有」判定 */
export const INTERNAL_MODEL_FILES: Record<string, string> = {
  depth: 'depth-anything-small-fp16.onnx',
  subject: 'birefnet-lite-fp16.onnx',
  'face-parsing': 'face-parsing-fp16.onnx',
  'face-detect': 'face-detect-yunet.onnx',
  llm: 'model_q4f16.onnx',
  'style-embed': 'model_quantized.onnx',
};

/** 该能力的全部模型是否都可再分发（进对外 Release 档的必要条件） */
export function canRedistribute(id: AiFeatureId): boolean {
  const f = getFeature(id);
  return !!f && f.models.length > 0 && f.models.every((m) => m.redistribution === 'allowed');
}

/** 内部模型是否可再分发 */
export function canRedistributeInternal(id: string): boolean {
  return INTERNAL_MODEL_REDISTRIBUTION[id] === 'allowed';
}
