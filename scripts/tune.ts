/** 調參用：比較候選的「困難」設定與現行設定的強弱與耗時。用法：npx tsx scripts/tune.ts */
import { applyMove, createGame, score, setupById } from '../src/engine/index';
import { AI_PROFILES, chooseMove } from '../src/ai/index';
import type { AiProfile } from '../src/ai/index';

const CURRENT = AI_PROFILES.hard;
const CANDIDATES: AiProfile[] = [
  { id: 'hard', label: 'd5b10', depth: 5, beam: 10, budgetMs: 2000, noise: 0 },
  { id: 'hard', label: 'd4b20', depth: 4, beam: 20, budgetMs: 2000, noise: 0 },
];

function timing(profile: AiProfile, setupId: string) {
  const state = createGame(setupById(setupId).config);
  const times: number[] = [];
  while (!state.finished) {
    const r = chooseMove(state, { profile });
    if (!r) break;
    times.push(r.elapsedMs);
    applyMove(state, r.move);
  }
  times.sort((a, b) => a - b);
  return { avg: Math.round(times.reduce((a, x) => a + x, 0) / times.length), max: times[times.length - 1] };
}

function duel(a: AiProfile, b: AiProfile, setupId: string, games = 6) {
  let aw = 0;
  let bw = 0;
  let dr = 0;
  for (let g = 0; g < games; g++) {
    const aSeat = g % 2;
    const state = createGame(setupById(setupId).config);
    let s = (g + 1) * 7919;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0x100000000);
    while (!state.finished) {
      const r = chooseMove(state, { profile: state.current === aSeat ? a : b, random: rnd });
      if (!r) break;
      applyMove(state, r.move);
    }
    const sc = score(state).scores;
    if (sc[aSeat] > sc[1 - aSeat]) aw++;
    else if (sc[aSeat] < sc[1 - aSeat]) bw++;
    else dr++;
  }
  return `${aw}勝 ${bw}敗 ${dr}和`;
}

for (const c of CANDIDATES) {
  const t4 = timing(c, '2p4');
  const t2 = timing(c, '4p2');
  console.log(
    `${c.label}  2p4 平均${t4.avg}ms/最久${t4.max}ms  4p2 平均${t2.avg}ms/最久${t2.max}ms` +
      `  對現行hard(2p4) ${duel(c, CURRENT, '2p4')}`,
  );
}
