# UI 與互動呈現（`src/ui/`、`index.html`、`src/style.css`）

## 職責

- 負責畫面流程狀態機、Canvas 2D 棋盤／棋子／牆壁／粒子渲染、外觀客製化與戰績持久化、表情貼圖互動、音效合成與配對狀態提示。
- **不負責**任何規則合法性判定或 AI 決策，一律透過 `Session` 與 `engine` 公開查詢函式驅動顯示。

## 模組檔案

- `controller.ts`：單一入口控制器，管理 `Screen`（`'home' | 'setup' | 'lobby' | 'game'`）、指針互動、動畫迴圈、快速配對橋接。
- `elements.ts`：`Elements` 介面與 `collectElements()`；啟動時一次查齊所有 DOM 元素，少一個就直接報錯。
- `widgets.ts`：不依賴棋局狀態的小元件（走法膠囊、棋子圖示、色點、座位標籤、棋子名稱）。
- `customize-panel.ts`：「造型」面板與靜音按鈕的畫面；狀態仍由 `Controller` 保管，選擇透過 `onPick` 回報。
- `match-alert.ts`：配對成功時分頁在背景就閃標題並發系統通知（`MatchAlert`）。
- `render.ts`：純 Canvas 繪製（棋盤外框／座標／凹槽、四種棋子造型、牆壁高亮、破牆虛線預覽、移動動畫、粒子爆裂、漂浮 `+N` 分數）。
- `layout.ts`：棋盤幾何計算與點擊命中（`computeLayout`、`cellAtPoint`、`wallAtPoint`）。
- `setup-cards.ts`：繪製兩組（II 與原版）附 7×7 迷你 SVG 縮圖的可折疊盤式選擇卡。
- `customize.ts`：4 套全站＋棋盤主題（`sakura` 和風櫻木為預設、`royal`、`wood`、`neon`）、4 套棋子造型（`crown`、`gem`、`wood`、`neon`）、8 款頭像，持久化於 `localStorage`（`wallgo.customize.v1`）。
- `emotes.ts`：8 款皇室戰爭風格漫畫貼圖與單機 AI 戰況反應池。
- `sound.ts`：純 Web Audio API 音效合成器，靜音狀態持久化於 `wallgo.muted`。
- `theme.ts`：四位玩家的棋子／領地色票定義（`PLAYER_THEMES`）。
- `stats.ts`：本機戰績（對局數、勝率、連勝、最高連勝），持久化於 `localStorage`（`wallgo.stats.v1`）。純函式（`classifyGame` / `recordGame` / `winRate` / `parseStats`）與讀寫分開，前者在 `tests/stats.test.ts` 直接測，不需要 DOM。

## 關鍵設計

1. **排隊期間直接練電腦（Overwatch 風格）**：選「快速配對」送出後立刻在前景啟動 `LocalSession`（1 人 vs AI）並於棋盤上方掛 `#matchBar` 顯示計時；若瀏覽器分頁在背景且已授權桌面通知，配對成功時會同時觸發系統 `Notification`、分頁標題閃爍與雙音提示。
2. **主題系統與零閃爍載入**：`index.html` 預設掛上 `data-theme="sakura"`，並在 `Controller` 建構時立即執行 `applyThemeToDom(this.custom.theme)`；CSS 透過主題變數切換，Canvas 透過 `boardPaletteOf(themeId)` 同步更換配色。
3. **手機直向在對局時鎖成一屏**：`body.playing`（由 `showScreen()` 切換）是這組版面的開關——只有進了棋盤才鎖，開始畫面內容比一屏長仍要能捲。媒體查詢拆成兩段：
   - `max-width: 720px`：**只看寬度**的瘦身（收起走法膠囊與裝飾字「WALL GO」、標題不換行、按鈕不斷詞）。視窗可能比手機還窄（分割檢視），這組規則在任何高度都要生效。
   - `max-width: 720px` **且** `min-height: 660px`：才鎖一屏（面板變底部操作區、比分橫排、`env(safe-area-inset-bottom)`）。660 是算出來的門檻，理由見 DECISIONS。
4. **哪些對局算進戰績**：由 `stats.ts` 的 `classifyGame()` 判定，不是由畫面決定。只記「恰好一個座位是我的」對局——同一台裝置多人輪流沒有單一的「我」。詳見 DECISIONS。

5. **PWA 與分享預覽**：`public/sw.js` 只在正式版註冊（`main.ts` 看 `import.meta.env.PROD`）。頁面先走網路、斷線才用快取；`assets/` 帶雜湊的檔案直接用快取；Firestore、Firebase SDK、WebSocket 一律不經手。`index.html` 的 `og:*` 讓 `?room=` 邀請連結貼到 LINE／Discord 時有預覽卡，`og:image` 必須是絕對網址。預覽圖與圖示由 `scripts/brand/render.ps1` 從 `card.html` 截圖產生。

## 注意事項（排版與瀏覽器踩坑）

- **`ResizeObserver` 防迴圈**：`controller.ts` 使用 `scheduleResize()`（`requestAnimationFrame` 防抖）避免更改 `canvas.style.width/height` 時觸發瀏覽器 `ResizeObserver loop completed with undelivered notifications` 錯誤。
- **指揮列保底寬度**：`resize()` 設定 `#turnBanner` 與 `#matchBar` 的 `maxWidth` 時有 `Math.max(520, extent + 22)` 保底，且 `.board-wrap` 有 `min-height: 260px`，避免高度較緊時上方文字框縮太窄而換行把棋盤擠到重疊。
- **鎖一屏時 `.board-wrap` 的 `min-height` 一定要歸零**：基礎樣式有 `min-height: 260px` 保底，在矮螢幕會把棋盤撐出容器，直接蓋住上面的戰況條與下面的比分。該區塊同時加了 `overflow: hidden` 當保險——萬一 `requestAnimationFrame` 被節流、畫布還沒跟上，裁切也好過蓋住別的元件。
- **`resize()` 在手機直向要連高度一起算**：窄螢幕原本只看寬度（因為那時是整頁捲動），鎖一屏之後只看寬度會長出比可用空間更高的盤。判斷條件是 `window.innerWidth <= 720 && body.playing`。
- **字體載入完成後要補排一次版**：網頁字體比首屏晚到，換上去會改變文字區高度、連帶改變棋盤可用高度。冷啟動後馬上進對局的話 `resize()` 會算在舊的字體度量上（實測棋盤 278 而非 335），所以建構時掛了 `document.fonts.ready` 再 `scheduleResize()` 一次。
- **戰績每局只能記一次**：記錄點掛在 `tickClock()` 裡設定 `clockEnd` 的那個分支——那個分支每局只會進來一次，正好。不要另外在 `refresh()` 裡記，`refresh()` 一局會跑很多次。
- **布子結束清高亮**：`syncDraftHighlight` 透過 `draftHighlightOn` 旗標偵測剛離開布子階段的瞬間並呼叫 `clearSelection()`，防止整盤空格的落點高亮殘留到行棋階段。

## 對局中的提示（2026-12-19）
- `#netNotice`、`#netStatus` 在開始畫面裡，對局時看不到。對局中的訊息（棋步沒送出去、房間已經被關閉、只有房主可以重新開局）顯示在棋盤上方的 `#gameNotice`，由 `renderNet()` 依 `view.notice` 顯示或收起。
- `#gameFillAi`（空位由電腦遞補）只在線上對局、我是房主、有空位時出現。座位設定區在開始畫面，對局中按不到，所以需要這顆。
