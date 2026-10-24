# 非破坏性 RAW 开发窗口 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 RAW 从所有入口先进入非破坏性 RAW 开发窗口，确认后带着可恢复的 RAW source 进入 LumEdit，并能安全返回重开发。

**Architecture:** 在现有 `RawWorkflow` 之上新增独立 draft 开发会话和主进程 source locator。RAW 窗口只处理临时开发草稿与 cache consent；主编辑器仅在提交成功后原子接收 `RawDevelopedSource`，保存参数、指纹和内嵌小预览。非 RAW 继续走现有直接加载路径。

**Tech Stack:** Vue 3、Pinia、Electron IPC、TypeScript、现有 LibRaw/RawCache/WebGL 渲染器。

**Spec:** `docs/superpowers/specs/2026-10-24-nondestructive-raw-window-design.md`

## Global Constraints

- RAW 打开、拖放、会话恢复和工程重新定位必须先进入 RAW 开发窗口；非 RAW 不显示该窗口。
- 不自动启用高位深、不自动选缓存目录、不自动重解码。
- 原 RAW 是事实来源；cache manifest 是可失效派生数据，且不可含原路径。
- 定位只接受指纹完全匹配的文件；不同 RAW 不可替换。
- 当前会话内重开发不清空主编辑参数/图层/历史；跨重启不持久化 undo。
- 只有实际可用的 RAW 控件可显示；首阶段不添加伪白平衡/曝光/黑白点控件。
- Basic 维持 `0.6.0`、AI 维持 `0.6.5`；此计划不打包、不发布、不上传 AI。

## Review Focus

- 拖放、recent、session 和 project reopen 中非 RAW 绝不被 RAW route 拦截；Task 3 覆盖。
- 取消、worker 失败或 renderer 预热失败时旧主编辑 source/历史仍可用；Task 4 覆盖。
- cache purge、manifest 未知和原文件移动时仅显示 stale/relocate，不静默 JPEG fallback；Task 2/5 覆盖。
- 被拒绝权限、超时、LibRaw 缺失、busy、损坏 tile 都映射为可恢复且脱敏的结构化错误；Task 2 覆盖。
- 小预览必须有严格像素/字节上限，且项目不嵌原 RAW/全分辨率图像；Task 5 覆盖。

---

## File Structure

- `src/core/raw/rawDevelopment.ts`：版本化 draft/committed source、fingerprint 和预览验证纯逻辑。
- `electron/rawLocator.ts`：主进程 RAW 授权、文件指纹、重新定位与安全错误码。
- `electron/rawHighBitDepth.ts`、`electron/main.ts`、`electron/preload.ts`：draft decode、typed IPC 与确认发布。
- `src/stores/rawDevelop.ts`：RAW 开发草稿状态机；不触碰主编辑历史。
- `src/components/RawDevelopDialog.vue`：同 renderer modal 开发窗口。
- `src/stores/editor.ts`、`src/core/project/projectFile.ts`：确认时 atomically adopt，项目持久化和 stale 恢复。
- `src/components/EditorCanvas.vue`、打开入口组件：RAW route 与“返回 RAW 开发”。

### Task 1: 定义可恢复的 RAW 开发数据与项目迁移

**Files:**
- Create: `src/core/raw/rawDevelopment.ts`
- Modify: `src/types/EditParams.ts`
- Modify: `src/core/project/projectFile.ts`
- Test: `test/smoke/raw-development.ts`

**Interfaces:**
- Produces `RawDevelopmentRef`, `RawDevelopedSource`, `normalizeRawDevelopment()` and `validatePreview()`.

- [ ] **Step 1: Write failing pure-contract tests**
  Assert v1 RAW refs require opaque source/manifest IDs, exact fingerprint and bounded embedded preview; legacy projects normalize to no RAW development; unknown manifest version becomes stale without dropping edit params.
- [ ] **Step 2: Run the contract test**
  Run: `npx esbuild test/smoke/raw-development.ts --bundle --platform=node --format=cjs --outfile=test/smoke/raw-development.cjs && node test/smoke/raw-development.cjs`
  Expected: FAIL because development types/normalizer do not exist.
- [ ] **Step 3: Implement versioned development types and project normalization**
  Add strict data validators. Limit preview dimensions/bytes, never serialize original image bytes or cache paths, and preserve unknown/invalid input as explicit stale state.
- [ ] **Step 4: Verify contract and existing project tests**
  Run focused contract command plus `npm run build:smoke:editor && node test/smoke/editor-store-regression.mjs`.
- [ ] **Step 5: Commit**
  `git commit -m "feat(raw): persist nondestructive development references"`

### Task 2: Add main-owned RAW locator and typed draft decode errors

**Files:**
- Create: `electron/rawLocator.ts`
- Modify: `electron/rawHighBitDepth.ts`
- Modify: `electron/main.ts`
- Modify: `electron/preload.ts`
- Modify: `src/env.d.ts`
- Test: `test/smoke/raw-locator.ts`

**Interfaces:**
- Consumes Task 1 `RawDevelopmentRef` fingerprint.
- Produces `resolveRawLocator(ref)`, `relocateRawSource(ref)` and typed `RawDevelopErrorCode`.

- [ ] **Step 1: Write failing locator/error tests**
  Assert exact fingerprint relocation succeeds, mismatch refuses, path-free errors distinguish missing worker/LibRaw/source/permission/cache/busy/cancel/corrupt tile, and no renderer request can provide a raw filesystem path without main authorization.
- [ ] **Step 2: Run locator tests**
  Run: `npx esbuild test/smoke/raw-locator.ts --bundle --platform=node --format=cjs --outfile=test/smoke/raw-locator.cjs && node test/smoke/raw-locator.cjs`
  Expected: FAIL because locator and typed errors are absent.
- [ ] **Step 3: Implement locator registry and error mapping**
  Main owns picker/recent/project reauthorization and SHA/metadata fingerprinting. Draft decode must return structured codes; map worker failures before IPC, with no path leak.
- [ ] **Step 4: Verify RAW and cache regressions**
  Run focused test, `npm run smoke:raw`, and `npm run typecheck`.
- [ ] **Step 5: Commit**
  `git commit -m "feat(raw): add safe source relocation and decode errors"`

### Task 3: Build the RAW development draft state and modal UI

**Files:**
- Create: `src/stores/rawDevelop.ts`
- Create: `src/components/RawDevelopDialog.vue`
- Modify: `src/i18n/locales/zh-CN.ts`
- Modify: `src/i18n/locales/en.ts`
- Test: `test/smoke/raw-develop-ui.ts`

**Interfaces:**
- Consumes Task 2 picker/locator/decode APIs.
- Produces `openDraft(locator)`, `confirmDraft()`, `cancelDraft()`, `retryDraft()`, `chooseCompatibilityPreview()`.

- [ ] **Step 1: Write failing UI/state tests**
  Assert opening RAW shows draft UI, cache consent only follows explicit high-bit-depth selection, cancel creates no committed entry, and each typed error has a retry/relocate/compatibility/cancel action.
- [ ] **Step 2: Run UI test**
  Run: `npx esbuild test/smoke/raw-develop-ui.ts --bundle --platform=node --format=esm --outfile=test/smoke/raw-develop-ui.mjs && node test/smoke/raw-develop-ui.mjs`
  Expected: FAIL because modal/draft APIs are absent.
- [ ] **Step 3: Implement same-renderer modal and draft-only state**
  Reuse existing quality/high-depth/cache controls. Do not expose WB/exposure/black-white controls. Draft decode is cancelable/debounced and success is not visible to the editor until confirm.
- [ ] **Step 4: Verify UI and typecheck**
  Run focused UI command, actual Electron UI harness, and `npm run typecheck`.
- [ ] **Step 5: Commit**
  `git commit -m "feat(raw): add draft development window"`

### Task 4: Atomically adopt/redevelop RAW without resetting editor state

**Files:**
- Modify: `src/stores/editor.ts`
- Modify: `src/components/EditorCanvas.vue`
- Modify: `src/core/render/ImageRenderer.ts`
- Test: `test/smoke/raw-redevelop.ts`

**Interfaces:**
- Consumes Task 3 confirmed `RawDevelopedSource`.
- Produces `adoptRawDevelopedSource(source)`, `returnToRawDevelopment()` and a renderer preflight result.

- [ ] **Step 1: Write failing atomic-adoption tests**
  Assert old RAW source stays rendered during new draft decode; renderer preflight failure/cancel preserves old source, params, layers and session undo entries; only successful adoption changes source identity.
- [ ] **Step 2: Run redevelopment test**
  Run: `npx esbuild test/smoke/raw-redevelop.ts --bundle --platform=node --format=cjs --outfile=test/smoke/raw-redevelop.cjs && node test/smoke/raw-redevelop.cjs`
  Expected: FAIL because adoption/preflight APIs do not exist.
- [ ] **Step 3: Implement pin/lease and atomic swap**
  Prevent LRU eviction of active/next sources during draft work. Renderer validates a bounded manifest/tile before store swap; release the old lease only after successful new renderer adoption.
- [ ] **Step 4: Verify renderer/context regressions**
  Run focused test, RAW renderer smoke, `npm run smoke:raw`, and `npm run typecheck`.
- [ ] **Step 5: Commit**
  `git commit -m "feat(raw): preserve editor state across redevelopment"`

### Task 5: Route every import entry and persist last preview safely

**Files:**
- Modify: `src/stores/editor.ts`
- Modify: `src/components/EditorCanvas.vue`
- Modify: opening/drag-drop/session/project entry modules identified by tests
- Modify: `src/core/project/projectFile.ts`
- Test: `test/smoke/raw-entry-routing.ts`
- Test: `test/smoke/raw-project-recovery.ts`

**Interfaces:**
- Consumes Tasks 1–4 APIs.
- Produces a unified `openSource(path, origin)` route.

- [ ] **Step 1: Write failing entry/recovery tests**
  Assert picker, drop, session and project RAW routes open the development window; JPEG/PNG/TIFF bypass it; purge/missing/unknown manifest leaves bounded last preview and relocate action; matching relocation restores, mismatched file refuses.
- [ ] **Step 2: Run entry/recovery tests**
  Run each bundled Node test and the focused Electron integration harness.
  Expected: FAIL because entry routing is not unified.
- [ ] **Step 3: Implement unified routing and recovery view**
  Ensure all RAW origins call draft workflow, non-RAW calls current loader, and project reopen never auto-decodes. Persist bounded preview only in project data, never in cache manifest.
- [ ] **Step 4: Verify regressions**
  Run `npm run smoke:raw`, editor regression, focused Electron UI test, and `npm run typecheck`.
- [ ] **Step 5: Commit**
  `git commit -m "feat(raw): route imports through development workflow"`

### Task 6: Document limits and validate release gates

**Files:**
- Modify: `README.md`
- Modify: `release-notes.md`
- Modify: `PROJECT-SUMMARY.md`
- Modify: `docs/daily/2026-10-24.md`
- Test: `test/smoke/raw-window-contract.mjs`

- [ ] **Step 1: Write failing end-to-end contract test**
  Assert RAW dialog/confirm/redevelop/recovery status and non-RAW bypass using public UI APIs.
- [ ] **Step 2: Implement documentation and compatibility matrix update**
  State non-destructive scope, preview limitation, cache/relocation policy and unsupported operation gates. Do not claim PS colour parity or release readiness.
- [ ] **Step 3: Verify and record**
  Run `npm run typecheck`, focused RAW tests, `node test/smoke/raw-bench.mjs`, and available smoke paths; record Basic assets/hardware gates truthfully.
- [ ] **Step 4: Commit**
  `git commit -m "docs(raw): document nondestructive development workflow"`

## Plan Self-Review

- **Spec coverage:** Tasks 1–5 cover durable refs, safe locator, draft UI, atomic redevelopment and every RAW/non-RAW entry. Task 6 documents limits and gates.
- **Step scan:** Each task starts with a targeted failing test, names the produced interface and ends with verification/commit.
- **Type consistency:** `RawDevelopmentRef` is defined once in Task 1; Task 2 resolves it; Task 3 drafts it; Task 4 adopts it; Task 5 persists/routes it.
- **Review Focus:** Each listed failure mode has direct coverage in Tasks 2–5.
- **Proportion:** The plan fixes data contracts and boundaries without prescribing implementation bodies or adding unsupported RAW controls.
