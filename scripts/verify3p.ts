/** 用較大的樣本複驗三人開局候選。用法：npx tsx scripts/verify3p.ts */
import { applyMove, cellOf, createGame, score } from '../src/engine/index';
import { WALL_BUDGET } from '../src/engine/setups';
import type { GameConfig } from '../src/engine/index';
import type { Difficulty } from '../src/ai/index';
import { AI_PROFILES, chooseMove } from '../src/ai/index';

const S = 7;
const at = (c: number, r: number) => cellOf(S, c, r);

const CANDIDATES: Array<{ name: string; groups: number[][] }> = [
  { name: 'A', groups: [[at(4, 1), at(6, 2)], [at(4, 5), at(2, 6)], [at(1, 3), at(1, 1)]] },
  { name: 'B', groups: [[at(1, 1), at(1, 3)], [at(6, 2), at(4, 1)], [at(2, 6), at(4, 5)]] },
  { name: 'C', groups: [[at(2, 1), at(0, 2)], [at(5, 3), at(5, 1)], [at(2, 5), at(4, 6)]] },
];

function run(groups: number[][], diff: Difficulty, games: number) {
  const config: GameConfig = {
    size: S,
    playerCount: 3,
    maxSteps: 2,
    allowStay: true,
    startPositions: groups,
    draftOrder: [],
    wallBudget: WALL_BUDGET,
  };
  const totals = [0, 0, 0];
  const wins = [0, 0, 0];
  let neutral = 0;
  for (let g = 0; g < games; g++) {
    const state = createGame(config);
    let s = ((g + 1) * 7919) >>> 0;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0x100000000);
    while (!state.finished) {
      const r = chooseMove(state, { profile: AI_PROFILES[diff], random: rnd });
      if (!r) break;
      applyMove(state, r.move);
    }
    const sc = score(state);
    sc.scores.forEach((v, i) => (totals[i] += v));
    const best = Math.max(...sc.scores);
    sc.scores.forEach((v, i) => {
      if (v === best) wins[i]++;
    });
    neutral += sc.neutral;
  }
  const avg = totals.map((t) => t / games);
  return { avg, spread: Math.max(...avg) - Math.min(...avg), wins, neutral: neutral / games };
}

for (const c of CANDIDATES) {
  for (const diff of ['normal', 'hard'] as Difficulty[]) {
    const r = run(c.groups, diff, 18);
    console.log(
      `${c.name} ${diff.padEnd(7)} 均分 ${r.avg.map((v) => v.toFixed(1)).join('/')}` +
        `  偏差 ${r.spread.toFixed(2)}  勝場 ${r.wins.join('/')}  中立 ${r.neutral.toFixed(1)}`,
    );
  }
}
