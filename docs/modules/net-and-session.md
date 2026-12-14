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
   - 滿員時 `claimSeat` 交易會順手把 `queue` 清成 `''`，使房間立刻移出公開佇列；取消時若房內僅剩自己且未開棋，會呼叫 `deleteRoom` 清除殘留文件。
4. **線上表情同步**：`RoomDoc.emote` 存 `{ id, by, at }`，不額外建子集合。
5. **Firebase TTL 與孤兒棋譜防護**：`FirestoreStore` 為房間與棋步寫入 `expiresAt` 備用，並在 `createRoom` 後呼叫 `purgeMoves` 清掉同四碼房號可能殘留的舊棋譜。
6. **開發試玩模式優先序**：`transport()` 優先檢查 `VITE_WALLGO_DEMO === '1'`，確保即使專案根目錄存在 `.env.local`，開發者仍可用 `VITE_WALLGO_DEMO=1` 強制走本機 localStorage 模擬多視窗測試而不汙染線上 Firestore。

## 注意事項（踩坑警示）

- **上線順序陷阱**：`firestore.rules` 寫死了房間欄位白名單（`queue`、`heartbeat`、`emote`）與棋步欄位白名單（`brk`）。**每次新增欄位都必須先在 Firebase 主控台發布新版 `firestore.rules`，再部署前端**，否則線上會直接收到 HTTP 403 `Missing or insufficient permissions.`。
- WebSocket `server/index.ts` 的 `isMove` 必須允許數值到 `NO_WALL`（`9999`）且檢查可選 `brk`，否則布子步會被擋掉。
