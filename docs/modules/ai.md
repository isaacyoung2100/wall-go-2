# AI 電腦對手（`src/ai/`）

## 職責

- 提供單機對電腦、雲端房主代跑電腦座位、WS 伺服器電腦座位與平衡性驗證腳本共用的決策模組。
- **不負責**排程延遲（由 `LocalSession`、`CloudSession`、`Room` 各自的計時器控制）或 UI 顯示。

## 對外介面（由 `src/ai/index.ts` 統一匯出）

- **`search.ts`**：`AI_PROFILES`（`easy` / `normal` / `hard`）、`chooseMove(state, options?)`、`Difficulty`、`AiProfile`、`SearchResult`
- **`evaluate.ts`**：`evaluate(state, root, buf)`、`estimate(state, out)`、`influenceMap(state)`

## 依賴

- 依賴：`src/engine/`
- 被依賴：`src/session/local.ts`、`src/session/cloud.ts`、`src/ui/controller.ts`（`AI_PROFILES`、`estimate`、`influenceMap`）、`server/rooms.ts`、`tests/ai.test.ts`

## 關鍵設計

1. **偏執式 Alpha-Beta + Beam Search**：每層先用淺層 `evaluate` 排序候選步，再取前 `beam` 步展開（`easy` depth 1 / noise 3、`normal` depth 2 / beam 16 / noise 1、`hard` depth 4 / beam 12 / noise 0），搭配時間預算 `budgetMs` 保險絲避免超時卡頓。
2. **困難難度刻意停在偶數層（depth 4）**：實測 depth 5（奇數）會停在「自己剛蓋完牆、對手尚未回應」的葉節點上系統性高估自己，反而輸給 depth 4。
3. **終局與有限牆的雙重評估**：
   - `estimate` 從所有棋子同時做 BFS（牆阻擋、棋子不阻擋），同時驅動 AI 與 UI「勢力範圍」顯示。
   - 当 `wallBudget > 0`（原版 20 牆）且牆快用完時，`evaluate` 會依剩餘牆比例 `wallFraction` 在「已封閉領地 `sealedInto`」與「估算勢力」之間插值；終局直接改用 `sealedInto` 加上 `TERMINAL_BONUS = 1000`。
4. **破牆保留價值**：當盤式允許破牆且玩家尚有 `breaksLeft > 0`，`evaluate` 會替該玩家加上 `+1.5` 估值，避免 AI 為一格微利輕易浪費破牆機會。

## 注意事項

- `evaluate.ts` 為了效能極度敏感（減少配置物件與 `Set`），使用模組級 `scratchFor` 與 `sealedBuf` 快取陣列；勿在 `evaluate()` 熱路徑裡呼叫會配置大量物件的 `engine.score()`。
