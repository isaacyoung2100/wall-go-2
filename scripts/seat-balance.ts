/**
 * 檢查各盤式的座位公平性：同強度 AI 自我對局，看每個座位的勝率與平均領地。
 *
 * 規則改動（例如加上牆數上限、改評估函式）都可能讓原本調好的開局失衡，
 * 所以這支腳本是用來回歸檢查的。用法：npx tsx scripts/seat-balance.ts
 */
import { applyMove, createGame, score, winners, setupById, SETUPS, isTerminal } from '../src/engine';
import { AI_PROFILES, chooseMove } from '../src/ai';

const GAMES = Number(process.env.GAMES ?? 120);
const PROFILE = AI_PROFILES[(process.env.LEVEL ?? 'normal') as 'easy' | 'normal' | 'hard'];

const lcg = (s: number) => {
  let r = s >>> 0;
  return () => {
    r = (r * 1664525 + 1013904223) >>> 0;
    return r / 0x100000000;
  };
};

console.log(`座位公平性：每種盤式 ${GAMES} 局，難度 ${PROFILE.label}\n`);

for (const setup of SETUPS) {
  const n = setup.playerCount;
  const wins = new Array<number>(n).fill(0);
  const totals = new Array<number>(n).fill(0);
  let draws = 0;
  let sealedEnd = 0;

  for (let g = 0; g < GAMES; g++) {
    const state = createGame(setupById(setup.id).config);
    const random = lcg((g + 1) * 7919);
    let guard = 0;
    while (!state.finished && ++guard < 300) {
      const r = chooseMove(state, { profile: PROFILE, random });
      if (!r) break;
      applyMove(state, r.move);
    }
    const sc = score(state).scores;
    for (let p = 0; p < n; p++) totals[p] += sc[p];
    const w = winners(state);
    if (w.length > 1) draws++;
    else wins[w[0]]++;
    if (isTerminal(state)) sealedEnd++;
  }

  const pct = wins.map((w) => ((w / GAMES) * 100).toFixed(0) + '%').join(' / ');
  const avg = totals.map((t) => (t / GAMES).toFixed(1)).join(' / ');
  // 最高與最低勝率的差距：越小越公平
  const spread = Math.max(...wins) - Math.min(...wins);
  console.log(
    `${setup.id.padEnd(5)} ${setup.label.padEnd(16)} 勝率 ${pct}  平均領地 ${avg}` +
      `  和 ${draws}  圍完收場 ${sealedEnd}/${GAMES}  ← 勝場差 ${spread}`,
  );
}
