import type { GameState } from '../engine/types';
import { createGame, isLegalMove, applyMove } from '../engine/game';
import { setupById } from '../engine/setups';
import type { Snapshot } from './protocol';

/** 由開局設定與棋譜重建盤面；遇到不合法的一步就拋錯，絕不默默吞掉 */
export function replay(snapshot: Snapshot): GameState {
  const state = createGame(setupById(snapshot.setupId).config);
  snapshot.moves.forEach((move, index) => {
    if (!isLegalMove(state, move)) {
      throw new Error(`棋譜第 ${index + 1} 步不合法`);
    }
    applyMove(state, move);
  });
  return state;
}

export function snapshotOf(setupId: string, state: GameState): Snapshot {
  return { setupId, moves: state.history.map((m) => ({ ...m })) };
}
