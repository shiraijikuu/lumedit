# SAM2.1 智能蒙版 · 阶段 2 接入依据（已离线实证）

本文件记录阶段 2「智能蒙版（masking）」在正式产品化前，已经用**真实模型 + 真实照片 + onnxruntime** 跑通并验证过的事实，作为后续编码的确定依据。所有结论均来自离线探针，禁止凭记忆改动其中的形状 / 顺序 / 归一化常数。

## 1. 模型来源与合规

- 采用仓库：`onnx-community/sam2.1-hiera-tiny-ONNX`（HuggingFace），为 Meta SAM2.1 hiera-tiny 的 ONNX 转换版，**单帧图片**分割（无视频 memory / LSTM 输入），契合单张精修。
- 权重本体源自 Meta `sam2.1_hiera_tiny`，许可为 **Apache-2.0**；但该 HF 仓库根目录**未单独放置 LICENSE 文件**（cardData.license 为空）。
- 合规策略：**不随安装包再分发权重，首次使用时由用户端按需拉取**（与「不核实不打包」一致），UI 标注来源与许可；如未来要随包内置或镜像到作者自己的 release，需先补齐授权 / NOTICE。
- 网络可达性（2026-09-17，深圳实测）：
  - `huggingface.co` 超时不可达；
  - `hf-mirror.com` 可达（约 330ms）；
  - Meta `dl.fbaipublicfiles.com` 可达（约 260ms，但是 `.pt` 非 ONNX）。
  - 下载源默认走 `https://hf-mirror.com/onnx-community/sam2.1-hiera-tiny-ONNX/resolve/main/...`，并在设置里保留官方源切换位。

## 2. 文件与体积（外部权重 external data）

该导出为「`.onnx` 计算图 + `.onnx_data` 外部权重」两文件一组，encoder / decoder 各一组，共 4 个文件：

| 角色 | 图文件 | 权重文件 | 合计 |
| --- | --- | --- | --- |
| vision_encoder（fp16） | `onnx/vision_encoder_fp16.onnx`（314,925 B） | `onnx/vision_encoder_fp16.onnx_data`（67,005,504 B） | ≈ 67.3 MB |
| prompt_encoder_mask_decoder（fp16） | `onnx/prompt_encoder_mask_decoder_fp16.onnx`（229,799 B） | `..._fp16.onnx_data`（10,454,016 B） | ≈ 10.7 MB |

fp16 全套 ≈ 78 MB。另有更小号档：`q4f16`（encoder 28.5MB + decoder 4.6MB ≈ 33MB，4bit，WebGPU/WASM 算子兼容需实测）、`int8/quantized/uint8`（≈ 61MB，CPU/WASM 兼容性最好，作为 WASM 回退候选）。

> onnxruntime-web 加载外部权重：`InferenceSession.create(graphBytes, { externalData: [{ path: '<同名>.onnx_data', data }], executionProviders })`。当前 modelStore / aiClient 只支持「单文件模型 + sha256」，需扩展为「一个 feature 多个 role、每个 role 一张图 + 0..n 个 externalData」。

## 3. 确切输入输出签名（fp16，IO 张量均为 fp32/int64，与权重精度无关）

### vision_encoder
- 输入：`pixel_values` float32 `[1, 3, 1024, 1024]`（NCHW，RGB，已归一化）
- 输出：
  - `image_embeddings.0` float32 `[1, 32, 256, 256]`
  - `image_embeddings.1` float32 `[1, 64, 128, 128]`
  - `image_embeddings.2` float32 `[1, 256, 64, 64]`

### prompt_encoder_mask_decoder
- 输入：
  - `input_points` float32 `[B, 1, N, 2]`（坐标在 **1024 letterbox 空间**）
  - `input_labels` int64 `[B, 1, N]`（1=前景，0=背景，-1=补齐，框用 2/3）
  - `input_boxes` float32 `[B, K, 4]`（无框时传 `[1,0,4]` 空张量）
  - `image_embeddings.0/.1/.2`：encoder 的三个输出
- 输出：
  - `iou_scores` float32 `[1, 1, 3]`（3 个候选掩膜质量）
  - `pred_masks` float32 `[1, 1, 3, 256, 256]`（3 候选低分辨率 logits）
  - `object_score_logits` float32 `[1, 1, 1]`

> 该导出**没有** `mask_input / has_mask`，是单轮点 / 框提示，前端无需维护 mask 循环状态。

## 4. 前后处理算法（已在探针验证，分割精细、枝条镂空正确）

预处理（对齐 `preprocessor_config.json`：Sam2ImageProcessorFast）：
1. EXIF 方向校正后取原图 `W×H`；`scale = 1024 / max(W,H)`；`nw=round(W*scale)`，`nh=round(H*scale)`。
2. 双线性缩放到 `nw×nh`，再贴到 1024×1024 黑色画布，**左上对齐、pad 落在右侧与下侧**（不是居中）。
3. RGB、`/255`、ImageNet 归一化：mean `[0.485,0.456,0.406]`，std `[0.229,0.224,0.225]`，转 CHW。

点 / 框：屏幕坐标先按预览→1024 letterbox 的同一变换映射；前景 / 背景点累加进 `input_points / input_labels`。

后处理：
1. `objectScore = sigmoid(object_score_logits)`；对候选 `c∈0..2` 取 `score = iou[c] * objectScore`，argmax 选掩膜。
2. `pred_masks[0,0,c]` 做 sigmoid，阈值 **0.5** 二值化（注意不是 >0）。
3. 256×256 双线性上采样回 1024；裁掉右侧 / 下侧 pad，得到 `nw×nh`；再缩放回原图 `W×H`。
4. 映射为 LumEdit 局部蒙版（喂 `EditParams.gradations` 的 brush 蒙版 / 或新增 mask 来源），保证预览与导出同源、可撤销、可进工程文件。

## 5. 性能实测（探针，onnxruntime-node CPU EP，fp16）

- encoder：约 **2.1–2.3 s / 次**（每张图只编码一次，结果缓存）。
- decoder：约 **70–80 ms / 次点选**（交互实时）。
- 7535×5733 照片 letterbox 到 1024×779，中心点 iou 候选 `[0.769, 0.004, 0.495]`，选中候选 0，前景占比 0.34，树冠与枝条分割正确。
- 真机 WebGPU 已在 v0.6.0 验证可用（D3D12 adapter）；encoder 走 WebGPU 预期与 CPU 相当或更快，decoder 同理。WASM 回退对 67MB fp16 encoder 可能偏慢，必要时 WASM 档改用 int8。

## 6. 需要改造的代码（产品化清单）

1. `src/shared/pluginTypes.ts`：`ModelDescriptorDTO` 增加 `externalData?: {file,url,size,hash?}[]`；模型 key 区分 role（`masking-encoder` / `masking-decoder`，aiClient 已有 `${featureId}-${role}` 约定）。
2. `electron/plugins/modelStore.ts`：下载 / 校验 / index / LRU 支持一组多文件（图 + externalData），`arrayBuffer(key)` 能按文件名取 externalData。
3. `src/core/ai/registry.ts`：masking 置 `ready:true`，填 fp16（WebGPU）与 int8（WASM 回退）两套 URL / size / hash（hash 下载后回填实测）。
4. `src/core/ai/aiWorker.ts` + `aiClient.ts`：新增 SAM2 有状态消息 `sam2:load`（下载并建 encoder/decoder 两个 session，externalData 传入）、`sam2:encode`（传 1024 NCHW，缓存 embeddings + letterbox 参数）、`sam2:decode`（传点 / 框，返回 256² 掩膜 + iou）、`sam2:dispose`。
5. 新增 `src/core/ai/features/sam2.ts`：纯函数前后处理（letterbox、归一化、坐标映射、候选选择、上采样、掩膜回原图），配 Node / 渲染冒烟（用本文件第 4 节算法，合成数据测形状与坐标可逆，真实模型出图在真机验）。
6. 画布交互：AI 蒙版模式下的正 / 负点与框选（参考 EditorCanvas 现有画笔蒙版事件），点选触发 80ms decoder 实时刷新，确认后写入 `gradations`。
7. 导出：掩膜作为 gradation 参数持久化（不存 AI 结果位图），导出 Worker 重建，保证全分辨率一致。
8. 真机验证：下载 4 文件 → WebGPU encoder/decoder → 点选导出掩膜 PNG → 人工核对（本仓探针脚本逻辑可移植为渲染冒烟）。

## 7. 待用户决策

- 分发源：默认 hf-mirror（国内可达）还是把权重镜像到作者 GitHub Release / lumedit-ai（Release 资产需作者侧上传，当前工具链不支持上传大体积二进制）。
- 首版是否仅做 fp16（WebGPU 为主），int8 WASM 回退是否同批做。
- 掩膜与现有 `gradations`（linear/radial/brush/luminance/color）的融合形态：作为新的 `ai` 蒙版来源，还是落成 brush 位图。
