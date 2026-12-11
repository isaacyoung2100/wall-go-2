/**
 * 配合 e2e-online.ts 用的小幫手：替「坐在瀏覽器前的那一家」算出該下哪一步，
 * 並換算成畫面上要點的位置，這樣就能一個人把線上對局從頭點到尾。
 *
 * 用法：ROOM=XXXX SEAT=1 CANVAS=left,top,width SCALE=0.78125 npx tsx scripts/ui-hint.ts
 */
import { applyMove, createGame, draftingNow, hasBreak, legalMoves, score, setupById, winners } from '../src/engine/index';
import { wallGeom } from '../src/engine/board';
import { AI_PROFILES, chooseMove } from '../src/ai/index';
import type { Difficulty } from '../src/ai/index';
import type { Cell, Move, WallId } from '../src/engine/index';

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
const ROOM = process.env.ROOM!;
const SEAT = Number(process.env.SEAT ?? 0);
const LEVEL = (process.env.LEVEL ?? 'normal') as Difficulty;
const [CL, CT, CW] = (process.env.CANVAS ?? '32,183.67,584').split(',').map(Number);
const SCALE = Number(process.env.SCALE ?? 0.78125);
const PREFER_BREAK = process.env.PREFER_BREAK === '1';

function layout(size: number, available: number) {
  const extent = Math.max(260, Math.floor(available));
  const gap = Math.max(6, Math.round(extent / 74));
  const minPad = Math.max(18, Math.round(extent / 24));
  const pitch = Math.floor((extent - minPad * 2 + gap) / size);
  const cell = pitch - gap;
  const pad = Math.floor((extent - (size * pitch - gap)) / 2);
  return { size, pad, pitch, cell, gap };
}
const L = layout(7, CW);
const px = (x: number, y: number) => [Math.round((CL + x) * SCALE), Math.round((CT + y) * SCALE)];
function cellPx(c: Cell) {
  const col = c % L.size, row = (c / L.size) | 0;
  return px(L.pad + col * L.pitch + L.cell / 2, L.pad + row * L.pitch + L.cell / 2);
}
function wallPx(w: WallId) {
  const g = wallGeom(L.size, w);
  return g.orientation === 'h'
    ? px(L.pad + g.c * L.pitch + L.cell / 2, L.pad + g.r * L.pitch + L.cell + L.gap / 2)
    : px(L.pad + g.c * L.pitch + L.cell + L.gap / 2, L.pad + g.r * L.pitch + L.cell / 2);
}
const name = (c: Cell) => `${'ABCDEFG'[c % 7]}${((c / 7) | 0) + 1}`;

async function main() {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${KEY}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"returnSecureToken":true}' });
  const { idToken } = (await r.json()) as { idToken: string };
  const h = { Authorization: `Bearer ${idToken}` };
  const roomDoc = (await (await fetch(`${BASE}/rooms/${ROOM}`, { headers: h })).json()) as
    { fields?: { setupId: { stringValue: string } } };
  if (!roomDoc.fields) { console.log('房間不見了'); return; }
  const setup = setupById(roomDoc.fields.setupId.stringValue);

  const list = (await (await fetch(`${BASE}/rooms/${ROOM}/moves?pageSize=300`, { headers: h })).json()) as
    { documents?: Array<{ name: string; fields: Record<string, { integerValue?: string }> }> };
  const docs = (list.documents ?? []).sort((a, b) => a.name.localeCompare(b.name));
  const state = createGame(setup.config);
  for (const d of docs) {
    const m: Move = { from: Number(d.fields.from.integerValue), to: Number(d.fields.to.integerValue), wall: Number(d.fields.wall.integerValue) };
    if (d.fields.brk?.integerValue !== undefined) m.brk = Number(d.fields.brk.integerValue);
    applyMove(state, m);
  }

  console.log(`已下 ${docs.length} 步`);
  if (state.finished) {
    const { scores } = score(state);
    const w = winners(state);
    console.log(`對局已結束　領地 ${scores.join(' / ')}　${w.length === 1 ? `勝者 玩家${w[0] + 1}` : '平手'}`);
    return;
  }
  if (state.current !== SEAT) { console.log(`還沒輪到你（現在是玩家${state.current + 1}）`); return; }

  const all = legalMoves(state);
  const breakers = all.filter(hasBreak);
  const best = chooseMove(state, { profile: AI_PROFILES[LEVEL] });
  let move = best?.move;
  if (PREFER_BREAK && breakers.length) {
    // 專門要測介面上的破牆流程時，有得破就一定破
    move = hasBreak(move ?? breakers[0]) ? move : breakers[0];
  } else if (move && hasBreak(move)) {
    // 平常優先挑不破牆的一步：破牆在介面上流程不同，手動點比較麻煩
    const plain = all.filter((m) => !hasBreak(m));
    if (plain.length) move = plain[(Math.random() * plain.length) | 0];
  }
  if (!move) { console.log('沒棋可下'); return; }
  console.log(`（這一手有 ${breakers.length} 種破牆走法可選）`);

  if (hasBreak(move)) {
    console.log(`破牆：破掉 #${move.brk}，從 ${name(move.from)} 穿過去到 ${name(move.to)}，再蓋牆 #${move.wall}`);
    console.log(`  點1 棋子 ${name(move.from)}  ${cellPx(move.from).join(',')}`);
    console.log('  點2 按畫面上的「⚡ 破牆」按鈕');
    console.log(`  點3 要破的牆 #${move.brk}  ${wallPx(move.brk!).join(',')}`);
    console.log(`  點4 落點 ${name(move.to)}  ${cellPx(move.to).join(',')}`);
    console.log(`  點5 新牆 #${move.wall}  ${wallPx(move.wall).join(',')}`);
    return;
  }

  if (draftingNow(state)) {
    console.log(`布子階段：在 ${name(move.to)} 連點兩下`);
    console.log(`  雙擊 ${cellPx(move.to).join(',')}`);
  } else {
    console.log(`走 ${name(move.from)} → ${name(move.to)}，在落點蓋牆 #${move.wall}`);
    console.log(`  點1 棋子 ${name(move.from)}  ${cellPx(move.from).join(',')}`);
    console.log(`  點2 落點 ${name(move.to)}  ${cellPx(move.to).join(',')}`);
    console.log(`  點3 牆   #${move.wall}  ${wallPx(move.wall).join(',')}`);
  }
}
void main();
