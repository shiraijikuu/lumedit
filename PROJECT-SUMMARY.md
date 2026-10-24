# LumEdit 项目总结

更新日期：2026-10-25（Asia/Shanghai；主树 `E:\codex\lumedit`）

## 当前目标

维护一套同源码、双档发布的 Windows 本地照片编辑器：公开基础档保持 `0.6.0`，自用 AI 档保持 `0.6.5`，通过递增 build 号发布同版本修复包。

主树已接入非破坏性 RAW 开发窗口的入口、原子确认、工程重开、返回开发与默认缓存闭环。高位深仍由用户主动开启；本轮已生成 Basic `0.6.0 build 29` / AI `0.6.5 build 30` 本地测试包，未正式发布、未上传 AI。

## 主要结构

- `src/`：Vue 渲染层、编辑参数、GPU 渲染 Stage、状态管理与界面。
- `electron/`：主进程、文件授权、插件/模型管理、MCP Bridge、RAW 与 AI worker 生命周期。
- `scripts/`：双档构建、发布、包内容核验及模型清单工具。
- `test/`：Node、Electron、GLSL、RAW、编辑器状态和发布流程回归测试。
- `release/basic/`、`release/ai/`：最近一次打包后可发布的资产。
- `releases/v0.6.0/`、`releases/v0.6.5/`：按版本归档的安装包、blockmap、更新清单与发布说明。

## 关键决策

- 语义版本固定为 Basic `0.6.0` / AI `0.6.5`，当前测试构建为 Basic build 29 / AI build 30；只递增 build，不恢复 `0.6.2` / `0.6.7` 旧版本线。
- `0.6.1`、`0.6.2` 属内部版本，不修改其兼容或更新判断。
- `dist` / `publish` 共用 `scripts/tier-meta.mjs`，默认公开档为 Basic；AI 档只允许本地构建，发布脚本会明确拒绝上传。
- 完整参数恢复统一经过 `ensureEditParams` 与深克隆，避免撤销、工程或启动会话遗漏新参数组。
- 公开 Basic 只打包允许再分发的模型；AI 档保留完整本地模型集。

## 当前状态

- RAW 开发窗口已使用不透明主题色；确认流程改为先准备图片、cache lease、样本 tile 与 renderer 有界预热，全部成功后才同步替换主编辑器。失败或取消不会关闭旧 bitmap，也不改路径、参数、图层或 undo。
- RAW 工程保存显示名称、不保存原始文件路径；重开时先显示有界内嵌预览，manifest 可用则恢复高位深。RAW 面板新增「返回 RAW 调整」，重新开发与取消不重载主图。
- RAW 缓存默认跟随 LumEdit 数据根，通常位于软件旁 `LumEditData\raw\raw-v1`；安装位置不可写时由数据层回退 userData。普通导入不弹位置选择，只有用户主动更改位置时才弹选择器。
- Basic `0.6.0 build 29` 与 AI `0.6.5 build 30` 的完整 `win-unpacked`、NSIS 安装器、blockmap 与 `latest.yml` 已生成到 `E:\lumedit-dist\basic` / `ai`。两档 ASAR 核验通过；AI 仅本地测试，未上传。
- 英文顶栏品牌副标题已固定为单行；1360px 真包下高度由 28.8px 恢复为 14.4px，全部按钮保持在 50px 顶栏内。
- 主进程已保护诊断输出流；启动终端或自动化管道关闭后，stdout/stderr 的 `EPIPE` 不再造成 JavaScript 崩溃框。AI 真包以相同关闭管道场景运行 8 秒后仍存活且 CDP 可访问。
- 两档打包版均用 `E:\图片\10.2\raw\_ELY0142.ARW` 完成真实 UI 流程：窗口不透明、兼容确认、返回后取消保持状态、高位深解码与确认均通过，7028×4688、532 tiles。隔离 user-data 与测试 cache 已清理。
- 已修复并验证：完整参数恢复、XMP sidecar 授权和默认位置、RGB/红/绿/蓝分通道色阶、插件与模型路径穿越、ZIP/模型容量限制、MCP 关闭断线、AI worker 就绪失败/超时、双档发布路径与液化真实实现测试。
- README、CHANGELOG、发布说明和基础档更新公告已同步。
- 发布与构建工具已低风险加固：Basic 发布前检查安装器、blockmap、`latest.yml` 齐全；安装包上传和模型 SHA-256 使用串流；Windows 构建不再依赖 `shell: true`；测试生成物已加入忽略规则。
- 预览渲染的参数快照现在与 rAF 出图一起合帧：滑杆在同一屏幕帧内的连续输入只会深拷贝最终参数一次，减少主线程分配和 GC 压力，画质与最后一次输入结果不变。
- 直方图与示波器改为按可见需求启动：隐藏的常驻右侧面板不再周期性触发 GPU `readPixels` 与两套像素统计；面板重新可见时立即分析当前画面。
- 旧发行基线仍可作为历史参考，但当前隔离测试产物已经推进到 Basic build 29 / AI build 30；`E:\lumedit-dist` 已由最终测试包覆盖。
- 该批性能改动已通过类型检查和 AI 渲染 smoke（401 项）；当时未打包，现已包含在 2026-10-25 的 `build 26` / `build 27` 两档包里。
- 高位深 RAW 采用 B 路线；Task 1–7 已建立 versioned binary16 linear Rec.2020/D65 manifest、受管派生缓存、LibRaw 中性解码、浮点预览、PNG16 共享来源导出与显式同意工作流。各任务的专项验证见 `.superpowers/sdd/2026-10-23-high-bit-depth-raw-foundation/` 报告；整合仍依赖用户未提交基线接线，任务提交不是独立可打包快照。
- Task 8 新增严格性能门禁及可复现本地采集器。`raw-bench.test.mjs` 与 typecheck 本轮通过；缺 telemetry / budget 的命令和输入本地 SwiftShader JSON 的命令均按设计 exit 1。本机三轮真实缓存 / 中性 CPU PNG16 / 合成 DNG LibRaw 及 SwiftShader 数据存于 `docs/benchmarks/raw-local-2026-10-24.json`，不表示真实硬件验收通过。
- 2026-10-25 主树替换后重新执行完整 `smoke:matrix`：Node 265 项、GLSL 24 项、AI 401 项、Basic 405 项均通过，0 失败；RAW 的真实 LibRaw、中文路径、binary16 高位深交接与窗口路由也通过。开发态仅有既有 CSP、WebGL `readPixels` 性能提示。
- `docs/raw-foundation-readiness.md` 维护支持 / 备援 / 阻止矩阵及发布阻塞项。CPU16 备援仅支持中性参数，AI / 水印 / 位图叠加 / 非 PNG16 等需明确兼容选择；浮点 atlas 预览为有界采样。
- 2026-10-25 02:23 / 02:26 两档最终重打完成。`E:\lumedit-dist\basic\LumEdit-0.6.0-setup.exe` 为 831,593,374 bytes，`E:\lumedit-dist\ai\LumEdit-0.6.5-setup.exe` 为 2,170,989,759 bytes；免安装版位于各档 `win-unpacked\LumEdit.exe`。两档未签名，Windows 可能显示 SmartScreen。
- 高位深缓存默认可用，不要求先选位置、填配额或确认；内置根改为 `DataDirManager.getRoot()/raw`，最终目录为 `raw/raw-v1`。默认配额 8 GB、AHD 高质量、可调 1–200 GB；只有 `changeRawCacheLocation` 主动改位置时才使用一次性 token 与原生选择器。
- 缓存默认值改动的验证：`smoke:raw-cache-setup` 通过（无同意启用、配额持久化、换位置自动清理、恢复默认、purge、设置归一化钳制）；`smoke:raw-workflow` 新增「无 offer 也能启用且不带 token、默认质量 high」断言并通过；`smoke:raw-redevelop`、`smoke:raw-contract`、`smoke:raw-cache` 21 项、`smoke:raw-routing`、`smoke:raw-recovery`、`raw-develop-ui`、editor 回归 4 项、`typecheck` 全部通过。实机用 CDP 在隔离 `--user-data-dir` 下验证：`settings()` 返回 8 GiB 与内置位置、`enableDefault()` 成功、`setQuota(4 GiB)` 生效且不移动位置、`resetLocation()` 保持启用、`purge()` 回收 23 字节。
- 打包后核验：`node scripts/check-asar.mjs release/build/basic/win-unpacked/resources/app.asar --tier=basic` 通过（2351 条目，渲染层、主进程、RAW worker 齐全，6 个随包模型逐个核对 sha256 / 许可证 / redistribution 全部 allowed）。两档 asar 里都能搜到 `rawDraftBypassed`、`RAW adoption requires recoverable source`、`raw-development-invalid`、`keepRawDevelopment`、`RAW cache quota exhausted by in-use entries`，以及本轮新增的 `rawCache:enableDefault`、`rawCache:settings`、`raw-cache-settings.json`、`highLocationBuiltIn`。基础档免安装版用隔离 `--user-data-dir` 加 `LUMEDIT_MCP_PORT=17831` 实测启动成功，桥接认证返回 `tier=lumedit`，`mcp.listTools` 返回 92 个工具，与本次改动前的指纹一致（这次没有增删工具）。
- 2026-10-24 已在隔离工作树通过显式 `electron-builder.yml` 生成完整内部测试目录 `release/win-unpacked/`；它包含 21 个 AI 模型、LibRaw、MCP 与许可文件，约 3.77 GB。此目录仅供本机测试，未生成安装器、未上传、未改变 Basic/AI 正式发行资产。该目录生成于 15:47（`app.asar` 15:45），早于非破坏性 RAW 窗口第一笔提交 `cddf103`（21:25），不含本方案任何功能，已过期，不可作为新功能测试包。新的测试包以上面两条为准，这个旧目录可以直接删。
- 非破坏性 RAW 开发窗口已完成 Task 1 数据契约和 Task 2 主进程定位：项目 v3 保存不透明 source/manifest ID、SHA-256 与大小指纹、quality / 高位深设置和有界最后预览；主进程私有定位表不赋予跨会话权限，显式项目打开、原生选片或已授权最近打开路径重新授权。重定位只接受内容完全匹配，草稿 IPC 仅接收引用并返回无路径的结构化错误。locator 专项、真实 RAW / LibRaw smoke 和 typecheck 通过；完整 smoke 仍因缺 Basic 发布资产停止。draft UI、原子 adoption 和入口路由待 Tasks 3–5；计划见 `docs/superpowers/plans/2026-10-24-nondestructive-raw-window.md`。
- 新增面向交接与验收的 `docs/RAW-DEVELOPMENT-WINDOW-PROPOSAL.md`。Task 3 草稿窗口已完成并处于修复后复审：兼容预览只有在存在通过上限验证的小预览时才可确认，仍不要求启用高位深或快取；尚未挂接入口，原子 adoption / 全入口路由仍待后续任务完成。
- Task 4（原子采用与缓存 lease）已完成，未提交（本工作区约定由用户负责 git 提交）。先前的草稿被替换而非续写：`deps.adopt` 改为同步不可打断的提交，`await` 只出现在预热阶段，取消只能在提交前两个检查点生效；布尔锁换成 `generation` / `activeRun` 序号状态机；`cancelPending()` 不再清空生效来源，`release()` 才负责释放。缓存侧新增引用计数 pin，`evict()` 跳过被 pin 的条目并在装不下时 fail closed，renderer 关闭或崩溃时主进程清空全部 lease。`src/stores/editor.ts` 已接线 `adoptRawDevelopedSource` / `returnToRawDevelopment` / `cancelRawAdoption` / `releaseRawAdoption`。验证：`smoke:raw-redevelop` 13 组通过、`smoke:raw-cache` 20 项通过（含 2 项新 pin 检查）、editor 回归新增 3 项在真实 store 上通过、`smoke:raw` 通过、typecheck 通过；两项变异检查确认测试能抓到竞态与提交顺序回退。报告见 `.superpowers/sdd/2026-10-24-nondestructive-raw-window/task-4-report.md`。
- Task 5（统一入口路由与预览持久化）已完成，未提交。六个入口（文件选择、拖放、最近打开、会话恢复、工程重开、批次切换）收敛到同一条 `openSource` 路由，判定逻辑在 `src/core/raw/sourceRouting.ts` 里是纯函数。`RawDevelopDialog` 已挂载到 `App.vue`，应用内可触达。`loadImageObject` 新增 `keepRawDevelopment`，确认后的首屏加载不再关闭采用预热的缓存。工程重开不自动解码：缓存仍有效时用保存的 manifest 直接恢复高位深来源，否则加载内嵌预览并恢复开发参照。新增 `rawCache:manifest` IPC 只回传 tile 描述，不含路径。验证：`smoke:raw-routing`、`smoke:raw-recovery`、editor 回归 4 项（含真实 `openPicker` 的 RAW 往返）、`smoke:raw-cache` 21 项、`smoke:raw-redevelop`、`smoke:raw` 全部通过，typecheck 通过。报告见 `.superpowers/sdd/2026-10-24-nondestructive-raw-window/task-5-report.md`。
- Task 6（端到端契约测试与文档）已完成，未提交。新增 `test/smoke/raw-window-contract.ts`，在同一个进程里把入口路由、草稿窗口、采用协调器串起来跑六组：四种非 RAW 格式完全绕过窗口；RAW 入口打开窗口并产出有界 compatibility 候选（断言 `editorState()` 一字未变）；确认候选后采用成功且 params / layers / undo 三项逐项相等；高位深草稿产出 ready 候选并干净采用，lease 顺序为 `pin → preflight → adopt`；取消后已采用来源与编辑器状态均不变；失败草稿 `candidate === null`、`confirmDraft()` 返回 null、可恢复动作恰为 `['relocate','compatibility','cancel']`。这个测试抓到并修掉一个真实产品 bug：`src/stores/rawDevelop.ts` 的 `rebuildRef()` 从不把 `compatibilityPreview` 写进 `ref.lastPreview`，导致高位深解码后的 ready 参照在采用时被 `normalizeRawDevelopment` 判成 stale，工程保存后重开只剩一个需要重新开发空壳。该 bug 在 Task 3 与 Task 4 各自的单测里都测不出来，只有端到端契约测试能抓。文档同步更新 README（新增非破坏性 RAW 窗口一节，改写导入说明、技术栈表、快速开始、管线图与 FAQ 的中英文本）、`release-notes.md` 与本文档。验证：`npm run smoke:raw-contract` 通过、`raw-develop-ui` 回归通过（改了 `rebuildRef` 必须重跑 Task 3 的测试）。报告见 `.superpowers/sdd/2026-10-24-nondestructive-raw-window/task-6-report.md`。

- RAW 窗口 Task 1 复审已修正既有 `raw-workflow.ts` 的项目版本断言，并增加显式 v2 RAW 工程迁移样例；专项 workflow、development contract 和 typecheck 均通过，修复仅涉及测试（`7dd43b2ded38db1ec3f3f5dae4680bce9de754af`）。

- 2026-10-25 修掉两个让高位深 RAW 在真机上完全不可用的问题，都在隔离工作树内完成，未提交、未重打包。一、**LibRaw 命令行解码器按本地 ANSI 代码页打开输入路径，照片放在中文目录下必然失败**（`Cannot open E:\图片\...\_DSC0426.ARW: Input/output error`，退出码 2，上层映射成 `RAW_UNSUPPORTED`，界面显示「载入失败」）。8.3 短路径与 stdin 输入两条路都实测排除后，新增 `electron/rawNative/ansiSourcePath.ts`：文件名是 ASCII 时把子进程工作目录切到源目录、只传相对名（零拷贝，用户这次的情况正是这条）；文件名也含非 ASCII 时在纯 ASCII 临时根下建硬链接（同卷零拷贝），跨卷才复制临时副本，用完 `dispose()` 清理。临时根按 `os.tmpdir`、`C:\Temp`、`C:\ProgramData`、`C:\Windows\Temp` 顺序尝试，只接受纯 ASCII 且 `mkdtemp` 成功者。二、**24MP 高位深草稿撞 120 秒看门狗**。分段测量确认 `dcraw_emu -q 3` 只要 5 秒，其余全在 `RawCacheService.writeTile`：每写一块都 `directoryBytes(staging)` 全量遍历，`evict` 还会遍历所有已提交条目，532 块构成 O(n²)。基准测试实测 87 秒、每 50 块从 1.2 秒涨到 13.3 秒。改为维护 `stagingBytes` / `committedBytes` 两个内存计数器：写块只做整数加法，`evict` 先用计数器提前返回、真删前仍全量扫描并把结果回写校准，提交与取消各重算一次 staging，写失败也重算。基准降到 2.7 秒、每 50 块恒定 250 毫秒。同时把兼容预览 PNG 超 1 MiB 就放弃改成 1024 / 768 / 512 逐级缩小重试，并修掉 `rawDevelop.ts` 三处把 Vue 响应式代理直接塞进跨进程结构的 `An object could not be cloned`。验证：新增 `test/smoke/raw-ansi-path.ts` 与 `test/bench/bench-cache-write.ts`，`raw-neutral-libraw.mjs` 加两组中文路径并与 ASCII 基线逐块比对 sha256 一致；`smoke:raw`（含 `raw-e2e`）、`smoke:raw-cache` 21 项、`smoke:raw-cache-setup`、`smoke:raw-redevelop`、`smoke:raw-routing`、`smoke:raw-recovery`、`smoke:raw-contract`、`typecheck` 全通过。CDP 实机：中文路径 24MP ARW 高位深解码 16.9 秒到 `ready`，走真实确认按钮采用后 `rawSource` 含 532 块，页面无「载入失败」。

## 已知问题

- 当前没有配置代码签名证书，两个 NSIS 安装包均未签名；Windows 可能显示 SmartScreen 提示。
- 当前 RAW 弹窗是来源选择、兼容预览与高位深解码入口，不是 Photoshop Camera Raw 那种完整参数编辑器；完整 ACR 式 RAW 调整界面仍未实现。
- RAW 工程遇到 stale 或缺失 manifest 时能显示内嵌预览并由「返回 RAW 调整」进入草稿窗口，但仍需要用户主动执行重新定位；MCP 的 `image.open` 仍是唯一绕过交互窗口的自动化入口。
- 打开 RAW 不再自动在后台解拜耳全分辨率：`confirmRawDraft` 走 `loadImageObject({ keepRawDevelopment: true })`，该分支按设计跳过 `upgradeRawToFull`，否则会与紧随的 adopt 预热抢同一份缓存。后果是 RAW 面板的「打开 RAW 时自动载入原片」开关对打开路径不再生效，全分辨率改由开发窗口里的高位深开关决定。RAW 面板与几何面板里的手动「载入原片」按钮仍可用。这条是设计取舍，不是 bug，但属于用户可感知的行为差异，已写进 README 与 release-notes。
- 主树替换前的已跟踪改动与会冲突的未跟踪文件分别保存在 `pre-lumedittest-main-tracked-2026-10-25`、`pre-lumedittest-main-untracked-2026-10-25` 两份 Git stash 中；本地模型、LibRaw、`.workbuddy-ai` 与非冲突辅助文件未移动。未发布到 GitHub。
- 缓存类失败在界面上仍不区分原因：主进程 `rawCache` 的 `request` 包装会把所有异常压成 `RAW_CACHE_UNAVAILABLE` / `RAW_CACHE_CAPACITY` 这几个笼统代码。2026-10-25 加了一条只写主进程控制台的原始错误日志（路径仍不外传），界面侧的区分还没做。
- `inspectRawCacheVolume` 靠 PowerShell 查驱动器类型，查不到就返回 `unknown` 并拒绝启用缓存。这是安全上的 fail closed，但 PowerShell 调用失败时会表现成「缓存不可用」，属于待改进的健壮性边界。
- 尚无命名目标硬件档位、真实相机尺寸性能预算、进程树 RAM / 驱动 VRAM 峰值或完整应用端到端时序。系统 temp PPM 的选定卷预算与异常退出恢复、全密度区域叠加和完整 CDP UI 验收仍为发布阻塞项。

## 下一步

- 本轮 RAW 窗口整合与双档测试包已完成。下一步若继续，优先改善 stale 工程的重新定位引导，以及把 `RAW_CACHE_CAPACITY` 呈现为带清理入口的可恢复错误。
- 尚未完成的能力：工程重开遇到 stale 或缺失 manifest 时把用户直接带进重新定位流程（草稿窗口已有 relocate 动作，但 recover 状态没有可信 locator 作为起点）；Electron 实机 UI 验收；把 `RAW_CACHE_CAPACITY` 呈现为带清理入口的可恢复错误。
- 当前测试包是 Basic `0.6.0 build 29` / AI `0.6.5 build 30`。主树已从 `0af0a06` 快进到整合提交 `e00d66c`；确认整合与主树测试通过后，`E:\codex\lumedittest` 工作树已清理，`codex/high-bit-depth-raw` 分支提交仍保留为备用。
- 已安装旧包的用户要拿到本轮修复，必须安装 build 29 / 30 测试包，旧包不会自动获得。
- 如要公开发布，先决定是否配置 Windows 代码签名，再使用 Basic 档发布流程上传 `release/basic/` 资产；AI 档没有上传入口。
- AI 档含 redistribution 为 pending/blocked 的自用模型，不应作为公开发行包上传。
- 若要让已安装用户获得本次预览性能优化，需要在下一批小更新累计后重新打包两档安装器。
- 补齐目标硬件与相机工作负载、明确预算，采集完整 telemetry 后运行 RAW 门禁；解决临时文件 / 区域叠加 / 基线整合阻塞，恢复发布资产后完成 matrix 与 ASAR 核验，再按语义版本规则决定次版本发布与 `releases/vX.Y.Z/` 归档。
