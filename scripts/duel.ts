/** 兩種難度正面對決，確認「比較深的搜尋真的比較強」。用法：npx tsx scripts/duel.ts */
import { applyMove, createGame, score, setupById } from '../src/engine/index';
import { AI_PROFILES, chooseMove } from '../src/ai/index';
import type { Difficulty } from '../src/ai/index';

function duel(setupId: string, a: Difficulty, b: Difficulty, games = 8) {
  let aWins = 0;
  let bWins = 0;
  let draws = 0;
  let margin = 0;
  for (let g = 0; g < games; g++) {
    const aSeat = g % 2;
    const state = createGame(setupById(setupId).config);
    let s = (g + 1) * 7919;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0x100000000);
    while (!state.finished) {
      const diff = state.current === aSeat ? a : b;
      const r = chooseMove(state, { profile: AI_PROFILES[diff], random: rnd });
      if (!r) break;
      applyMove(state, r.move);
    }
    const sc = score(state).scores;
    margin += sc[aSeat] - sc[1 - aSeat];
    if (sc[aSeat] > sc[1 - aSeat]) aWins++;
    else if (sc[aSeat] < sc[1 - aSeat]) bWins++;
    else draws++;
  }
  console.log(`${setupId}  ${a} vs ${b}  →  ${aWins}勝 ${bWins}敗 ${draws}和   平均分差 ${(margin / games).toFixed(1)}`);
}

duel('2p4', 'hard', 'normal');
duel('3p2', 'hard', 'normal');
duel('2p4', 'normal', 'easy');
