# RAW 窗口完成後整合修復設計

日期：2026-10-25

## 意圖

修掉現有非破壞性 RAW 窗口在真實入口中的整合缺口，讓測試包真正符合既有方案：確認失敗不破壞舊編輯、RAW 工程可重開、主編輯器可返回 RAW 開發，並重新產出可辨識的新測試包。

## 已確認根因

- `confirmRawDraft()` 先呼叫會關閉舊 bitmap、換路徑並重置參數／undo 的 `loadImageObject()`，再做 RAW adoption；後段失敗無法回滾已關閉的 bitmap。
- coordinator 的 preflight 只讀一張 tile，真正 `ImageRenderer.setRawSource()` 在 store 提交後才執行。
- v3 RAW 工程把 `source` 設為 `null`，但 `openProjectFile()` 的恢復流程只在 `source.path` 存在時執行。
- `returnToRawDevelopment()` 沒有 UI 呼叫點；拖放授權未顯式等待。
- Task 4–6 與後續修復主要仍在未提交工作樹，README、CHANGELOG、總結的 build 與完成狀態互相衝突。

## 選擇的方案

1. 把圖片載入拆成「異步準備」與「同步提交」。準備階段產生新 bitmap、metadata 與 buffer，但不關閉或修改舊 editor 狀態。
2. `ImageRenderer` 增加不改 active source 的 bounded preflight；EditorCanvas 註冊 preflight bridge。只有圖片準備、cache lease、tile 與 renderer preflight 全部成功後，才在同一同步提交段換新圖片與 RAW source。
3. RAW 工程保存顯示名稱但不保存原路徑。重開時以 `rawDevelopment.lastPreview` 建立首屏；manifest 可用就恢復高位深，不可用則保持 compatibility/stale，供使用者返回 RAW 窗口重新定位。
4. RAW 面板提供「返回 RAW 開發」入口。重新開發沿用當前圖片，不走新圖載入，不重置 params、layers 或 undo。
5. RAW 快取預設跟隨 LumEdit 資料根目錄，落在軟體旁的 `LumEditData\\raw\\raw-v1`；安裝位置不可寫時沿用資料層的 userData 回退。一般 RAW 導入不彈快取位置視窗，直接進 RAW 調整界面；位置只在使用者主動修改設定時改變。
6. 新包使用相同語意版本、遞增 build：Basic `0.6.0 build 27`、AI `0.6.5 build 28`。只生成本地測試包，不發布、不上傳 AI。

## 非目標

- 不加入白平衡、曝光、相機色彩或鏡頭 profile。
- 不改變 JPEG／PNG／TIFF 直接開啟流程。
- 不把原 RAW 路徑或完整 RAW 寫入工程。

## 驗收

- 真實 `confirmRawDraft` 在 prepare、lease、tile、renderer preflight 或 adoption 失敗時，舊 bitmap/path、params、layers、undo 完全不變。
- RAW 工程序列化後可用內嵌預覽重開；有 manifest 時嘗試恢復高位深，失效時仍可看到預覽並返回 RAW 窗口重新定位。
- 主編輯器能觸發「返回 RAW 開發」，取消與失敗不改現有編輯。
- 拖放 RAW 等待讀取授權後才進 locator。
- 預設快取位於目前資料根下的 `raw\\raw-v1`，導入流程不要求選路徑，且仍可由使用者主動改位置。
- 文檔與版本來源一致；Basic/AI 新 `win-unpacked` 可啟動並包含修復。
