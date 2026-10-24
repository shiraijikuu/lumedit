# High-Bit-Depth RAW Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an opt-in, recoverable 16-bit RAW working-source path that feeds float-capable preview and 16-bit export without an early 8-bit sRGB conversion.

**Architecture:** Keep the existing RGBA8 / embedded-preview pipeline operational as the compatibility path. A new `RawSource` manifest points to app-managed, derived (never original) linear-RGB tiles; the Electron main process owns cache lifecycle and serves bounded tile reads, while renderer and export worker consume the same source contract. GPU capability detection selects RGBA16F preview where safe; tile-by-tile CPU/export fallback and explicit user-visible degradation cover unsupported hardware.

**Tech Stack:** Electron 44 utility process and IPC, TypeScript, LibRaw `dcraw_emu`, Vue 3/Pinia, WebGL2 with `EXT_color_buffer_float`, OffscreenCanvas, existing 16-bit PNG encoder, Node filesystem APIs.

**Spec:** `docs/superpowers/specs/2026-10-23-raw-color-lens-design.md`

## Global Constraints

- Scope is only the B-route foundation: high-bit-depth RAW, float-capable render input, cache, preview, and export. Camera colour profiles and lens profiles are later plans.
- High-bit-depth RAW is opt-in and off by default. Until a user opts in, no large RAW cache is created.
- Never copy, modify, or retain the original RAW in the cache. Store only derived, application-owned data and make cleanup verifiable.
- Keep the existing 8-bit path selectable and functioning for non-RAW files, disabled feature state, unsupported GPUs, cache failures, and unsupported operations.
- The main process owns cache paths and authorization. Renderer code receives opaque IDs and bounded tile payloads, never arbitrary filesystem paths.
- Choose and document one named linear working RGB space, white point, tile pixel format, byte order, and cache-manifest version before writing decode code. Camera colour profiles are not part of this plan.
- Preview and export must consume the same `RawSource` and edit parameters; export must not silently re-extract the embedded JPEG after high-bit-depth mode is active.
- Define tested fallback behavior for missing `EXT_color_buffer_float`, insufficient FBO capacity, low disk space, cache corruption, cancellation, and context loss.
- Preserve existing Basic/AI boundaries: same core applies to both, AI is not uploaded. Do not alter package versions or installers in this planning-only task; implementation must perform the workspace-required version/release review before shipment.
- Preserve unrelated dirty-worktree changes. Do not install dependencies unless a later reviewed task explicitly requires one.

## Review Focus

- RAW with camera white balance already baked must not have white balance or a camera matrix applied twice; Task 4 fixture tests the declared decode contract.
- A cancellation or crash must remove partial derived tiles while retaining neither the source RAW nor a usable manifest; Task 3 tests cleanup.
- An unsupported float FBO must visibly choose the specified 8-bit fallback rather than silently claiming high-bit-depth output; Task 5 tests capability decisions.
- A high-bit-depth RAW export must use `RawSource` rather than its embedded JPEG; Task 6 instruments the source chosen by export.
- A tile boundary must not create seams in geometry/colour stages or export stitching; Task 5 tests overlap and full-frame equivalence.

---

## Proposed File Structure

| File | Responsibility |
|---|---|
| `src/core/raw/rawTypes.ts` | Versioned, renderer-safe types for working colour space, pixel format, tile identity, manifest, readiness and fallback reason. |
| `src/core/raw/rawManifest.ts` | Pure validation, tile-grid math, byte-length checks and serialization for manifests; no Electron imports. |
| `electron/rawCache.ts` | Main-process cache-root validation, quota/eviction, atomic manifest write, bounded tile read and cleanup. |
| `electron/rawNative/rawWorker.ts` | LibRaw neutral decode path; produces derived tiles and a manifest rather than a tone-mapped PNG for high-bit-depth jobs. |
| `electron/rawDecoder.ts` | Supervises worker, cancellation and atomic handoff to `rawCache`; returns a safe manifest summary and fast preview. |
| `electron/main.ts`, `electron/preload.ts`, `src/env.d.ts` | Whitelisted IPC APIs for feature preference, capability/cache state and bounded tile requests. |
| `src/core/render/rawInput.ts` | Converts validated linear tiles to the selected WebGL input texture format and owns tile upload/release. |
| `src/core/render/gpuCapabilities.ts` | One capability report for float textures/FBOs, texture limits and configured safety budget. |
| `src/core/render/ImageRenderer.ts`, `RenderStage.ts`, `texturePool.ts`, `gpuUtils.ts` | Selects RGBA16F or fallback, accepts a `RawSource`, schedules visible tiles and reports degradation. |
| `src/core/export/exportWorker.ts`, `src/core/export/exporter.ts` | Reuses `RawSource` for tiled high-bit-depth export and preserves explicit incompatibility decisions. |
| `src/stores/editor.ts`, `src/components/panels/RawPanel.vue`, locale files | Opt-in control, first-use cache setup, readiness/progress/fallback UI and cleanup entry points. |
| `test/smoke/raw-manifest.ts`, `raw-cache.ts`, `raw-capabilities.ts`, `raw-export.ts`, `raw-e2e.mjs` | Deterministic unit, IPC-contract and Electron end-to-end coverage. |

## Task 1: Freeze the RAW working-data contract

**Files:**
- Create: `src/core/raw/rawTypes.ts`
- Create: `src/core/raw/rawManifest.ts`
- Test: `test/smoke/raw-manifest.ts`
- Modify: `test/smoke/node-smoke.ts`

**Interfaces:**
- Produces: `RAW_MANIFEST_VERSION`, `RawWorkingSpace`, `RawTileDescriptor`, `RawSourceManifest`, `RawSourceState`, `validateRawManifest(input)` and `tileByteLength(tile)`.
- Consumes: no Electron or browser APIs; later main, renderer and export tasks use these types unchanged.

- [ ] **Step 1: Write failing manifest validation tests**

Test a valid two-tile manifest, rejected unknown version, invalid little-endian `rgb16le` byte length, out-of-grid tile coordinates, duplicate tile IDs and an attempted original-file path field.

- [ ] **Step 2: Run the manifest test to verify it fails**

Run: `npx esbuild test/smoke/raw-manifest.ts --bundle --platform=node --format=cjs --outfile=test/smoke/raw-manifest.cjs && node test/smoke/raw-manifest.cjs`

Expected: FAIL because the manifest module does not exist.

- [ ] **Step 3: Implement the pure versioned contract**

Define one explicit initial working space and one initial on-disk pixel representation. Use opaque cache entry and tile IDs only; a manifest must never serialize the original RAW path. Make validation reject unknown fields that grant path access, invalid dimensions, over-budget tile counts and arithmetic overflow.

- [ ] **Step 4: Run the manifest test to verify it passes**

Run: `npx esbuild test/smoke/raw-manifest.ts --bundle --platform=node --format=cjs --outfile=test/smoke/raw-manifest.cjs && node test/smoke/raw-manifest.cjs`

Expected: PASS with all manifest cases reported.

- [ ] **Step 5: Commit**

```bash
git add src/core/raw/rawTypes.ts src/core/raw/rawManifest.ts test/smoke/raw-manifest.ts test/smoke/node-smoke.ts
git commit -m "feat(raw): define high-bit-depth source manifest"
```

## Task 2: Add deterministic GPU capability and memory-budget decisions

**Files:**
- Create: `src/core/render/gpuCapabilities.ts`
- Modify: `src/core/render/gpuUtils.ts`
- Modify: `src/core/render/RenderStage.ts`
- Modify: `src/core/render/texturePool.ts`
- Test: `test/smoke/raw-capabilities.ts`
- Modify: `test/smoke/smoke.ts`

**Interfaces:**
- Consumes: `RawSourceState` from Task 1.
- Produces: `detectRenderCapabilities(gl)`, `chooseRawRenderMode(capabilities, imageSize, budget)` and `RawRenderMode = 'rgba16f' | 'tiled-rgba16f' | 'rgba8-fallback' | 'unavailable'`.

- [ ] **Step 1: Write failing capability-decision tests**

Use fake WebGL reports to assert: supported RGBA16F FBO selects float mode; missing extension selects labeled fallback; too-small `MAX_TEXTURE_SIZE` selects tiled mode; a failed allocation probe does not select float mode; all outcomes include a machine-readable reason.

- [ ] **Step 2: Run the capability tests to verify they fail**

Run: `npx esbuild test/smoke/raw-capabilities.ts --bundle --platform=node --format=cjs --outfile=test/smoke/raw-capabilities.cjs && node test/smoke/raw-capabilities.cjs`

Expected: FAIL because capability functions do not exist.

- [ ] **Step 3: Implement one shared capability report and format-safe pool accounting**

Probe texture/FBO support once per context, include max texture size and successful allocation budget, and make the `RenderContext` carry only the selected mode and reason. Do not infer high-bit-depth input support merely from existing intermediate RGBA16F targets.

> **Execution ruling (2026-10-23):** this worktree mirrors pre-existing, uncommitted `TexturePool` format-accounting changes from the user. Task 2 owns the pure capability contract only; the defensive check that rejects an owned texture released under a mismatched format is reassigned to Task 5, where RAW input first exercises format-specific ownership. This avoids staging unrelated user hunks while preserving the requirement before float RAW tiles are introduced.

- [ ] **Step 4: Run capability and existing render-memory tests**

Run: `npm run build:smoke && electron test/smoke/smoke-main.cjs`

Expected: new capability assertions pass and existing RGBA8/RGBA16F pool regression tests remain green.

- [ ] **Step 5: Commit**

```bash
git add src/core/render/gpuCapabilities.ts src/core/render/gpuUtils.ts src/core/render/RenderStage.ts src/core/render/texturePool.ts test/smoke/raw-capabilities.ts test/smoke/smoke.ts
git commit -m "feat(render): choose safe high-bit-depth render modes"
```

## Task 3: Build the main-process-derived RAW cache service

**Files:**
- Create: `electron/rawCache.ts`
- Modify: `electron/dataPaths.ts`
- Modify: `electron/main.ts`
- Test: `test/smoke/raw-cache.ts`
- Modify: `test/smoke/node-smoke.ts`

**Interfaces:**
- Consumes: Task 1 `RawSourceManifest` validation.
- Produces: `RawCacheService.createEntry()`, `writeTile()`, `commitManifest()`, `readTile(entryId, tileId)`, `cancelEntry()`, `purge()` and `enforceQuota()`.

- [ ] **Step 1: Write failing cache-service tests**

Test that a partial entry is invisible before atomic commit; cancellation removes partial files; quota eviction removes least-recently-used derived entries only; corrupt checksum rejects a tile; traversal-like entry/tile IDs are rejected; purge leaves no tiles or manifests.

- [ ] **Step 2: Run cache tests to verify they fail**

Run: `npx esbuild test/smoke/raw-cache.ts --bundle --platform=node --format=cjs --outfile=test/smoke/raw-cache.cjs && node test/smoke/raw-cache.cjs`

Expected: FAIL because the cache service does not exist.

- [ ] **Step 3: Implement cache lifecycle and first-use configuration**

Store entries under the selected LumEdit data/cache root only after a user enables high-bit-depth RAW. Write tile files into a unique staging directory, fsync/write the validated manifest atomically, and rename to a committed entry. Keep raw cache policy separate from install assets, expose usage/purge, reject network or removable roots unless the policy explicitly permits them, and never persist the source path in cache metadata.

- [ ] **Step 4: Run cache tests and data-root regressions**

Run: `npm run build:smoke:node && node test/smoke/node-smoke.cjs && npx esbuild test/smoke/raw-cache.ts --bundle --platform=node --format=cjs --outfile=test/smoke/raw-cache.cjs && node test/smoke/raw-cache.cjs`

Expected: PASS; existing data-directory migration tests still pass.

- [ ] **Step 5: Commit**

```bash
git add electron/rawCache.ts electron/dataPaths.ts electron/main.ts test/smoke/raw-cache.ts test/smoke/node-smoke.ts
git commit -m "feat(raw): add managed derived tile cache"
```

## Task 4: Change LibRaw decoding to produce a neutral high-bit-depth source

**Files:**
- Modify: `electron/rawNative/rawWorker.ts`
- Modify: `electron/rawNative/pngEncode.ts`
- Modify: `electron/rawDecoder.ts`
- Modify: `electron/main.ts`
- Modify: `electron/preload.ts`
- Modify: `src/env.d.ts`
- Test: `test/smoke/raw-e2e.mjs`
- Test: `test/fixtures/make-raw-fixture.mjs`

**Interfaces:**
- Consumes: Task 1 manifest format and Task 3 staging-cache writer.
- Produces: `decodeRawHighBitDepth(request)` result with fast preview plus an opaque, committed manifest summary; existing `decodeRawFull` remains available as the legacy path until Task 7 switches callers.

- [ ] **Step 1: Write failing RAW E2E contract tests**

Assert that an opt-in high-bit-depth decode returns a committed manifest with declared working space, black/white point and one-time white-balance/matrix ownership; assert it does not return a full-frame 8-bit PNG as the working source; assert cancellation leaves no entry.

- [ ] **Step 2: Run RAW E2E test to verify it fails**

Run: `node test/smoke/raw-e2e.mjs`

Expected: FAIL because the high-bit-depth IPC route and manifest are absent.

- [ ] **Step 3: Implement neutral LibRaw decode and bounded worker handoff**

Replace the high-bit-depth branch’s fixed ACES+sRGB LUT/PNG handoff with the declared neutral decode contract. Decide and document `dcraw_emu` white-balance options before coding; attach source metadata needed to prove white balance and camera matrix are each applied once. Worker writes only derived tiles through the main-owned staging contract or a dedicated worker directory that main atomically adopts; it must not transfer a whole sensor-sized buffer over IPC. Retain a small 8-bit fast preview strictly for immediate display.

- [ ] **Step 4: Run RAW E2E and legacy RAW tests**

Run: `npm run smoke:raw && node test/smoke/raw-e2e.mjs`

Expected: PASS; legacy fast/high decode remains available when opt-in is off.

- [ ] **Step 5: Commit**

```bash
git add electron/rawNative/rawWorker.ts electron/rawNative/pngEncode.ts electron/rawDecoder.ts electron/main.ts electron/preload.ts src/env.d.ts test/smoke/raw-e2e.mjs test/fixtures/make-raw-fixture.mjs
git commit -m "feat(raw): decode neutral high-bit-depth tiles"
```

## Task 5: Feed tiled high-bit-depth RAW into the renderer

**Files:**
- Create: `src/core/render/rawInput.ts`
- Modify: `src/core/render/ImageRenderer.ts`
- Modify: `src/core/render/renderPipeline.ts`
- Modify: `src/core/render/gpuUtils.ts`
- Modify: `src/core/image/detailSource.ts`
- Test: `test/smoke/raw-render.ts`
- Modify: `test/smoke/smoke.ts`

**Interfaces:**
- Consumes: Task 1 manifest, Task 2 `RawRenderMode`, Task 4 bounded IPC tile reader.
- Produces: `ImageRenderer.setRawSource(source)` and `RawInputController.requestViewport(viewport, scale)`; existing `setInputImage` remains the legacy/non-RAW API.

- [ ] **Step 1: Write failing renderer tests**

Use synthetic neighbouring tiles containing gradients and values above 1.0 to assert: tile stitching has no seam; RGBA16F upload preserves highlight values; geometry changes request the correct tiles; fallback mode displays the declared 8-bit preview and exposes its reason; input texture upload is not hard-coded to `RGBA8` for a float source.

- [ ] **Step 2: Run renderer tests to verify they fail**

Run: `npm run build:smoke && electron test/smoke/smoke-main.cjs`

Expected: FAIL on missing raw input/controller APIs.

- [ ] **Step 3: Implement tiled upload and float-aware pipeline input**

Create the controller that requests only needed tiles plus declared overlap, converts the cache’s defined 16-bit representation to GPU-uploadable data, and schedules texture lifetime through `TexturePool`. Keep a single compatibility `ImageBitmap` input path. Do not clamp linear values in input or lens/colour stages; final display conversion remains the only intentional display quantization.

- [ ] **Step 4: Run renderer, GLSL and context-loss regressions**

Run: `npm run build:smoke && electron test/smoke/smoke-main.cjs && npm run smoke:glsl && npm run smoke:raf-freeze`

Expected: PASS, including tile-seam, highlight-preservation, existing stage and context-recovery checks.

- [ ] **Step 5: Commit**

```bash
git add src/core/render/rawInput.ts src/core/render/ImageRenderer.ts src/core/render/renderPipeline.ts src/core/render/gpuUtils.ts src/core/image/detailSource.ts test/smoke/raw-render.ts test/smoke/smoke.ts
git commit -m "feat(render): render high-bit-depth raw tiles"
```

## Task 6: Make high-bit-depth export consume the same source

**Files:**
- Modify: `src/core/export/exportWorker.ts`
- Modify: `src/core/export/exporter.ts`
- Modify: `src/core/export/png16.ts`
- Modify: `src/core/image/imageLoader.ts`
- Test: `test/smoke/raw-export.ts`
- Modify: `test/smoke/raw-e2e.mjs`

**Interfaces:**
- Consumes: `RawSourceManifest`, tile reader and render-mode fallback semantics from Tasks 1–5.
- Produces: `ExportRequest.rawSource?: RawSourceRef` and a 16-bit export path that records whether it used high-bit-depth, CPU-tile fallback, or legacy 8-bit source.

- [ ] **Step 1: Write failing export-source tests**

Assert a high-bit-depth PNG16 export asks for source tiles and never calls the embedded-JPEG extractor; verify output dimensions, top-down byte order and values above 8-bit precision; verify an AI/native-pixel operation follows the documented incompatibility path rather than silently returning a misleading high-bit-depth result.

- [ ] **Step 2: Run export tests to verify they fail**

Run: `npx esbuild test/smoke/raw-export.ts --bundle --platform=node --format=cjs --outfile=test/smoke/raw-export.cjs && node test/smoke/raw-export.cjs`

Expected: FAIL because export has no raw-source input.

- [ ] **Step 3: Implement tiled preview/export parity**

Pass `RawSourceRef` through the store/export request. Render the same ordered stages from high-bit-depth tiles, using GPU float targets where supported and documented CPU tile fallback otherwise. Keep watermarks, native AI, and other currently 8-bit-only operations explicitly gated with a visible choice; never make them silently downgrade a requested PNG16 export.

- [ ] **Step 4: Run export and RAW regressions**

Run: `npm run smoke:raw && npm run build:smoke && electron test/smoke/smoke-main.cjs && npx esbuild test/smoke/raw-export.ts --bundle --platform=node --format=cjs --outfile=test/smoke/raw-export.cjs && node test/smoke/raw-export.cjs`

Expected: PASS; preview/export fixture comparison meets the documented numerical threshold.

- [ ] **Step 5: Commit**

```bash
git add src/core/export/exportWorker.ts src/core/export/exporter.ts src/core/export/png16.ts src/core/image/imageLoader.ts test/smoke/raw-export.ts test/smoke/raw-e2e.mjs
git commit -m "feat(export): preserve high-bit-depth raw source"
```

## Task 7: Add opt-in controls, cache operations and safe state migration

**Files:**
- Modify: `src/types/EditParams.ts`
- Modify: `src/stores/editor.ts`
- Modify: `src/components/panels/RawPanel.vue`
- Modify: `src/i18n/locales/zh-CN.ts`
- Modify: `src/i18n/locales/en.ts`
- Modify: `src/core/project/projectFile.ts`
- Test: `test/smoke/editor-store-regression.ts`
- Test: `test/smoke/cdp-raw-full.mjs`

**Interfaces:**
- Consumes: high-bit-depth readiness/cache status from Tasks 3–6.
- Produces: versioned `raw` edit/project group with opt-in state, cache policy and source status; old projects normalize to legacy mode.

- [ ] **Step 1: Write failing opt-in and migration tests**

Assert old projects open with high-bit-depth disabled; enabling first opens cache-location/quota confirmation before decode; denied/low-space/error states retain editable legacy preview; disabling stops new cache writes; purge reports reclaimed bytes.

- [ ] **Step 2: Run editor and CDP tests to verify they fail**

Run: `npm run build:smoke:editor && node test/smoke/editor-store-regression.mjs && node test/smoke/cdp-raw-full.mjs`

Expected: FAIL because no opt-in/cache policy state exists.

- [ ] **Step 3: Implement user-facing control and project migration**

Add the high-bit-depth control to RAW UI, show source quality/progress/fallback reason, provide cache location/limit/purge actions and never turn it on implicitly. Add a real project-format migration path for new raw-source references; unknown manifest/profile versions must fall back safely without losing original edit parameters.

- [ ] **Step 4: Run UI, project and RAW end-to-end tests**

Run: `npm run smoke:regressions && node test/smoke/cdp-raw-full.mjs && npm run smoke:raw`

Expected: PASS; legacy projects and disabled mode preserve previous behaviour.

- [ ] **Step 5: Commit**

```bash
git add src/types/EditParams.ts src/stores/editor.ts src/components/panels/RawPanel.vue src/i18n/locales/zh-CN.ts src/i18n/locales/en.ts src/core/project/projectFile.ts test/smoke/editor-store-regression.ts test/smoke/cdp-raw-full.mjs
git commit -m "feat(raw): add opt-in high-bit-depth workflow"
```

## Task 8: Establish performance gates and release readiness

**Files:**
- Create: `test/smoke/raw-bench.mjs`
- Modify: `test/smoke/bench.cjs`
- Modify: `README.md`
- Modify: `CHANGELOG.md`
- Modify: `release-notes.md`
- Modify: `PROJECT-SUMMARY.md`
- Modify: `docs/daily/YYYY-MM-DD.md`

**Interfaces:**
- Consumes: all prior task telemetry and fallback reasons.
- Produces: reproducible benchmark JSON and a documented supported/unsupported-operation matrix.

- [ ] **Step 1: Write failing benchmark-budget tests**

Define fixtures and budgets for first legacy preview, high-bit-depth ready time, slider P95 frame time, peak RAM/VRAM, cache I/O, PNG16 export duration and cache cleanup. Make the harness fail when required telemetry is absent rather than guessing success.

- [ ] **Step 2: Run benchmark harness to verify it fails**

Run: `node test/smoke/raw-bench.mjs`

Expected: FAIL until required measurements and explicit budget configuration are supplied for the selected test hardware tier.

- [ ] **Step 3: Implement measurements, compatibility matrix and release documentation**

Record actual measurements on named hardware tiers, document which AI/watermark/HDR operations run high-bit-depth, fall back, or block, then update release documents. Perform the global semantic-version/release review; if implementation is shipped, update both tier metadata, changelog, release assets and archive according to workspace policy.

- [ ] **Step 4: Run full verification matrix**

Run: `npm run typecheck && npm run smoke:matrix && npm run dist:check && node test/smoke/raw-bench.mjs`

Expected: all supported paths pass; unsupported capability/operation cases report explicit fallback or refusal.

- [ ] **Step 5: Commit**

```bash
git add test/smoke/raw-bench.mjs test/smoke/bench.cjs README.md CHANGELOG.md release-notes.md PROJECT-SUMMARY.md docs/daily
git commit -m "test(raw): gate high-bit-depth performance"
```

## Plan Self-Review

- **Spec coverage:** Tasks 1–7 cover the new high-bit-depth contract, safe cache, float input, tiled preview, export parity, opt-in UX and fallback semantics. Camera and lens profiles are intentionally deferred as specified.
- **Step scan:** Every task begins with a concrete failing test, names exact verification commands, produces a defined interface and ends at an independently reviewable boundary.
- **Type consistency:** `RawSourceManifest` originates in Task 1; main cache and decoder consume it in Tasks 3–4; renderer and exporter consume it in Tasks 5–6; UI persists only opaque references in Task 7.
- **Review focus:** White-balance ownership, partial-cache cleanup, float capability fallback, embedded-JPEG export regression and tile seams each map to a named task and test.
- **Proportion:** The plan defines contracts and test assertions but deliberately leaves shader bodies, cache encoding internals and UI styling to each task’s implementation cycle.
