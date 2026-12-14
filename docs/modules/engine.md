# Engine 規則引擎（`src/engine/`）

## 職責

- 負責所有純規則運算：棋盤幾何、開局盤式定義、合法移動與蓋牆、破牆路徑、連通區域與計分勝負判定。
- **不負責** DOM、Canvas、網路同步、持久化或 AI 搜尋；所有函式皆為純 TypeScript / TypedArray 操作，供前端、Node WS 伺服器與 AI 共用。

## 對外介面（由 `src/engine/index.ts` 統一匯出）

- **型別（`types.ts`）**：`Move`（`{ from, to, wall, brk? }`）、`GameConfig`、`GameState`、`ScoreBreakdown`、`Component`
- **棋盤與常數（`board.ts`）**：`NO_WALL`、`CLASSIC`、`SQUARE`、`CIRCLE`、`DIR_N/E/S/W`、`geometry(size)`、`wallGeom`、`wallAtSide`、`cellOf` / `colOf` / `rowOf`
- **遊戲推進（`game.ts`）**：
  - `createGame`、`cloneState`、`draftingNow`、`wallsLeft`、`breaksLeft`、`hasBreak`
  - `reachable`、`breakableReach`、`legalWalls`、`legalMoves`、`hasLegalMove`、`isLegalMove`
  - `applyMove` / `undoMove`（就地變更並還原，供 AI 高速搜尋）、`withMove`（純函式回傳新狀態，供 UI／重播用）
  - `components`、`isTerminal`、`score`、`largestAreas`、`winners`、`moveKey`
- **盤式（`setups.ts`）**：`SETUPS`（預設第一項為 `2p-ii`）、`setupById(id)`、`WALL_BUDGET = 20`

## 依賴

- 依賴：無外部套件。
- 被依賴：`src/ai/`、`src/net/replay.ts`、`src/session/`、`src/ui/`、`server/`、`tests/engine.test.ts`。

## 關鍵設計

1. **棋種必須跟著棋子移動**：`GameState.kind`（`Int8Array`）與 `owner` 平行；`applyMove` 與 `undoMove` 必須同步搬移與還原 `kind`，絕不能從開局座標推算。
2. **圓形走斜角的兩條路徑**：圓形「走 1 格再左右轉 90°」，實作上四個方向各自檢查，先直後橫與先橫後直只要任一條不被牆或棋子擋住即可到達。
3. **`NO_WALL = 9999` 正整數慣例**：布子階段 `from === to` 且 `wall === NO_WALL`，刻意不用 `-1`，因為 `firestore.rules` 嚴格要求所有步法欄位為非負整數。
4. **II 三人局破牆（`breakBudget = 1`）**：
   - `breakableReach(state, from)` 只允許破掉**擋住該步路徑的那一道牆**（第一步牆或第二步牆），且棋子必須穿過該缺口到達落點。
   - 破完同一回合照常必須在落點蓋一道牆（`legalWalls(state, to, brk)` 允許在剛破開的同一條邊上重蓋）。
   - `Undo.brokenOwner` 記錄原蓋牆者，確保 `undoMove` 還原牆體時連牆的顏色歸屬一併復原。
5. **平手判定**：先比總領地分數，同分時比 `largestAreas(state)`（最大的單一獨佔區域），仍相同才回傳多位平手。

## 注意事項

- `game.ts` 內部的 `scratchFor(cellCount)` 共用 TypedArray 緩衝區（`stamp`、`dist`、`queue`、`comp`）以減少 GC；外部呼叫 `components()` 回傳的 `compOf` 已有 `.slice()` 副本，但內部函式彼此不可假設同時間可重入。
- 修改 `GameConfig` 時請保持新欄位（如 `breakBudget`）可選或有預設值，以免測試檔中手寫的沙盒 `GameConfig` 編譯失敗。
