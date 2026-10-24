# RAW Window Completion Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复 RAW 窗口真实入口的原子性、工程恢复和返回开发流程，并产出 Basic/AI 新测试包。

**Architecture:** 图片先在 editor 外准备，cache 与 renderer 完成无副作用预热后再同步提交。RAW 工程以有界预览和不透明 ref 恢复，不保存原路径；重新开发只替换 RAW source，不重新载入主图。

**Tech Stack:** Vue 3、Pinia、Electron IPC、TypeScript、WebGL2、LibRaw、electron-builder。

**Spec:** `docs/superpowers/specs/2026-10-25-raw-window-completion-fixes-design.md`

## Global Constraints

- Basic 语意版本保持 `0.6.0`，AI 保持 `0.6.5`；本地测试 build 分别递增为 27 / 28。
- 原 RAW 路径不进入 v3 工程或 renderer；原文件仍由主进程 locator 管理。
- 失败与取消不得关闭旧 bitmap、重置 params/layers/undo 或释放旧 active lease。
- 非 RAW 路由行为不变；AI 不上传，所有产物只留在 `E:\codex\lumedittest\release`。
- RAW 快取默认使用资料根目录下的 `raw\\raw-v1`；普通导入不弹位置选择，只允许用户在设置中主动更改。

## Review Focus

- 新图确认过程中任何异步边界失败，旧编辑状态必须逐字段不变；Task 1 覆盖。
- renderer context 丢失或 tile 损坏必须发生在 editor commit 前；Task 1 覆盖。
- 无原路径的 v3 RAW 工程必须能显示内嵌预览并进入恢复／重开发；Task 2 覆盖。
- 当前 RAW 返回开发后取消或失败不得丢编辑；Task 2 覆盖。
- 新 build 的源码、README、CHANGELOG、release notes、ASAR 与产物目录必须一致；Task 3 覆盖。

---

### Task 1: 真正原子的图片准备、renderer preflight 与提交

**Files:**
- Modify: `src/stores/editor.ts`
- Modify: `src/core/raw/rawAdoption.ts`
- Modify: `src/core/render/ImageRenderer.ts`
- Modify: `src/components/EditorCanvas.vue`
- Test: `test/smoke/editor-store-regression.ts`
- Test: `test/smoke/raw-redevelop.ts`

**Interfaces:**
- Produces `prepareImageObject(...)`, synchronous prepared-image commit, and registered bounded renderer preflight.
- Keeps `adoptRawDevelopedSource(source)` for re-development and adds an atomic new-image confirmation path.

- [ ] Add failing integration tests that run the real `confirmRawDraft` order and inject prepare/preflight/adopt failures; assert bitmap/path/params/layers/undo remain unchanged.
- [ ] Add a failing renderer test proving preflight does not mutate active renderer state.
- [ ] Split image preparation from commit and place prepared-image commit inside the coordinator's synchronous commit boundary.
- [ ] Add `ImageRenderer.preflightRawSource()` and register/unregister it from `EditorCanvas`.
- [ ] Run editor regression, RAW redevelopment, RAW contract, typecheck and production build.

### Task 2: RAW 工程恢复、返回 RAW 开发与入口闭环

**Files:**
- Modify: `src/core/project/projectFile.ts`
- Modify: `src/stores/editor.ts`
- Modify: `src/components/panels/RawPanel.vue`
- Modify: `src/App.vue`
- Modify: `src/i18n/locales/zh-CN.ts`
- Modify: `src/i18n/locales/en.ts`
- Test: `test/smoke/raw-project-recovery.ts`
- Test: `test/smoke/editor-store-regression.ts`

**Interfaces:**
- Produces a path-free RAW project source display name and `openCurrentRawDevelopment()` UI action.
- Consumes Task 1 staged commit and existing locator relocation.

- [ ] Add failing serialize→parse→real-store recovery tests for compatibility, ready manifest and stale preview.
- [ ] Add failing test for return-to-development cancel/failure preserving current editor state.
- [ ] Add a failing default-cache-path test proving the root follows `LumEditData` and does not invoke the custom-location picker during import.
- [ ] Preserve RAW source display name without native path; restore embedded preview before optional manifest adoption.
- [ ] Use `LumEditData\\raw` as the built-in cache root, add the RAW panel action, and explicitly await drag-read authorization.
- [ ] Run project, routing, recovery, editor, RAW contract and typecheck regressions.

### Task 3: 文档、版本与双档测试包

**Files:**
- Modify: `scripts/tier-meta.mjs`
- Modify: `vite.config.ts`
- Modify: `README.md`
- Modify: `CHANGELOG.md`
- Modify: `release-notes.md`
- Modify: `PROJECT-SUMMARY.md`
- Modify: `docs/daily/2026-10-25.md`
- Modify: `docs/RAW-DEVELOPMENT-WINDOW-PROPOSAL.md`

**Interfaces:**
- Produces Basic `0.6.0 build 27` and AI `0.6.5 build 28` local test packages.

- [ ] Reconcile all current-state documentation and add the build 27/28 changelog entry.
- [ ] Run typecheck, RAW focused suites, editor regression, production build and package integrity checks.
- [ ] Build complete Basic and AI `win-unpacked` trees; verify executable, ASAR, LibRaw and tier resources.
- [ ] Launch each unpacked executable with isolated user data and record the result; do not publish or upload.

## Self-Review

- Spec coverage: atomic import, renderer preflight, RAW project recovery, return-to-development, versions and packaging each have an owning task.
- Type consistency: Task 2 consumes Task 1's staged commit; no project path is reintroduced.
- Review focus: every high-risk async or persistence boundary has a named regression test.
- Proportion: three independently testable tasks; no camera-colour or unrelated refactor scope.
