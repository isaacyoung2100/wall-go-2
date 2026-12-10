/** 列出所有盤式的開局勢力分配，確認每種盤式對各方都公平。用法：npx tsx scripts/setups-check.ts */
import { SETUPS, createGame } from '../src/engine/index';
import { estimate } from '../src/ai/index';

for (const setup of SETUPS) {
  const state = createGame(setup.config);
  const buf = new Array<number>(setup.playerCount).fill(0);
  estimate(state, buf);
  console.log(
    setup.id.padEnd(5),
    setup.label.padEnd(24),
    `${setup.playerCount}人 x ${setup.pawnsPerPlayer}枚`,
    ' 開局勢力',
    buf.join(' / '),
    ' 差',
    Math.max(...buf) - Math.min(...buf),
  );
}
