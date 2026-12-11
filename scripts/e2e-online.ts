/**
 * 線上對戰的端到端實測：每位玩家各用一組獨立的匿名身分，透過**真正的 Firestore**
 * 把一整盤棋下完，棋步由專案自己的引擎與 AI 產生。
 *
 * 跟單元測試的差別是這支不用假的 store——它會真的打到線上資料庫，所以同時驗到
 * firestore.rules（編號必須連續、不能冒名、房間必須存在）與整條同步路徑。
 * 開著瀏覽器連同一個房號就能旁觀整盤棋在畫面上跑完。
 *
 * SCRIPT_SEATS 可以只讓腳本控制部分座位，其餘留空給真人用瀏覽器加入——這樣就能
 * 一個人把「真人對線上對手」的完整流程走完，而不必準備第二台裝置。
 *
 * 迴圈以**伺服器上的棋譜為準**：每次把新出現的棋步套進本機盤面，輪到自己的座位
 * 才出手。真實客戶端做的也是這件事，所以這支腳本同時也是在驗重播邏輯。
 *
 * 用法：npx tsx scripts/e2e-online.ts
 * 環境變數：SETUP（預設 2p-ii）、LEVEL（預設 normal）、MOVE_DELAY_MS（預設 900，
 *           放慢好讓人看得見）、JOIN_WAIT_MS（預設 30000，留時間開瀏覽器）、
 *           SCRIPT_SEATS（預設全部，例：0,2 表示腳本只下第 1 和第 3 家）。
 */
import { applyMove, createGame, score, setupById, winners } from '../src/engine/index';
import { AI_PROFILES, chooseMove } from '../src/ai/index';
import type { Difficulty } from '../src/ai/index';
import type { Move } from '../src/engine/index';

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(
      `缺少環境變數 ${name}。\n` +
        '值在 GitHub repo 的 Settings → Secrets and variables → Actions → Variables 裡，' +
        '或直接看線上版網頁原始碼（這些是公開識別碼，不是密碼；把關的是 firestore.rules）。\n' +
        '用法：FIREBASE_API_KEY=... FIREBASE_PROJECT_ID=... npx tsx <script>',
    );
    process.exit(1);
  }
  return v;
}

const KEY = requireEnv('FIREBASE_API_KEY');
const PROJECT = requireEnv('FIREBASE_PROJECT_ID');
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const NAME = (path: string) => `projects/${PROJECT}/databases/(default)/documents/${path}`;

const SETUP = process.env.SETUP ?? '2p-ii';
const LEVEL = (process.env.LEVEL ?? 'normal') as Difficulty;
const MOVE_DELAY_MS = Number(process.env.MOVE_DELAY_MS ?? 900);
const JOIN_WAIT_MS = Number(process.env.JOIN_WAIT_MS ?? 30_000);
const SCRIPT_SEATS = process.env.SCRIPT_SEATS?.split(',').map(Number) ?? null;

const DAY = 86_400_000;
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const code = () => Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[(Math.random() * 32) | 0]).join('');

interface Player { tok: string; uid: string }

async function signUp(): Promise<Player> {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"returnSecureToken":true}',
  });
  const j = (await r.json()) as { idToken: string; localId: string };
  return { tok: j.idToken, uid: j.localId };
}

const seatDoc = (uid: string | null, name: string) => ({
  mapValue: { fields: {
    kind: { stringValue: uid ? 'human' : 'open' },
    owner: uid ? { stringValue: uid } : { nullValue: null },
    name: { stringValue: name },
    difficulty: { nullValue: null },
  } },
});

async function write(p: Player, path: string, fields: unknown, mask?: string[]): Promise<string | null> {
  const q = mask ? '?' + mask.map((m) => `updateMask.fieldPaths=${m}`).join('&') : '';
  const r = await fetch(`${BASE}/${path}${q}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${p.tok}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });
  const j = (await r.json()) as { error?: { status: string; message: string } };
  return j.error ? `${j.error.status}: ${j.error.message}` : null;
}

/** 一筆棋步 ＋ 房間步數 +1，跟前端 appendMove 在交易裡做的是同兩件事 */
async function sendMove(p: Player, room: string, i: number, m: Move): Promise<string | null> {
  const moveFields: Record<string, unknown> = {
    i: { integerValue: String(i) },
    by: { stringValue: p.uid },
    from: { integerValue: String(m.from) },
    to: { integerValue: String(m.to) },
    wall: { integerValue: String(m.wall) },
    expiresAt: { timestampValue: iso(365 * DAY) },
  };
  if (m.brk !== undefined) moveFields.brk = { integerValue: String(m.brk) };
  const r = await fetch(`${BASE}:commit`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${p.tok}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ writes: [
      { update: { name: NAME(`rooms/${room}/moves/${String(i).padStart(4, '0')}`), fields: moveFields },
        currentDocument: { exists: false } },
      { update: { name: NAME(`rooms/${room}`), fields: {
          moveCount: { integerValue: String(i + 1) },
          updatedAt: { timestampValue: iso(0) },
          expiresAt: { timestampValue: iso(7 * DAY) },
        } }, updateMask: { fieldPaths: ['moveCount', 'updatedAt', 'expiresAt'] } },
    ] }),
  });
  const j = (await r.json()) as { error?: { status: string; message: string } };
  return j.error ? `${j.error.status}: ${j.error.message}` : null;
}

/** 從伺服器撈目前的棋譜 */
async function fetchMoves(p: Player, room: string): Promise<Move[]> {
  const r = await fetch(`${BASE}/rooms/${room}/moves?pageSize=300`, { headers: { Authorization: `Bearer ${p.tok}` } });
  const j = (await r.json()) as { documents?: Array<{ name: string; fields: Record<string, { integerValue?: string }> }> };
  const docs = j.documents ?? [];
  docs.sort((a, b) => a.name.localeCompare(b.name));
  return docs.map((d) => {
    const m: Move = {
      from: Number(d.fields.from.integerValue),
      to: Number(d.fields.to.integerValue),
      wall: Number(d.fields.wall.integerValue),
    };
    if (d.fields.brk?.integerValue !== undefined) m.brk = Number(d.fields.brk.integerValue);
    return m;
  });
}

async function main(): Promise<void> {
  const setup = setupById(SETUP);
  const n = setup.config.playerCount;
  const mine = new Set(SCRIPT_SEATS ?? Array.from({ length: n }, (_, k) => k));
  const players: Player[] = [];
  for (let k = 0; k < n; k++) players.push(mine.has(k) ? await signUp() : { tok: '', uid: '' });
  const hostSeat = [...mine][0];
  const host = players[hostSeat];
  const room = code();

  const seats = players.map((p, k) => (mine.has(k) ? seatDoc(p.uid, `腳本${k + 1}`) : seatDoc(null, '')));
  let err = await write(host, `rooms/${room}`, {
    setupId: { stringValue: SETUP },
    hostId: { stringValue: host.uid },
    seats: { arrayValue: { values: seats } },
    moveCount: { integerValue: '0' },
    expiresAt: { timestampValue: iso(7 * DAY) },
  });
  if (err) { console.error(`建房失敗：${err}`); process.exit(1); }

  console.log(`房號 ${room}`);
  console.log(`盤式 ${setup.label}（${n} 人）  AI 難度 ${LEVEL}`);
  console.log(`腳本控制座位 ${[...mine].map((k) => k + 1).join('、')}；其餘 ${n - mine.size} 位等真人加入`);
  console.log(`網址 https://isaacyoung2100.github.io/wall-go-2/?room=${room}`);
  console.log(`${JOIN_WAIT_MS / 1000} 秒後開始…`);
  await sleep(JOIN_WAIT_MS);

  const state = createGame(setup.config);
  let applied = 0;
  const t0 = Date.now();
  let idle = 0;
  while (!state.finished) {
    // 以伺服器的棋譜為準：先把別人下的棋補進本機盤面
    const serverMoves = await fetchMoves(host, room);
    while (applied < serverMoves.length) {
      applyMove(state, serverMoves[applied]);
      applied++;
      idle = 0;
      if (state.finished) break;
    }
    if (state.finished) break;

    if (!mine.has(state.current)) {
      idle++;
      if (idle % 20 === 0) console.log(`  等玩家${state.current + 1} 出手…（第 ${applied} 步）`);
      if (idle > 1200) { console.error('等太久，放棄'); process.exit(1); }
      await sleep(1000);
      continue;
    }

    const r = chooseMove(state, { profile: AI_PROFILES[LEVEL] });
    if (!r) { console.log('AI 找不到棋可下，提前結束'); break; }
    const seat = state.current;
    err = await sendMove(players[seat], room, applied, r.move);
    if (err) { console.error(`第 ${applied} 步寫入被擋：${err}`); process.exit(1); }
    applyMove(state, r.move);
    applied++;
    const brk = r.move.brk !== undefined ? '  ⚡破牆' : '';
    console.log(`  第 ${String(applied - 1).padStart(3)} 步  玩家${seat + 1}（腳本） ${r.move.from}→${r.move.to} 牆 ${r.move.wall}${brk}`);
    if (MOVE_DELAY_MS > 0) await sleep(MOVE_DELAY_MS);
  }

  const { scores, contested, neutral } = score(state);
  const win = winners(state);
  console.log(`\n對局結束：共 ${applied} 步，耗時 ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
  console.log(`領地 ${scores.join(' / ')}　未分出 ${contested}　中立 ${neutral}`);
  console.log(`破牆用掉 ${[...state.breaksUsed].join(' / ')}`);
  console.log(win.length === 1 ? `勝者：玩家${win[0] + 1}` : `平手：${win.map((p) => `玩家${p + 1}`).join('、')}`);

  const chk = await fetch(`${BASE}/rooms/${room}`, { headers: { Authorization: `Bearer ${host.tok}` } });
  const doc = (await chk.json()) as { fields?: { moveCount?: { integerValue: string } } };
  const serverCount = Number(doc.fields?.moveCount?.integerValue ?? -1);
  const listRes = await fetch(`${BASE}/rooms/${room}/moves?pageSize=300`, { headers: { Authorization: `Bearer ${host.tok}` } });
  const list = (await listRes.json()) as { documents?: unknown[] };
  const docCount = list.documents?.length ?? 0;
  console.log(`\n伺服器 moveCount=${serverCount}　棋步文件 ${docCount} 筆　本機 ${applied} 步`);
  console.log(serverCount === applied && docCount === applied ? '✓ 完全一致' : '✗ 不一致');
  console.log(`\nTOKEN ${host.tok}\nROOM ${room}`);
}

void main();
