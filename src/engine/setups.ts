import type { GameConfig } from './types';
import { cellOf } from './board';

const S = 7;
const at = (c: number, r: number) => cellOf(S, c, r);

/**
 * 四人盤面：以盤心為軸每轉 90 度重合，每人兩枚棋分守一個象限。
 * 二人盤面：取四人盤面的對角兩組，點對稱，每人四枚棋。
 */
const QUAD_TL = [at(2, 1), at(1, 2)];
const QUAD_TR = [at(5, 2), at(4, 1)];
const QUAD_BR = [at(4, 5), at(5, 4)];
const QUAD_BL = [at(1, 4), at(2, 5)];

/**
 * 三人盤面。方形棋盤做不出精確的三回旋對稱，所以這組位置是搜出來的：
 * 把一組種子棋對繞盤心旋轉 120 度與 240 度後取格點，再用同強度 AI 自我對局實測
 * 挑出三個座位最均衡的一組（困難難度 18 局：均分 12.7 / 12.6 / 12.9，勝場 6 / 6 / 6）。
 * 搜尋與複驗腳本見 scripts/find3p.ts 與 scripts/verify3p.ts。
 */
const TRI_A = [at(2, 1), at(0, 2)];
const TRI_B = [at(5, 3), at(5, 1)];
const TRI_C = [at(2, 5), at(4, 6)];

export interface SetupInfo {
  id: string;
  label: string;
  playerCount: number;
  pawnsPerPlayer: number;
  config: GameConfig;
}

function make(id: string, label: string, startPositions: number[][]): SetupInfo {
  return {
    id,
    label,
    playerCount: startPositions.length,
    pawnsPerPlayer: startPositions[0].length,
    config: {
      size: S,
      playerCount: startPositions.length,
      maxSteps: 2,
      allowStay: true,
      startPositions,
    },
  };
}

/**
 * 盤式清單，第一項是預設。
 *
 * 只收原作的三種規格：7x7 盤面，雙人各 4 枚、三人各 2 枚、四人各 2 枚。
 */
export const SETUPS: SetupInfo[] = [
  make('2p4', '雙人 · 各 4 枚', [
    [...QUAD_TL, ...QUAD_BR],
    [...QUAD_TR, ...QUAD_BL],
  ]),
  make('3p2', '三人 · 各 2 枚', [TRI_A, TRI_B, TRI_C]),
  make('4p2', '四人 · 各 2 枚', [QUAD_TL, QUAD_TR, QUAD_BR, QUAD_BL]),
];

export function setupById(id: string): SetupInfo {
  const found = SETUPS.find((s) => s.id === id);
  if (!found) throw new Error(`unknown setup: ${id}`);
  return found;
}
