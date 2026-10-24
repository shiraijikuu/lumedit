# 高位深 RAW 底座：未发布的兼容性与验收状态

日期：2026-10-24（Asia/Shanghai）。这是 `codex/high-bit-depth-raw` 隔离工作树的开发状态，现有安装包未包含本轮底座。Basic 与 AI 共用 RAW 核心；本次没有提升版本、打包或发布。

## 支持 / 备援 / 阻止矩阵

“支持”指当前实现及对应合成回归覆盖，不代表真实相机色彩认证或目标硬件性能验收。前置条件是用户明确启用高位深解码；缓存自 2026-10-24 起默认就绪（应用数据目录下的 `raw`，8 GB），只有主动更改位置时才需要原生选择器授权。

| 条件 / 操作 | 当前行为 | 证据与限制 |
| --- | --- | --- |
| 未启用、旧项目、普通位图 | 兼容来源，保留原有 8 位编辑路径 | `raw-workflow`、`raw-workflow-store`；不会默认创建 RAW 缓存 |
| 可用 WebGL2 / float FBO 且完整来源满足分配与工作集预算 | `rgba16f` 浮点预览 | `raw-render` 与本机 SwiftShader 采集；输入为 binary16 线性 Rec.2020/D65 |
| 来源超过纹理 / 分配 / 工作集限制 | `tiled-rgba16f`，完整画面采用有界采样浮点 atlas | `raw-capabilities`、`raw-render`；并非全分辨率区域细节叠加，后者仍为发布阻塞项 |
| 缺少 float 扩展 / FBO 探测失败 | 可见 `rgba8-fallback`，显示声明的预览及原因 | 能力模拟与真实字节预览路径覆盖；不声称预览仍为高位深 |
| context loss / restore | 失效能力缓存、重探测、重读上传来源 | `raw-render`；真实 SwiftShader context restore 回归 |
| 缓存坏块、容量不足、取消 | 明确失败 / 保留可编辑预览，清理受管 staging | `raw-cache`、`raw-high-bit-depth`、`raw-workflow` |
| PNG16、原尺寸、完整浮点渲染可用 | 从相同 RAW manifest/tile 来源运行共享编辑 stages | `raw-export-gpu`；不重取内嵌 JPEG；并非每种创意 shader 都保证无限 HDR 范围 |
| PNG16、浮点容量不足或无浮点支持、参数保持中性 | `cpu-tile-fallback`，有界分块转换并保留 RGB16 输出精度 | `raw-export`；8 MiB 是解码工作 scratch 默认预算，不包含压缩器和最终编码文件内存 |
| CPU 备援下的调色 / 几何 / LUT 等非中性参数 | 阻止导出，要求关闭操作或明确切换兼容来源 | 不静默忽略编辑、不自动改用预览 |
| 活跃 RAW 的 JPEG / PNG8 / TIFF / 导出缩放 / 位图中间阶段 | 阻止高位深导出 | `assertRawExportCompatible`；切换兼容来源后走原有路径 |
| 原生 AI、修补、放大、AI mask / relight / face refine | 阻止高位深导出，明确兼容选择 | `raw-export`、store 回归；不声称 AI 保留 RAW 精度 |
| 水印、位图叠加、剪贴板 / 人像抠图路径 | 阻止高位深输出或要求明确兼容来源 | disabled 水印不阻塞；baseline-only 抠图 guard 需随用户基线整合 |
| HDR / 宽色域工作值 | 缓存和浮点输入保留可表达的负值 / >1 值 | LibRaw uint16 PPM 可能已裁切；PNG16 为 SDR 整数输出，最终裁切；没有 HDR 文件输出承诺 |
| 相机 WB / 矩阵 | LibRaw 各应用一次，后续仅工作 RGB 编辑 | `raw-neutral-libraw`；不提供 OEM 外观、可逆传感器 RAW 或相机 / 镜头 profile |
| 源文件位于中文或其它非 ASCII 目录 | 解码器拿到纯 ASCII 等价路径：档名是 ASCII 就切工作目录传相对档名，否则在 ASCII 临时根建硬连结 | `raw-ansi-path`、`raw-neutral-libraw` 三组路径逐块 sha256 一致；`dcraw_emu` 本身走 ANSI 代码页，8.3 短路径与 stdin 输入实测均不可用 |
| 24MP 级来源的高位深草稿 | 532 块写入走内存计数器，实测 16.9 秒到 ready | `bench:cache-write`（87 秒降到 2.7 秒）、CDP 实机；120 秒看门狗保留 |

## 性能门禁：默认阻止放行

```powershell
node test/smoke/raw-bench.test.mjs
node test/smoke/raw-bench.mjs
node test/smoke/raw-bench-local.mjs --output docs/benchmarks/raw-local-2026-10-24.json
node test/smoke/raw-bench.mjs --tier TARGET --telemetry telemetry.json --budgets budgets.json
```

第二条命令在缺少证据时必须 exit 1 并打印 `RAW_BENCH_BLOCKED`。采集器成功只表示本地诊断生成，打印 `RAW_BENCH_RELEASE_BLOCKED`，不满足硬件门禁。最后一条命令只能使用真实采集的命名硬件档位和明确批准的预算；当前没有这种数据或预算。不为缺项推定数值。

每个 tier / fixture 分别执行门禁。telemetry 与 budgets 都要求 `schemaVersion: 1`、相同 `tierId`、相同 `fixture: { id, width, height, sha256 }`。telemetry 额外要求 `kind: "hardware"`、`capturedAt`，以及 `environment: { cpu, gpu, os, runtime, renderer, acceleration: "hardware" }`；已知软件 renderer 被拒绝。所有指标必须有 `metrics[KEY]: { value, samples, method, coverage }`，预算必须有 `metrics[KEY]: { max, minSamples }`。数值必须有限、非负；耗时 / 峰值不能为零；samples 必须是正整数。缺项、样本不足、超预算均阻止放行。示例字段中的预算应由验收人确定，不能用本地结果反推“通过”的门槛。

| KEY（单位） | 必须采集的范围 |
| --- | --- |
| `firstLegacyPreviewMs`（ms） | 文件打开到首张兼容预览可见 |
| `highBitDepthReadyMs`（ms） | 启用后的 decode + cache commit + upload 到实际就绪预览 |
| `sliderP95FrameMs`（ms） | 固定编辑轨迹的输入到呈现 P95；保留原始样本和采样方法 |
| `peakRamBytes`（bytes） | 整棵 app / worker / decoder / GPU 辅助进程，coverage 必须为 `process-tree` |
| `peakVramBytes`（bytes） | GPU 驱动可归属的峰值，coverage 必须为 `driver`；纹理池计数不等价 |
| `cacheWriteBytes` / `cacheReadBytes`（bytes） | 明确缓存操作的读写字节数，注明 API payload / 文件元数据与 OS 缓存状态 |
| `cacheIoMs`（ms） | 固定读写工作负载总耗时，记录磁盘及冷热缓存条件 |
| `png16ExportMs`（ms） | 相同来源及固定编辑的完整 PNG16 导出 |
| `cacheCleanupMs`（ms） | 清理到受管缓存实际清空 |
| `cacheBytesAfterCleanup`（bytes） | 必须为零，其预算 max 也必须为零 |

其余指标 coverage 为 `operation`。该 schema 验证证据完整性和阈值，真实采样方法仍需人工审阅；字符串声明本身不是硬件证明。硬件矩阵应包含有代表性的真实相机尺寸，不能用 512×256 合成图替代。

## 已采集的本机诊断

原始数据：[raw-local-2026-10-24.json](benchmarks/raw-local-2026-10-24.json)。采集主机是 i5-12400F / Windows x64 / Node 24.19.0 / Electron 44.4.3；渲染强制使用 SwiftShader。所有图像均为公开测试合成数据。

- binary16 gradient：512×256，两块 256×256 tile，共 786432 字节；SHA-256 写在 JSON 内。三轮真实缓存写入 / commit、校验读取、中性 CPU PNG16 编码和 purge，清理后每轮均为零字节。输出 PNG 为 16 位且完整 IDAT 可解压，尺寸与扫描行长度已断言。
- 三轮缓存写入含 commit 约 30.20–33.83 ms，校验读取约 12.27–14.60 ms，中性 CPU PNG16 约 47.00–58.50 ms，purge 约 13.46–16.20 ms。这是小图、API 层、可能热 OS 缓存的诊断，不是磁盘带宽或真实相机导出预算。
- SwiftShader：已创建 bitmap 的上传 / render 60.8 ms，内存 tile 来源就绪 15.4 ms。geometry + adjust 两阶段，10 帧预热后 60 个同步 `setParams/renderPreview/gl.finish` 样本，P95 约 1.3 ms；不含解码、磁盘 IPC、UI 事件或实际呈现，不能当作滑杆 P95。
- 真正 LibRaw + Node worker 的 64×48 合成 DNG 解码运行三轮，保留 2312 个 binary16 红色层级；耗时包含测试进程启动和接收文件写入，不等价于整应用高位深就绪时间。原始合成 DNG 的 hash 在采集前后相同。
- Node RSS 与 texture-pool peak 仅作诊断；JSON 明确注明覆盖范围，未填写 `peakRamBytes` / `peakVramBytes`。

## 发布阻塞项

1. 缺少命名目标硬件档位、验收预算、真实相机尺寸工作负载、完整端到端时序及进程树 RAM / 驱动 VRAM 测量。
2. `npm run smoke:matrix` 已执行，Node 265 项与 editor / MCP / readiness 通过后，`release-paths.mjs` 因缺少 Basic 的安装器、blockmap、`latest.yml` 失败；后续 RAW / GLSL / Basic 不可视为此次 matrix 已通过。独立补跑批次被中止，没有可采信的完成结果。
3. `npm run dist:check` 已执行，缺少 `release/win-unpacked/resources/app.asar`；未打包，因此不生成替代资产绕过检查。
4. LibRaw 临时 PPM 位于系统 temp，独立于已确认的 tile-cache 配额；突发退出的 startup recovery / 选定卷保留空间尚待发布前决定。当前正常 success / error / cancel 清理和 streaming 空间上限已有回归，不能替代异常进程死亡恢复保证。
5. 区域 detail API 已有，但全密度区域叠加未接入；完整 app CDP UI 流程、真实 GPU / 大图 / 色彩准确性仍未验收。
6. 工作树包含用户未提交的基线及 Task 4–7 的 baseline-only 接线；Task 提交本身并非独立可打包快照。整合时必须保留报告中列出的 decoder / detail / RawPanel / EditorCanvas / export guards。

版本审查结论：保持当前 Basic 0.6.0 build 25 / AI 0.6.5 build 26 元数据；这是未发布底座的测试和文档提交。只有完整验收和发布资产齐全后，再按工作区语义版本规则决定兼容新增的次版本升级、更新常量 / 公告并重新打包到 `releases/vX.Y.Z/`。本次没有发布产物。
