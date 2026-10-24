# 非破坏性 RAW 开发窗口设计

日期：2026-10-24（Asia/Shanghai）

## 意图

把 RAW 导入前的解码与基础开发从 LumEdit 主编辑器分离为独立 RAW 开发窗口，提供接近 Adobe Camera Raw 的工作流：用户确认开发结果后才进入主编辑器，但后续能随时回到 RAW 窗口重调，所有结果保持非破坏性。

## 目标

- RAW 文件打开、拖放、会话恢复或工程重新定位时一律先进入 RAW 开发窗口；JPEG、PNG、TIFF 及其他非 RAW 格式保持现有直接进入主编辑器的流程。
- RAW 窗口负责相机白平衡、曝光、白黑点、RAW 品质、高位深开关、缓存位置与限额、解码进度及明确错误信息。
- “在 LumEdit 中打开”只保存原 RAW 的受授权参照、开发参数和不透明 cache manifest；不写出或把预览 PNG 当成主来源。
- 主编辑器能通过“返回 RAW 开发”重新打开相同设置；成功重新开发后，以同一项目编辑参数重渲染。
- 原文件丢失或 manifest 失效时，项目保留全部 LumEdit 编辑参数和最后预览，提示重新定位原 RAW；绝不静默降为嵌入 JPEG。
- 用户可选择导出 16 位 TIFF/PNG 作为可携副本，但这不是主项目来源。
- 首阶段不展示无法真正改变 RAW 解码的假控件：开发窗口先提供 quality、高位深、缓存与精确错误恢复；相机白平衡、曝光、白黑点等真正 RAW 控件待解码契约支持后单独交付。
- 项目内嵌小型最后预览；原 RAW 移走或工作 cache 被 purge 后仍能查看项目并触发“重新定位 RAW”。
- 返回 RAW 开发只保证当前应用会话内不清空主编辑器历史；跨重启继续沿用项目只保存参数、不持久化 undo 历史的既有规则。
- 重新定位只接受内容指纹完全匹配的原 RAW；不同文件不能替换既有 RAW source。

## 非目标

- 不在本阶段实现厂商私有调色档案、相机匹配色彩或镜头数据库；这些仍是后续能力。
- 不承诺 PS/ACR 的色彩数值一致性。
- 不让 RAW 窗口直接修改主编辑器的创意调色、图层、AI 或局部修图参数。

## 已有基础

- 已有 `RawWorkflow`、受管 manifest cache、显式高位深同意、浮点预览、PNG16 导出和项目 `raw` 参数组。
- 主编辑器已有 `rawSource` 及 `ImageRenderer.setRawSource()`，但 UI 将确认步骤嵌在 RAW 面板内，失败映射为过宽的 `RAW_DECODE_UNAVAILABLE`。
- 项目文件已保存不透明 RAW source reference；恢复不能自动配置磁盘或自动重解码。

## 方案对比

1. 参数式非破坏性 RAW 窗口（选择）
   - 保存 source locator、开发参数、manifest identity 与有效性状态；缓存可重新生成。
   - 优点：可回到 RAW 重调，项目小，符合用户预期；缺点：原文件移动后须重新定位，需管理 cache 生命周期。
2. 导入时烘焙 16 位 TIFF/PNG
   - 优点：项目可移植、实现简单；缺点：无法回到真实 RAW 开发，不符合本次目标。
3. 不保留 cache、每次返回均重新解码
   - 优点：低磁盘占用；缺点：交互慢、浪费 CPU，和已有安全 cache 基础冲突。

## 交互流程

```text
打开 / 拖放 RAW
  -> RAW 开发窗口（快速预览）
  -> 可选：开启高位深 / 选择缓存位置及配额
  -> 调整 RAW 开发参数
  -> “在 LumEdit 中打开”
  -> 主编辑器（持有参数式 RAW source）
  -> “返回 RAW 开发”
  -> 更新 manifest/预览并重渲染，不清空主编辑参数
```

取消则关闭 RAW 窗口而不创建项目或缓存条目。非 RAW 从所有入口直接进入主编辑器。高位深失败应留在 RAW 窗口，提供“重试 / 使用兼容预览 / 取消”；兼容预览进入主编辑器时必须带明显来源状态。

## 数据与恢复

- 新增版本化 `rawDevelopment` 项目组：原文件 locator（不存进 cache manifest）、文件指纹、开发参数、quality、source state、manifest identity、内嵌的小型最后成功预览与 fallback reason。
- manifest 只作为可失效派生数据，不是项目真实性来源；manifest 版本未知、校验失败或 cache 已清理时标记为 stale，回 RAW 窗口重建。
- 打开项目时绝不自动启用高位深、选目录或创建缓存。原文件存在且用户已授权时，窗口显示“重新开发”；否则显示“定位原 RAW”。重新定位必须通过指纹一致性检查。
- 返回 RAW 开发后，成功提交才原子替换主编辑器 source；取消/失败保留旧 source 与所有主编辑参数。

## 模块边界

- 新 `RawDevelopWindow`/route 控制器拥有临时 RAW 开发草稿与确认/取消。
- `RawWorkflow` 继续拥有 cache consent、worker job、manifest 和进度；需拆出可重用的 prepare/develop/commit API，避免 UI 直接管理磁盘路径。
- `editor` store 只在确认时接收 immutable `RawDevelopedSource`，并在重新开发成功后刷新渲染器而不 reset params/history。
- 主进程继续拥有 native picker、路径授权、LibRaw、cache 与 source relocation；renderer 只收到显示位置和不透明 token。

## 错误与舒适度

- 用结构化错误代替单一 `RAW_DECODE_UNAVAILABLE`：worker unavailable、LibRaw missing、source missing、cache capacity、cache consent denied、unsupported RAW、cancelled。
- 开发窗口显示当前阶段、可恢复建议和兼容预览；主编辑器只显示 compact source badge，不抢占画布。
- 把大型解码与 cache I/O 保持在已有 worker/main-process 路径；滑杆预览使用 debounce/cancel generation，过期结果不可覆盖较新的草稿。

## 验收

- RAW 打开先显示开发窗口；取消不创建项目或 committed cache entry。
- 确认后项目保存并重开，能返回开发窗口，且主编辑参数、图层与历史不丢失。
- 原 RAW 移走、cache 被 purge、manifest 版本未知都产生安全可见状态，而不是 silent fallback。
- 高位深错误能显示精确恢复动作；兼容预览与高位深来源在 UI/导出中可区分。
- 普通 JPEG/PNG 流程和既有项目不回归。
- 打开或拖放 RAW 一定进入 RAW 开发窗口；打开或拖放非 RAW 一定不触发该窗口。

## 待实现者决定

- 采用 modal route 还是独立 Electron BrowserWindow；默认选择 modal route，先复用同一进程上下文与现有 IPC，之后再评估独立窗口。
- 首阶段提供基础 RAW 控件（quality、高位深、缓存、WB/exposure 占位）还是仅迁移现有高位深/cache 控件；真正 WB/exposure 控件必须在解码契约支持后加入，不能伪造效果。
