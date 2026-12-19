# 網路同步、Session 抽象與配對（`src/net/`、`src/session/`、`server/`、`firestore.rules`）

## 職責

- 以統一的 `Session` 介面隔離遊戲來源（本機 `LocalSession`、Firestore `CloudSession`、WebSocket `OnlineSession`），讓 UI 完全不用關心底層傳輸層。
- 透過 `Matchmaker` 在純 Firestore（或 Demo localStorage）環境完成公開快速配對，無需自架配對伺服器。

## 對外介面

- **`src/session/types.ts`**：`Session`、`SessionView`、`SeatInfo`、`BaseSession`、`lastMoveOf`
- **`src/session/connect.ts`**：`transport()`（`'demo' | 'cloud' | 'ws' | 'none'`）、`onlineAvailable()`、`matchmakingAvailable()`、`getRoomStore()`、`createOnlineSession(name, intent)`
- **`src/session/matchmaker.ts`**：`Matchmaker`（`start`、`cancel`、`consumeMatchedCode`、`snapshot`、`onChange`、`dispose`）
- **`src/net/roomstore.ts`**：`RoomStore` 介面與 `RoomDoc` / `SeatDoc` / `MoveDoc` / `EmoteDoc` 型別（`FirestoreStore`、`DemoStore`、測試用 `FakeStore` 共用）
- **`src/net/replay.ts`**：`replay(snapshot)` 逐手驗證並重建 `GameState`

## 依賴

- 依賴：`src/engine/`、`src/ai/`、`src/ui/theme.ts`（僅取 `PLAYER_THEMES` 玩家顏色名稱）
- 被依賴：`src/ui/controller.ts`

## 關鍵設計

1. **棋譜即狀態（Event Sourcing）**：`CloudSession` 與 `Room` 只傳「開局設定 `setupId` + 棋譜 `moves`」，客戶端以 `replay()` 重算盤面，遇到非法棋步立刻拋錯停止，不在 Firestore 規則語言裡重播整盤棋。
2. **共用 `RoomStore` 實例保持同一 Firebase 匿名 `uid`**：`Matchmaker` 與配對成功後接手的 `CloudSession` 必須透過 `getRoomStore()` 共用同一個 `FirestoreStore`（與匿名登入 `uid`），否則 `CloudSession` 進房會認不出自己已經搶到的座位。
3. **純 Firestore 快速配對（零複合索引）**：
   - 查詢僅用單欄位 `where('queue', '==', setupId)` + `limit(10)`，並在客戶端濾掉 `hostId === me`、`moveCount !== 0`、無空位或 `heartbeat` 超過 `45s` 的僵屍等待房。
   - 房主每 `15s` 更新 `heartbeat`；若兩人同時建房，每 `6s` 重查時房號字典序較大者（`candidate.code < myCode`）會主動刪除自己的空房並併入對方房間。
   - 滿員時 `claimSeat` 交易會順手把 `queue` 清成 `''`，使房間立刻移出公開佇列；離開配對時一律把位子還回去：房主取消且房間還沒湊滿、沒下過棋 → `deleteRoom`（裡面的房客收到房間消失會自動重排）；房客取消、或已配對成功還沒進場就反悔 → `releaseSeat`；房主直接消失（心跳超過 `staleMs`）→ 房客 `releaseSeat` 後重新 `findOrCreate`。
4. **線上表情同步**：`RoomDoc.emote` 存 `{ id, by, at }`，不額外建子集合。
5. **Firebase TTL 與孤兒棋譜防護**：`FirestoreStore` 為房間與棋步寫入 `expiresAt` 備用，並在 `createRoom` 後呼叫 `purgeMoves` 清掉同四碼房號可能殘留的舊棋譜。
6. **開發試玩模式優先序**：`transport()` 優先檢查 `VITE_WALLGO_DEMO === '1'`，確保即使專案根目錄存在 `.env.local`，開發者仍可用 `VITE_WALLGO_DEMO=1` 強制走本機 localStorage 模擬多視窗測試而不汙染線上 Firestore。

## 注意事項（踩坑警示）

- **上線順序陷阱**：`firestore.rules` 寫死了房間欄位白名單（`queue`、`heartbeat`、`emote`）與棋步欄位白名單（`brk`）。**每次新增欄位都必須先在 Firebase 主控台發布新版 `firestore.rules`，再部署前端**，否則線上會直接收到 HTTP 403 `Missing or insufficient permissions.`。
- WebSocket `server/index.ts` 的 `isMove` 必須允許數值到 `NO_WALL`（`9999`）且檢查可選 `brk`，否則布子步會被擋掉。

## 寫入失敗與離開房間（2026-12-19）
- **寫入失敗一定要收回樂觀更新**：`CloudSession.push()` 的 `appendMove` 丟例外（斷線、逾時）時清掉 `optimistic` 並設 `sendError`；不收回的話自己看到「已下、等對手」，對手沒收到，兩邊互等。電腦的棋由房主代送，失敗後 2 秒起跳、每次加倍、上限 30 秒自動重試。
- **`sendError` 與 `notice` 分開**：`notice` 每次重播棋譜都會重設；`sendError` 留到下一次寫入成功或資料庫推來新棋步。`view().notice` 是 `notice ?? sendError`。
- **`fatal`（房間不能用了）不會被洗掉**：房間被刪時棋譜也清空，緊接著的重播以前會把「房間已經被關閉」清掉。`view().closed` 讓介面改提示離開。
- **主動離開會讓座**：`dispose()` 先試 `deleteIfAbandoned()`（房主、沒人、沒下過棋 → 整間刪），否則 `releaseSeat`。關分頁、斷線不會走到這裡，座位照留，重新整理或再開連結就回原位。
- **房主隨時能把空位補成電腦**：`view().host` 為真時不受 `canConfigure`（只限開局前）限制；對局畫面的 `#gameFillAi` 就是做這件事。
- **`RoomStore.releaseSeat(code, clientId)`**：三個實作都有，必須不可分割。現有 `firestore.rules` 已允許非房主在 `setupId`、`moveCount` 不變時改 `seats`，所以不必改規則（已用模擬器加現有規則實測）。
- **`DemoStore.identity()`**：試玩模式每個分頁一個身分（sessionStorage）。共用 localStorage 的 `clientId` 會讓兩個分頁被當成同一個人，永遠配不到。
- **`FirestoreStore.ready()` 失敗不快取**：離線時載不到 SDK，之後網路回來要能重試，不必重新整理。
