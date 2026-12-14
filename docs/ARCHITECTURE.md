# 圍牆棋 Wall Go II

## 這個專案在做什麼

網頁版領地圍地棋（取材自《魔鬼的計謀》第三季續作「牆壁圍棋 II」與原版第二季規則，純實作規則、不使用任何節目品牌素材）。支援單機人機對戰、同機多人輪流、私人邀請碼跨裝置連線、Firestore 公開快速配對（排隊期間先打電腦熱身）、表情貼圖互動、多主題外觀客製化與本機戰績統計。

目前整體完成度約 **85%**（核心規則、AI、連線、配對、桌機與手機直向介面、戰績皆已完成，並有 182 項自動化測試），剩下的是 **Capacitor 封裝上架 Android Google Play**（上架總進度追蹤不在這個 repo：它橫跨多個專案，且含未公開的時程與費用，放在另一個私有 repo 的 `docs/ANDROID_RELEASE_TRACKER.md`，本機同層的 `../side-projects/`）。

## 技術堆疊

- **語言與建置**：TypeScript 5、Vite 6、esbuild（打包伺服器）
- **畫面與音效**：原生 DOM + HTML5 Canvas 2D、純 Web Audio API 合成音效（零外部圖片或音檔相依）
- **測試**：Vitest（`tests/`，共 182 項單元與整合測試）
- **連線後端（二選一）**：
  1. **Firebase Firestore + 匿名驗證**（透過 `gstatic.com` 動態載入 SDK v13.4.0，搭配 `firestore.rules`，零伺服器部署於 GitHub Pages）
  2. **自架 WebSocket 伺服器**（`server/index.ts`、`server/rooms.ts`，權威式驗證）

## 模組地圖

| 模組 | 職責 | 文件 |
|---|---|---|
| `src/engine/` | 純函式規則引擎（盤面、五種盤式、方形／圓形／破牆走法、計分） | [docs/modules/engine.md](modules/engine.md) |
| `src/ai/` | 領地估算 BFS 與偏執式 Alpha-Beta 搜尋（三段難度） | [docs/modules/ai.md](modules/ai.md) |
| `src/net/`、`src/session/`、`server/`、`firestore.rules` | 連線協定、房間儲存（Firestore / Demo / Fake）、Session 抽象、快速配對與 WS 伺服器 | [docs/modules/net-and-session.md](modules/net-and-session.md) |
| `src/ui/`、`index.html`、`src/style.css` | 開始流程、Canvas 繪製、桌機與手機直向版面、主題／棋子造型／頭像客製化、表情貼圖、音效粒子與本機戰績 | [docs/modules/ui.md](modules/ui.md) |
| 設計決策 | 跨模組的取捨紀錄與原因 | [docs/DECISIONS.md](DECISIONS.md) |

## 資料流

1. **對局操作**：`Controller`（UI）不直接修改 `GameState`，而是呼叫 `Session.submit(move)`。
   - `LocalSession`：同步備份歷史並套用 `withMove`，若下一位是電腦則排程 `chooseMove`。
   - `CloudSession`：樂觀套用後透過 `RoomStore.appendMove` 以交易寫入 Firestore `rooms/{code}/moves/{i}`；各端由 `watchMoves` 取得完整棋譜並經 `replay()` 重播成唯一一致的 `GameState`。
   - `OnlineSession`：送出 `{ t: 'move', move }` 給 `RoomRegistry` / `Room` 驗證後廣播 `sync`。
2. **快速配對**：`Matchmaker` 查詢 `queue === setupId` 的公開房 → 搶座位或自建等待房＋心跳 → 滿員轉交 `CloudSession` 接手；排隊期間前端同時跑著一局 `LocalSession` 熱身。
3. **表情貼圖**：本機模式由 `Controller` 直接生成氣泡與 AI 反應；線上模式透過 `Session.sendEmote` 寫入房間文件 `emote` 欄位同步。
4. **戰績**：終局時 `Controller` 以 `classifyGame()` 判定這局算不算數（只記恰好一個座位是我的對局），再 `recordGame()` 寫回 `localStorage`。完全在本機，不經過任何網路。

## 如何跑起來

- **環境需求**：Node.js >= 20
- **安裝與開發**：
  ```bash
  npm install
  npm run dev          # 前端 http://localhost:5181 ＋ WS 伺服器 8787
  ```
- **純本地試玩連線／快速配對（跨分頁 localStorage，不碰線上資料庫）**：
  ```bash
  VITE_WALLGO_DEMO=1 npm run dev
  ```
- **型別檢查、建置與測試**：
  ```bash
  npm run typecheck
  npm run build        # 產出 dist/ 與 dist-server/index.mjs
  npm test             # 跑全部 182 項測試
  ```
- **雲端 Firestore 環境變數**（僅列名稱，值請勿寫入版控）：
  - `VITE_FIREBASE_API_KEY`、`VITE_FIREBASE_PROJECT_ID`、`VITE_FIREBASE_APP_ID`
  - 選填：`VITE_FIREBASE_AUTH_DOMAIN`、`VITE_FIREBASE_STORAGE_BUCKET`、`VITE_FIREBASE_SENDER_ID`、`VITE_FIREBASE_EMULATOR`
  - 自架 WS 模式：`VITE_WALLGO_WS`

## 目前狀態

- **已完成**：
  - II 兩種盤式（`2p-ii`、`3p-ii`）＋原版三種盤式（`2p4`、`3p2`、`4p2`），含方形／圓形走法、蛇行布子、三人局破牆、平手比最大單一領地。
  - 快速配對（`Matchmaker`）＋排隊時先跟電腦對練＋桌面通知／標題閃爍／雙音提示。
  - 皇室戰爭風格 8 款表情貼圖、4 主題（預設 **和風櫻木 `sakura`**）、4 棋子造型、8 頭像、Web Audio 音效與粒子特效。
  - 含 `queue` / `heartbeat` / `emote` 的 `firestore.rules` **已發布到 Firebase 主控台**（2026-12-14 線上實測快速配對可正常排隊建房）。
  - 手機直向對局「一屏免捲動」版面（含 `env(safe-area-inset-bottom)`），桌機版面不受影響。
  - 本機戰績統計（對局數、勝率、連勝、最高連勝；依對手難度分開記）。
- **待處理（接手重點）**：
  1. Capacitor Android 專案初始化（Haptics、前景服務背景排隊通知、`.aab` 打包與 Google Play 上架手續）。這是目前唯一剩下的開發項目。
  2. 上架本身卡在**使用者端**：Google Play 開發者帳號 US$25 與身分驗證尚未辦理，12 位封閉測試者也還沒招募（需連續 14 天保持加入狀態）。
  3. 回合倒數計時（防掛機）**經討論後暫不做**，理由見 DECISIONS。
- **已知限制**：
  - Firestore 版沒有權威伺服器，防作弊仰賴客戶端 `replay()` 擋下非法步並停止重播。
  - 螢幕高度不足 660px 時（例如 320×568 或橫向手機）對局版面會退回整頁捲動，不鎖一屏——硬塞的話棋盤只剩約 129px，一格 17px 點不準。
  - 戰績只存在這台裝置的 `localStorage`，換裝置或清快取就沒了，也不會跨裝置同步。
  - 純網頁在手機切去其他 App 時可能被系統暫停背景連線，跨 App 排隊喚醒需由 Capacitor 前景服務或 FCM 解決。
