/**
 * 破牆在實戰中到底會不會被用到。
 *
 * 破牆只有 II 三人局有、每人整局一次，規則寫對了但如果 AI 從來不用、
 * 或根本生不出這種步，那這條規則等於沒做。用自我對局統計使用率。
 *
 * 用法：npx tsx scripts/break-usage.ts
 */
import { applyMove, createGame, setupById, breaksLeft, hasBreak } from '../src/engine';
import { AI_PROFILES, chooseMove } from '../src/ai';

const GAMES = Number(process.env.GAMES ?? 60);
const LEVEL = (process.env.LEVEL ?? 'normal') as 'easy' | 'normal' | 'hard';
const setup = setupById(process.env.SETUP ?? '3p-ii');
const profile = AI_PROFILES[LEVEL];

let gamesWithBreak = 0;
let totalBreaks = 0;
let everOffered = 0;
const perSeat = new Array<number>(setup.playerCount).fill(0);

for (let g = 0; g < GAMES; g++) {
  const state = createGame(setup.config);
  let used = 0;
  let offered = false;
  while (!state.finished) {
    // 這一步有沒有「可以破牆」這個選項（有牆擋著、而且次數還沒用完）
    if (breaksLeft(state, state.current) > 0) offered = true;
    const r = chooseMove(state, { profile });
    if (!r) break;
    if (hasBreak(r.move)) {
      used++;
      perSeat[state.current]++;
    }
    applyMove(state, r.move);
  }
  if (used > 0) gamesWithBreak++;
  if (offered) everOffered++;
  totalBreaks += used;
}

console.log(`破牆使用率：${setup.label}，${GAMES} 局，難度 ${LEVEL}`);
console.log(`  有人破牆的局數  ${gamesWithBreak}/${GAMES}`);
console.log(`  總破牆次數      ${totalBreaks}（上限 ${GAMES * setup.playerCount}）`);
console.log(`  各座位破牆次數  ${perSeat.join(' / ')}`);
console.log(`  曾經有破牆機會  ${everOffered}/${GAMES}`);
