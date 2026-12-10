/**
 * AI 對局品質的量測腳本：讓同一難度的電腦互相下，看典型的佔地、中立格與回合數。
 * 用法：npx tsx scripts/bench.ts
 */
import { applyMove, createGame, score, setupById } from '../src/engine/index';
import { AI_PROFILES, chooseMove } from '../src/ai/index';
import type { Difficulty } from '../src/ai/index';

function play(setupId: string, diffs: Difficulty[], seed: number) {
  const state = createGame(setupById(setupId).config);
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0x100000000);
  while (!state.finished) {
    const result = chooseMove(state, { profile: AI_PROFILES[diffs[state.current]], random: rnd });
    if (!result) break;
    applyMove(state, result.move);
  }
  return { turns: state.turn, ...score(state) };
}

const CASES: Array<[string, Difficulty]> = [
  ['4p2', 'easy'],
  ['4p2', 'normal'],
  ['4p2', 'hard'],
  ['3p2', 'normal'],
  ['3p2', 'hard'],
  ['2p4', 'normal'],
  ['2p4', 'hard'],
];

console.log('盤式   難度     佔地       中立       回合       各家分數');
for (const [setup, diff] of CASES) {
  const n = setupById(setup).playerCount;
  const rows = [1, 2, 3].map((k) => play(setup, Array(n).fill(diff) as Difficulty[], k * 7919));
  console.log(
    setup.padEnd(6),
    diff.padEnd(8),
    rows.map((r) => r.scores.reduce((a, x) => a + x, 0)).join('/').padEnd(10),
    rows.map((r) => r.neutral).join('/').padEnd(10),
    rows.map((r) => r.turns).join('/').padEnd(10),
    JSON.stringify(rows.map((r) => r.scores)),
  );
}
