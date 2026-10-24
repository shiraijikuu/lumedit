# AI 模型授权与可分发核查清单

> 用途：在把任何 AI 模型上传到公开 GitHub Release、镜像到 `lumedit-ai` 或改成 `verified: true` 前，逐个核对代码许可证、权重许可证、ONNX 来源和文件完整性。
>
> 当前状态：**5 个替代候选已完成核查：EfficientSAM-Ti/S、BiRefNet-portrait 为 `VERIFIED`；SCUNet、Real-ESRGAN、LaMa 为 `UNVERIFIED`；AI 锐化尚未选出候选。registry 未修改，AI 功能仍保持不可用。**

## 0. 发布门禁

- [ ] 代码 LICENSE、权重 LICENSE、model card `license` 标签三者已分别核对
- [ ] 明确 LICENSE 覆盖的是代码、权重，还是二者都覆盖
- [ ] ONNX 文件能追溯到明确的原始权重和导出过程
- [ ] 转换仓库的许可证与再分发条件已确认
- [ ] 记录 ONNX 文件 URL、大小和 SHA-256
- [ ] 记录许可证文件路径或内容
- [ ] 确认不违反 NonCommercial、NoDerivatives、ShareAlike 等限制
- [ ] 在 `THIRD_PARTY_NOTICES.md` 中加入对应声明
- [ ] 只有全部通过，才允许设置 `verified: true` 和 `ready: true`
- [ ] 不允许把未核实权重上传到 `shiraijikuu/lumedit` 或 `shiraijikuu/lumedit-ai` 的 Release

## 1. 核查总表

| 功能 | 候选模型 | 来源仓库 / model card | 代码许可证 | 权重 / model card 许可证 | LICENSE 文件 | ONNX 来源 | 文件大小 | SHA-256 | 状态 |
|---|---|---|---|---|---|---|---|---|---|
| 智能蒙版 | EfficientSAM-Ti/S | [yformer/EfficientSAM](https://github.com/yformer/EfficientSAM) / [官方 HF Space](https://huggingface.co/spaces/yunyangx/EfficientSAM) | Apache-2.0 | Apache-2.0（官方 ONNX 与 GitHub repo LICENSE 同仓库；官方 HF Space model card 单独声明 `license: apache-2.0`） | [GitHub LICENSE](https://github.com/yformer/EfficientSAM/blob/main/LICENSE)；无单独权重 LICENSE 文件 | official-onnx（Ti: 官方 GitHub；S: 官方作者 HF Space） | Ti combined 41,365,520 / encoder 24,799,761 / decoder 16,565,728 B；S combined 106,124,096 / encoder 89,558,337 / decoder 16,565,728 B | 见 2.1；六个官方 ONNX 文件均已独立复算 | VERIFIED（仅 Ti/S 官方 ONNX；含 combined 与 split） |
| 人像抠图 | BiRefNet-portrait | [官方 GitHub](https://github.com/ZhengPeng7/BiRefNet) / [官方 HF 权重](https://huggingface.co/ZhengPeng7/BiRefNet-portrait) / [onnx-community 转换](https://huggingface.co/onnx-community/BiRefNet-portrait-ONNX) | MIT | MIT（官方 HF 权重 model card 单独声明；ONNX 仓库 model card 也声明 `license: mit`，并标注 `base_model: ZhengPeng7/BiRefNet-portrait`） | [官方 GitHub LICENSE](https://github.com/ZhengPeng7/BiRefNet/blob/2713d1293ce8a923d5878f1f30177b78770bf24c/LICENSE)；ONNX 仓库无独立 LICENSE 文件，许可由 model card 声明 | community-onnx（Xenova/onnx-community 上传；model card 明确 base_model；未发布转换脚本或转换日志） | fp32 972,666,916 B；fp16 489,666,272 B | fp32 `1ba1c8ff5a7bbfadc8d8d13fb11d7be793f91f23d9d466549e37a854f6668f99`；fp16 `4c05930c0b6f1418d02eb1de81c46fe37638ba54f5a93adeb5c674521db10110` | VERIFIED（仅固定 revision 的 fp32/fp16 ONNX；必须保留 MIT 与归属声明） |
| AI 降噪 | SCUNet | [cszn/SCUNet](https://github.com/cszn/SCUNet) / [官方 .pth Release](https://github.com/cszn/KAIR/releases/tag/v1.0) / [Heliosoph ONNX](https://huggingface.co/Heliosoph/scunet-onnx) | Apache-2.0（官方代码仓库）；官方 `.pth` 由 `cszn/KAIR` v1.0 Release 发布，KAIR 仓库为 MIT；未见独立权重许可证 | Heliosoph model card 声明 Apache-2.0；随仓库 `LICENSE.txt` 实为 MIT（Kai Zhang, 2020）；两者冲突，且均未明确声明覆盖 ONNX 权重 | [官方 SCUNet LICENSE](https://github.com/cszn/SCUNet/blob/main/LICENSE)；[KAIR LICENSE](https://github.com/cszn/KAIR/blob/master/LICENSE)；[Heliosoph LICENSE.txt](https://huggingface.co/Heliosoph/scunet-onnx/blob/6d11417ee2fbcc73783c502a238ac115097754fe/LICENSE.txt) | community-onnx；model card 声明从官方 `model_zoo/*.pth` 经 `torch.onnx.export` 导出；导出脚本存在，但没有输入 checkpoint SHA 或逐文件转换日志 | 8 组；`.onnx` 3,795,216–3,798,678 B；每个 `.onnx.data` 73,138,176 B | 16 个文件已记录 HF LFS SHA-256；默认 `scunet_color_real_psnr` 两个文件已独立下载复算一致 | UNVERIFIED（文件与哈希齐全，但许可证冲突且未明确覆盖 ONNX 权重，暂不可镜像） |
| AI 超分辨率 | Real-ESRGAN (Heliosoph) | [xinntao/Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) / [Heliosoph/realesrgan-onnx](https://huggingface.co/Heliosoph/realesrgan-onnx) | BSD-3-Clause（官方 repo LICENSE 为 repo-wide；未发现单独 weights-only LICENSE） | Heliosoph model card `license: bsd-3-clause`；[LICENSE.md](https://huggingface.co/Heliosoph/realesrgan-onnx/blob/488e5dda07333179f229a6205d92135eea4c25e9/LICENSE.md) 为 BSD-3-Clause，Copyright 2021 Xintao Wang；上游官方 Release 未单独声明 weights-only 许可 | [官方 LICENSE](https://github.com/xinntao/Real-ESRGAN/blob/a4abfb2979a7bbff3f69f58f58ae324608821e27/LICENSE) / [Heliosoph LICENSE.md](https://huggingface.co/Heliosoph/realesrgan-onnx/blob/488e5dda07333179f229a6205d92135eea4c25e9/LICENSE.md) | community-onnx；model card 称是官方 `realesr-general-x4v3` 的 ONNX 导出，未提供转换脚本、checkpoint SHA 或转换日志；ONNX 图结构含 34 个 Conv、33 个 PRelu、DepthToSpace，与官方 SRVGGNetCompact 一致 | 4,871,181 B（单文件，无 external data） | `09b757accd747d7e423c1d352b3e8f23e77cc5742d04bae958d4eb8082b76fa4` | UNVERIFIED（文件级哈希/大小已完成；缺上游权重许可证覆盖范围及 ONNX 产物级溯源，暂不可镜像） |
| 生成式移除 | LaMa (g-ronimo) | [advimman/lama 官方仓库](https://github.com/advimman/lama) / [g-ronimo/lama model card](https://huggingface.co/g-ronimo/lama) | Apache-2.0（官方仓库 LICENSE；未发现 weights-only LICENSE） | g-ronimo model card 声明 apache-2.0；官方权重链接到 Google Drive，未见单独权重许可证 | [官方 LICENSE](https://github.com/advimman/lama/blob/786f5936b27fb3dacd2b1ad799e4de968ea697e7/LICENSE)；g-ronimo 仓库无独立 LICENSE 文件 | community-onnx；model card 声称从 advimman/lama 导出，但没有源 checkpoint、转换脚本或数值一致性证明 | 6 个 ONNX，61,512,617–209,181,361 B；均低于 500 MiB | 见 2.6；六个 HF LFS SHA-256 已取得，lama_fp16 已独立下载复算 | UNVERIFIED（源权重许可范围和转换来源链未闭合） |
| AI 锐化 | 待选择替代模型 | TODO | TODO | TODO | TODO | TODO | TODO | TODO | UNVERIFIED |

状态只允许使用：

- `UNVERIFIED`：尚未完成核查
- `VERIFIED`：文件级授权链、来源、大小和 SHA-256 全部确认
- `REJECTED`：许可证或再分发条件不允许，禁止上传

## 2. 单模型核查模板

### 智能蒙版：EfficientSAM-Ti/S

**访问日期：2026-09-17**

- [x] 原始模型仓库与版本已记录
  - 官方代码和权重仓库：<https://github.com/yformer/EfficientSAM>
  - 核对时官方 `main` HEAD：`d525f622e6f640acf5a0fc37c7ca1f243da5bde0`（2024-12-24）
  - ONNX 文件与导出脚本的官方引入提交：`f13035d925a0de803e8f733f3239fa05b1fcf36f`（2024-01-12，`ONNX models`）
  - 官方 HF Space：<https://huggingface.co/spaces/yunyangx/EfficientSAM>（`lastModified: 2024-01-12T23:47:42Z`）
  - 官方 README 在 2024-01-12 明确说明 ONNX encoder/decoder 可用：<https://github.com/yformer/EfficientSAM/blob/main/README.md>
- [x] 权重来源与训练/导出版本已记录
  - 官方 README 说明模型代码和 checkpoints 都位于该仓库；`export_to_onnx.py` 从 `build_efficient_sam_vitt()` / `build_efficient_sam_vits()` 导出 ONNX。
  - Ti split ONNX 直接存在于官方 GitHub 仓库的 `weights/` 目录；S split ONNX 由同一官方作者 `yunyangx` 发布在官方 HF Space，并由官方 README 链接。
  - 没有独立语义版本号；本清单以官方 commit、HF Space commit 和文件 SHA-256 作为版本锚点。
- [x] model card 的 `license` 标签已记录
  - 官方 HF Space 的 `README.md` frontmatter 明确包含：`license: apache-2.0`。
  - GitHub 仓库 API 与根目录 `LICENSE` 均识别为 `Apache-2.0`。
- [x] 代码 LICENSE 与权重 LICENSE 已区分
  - 未发现单独的“weights LICENSE”或“model license”文件。
  - Ti ONNX 与官方 PyTorch weights 位于同一个 Apache-2.0 官方仓库，且由官方提交直接发布；S ONNX 位于官方作者的 HF Space，其 model card 另行声明 `apache-2.0`。
  - 因此本结论不是把外部代码仓库许可证外推到第三方权重；依据是官方分发仓库本身对包含 ONNX 在内的内容所适用的许可证声明。
- [x] ONNX 是否为官方导出已确认
  - 是。官方 `export_to_onnx.py` 自身导出 Ti 和 S 的 combined / encoder / decoder ONNX，发布提交见上方 `f13035d...`。
  - Ti 文件已在官方 GitHub `weights/` 目录；S 文件在官方 README 链接的官方作者 HF Space。
- [x] 转换脚本仓库及 LICENSE 已确认
  - 官方导出脚本：<https://github.com/yformer/EfficientSAM/blob/main/export_to_onnx.py>
  - 脚本注明导出代码来源：<https://github.com/wkentaro/efficient-sam>（`labelmeai/efficient-sam` 会重定向到此仓库）
  - 该来源仓库的 LICENSE 为 Apache-2.0：<https://github.com/wkentaro/efficient-sam/blob/labelme/LICENSE>
- [x] ONNX 文件可再分发已确认
  - Apache-2.0 允许复制、修改和再分发，包括商用和公开 GitHub Release；需保留许可证、版权/归属声明，并遵循 Apache-2.0 第 4 节的再分发条件。
  - 官方 GitHub 与官方 HF Space 均未发现 NonCommercial、NoDerivatives、研究用途专用、字段限制或额外授权门槛。
  - 未发现 `NOTICE` 文件；README 中的“请引用论文”是归属请求，不是额外许可限制，但发布时应保留。
- [x] 文件 URL、大小、SHA-256 已记录

| 变体 | ONNX 文件 / 官方 URL | 大小 | SHA-256 |
|---|---|---:|---|
| Ti combined | [`efficient_sam_vitt.onnx`](https://raw.githubusercontent.com/yformer/EfficientSAM/f13035d925a0de803e8f733f3239fa05b1fcf36f/weights/efficient_sam_vitt.onnx) | 41,365,520 B | `143c3198a7b2a15f23c21cdb723432fb3fbcdbabbdad3483cf3babd8b95c1397` |
| Ti encoder | [`efficient_sam_vitt_encoder.onnx`](https://raw.githubusercontent.com/yformer/EfficientSAM/f13035d925a0de803e8f733f3239fa05b1fcf36f/weights/efficient_sam_vitt_encoder.onnx) | 24,799,761 B | `84ed466ffcc5c1f8d08409bc34a23bb364ab2c15e402cb12d4335a42be0e0951` |
| Ti decoder | [`efficient_sam_vitt_decoder.onnx`](https://raw.githubusercontent.com/yformer/EfficientSAM/f13035d925a0de803e8f733f3239fa05b1fcf36f/weights/efficient_sam_vitt_decoder.onnx) | 16,565,728 B | `a62f8fa5ea080447c0689418d69e58f1e83e0b7adf9c142e2bd9bcc8045c0b11` |
| S combined | [`efficientsam_s.onnx`](https://huggingface.co/spaces/yunyangx/EfficientSAM/resolve/main/efficientsam_s.onnx) | 106,124,096 B | `b257787eeecdfd0db0626f83a8241874c35c74eb4c25c4d12ff0a478f90f30f9` |
| S encoder | [`efficientsam_s_encoder.onnx`](https://huggingface.co/spaces/yunyangx/EfficientSAM/resolve/main/efficientsam_s_encoder.onnx) | 89,558,337 B | `3eea4544db4647570ca5bea8ab6bbe057f2fc767ad089c14b8f67f482a2493ed` |
| S decoder | [`efficientsam_s_decoder.onnx`](https://huggingface.co/spaces/yunyangx/EfficientSAM/resolve/main/efficientsam_s_decoder.onnx) | 16,565,728 B | `d40a537f617c8ced3b2034b6971bc16cc291c49d3d80f740a394cdb78f0e1d06` |

  - Ti 三个文件由本次核查独立下载并复算 SHA-256；结果与 HF Space LFS 的 `oid` 一致。
  - S 三个文件由本次核查独立下载并复算 SHA-256；结果与 HF Space LFS 元数据一致。
  - HF Space 对应文件提交：combined `9b8bc7c503083f4862ab967427778f2236ac3414`，encoder `f3a99061a01fc175f82d90e9dad1fd1b876d12b0`，decoder `ed30aad48eba602b18116afa2c72bcd3c7b86776`。
- [ ] 预处理、输入形状、输出形状已确认
  - 本项属于模型适配器/运行时验证，不属于本次授权核查，尚未完成。
- [x] 结论：`VERIFIED`
  - 结论范围仅限上表列出的 EfficientSAM-Ti/S 六个官方 ONNX 产物。
  - 可以将这些文件放到公开 GitHub Release 或 `lumedit-ai` mirror，但发布时必须一并提供 Apache-2.0 LICENSE、来源和归属声明，并更新 `THIRD_PARTY_NOTICES.md`。
  - 未解决的问题：没有独立的 weights-only LICENSE 文件；但官方 ONNX 本身随官方仓库/Space 的 Apache-2.0 分发声明发布，且没有发现额外限制。
### 人像抠图：BiRefNet-portrait

**访问日期：2026-09-17**

- [x] 原始模型仓库与版本已记录
  - 官方代码仓库：<https://github.com/ZhengPeng7/BiRefNet>
  - 核对时官方 `main` HEAD：`ebcc0bc8ec7fe919cec829f2dea656b3078acddc`（2026-09-02）
  - 官方 MIT LICENSE 引入提交：`2713d1293ce8a923d5878f1f30177b78770bf24c`（2024-03-11，`Add the MIT LICENSE.`）
  - 官方 HF 权重仓库：<https://huggingface.co/ZhengPeng7/BiRefNet-portrait>
  - 核对时官方 HF 权重 revision：`b6561965a70070d9143fd9e558f6ca3c481510db`（2026-08-29）
  - ONNX 转换仓库：<https://huggingface.co/onnx-community/BiRefNet-portrait-ONNX>
  - 核对时 ONNX revision：`dd7167f6a8b54ff7efc29a4c988938d79866464f`（2025-03-07）
- [x] 权重来源与训练/导出版本已记录
  - 官方权重 model card 明确写明：`This repo holds the official weights of BiRefNet for general matting.`
  - 官方权重文件 `model.safetensors`：884,878,856 B；HF LFS SHA-256 `4a4eb3a5469b75f0cccaec6772c22fc30e6c12ed429c2c0ba71b43e3d8d97182`。
  - ONNX model card 明确声明 `base_model: ZhengPeng7/BiRefNet-portrait`，并指向官方 GitHub 仓库；这建立了转换产物到官方权重的来源链。
  - ONNX 仓库没有发布转换脚本、转换命令或精确的上游权重 commit。来源确认依据是 HF model card 的 `base_model` 元数据，不是数值级权重比对。
- [x] model card 的 `license` 标签已记录
  - 官方 HF 权重 model card frontmatter：`license: mit`。
  - ONNX 转换仓库 model card frontmatter：`license: mit`。
  - ONNX model card 同时包含 `base_model: ZhengPeng7/BiRefNet-portrait` 和官方 `repo_url`。
- [x] MIT 许可证覆盖范围已确认
  - GitHub 根目录 `LICENSE` 是标准 MIT 文本，覆盖官方仓库代码。
  - 官方 HF 权重仓库的 model card 另行声明 `license: mit`；因此官方权重许可证不是简单从 GitHub 代码 LICENSE 外推。
  - ONNX 仓库的 model card 也单独声明 `license: mit`，覆盖该模型仓库中的 ONNX 产物；但仓库没有独立 `LICENSE` 文件。公开分发时应附官方 MIT 全文、版权和归属声明，而不是只依赖网页标签。
- [x] `onnx-community` 转换产物的 LICENSE 已确认
  - ONNX 仓库文件列表中没有独立 `LICENSE` 文件，只有 model card 的 `license: mit` 声明。
  - ONNX 文件由 Xenova/onnx-community 于 2024-08-19 通过 `huggingface_hub` 上传；提交历史未提供转换脚本或转换日志。
  - 未发现 NonCommercial、NoDerivatives、ShareAlike、research-only 等额外限制。
- [x] ONNX 文件可再分发已确认
  - MIT 允许复制、修改、合并、发布、分发、再许可和销售，条件是保留版权声明与许可文本。
  - 因此 fp32 和 fp16 两个固定 revision 文件可以放进公开 GitHub Release 或 `lumedit-ai` mirror，但发布时必须加入 MIT LICENSE、官方版权归属以及 onnx-community 转换来源说明。
  - 该结论只覆盖下列两个精确文件，不外推到其它 BiRefNet 转换或变体。
- [x] 文件 URL、大小、SHA-256 已记录
  - fp32：<https://huggingface.co/onnx-community/BiRefNet-portrait-ONNX/resolve/dd7167f6a8b54ff7efc29a4c988938d79866464f/onnx/model.onnx>
  - fp32 size：972,666,916 B
  - fp32 SHA-256：`1ba1c8ff5a7bbfadc8d8d13fb11d7be793f91f23d9d466549e37a854f6668f99`
  - fp16：<https://huggingface.co/onnx-community/BiRefNet-portrait-ONNX/resolve/dd7167f6a8b54ff7efc29a4c988938d79866464f/onnx/model_fp16.onnx>
  - fp16 size：489,666,272 B
  - fp16 SHA-256：`4c05930c0b6f1418d02eb1de81c46fe37638ba54f5a93adeb5c674521db10110`
  - 两个文件均通过 hf-mirror 传输后独立下载并复算 SHA-256；大小和哈希与 HF LFS 元数据一致。Hugging Face 直连在核查时超时，因此传输使用了 hf-mirror，但 URL 固定到官方 HF revision，哈希以实际下载内容为准。
- [ ] 输出 mask 的通道数、阈值和尺寸已确认
  - 本项属于模型适配器/运行时验证，不属于本次授权核查，尚未完成。
- [x] 结论：`VERIFIED`
  - 结论范围仅限 revision `dd7167f6a8b54ff7efc29a4c988938d79866464f` 的 fp32 与 fp16 `BiRefNet-portrait` ONNX 文件。
  - 工程约束：fp32 972,666,916 B 超过当前 `PER_FILE_CAP_BYTES = 500 * 1024 * 1024`；首版应选 fp16 489,666,272 B，或先调整 ModelStore 上限。
  - 可以放入公开 GitHub Release 或 `lumedit-ai` mirror，但必须保留 MIT 许可证文本、官方版权/归属声明、转换来源和固定 revision。
  - 未解决的问题：ONNX 仓库没有独立 LICENSE 文件，也没有转换脚本/日志来证明数值级权重一致性；本次只确认了 model card 声明的授权链与可追溯来源。运行时预处理、mask 后处理和输出形状仍需 adapter 验证。

### AI 降噪：SCUNet

**访问日期：2026-09-17**

- [x] 原始模型仓库与版本已记录
  - 官方代码仓库：<https://github.com/cszn/SCUNet>
  - 核查时官方 `main` HEAD：`52e440a80a655b01e0b41e9dd9bfe599bc11625e`（2023-12-15）
  - 官方 README 与 `main_download_pretrained_models.py` 将 8 个 SCUNet checkpoint 映射到 `cszn/KAIR` v1.0 Release：<https://github.com/cszn/KAIR/releases/tag/v1.0>
  - 官方 checkpoint 文件为 `scunet_{gray,color}_{15,25,50}.pth` 及 `scunet_color_real_{psnr,gan}.pth`，大小范围 71,973,273–71,982,841 B。
  - 候选 ONNX 仓库：<https://huggingface.co/Heliosoph/scunet-onnx>，固定 revision `6d11417ee2fbcc73783c502a238ac115097754fe`（lastModified: 2026-06-30）。
- [x] model card 的 `license` 标签已记录
  - model card 声明 `license: apache-2.0`、`base_model: cszn/SCUNet`，并称 ONNX 由上游 PyTorch 权重重新导出。
- [ ] Apache-2.0 覆盖范围已确认
  - 上游 `cszn/SCUNet` 的代码 LICENSE 是 Apache-2.0，但没有独立 weights-only LICENSE；Apache 文本是否覆盖训练权重仍需权利人明确说明。
  - 官方 `.pth` 实际由 `cszn/KAIR` v1.0 Release 发布，而 KAIR 仓库为 MIT，因此“官方权重的许可证是 Apache-2.0”这一结论不能成立。
- [x] Heliosoph 仓库中的 LICENSE 文件已确认
  - 固定 revision 下存在 `LICENSE.txt`，内容是 MIT License，Copyright (c) 2020 Kai Zhang。
  - 这与 model card 的 `license: apache-2.0`、README 的“Apache-2.0 — same as upstream”陈述直接冲突。
- [ ] 该 LICENSE 是否覆盖 ONNX 权重已确认
  - 无法确认：仓库同时给出 Apache-2.0 标签和 MIT LICENSE 文本，且没有声明哪一份许可具体覆盖 `.onnx` 与 `.onnx.data`。
  - `HeliosophLLC/DatumV` 转换脚本仓库是 MIT；代码许可证不会自动覆盖脚本生成的模型权重。
- [ ] ONNX 文件可再分发已确认
  - 两个候选许可证都是宽松许可证，但目前存在许可证冲突，不能据此确认再分发授权。
  - 因此当前**不允许**放入公开 GitHub Release 或 `lumedit-ai` mirror。
- [x] 文件 URL、大小、SHA-256 已记录
  - 以下 URL 均固定到 revision `6d11417ee2fbcc73783c502a238ac115097754fe`；SHA-256 来自 Hugging Face LFS 元数据，默认 `scunet_color_real_psnr` 的 graph 与 external data 已通过 hf-mirror 独立下载并复算一致。
  - Hugging Face 直连在核查时超时，因此传输使用 hf-mirror；下面保留官方 HF canonical URL。
  - [`scunet_color_15.onnx`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_color_15.onnx)：3,795,638 B，`228dfb72f8b5e23d35c0a92048b46ada31676b34e90a1ced6d221377861ffd6b`
  - [`scunet_color_15.onnx.data`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_color_15.onnx.data)：73,138,176 B，`4f2cdeeade2744b8fefdae9d572c8c71d84bc153e4863579c5f8fe680a3b1c74`
  - [`scunet_color_25.onnx`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_color_25.onnx)：3,795,638 B，`76170f1fcb84d3b3d38c4e7133a658bbbb70504e3dc5e4e4d1f7b0c395c093be`
  - [`scunet_color_25.onnx.data`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_color_25.onnx.data)：73,138,176 B，`f46aa0f533e5bb8b2485a6531a205e270f4a7be2447880a12d97f5f00b1e70c9`
  - [`scunet_color_50.onnx`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_color_50.onnx)：3,795,638 B，`691b995af0700809ddf882265de4a68373b2d2af9d4a89daca662b828686229d`
  - [`scunet_color_50.onnx.data`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_color_50.onnx.data)：73,138,176 B，`a12e0931304ea43d3367d5f5848099e46fdafe07fd2126ed207ceca02989d446`
  - [`scunet_color_real_gan.onnx`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_color_real_gan.onnx)：3,798,249 B，`e2bf014ad711f99322f2a94304431ffd6766b79ff00bcebb87d1a4f71c127b2d`
  - [`scunet_color_real_gan.onnx.data`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_color_real_gan.onnx.data)：73,138,176 B，`1e8d582046abf4a773215445c248d0f54751a57d69d2a2312ec59f1150256b79`
  - [`scunet_color_real_psnr.onnx`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_color_real_psnr.onnx)：3,798,678 B，`231be201ab413dbc999d7951caa9844846b93a12a40a41e037d6b5888ed4e88c`（独立复算一致）
  - [`scunet_color_real_psnr.onnx.data`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_color_real_psnr.onnx.data)：73,138,176 B，`98825ea1210b641c71e5f052f582c70c49fd44b35387ebe2c034268c17df3feb`（独立复算一致）
  - [`scunet_gray_15.onnx`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_gray_15.onnx)：3,795,216 B，`c6232300c76cbf7b616bfc6a37376c5ff1896a20714d0a055307b617a6211f22`
  - [`scunet_gray_15.onnx.data`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_gray_15.onnx.data)：73,138,176 B，`95bf90d3d1fef6b42bfd9c721d08435c6d741bf15d8c3cca2669f8bd0cd758e9`
  - [`scunet_gray_25.onnx`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_gray_25.onnx)：3,795,216 B，`9ce980024c318cbe73e0f5b2c654b13f8c4d361736f1b5382850896f8cb43826`
  - [`scunet_gray_25.onnx.data`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_gray_25.onnx.data)：73,138,176 B，`22d33a24188569d12e7dbdd64dc574edaf9936eb96044ac701e8fabd5eda05e3`
  - [`scunet_gray_50.onnx`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_gray_50.onnx)：3,795,216 B，`bef6220daaddcd5c69c01239eee9677b6e92f1ae8e1e13c36718cb5c2a8aefd1`
  - [`scunet_gray_50.onnx.data`](https://huggingface.co/Heliosoph/scunet-onnx/resolve/6d11417ee2fbcc73783c502a238ac115097754fe/scunet_gray_50.onnx.data)：73,138,176 B，`e272dbb7cc2e0887a49bdade8f32e73d057b664303e29c43edcf7f46d8d93ce3`
- [ ] 输出图像尺寸和色彩空间已确认
  - model card 声明 color 输入输出为 NCHW RGB float32 [0,1]、gray 为单通道，H/W 保持不变且需被 8 整除；本次授权核查未做运行时适配器验证。
- [x] 额外 restrictions / NOTICE / 研究用途限制已检查
  - 在官方 SCUNet 仓库、KAIR Release、Heliosoph model card 与两份 LICENSE 文本中未发现 NonCommercial、NoDerivatives、ShareAlike 或研究用途限制。
  - 未发现 `NOTICE` 文件；论文 citation 是学术引用说明，不构成额外许可条件的明确文本。
- [x] ModelStore 单文件大小核查
  - 每个 `.onnx` 和 `.onnx.data` 文件都低于当前 `PER_FILE_CAP_BYTES = 500 * 1024 * 1024`；最大的 external data 为 73,138,176 B（约 69.75 MiB）。
  - 这不是单文件上限问题；但 external data 必须与对应 `.onnx` 同目录下载，当前单文件 descriptor 模型后续需要支持 sibling files。
- [x] 结论：`UNVERIFIED`
  - 已满足：官方来源可追溯、ONNX 文件 URL/大小/SHA-256 完整、默认变体哈希已独立复核、未发现 NonCommercial/NoDerivatives/研究用途限制。
  - 未满足：model card 的 Apache-2.0 与仓库 `LICENSE.txt` 的 MIT 冲突；官方 `.pth` 又来自 MIT 的 KAIR Release，无法确认哪一份许可证明确覆盖 Heliosoph 生成的 ONNX 权重。
  - 当前不能放入公开 GitHub Release 或 `lumedit-ai` mirror。解除阻断需要转换发布者给出一致且明确覆盖 `.onnx/.onnx.data` 的许可证声明，或权利人确认上游权重许可证及其再分发范围。
  - 未标记 `REJECTED`：当前冲突的两份许可证均为宽松许可，且没有发现禁止再分发条款；问题在于许可归属不明确，而不是已确认禁止。

### AI 超分辨率：Real-ESRGAN (Heliosoph)

**访问日期：2026-09-17**

- [x] 原始模型仓库、权重来源与版本已记录
  - 官方代码仓库：[xinntao/Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN)，核查时 `master` HEAD：`a4abfb2979a7bbff3f69f58f58ae324608821e27`。
  - 官方 model zoo：[docs/model_zoo.md](https://github.com/xinntao/Real-ESRGAN/blob/a4abfb2979a7bbff3f69f58f58ae324608821e27/docs/model_zoo.md)，其中 `realesr-general-x4v3` 指向 Release `v0.2.5.0`。
  - 官方权重：[realesr-general-x4v3.pth](https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth)，4,885,111 B；本次独立下载并复算 SHA-256：`8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292`。
  - 官方推理配置：[inference_realesrgan.py](https://github.com/xinntao/Real-ESRGAN/blob/a4abfb2979a7bbff3f69f58f58ae324608821e27/inference_realesrgan.py) 中 `realesr-general-x4v3` 使用 `SRVGGNetCompact(num_feat=64, num_conv=32, upscale=4, act_type='prelu')`。
  - 候选 ONNX 仓库：[Heliosoph/realesrgan-onnx](https://huggingface.co/Heliosoph/realesrgan-onnx)，固定 revision `488e5dda07333179f229a6205d92135eea4c25e9`；仅包含 `realesr-general-x4v3.onnx`，无 external data。
- [x] model card 的 `license` 标签已记录
  - [model card](https://huggingface.co/Heliosoph/realesrgan-onnx/blob/488e5dda07333179f229a6205d92135eea4c25e9/README.md) 声明 `license: bsd-3-clause`，并写明 `base_model: xinntao/Real-ESRGAN`、ONNX 是 `realesr-general-x4v3` 的导出、上游 GitHub 权重是权威来源。
  - 官方 `xinntao/Real-ESRGAN` 不是可用的公开 Hugging Face model repo；HF API 查询返回 401 / 无公开 model card，因此不能把它当作官方权重许可证来源。官方来源应固定为 GitHub 仓库与 Release。
- [ ] 代码 LICENSE 与权重 LICENSE 的覆盖范围已分别确认
  - 官方 [LICENSE](https://github.com/xinntao/Real-ESRGAN/blob/a4abfb2979a7bbff3f69f58f58ae324608821e27/LICENSE) 为 BSD-3-Clause，Copyright (c) 2021 Xintao Wang；可证明官方仓库采用 BSD-3-Clause，但未发现单独 weights-only LICENSE，也未找到明确说明该 `.pth` Release 资产适用哪份许可的文本。不能仅凭代码 LICENSE 断言权重许可证。
  - Heliosoph 仓库自己的 [LICENSE.md](https://huggingface.co/Heliosoph/realesrgan-onnx/blob/488e5dda07333179f229a6205d92135eea4c25e9/LICENSE.md) 也是 BSD-3-Clause，model card 称“same as upstream”；这可支持 Heliosoph 对其仓库内容的再分发声明，但没有消除上游权重许可范围的歧义。
- [x] ONNX 来源的技术一致性已核对
  - model card 明确声称来自官方 `realesr-general-x4v3`；但仓库中没有转换脚本、官方 checkpoint SHA、转换日志或数值一致性报告。
  - 本次在临时目录实际下载并运行 ONNX：输入 `1×3×8×8`，输出 `1×3×32×32`，确认 4× RGB 形态；二进制元数据含 `pytorch 2.1.2`，图中有 34 个 Conv、33 个 PRelu、DepthToSpace，和官方 `SRVGGNetCompact` 的结构一致。
  - 结构一致只能证明架构契合，不能替代产物级数值/权重来源证明。
- [x] 转换/发布仓库 LICENSE 已检查
  - Heliosoph ONNX 仓库有独立 `LICENSE.md`；同时核查了 [HeliosophLLC/DatumV](https://github.com/HeliosophLLC/DatumV)（MIT，Copyright 2026 Heliosoph LLC），但其公开树中未找到 Real-ESRGAN 的导出脚本。
- [x] ONNX 文件 URL、精确大小、SHA-256 已记录
  - 固定 revision URL：[realesr-general-x4v3.onnx](https://huggingface.co/Heliosoph/realesrgan-onnx/resolve/488e5dda07333179f229a6205d92135eea4c25e9/realesr-general-x4v3.onnx)
  - 大小：4,871,181 B；SHA-256：`09b757accd747d7e423c1d352b3e8f23e77cc5742d04bae958d4eb8082b76fa4`
  - Hugging Face 直连核查超时，实际传输使用 hf-mirror；URL 固定到官方 revision，并已独立下载复算，大小/哈希与 HF LFS 元数据一致。
- [x] 额外 restrictions / NOTICE / 研究用途限制已检查
  - Heliosoph 仓库文件列表只有 `.gitattributes`、`LICENSE.md`、`README.md` 和 ONNX；未发现 `NOTICE`、NonCommercial、NoDerivatives、ShareAlike 或研究用途限制。
  - ONNX 内部可读元数据未发现许可证、研究用途或额外限制字段；BSD-3-Clause 的署名/许可证保留条件仍需在发布时满足。
- [x] ModelStore 单文件大小上限核查
  - 文件大小为 4,871,181 B（约 4.65 MiB），低于当前 `PER_FILE_CAP_BYTES = 500 * 1024 * 1024`，且没有 external data sibling 文件。
- [x] 放大倍率、输入输出形状与预处理说明已记录
  - model card 声明动态 `[1,3,H,W]` 输入、`[1,3,4H,4W]` 输出、RGB float32、`[0,1]`、无 mean/std；本次最小运行验证了 4× 输出形状。适配器级 tile/内存验证尚未做。
- [ ] ONNX 文件可再分发已确认
  - 现在只能确认 Heliosoph 仓库自带 BSD-3-Clause 文本且上游项目整体采用 BSD-3-Clause，不能同时证明上游 `.pth` 的独立 weights-only 授权范围，也不能证明该 ONNX 与官方 checkpoint 的数值一致性。
  - 因此当前**不允许**将其放入公开 GitHub Release 或 `lumedit-ai` mirror，除非取得上游权重许可范围的明确声明，或由 Heliosoph 提供转换脚本/checkpoint SHA/数值比对来闭合来源链。
- [ ] 结论：`UNVERIFIED`
  - 已满足：固定来源、官方权重 URL/大小/哈希、ONNX URL/大小/SHA-256、架构一致性、无额外限制、低于 ModelStore 单文件上限。
  - 未满足：官方权重的 weights-only 许可范围、ONNX 转换产物级来源证明。
  - 未标记 `REJECTED`：没有发现禁止再分发条款；阻断点是授权链和来源链尚未闭合，而不是已确认禁止。

### 生成式移除：LaMa (g-ronimo)

**访问日期：2026-09-17**

- [x] 原始 LaMa 官方仓库、权重来源与版本已记录
  - 官方仓库：[advimman/lama](https://github.com/advimman/lama)，固定 revision [`786f5936b27fb3dacd2b1ad799e4de968ea697e7`](https://github.com/advimman/lama/commit/786f5936b27fb3dacd2b1ad799e4de968ea697e7)。
  - 官方 README 将预训练模型链接到 Google Drive folder `1B2x7eQDgecTL0oh3LSIBDGj0fTxs6Ips`，并列出 `big-lama`、`big-lama-regular`、`lama-fourier` 等配置；官方 GitHub 没有 Release 或 tag，也没有稳定的权重 revision、文件名或 checksum。
  - 官方仓库根 [LICENSE](https://github.com/advimman/lama/blob/786f5936b27fb3dacd2b1ad799e4de968ea697e7/LICENSE) 为 Apache-2.0，Appendix 标注 `Copyright [2021] Samsung Research`；仓库中没有单独的 weights-only LICENSE、NOTICE 或官方权重 model card。
- [x] g-ronimo model card 的 `license` 标签已记录
  - [model card](https://huggingface.co/g-ronimo/lama/blob/418036c6b541e526cdbb0bead1ec3a87dabede53/README.md) YAML 声明 `license: apache-2.0`；固定 revision 为 `418036c6b541e526cdbb0bead1ec3a87dabede53`。
  - [Hugging Face API](https://huggingface.co/api/models/g-ronimo/lama) 的文件清单显示仓库只有 `.gitattributes`、`README.md`、示例图片和 ONNX 文件；没有独立 `LICENSE` 或 `NOTICE` 文件。
- [ ] 代码 LICENSE 与权重 LICENSE 的覆盖范围已分别确认
  - 官方仓库根 LICENSE 为 Apache-2.0，但官方 README 将权重放到外部 Google Drive；仓库文本没有说明该根 LICENSE 是否自动覆盖 Google Drive 中的权重文件。
  - g-ronimo model card 声明 Apache-2.0，但没有说明其授权来源、是否获得上游权利人的再许可，或该声明是否覆盖全部 ONNX 变体及其对应源权重。
  - 因此当前不能把 `advimman/lama` 的代码 LICENSE 或 g-ronimo 的 model card 标签直接视为完整权重授权链。
- [x] ONNX 来源所能确认的部分已记录
  - model card 原文称这是 Samsung Research 的 LaMa ONNX export，并链接回官方 GitHub；这是上传者声明，不是可验证的转换记录。
  - 仓库没有 `base_model` 元数据、源 checkpoint 名称/revision/SHA-256、转换脚本、导出日志或与官方权重逐值/数值一致性比较。无法确认它对应哪一个官方 checkpoint，也无法证明与官方权重逐权重一致。
- [x] 转换仓库的 LICENSE 与再分发条件已检查
  - g-ronimo/lama 只有 model card、示例图片和 ONNX，没有独立许可证文件、转换代码仓库或转换说明。
  - model card 声明 `apache-2.0`，但该声明与上游权重授权链之间的连接未闭合；本次无法据此确认全部 ONNX 可以再分发。
  - 未发现 NonCommercial、NoDerivatives、ShareAlike、研究用途或其他额外限制；也没有发现任何一方明确禁止再分发。阻断点是授权和来源链不完整，而不是已确认禁止。
- [x] ONNX 文件 URL、精确大小和 SHA-256 已记录
  - 固定 revision：[`418036c6b541e526cdbb0bead1ec3a87dabede53`](https://huggingface.co/g-ronimo/lama/tree/418036c6b541e526cdbb0bead1ec3a87dabede53)。
  - 规范 URL 模式：`https://huggingface.co/g-ronimo/lama/resolve/418036c6b541e526cdbb0bead1ec3a87dabede53/<file>`。
  - `lama.onnx`：209,181,361 B，LFS SHA-256 `44bb92b2693db40bb088dda226365a3aa8080a561584b8b0287ab11a97f9e9e7`。
  - `lama_fp16.onnx`：110,513,159 B，LFS SHA-256 `11ba60a0e23344f7d42d2aba31cf9a599e9d1b3bb265b41b68595e2a2d72df16`；本次已独立下载并复算，结果与 LFS 元数据一致。
  - `lama_512_fp16.onnx`：106,559,381 B，LFS SHA-256 `1fa042eaf30a6660b9190f0a1512d27bdceff90fab172af295303cdf2905e516`。
  - `lama_fp32.onnx`：208,044,816 B，LFS SHA-256 `c4dadf60a359ceb3ec7c4c8eeaa222fa41098b227738cc0d3f9dce4b8ad8a3c7`。
  - `lama_int8.onnx`：61,512,617 B，LFS SHA-256 `1941214c210399eb815eb2d32570ba91d5e6c4ac3de4c939bd3fb09300454972`。
  - `lama_512_int8.onnx`：62,074,990 B，LFS SHA-256 `cab19978adc306622fe37ef60d4a52103b99c98141d499c2a2366a7ed1255dbe`。
  - model card 的文件表记录 5 个 ONNX，仓库树另含 `lama_fp32.onnx`；registry 当前写成 `lama-fp16.onnx`，而实际文件名是 `lama_fp16.onnx`。本次只记录差异，不修改 registry。
  - Hugging Face 直连核查超时；元数据和文件通过 hf-mirror 传输通道读取，规范 URL 固定到官方 HF revision。
- [x] ModelStore 单文件大小上限已核查
  - 六个 ONNX 文件都低于当前 `PER_FILE_CAP_BYTES = 500 * 1024 * 1024`；最大的 `lama.onnx` 为 209,181,361 B，且仓库没有 external data sibling 文件。
- [x] mask 输入格式、归一化和输出尺寸已记录
  - model card 声明输入为 `[1,4,H,W]`：通道 0–2 为已将被遮区域置零的 RGB、范围 0–1，通道 3 为 0/1 二值 mask；H 和 W 必须为 32 的倍数，`lama_512_*` 变体固定为 512×512。
  - model card 声明输出为 `[1,3,H,W]`、RGB、范围 0–1。运行时 adapter 的形状、tiling 和内存验证尚未做。
- [ ] ONNX 文件可再分发已确认
  - 当前只能确认：文件来源、精确大小与 SHA-256 可记录，model card 声明 Apache-2.0，且未发现额外禁止条件。
  - 不能确认：官方 Google Drive 权重本身的许可证覆盖范围、g-ronimo 的再许可权、ONNX 与官方 checkpoint 的产物级对应关系。
  - 因此当前**不允许**将其放入公开 GitHub Release 或 `lumedit-ai` mirror，直到上游权重许可和转换来源链闭合。
- [ ] 结论：`UNVERIFIED`
  - 已满足：固定 revision、六个 ONNX 的 URL/大小/SHA-256、model card 的 Apache-2.0 声明、无额外限制、低于 ModelStore 单文件上限。
  - 未满足：官方权重的 weights-only 许可范围、源 checkpoint 来源、转换脚本或数值一致性证据、g-ronimo 再分发授权链。
  - 未标记 `REJECTED`：没有发现禁止再分发条款；阻断点是授权链和来源链尚未闭合，而不是已确认禁止。
### AI 锐化：待选择

- [ ] 选择来源、许可证和 ONNX 产物都明确的模型
- [ ] 在确认前保持 `ready: false`
- [ ] 不沿用来源不明的 QuickSRNet 文件
- [ ] 结论：`UNVERIFIED` / `VERIFIED` / `REJECTED`

## 3. 代码设计约束

在 checklist 完成前：

```ts
verified: false,
ready: false
```

不允许改成 `true`。

### `AiModelSpec` 最终字段建议

```ts
export type AiSourceType =
  | 'official-onnx'
  | 'official-export'
  | 'community-onnx';

export interface AiModelSpec {
  id: string;
  name: string;
  role: 'single' | 'encoder' | 'decoder';
  version: string;
  file: string;
  url: string;
  size: number;
  sha256: string;
  approxSizeMB: number;

  sourceUrl: string;
  sourceType: AiSourceType;
  converterRepo?: string;

  license: string;
  licenseUrl: string;
  licenseFile?: string;

  verified: boolean;
  ready: boolean;
}
```

### 功能就绪状态应为派生值

`AiFeatureDef` 不再维护独立的 `ready` 字段。建议：

```ts
export function isFeatureReady(feature: AiFeatureDef): boolean {
  return feature.models.every(
    (m) =>
      m.verified &&
      m.ready &&
      !!m.url &&
      !!m.sha256 &&
      m.size > 0
  );
}
```

这样可以避免“模型全部 ready，但功能 ready 仍是 false”的状态不一致。

### FeatureAdapter 是必需的

每个模型都需要自己的推理适配器：

```ts
interface FeatureAdapter {
  preprocess(image: ImageBitmap): Float32Array;
  postprocess(output: Float32Array): ImageBitmap | MaskData;
}
```

EfficientSAM、BiRefNet、SCUNet、Real-ESRGAN、LaMa 的输入输出和预处理都不能直接复用。

## 4. 发布前必须补齐的文件

- [ ] `THIRD_PARTY_NOTICES.md`
- [ ] `licenses/` 下的第三方许可证文本
- [ ] AI 面板中的“来源 / 许可证 / 原始地址”
- [ ] 下载前的许可证确认或明确提示
- [ ] 每个模型的 `sourceUrl`、`licenseUrl`、`licenseFile`
- [ ] 每个模型的 ONNX URL、大小和 SHA-256

## 5. 当前结论

```text
已完成核查：
  EfficientSAM-Ti/S      = VERIFIED
  BiRefNet-portrait      = VERIFIED
  SCUNet                 = UNVERIFIED（Apache-2.0 / MIT 许可证冲突）
  Real-ESRGAN            = UNVERIFIED（官方权重许可范围和 ONNX 来源链未闭合）
  LaMa (g-ronimo)        = UNVERIFIED（转换仓库无独立 LICENSE，源权重与转换证据不足）
  AI 锐化                = UNVERIFIED（尚未选定替代模型）

可分发状态：只有 EfficientSAM-Ti/S 与 BiRefNet-portrait 可分发，且发布时必须保留许可证、版权、归属和转换来源；其余禁止
部署约束：BiRefNet fp32 972,666,916 B 超过当前 ModelStore 单文件 500MiB 上限；如启用只能先选 fp16 489,666,272 B，或显式提高上限
registry 修改：暂缓，AI 功能 ready 全部保持 false
公开镜像权重：已 VERIFIED 的两个模型在补齐 THIRD_PARTY_NOTICES 后可镜像；其余禁止
```

在其余核查项和 registry 更新完成前，代码可以继续做类型和适配器设计，但不能把尚未核实的模型标记为可分发，也不能上传对应权重。