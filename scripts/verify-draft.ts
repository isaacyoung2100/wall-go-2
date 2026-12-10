/**
 * 雙人布子輪序的公平性實測。
 *
 * 原作只說「輪流布子」，沒寫是 ABAB 還是蛇行 ABBA，查得到的兩個規則來源都沒交代。
 * 這支腳本用同強度 AI 自我對局比較兩種順序：看勝場與平均領地是不是接近對半。
 *
 * 注意布完之後的行棋先手是接在最後一個布子的人之後，所以
 *   ABAB → 最後布子的是 1，行棋先手是 0
 *   ABBA → 最後布子的是 0，行棋先手是 1
 * 兩種順序的「先布」與「先走」分屬不同人，這正是要測的差別。
 */
import { createGame, applyMove, score, winners, setupById } from '../src/engine';
import type { GameConfig, PlayerId } from '../src/engine';
import { AI_PROFILES, chooseMove } from '../src/ai';

const GAMES = Number(process.env.GAMES ?? 60);
const PROFILE = AI_PROFILES[(process.env.LEVEL ?? 'normal') as 'easy' | 'normal' | 'hard'];

const at = (c: number, r: number) => r * 7 + c;

/**
 * 比較的對象。
 *
 * 「固定開局」是沒有布子階段的對照組，用原本四枚全擺好的位置，
 * 用來分辨「座位不公平」到底是布子順序造成的，還是遊戲本身就有先後手差異。
 */
const VARIANTS: Array<{ name: string; order: PlayerId[]; starts?: number[][] }> = [
  {
    name: '固定開局（對照組）',
    order: [],
    starts: [
      [at(2, 1), at(1, 2), at(4, 5), at(5, 4)],
      [at(5, 2), at(4, 1), at(1, 4), at(2, 5)],
    ],
  },
  { name: 'ABAB（輪流）', order: [0, 1, 0, 1] },
  { name: 'AABB（各放兩枚）', order: [0, 0, 1, 1] },
  { name: 'ABBA（蛇行）', order: [0, 1, 1, 0] },
];

const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;

function lcg(seed: number): () => number {
  let rng = seed >>> 0;
  return () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 0x100000000;
  };
}

function playOne(config: GameConfig, seed: number): { scores: number[]; winners: PlayerId[]; turns: number } {
  const state = createGame(config);
  const random = lcg(seed);
  let guard = 0;
  while (!state.finished) {
    if (++guard > 300) throw new Error('對局沒有結束');
    const result = chooseMove(state, { profile: PROFILE, random });
    if (!result) {
      // 沒有合法回合卻還沒結束，表示引擎的收盤判斷有漏
      throw new Error(`第 ${state.turn} 回合無棋可下但對局未結束`);
    }
    applyMove(state, result.move);
  }
  return { scores: score(state).scores, winners: winners(state), turns: state.turn };
}

const base = setupById('2p4').config;
console.log(`雙人布子輪序比較：每種 ${GAMES} 局，難度 ${PROFILE.label}\n`);

for (const variant of VARIANTS) {
  if (ONLY && !ONLY.some((k) => variant.name.includes(k))) continue;
  const config: GameConfig = {
    ...base,
    draftOrder: variant.order,
    startPositions: variant.starts ?? base.startPositions,
  };
  const wins = [0, 0];
  let draws = 0;
  const total = [0, 0];
  let turnSum = 0;

  for (let i = 0; i < GAMES; i++) {
    const r = playOne(config, (i + 1) * 7919);
    total[0] += r.scores[0];
    total[1] += r.scores[1];
    turnSum += r.turns;
    if (r.winners.length > 1) draws++;
    else wins[r.winners[0]]++;
  }

  const pct = (n: number) => ((n / GAMES) * 100).toFixed(0);
  const avg = (n: number) => (n / GAMES).toFixed(1);
  // 勝場差距越接近 0 越公平；平手不計入任何一方
  const gap = Math.abs(wins[0] - wins[1]);
  console.log(
    `${variant.name}  勝場 ${wins[0]}-${wins[1]}（和 ${draws}）` +
      `  勝率 ${pct(wins[0])}% / ${pct(wins[1])}%` +
      `  平均領地 ${avg(total[0])} / ${avg(total[1])}` +
      `  平均回合 ${avg(turnSum)}` +
      `  ← 勝場差 ${gap}`,
  );
}
