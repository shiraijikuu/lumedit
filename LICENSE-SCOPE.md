# 授权范围与生效边界 / Licensing Scope — LumEdit 光影轻修

LumEdit 桌面修图工具的授权范围说明。全文：

- [`LICENSE`](LICENSE)：PolyForm Noncommercial License 1.0.0（自研核心代码）
- [`LICENSE-MIT`](LICENSE-MIT)：MIT License（列明的 MIT 部分与历史版本）
- [`COMMERCIAL-WORK-PERMISSION.md`](COMMERCIAL-WORK-PERMISSION.md)：商用作品额外许可
- [`NOTICE`](NOTICE)：Required Notice
- [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)：第三方组件、模型与原生库声明

版权主体：`Copyright (c) 2026 shiraijikuu`（安装包元数据沿用 `Copyright © 2026 LumEdit`，均为既有署名，不更改归属）。

## 1. 生效版本与 Commit 边界

- **历史 MIT 范围**：迁移提交之前的全部提交、Tag（`v0.1.0`、`v0.2.0`、`v0.3.0`、`v0.4.0`）与已发布 Release 继续按 MIT 授权；不重写 Git 历史，不删除旧 Release/Tag。
- **新生效范围**：annotated tag `license-polyform-20261218` 指向的许可证迁移提交起，自研核心代码适用 PolyForm Noncommercial License 1.0.0 +《商用作品额外许可》；该提交的父提交 `acc1850ec169829235b36561213a0a4a19f9a700` 及之前代码继续按历史 MIT 授权。
- 迁移前基线为 `acc1850`（2026-11-06）。2026-12-18 的许可证提交只纳入授权文本、包元数据、关于页与打包声明；工作区中未提交的 RAW 开发改动、测试与旧文档删除不纳入该提交。本地已有的 22 个 RAW 历史提交随 `main` 快进同步，但本次不据此发布新的功能安装包或功能 Release。
- `package.json` 为 `"private": true`，不发布到 npm；新增的 `"license": "PolyForm-Noncommercial-1.0.0"` 仅作机器可读标识。

## 2. 授权范围（精确路径）

### 2.1 PolyForm Noncommercial 1.0.0：自研核心代码

除第 2.2–2.4 节外，本仓库自研代码、界面、脚本与配置适用 PolyForm，包括：

- `src/**`（Vue/TS 界面、渲染管线、状态、i18n、AI 适配层等）；
- `electron/**`、`mcp/**`、`scripts/**`、`test/**`；
- `vite.config.ts`、`electron-builder*.yml`、`tsconfig.json` 等工程配置；
- 自研文档（`README.md`、`CHANGELOG.md`、`docs/` 中由版权所有者撰写的部分）。

### 2.2 内嵌的 camera-watermark 内核

`public/cwm/` 是随 LumEdit 分发的 camera-watermark 水印工作室快照：

- `public/cwm/studio.html`、`lumedit-bridge.js`、`sw.js`、`manifest.json` 中**版权所有者自研部分**适用 PolyForm；
- `public/cwm/studio.html` 内联的 JSZip、pako 等第三方库保留文件内原始许可块；
- `public/cwm/presets/**`（36 个 `*_w.png` / `.gif`）为第三方相机/手机品牌标识，商标与版权归各权利人，不属于 MIT 授权白名单；
- `public/cwm/icons/**`、`cwm-logo.png` 为版权所有者自有标识，商标权保留。
- 2026-12-18 的 CWM 模板目录抽取（`FRAME_CATS`、`FRAMES`、文字预设）**尚未回移植到该旧快照**；本文件不把 `studio.html` 内与渲染/事件逻辑混杂的旧模板数组模糊表述为独立 MIT 目录。CWM 各仓 `templates/` 的 MIT 授权仅覆盖那些已精确抽取并标注的对应文件，不自动改变 LumEdit 内的集成副本；迁移前已发布版本仍按历史 MIT 授权。若后续把模板数据从本仓精确抽取为独立文件/目录，将在第 2.4 节追加精确 glob 并标 MIT。

### 2.3 第三方组件、模型与原生库（保留原许可，不重新授权）

以下路径与文件**不适用** PolyForm/MIT 再授权，按各自许可与声明执行：

- `licenses/**`：Apache-2.0、MIT、BiRefNet、EfficientSAM、MI-GAN、Qwen、YuNet 等许可原文；
- `THIRD_PARTY_NOTICES.md`：第三方归属与许可汇总（本次仅更新“LumEdit 自身许可”段落，第三方条目原文保留）；
- `build/libraw/**`：LibRaw 原生库（`LICENSE.LGPL` = LGPL-2.1、`LICENSE.CDDL` = CDDL-1.0，可选其一；`COPYRIGHT` 另含 dcraw、DCB/FBDD、X3F、Adobe DNG SDK 归属）；electron-builder 通过 `extraResources` 整体打包该目录，许可文件随包；
- `build/ai-models/**` 及运行时模型：各 AI 模型权重/转换产物按 `THIRD_PARTY_NOTICES.md`、`docs/ai-model-license-checklist.md` 与模型 manifest 的许可状态（allowed/pending/blocked）分发；pending/blocked 模型不进入对外 Release；
- npm 依赖（vue、pinia、sharp、onnxruntime、exifr、electron 等）以 `package-lock.json` 与各依赖 LICENSE 为准。

### 2.4 当前 MIT 白名单

当前版本中，可独立分割的 CWM 模板数据目录位于 camera-watermark 系列仓库（如 `templates/`、`app/templates/`、`www/templates/`），DLC 素材位于独立的 `camera-watermark-dlc-assets` 仓库；LumEdit 自身尚未同步抽取这些目录，水印模板数据仍内嵌于 `public/cwm/studio.html` 与 `src/`。因此 `LICENSE-MIT` 在本仓库主要用于：

1. 历史 MIT 版本与迁移前代码的授权文本留存；
2. 未来从 LumEdit 精确抽取并标注为 MIT 的公开模板/预设/规范文件（届时在本节追加精确 glob，例如 `public/cwm/templates/**`、`templates/**`、`presets/official/**`）。

用户导入的 LUT、预设、模板与工程文件位于用户数据目录，归用户所有，不由本仓库许可覆盖。

## 3. 商标

LumEdit 名称、Logo（`build/icon.*`、`build/logo.svg`）及 camera-watermark 品牌标识的商标权保留；第三方相机/手机/模型品牌名称与标识归各自权利人，仅用于兼容说明、EXIF 识别或用户作品署名，不构成商标授权或背书。

## 4. 商用作品许可

按《[COMMERCIAL-WORK-PERMISSION.md](COMMERCIAL-WORK-PERMISSION.md)》，用户使用 LumEdit 处理、精修、水印并交付商业摄影作品、客户稿件、自媒体与电商素材不受核心代码 NC 许可限制；但不得将 LumEdit 核心代码本身用于商业售卖、托管/SaaS、代处理服务或商业嵌入式再分发，除非取得书面商业授权。第三方模型、字体、数据与商标不被该额外许可覆盖。

## 5. 关于页、CHANGELOG 与安装包

- 关于弹窗（`src/components/AboutModal.vue` + `src/i18n/locales/zh-CN.ts`、`en.ts` 的 `about.license`）已更新为 PolyForm/MIT 双范围表述。
- `CHANGELOG.md` 未发布段增加许可证变更记录。
- `electron-builder.yml` 的 `copyright` 同步标注双许可，并通过 `extraResources` 打包 `LICENSE`、`LICENSE-MIT`、`LICENSE-SCOPE.md`、`COMMERCIAL-WORK-PERMISSION.md`、`NOTICE` 与 NSIS 安装页合并文本 `LICENSE-INSTALLER.txt`（既有 `licenses/` 与 `THIRD_PARTY_NOTICES.md` 打包规则不变）；`nsis.license` 指向 `LICENSE-INSTALLER.txt`。
- 本次不执行安装包构建/发布；NSIS 许可页与安装目录文件在下次打包时实际验证。
- 不修改任何渲染、RAW、AI、导出或工程数据逻辑。
