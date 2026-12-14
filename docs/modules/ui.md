# UI 與互動呈現（`src/ui/`、`index.html`、`src/style.css`）

## 職責

- 負責畫面流程狀態機、Canvas 2D 棋盤／棋子／牆壁／粒子渲染、外觀客製化持久化、表情貼圖互動、音效合成與配對狀態提示。
- **不負責**任何規則合法性判定或 AI 決策，一律透過 `Session` 與 `engine` 公開查詢函式驅動顯示。

## 模組檔案

- `controller.ts`：單一入口控制器，管理 `Screen`（`'home' | 'setup' | 'lobby' | 'game'`）、指針互動、動畫迴圈、快速配對橋接與通知。
- `render.ts`：純 Canvas 繪製（棋盤外框／座標／凹槽、四種棋子造型、牆壁高亮、破牆虛線預覽、移動動畫、粒子爆裂、漂浮 `+N` 分數）。
- `layout.ts`：棋盤幾何計算與點擊命中（`computeLayout`、`cellAtPoint`、`wallAtPoint`）。
- `setup-cards.ts`：繪製兩組（II 與原版）附 7×7 迷你 SVG 縮圖的可折疊盤式選擇卡。
- `customize.ts`：4 套全站＋棋盤主題（`sakura` 和風櫻木為預設、`royal`、`wood`、`neon`）、4 套棋子造型（`crown`、`gem`、`wood`、`neon`）、8 款頭像，持久化於 `localStorage`（`wallgo.customize.v1`）。
- `emotes.ts`：8 款皇室戰爭風格漫畫貼圖與單機 AI 戰況反應池。
- `sound.ts`：純 Web Audio API 音效合成器，靜音狀態持久化於 `wallgo.muted`。
- `theme.ts`：四位玩家的棋子／領地色票定義（`PLAYER_THEMES`）。

## 關鍵設計

1. **排隊期間直接練電腦（Overwatch 風格）**：選「快速配對」送出後立刻在前景啟動 `LocalSession`（1 人 vs AI）並於棋盤上方掛 `#matchBar` 顯示計時；若瀏覽器分頁在背景且已授權桌面通知，配對成功時會同時觸發系統 `Notification`、分頁標題閃爍與雙音提示。
2. **主題系統與零閃爍載入**：`index.html` 預設掛上 `data-theme="sakura"`，並在 `Controller` 建構時立即執行 `applyThemeToDom(this.custom.theme)`；CSS 透過主題變數切換，Canvas 透過 `boardPaletteOf(themeId)` 同步更換配色。
3. **手機端待處理目標**：目前版面為桌機雙欄＋980px 以下單欄捲動，後續上架 Android 需針對手機直向優化成「單屏免捲動」與底部拇指操作區。

## 注意事項（排版與瀏覽器踩坑）

- **`ResizeObserver` 防迴圈**：`controller.ts` 使用 `scheduleResize()`（`requestAnimationFrame` 防抖）避免更改 `canvas.style.width/height` 時觸發瀏覽器 `ResizeObserver loop completed with undelivered notifications` 錯誤。
- **指揮列保底寬度**：`resize()` 設定 `#turnBanner` 與 `#matchBar` 的 `maxWidth` 時有 `Math.max(520, extent + 22)` 保底，且 `.board-wrap` 有 `min-height: 260px`，避免高度較緊時上方文字框縮太窄而換行把棋盤擠到重疊。
- **布子結束清高亮**：`syncDraftHighlight` 透過 `draftHighlightOn` 旗標偵測剛離開布子階段的瞬間並呼叫 `clearSelection()`，防止整盤空格的落點高亮殘留到行棋階段。
