# LumEdit 非破壞性 RAW 開發窗口方案

日期：2026-10-24（2026-10-25 完成整合修復）  
狀態：Task 1–6 與整合修復完成；本地測試包，未正式發布

## 目標

讓 RAW 檔案先進入類似 Adobe Camera Raw 的「RAW 開發窗口」，使用者確認後才進入 LumEdit 主編輯器；整個流程採非破壞性資料模型。JPEG、PNG、TIFF 等非 RAW 格式維持目前的直接開啟方式。

首階段的重點不是複製 Photoshop 全部相機調整功能，而是建立可恢復、可安全重開發、且不破壞既有編輯狀態的 RAW 工作流。

## 使用者流程

```text
RAW 開啟／拖放／最近檔／會話恢復／工程重開
  → RAW 開發窗口
  → 選擇兼容預覽，或手動開啟高位深 RAW
  → 確認
  → LumEdit 主編輯器
  → 可返回 RAW 開發窗口重新處理

JPEG／PNG／TIFF
  → 直接進入 LumEdit 主編輯器
```

高位深 RAW 是可選項，不會自動啟用。快取不需要事先選位置與填配額：預設跟隨 LumEdit 資料根，通常落在軟體旁的 `LumEditData\\raw\\raw-v1`；安裝位置不可寫時自動回退 userData。配額 8 GB、解碼預設高品質；只有使用者主動更改位置才彈選擇器。第一次解碼之前不寫任何東西。

## 非破壞性規則

- 原始 RAW 永遠是事實來源，不改寫原檔。
- 工程只保存來源指紋、開發設定、派生快取識別與受限的小型預覽，不嵌入完整 RAW 或完整解析度影像。
- 原檔移動後，必須由使用者重新選取；只有 SHA-256 與檔案大小完全一致才可重新連結。
- 快取是可清除的派生資料。快取被清理或原檔遺失時，工程保留小型預覽並顯示重新定位操作，不靜默改用 JPEG。
- 當前會話中重新開發 RAW 時，主編輯器的圖片、調整參數、圖層與 undo 歷史會保留到新來源成功預熱並確認替換為止。
- 跨程式重啟保存工程參數與來源狀態，但不承諾持久化 undo 歷史。

## 首階段實際提供的控制

| 控制 | 行為 |
| --- | --- |
| 預覽品質 | 在既有快速／高品質解碼能力間選擇。 |
| 高位深 RAW | 使用者明確啟用後才要求快取與高位深解碼。 |
| 快取 | 預設就緒，顯示位置、容量與錯誤；只有使用者主動「更改位置」時才彈原生選擇器並簽發一次性 token。 |
| 錯誤恢復 | 提供重試、重新定位原檔、使用兼容預覽或取消。 |

以下功能不在首階段宣稱範圍內：相機白平衡、曝光、黑白點、御三家色彩模擬、完整鏡頭校正、Photoshop／Sony Imaging Edge 同等的相機 profiles。這些需要獨立的解碼與色彩科學合約，不能以 UI 先行假裝可用。

## 已完成的基礎

1. 高位深 RAW 基礎能力：來源 manifest、受配額管理的派生快取、LibRaw 解碼、WebGL 高位深渲染能力探測與回退、匯出來源保留及基礎效能測試。
2. 工程資料合約：版本化 RAW 開發參照、精確來源指紋、受限嵌入式小預覽驗證與舊工程相容處理。
3. 主程式定位器：原始檔案路徑僅留在 Electron 主程式；renderer 只接觸不透明 locator 與脫敏錯誤碼。
4. 草稿窗口骨架：同 renderer 的 RAW 草稿狀態、窗口 UI、品質／高位深／快取控制、取消與重試；草稿操作不直接寫入主編輯器。此項已於 Task 5 掛載到 `App.vue`，六個入口都會開啟它。

以上四項只代表元件與資料契約存在，不代表使用者可在應用內使用。開發窗口已掛載到 `App.vue`，應用內可觸及；2026-10-24 23:31 / 23:35 與 2026-10-25 00:37 / 00:41 兩批測試包都已含本方案全部功能，但都只落在本工作樹的 `release/`，未發布、未上傳。

## 任務狀態

1. 兼容預覽確認（Task 3，已完成）：未啟用高位深時也可導入，但確認前必須取得符合尺寸與位元組限制的小型預覽，避免工程在重開後被標記為失效。
2. 原子採用與快取保護（Task 4，已完成）：新 RAW 的 renderer 預熱與快取 lease 成功後才替換主編輯器，失敗或取消時完整保留舊來源與編輯狀態。
3. 統一入口（Task 5，已完成）：檔案選擇、拖放、最近檔、會話恢復、工程重開與批次切換六個入口都走同一條 `openSource` 路由；非 RAW 明確繞過。開發窗口已掛載，應用內可觸及。
4. 工程恢復（Task 5，已完成首屏閉環）：工程保存顯示名稱但不保存原始路徑；重開先載入受限預覽，manifest 可用時恢復高位深，失效時可從 RAW 面板返回草稿並重新定位。
5. 測試包（已完成）：2026-10-25 重新建置 Basic `0.6.0 build 27` / AI `0.6.5 build 28`，落在本工作樹 `release/`，未發布、未上傳 AI。

## Task 4 完成情況

先前的草稿有三項 P1，已全部修掉，草稿是被替換而非續寫：

1. `cancel()` 不檢查 `inFlight`，可在 `adopt()` 的 await 期間並發執行 → 改為 `generation` 加 `activeRun` 的序號狀態機，被取消的執行不可能清掉接替它的那次的標記。
2. `cancel()` 會把 `activeSource` 置空 → 拆成兩個語義：`cancelPending()` 只中止進行中的採用、不動已生效來源；`release()` 才在離開 RAW 開發時釋放來源與 lease。
3. 協調器完全不觸碰 editor，失敗路徑不變沒有機制保證 → 已接入 `src/stores/editor.ts`，並在真實 store 上斷言參數、圖層、undo 三者不變。

關鍵設計：新圖片先在 editor 外異步準備，cache lease、tile 與 `ImageRenderer.preflightRawSource()` 都是無副作用預熱；全部成功後才在同步提交邊界換 bitmap 與 RAW source。取消只能在提交前生效，所以「取消不丟舊來源」是結構性保證，不是回滾路徑。

快取 lease 用引用計數的 pin 實作。`evict()` 跳過被 pin 的條目，裝不下時 fail closed 回 `RAW_CACHE_CAPACITY`，不會驅逐正在編輯的來源。renderer 關閉或崩潰時主程式清空全部 lease，避免配額被無人持有的 pin 卡死。

已知邊界：

1. 預熱會讀取樣本 tile 並建立一個有界 renderer viewport，不是整圖逐 tile 完整性校驗；其它 tile 若之後損壞，仍可能在瀏覽該區域時回退。
2. 快取接近滿時重新開發會 fail closed，因為舊來源被 pin 住無法驅逐。Task 5 必須把它呈現為可恢復錯誤並提供清理入口。
3. IPC 往返（`rawCache:pin` 到 `RawCacheService.pinEntry`）只有服務層與型別層覆蓋，未做端到端。

## Task 5 完成情況

六個入口（檔案選擇、拖放、最近檔、會話恢復、工程重開、批次切換）全部收斂到同一條 `openSource` 路由，判定邏輯是純函式，可離線測試。開發窗口已掛載到 `App.vue`，應用內終於可觸及。

關鍵取捨：

1. 確認後載入首屏時不能關快取。`loadImageObject` 新增 `keepRawDevelopment`，否則緊接的採用預熱會讀到已停用的快取。
2. 目標圖自帶的參數（會話條目）隨開啟請求一起傳遞，等草稿窗口確認後才恢復，取消不會把上一張的參數串進來。
3. 工程重開不自動解碼。快取若仍在同一會話內有效，就用保存的 manifest 直接恢復高位深來源；否則載入內嵌預覽並恢復開發參照，由使用者按需重新開發。
4. MCP 的 `image.open` 是唯一例外：自動化通道不能卡在需要點確認的窗口上，它按內嵌預覽直接開啟並回傳 `rawDraftBypassed`。

已知邊界：

1. 工程重開遇到 stale 或缺失 manifest 時只提示需要重新開發，沒有把使用者直接帶進重新定位流程。草稿窗口已有 relocate 動作，但 recover 狀態沒有可信 locator 可以作為起點。
2. 高位深恢復原本要求快取授權仍在同一會話內有效，因為授權需要原生選擇器簽發的 token，而該 token 刻意不持久化。2026-10-24 快取改為預設就緒後，這條限制只剩「使用者主動改過位置」的情況才成立。
3. Basic 與 AI 打包版都已用真實 Sony ARW 完成 Electron UI 測試；尚未覆蓋所有相機廠牌與 GPU。

## Task 6 完成情況

新增 `test/smoke/raw-window-contract.ts`，把入口路由、草稿窗口與採用協調器放進同一個行程串起來跑，六組涵蓋：非 RAW 完全繞過、RAW 開啟窗口並產出有界兼容候選、確認後採用且 params / layers / undo 逐項相等、高位深草稿產出 ready 候選並乾淨採用（lease 順序 pin → preflight → adopt）、取消後狀態不變、失敗草稿可恢復且永不進入採用。

這個測試抓到一個真實產品缺陷，值得單獨記下來。`src/stores/rawDevelop.ts` 的 `rebuildRef()` 從來沒把 `compatibilityPreview` 寫進 `ref.lastPreview`，於是高位深解碼後的 ready 參照在採用時會被 `normalizeRawDevelopment` 判成 stale。也就是說 Task 3 交給 Task 4 的候選，本來根本過不了 Task 4 的可恢復來源校驗；工程存檔後重開只會剩下一個「需要重新開發」的空殼。兩邊各自的單元測試都看不見：Task 3 只斷言候選的 `cacheEntryId`，從不正規化它；Task 4 的 fixture 是手寫的，`lastPreview` 一開始就齊全。只有把 Task 3 真正產出的物件丟進 Task 4 真正執行的校驗，才會暴露。修法是在 `rebuildRef()` 裡讓有界預覽跟著參照一起走。

文件同步：README 新增「非破壞性 RAW 開發窗口」一節，並改寫匯入說明、技術棧表、快速開始、兩張管線圖與兩條 FAQ 的中英文；`release-notes.md` 補上行為變更區塊；`PROJECT-SUMMARY.md` 記錄 Task 6 與已知問題。

行為變更要如實記住：開啟 RAW 不再自動在背景下解拜耳全解析度。確認路徑用 `keepRawDevelopment: true` 載入首屏，該分支按設計跳過 `upgradeRawToFull`，否則會跟緊接的採用預熱搶同一份快取。結果是 RAW 面板那個「開啟 RAW 時自動載入原片」開關對開啟路徑不再生效，全解析度改由窗口裡的高位深開關決定；RAW 面板與幾何面板的手動「載入原片」按鈕仍然可用。

驗證：`smoke:raw-contract`、`raw-develop-ui` 回歸、`smoke:raw-redevelop`、`smoke:raw`、`smoke:raw-cache` 21 項、`smoke:raw-routing`、`smoke:raw-recovery`、editor 回歸 4 項、`typecheck` 全部通過。`node test/smoke/raw-bench.mjs` 仍是 `RAW_BENCH_BLOCKED`，缺具名硬體、預算與真實遙測，與本輪無關。報告見 `.superpowers/sdd/2026-10-24-nondestructive-raw-window/task-6-report.md`。

## 2026-10-25 完成後修復

Task 1–6 全部完成、測試也全部通過之後，使用者拿真實照片一試，高位深仍然進不去，回報的是「載入失敗」的對話框。追下去是兩個獨立的缺陷，而且第二個是被第一個遮住的。

### 一、LibRaw 打不開含非 ASCII 的路徑

隨包的 `dcraw_emu.exe` 用本機 ANSI 代碼頁 `fopen` 輸入路徑，路徑裡只要有一個中文字元就打不開：

```text
Cannot open E:\图片\7.7\raw\_DSC0426.ARW: Input/output error   （退出碼 2）
```

上層只拿到非零退出碼，映射成 `RAW_UNSUPPORTED`，介面就顯示載入失敗。使用者這次的照片正好在 `E:/图片/` 底下。

排除過的兩條路，都是實測而非推論：8.3 短路徑在多數磁碟區已關閉 8dot3name，`GetShortPathName` 原樣回傳長檔名；`dcraw_emu` 也不接受 stdin 輸入，傳 `-` 直接報 `Unknown option`。

最後給解碼器一條純 ASCII 的等價路徑，兩層依序回退，都不改原檔、不留長期殘留：

| 情況 | 做法 | 成本 |
| --- | --- | --- |
| 路徑本身就是 ASCII | 原樣直傳，行為不變 | 無 |
| 目錄含非 ASCII、檔名是 ASCII | 把子行程工作目錄切到來源目錄，只傳檔名 | 零拷貝，不產生任何檔案 |
| 檔名也含非 ASCII | 在純 ASCII 臨時根目錄下建硬連結，跨磁碟區才退化成複製臨時副本 | 同卷零拷貝，跨卷複製一次 |

第二條之所以成立，是因為 ANSI 打開的是相對檔名，而工作目錄由 `CreateProcess` 以 Unicode 傳遞，所以目錄名含中文不影響。這是使用者這次的情況。

實作放在 `electron/rawNative/ansiSourcePath.ts`，導出 `resolveDecodeSource(rawPath, fallbackCwd)`，回傳 `{ argument, cwd, relative, staged, dispose() }`。臨時根目錄按 `os.tmpdir`、`C:\Temp`、`C:\ProgramData`、`C:\Windows\Temp` 順序嘗試，只接受純 ASCII 且 `mkdtemp` 成功者。`C:\Windows\Temp` 排在最後，因為它對一般使用者可寫但不可列舉，`readdir` 會報 EPERM。`neutralDecode.ts` 改用解析後的工作目錄與引數，並在關閉輸出 fd 的 `finally` 裡 `dispose()`；解析刻意放在 `openSync(ppm)` 之後，確保前面拋錯時不會留下暫存副本。

### 二、24MP 高位深草稿撞上 120 秒看門狗

路徑打通後，第一次真的把 24MP 跑到底，結果是逾時。分段測量顯示 `dcraw_emu -q 3` 解 7028×4688 只要 5 秒，其餘全部耗在 `RawCacheService.writeTile`：每寫一個分塊都呼叫 `reserveCapacity`，裡面用 `directoryBytes(staging)` 全量走訪暫存目錄；`evict` 還會走訪所有已提交條目並逐條計算大小。532 個分塊因此是平方級成本。

量化後才敢動手：新增 `test/bench/bench-cache-write.ts`，532 塊實測 87 秒，每 50 塊耗時從 1.2 秒線性爬到 13.3 秒。

改法是在 `RawCacheService` 裡維護 `stagingBytes` 與 `committedBytes` 兩個記憶體計數器：寫塊只做整數加法；`evict` 先用計數器判斷能否提前返回，只有真的超配額才全量掃描，掃完把實測總和寫回計數器自我校準；`commitManifest` 與 `cancelEntry` 各重算一次 staging，寫入失敗路徑也重算，保證計數器始終是上界；`configure` 首次初始化時讀一次磁碟，`purge` 歸零。安全語義沒有放寬：真正刪除任何條目之前仍然全量掃描。

結果 87 秒降到 2.7 秒，每 50 塊恆定 250 毫秒。真實鏈路 16.9 秒解完，`status: ready`，532 塊全部採用。

### 順帶修掉的兩處

1. 兼容預覽的 PNG 是無損的，1024 長邊一旦超過 1 MiB 就直接放棄。改成 1024、768、512 逐級縮小重試。
2. `src/stores/rawDevelop.ts` 有三處把 Vue 響應式代理直接塞進跨行程結構（`rebuildRef`、`plainRef`、`compatibilityCandidate`），報 `An object could not be cloned`。改成淺拷貝成普通物件。

### 驗證

- 新增 `test/smoke/raw-ansi-path.ts`：直傳、相對檔名、暫存三條分支各一組，加上暫存目錄清理與重複 `dispose()` 安全性。
- `test/smoke/raw-neutral-libraw.mjs` 擴充成三組：ASCII 基線、中文目錄加 ASCII 檔名、中文目錄加中文檔名，三組逐塊比對像素 sha256 完全一致。
- 新增 `test/bench/bench-cache-write.ts`，就是它量化出 87 秒那個數字。
- `smoke:raw`（含 `raw-e2e`）、`smoke:raw-cache` 21 項、`smoke:raw-cache-setup`、`smoke:raw-redevelop`、`smoke:raw-routing`、`smoke:raw-recovery`、`smoke:raw-contract`、`typecheck` 全部通過。
- 實機：開發態以 CDP 在中文路徑 24MP ARW 上跑完整流程，16.9 秒到 `ready`，走真實確認按鈕採用後 `rawSource` 含 532 塊，頁面無「載入失敗」。打包後的基礎檔免安裝版重跑同一組，17.3 秒到 `ready`。

### 這輪學到的

1. Windows 上「可寫」和「可列舉」是兩件事。驗證清理不能靠掃目錄，要直接驗證回傳的路徑本身。
2. 排查順序會掩蓋問題。之前所有失敗都停在路徑那一步，完全看不出後面壓著一個平方級成本；把路徑打通，效能問題立刻浮出來。
3. 安全敏感的模組裡做效能優化要保守：計數器只用來做快速判斷與提前返回，真正刪資料前仍然全量掃描並自我校準。

### 仍然留著的邊界

1. 快取類失敗在介面上仍不區分原因，主程式 `rawCache` 的 `request` 包裝會把所有異常壓成 `RAW_CACHE_UNAVAILABLE` / `RAW_CACHE_CAPACITY` 這幾個籠統代碼。本輪加了一條只寫主程式主控台的原始錯誤日誌（路徑仍不外傳），介面側的區分還沒做。
2. `inspectRawCacheVolume` 靠 PowerShell 查磁碟機類型，查不到就回傳 `unknown` 並拒絕啟用快取。這是安全上的 fail closed，但 PowerShell 呼叫失敗時會表現成「快取不可用」，是待改進的健壯性邊界。

## 已知風險與處理

| 風險 | 處理方式 |
| --- | --- |
| 使用者取消重新開發卻失去正在編輯的圖 | 以草稿與原子採用隔離；舊來源 lease 直到新來源確認後才釋放。 |
| 快取佔滿磁碟或被清理 | 快取配額、預設位置、可恢復錯誤、工程保留小預覽。 |
| 原檔移動或被換成不同檔案 | 重新選取後使用 SHA-256＋大小精確驗證，不接受相同檔名替換。 |
| 錯誤資訊洩漏本機路徑 | 主程式將錯誤轉為結構化、無路徑的錯誤碼。 |
| 高位深不適用於所有硬體 | 先探測 renderer 能力，必要時回退兼容預覽；不把高位深當預設。 |
| 舊測試包出現 `RAW_DECODE_UNAVAILABLE` | 已於 2026-10-25 定位實機根因：`dcraw_emu` 走 ANSI 代碼頁，非 ASCII 路徑必然打不開，上層才映射成 `RAW_UNSUPPORTED`。已加 ASCII 等價路徑回退，並在打包版上實測通過。 |
| 使用者把照片放在中文或其它非 ASCII 目錄 | 解碼器一律拿到純 ASCII 等價路徑（切工作目錄傳相對檔名，或暫存硬連結）。三組路徑的像素逐塊一致有測試守著。 |
| 高像素機型（24MP 以上）高位深逾時 | 快取記帳改為記憶體計數器，532 塊從 87 秒降到 2.7 秒；120 秒看門狗保留，逾時仍回可重試的錯誤。 |

## 驗收條件

- RAW 的所有入口都會先開發窗口；JPEG、PNG、TIFF 不會開啟該窗口。
- 不啟用高位深時，可以透過有效兼容預覽確認導入，不建立高位深快取。
- 啟用高位深後，快取預設就緒即可解碼，不必先選位置或填配額；只有主動更改位置時才需要明確授權。取消不會改動主編輯器。
- 照片位於中文或其它非 ASCII 目錄時，高位深解碼結果必須與 ASCII 目錄下逐塊一致。
- 24MP 級照片的高位深草稿必須在 120 秒看門狗之內完成，不得靠逾時收場。
- 草稿失敗、取消、缺少 LibRaw、快取錯誤、原檔遺失時，舊主編輯狀態仍可使用，並有對應恢復操作。
- 工程不含原始路徑、完整 RAW 或完整解析度圖片；重新定位只接受精確指紋吻合的來源。
- 實機測試包通過 RAW 開啟、兼容預覽、高位深、取消、重新開發、工程重開、快取清理與原檔遺失測試。

## 發布界線

本方案目前只在 `E:\codex\lumedittest` 的隔離測試工作區開發。隔離樹內 Basic 為 `0.6.0 build 27`、AI 為 `0.6.5 build 28`；未發布、未上傳 AI。

版本口徑：主樹未由本輪覆蓋；隔離樹已推進到 Basic build 27 / AI build 28。用戶指定語意版本固定為 0.6.0 / 0.6.5，只遞增 build。

現有測試包（2026-10-25 01:23 / 01:26 重新建置，含本方案全部功能與整合修復）：

- `release/basic/LumEdit-0.6.0-setup.exe`（794MB）、`release/ai/LumEdit-0.6.5-setup.exe`（2.1GB，NSISBI），各帶 blockmap 與 `latest.yml`。
- 免安裝版在 `release/build/basic/win-unpacked/LumEdit.exe` 與 `release/build/ai/win-unpacked/LumEdit.exe`。
- 兩檔皆未簽名，Windows 會提示 SmartScreen。未發布、未上傳，`E:/lumedit-dist` 裡 10-23 的正式包一個字節未動。
- 核驗：`check-asar` 對 basic 檔通過（2351 條目，6 個隨包模型 sha256 / 許可證 / redistribution 全 allowed）；兩檔 asar 都搜得到 Task 1–6 的特徵字串，以及本輪的 `no ANSI-safe temporary directory`、`lumraw-` 暫存前綴、快取位元組計數器與 `[raw cache]` 主程式日誌。
- 實機：Basic 與 AI 免安裝版都以隔離 user-data 啟動，使用 `E:\圖片\10.2\raw\_ELY0142.ARW` 驗證窗口不透明、兼容確認、返回取消保持狀態、高位深 ready 與 532 tiles 採用；測試資料與快取已清理。

舊的 `release/win-unpacked`（15:47 生成，app.asar 15:45）早於本方案第一筆提交 `cddf103`（21:25），不含任何本方案功能，已於 2026-10-25 刪除。

正式發布仍需完成硬體分層測試、完整打包資產與所有驗收項目。
