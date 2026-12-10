# 圍牆棋 Wall Go

一款網頁版的圍地棋：**移動一步，蓋一道牆，把地圈起來**。
可以在同一台裝置上輪流下，也可以開房間讓朋友各自用自己的裝置連進來對戰，還能跟內建的電腦對手下。

玩法取材自《魔鬼的計謀》第二季裡的牆壁圍棋。遊戲規則本身不受著作權保護，
但本專案**不使用**該節目的名稱、標誌、美術或任何品牌素材，是從規則重新實作的獨立作品。

---

## 怎麼玩

1. 輪到你時，挑一枚自己的棋子，移動 **0 到 2 格**（上下左右，不能穿過牆或其他棋子）。
2. 移動完，**必須**在落點的某一邊蓋下一道牆。牆蓋了就不能拆。
3. 當所有棋子都被牆分隔開、再也碰不到別人時，對局結束。
4. 你所在的封閉區域有幾格就是幾分，最多者勝。
   同一方的兩枚棋在同一區只算一次；沒有任何棋子的封閉區域算中立，不給任何人。

操作：點自己的棋子選取 → 點亮起的格子移動（或**再點一次同一枚棋子**表示原地不動）→ 點一道牆蓋下去。
`Esc` 取消選取，`U` 悔棋（僅限本機模式）。

盤面 7×7，三種模式都照原作規格：**雙人各 4 枚、三人各 2 枚、四人各 2 枚**，預設是雙人 4 枚。

三種開局的勢力分配都完全均等（18/18、15/15/15、9/9/9/9），有測試盯著。
四人盤面以盤心旋轉 90 度完全重合，雙人盤面點對稱；三人因為方形棋盤做不出精確的三回旋對稱，
位置是用 `scripts/find3p.ts` 把種子棋對旋轉 120 度取格點後搜出來、再用同強度 AI 自我對局實測挑的
（困難難度 18 局：均分 12.7 / 12.6 / 12.9，勝場 6 / 6 / 6）。

---

## 執行

```bash
npm install
npm run dev          # 前端 http://localhost:5181 ＋ 連線伺服器 8787
```

`npm run dev` 會順便印出區網網址（像 `http://192.168.x.x:5181/`）。
同一個 Wi-Fi 下的手機、平板、另一台電腦直接開那個網址就能連進來對戰，不需要先部署。

其他指令：

| 指令 | 作用 |
| --- | --- |
| `npm test` | 跑完整測試（95 項） |
| `npm run typecheck` | TypeScript 型別檢查 |
| `npm run build` | 型別檢查 ＋ 打包前端到 `dist/`、伺服器到 `dist-server/` |
| `npm start` | 啟動正式伺服器（同時提供 `dist/` 靜態檔與 WebSocket） |
| `npm run serve` | 先 build 再 start |

正式環境只需要**一個**連接埠：`npm run serve` 之後，同一個埠同時服務網頁與 `/ws`。
用 `PORT`（或 `WALLGO_PORT`）指定埠號，預設 8787。`/health` 可做健康檢查。

---

## 線上對戰

1. 右側切到「線上對戰」→ 按「建立房間」，會得到一組 4 碼房號。
2. 把房號或「複製邀請連結」得到的網址傳給朋友。
3. 對方開同一個網址（或輸入房號按加入）就會自動入座，人到齊即可開始。

幾個設計上的決定：

- **伺服器是唯一真相。** 每一步都在伺服器用同一套規則引擎重新驗證，前端改了也沒用。
- **同步的是棋譜，不是盤面。** 廣播內容只有「開局設定 ＋ 完整棋譜」，各端用同一套引擎重播，
  所以客戶端不可能跟伺服器算出不同的盤面。重新整理、斷線重連都會完整還原。
- **位子會留著。** 以瀏覽器本機產生的識別碼認人，重新整理或網路斷掉再回來都會坐回原位。
- **可以混電腦。** 人數不夠時，房主可以把空位改成電腦，由伺服器端代打。
- 線上模式不支援悔棋（避免爭議），房主換盤式與改座位只能在開局前。

房間閒置 2 小時、或沒人連著超過 10 分鐘會自動回收。

**已知限制**：房間存在伺服器記憶體裡，伺服器重啟（部署、免費方案休眠喚醒）會清掉進行中的房間。
對休閒對局夠用；要讓對局跨重啟存活就得加一層持久化。

---

## 部署成常駐網站

**先講結論**：能不能上線要看你想要哪一半。

| 功能 | GitHub Pages ＋ Firestore | GitHub Pages（只有前端） | 自架 / Render / Fly |
| --- | --- | --- | --- |
| 單機對電腦 | ✅ | ✅ | ✅ |
| 同一台裝置多人輪流 | ✅ | ✅ | ✅ |
| 不同裝置連線對戰 | ✅ | ❌ | ✅ |
| 要養一台伺服器 | 不用 | 不用 | 要 |

GitHub Pages 只能放靜態檔案，跑不了一直活著的伺服器行程。但連線對戰不一定需要自己的伺服器 ——
因為整局的狀態就是「開局設定 + 棋譜」，每個客戶端自己重播，資料庫只要存一個陣列就夠了。
所以用 Firestore 當傳輸層，整個遊戲可以完全放在靜態空間上，而且不必養任何行程。

連線方式在 build 時決定，優先序是 Firestore → 自架伺服器 → 關閉：

| 環境變數 | 效果 |
| --- | --- |
| `VITE_FIREBASE_API_KEY` ＋ `VITE_FIREBASE_PROJECT_ID` ＋ `VITE_FIREBASE_APP_ID` | 用 Firestore（不必自架伺服器） |
| `VITE_WALLGO_WS=wss://…/ws` | 用自架的 WebSocket 伺服器 |
| `VITE_WALLGO_WS=off`，且沒設 Firebase | 介面明講沒有啟用線上對戰，不會空轉重試 |
| `VITE_WALLGO_DEMO=1` | 試玩模式：同一台裝置的不同分頁互相對戰，不需要任何後端 |

### 走 GitHub Pages（跟本人其他專案同一套）

`.github/workflows/pages.yml` 已經寫好：推上 `main` → 跑測試 → build → 部署。
預設 `VITE_WALLGO_WS=off`。之後若另外架了伺服器，到 repo 的
Settings → Secrets and variables → Actions → Variables 新增 `WALLGO_WS`，
下次部署就會自動接上，前端不用改。

### 設定 Firestore（15 分鐘，免費）

1. 到 [Firebase 主控台](https://console.firebase.google.com/) 建一個專案。
2. Authentication → Sign-in method → 啟用 **匿名**。玩家不必註冊，但每個瀏覽器會有一個
   uid，權限規則才有東西可以依據。
3. Firestore Database → 建立資料庫（正式模式）。
4. 規則分頁 → 把專案裡的 `firestore.rules` 整份貼上去 → 發布。
5. 專案設定 → 一般 → 你的應用程式 → 新增網頁應用程式，把 `apiKey`、`projectId`、`appId`
   填進 GitHub repo 的 Settings → Secrets and variables → Actions → **Variables**，
   名稱分別是 `FIREBASE_API_KEY`、`FIREBASE_PROJECT_ID`、`FIREBASE_APP_ID`。

這些值是公開識別碼，不是密碼，放在前端是正常的；真正的把關在 `firestore.rules`。
推一次 main，部署完就能跨裝置對戰了。

**設錯了會看到什麼**

介面會把 Firebase 的原始錯誤直接顯示出來，照這張表對就知道漏了哪一步：

| 畫面上的訊息 | 漏掉的步驟 |
| --- | --- |
| `auth/configuration-not-found` | 第 2 步。Authentication 整個產品還沒啟用——要先按「開始使用」，匿名的開關才會出現 |
| `Permission denied on the service` | 第 3 步。資料庫還沒建立（注意是 service 不是 permissions） |
| `Missing or insufficient permissions` | 第 4 步。資料庫建好了，但還是正式模式的預設規則（擋全部） |
| 房號出現、顯示「已連線」 | 都通了 |

規則分頁的直達網址是 `https://console.firebase.google.com/project/<projectId>/firestore/rules`。

同一個瀏覽器開兩個分頁沒辦法當成兩個玩家：匿名身分依來源網域持久化，兩個分頁共用同一個 uid，第二個分頁會被認成房主重新連線。要測跨裝置請用不同瀏覽器、無痕視窗或真的另一台裝置。

**這套能保證什麼、不能保證什麼**

身分用匿名登入的 uid，所以規則驗得出「你真的是房主嗎」「這步真的是你下的嗎」。
擋得住：改寫或刪掉棋譜、冒名下棋、偷換房主、非房主換盤式或重置對局、步數亂跳、
塞多餘欄位、拿房間當免費硬碟。

擋不住：寫入一步「格式正確但規則上不合法」的棋 —— 在規則語言裡重播一整盤圍牆棋
並不實際。這種情況由每個客戶端重播時擋下：遇到不合法的一步會停下來顯示錯誤，
不會跟著算出錯誤盤面（這個降級行為有實測過）。
跟朋友玩夠用；要防認真作弊就得用下面的自架伺服器版（權威式，伺服器會擋掉非法步）。

玩家名字一律走 `textContent`，不進 `innerHTML`，所以別人取什麼名字都不會變成
你瀏覽器裡執行的程式碼。

**電腦對手由房主的瀏覽器代跑**（資料庫不會下棋），所以房主關掉頁面，電腦座位就不會動。

### 本機開發

不想先弄 Firebase 也能試連線流程：

```bash
VITE_WALLGO_DEMO=1 npm run dev
```

開兩個分頁，一個建房一個加入，就能互相對戰（用 localStorage 串的，跨裝置不會通）。
要連真的 Firestore 又不想碰到線上資料，用官方模擬器（設定在 `firebase.json`）：

```bash
npm install --no-save firebase-tools@13   # 13.x 吃 Java 17；15.x 要 Java 21 以上
./node_modules/.bin/firebase emulators:start --only firestore,auth --project demo-wallgo
```

然後另一個終端機：

```bash
VITE_FIREBASE_API_KEY=demo-key VITE_FIREBASE_PROJECT_ID=demo-wallgo \
VITE_FIREBASE_APP_ID=1:0:web:demo VITE_FIREBASE_EMULATOR=localhost npm run dev
```

模擬器會載入 `firestore.rules`，所以規則也一起受檢。
用 `--no-save` 是刻意的：firebase-tools 很大，寫進 devDependencies 會拖慢 CI 的 `npm ci`。

### 要權威式伺服器就自架

正式版只有一個行程、一個連接埠，前端靜態檔與 WebSocket 都由它服務，所以部署很單純。
伺服器已經用 esbuild 打包成單一檔案，執行期只需要 `ws` 一個套件。

**Docker（哪裡都能跑）**

```bash
docker build -t wall-go .
docker run -p 8787:8787 wall-go
```

**Render**（免費方案就支援 WebSocket）：把 repo 推上 GitHub，在 Render 選 Blueprint 指向專案裡的 `render.yaml`。

**Fly.io**：`fly launch --copy-config --no-deploy` 之後 `fly deploy`，設定在 `fly.toml`。

**自己的機器 / VPS**：`npm ci && npm run build && npm start`，前面擺一台 Nginx 或 Caddy 反向代理，
記得讓 `/ws` 可以升級成 WebSocket（Caddy 預設就會；Nginx 要加 `proxy_set_header Upgrade $http_upgrade;`）。

不管哪一種，用 `PORT` 指定連接埠，`/health` 做健康檢查。
網站掛在 HTTPS 底下時前端會自動改用 `wss://`，不需要額外設定。

---

## 專案結構

```
src/engine/     規則引擎：盤面、移動、蓋牆、連通區域、計分（純函式，不碰 DOM）
src/ai/         電腦對手：領地估算 ＋ 偏執式 alpha-beta 搜尋
src/net/        連線協定、棋譜重播、房間儲存的三種實作
                （Firestore / 試玩用 localStorage / 測試用記憶體）
src/session/    對局來源的抽象層，三種實作共用同一個 Session 介面：
                LocalSession（本機）/ CloudSession（Firestore）/ OnlineSession（自架伺服器）
src/ui/         Canvas 繪製、版面幾何、互動控制
server/         WebSocket 房間伺服器（與前端共用 src/engine 和 src/ai）
firestore.rules Firestore 權限規則
tests/          95 項測試
scripts/        dev 啟動器、AI 量測腳本、三人開局搜尋腳本
```

UI 完全不直接碰遊戲狀態，一律透過 `Session` 介面；本機對局與線上對局因此共用同一套畫面與互動邏輯。

---

## 關於實作的幾個重點

**對局一定會結束。** 規則上每個合法回合都必定蓋下一道牆（證明寫在 `src/engine/game.ts`
的 `legalMoves` 註解裡），7×7 盤面最多 84 道牆，所以對局最長 84 回合，不可能卡住或無限循環。

**領地估算。** 從所有棋子同時做一次 BFS，每格歸給最近的一方，距離相同則視為未定。
這個估算在終局時與真正的計分完全一致，所以同一個函式既能當 AI 的評估函式，
也能即時在畫面上顯示勢力範圍。

**AI 難度。** 簡單 ≈ 一層搜尋加隨機、普通 ≈ 兩層、困難 ≈ 四層加候選剪枝。
困難對普通實測 7 勝 1 敗，普通對簡單 5 勝 2 敗 1 和，三者強弱單調。
困難的深度刻意停在偶數層——奇數層會在「我剛蓋完牆、對手還沒回應」的盤面上評估，
系統性高估自己，實測 depth 5 反而輸給 depth 4（1 勝 5 敗）。

量測腳本：

```bash
npx tsx scripts/bench.ts    # 各難度自我對局的佔地、中立格、回合數
npx tsx scripts/duel.ts     # 難度之間正面對決
npx tsx scripts/timing.ts   # 每一步的思考時間（困難平均約 170ms）
npx tsx scripts/tune.ts     # 調參用：比較候選設定
npx tsx scripts/find3p.ts   # 搜尋公平的三人開局
npx tsx scripts/verify3p.ts # 用較大樣本複驗三人開局候選
npx tsx scripts/setups-check.ts # 列出每種盤式的開局勢力分配
```

---

## 測試涵蓋範圍

```bash
npm test
```

- **引擎（41 項）**：牆的幾何雙向一致、移動與阻擋、可蓋位置、apply/undo 完整還原、
  連通區域與計分、隨機對局必定結束且「牆數 = 回合數」、計分三者相加恆等於 49。
- **AI（14 項）**：終局估算與實際計分一致、三種盤式開局勢力完全均等、各難度都回傳合法步、
  找得到一步致勝的封鎖點、不會把自己關進小空間、對隨機走子 10 戰 9 勝以上。
- **雲端對局（17 項）**：建房與認領座位、重新連線回到原位、房滿擋下、不是你的回合不給下、
  兩人搶同一個索引只有一個寫得進去、棋譜索引連續、房主權限、重新開局、房主代跑電腦對手。
  用記憶體版的假 store 跑，不需要連 Firebase。
- **伺服器（23 項）**：座位分配與觀戰、斷線重連回到原位、不是你的回合會被擋、
  不合規則的一步會被擋且盤面不受影響、廣播的棋譜重播後與伺服器完全一致、
  房主權限、電腦座位代打、閒置房間回收。
