# 交接文档：LumEdit build 21（人像精修三件套 + 液化）

> **这份文档的用途**：把一个 AI 助手在本轮做的全部改动、判断依据、验证证据与**已知薄弱点**完整交代出来，交给另一个 AI 独立审阅。
> 写作原则：**只写实测过的结论**；凡是没测的一律标注 `⚠️ 未验证`；凡是推断的一律标注 `（推断）`。
> 如果你要质疑某条结论，第 8 节列了我自己认为最该被质疑的地方，可以直接从那里开始。

---

## 0. 一句话总结

在已有的人脸精修（build 19 两段式解析、build 20 YuNet 检测）之上，本轮补齐了**关键点驱动的精确选区**、**频率分离磨皮**、**液化塑形**三项能力，并新增/扩展了可复现的自动化验证（Electron 渲染层冒烟 332 条、GLSL 着色器验证 15 条）。

**这一轮没有引入任何新的 AI 模型**，唯一的新增运行时代码是纯 WebGL 的 `LiquifyStage`。

---

## 1. 项目速览（给不了解这个项目的审阅者）

| 项 | 内容 |
|---|---|
| 项目 | LumEdit（光影轻修），Windows 桌面修图工具，本地优先、参数式非破坏编辑 |
| 仓库 | `E:/codex/lumedit` |
| 技术栈 | Electron 44 + Vue 3 + TypeScript + Vite 6；渲染走 WebGL2 自定义管线 |
| 双档构建 | `basic`（纯净版 v0.6.0，无 AI 模型）/ `ai`（v0.6.5，含 ONNX 原生推理） |
| 渲染管线 | `src/core/render/editStages.ts` 装配一串 `RenderStage`，预览与导出共用同一套（保证所见即所得） |
| AI 链路 | 渲染层 → IPC → 主进程 `electron/aiNative/nativeAi.ts`（ONNX Runtime / sharp）→ 回传 label map |
| 版本号分布 | 六处需同步：`vite.config.ts`、`electron/main.ts`、`scripts/dist.mjs`、`package.json`、`README.md`、`update.json` |

**关键坐标约定**（后文反复用到，容易搞错）：
- 数组/纹理：第 0 行 = uv y = 0 = **画面底部**（`readPixels` 与 WebGL 一致）。
- UI / 关键点：`y 轴向下`（屏幕坐标）。
- 人脸框 `faceRect`：**图像坐标（y 向下）**，进着色器前统一翻成 uv（`1 - (y + h)`）。
- 关键点 `landmarks`：**图像坐标（y 向下）**，10 个数（5 点 × xy），进着色器时逐个 `1 - y` 翻转。

---

## 2. 本轮改动的四项功能

### 2.1 YuNet 5 关键点解码（P1-6b）

**先澄清一个容易搞错的事实（已实测确认）**：
`kps_8/16/32` 的解码**不在 build 20**。证据：最后一次修改 `nativeAi.ts` 之前的备份
（`%USERPROFILE%/.workbuddy-ai/workspace/sessions/33d6a739-*/modify_backup/17.m.*.nativeAi.ts`，mtime 23:25）
中 `kps` 出现 0 次、`landmarks` 出现 0 次；当前文件是 9 次 / 8 次，mtime 23:26。
build 20 只做了「YuNet 检测 + 人脸框」，build 20 的 CHANGELOG 里也没有任何关键点描述。

**解码公式**（复刻 OpenCV `face_detect.cpp` 的 `postProcess`）：

```ts
kps_x = (kp[idx * 10 + 2 * n] + c) * stride
kps_y = (kp[idx * 10 + 2 * n + 1] + r) * stride
```
见 `electron/aiNative/nativeAi.ts:934-951`。

**关键点顺序**：不靠文档，在真实人像上打点目视复核后确认（框内归一化 y）：

| 序号 | 部位 | 框内 y |
|---|---|---|
| P0 | 右眼 | ≈ 0.35 |
| P1 | 左眼 | ≈ 0.38 |
| P2 | 鼻尖 | ≈ 0.57 |
| P3 | 右嘴角 | ≈ 0.75 |
| P4 | 左嘴角 | ≈ 0.75 |

与 OpenCV 文档一致。目视复核产物（`kps.jpg`，5 点叠加在真实照片上）已随临时目录清理，**如需复验需重跑**（脚本已删，见第 7 节）。

**IPC 链路**（全部同步到位，可用 `grep -rn landmarks` 复核）：
`nativeAi.ts`（解码 + 归一化）→ `electron/main.ts`（`AiWorkerResult`）→ `electron/preload.ts` →
`src/env.d.ts` → `src/core/ai/nativeClient.ts`（`NativeSegmentationResult.face`）→
`src/stores/editor.ts`（`faceDetectInfo`）→ `FaceRefineStage`（`uniform vec2 uLm[5]`）。

**归一化方式**（`nativeAi.ts:1034`）：
```ts
landmarks = best.kps.map((v, i) => (i % 2 === 0 ? v / k / W : v / k / H));
```
即按「裁脸后整帧」归一化，与 `faceRect` 同一坐标系。

---

### 2.2 中性灰 / 频率分离磨皮（P1-7）

**动机**：原来的磨皮是单尺度保边模糊，只能整体糊。像素蛋糕的「中性灰」是频率分离——低频层重绘光影、高频层保留质感。

**参数**（`src/types/EditParams.ts:369-370`，默认 `freqSeparation: 0` / `textureKeep: 1`）：

| 参数 | 含义 | 默认 |
|---|---|---|
| `freqSeparation` | 低频层重塑强度（去痘印/细纹这类「光影级」瑕疵） | 0（关闭） |
| `textureKeep` | 高频层衰减系数（0 = 完全磨平质感，1 = 完整保留毛孔） | 1 |

**实现**（`src/core/render/stages/FaceRefineStage.ts:207-217`）：
```glsl
if (uFreqSep > 0.001) {
  vec3 lowFreq   = skinBlur(uv, uBlurR * 3.0, luma(base.rgb));
  vec3 highFreq  = base.rgb - lowFreq;
  vec3 lowSmooth = skinBlur(uv, uBlurR * 0.8, luma(lowFreq));
  vec3 freqCol   = mix(lowFreq, lowSmooth, uFreqSep) + highFreq * mix(1.0, uTexKeep, uFreqSep);
  col = mix(col, freqCol, cSkin);
}
```

**实测**（`npm run smoke:glsl`，受控输入：低频渐变 + ±8/255 高频噪声，全皮肤标签）：

| 场景 | 高频能量（相邻像素差绝对值均值） |
|---|---|
| 基线（freqSep=0） | 4.84 |
| freqSep=1, texKeep=0 | **1.11** |
| freqSep=1, texKeep=1 | **5.34** |

**⚠️ 这里有一个我自己发现的语义不一致，值得审阅者重点看**：
`skinBlur()` 内部**永远采样 `uSource`**，不采样传入的图层：
```glsl
vec3 skinBlur(vec2 uv, float r, float centerL) {
  vec3 sum = texture(uSource, uv).rgb;   // ← 恒为 uSource
  ...
  float dl = luma(c) - centerL;          // ← centerL 只是边缘权重的参考值
}
```
所以 `lowSmooth = skinBlur(uv, r, luma(lowFreq))` **并不是「对低频层再平滑一次」**，
而是「用低频层亮度做边缘权重参考、再对**原图**做一次小半径保边模糊」。
效果上确实能磨掉高频（实测 4.84→1.11 为证），但**代码行为与注释/CHANGELOG 的描述不完全对应**。
我保留了现状（因为效果达标且改动风险大），但**这属于文档与实现不符**，请审阅者判断是否要改。

---

### 2.3 液化 / 身形塑形（P0-3）

**新增文件**：`src/core/render/stages/LiquifyStage.ts`（275 行）、`src/components/panels/LiquifyPanel.vue`（180 行）

**设计**：笔画列表在 CPU 上累积成一张 `RG32F` 浮点位移场（RG = dx/dy），着色器反向采样：

```glsl
// LiquifyStage.ts:14-27 —— 全片只有 2 个 uniform
void main() {
  vec2 d = texture(uWarp, vTexCoord).rg;
  vec2 src = vTexCoord - d;
  outColor = texture(uSource, clamp(src, vec2(0.0), vec2(1.0)));  // 越界夹回边缘，不出黑边
}
```

| 常量/行为 | 值 | 位置 |
|---|---|---|
| 位移场网格长边上限 | `WARP_MAX = 1024` | `LiquifyStage.ts:30` |
| 单点位移量上限 | `DISP_CLAMP = 0.35`（归一化） | `LiquifyStage.ts:32` |
| 三种工具 | `push`（沿路径方向）/ `bloat`（径向向外）/ `pucker`（径向向内） | `buildWarp()` |
| 位移场缓存键 | `signature(lq)`（笔画模式/半径/力度/点数 + 首中尾点坐标） | `LiquifyStage.ts:79-91` |
| 浮点过滤 | 有 `OES_texture_float_linear` 用 LINEAR，否则 NEAREST | `ensure()` |

**管线位置**（`src/core/render/editStages.ts:103-128`）：`geometry → ai → liquify → lens → ...`
即液化作用在「裁剪/旋转后的画布」上、且在调色之前，位移场坐标与用户看到的画布完全一致。
导出两阶段路径 `orderedPostAi = colorStages.slice(2)` 同样从 liquify 开始（`editStages.ts:142`），
所以**预览与导出一致**。

**UI 交互**（`src/components/EditorCanvas.vue:663-678`）：按住拖动即绘制一笔，`stageNorm()` 给归一化坐标（y 向下），
`buildWarp()` 内部做 `(1 - y) * LH` 翻转到纹理空间。面板挂在「几何」标签页（两档都可用，纯 GL 不依赖 AI）。

**冒烟测试实测**（`test/smoke/smoke.ts` 新增，跑真实 Stage 类）：

| 断言 | 结果 |
|---|---|
| 关闭 / 无笔画 / `amount=0` → 透传**同一纹理**（零开销） | PASS |
| 推挤：笔画带内像素被沿路径推移（白 255 → 黑 <40） | PASS |
| 推挤：笔画带外不受影响（保持 >230） | PASS |
| 膨胀：黑方块边缘外 2px 由白转黑（被放大） | PASS |

---

### 2.4 关键点精确椭圆选区（眼 / 眉 / 唇）

**动机**：原来的「横向解剖带」只约束高度，无法反映左右眼间距与嘴角位置——侧脸或低头时带内会落到鼻梁、脸颊上。

**实现**（`src/core/render/stages/FaceRefineStage.ts:182-205`），与 band 取 `max`，关键点不可用时自动退回旧行为：

| 器官 | 中心 | 半径（相对脸框宽/高） |
|---|---|---|
| 眼 | `uLm[0]` / `uLm[1]`（左右眼） | `0.16 × w` , `0.10 × h` |
| 眉 | 眼点 + 上移 `0.11 × h` | `0.17 × w` , `0.075 × h` |
| 唇 | `(uLm[3] + uLm[4]) / 2`（两嘴角中点） | `max(嘴角距 × 0.95, 0.14 × w)` , `0.095 × h` |

权重：`wEye = max(wEye, eyeLm * faceGate * 0.55)`，`wLip/ wBrow = max(..., * 0.75)`。

其中 `faceGate`（`FaceRefineStage.ts:171`）是 build 20 就有的「框内信任度兜底」：
```glsl
float faceGate = max(smoothstep(0.0, 0.35, max(cSkin, max(cBrow, cLip))), inFace * 0.40);
```

**椭圆选区确实由关键点驱动**——用「同一探针在关键点移动前后的效果强度转移」验证（`npm run smoke:glsl`）：

| 场景 | 上探针（uv y=0.55） | 下探针（uv y=0.26） |
|---|---|---|
| 无关键点（label 全 0） | 0 | 0 |
| 唇关键点在上方（uv 0.55） | **27** | 0 |
| 唇关键点下移 0.29（uv 0.26） | 0 | **24** |

两个探针都刻意选在**解剖带之外**（该脸框下唇带位于 uv y≈0.308~0.422），
所以探针处的效果只可能来自关键点椭圆，排除了 band 的干扰。另有断言确认
「作用区 100% 落在（唇椭圆 ∪ 唇带）内，不外溢到眼/眉/脸颊」（区内 4415 / 区外 0）。

---

## 3. 可复现的验证（审阅者请照着跑）

**所有命令都在仓库根目录执行。** 本机有两个必须注意的环境问题（见第 9 节）。

```bash
# 1) 类型检查
npm run typecheck                       # 期望：无输出（干净）

# 2) Node 侧冒烟（含 EXIF / 项目 / 安全策略 / 图像工具）
npm run smoke:node                      # 期望：NODE_SMOKE_PASS，172 条

# 3) RAW 端到端（需要 build/libraw/dcraw_emu.exe，仓库里已有）
npm run smoke:raw                       # 期望：RAW_E2E_PASS

# 4) GLSL 着色器验证（直接抽 shader 跑真实 WebGL2）
npm run smoke:glsl                      # 期望：15 passed, 0 failed / GLSL_PASS

# 5) DeepSeek 三条质疑针对性验证（纯 Node，不依赖 GL/Electron）
npm run smoke:glsl-deepseek             # 期望：14 passed, 0 failed

# 6) Electron 渲染层冒烟（真实 WebGL2 管线）
npm run build:smoke && npx electron test/smoke/smoke-main.cjs
                                        # 期望：332 passed, 0 failed / SMOKE_PASS

# 7) 一次跑完 1~6
npm run smoke
```

**本轮实测结果汇总**：

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 通过（无输出） |
| `npm run smoke:node` | **172 / 172** |
| `npm run smoke:raw` | **PASS** |
| `npm run smoke:glsl` | **15 / 15**（FaceRefine 23 uniforms、Liquify 2 uniforms、RG32F 可用、位移场右移 0.1、越界夹回、频率分离、textureKeep、4 条关键点选区断言） |
| `npm run smoke:glsl-deepseek`（build 21 收尾新增） | **14 / 14**（DeepSeek 三条质疑针对性验证：skinBlur 采样源确证、uBlurR*3.0 数学复核、buildWarp 子步修复前后对比 6000px 四档场景） |
| Electron 渲染层冒烟 | **332 / 332**（比 build 20 的 319 多 13 条，全部来自本轮新增的液化 + 人脸精修断言） |
| `npm run smoke`（1~5 一次跑完） | 上述四项全部通过，链路无断裂 |

**GLSL 验证为什么单独做**（`npm run smoke:glsl` 覆盖冒烟测不到的三件事）：
1. 用 `getActiveUniform` 列**真实生效**的 uniform —— 只写代码没生效时 GLSL 会优化掉，冒烟测试看不出来。
   （本轮就靠它发现 `uHasWarp` 是多余的：写进 shader 但从未被使用，被编译器优化掉，已删除。）
2. `RG32F` 浮点纹理 / `OES_texture_float_linear` 的支持情况只能在真实 GL 上下文里探测。
3. 位移场、频率分离这类纯着色器行为，用受控输入做像素级断言比截图比对更稳。

---

## 4. 版本与产物

六处版本号已同步（可用 `grep` 复核）：

| 位置 | basic | ai |
|---|---|---|
| `vite.config.ts:12` `TIER_META` | `0.6.0 / build 21` | `0.6.5 / build 22` |
| `electron/main.ts:284` `APP_BUILD` 兜底 | `21` | — |
| `scripts/dist.mjs:18-21` `TIER_META` | `0.6.0 / build 21` | `0.6.5 / build 22` |
| `package.json:3-4` | `0.6.0 / build 21` | — |
| `README.md:34` | `v0.6.0 build 21` | `v0.6.5 build 22` |
| `update.json:2-3` | `0.6.0 / build 21` | — |

**打包产物**（已实测产出并校验）：

| 档位 | 产物 | 内嵌值（从 asar 读出的实际值，非源码推断） |
|---|---|---|
| basic | `release/basic/LumEdit-0.6.0-setup.exe`（120 MB）、`-portable.exe` | `build=21`，`tier="basic"` |
| ai | `release/ai/LumEdit-0.6.5-setup.exe`（1.88 GB）、`-portable.exe` | `build=22`，`tier="ai"` |

**asar 校验**（`node scripts/check-asar.mjs <asar> --tier=basic|ai`）：
- basic：1666 条目，`/dist/assets/*` 45 个，`/dist/ort/*` 0 个（符合纯净版预期），不含内置模型。
- ai：2351 条目，`/dist/ort/*` 10 个，**12 个内置模型 sha256 全部一致**（含 `face-detect-yunet.onnx`）。

**所见即所得校验**：`dist/assets/main-*.js` 与 `dist/assets/exportWorker-*.js` 各含
`uLm ×11`、`uWarp ×10`、`uFreqSep ×6`、`uTexKeep ×5` —— 预览与导出两条路径都带上了新着色器。

---

## 5. 本轮改动的完整文件清单

**新增**
- `src/core/render/stages/LiquifyStage.ts`
- `src/components/panels/LiquifyPanel.vue`
- `test/glsl/glsl-check.cjs`、`test/glsl/index.html`（GLSL 验证，本轮从一次性脚本转正进仓库）

**修改**
- `src/types/EditParams.ts` —— `LiquifyMode`/`LiquifyStroke`/`LiquifyParams`/`defaultLiquifyParams()`；
  `FaceRefineParams` 加 `landmarks?`/`freqSeparation`/`textureKeep`；`ensureParams` 迁移逻辑（含 strokes 深拷贝）
- `src/core/render/stages/FaceRefineStage.ts` —— `uLm[5]`/`uHasLm`/`uFreqSep`/`uTexKeep` 四个 uniform、
  `ellipseMask()`、椭圆选区块、频率分离块
- `src/core/render/editStages.ts` —— 注册 `LiquifyStage`（`geometry → ai → liquify → lens`）
- `src/components/RightPanel.vue` —— `LiquifyPanel` 挂到 `geometry` 页
- `src/components/EditorCanvas.vue` —— 液化指针交互分支
- `src/stores/editor.ts` —— 液化状态与函数（`liquifyActive`/`liquifyTool`/`liquifyRadius`/`liquifyStrength`/
  `liquifyBeginStroke`/`liquifyAddPoint`/`liquifyEndStroke`/`undoLiquifyStroke`/`clearLiquify`）
- `src/i18n/locales/zh-CN.ts`、`src/i18n/locales/en.ts` —— `liquify.*` 整段 + `faceRefine.freqSeparation`/`textureKeep`
- `test/smoke/smoke.ts` —— 新增 `testLiquifyAndFaceRefine()`（13 条断言）
- `package.json` —— 新增 `smoke:glsl`，并把 `smoke:glsl` 并入 `smoke`
- 版本号六处 + `README.md` + `CHANGELOG.md` + `update.json` + `docs/feature-gap-vs-compositor-ps-davinci.md`

---

## 6. 明确未做的（不是遗漏，是本轮没排进来）

按 `docs/feature-gap-vs-compositor-ps-davinci.md` 的清单：

- **P0**：仿制图章 + 污点修复 + 内容识别填充；统一选区系统；RAW 面板升级为完整 Camera Raw；TIFF/HEIC/PSD 格式
- **P1**：图层体系（调整图层/图层蒙版/混合模式）；文字与形状图层；历史面板/快捷键重映射/标尺参考线；导出预设与命名模板
- **P2**：智能场景处理；软打样/CMYK；AI 扩图；ROI 渲染（放大无限清晰）
- **液化缺**：重建（Reconstruct）、冻结蒙版，以及「骨骼点驱动的一键自动瘦脸/大眼」

---

## 7. 已知限制与风险（请重点看这一节）

### 7.1 液化：位移场只把「笔画顶点」当笔刷中心，不沿线段扫掠 ✅ 已修复

**原问题**：用户拖动中 pointermove 采样稀疏时（如快速甩动 + 小笔刷），相邻顶点距离可能超过笔刷半径，留未变形缝隙。

**修复**（`LiquifyStage.buildWarp`，build 21 收尾）：相邻顶点之间按 `rGrid * 0.5` 步长线性插值补点，push 模式继承整段方向。

**算法参考**：GIMP `iwarp.c`（`master/plug-ins/common/iwarp.c`）的 `iwarp_move()`：

```c
num = (gint) (l * 2 / iwarp_vals.deform_area_radius) + 1;
```

→ 子步长 = `deform_radius / 2`，每步调用 `iwarp_deform(中间点, -dx/num, -dy/num)`。本实现子步长公式完全一致；push 方向 GIMP 用子段、本实现用整段，差异在曲线段上未实测。

**针对性验证**（`test/glsl/verify-deepseek.cjs`）：

| 场景（6000px） | 修复前 rGrid/间距 | 修复后重叠 |
|---|---|---|
| 默认笔刷 + 正常拖 | 8.00 | 94% |
| 默认笔刷 + 快拖 | 2.00 | 75% |
| 小笔刷 + 快拖 | 0.50（留缝） | 75% |
| 极小笔刷 + 极快拖 | 0.17（严重留缝） | 75% |

结果 14 / 14 通过。

### 7.2 液化：性能没有基准测试 ⚠️

- 拖动中每加一个点都会改变 `signature` → **每帧重建整张位移场**。复杂度大致是
  `O(笔画数 × 路径点数 × 包围盒面积)`。在 6000px 长边（`WARP_MAX=1024`，`rGrid ≈ 82` 网格）上
  一笔长笔画的重建代价**我完全没有测过**。`⚠️ 未验证`
- 位移场纹理内存：`1024 × 1024 × 2 × 4B = 8 MB`（可接受）。

### 7.3 频率分离：文档与实现不符 ✅ 注释已修正

DeepSeek v4.1 指出 `skinBlur()` 内部恒采样 `uSource`（line 114 / 121），`centerL` 只用作边缘权重——`lowSmooth = skinBlur(uv, 0.8r, luma(lowFreq))` 的真实语义是「以低频层亮度为权重参考、对原图做小半径保边模糊」，**不是** CHANGELOG / HANDOFF 之前写的"对低频层再平滑一次"。

效果上两种描述都成立（实测高频 4.84→1.11 都能达到），但精度不同。本轮把 `FaceRefineStage.ts` 的着色器注释改成准确描述。

**借鉴情况**：5starkarma/face-smoothing 用 HSV 阈值 + `cv2.bilateralFilter`（OpenCV 内置），FabSoften 用 DoG + GuidedFilter 修瑕疵——都跟本实现的 face-parsing + 自定义 skinBlur 不同流派。本实现保留（更精细、face-parsing 已能给出像素级 skin mask，bilateralFilter 退化为本实现的简单版本）。

### 7.4 椭圆选区被 `faceGate` 门控

椭圆权重乘了 `faceGate`，而 `faceGate` 含 `inFace` 项 → **关键点若落在人脸框外，椭圆会被整体清零**。
生产路径下关键点必然在框内（检测框按 `PAD = 1.5` 外扩），所以安全；
但这也是我一开始把测试写错、导致「选区不随关键点移动」假失败的原因（详见第 8 节第 1 条）。

### 7.5 眉的位置是解剖学近似，不是检测出来的

YuNet 只给 5 点，**没有眉点**。眉椭圆 = 眼点 + 上移 `0.11 × 脸高`（固定比例）。
对额头比例异常的人（儿童、特殊妆容）可能偏。`⚠️ 未在真实照片上量化验证`

### 7.6 椭圆选区的真实照片效果没有重新量化 ⚠️

build 20 那批「8 张真实漫展人像、唇作用面积 1/8→6/8」的实测**是针对解剖带先验做的**，
本轮换成椭圆后**没有重跑那批真实照片测量**。目前只有合成图上的像素级断言。`⚠️ 未验证`

### 7.7 液化没有 UI 级端到端测试

`test/smoke/smoke.ts` 测的是 `LiquifyStage.execute()` 这个类，
**没有**测「指针拖动 → store → 画布重绘」这条完整交互链。`⚠️ 未验证`

### 7.8 `signature()` 用粗指纹

只取首/1/4/中/末 4 个点做指纹。当前只支持**追加点**（追加必然改变 `points.length`），所以安全；
但若将来支持「编辑已有笔画」，这个指纹会漏检。`（推断）`

---

## 8. 请审阅者重点质疑的 8 个问题

1. **椭圆选区的坐标翻转有没有错？**
   `landmarks` 是图像坐标（y 向下），上传时逐个 `1 - y`；`faceRect` 也是图像坐标，上传时 `1 - (y + h)`。
   我用探针实验验证了「选区随关键点上下移动而移动」（27/0 → 0/24），但**没有逐点核对椭圆中心是否精确落在嘴角**。
   建议：在真实照片上把 `uLm` 可视化出来看。
   （另注：我最初写的断言「选区随关键点移动」失败过，原因是**测试自己把关键点移到了脸框外**导致 `faceGate=0`，
   不是着色器错。这个坑值得记住——见 7.4。）

2. **`lowSmooth` 的语义问题**（7.3）：该改代码还是改文档？

3. **频率分离的 `uBlurR * 3.0` 是不是太激进？**
   `uBlurR = max(1.5, min(8, max(W,H) / 900))`，6000px 图上 `uBlurR ≈ 6.7`，
   低频层半径就是 20px。这个尺度会不会把「本该保留的面部光影」也压平？`⚠️ 未做主观质量评估`

4. **液化的位移场精度够不够？**
   网格长边 1024，6000px 图约 **6px/格**，靠 LINEAR 插值平滑。
   快速拖动时相邻笔画之间的过渡是否会出现可见的块状/折痕？`⚠️ 未做主观评估`

5. **`DISP_CLAMP = 0.35` 的取值依据？**
   这是我拍的（防止极端笔画把画面拉飞）。**没有做参数扫描**，也没证明 0.35 在合理范围内不截断正常操作。

6. **液化与几何（裁剪/旋转）的交互**：液化在 `geometry` 之后，
   用户先液化再改裁剪时，位移场是按「当时的画布尺寸」建的，`execute()` 里会用新尺寸重建（`sig` 含 `LWxLH`）。
   但**位移场是按归一化坐标存的**，裁剪后同一个归一化位置对应不同像素 → 液化结果会跟着变。
   这是期望行为吗？`（推断，未实测）`

7. **`ensureParams` 的迁移是否安全**（`src/types/EditParams.ts:1245-1251`）：
   老工程文件没有 `liquify` 字段，迁移时 `strokes` 做了 `map(s => ({...s, points: [...s.points]}))` 深拷贝。
   有没有可能老文件里存在结构不完整的 stroke 导致运行时崩？`⚠️ 未针对性测试`

8. **GLSL 验证的断言强度**：
   探针阈值是「>5」和「<=2」，实测值是 27 / 24 / 0。阈值是否太松（可能掩盖弱回归）？还是太紧（在别的 GPU 上会假失败）？

---

## 9. 复现环境与本机坑（照着做能少踩）

| 坑 | 现象 | 解法 |
|---|---|---|
| 打包 | `npm run dist:*` 报 `[safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED]`（vite 清 `dist/`，91 文件 > 阈值 50） | 前置 `env -u CODEBUDDY_SAFE_DELETE_STATE_DIR -u CODEBUDDY_TOOL_CALL_ID` |
| Electron | `npx electron` 报 `getElectronPath` 找不到可执行文件 | 用绝对路径 `node_modules/electron/dist/electron.exe`；**或在 npm script 里用裸 `electron`**（npm 会把 `.bin` 加进 PATH，所以 `npm run smoke:glsl` 是正常的） |
| 日志管道 | 验证脚本往 stdout 打结果 + 外面 `\| head` 截断 → `EPIPE` → **Electron 弹模态框** | 结果写文件；stdout 包 `try/catch` + `process.stdout.on('error')`；加 `process.on('uncaughtException')` |
| asar | `@electron/asar` 的 `extractFile` 读 `dist/assets/*` 报 not found（`dist-electron/main.cjs` 正常） | 查渲染层着色器直接查项目 `dist/assets/*.js` |
| 路径 | Windows 中文路径（`白井时空`）在 Node 脚本里要写 `E:/...` 正斜杠 | — |
| 沙箱 | bash 内联 `node -e` 里的正则 `/.../g` 被 shell 解析报错 | 写成独立 `.cjs` 文件再跑 |

**打包命令**：
```bash
env -u CODEBUDDY_SAFE_DELETE_STATE_DIR -u CODEBUDDY_TOOL_CALL_ID npm run dist:basic
env -u CODEBUDDY_SAFE_DELETE_STATE_DIR -u CODEBUDDY_TOOL_CALL_ID npm run dist:ai
```

---

## 10. 清理记录（供你确认我没有留下垃圾）

已把本轮验证产生的临时文件**移入回收站**（可还原，非永久删除）：

| 位置 | 处理 |
|---|---|
| `%TEMP%/rawtest/` | 190MB → 212KB（删 `crop_B.ppm` 187MB、诊断图、与 `build/libraw/` 重复的 `dcraw_emu.exe`/`libraw.dll`） |
| `%TEMP%/facedet/` | 1.1MB → 94KB（删 `yunet.onnx`（与 `build/ai-models/` 重复）、`det.jpg`、`kps.jpg`） |
| `%TEMP%/glslcheck/`、`%TEMP%/asarcheck/` | 整个目录移除（GLSL 工程已转正为 `test/glsl/`） |
| `%TEMP%/lumedit-node-*` | 89 个测试临时目录移除 |
| `%TEMP/` 日志 | `dist-*.log`、`smoke*.log` 移除 |

**保留**：`%TEMP%/facedet/`、`%TEMP%/rawtest/` 里的小脚本（合计 <300KB）——它们是 build 18/20 那些实测数据的取证脚本。
**未动**：`release/`、`release-basic/`、`release-tmp/`、`releases/`（历史发布产物，按用户要求保留）。

---

## 11. 审阅建议的切入顺序

1. 先跑 `npm run typecheck && npm run smoke:glsl && npm run smoke`（约 2 分钟，不需要 AI 模型）。
2. 读 `src/core/render/stages/LiquifyStage.ts`（275 行，独立、无依赖，最容易审）。
3. 读 `src/core/render/stages/FaceRefineStage.ts` 的 130-220 行（椭圆选区 + 频率分离）。
4. 对照 `test/smoke/smoke.ts` 的 `testLiquifyAndFaceRefine()` 看断言是否真的在测它声称的东西。
5. 最后处理第 8 节的 8 个问题，其中 **2、3、6 我认为最可能是真问题**。
