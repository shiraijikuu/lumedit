# 右侧栏重构方案（不丢功能版）

> ⚠️ **本文档中的分类方案有效，但配套原型已迭代。**
> - `right-panel-v2.html` —— **已废弃**。它自造了一套浅色配色，与原版深色玻璃 + iOS 蓝不符，
>   且多处简化了功能（细节/辉光被合并、导出只剩 4 个 chip、LUT 只剩 3 个等），用户实测后否决。
> - **`right-panel-v3.html` —— 当前有效版本**。分类沿用本文档（5 大类），
>   配色 1:1 取自 `global.css` / `CollapseSection.vue` / `RightPanel.vue` 的真实值，
>   并按 `REAL-DENSITY.md` 的真实控件密度还原（40 个折叠分组 / 68 个滑块 / PRO 徽章改蓝色 / 补齐顶栏底栏）。

> 目标：18 个平级 tab → 5 大类 + 折叠分组。
> **硬约束：不删除、不合并、不弱化任何现有功能。** 改动只发生在 `RightPanel.vue` 的**编排层**，
> 23 个面板组件与 9 个 `color/` 子组件的**内部实现一律不动**。

---

## 一、为什么这个方案不会丢功能

### 1.1 只改"怎么摆"，不改"是什么"

现在 `RightPanel.vue` 做的是：用 18 个 `v-show` 把 23 个面板摊平。

重构后做的是：**同样的 23 个 `v-show`，套进 5 个大类容器 + 若干 `CollapseSection`**。

面板组件本身一行不改 —— 所以功能逻辑、事件绑定、store 订阅全部原样保留。

### 1.2 全程 `v-show`，零新增 `v-if`

这是功能保全最关键的一点，已实测确认：

```vue
<!-- 现状 RightPanel.vue：全部 v-show（AI 档门控除外） -->
<GeometryPanel v-show="tab === 'geometry'" />
<AiPanel v-if="IS_AI_TIER" v-show="tab === 'ai'" />
```

```vue
<!-- CollapseSection.vue:12 —— 内部也是 v-show，不是 v-if -->
<div v-show="open" class="collapse-body">
```

`v-show` 只切 `display:none`，**组件实例、内部状态、store 订阅全部存活**。
收起分组 ≠ 销毁面板。反过来如果用了 `v-if`，组件会销毁重建，滑块位置/展开状态/临时输入都会丢。

**方案承诺：不新增任何 `v-if` 控制面板显隐**（`IS_AI_TIER` 档位门控保持原样）。

### 1.3 折叠分组是项目既定模式，不是新概念

实测已有 **10 个面板在内部使用 `CollapseSection`**：

```
AdjustPanel  ColorWarpPanel  DetailGlowPanel  FaceRefinePanel  FilterFxPanel
LensPanel    LibraryPanel    LiquifyPanel     RawPanel         RelightPanel
```

其中 `AdjustPanel` 内部已有 **11 个折叠组**，且已在用 `#title` / `#actions` slot：

| # | 折叠组 | i18n key | 带 actions |
|---|---|---|---|
| 1 | 专业示波器 | `scope.title` | |
| 2 | 预设 | `preset.title` | ✓ |
| 3 | 色调 | `adjust.tone` | ✓ 重置 |
| 4 | 曲线 | `adjust.curve` | ✓ |
| 5 | HSL | `adjust.hsl` | pro-badge |
| 6 | 色彩分级 | `adjust.grade` | pro-badge |
| 7 | Log 色轮 | `adjust.logWheels` | pro-badge |
| 8 | 取色限定 | `qualifier.title` | pro-badge |
| 9 | 局部蒙版 | `gradation.title` | ✓ + pro-badge |
| 10 | 效果 | `adjust.effects` | pro-badge |
| 11 | 色调映射 | `tonemap.title` | pro-badge |

→ 「把开关 / 重置按钮放进折叠头右侧」已经有了成熟先例，本次只是把这个模式**提到大类层级**。

---

## 二、完整映射：23 个面板一个不漏

> 说明：`AdjustPanel` 内部自带 11 个折叠组，外层再套一层折叠会形成"折叠套折叠"。
> 处理见 §四 的分阶段策略。

### 大类 1 · 调色（color）

| 分组 | 面板 | 内部自带区块 |
|---|---|---|
| 一级校色 | `PrimaryPanel` | 1 |
| 调整 | `AdjustPanel` | **11 个 CollapseSection** |
| 风格提示 | `PromptStylePanel` | — |
| 调色盘 | `ColorPadPanel` | — |
| LUT | `LutPanel` | 3（场景 LUT / 分类 / 强度等） |
| 追色 | `ColorMatchPanel` | 1（标题 = 面板名，见 §三） |
| 色彩扭曲 | `ColorWarpPanel` | CollapseSection |

### 大类 2 · 效果（effects）

| 分组 | 面板 | 内部自带区块 |
|---|---|---|
| 滤镜 | `FilterFxPanel` | CollapseSection |
| 细节与辉光 | `DetailGlowPanel` | CollapseSection |
| AI 重照明 | `RelightPanel` *(AI 档)* | CollapseSection |
| AI 人脸精修 | `FaceRefinePanel` *(AI 档)* | 4 |

### 大类 3 · 修正（correct）

| 分组 | 面板 | 内部自带区块 |
|---|---|---|
| 几何 | `GeometryPanel` | 3 |
| 液化 | `LiquifyPanel` | 1 |
| 镜头 | `LensPanel` | CollapseSection |
| RAW | `RawPanel` | CollapseSection |

### 大类 4 · 合成（compose）

| 分组 | 面板 | 内部自带区块 |
|---|---|---|
| 叠加 | `BlendPanel` | 4（标题含 ToggleSwitch，见 §三） |
| 水印 | `WatermarkPanel` | 1（标题含 ToggleSwitch，见 §三） |

### 大类 5 · 输出（output）

| 分组 | 面板 | 内部自带区块 |
|---|---|---|
| 色彩与输出 | `OutputPanel` | 4 |
| 导出 | `ExportPanel` | 4（格式 / 质量 / 长边 / …） |
| 批量 | `BatchPanel` | 2 |
| AI 增强 | `AiPanel` *(AI 档)* | hero + 4 |
| 图库 | `LibraryPanel` | CollapseSection |
| 插件 | `PluginPanel` | 3 |

**合计：23 个面板全部落地，无一遗漏。**
（`color/` 的 9 个子组件由 `AdjustPanel` 内部持有，随 `AdjustPanel` 整体保留。）

---

## 三、那 8 个自带 `.panel-title` 的面板：分类处理

实测统计（各面板内 `class="panel-title"` 出现次数）：

```
LutPanel 3   ExportPanel 4   BatchPanel 2   PluginPanel 3   AiPanel 3
ColorMatchPanel 1   BlendPanel 1   WatermarkPanel 1
```

**结论：8 个里只有 3 个是真重复**，另外 5 个是面板内部的"小节划分"，套进折叠后反而更清晰。

### 3.1 A 类 — 标题 = 面板名（真重复）→ 删内部标题，交给折叠头

| 面板 | 现状 | 处理 |
|---|---|---|
| `ColorMatchPanel` | `{{ t('match.title') }}`（= 「参考图追色」） | 删掉内部 `.panel-title`，标题由 `CollapseSection` 的 `#title` 提供 |
| `BlendPanel` | `{{ t('blend.title') }}` + `<ToggleSwitch>`（= 「多重叠加」+ 开关） | 删内部标题；**把 `ToggleSwitch` 移到折叠头 `#actions` slot** |
| `WatermarkPanel` | `{{ t('watermark.title') }}` + `<ToggleSwitch>`（= 「水印 · camera-watermark」+ 开关） | 同上 |

**为什么开关移到折叠头反而更好**：现在要先切到对应 tab 才能看到/点开关；移到折叠头后，
**收起状态下也能直接开关**，少一次点击。`CollapseSection` 的 actions 容器已做冒泡隔离：

```vue
<!-- CollapseSection.vue:8-10 —— 点 actions 不会误触展开/收起 -->
<span class="collapse-actions" @pointerdown.stop @click.stop>
  <slot name="actions" />
</span>
```

开关仍写 `store`（`setBlendEnabled` / `setWatermarkEnabled`），面板内 `v-if="enabled"`
的内容显隐逻辑**完全不受影响** —— 因为状态在 store 里，不在组件局部。

### 3.2 B 类 — 标题 = 内部小节（不重复）→ 原样保留

`LutPanel`（场景 LUT / 分类 / …）、`ExportPanel`（格式 / 质量 / …）、
`BatchPanel`（批量 / 输出目录）、`PluginPanel`（数据目录 / 空间占用 / …）、
`AiPanel`（hero + 小节）—— 这些的小标题是**面板内部的层级划分**，
形成「大类 › 折叠组 › 小节」三级结构，是加分项，不动。

### 3.3 视觉一致性

A 类删掉内部标题后，5 个大类下所有分组的外观统一为：

```
▸ 折叠头（玻璃卡片 + chevron + 标题 [+ 右侧开关/按钮]）
   └─ 折叠体（面板内容，内部可再有自己的小标题）
```

---

## 四、分阶段落地（降低风险）

### 阶段 1 · 只改编排层（本次做，功能零风险）

- 只改 `RightPanel.vue`：5 大类 tab + `CollapseSection` 分组
- 只删 A 类 3 个面板的内部 `.panel-title`（并把开关移到 `#actions`）
- **其余 20 个面板一个字节都不动**

`AdjustPanel` 外层**套**一个 `CollapseSection`，默认展开。
代价：形成「折叠套折叠」（外层「调整」+ 内层 11 个组）。
可接受原因：内层默认收起，展开外层后直接看到 11 个可点的子组，层级清楚。

### 阶段 2 · 折叠组提层（后续可选，改动稍大）

把 `AdjustPanel` 的 11 个折叠组**提升**到「调色」大类下作为平级分组，
更接近 Lightroom 的 Basic / Tone Curve / HSL / Color Grading 平铺结构。
需要拆 `AdjustPanel`，风险高于阶段 1，**等阶段 1 验证通过后再做**。

---

## 五、兼容性清单（逐项确认）

| 项 | 现状 | 重构后 | 风险 |
|---|---|---|---|
| `lumedit:tab` 自定义事件 | `window.dispatchEvent(new CustomEvent('lumedit:tab',{detail:'plugins'}))` | 建立 **旧 tab 名 → 新大类** 映射表，收到事件时切大类 + 展开对应分组 | 低（映射表可测） |
| 默认 tab | `ref('adjust')` | 默认大类 `color` | 低 |
| AI 档门控 | `v-if="IS_AI_TIER"` | 原样保留 | 无 |
| 底部社交栏 | `social-bar` | 原样保留 | 无 |
| 面板内 store 订阅 | 组件挂载即订阅 | `v-show` 不卸载 → 订阅不断 | 无 |
| 折叠展开状态 | 组件局部 `ref` | 建议加 `localStorage` 持久化（新增，非破坏） | 低 |

### `lumedit:tab` 映射表

| 旧 tab | 新大类 | 需展开的分组 |
|---|---|---|
| `geometry` / `lens` / `raw` | `correct` | 几何 / 镜头 / RAW |
| `adjust` / `primary` / `colorPad` / `lut` / `match` / `colorWarp` | `color` | 对应同名分组 |
| `filter` / `effectsPlus` | `effects` | 滤镜 / 细节与辉光 等 |
| `blend` / `watermark` | `compose` | 叠加 / 水印 |
| `export` / `batch` / `ai` / `library` / `plugins` | `output` | 对应同名分组 |

---

## 六、验收方式（怎么证明功能没丢）

1. **静态核对**：`grep` 旧 `RightPanel.vue` 的 23 个面板标签，逐个在新版里找到对应位置（本方案 §二 已列全）
2. **类型检查**：`npm run typecheck` 无输出
3. **构建**：`npm run build` 通过
4. **渲染层冒烟**：`npm run smoke` 332/332（LiquifyStage / FaceRefineStage 断言不受 UI 编排影响）
5. **人工点检**：逐个大类展开每个分组，确认控件数量与重构前一致

---

## 七、i18n 新增键

需在 `src/i18n/locales/zh-CN.ts` 与 `en.ts` 新增：

```ts
cat: {           // 5 个大类
  color:   '调色',   // Color
  effects: '效果',   // Effects
  correct: '修正',   // Correct
  compose: '合成',   // Compose
  output:  '输出',   // Output
},
grp: {           // 分组标题（部分可复用现有 key）
  primary: '一级校色', adjust: '调整', prompt: '风格提示', pad: '调色盘',
  lut: 'LUT', match: '追色', warp: '色彩扭曲',
  filter: '滤镜', detail: '细节与辉光', relight: 'AI 重照明', face: 'AI 人脸精修',
  geometry: '几何', liquify: '液化', lens: '镜头', raw: 'RAW',
  blend: '叠加', watermark: '水印',
  output: '色彩与输出', export: '导出', batch: '批量', ai: 'AI 增强',
  library: '图库', plugin: '插件',
}
```

> 现有 `tabs.*` 键**保留不删**（映射表仍要用，且避免破坏其他引用处）。
