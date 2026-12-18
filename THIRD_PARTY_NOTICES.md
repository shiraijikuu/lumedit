# 第三方致谢与许可证声明（THIRD PARTY NOTICES）

LumEdit 自研核心代码自许可证迁移版本起以 **PolyForm Noncommercial License 1.0.0** 发布（见 `LICENSE`、`LICENSE-SCOPE.md` 与 `COMMERCIAL-WORK-PERMISSION.md`，Copyright © 2026 shiraijikuu）；`LICENSE-SCOPE.md` 列明的部分以及迁移前已发布版本继续适用 MIT（`LICENSE-MIT`）。
本文件列出项目在算法与工程上参考、以及运行所依赖的第三方成果；第三方代码、模型、原生库、数据与素材均保留其原有许可，本次许可证迁移不重新授权这些部分。

## 算法参考（未拷贝代码，仅借鉴原理 / 公式）

### OpenColorIO — 3D LUT 四面体插值
- 网站：https://opencolorio.org
- 许可证：BSD 3-Clause，Copyright (c) Contributors to the OpenColorIO Project
- 用途：`LutStage` 的 3D LUT 采样采用四面体（tetrahedral）插值思路，替代三线性以获得更精确的色彩过渡。代码为独立实现，未复制 OpenColorIO 源码。

BSD 3-Clause 全文：https://opensource.org/license/bsd-3-clause

### three.js — sRGB 传递函数
- 网站：https://threejs.org
- 许可证：MIT，Copyright © 2010-2024 three.js authors
- 用途：`colorSpace.glsl.ts` 中的 sRGB ↔ linear 传递函数分段公式参考 three.js 的颜色空间实现，为 WebGL 着色器内独立编写。

### DaVinci Resolve / darktable / Kdenlive — 产品语义参考
- 仅参考示波器布局、取色限定器、Soft Clip 等专业调色功能的**交互与数学语义**，未复制任何代码。
- darktable（GPL-3.0）、Kdenlive（GPL）代码均未引入，LumEdit 不构成其衍生作品。

## 独立实现

- **16-bit PNG 编码器（`src/core/export/png16.ts`）**：零第三方依赖，手写 PNG 分块、CRC32、Adler32 与 zlib stored（不压缩）块，不使用任何图像编码库。

## 运行依赖（npm，许可证随各仓库）

| 依赖 | 用途 | 许可证 |
| --- | --- | --- |
| vue | 前端框架 | MIT |
| pinia | 状态管理 | MIT |
| exifr | EXIF / 元数据解析 | MIT |
| electron | 桌面壳 | MIT |
| electron-updater | 自动更新 | MIT |
| electron-builder | 打包（devDependency） | MIT |
| vite / @vitejs/plugin-vue / vite-plugin-electron(-renderer) | 构建链 | MIT |
| typescript / vue-tsc | 类型系统 | Apache-2.0 |
| esbuild | 冒烟测试打包 | MIT |

## 原生组件

### LibRaw（RAW 解码）— LGPL-2.1 / CDDL-1.0 双许可

- 随包文件：`libraw.dll`、`dcraw_emu.exe`（位于 `build/libraw/`，经 electron-builder `extraResources` 打包到 `resources/libraw/`）。
- 许可原文：[`build/libraw/LICENSE.LGPL`](build/libraw/LICENSE.LGPL)（GNU LGPL v2.1）与 [`build/libraw/LICENSE.CDDL`](build/libraw/LICENSE.CDDL)（CDDL 1.0），使用方可任选其一；版权与 dcraw、DCB/FBDD、X3F、Adobe DNG SDK 归属见 [`build/libraw/COPYRIGHT`](build/libraw/COPYRIGHT)。
- LumEdit 以动态链接方式使用 LibRaw 并随包提供其完整许可与归属文本；该组件不随 LumEdit 核心代码的 PolyForm 许可改变其原有许可。

## 姊妹项目

水印能力整体复用作者的另一个项目 **camera-watermark**（批量相机水印工具）：
- 仓库：https://github.com/shiraijikuu/camera-watermark
- 主页：https://itangxs.top/camera-watermark
- LumEdit 不重写水印功能，而是直接加载其编辑器页面与渲染内核。

## 内置 AI 模型（随安装包分发）

以下模型以 ONNX 形式随安装包分发（`resources/ai-models/`）。许可原文全文见仓库 `licenses/` 目录。
**再分发状态以 `build/ai-models/manifest.json` 与 `src/core/ai/registry.ts` 的 `redistribution` 字段为唯一准绳**：
`allowed` = 可进对外 Release 档；`pending` = 授权/溯源链未闭合，仅自用档；`blocked` = 禁止再分发。
逐模型核查过程见 `docs/ai-model-license-checklist.md`。

### EfficientSAM-Ti（智能蒙版）— Apache-2.0
- 上游：https://github.com/yformer/EfficientSAM ；许可原文 `licenses/LICENSE-EfficientSAM-upstream.txt`
- **修改声明（Apache-2.0 §4(b)）**：随包 `efficientsam-ti-web-basic-1024.onnx` 由官方
  `efficient_sam_vitt.onnx` 经 ONNX Runtime basic 图优化重保存、并补全 Tile 节点形状声明
  （Web ORT 严格形状推断要求）；权重数值不变。本条即对该修改的显著声明。
- 归属：EfficientSAM（Meta AI）；论文引用见上游 README。

### BiRefNet-portrait（人像抠图）— MIT
- 随包文件：`birefnet-portrait-fp16.onnx`
- 上游权重：https://huggingface.co/ZhengPeng7/BiRefNet-portrait （model card `license: mit`）
- 许可原文：`licenses/LICENSE-BiRefNet.txt`（Copyright (c) 2024 ZhengPeng）
- 转换来源：onnx-community/BiRefNet-portrait-ONNX（revision `dd7167f6`）的 fp16 变体
- 归属：ZhengPeng7 / BiRefNet；建议保留论文引用（zheng2024birefnet, CAAI AIR 2024）。

### YuNet（人脸检测）— MIT
- 随包文件：`face-detect-yunet.onnx`
- 上游：https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet
- 许可原文：`licenses/LICENSE-YuNet-upstream.txt`（Copyright (c) 2020 Shiqi Yu）
- 随包为**未修改再分发**：上游原文件名为 `face_detection_yunet_2023mar.onnx`，随包仅改为
  本项目统一命名 `face-detect-yunet.onnx`，**文件内容未改动**（sha256 与上游一致）
- 归属：*YuNet: A Tiny Millisecond-level Face Detector*（MIR 2023），Wei Wu / Hanyang Peng / Shiqi Yu
- 更正说明：`build/ai-models/ATTRIBUTION-YuNet.txt` 为归属说明而非许可文本；其早期版本误标
  Apache-2.0，2026-10-13 已依据上游 LICENSE 原文更正为 MIT。

### Qwen2.5-1.5B-Instruct（本地 LLM，q4f16）— Apache-2.0
- 上游：https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct （revision `989aa798`）
- 许可原文：`licenses/LICENSE-Qwen2.5-1.5B-Instruct.txt`（Copyright 2024 Alibaba Cloud）
- **修改声明（Apache-2.0 §4(b)）**：随包 `model_q4f16.onnx` 为 4-bit/fp16 量化导出产物，非官方原始权重。
- 状态：`redistribution=pending` —— 溯源已闭合到 onnx-community/Qwen2.5-1.5B-Instruct
  （`onnx/model_q4f16.onnx` 尺寸 1,221,878,940 B，且 config 809 B / tokenizer 7,031,673 B 逐项吻合），
  但该转换仓库 model card 只声明 base_model、未声明 license。
- 更正说明：README / FEATURES-AI 早期写作「Qwen2.5-0.5B / ~1.9 GB」，实际为 1.5B / 1.22 GB。

### multilingual-e5-small（语义风格匹配，int8）— MIT（仅 model card 声明）
- 上游：https://huggingface.co/intfloat/multilingual-e5-small
- ⚠️ 上游仓库**没有 LICENSE 文件、没有版权行**；许可依据为 model card frontmatter `license: mit`。
  因无版权行可保留，此处以模型名与仓库地址作为归属声明。
- 状态：`redistribution=pending` —— 溯源已闭合到 Xenova/multilingual-e5-small
  （`onnx/model_quantized.onnx` 118,308,185 B、config 658 B、tokenizer 17,082,730 B 逐项吻合），
  但该转换仓库 model card 未声明 license，且上游 intfloat 仓库无 LICENSE 文件与版权行。

### Depth Anything V2 Small（深度估计）— Apache-2.0
- 随包文件：`depth-anything-small-fp16.onnx`
- 上游代码：https://github.com/DepthAnything/Depth-Anything-V2 （Apache-2.0，原文 `licenses/LICENSE-Apache-2.0.txt`）
- 上游权重许可：README 明文「Depth-Anything-V2-Small model is under the Apache-2.0 license.
  Depth-Anything-V2-Base/Large/Giant models are under the CC-BY-NC-4.0 license.」；
  随包为 Small（24.8M 参数），权重 model card `license: apache-2.0`
- 转换来源：onnx-community/depth-anything-v2-small 的 `onnx/model_fp16.onnx`，
  **sha256 与随包文件逐字节一致**（`2df6223f206b5164e21f664ace61dabeb9bb6a49b8b5a3e00510b4807d0f5b04`）；
  该仓库声明 `license: apache-2.0` 与 `base_model: depth-anything/Depth-Anything-V2-Small`
- 归属：Depth Anything V2（arXiv:2406.09414）

### BiRefNet-lite（通用主体分割）— MIT
- 随包文件：`birefnet-lite-fp16.onnx`
- 上游权重：https://huggingface.co/ZhengPeng7/BiRefNet_lite （model card `license: mit`，rev `aa62cd87`）
- 转换来源：onnx-community/BiRefNet_lite-ONNX（cardData `license: mit` + `base_model`），
  其 `onnx/model_fp16.onnx` 与随包文件 **sha256 逐字节一致**（`d39b897c…`）
- 许可原文：`licenses/LICENSE-BiRefNet.txt`（同作者同许可）
- 归属：ZhengPeng7 / BiRefNet

### MI-GAN（生成式移除）— MIT
- 随包文件：`migan-inpaint.onnx`
- 上游：https://github.com/Picsart-AI-Research/MI-GAN ；权利人仓库有专门覆盖权重的
  `LICENSE-WEIGHTS`（MIT，`licenses/LICENSE-MI-GAN-WEIGHTS.txt`）
- 发布来源：作者 HF 仓库 andraniksargsyan/migan，带 MIT LICENSE（`licenses/LICENSE-MI-GAN-HF.txt`）；
  其 `migan_pipeline_v2.onnx` 与随包文件 **sha256 逐字节一致**（`6f1f3530…`）
- 归属：Picsart AI Research (PAIR)
- 说明：许可与溯源均已闭合；功能开关（ready）待适配器冒烟覆盖，与可再分发无关

### 不进入对外 Release 档的模型
> 以下模型仅随自用档（AI 版）分发，不进入对外 Release 档；列出随包文件名以便产物层门禁逐个核对归属。

- `denoise`（SCUNet，随包文件 `scunet_color_real_psnr.onnx`）：
  model card Apache-2.0 与转换仓库 LICENSE.txt MIT 冲突，归属待单一化；
  最干净解法是绕开 Heliosoph、自 KAIR v1.0 Release 的 `.pth` 自行导出
- `super-res`（Real-ESRGAN_x4plus fp16，随包文件 `realesrgan-x4-fp16.onnx`）：
  代码 BSD-3 已实证，但权利人未明示 Release 权重的许可范围
- `sharpen`（QuickSRNetSmall，随包文件 `quicksrnetsmall.onnx`）：**blocked** ——
  Qualcomm AI Hub Model License（非 SPDX），
  aimet-model-zoo 的 BSD-3 实读确认不覆盖 models/weights；建议换候选模型
- `face-parsing`（Segformer，随包文件 `face-parsing-fp16.onnx`）：**blocked** ——
  权利人限定 non-commercial research/educational，
  无可附带许可文本；基座 nvidia/mit-b5 为 license:other、训练集 CelebAMask-HQ 限研究用途
- `llm`（Qwen2.5-1.5B q4f16）与 `style-embed`（e5-small int8）：**pending** —— 上游权重许可已实证
  （Apache-2.0 / MIT）且溯源已闭合（见上），但转换仓库 model card 只声明 base_model、未声明 license；
  按本项目口径（转换者须明确声明许可）维持 pending
逐条理由与救回路径见 `docs/ai-model-license-checklist.md` 与各模型在 manifest 中的 note。
