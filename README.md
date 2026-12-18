# LumEdit · 光影轻修

> **开发状态（2026-10-26，未发布）：** RAW 已统一为「先进入开发窗口、确认后进主编辑器」，窗口包含图像预览与九项线性 RAW 开发参数，并补齐原子确认、工程内嵌预览重开及「返回 RAW 调整」。高位深快取默认位于软件资料根下的 `LumEditData\\raw\\raw-v1`，普通导入不弹路径选择；使用者仍可在设置中主动更改。两档本地测试包为 Basic `0.6.0 build 30` / AI `0.6.5 build 35`，未发布、未上传 AI。见 [兼容矩阵与验收状态](docs/raw-foundation-readiness.md) 与 [非破坏性 RAW 窗口方案](docs/RAW-DEVELOPMENT-WINDOW-PROPOSAL.md)。

> **Local-first photo editing · 本地优先修图**
> **EN:** A privacy-first Windows desktop editor for RAW, professional color, masks, LUTs and watermarks.
> **中文：** 一款本地优先、隐私优先，面向 RAW、专业调色、蒙版、LUT 与水印的 Windows 桌面修图工具。

[![Release / 版本](https://img.shields.io/github/v/release/shiraijikuu/lumedit)](https://github.com/shiraijikuu/lumedit/releases/latest)
[![License / 许可证](https://img.shields.io/badge/license-PolyForm%20NC%201.0.0%20%2B%20MIT-orange.svg)](LICENSE-SCOPE.md)
[![Platform / 平台](https://img.shields.io/badge/platform-Windows-0078D4.svg)](https://github.com/shiraijikuu/lumedit/releases/latest)
[![Tech / 技术](https://img.shields.io/badge/tech-Electron%20%2B%20Vue%203%20%2B%20WebGL2-42b883.svg)](https://github.com/shiraijikuu/lumedit)

**EN:** LumEdit is a local-first, non-destructive Windows photo editor. Import full-resolution de-Bayered RAW and common image formats, use a WebGL2 professional color pipeline, and finish images with 3D LUTs, curves, HSL, color grading, Log wheels, local masks, presets, batch processing, watermark studio, and high-fidelity export. Photos never leave your computer, and no account is required.

**中文：** LumEdit 是一款本地优先、参数式非破坏编辑的 Windows 桌面修图工具。支持 RAW 全分辨率解拜耳与常见图片格式，内置 WebGL2 专业调色管线，覆盖 3D LUT、曲线、HSL、颜色分级、Log 色轮、局部蒙版、调色预设、批量处理、水印工作室与保真导出。照片不上传、无需注册，调整不破坏原图。

- **Version / 版本：** AI v0.6.5 build 35（自用，不发布）/ Basic v0.6.0 build 30（测试档）
- **Platform / 平台：** Windows 10 / 11 x64
- **Author / 作者：** shiraijikuu
- **AI assistance / AI 协助：** OpenAI Codex
- **License / 许可证：** 核心代码 PolyForm Noncommercial 1.0.0，第三方组件与列明部分按原许可/MIT；历史版本继续 MIT。见 [LICENSE-SCOPE.md](LICENSE-SCOPE.md)；商业作品使用见 [COMMERCIAL-WORK-PERMISSION.md](COMMERCIAL-WORK-PERMISSION.md)。

| LumEdit main window / LumEdit 主界面 | RAW loaded with color tools / 载入 RAW 与调色面板 |
|---|---|
| ![LumEdit main window / LumEdit 主界面](docs/screenshots/app-main.png?v=20260914b) | ![LumEdit with Sony a7C II RAW loaded / 载入索尼 a7C II RAW 与调色面板](docs/screenshots/app-loaded.png?v=20260914b) |

---

## Two Tiers / 两个版本

**EN:** LumEdit is distributed in two tiers. Both share the same professional color pipeline. The AI tier adds native ONNX Runtime inference and ships all 12 built-in models; the Basic tier ships only the 6 models cleared for redistribution and runs them through the in-browser (WASM/WebGPU) runtime. ⚠️ in the table below means the model ships but the feature is not yet wired up / not yet asserted — see the notes under the table.

**中文：** LumEdit 分两个版本发行。两档共享同一套专业调色管线。AI 档额外提供基于 ONNX Runtime 的原生推理，并随包全部 12 个内置模型；基础档只随包 6 个已获再分发授权的模型，走浏览器内（WASM/WebGPU）推理运行时。下表 ⚠️ 表示「模型随包，但功能尚未接线完成／未通过自动断言」，详见表下注释。

| Feature / 功能 | AI Tier / AI 档 (v0.6.5 build 35) | Basic Tier / 基础档 (v0.6.0 build 30) |
|---|---|---|
| **Color pipeline / 调色管线** | ✅ Full / 完整 | ✅ Full / 完整 |
| **RAW import / RAW 导入** | ✅ | ✅ |
| **RAW full-res auto-load (LibRaw) / RAW 自动载入全分辨率原片** | ✅ | ✅ |
| **Sensor-standard frame crop / 机身标准画幅对齐（与 PS、机身 JPEG 同尺寸同构图）** | ✅ | ✅ |
| **On-demand HD zoom (2000 → 4096 → native) / 按需高清放大** | ✅ | ✅ |
| **Reference color match (CIELab LUT) / 参考图追色** | ✅ | ✅ |
| **Filters: gradient map, B&W (6-color), color balance, motion blur / 滤镜：渐变映射、六色权重黑白、色彩平衡、动感模糊** | ✅ | ✅ |
| **Classic tools: levels, channel mixer, selective color, photo filter / 经典工具：色阶、通道混合器、可选颜色、照片滤镜** | ✅ Levels with black/gray/white eyedroppers / 色阶含黑白灰吸管 | ✅ Same / 同 |
| **Soft proofing + gamut warning / 软打样与色域警告** | ✅ Preview only, never exported / 仅预览，不进导出 | ✅ Same / 同 |
| **TIFF export / TIFF 导出** | ✅ 8-bit lossless / 8 位无损 | ✅ Same / 同 |
| **XMP sidecar (export/import params) / XMP 参数 sidecar** | ✅ | ✅ |
| **Curves, HSL, grading, Log wheels / 曲线、HSL、分级、色轮** | ✅ | ✅ |
| **Local masks (manual) / 局部蒙版（手动）** | ✅ | ✅ |
| **Blend layers / 多重叠加** | ✅ | ✅ |
| **LUT workflow / LUT 工作流** | ✅ 19 built-in + import / 内置 19 款 + 导入 | ✅ 19 built-in + import / 内置 19 款 + 导入 |
| **Presets / 调色预设** | ✅ | ✅ |
| **Batch processing / 批量处理** | ✅ | ✅ |
| **Watermark Studio / 水印工作室** | ✅ | ✅ |
| **Prompt styles / 提示词风格** | ✅ AI semantic matching + rule fallback / AI 语义匹配 + 规则回退 | ✅ Style grid (25 presets) + rule-based / 风格网格 + 规则引擎 |
| **Auto Enhance / 一键优化** | ✅ Rule-based / 规则引擎 | ✅ Rule-based / 规则引擎 |
| **AI portrait matting / AI 人像抠图** | ✅ BiRefNet | ✅ BiRefNet |
| **AI local selection / AI 局部选区** | ✅ EfficientSAM | ✅ EfficientSAM |
| **AI denoise / AI 降噪** | ⚠️ SCUNet（随包，功能待断言） | ❌ 许可未闭合（pending） |
| **AI super-resolution / AI 超分** | ⚠️ RealESRGAN x4（随包，功能待断言） | ❌ 许可未闭合（pending） |
| **AI inpainting / AI 修复** | ⚠️ MiGAN（随包，功能待断言） | ❌ 模型随包，本档无执行路径（见注 2） |
| **AI depth/subject masks / AI 深度/主体蒙版** | ✅ DepthAnything + BiRefNet-lite | ❌ 模型随包，本档无执行路径（见注 2） |
| **AI Relight / AI 重照明** | ✅ depth normals | ❌ 依赖 depth，本档无执行路径 |
| **AI Face Refinement / AI 人脸精修** | ✅ YuNet detect + landmarks + face parsing + frequency-separation skin | ❌ face-parsing 未获再分发授权（blocked） |
| **Liquify / 液化塑形** | ✅ Push / bloat / pucker brush | ✅ Push / bloat / pucker brush |
| **AI tab in UI / AI 面板** | ✅ | ✅ |
| **Native AI worker / 原生 AI 进程** | ✅ onnxruntime-node + sharp | ❌（浏览器内 ORT 运行时） |
| **Package size / 包体积** | 安装包 2.02 GiB（≈2.17 GB）/ 安装后 3.09 GiB | 安装包 793 MB / 安装后 1.55 GiB |

**Notes / 注释**

1. **EN:** ⚠️ = the model is bundled and the model licence is settled, but the feature is not yet asserted end-to-end, so it is not marked ready. Denoise and super-resolution additionally remain `pending` on redistribution and cannot ship in the Basic tier.
   **中文：** ⚠️ = 模型随包且模型许可已闭合，但功能尚未端到端验证，因此未标记为就绪。降噪与超分的再分发状态仍为 `pending`，不能进入基础档。
2. **EN:** "Ships" and "usable" are deliberately decoupled. The Basic tier ships all 6 cleared models so that a future in-browser adapter unlocks them without republishing, but only the two with in-browser adapters (`masking`, `portrait-matting`) are usable today. Everything else — `inpaint`, `depth`, `subject`, `face-detect`, `denoise`, `super-res`, `sharpen`, `llm`, `style-embed` — runs through the native ONNX worker or the main-process runtime, and `electron-builder.basic.yml` excludes `onnxruntime-node`. The capability gate (`canUse`) accounts for this, so Basic never shows an entry point that would fail on click.
   **中文：** 「随包」与「可用」是有意解耦的。基础档随包全部 6 个已获授权的模型——将来补上浏览器内适配器即可解锁，无需重新发布；但今天只有具备浏览器内适配器的两项（`masking`、`portrait-matting`）可用。其余（`inpaint`、`depth`、`subject`、`face-detect`、`denoise`、`super-res`、`sharpen`、`llm`、`style-embed`）走原生 ONNX worker 或主进程运行时，而 `electron-builder.basic.yml` 剔除了 `onnxruntime-node`。能力门禁（`canUse`）已把这一点纳入判断，因此基础档不会出现「点了必然失败」的入口。
3. **EN:** Sizes are measured on 2026-10-13: installer = the `.exe` the user downloads; installed = the unpacked `win-unpacked` directory. Earlier revisions quoted "2.9 GB" for the AI tier, which matches neither measurement (2.02 GiB installer / 3.09 GiB installed).
   **中文：** 体积为 2026-10-13 实测：「安装包」指用户下载的安装程序，「安装后」指解压后的 `win-unpacked` 目录。此前版本写作「2.9 GB」，与两个实测口径（安装包 2.02 GiB、安装后 3.09 GiB）均不相符，已按实测更正。

---

## Features / 功能

**EN**
- **Import:** JPG / PNG / WebP plus RAW compatibility for ARW, DNG, NEF, CR2, CR3, RAF, ORF, RW2 and 20+ common extensions. **Every RAW open — file picker, drop, recent, session restore, project reopen and batch switch — goes through the RAW development window first**, so the main editor is never mutated before you confirm. The window shows a bounded preview (each side ≤1024 px, decoded ≤1 MiB) taken from the camera's embedded JPEG; confirming it adopts that preview as the development reference and loads the embedded full-size JPEG for the first screen. Switch on high-bit-depth inside the window to decode the full-resolution linear RAW instead (LibRaw, AHD high quality by default); that path writes derived tiles to a cache that is already configured — built-in location under the application data folder, 8 GB quota, high-quality decode — so nothing needs to be chosen before the first decode. The draft shows real decode progress; if the cache is full, you can explicitly clear derived tiles, choose another location, or keep the compatibility preview. Clearing never deletes the original RAW and never retries automatically. Cancelling leaves the current image and every edit untouched. Reads EXIF and applies Orientation 1–8.
- **Sensor-standard frame:** LibRaw output carries the vendor's active-area margin — on a Sony A7C II it is 7028×4688 while the camera's own frame (and what Photoshop opens) is 7008×4672. LumEdit crops the demosaic result to the exact camera frame, so the full-res image matches the in-camera JPEG and Photoshop in both size and composition. The crop origin is measured, not guessed: cross-region pixel-level NCC alignments on real ARWs return (12,8) for landscape and (8,8) for portrait, zero variance, confirmed end-to-end by pixel-exact sub-window comparison. dcraw already rotates its output per EXIF, so the measured sensor-native margins are mapped into the current display orientation rather than the preview dimensions being swapped.
- **Exposure anchor:** the demosaiced linear data is anchored by its p99.9 luminance to ACES 0.91 before the ACES→sRGB bake. Measured against the camera's embedded JPEG on 9 real ARWs, mean luminance ratio **0.997 ± 0.009** (previous anchor: 0.732 ± 0.031), crushed blacks **4.3%** (was 10.4%). White balance itself was already accurate; the gap was purely the exposure anchor.
- **On-demand HD zoom:** the working preview is downsampled to a 2000 px long edge for fluent interaction. Zoom in and LumEdit re-decodes a higher-resolution source from the original bytes — 2000 → 4096 → native, guarded by a pixel budget — so anything at 100% and beyond shows real sensor pixels instead of an upscaled preview.
- **Reference color match:** pick a sample photo whose look you want to match and LumEdit aligns the current image's tone distribution and color cast to it in CIELab (Reinhard statistics transfer), precomputed into a 33³ 3D LUT. Fully local and model-free. Chains with your existing LUT, and works with batch export to pull a whole set into one consistent look — the local equivalent of PixCake's sample-match.
- **Geometry:** free crop, fixed ratios, 90° rotation, straighten, horizontal/vertical flip, and crop guides (thirds, grid, golden ratio).
- **One-click Auto Enhance:** local GPU histogram analysis and a rule-based engine adjust exposure, white balance, contrast and saturation. No AI model, no upload; target analysis time is under 100 ms, with one-click undo or reset. **(Both tiers / 两档均有)**
- **Prompt styles:**
  - **AI tier:** a local Qwen2.5-1.5B LLM (~1.22 GB ONNX, DirectML) reads any free-form prompt ("拍立得", "青橙电影感", "dreamy sunset") and turns it into an edit plan. Falls back to rule-based parsing if the model is unavailable.
  - **Basic tier:** 25-style grid with one-click apply. Rule-based keyword parsing for custom text input.
- **Color pad:** an OPPO/Apple-style 2D pad — drag vertically for brightness and horizontally for saturation — with a filter-strength slider and a soft glow diffusion.
- **Liquid-Glass UI:** a frameless window with translucent Liquid-Glass panels, a custom title bar (menus + minimize / maximize / close), rounded corners and an edge shadow.
- **Multi-image tabs:** open several photos in a bottom film strip and switch or close each independently.
- **Advanced color:** exposure, brightness, contrast, highlights, shadows, whites, blacks, temperature, tint, clarity, dehaze, vibrance and saturation; four-channel RGB tone curves with a live histogram; 8-band HSL; shadow/midtone/highlight color grading; Log wheels with Lift / Gamma / Gain; vignette, grain, sharpen and noise reduction.
- **Classic Photoshop-style tools:** Levels (input black/white point plus gamma and output levels, per channel, with black / gray / white eyedroppers), Channel Mixer (per-output-channel RGB weights and constants, with a monochrome switch), Selective Color (CMYK offsets for nine hue families, absolute or relative) and Photo Filter (warming / cooling gels with density and luminosity preservation).
- **Local masks:** linear, radial, luminance range, color range and brush masks; up to 8 stacked masks with union, intersection and subtract composition for targeted secondary grading.
- **Blend layers:** stack up to 8 external JPG / PNG / WebP / RAW images as textures, light leaks, frames or effects; 10 blend modes plus opacity, scale, rotation, position and flip controls. Place the stack before LUT to participate in grading, or after all output stages to keep the layer colors untouched.
- **Presets:** save the complete look (tone, curves, HSL, grading, effects and LUT strength) as a named preset, apply it in one click, and reuse it across sessions from userData.
- **LUT workflow:** 19 built-in `.cube` LUTs across six categories, external `.cube` import, intensity control, a persistent “My LUTs” library, and GPU-baked export of the current grade as a shareable `.cube`.
- **White balance picker:** click a neutral gray area to estimate temperature and tint automatically.
- **Preview:** zoom, pan, fit, hold-to-compare original, draggable split-screen comparison, pixel-accurate viewing above 100% (NEAREST filtering plus on-demand HD decoding), and clipping warnings for highlights and shadows with histogram statistics (mean, median, standard deviation and clip percentages).
- **Soft proofing:** simulate the target color space (sRGB / Adobe RGB / Display P3 / CMYK) and highlight out-of-gamut pixels in magenta. Preview-only — it runs at the moment the frame is presented and never touches the exported bytes. No ICC involved: it is a matrix approximation, and because sRGB is our working space, the two wider spaces rarely warn; CMYK is where real clipping shows up (UCR separation plus a 290% total-ink limit, deliberately un-quantised).
- **History:** parameter snapshots, up to 50 undo steps, drag-safe history grouping, and cross-image copy/paste for the complete adjustment stack.
- **Export:** full-resolution JPG, PNG, WebP, 16-bit PNG and **TIFF** (8-bit, lossless zlib, auto 3- or 4-sample) rendered in a Worker with OffscreenCanvas. EXIF is preserved where supported, GPS is removed by default, and clipboard copy plus 1080 / 2000 / original long-edge presets are available. The panel shows a real size estimate — it encodes a 480 px sample with the same format and quality, then extrapolates by area.
- **XMP sidecar:** export or import the complete edit stack as a `.xmp` next to the photo. Params never touch the pixels; import reads the sidecar with the same name in the same folder. It uses a LumEdit namespace rather than a partial `crs` mapping, so round-tripping is lossless.
- **Batch processing:** serial task queue with progress, cancellation and watermark composition support.
- **Projects and sessions:** non-destructive `.lightedit` projects, backward compatibility, recent-file history, and automatic session restore.
- **Metadata:** EXIF panel for camera, lens, exposure, capture time and GPS.
- **Watermark Studio:** the complete camera-watermark editor is embedded after the color pipeline for text, style, image watermark, placement, decoration and export workflows.
- **Bilingual UI:** Simplified Chinese / English switching for the renderer, native menus, dialogs and update prompts.

### DaVinci-Resolve-grade professional tools / 对标达芬奇的专业工具

**EN:** LumEdit adds Color-page-style tools:
- Working/output color spaces (sRGB / Display P3 / Adobe RGB / Rec.2020), scene-to-display tone curves (ACES / Filmic / AgX / Reinhard) and HDR PQ / HLG output (16-bit PNG).
- Primary controls with per-channel Lift / Gamma / Gain / Offset (ASC CDL).
- Color Warper (hue × saturation grid) plus five dedicated curves: Hue vs Hue, Hue vs Sat, Hue vs Lum, Sat vs Sat, Lum vs Sat.
- Power Windows: linear, radial and polygon (up to 24 vertices) masks with luminance/color qualifiers.
- Lens correction (distortion, chromatic aberration, de-vignette), anamorphic flares and tonal contrast.
- Detail: sharpening, spatial noise reduction and texture enhancement; Glow: Bloom, halation, chromatic dispersion and anamorphic streaks.
- AI depth / subject masks, procedural sky / skin selection, Relight (directional relighting from depth normals) and Face Refinement (smooth skin, brighten/sharpen eyes, lip color, brows, blush).
- Liquify / reshaping brush: push, bloat and pucker with a float displacement field (works in both tiers, pure WebGL).
- Versions (named grade snapshots) and Stills (reference grabs) within the session.

**中文：** LumEdit 提供对标达芬奇 Color 页的专业工具：
- 工作 / 输出色彩空间（sRGB / Display P3 / Adobe RGB / Rec.2020）、场景→显示色调曲线（ACES / Filmic / AgX / Reinhard）与 HDR PQ / HLG 输出（16bit PNG）。
- 一级调色：分通道 Lift / Gamma / Gain / Offset（ASC CDL）。
- 色彩扭曲器（色相×饱和度网格）+ 五条专用曲线：色相vs色相、色相vs饱和、色相vs明度、饱和vs饱和、明度vs饱和。
- Power Window：线性、径向、多边形（最多 24 顶点）窗口，配合亮度 / 颜色限定器。
- 镜头校正（畸变、色差、去暗角）、变形宽银幕拉丝、色调对比度。
- 细节：锐化、空域降噪、纹理增强；辉光：Bloom、Halation、色散、变形拉丝。
- AI 深度 / 主体蒙版、程序化天空 / 皮肤选区、Relight（深度法线方向重照明）、Face Refinement（磨皮、亮眼 / 眼部锐化、唇色、眉、腮红）。
- 液化 / 塑形笔刷：推挤、膨胀、收缩三种工具，基于浮点位移场（两档均可用，纯 WebGL）。
- Versions 命名版本与 Stills 静帧参考（会话内）。

### AI Tier Only / AI 档专属

**EN:** The following features require the AI tier (v0.6.5) and use native ONNX Runtime inference. All AI processing runs locally — no cloud, no upload.

**中文：** 以下功能仅限 AI 档（v0.6.5），使用原生 ONNX Runtime 推理。所有 AI 处理均在本地完成——不联网、不上传。

- **AI portrait matting:** BiRefNet model for high-quality portrait segmentation. One-click subject isolation with edge refinement.
- **AI local selection:** EfficientSAM for interactive segmentation. Click or brush to select regions for targeted grading.
- **AI denoise:** SCUNet model for intelligent noise reduction while preserving detail.
- **AI super-resolution:** RealESRGAN x4 upscaling for recovering detail in low-resolution images.
- **AI inpainting:** MiGAN model for removing unwanted objects and filling gaps naturally.
- **AI depth & subject masks:** Depth Anything V2 and BiRefNet-lite produce depth and generic-subject masks for targeted grading; procedural sky and skin selection need no model.
- **AI Relight:** reconstruct normals from a depth map and relight the scene with directional, colored light.
- **AI Face Refinement:** YuNet detects and localises the face first (bundled 232 KB detector) and also returns 5 landmarks (both eyes, nose, both mouth corners), then Segformer face parsing runs on the cropped face at full resolution and segments skin, eyes, brows and lips. Skin smoothing offers a frequency-separation mode (low-frequency retouch + high-frequency texture retention) and the eye, brow and lip selections are tight soft ellipses anchored on the landmarks, so the lip and brow sliders stay on the right feature even in profile or head-down shots.
- **AI prompt editing:** a local Qwen2.5-1.5B LLM (~1.22 GB) parses any free-form Chinese/English prompt into an edit plan, with AI one-tap enhancement offering multiple style templates.
- **AI tab:** dedicated panel in the right sidebar for all AI features with progress indication.

- **AI 深度与主体蒙版**：Depth Anything V2 与 BiRefNet-lite 生成深度 / 通用主体蒙版用于定向调色；天空、皮肤选区为程序化、无需模型。
- **AI 重照明**：从深度图重建法线，用带颜色的方向光重新照明场景。
- **AI 人脸精修**：先用 YuNet 定位人脸（内置 232KB 检测模型）并回传 5 个关键点（左右眼、鼻尖、左右嘴角），再把人脸裁出来交给 Segformer 全分辨率解析，分割皮肤、眼、眉、唇。磨皮新增频率分离模式（低频修瑕 + 高频保留质感），眼 / 眉 / 唇选区收窄成以关键点为中心的软椭圆，侧脸或低头时唇色、眉色滑块也不会再落到鼻梁、脸颊上。

**中文**
- **导入**：支持 JPG / PNG / WebP；兼容 ARW、DNG、NEF、CR2、CR3、RAF、ORF、RW2 等 20 多种常见 RAW 扩展名。**RAW 打开一律先过开发窗口**，文件选择、拖放、最近打开、会话恢复、工程重开、批次切换六个入口行为一致，确认之前主编辑器一动不动。窗口里的预览取自相机内嵌 JPEG 并压到有界尺寸（每边不超过 1024 像素、解码后不超过 1 MiB）；直接确认就是把这个预览作为开发参照，首屏仍加载内嵌全尺寸 JPEG。要全分辨率线性原片，在窗口里打开高位深开关，走 LibRaw 解拜耳（默认 AHD 高质量档，也可选 PPG 快速档）。这条路径用的缓存已经配好了：位置在应用数据目录下，配额 8 GB，解码高质量，第一次解码之前不需要选任何东西。草稿窗口会显示真实解码进度；缓存满时可主动清理衍生分块、改位置，或继续使用兼容预览。清理不会删除原始 RAW，也不会自动重试。取消则当前图与全部编辑原样保留。读取 EXIF 并按 Orientation 1–8 转正。
- **机身标准画幅对齐**：LibRaw 输出含厂商有效区余量——以 Sony A7C II 为例是 7028×4688，而机身标准画幅（也是 Photoshop 打开后的尺寸）是 7008×4672。LumEdit 会把解拜耳结果裁到机身标准画幅，全分辨率原片的尺寸与构图和机身 JPEG、PS 完全一致。裁剪原点靠实测而非估算：真实 ARW 上跨区域像素级 NCC 对位，横拍恒为 (12,8)、竖拍恒为 (8,8)，零方差，并以像素级子窗口比对端到端确证。dcraw 已按 EXIF 把输出转正，因此实测的传感器原生余量会按 orientation 映射到当前显示方向，而不是去交换预览尺寸的宽高。
- **曝光锚点**：解拜耳得到的线性数据在 ACES→sRGB 烘焙前，按亮度 p99.9 锚到 ACES 0.91。以 9 张真实 ARW 的机身内嵌 JPEG 为参照实测：亮度比均值 **0.997 ± 0.009**（原锚点 0.732 ± 0.031），死黑占比 **4.3%**（原 10.4%）。白平衡本身一直准确，差距完全来自曝光锚点。
- **按需高清放大**：工作预览统一降采样到长边 2000 以保证交互流畅；一旦放大到需要更多像素，软件会按视口真实需求从源字节重新解码更高级别（2000 → 4096 → 原尺寸，带像素预算保护），100% 以上看到的是传感器真实像素，而不是被拉大的预览图。
- **几何**：自由裁剪、固定比例、90° 旋转、任意角度校正、水平/垂直翻转，以及三分线 / 网格 / 黄金比例裁剪参考线。
- **一键自动优化**：本地 GPU 直方图分析 + 规则引擎，自动校正曝光、白平衡、对比度与饱和度；不依赖 AI、不上传照片，分析目标 < 100ms，可一键撤销或重置。
- **提示词风格**：AI 档：本地 Qwen LLM 理解任意自然语言（「拍立得」「日系清新一点」「赛博朋克胶片」）并生成编辑计划；基础档：规则引擎把关键词映射为调色与效果，带强度滑条。均不联网。
- **调色盘**：OPPO / 苹果风格的二维色盘——上下拖控制明暗、左右拖控制浓淡——配滤镜强度滑条与柔光漫射。
- **液态玻璃界面**：无边框窗口 + 半透明 Liquid-Glass 面板、自定义标题栏（菜单 + 最小化 / 最大化 / 关闭）、圆角与边缘阴影。
- **多图标签**：底栏胶片条可同时打开多张照片，独立切换或关闭。
- **深化调色**：曝光、亮度、对比度、高光、阴影、白色、黑色、色温、色调、清晰度、去朦胧、饱和度、自然饱和；RGB 四通道曲线 + 实时直方图；8 色相 HSL；阴影 / 中间调 / 高光颜色分级；Log 色轮 Lift / Gamma / Gain；晕影、颗粒、锐化与降噪。
- **Photoshop 经典四件套**：色阶（输入 / 输出黑白场 + 中间调，分通道，配黑白灰三支吸管）、通道混合器（输出通道按 RGB 加权，带单色开关）、可选颜色（9 个色系各自的 CMYK 偏移，绝对 / 相对两种算法）、照片滤镜（加温 / 冷却滤镜片 + 浓度，可选保持明度）。
- **局部蒙版**：线性、径向、亮度范围、颜色范围和画笔蒙版；最多 8 个叠加，支持并集 / 交集 / 差集组合，适合“区域内只调红色”等二级调色。
- **多重叠加（Blend）**：最多 8 张 JPG / PNG / WebP / RAW 外部图片作为纹理、漏光、相框或光效图层；支持 10 种混合模式、不透明度、缩放、旋转、位置与翻转。可放在 LUT 之前参与调色，或放在全部输出阶段之后保持图层原色。
- **调色预设**：将影调、曲线、HSL、分级、效果与 LUT 强度保存为命名预设，一键应用，存入 userData 并可跨会话复用。
- **LUT 工作流**：内置 6 类共 19 款 `.cube`，支持外部 `.cube` 导入、强度控制、持久化「我的 LUT」库，并可将当前曲线 / HSL / 分级 GPU 烘焙导出为 `.cube` 分享。
- **白平衡吸管**：点取画面中的中性灰区域，自动推算色温与色调。
- **预览**：缩放、平移、适配、按住查看原图、可拖动分屏对比；100% 以上为像素级查看（NEAREST 采样 + 按需高清重解码），并带高光 / 阴影剪裁警告与直方图统计（标准差、中位数、裁切百分比）。
- **软打样**：模拟目标色彩空间（sRGB / Adobe RGB / Display P3 / CMYK），把色域外的像素高亮成洋红。**只影响预览**：它跑在上屏那一刻，绝不进导出。无 ICC，是矩阵近似；sRGB 是我们的工作空间，所以两个更大的空间通常不会报色域外，真正会裁的是 CMYK（UCR 分离 + 总墨量 290% 上限，刻意不做 8bit 量化）。
- **撤销 / 重做**：参数快照式历史，最多 50 步；拖动滑块不逐帧压栈，支持跨图片复制 / 粘贴整套调整。
- **导出**：全分辨率 JPG / PNG / WebP / 16-bit PNG 与 **TIFF**（8 位、zlib 无损、自动三 / 四样本），Worker + OffscreenCanvas 离线程渲染；保留支持的 EXIF、默认清除 GPS，支持复制到剪贴板与 1080 / 2000 / 原图长边尺寸。面板带真实体积估算：先用 480px 长边实跑一次同格式同质量的编码，再按面积外推。
- **XMP 参数 sidecar**：整套编辑参数可导出 / 导入为照片旁的 `.xmp`，参数不进图；导入读同目录同名文件。用 LumEdit 自有命名空间而不是做半套 `crs` 映射，保证往返无损。
- **批量处理**：串行任务队列、进度反馈、任务取消，并支持水印合成阶段。
- **工程与会话**：`.lightedit` 非破坏工程、旧工程向前兼容、最近打开记录与自动会话恢复。
- **元数据**：EXIF 面板可查看相机、镜头、曝光参数、拍摄时间与 GPS。
- **水印工作室**：完整嵌入 camera-watermark 编辑器，位于调色管线之后，支持文字、样式、图片水印、位置、装饰与导出。
- **双语界面**：简体中文 / English 一键切换并持久化；原生菜单、系统对话框与更新提示同步双语。

---

## Download / 下载

**EN**
- **Installer:** `LumEdit-x.y.z-setup.exe` — NSIS installer, recommended for most users.
- **Portable:** `LumEdit-x.y.z-portable.exe` — single-file portable build for USB drives. In-app automatic updates are not available in the portable build.

**中文**
- **安装版**：`LumEdit-x.y.z-setup.exe`，NSIS 安装包，推荐大多数用户使用。
- **便携版**：`LumEdit-x.y.z-portable.exe`，单文件免安装，适合 U 盘携带；便携版不提供应用内自动更新。

Latest release / 最新版本：https://github.com/shiraijikuu/lumedit/releases/latest

---

## Quick Start / 快速开始

### Option 1: Run the packaged version / 方式一：直接运行打包版

**EN:** Download the installer from Releases, run it, and launch LumEdit from the Start menu. No Python or Node.js is required.

**中文：** 从 Releases 下载安装包，运行安装后从开始菜单启动 LumEdit。无需安装 Python 或 Node.js。

### Option 2: Run from source / 方式二：从源码运行

**EN:** Install Node.js and npm, then run the commands below in the project directory. Electron will start the desktop app with the Vite development server.

**中文：** 安装 Node.js 与 npm，然后在项目目录执行下面的命令。Electron 会配合 Vite 开发服务器启动桌面应用。

```bash
npm install
npm run dev
```

---

## Usage / 使用步骤

1. **Open a photo / 打开照片：** Use `Ctrl + O` or the file menu to load JPG, PNG, WebP or a supported RAW file. A RAW file opens the development window first; confirm it to enter the editor. The image is displayed after Orientation correction. / 使用 `Ctrl + O` 或文件菜单载入 JPG、PNG、WebP 或支持的 RAW。RAW 会先弹出开发窗口，确认后进编辑器；图片先按 Orientation 转正再显示。
2. **Adjust the image / 调整图片：** Use the right-side panels for exposure, curves, HSL, color grading, Log wheels, masks, LUTs and effects. / 使用右侧面板调整曝光、曲线、HSL、颜色分级、Log 色轮、蒙版、LUT 与效果。
3. **Compare and inspect / 对比与检查：** Hold `\` to view the original, drag the split divider to compare, and enable `J` to check clipping warnings. / 按住 `\` 查看原图，拖动分屏分割线对比，按 `J` 检查高光 / 阴影剪裁警告。
4. **Add a watermark / 添加水印：** Open Watermark Studio, edit text, style, image watermark, position and decoration, then apply the result back to the editor. / 打开水印工作室，编辑文字、样式、图片水印、位置与装饰，然后将结果应用回编辑器。
5. **Export or save / 导出或保存：** Export JPG, PNG, WebP or 16-bit PNG, copy to the clipboard, or save a non-destructive `.lightedit` project. / 导出 JPG、PNG、WebP 或 16-bit PNG，复制到剪贴板，或保存非破坏性的 `.lightedit` 工程。

---

## Non-destructive RAW window / 非破坏性 RAW 开发窗口

**EN:** Every RAW open shows a development window before the main editor is touched. All six entries behave the same: file picker, drag and drop, recent files, session restore, project reopen and batch switch. The window previews the camera's embedded JPEG scaled to a bounded size (each side ≤1024 px, decoded ≤1 MiB). Confirming adopts that preview as the development reference and loads the embedded full-size JPEG for the first screen; switching on high-bit-depth inside the window instead requests a full-resolution LibRaw decode and returns a tile manifest. Adoption is atomic: the source is pinned, preflighted and then committed synchronously, so cancelling can only take effect before the commit and the current image, its parameters, layers and undo history stay byte-for-byte identical. Cancelling the window has no side effects at all.

Projects store an opaque source ID, a SHA-256 fingerprint, the quality and high-bit-depth settings, and a bounded last preview — never a filesystem path. Reopening a project restores the high-bit-depth source straight from the derived cache when that cache is still valid in the same session; otherwise the embedded preview is loaded and the development reference is restored as stale. The derived cache has a quota with LRU eviction, but a source currently being edited is pinned and never evicted; if the quota cannot fit a new entry the decode fails loudly instead of silently degrading. One documented exception exists: the MCP `image.open` tool opens the embedded preview directly so automation does not block on a dialog, and its result carries `rawDraftBypassed: true`.

The derived cache needs no setup. It lives in a `raw` folder under the application data directory, is capped at 8 GB, and decodes at high quality — the same defaults Camera Raw users expect, and the same 1–200 GB range if you change them. Location, quota and cleanup live in the RAW panel; moving the cache clears the old derived tiles automatically, since every tile can be regenerated from the original RAW. Nothing is written until a high-bit-depth decode is actually requested.

Not supported yet: automatic relocation when a project's cached source is stale or missing (the window offers a relocate action, but recovery has no trusted locator to start from), and Photoshop colour parity. Do not treat either as available.

**中文：** 打开任何 RAW 都先在主编辑器之前弹出开发窗口。六个入口行为一致：文件选择、拖放、最近打开、会话恢复、工程重开、批次切换。窗口预览取自相机内嵌 JPEG 并压到有界尺寸（每边不超过 1024 像素、解码后不超过 1 MiB）。确认即把这个预览作为开发参照，首屏加载内嵌全尺寸 JPEG；在窗口里打开高位深开关则改为请求 LibRaw 全分辨率解码，返回分块清单。采用是原子的：先 pin 住来源、预检通过、再同步提交，因此取消只能在提交前生效，当前图及其参数、图层、撤销栈逐字节不变。取消窗口没有任何副作用。

派生缓存不需要任何设置。它放在应用数据目录下的 raw 文件夹，配额 8 GB，解码走高质量。这几个默认值和 Camera Raw 用户习惯的一致，要改的话范围同样是 1 到 200 GB。位置、配额和清理都在 RAW 面板里；换位置会自动清掉旧的衍生分块，因为每一块都能从原始 RAW 重新生成。真正发起高位深解码之前，不写任何东西。

工程里存的是不透明来源 ID、SHA-256 指纹、质量与高位深设置，以及一份有界预览，不存文件路径。重开工程时，如果派生缓存在同一会话内仍然有效，直接用保存的清单恢复高位深来源；否则加载内嵌预览，并把开发参照标记为需要重新开发。派生缓存有配额并按 LRU 驱逐，但正在编辑的来源会被 pin 住、绝不驱逐；配额装不下新条目时解码明确失败，不做静默降级。有一个已记录的例外：MCP 的 `image.open` 直接打开内嵌预览，避免自动化流程卡在对话框上，其返回值带 `rawDraftBypassed: true`。

尚未支持：工程缓存失效或缺失时自动重新定位（窗口里有重新定位动作，但恢复态没有可信定位起点可出发），以及 Photoshop 色彩对齐。这两项都不要当作已有能力。

---

## Tech Stack & Rendering Pipeline / 技术栈与渲染管线

| Layer / 层 | Choice / 选型 |
|---|---|
| Desktop shell / 桌面壳 | Electron: main process, preload, IPC allowlist and native i18n / Electron：主进程、preload、IPC 白名单与原生 i18n |
| Frontend / 前端 | Vue 3 + Vite + TypeScript / Vue 3 + Vite + TypeScript |
| State / 状态 | Pinia for editor, batch and toast state / Pinia 管理编辑器、批量与提示状态 |
| Color rendering / 色彩渲染 | WebGL2 with 3D LUT textures, curve LUT baking and texture pooling / WebGL2，使用 3D LUT 纹理、曲线 LUT 烘焙与纹理池 |
| RAW import / RAW 导入 | Camera embedded full-size JPEG for the first screen, behind an explicit RAW development window; full-resolution LibRaw de-Bayer only when high-bit-depth is switched on in that window / 首屏用相机内嵌全尺寸 JPEG，但要先过 RAW 开发窗口；只有在窗口里开启高位深才会走 LibRaw 全分辨率解拜耳 |
| EXIF / 元数据 | exifr / exifr |
| LUT parsing / LUT 解析 | Custom `.cube` parser for 3D LUTs with size limits for DoS protection / 自研 `.cube` 解析器，仅支持 3D LUT，并带尺寸上限防 DoS |
| Export / 导出 | Web Worker + OffscreenCanvas / Web Worker + OffscreenCanvas |
| Packaging / 打包 | electron-builder with NSIS + Portable; Chromium locales trimmed to zh-CN / en-US / electron-builder，输出 NSIS + Portable，并将 Chromium 语言包裁剪到 zh-CN / en-US |

**EN**

```text
Source / RAW (development window → embedded JPEG by default, or full-res LibRaw de-Bayer when high-bit-depth is on)
→ Orientation correction
→ Geometry (crop / rotate / flip)
→ Adjust
→ Curve
→ HSL
→ ColorGrade
→ Log Wheels
→ Qualifier
→ Gradation (local masks)
→ Effects
→ Blend (before LUT, optional)
→ LUT
→ Tone roll / Soft Clip
→ Blend (after LUT, optional)
→ Watermark (offscreen composite)
→ Output
```

**中文**

```text
原图 / RAW（先进开发窗口 → 默认内嵌 JPEG，开启高位深才走 LibRaw 全分辨率解拜耳）
→ Orientation 方向校正
→ Geometry 裁剪 / 旋转 / 翻转
→ Adjust 基础调色
→ Curve 曲线
→ HSL
→ ColorGrade 颜色分级
→ Log Wheels 色轮
→ Qualifier 取色限定器
→ Gradation 局部蒙版
→ Effects 效果
→ Blend 叠加（LUT 前，可选）
→ LUT
→ Tone roll 输出滚降
→ Blend 叠加（LUT 后，可选）
→ Watermark 水印离屏合成
→ Output 输出
```

- **EN:** The same stage bundle powers preview and full-resolution export, so the exported result matches the preview. Neutral stages short-circuit.
- **中文：** 预览与全分辨率导出复用同一套 Stage，所见即所得；中性参数直接短路。
- **EN:** Intermediate textures are reused through `texturePool.ts`, and parameter changes are coalesced with `requestAnimationFrame`.
- **中文：** 中间纹理通过纹理池复用，参数变化经 `requestAnimationFrame` 合帧。
- **EN:** Preview is downsampled to a 2000 px long edge; export uses the full resolution.
- **中文：** 预览最长边降采样至 2000px，导出使用全分辨率。
- **EN:** sRGB is the working space, with an approximate Adobe RGB conversion matrix.
- **中文：** 工作空间为 sRGB，并提供近似 Adobe RGB 转换矩阵。

---

## Development / 开发与运行

**EN:** Install dependencies, start the development environment, run type checks, build release assets, or run the offscreen smoke suite with the commands below.

**中文：** 使用下面的命令安装依赖、启动开发环境、执行类型检查、构建发布资产或运行离屏冒烟测试。

```bash
npm install        # Install dependencies / 安装依赖
npm run dev        # Start Vite dev server with Electron / 启动 Vite 与 Electron 开发环境
npm run typecheck  # Type-check renderer + Electron / 渲染层与 Electron 类型检查
npm run build      # Type-check and build / 类型检查并构建
npm run dist:basic     # Build public Basic installer / 构建对外 Basic 安装包
npm run publish:basic  # Publish Basic assets from release/basic / 发布 Basic 资产
npm run dist:ai        # Build private AI installer locally / 本地构建自用 AI 安装包
npm run smoke      # Offscreen Electron smoke tests / 离屏 Electron 冒烟测试
```

### Smoke Tests / 冒烟测试

**EN:** The smoke suite runs in hidden Electron windows with SwiftShader and covers `.cube` parsing and DoS limits, the complete GPU pipeline, RAW extension/signature detection, embedded JPEG extraction, Orientation 8, Auto Enhance, mask composition and brush pixels, PNG16 orientation/compression, EXIF rewrite and three-container injection, undo history, project serialization, presets, LUT baking, i18n key alignment, update URL allowlisting and texture pooling. Current result: 284 passed, 0 failed.

**中文：** 冒烟测试在隐藏 Electron 窗口 + SwiftShader 下离屏运行，覆盖 `.cube` 解析与防 DoS、完整 GPU 管线、RAW 扩展名/签名识别、内嵌 JPEG 提取、Orientation 8 转正、自动优化、蒙版并集/交集/差集与画笔逐像素、PNG16 方向与压缩、EXIF 重写与三容器注入、撤销栈、工程序列化、调色预设、LUT 烘焙往返、中英文词典对齐、更新 URL 白名单与纹理池复用等。当前结果：284 通过，0 失败。

> **EN:** Offscreen WebGL2 requires `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`; the smoke runner already includes them.
> **中文：** 离屏 WebGL2 需要 `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`；`smoke-main.cjs` 已内置这些参数。

---

## Built-in LUTs / 内置 LUT

**EN**
- Source files: `src/assets/luts/*.cube` — 17³ real `.cube` files generated by scripts.
- Index: `src/assets/luts/manifest.json`.
- Loading: `LutManager` lazy-loads with `import.meta.glob(..., { query: '?raw' })` and caches parsed results in memory.
- Library: 19 LUTs in six categories — Film 4, Cinematic 4, Portrait 3, Landscape 3, Black & White 2 and Creative 3.

**中文**
- 源文件：`src/assets/luts/*.cube`，由脚本生成的真实 17³ `.cube` 文件。
- 索引：`src/assets/luts/manifest.json`。
- 加载：`LutManager` 通过 `import.meta.glob(..., { query: '?raw' })` 按需加载，并在内存中缓存解析结果。
- 库内容：6 类共 19 款——胶片 4 / 电影感 4 / 人像 3 / 风光 3 / 黑白 2 / 创意 3。

**EN:** To add or remove LUTs, edit `GRADES` / `META` in `scripts/gen-luts.mjs` and run the command below.

**中文：** 要增删 LUT，请修改 `scripts/gen-luts.mjs` 中的 `GRADES` / `META`，然后执行下面的命令。

```bash
node scripts/gen-luts.mjs
```

---

## Updates / 检查更新

**EN:** LumEdit uses two update paths:

1. **Semantic version:** electron-updater reads `latest.yml` from `github.com/shiraijikuu/lumedit`; electron-builder generates the feed during packaging.
2. **Build number:** the remote manifest detects rebuilds of the same version and opens the Release page for manual download. Download URLs are restricted to this repository's Releases by `resolveDownloadUrl`.

**中文：** LumEdit 使用双轨更新：

1. **语义化版本**：electron-updater 从 `github.com/shiraijikuu/lumedit` 读取 `latest.yml`，打包时由 electron-builder 生成更新源。
2. **build 号**：远程清单可检测同版本重新构建，并跳转 Release 页手动下载；`resolveDownloadUrl` 只信任本仓库 Releases。

Production manifest / 正式清单：

```text
https://cdn.jsdelivr.net/gh/shiraijikuu/lumedit@main/update.json
```

**EN:** Basic release flow: create a tag, run `npm run dist:basic`, run `npm run publish:basic`, then update `update.json`. The AI tier is private and is built locally with `npm run dist:ai`; it intentionally has no publish command.

**中文：** Basic 发布流程：打 tag，执行 `npm run dist:basic`，执行 `npm run publish:basic`，最后更新 `update.json`。AI 档为自用版本，仅执行 `npm run dist:ai` 本地打包，刻意不提供发布命令。

---

## External Agent Access / 外部智能体接入（MCP）

> **EN:** LumEdit can be driven by a local AI agent through MCP. The bridge is **off by default** — turn it on from the top bar (**接入**), and turn it off when you are done.
> **中文：** 本机上的 AI 智能体可以经 MCP 接管本软件。**默认关闭**：需要时从顶栏「接入」打开，用完关掉。

- **How it works / 工作方式：** `mcp/server.mjs` speaks MCP over stdio and talks to the running app over loopback TCP `127.0.0.1:17821`; every connection must present a token stored under userData with 0600 permissions. / MCP 服务走 stdio，与运行中的应用经回环地址 17821 通信，连接必须带令牌（存于 userData，600 权限）。
- **Same code path as your hands / 与手动操作同一条路径：** 92 tools go through the existing editor/AI stores and preload APIs, so undo history, tier gating and the "only write to the folder you chose" export guard all still apply. / 92 个工具全部走既有 store 与接口，撤销栈、档位门禁、导出落盘护栏照常生效。（工具数即版本指纹：build 22 是 83、build 24 是 91、build 25 起是 92。）
- **Cost of handing over control / 接管的代价：** while it is on, any local program holding the token can operate the app — that is why it ships disabled. / 开启期间，本机上持有令牌的任意程序都能操作本软件，所以它默认是关的。
- **Self-check / 自检：** `npm run mcp:test` runs 18 end-to-end checks with the app open. / 应用开启后跑 `npm run mcp:test`，18 条端到端自检。

---

## Watermark Studio / 水印工作室

> **EN:** Watermarking is built on the author's other project camera-watermark (a batch camera watermark tool). LumEdit does not rewrite it; it loads that editor page and rendering kernel directly.
> **中文：** 水印能力整体复用我的另一个项目 **camera-watermark**（批量相机水印工具），LumEdit 不重写水印功能，而是直接加载其编辑器页面与渲染内核。
>
> Repository / 仓库：https://github.com/shiraijikuu/camera-watermark
> Website / 官网：https://itangxs.top/camera-watermark/

- **Full editor / 完整编辑器：** loads `public/cwm/studio.html`, copied from camera-watermark's editor with `lumedit-bridge.js` injected before `</body>`. Text, style, image watermark, placement, decoration and export pages remain available. / 直接加载 `public/cwm/studio.html`，在 `</body>` 前注入 `lumedit-bridge.js`，保留文字、样式、图片水印、位置、装饰与导出页面。
- **Modal workflow / 模态流程：** a 1320×860 child window receives the original image and EXIF, then previews the image after LumEdit color processing. The outer photo list and batch UI are hidden for single-image editing. / 主进程打开 1320×860 模态子窗，传入原图与 EXIF，并显示 LumEdit 调色后的底图；单张精修时隐藏照片栏与批量外壳。
- **Composite order / 合成顺序：** the WebGL pipeline outputs a lossless PNG after geometry, color and LUT; an offscreen window then runs camera-watermark's full-resolution `renderTo()` and EXIF rewrite. The watermark therefore sits after grading and is not recolored. / WebGL 管线在几何、调色与 LUT 后输出无损 PNG，再由离屏窗执行 camera-watermark 全分辨率 `renderTo()` 与 EXIF 回注；水印位于调色之后，不会被调色改变。
- **Preview and undo / 预览与撤销：** `WatermarkParams` stores the complete editor state in history and projects; the full-image preview overlay is runtime-only and excluded from project files. / `WatermarkParams` 将完整编辑器状态纳入撤销栈与工程文件；整图预览 overlay 只存在于运行时，不写入工程。

---

## Shortcuts / 快捷键

| Key / 按键 | Action / 功能 |
|---|---|
| Ctrl + O | Open image / 打开图片 |
| Ctrl + S | Save project / 保存工程 |
| Ctrl + Shift + O | Open project / 打开工程 |
| Ctrl + E | Export / 导出 |
| Ctrl + K | Command palette / 命令面板（搜功能、搜动作） |
| Ctrl + Z / Ctrl + Y / Ctrl + Shift + Z | Undo / Redo / 撤销 / 重做 |
| Ctrl + Alt + C / Ctrl + Alt + V | Copy / Paste adjustments / 复制 / 粘贴调整 |
| Ctrl + Shift + C | Copy to clipboard / 复制到剪贴板 |
| J | Toggle clipping warnings / 剪裁警告开关 |
| `\` (hold) | View original / 按住查看原图 |
| Ctrl + 0 | Fit to window / 适配窗口 |
| Ctrl + = / Ctrl + - | Zoom / 缩放 |
| `0` / `+` / `-` | Same, without Ctrl / 同上，不带 Ctrl 也可以 |
| Ctrl + Shift + X | Liquify / 液化 |
| S | Clone stamp / 仿制图章 |
| Shift + J | Spot healing / 污点修复 |
| `[` / `]` | Brush size / 笔刷大小 |
| Enter / Esc | Apply / cancel crop / 裁剪应用 / 取消 |

Tool keys follow Photoshop: `S` for the clone stamp, the `J` family for healing (Shift+J here, because plain `J` toggles clipping the way Camera Raw does), and `Ctrl+Shift+X` for Liquify. Zoom moved onto `Ctrl` so it matches PS, and plain `0` / `+` / `-` still work as a convenience.

工具键对齐 Photoshop：`S` 是仿制图章，修复画笔属于 `J` 家族（这里用 Shift+J，因为裸 `J` 按 Camera Raw 的习惯留给了剪裁警告），液化是 `Ctrl+Shift+X`。缩放改到 `Ctrl` 上，和 PS 一致，裸 `0` / `+` / `-` 也保留，图省事。

---

## Project Structure / 目录结构

| Path / 路径 | Purpose / 用途 |
|---|---|
| `.github/` | Issue templates, Discussions config, CI and issue auto-reply / Issue 模板、Discussions 配置、CI 与 Issue 自动回复 |
| `electron/` | Main process, preload, IPC allowlist, menus, updater, native i18n and userData stores / 主进程、preload、IPC 白名单、菜单、自动更新、原生 i18n 与 userData 存储 |
| `src/core/render/` | WebGL2 image renderer, stage pipeline, buffers, texture pool and curve LUT baking / WebGL2 渲染器、Stage 管线、缓冲区、纹理池与曲线 LUT 烘焙 |
| `src/core/image/` | Import, RAW embedded preview extraction, EXIF, Orientation and downsampling / 导入、RAW 内嵌预览提取、EXIF、Orientation 与降采样 |
| `src/core/export/` | Worker and OffscreenCanvas export / Worker 与 OffscreenCanvas 离线程导出 |
| `src/core/history/`, `project/`, `batch/` | History, project serialization and batch scheduling / 撤销历史、工程序列化与批量调度 |
| `src/components/` | Vue UI: canvas, toolbar, panels, dialogs and controls / Vue 界面：画布、顶栏、面板、弹窗与控件 |
| `src/assets/luts/` | 19 built-in `.cube` files and manifest / 19 款内置 `.cube` 与 manifest |
| `src/i18n/` | Renderer dictionaries for zh-CN / en / 渲染层 zh-CN / en 词典 |
| `test/smoke/` | End-to-end offscreen smoke suite / 离屏端到端冒烟测试 |
| `docs/screenshots/` | README screenshots / README 界面截图 |

---

<a id="faq"></a>
<a name="faq"></a>

## FAQ

**常见问题 / Frequently Asked Questions**

**EN**
- **Does LumEdit upload my photos?** No. All analysis, grading, masks, watermarking and export run locally. No account is required.
- **How does RAW support work?** Opening any RAW shows a development window first. It previews the camera's embedded JPEG scaled down to a bounded size, and confirming adopts that preview as the development reference while the first screen loads the embedded full-size JPEG — so you see the exact in-camera image and high-DR highlights survive (a moon stays detailed instead of clipping to white). Switch on high-bit-depth in that window to decode full-resolution linear RAW via LibRaw for extra latitude; that linear output is not tone-curved by the camera, so you may re-grade it yourself. Cancelling the window changes nothing.
- **Why is 16-bit PNG export larger?** 16-bit PNG is lossless and preserves more tonal precision, so files are naturally larger than JPG or WebP. Use JPG or WebP when a smaller file matters more.
- **Where are presets and projects stored?** Presets and app settings live in Electron userData. Projects are saved as `.lightedit` files and can be reopened later.
- **Does the portable build auto-update?** No. Use the installer if you want in-app updates; the portable build is intended for manual use from a USB drive.
- **Where should I ask a question?** Use Discussions for usage questions and the Issue forms for reproducible bugs or feature requests.

**中文**
- **LumEdit 会上传照片吗？** 不会。分析、调色、蒙版、水印与导出全部在本地完成，无需注册账号。
- **RAW 支持是如何实现的？** 打开任何 RAW 都先弹出开发窗口。窗口预览取自相机内嵌 JPEG 并压到有界尺寸，确认后把这个预览作为开发参照，首屏加载内嵌全尺寸 JPEG，所见即机身直出，高动态范围夜景的高光也保得住（月亮纹理清晰、不会过曝成白盘）。需要更多后期空间时，在同一窗口打开高位深开关，让 LibRaw 解码全分辨率线性 RAW；线性结果未经机身曲线处理，可自行再调色。取消窗口则什么都不变。
- **为什么 16-bit PNG 导出更大？** 16-bit PNG 是无损格式，保留更多影调精度，因此体积通常大于 JPG 或 WebP。对体积更敏感时可选择 JPG 或 WebP。
- **预设和工程文件存在哪里？** 预设与应用设置存放在 Electron userData；工程保存为 `.lightedit` 文件，可随时重新打开。
- **便携版会自动更新吗？** 不会。需要应用内自动更新请使用安装版；便携版主要面向 U 盘和手动更新场景。
- **有使用问题去哪里问？** 使用问题请到 Discussions；可复现的 Bug 或功能建议请使用 Issue 表单。
## Versioning / 版本规范

**EN:** LumEdit follows strict semantic versioning `x.y.z`.

- **Major X:** breaking changes that are incompatible with older versions.
- **Minor Y:** new features that remain backward compatible.
- **Patch Z:** bug fixes or security fixes only, with no new features.

**中文：** LumEdit 严格使用语义化版本 `x.y.z`。

- **主版本 X：** 破坏性、不兼容旧版本的变更。
- **次版本 Y：** 向下兼容的新功能。
- **修订版本 Z：** 只修 bug / 安全修复，无新功能。

**EN:** See `CHANGELOG.md` for release history; packages live in `releases/vX.Y.Z/`.

**中文：** 版本历史见 `CHANGELOG.md`，发布包按版本放入 `releases/vX.Y.Z/`。

---

## Author / 作者

**shiraijikuu**
- LumEdit repository / LumEdit 仓库：https://github.com/shiraijikuu/lumedit
- camera-watermark / 水印项目：https://github.com/shiraijikuu/camera-watermark
- License / 许可证：核心代码 PolyForm Noncommercial 1.0.0（历史版本 MIT），范围见 [LICENSE-SCOPE.md](LICENSE-SCOPE.md)；商用产出许可见 [COMMERCIAL-WORK-PERMISSION.md](COMMERCIAL-WORK-PERMISSION.md)
