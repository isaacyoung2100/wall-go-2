/** 量測各難度每一步的實際思考時間。用法：npx tsx scripts/timing.ts */
import { applyMove, createGame, setupById } from '../src/engine/index';
import { AI_PROFILES, chooseMove } from '../src/ai/index';
import type { Difficulty } from '../src/ai/index';

for (const diff of ['easy', 'normal', 'hard'] as Difficulty[]) {
  for (const setupId of (process.env.SETUPS ?? '2p-ii,3p-ii,2p4,4p2').split(',')) {
    const state = createGame(setupById(setupId).config);
    const times: number[] = [];
    while (!state.finished) {
      const r = chooseMove(state, { profile: AI_PROFILES[diff] });
      if (!r) break;
      times.push(r.elapsedMs);
      applyMove(state, r.move);
    }
    times.sort((a, b) => a - b);
    const sum = times.reduce((a, x) => a + x, 0);
    console.log(
      `${diff.padEnd(7)} ${setupId}  步數 ${String(times.length).padStart(3)}` +
        `  平均 ${Math.round(sum / times.length)}ms  中位 ${times[times.length >> 1]}ms  最久 ${times[times.length - 1]}ms`,
    );
  }
}
