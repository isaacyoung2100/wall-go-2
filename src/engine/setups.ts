import type { GameConfig, PieceKind, PlayerId } from './types';
import { CIRCLE, SQUARE, cellOf } from './board';

const S = 7;
const at = (c: number, r: number) => cellOf(S, c, r);

/** 原版規則：每人整局最多蓋 20 道牆。續作的兩個規則來源都沒提到上限。 */
export const WALL_BUDGET = 20;

// ---------------------------------------------------------------- 原版

/**
 * 四人盤面：以盤心為軸每轉 90 度重合，每人兩枚棋分守一個象限。
 * 二人盤面：取四人盤面的對角兩組，點對稱，每人四枚棋。
 */
const QUAD_TL = [at(2, 1), at(1, 2)];
const QUAD_TR = [at(5, 2), at(4, 1)];
const QUAD_BR = [at(4, 5), at(5, 4)];
const QUAD_BL = [at(1, 4), at(2, 5)];

/**
 * 原版雙人開局先擺在盤上的兩枚，剩下兩枚由雙方輪流布。
 *
 * 取自原本固定四枚的位置，但每人只留一組對角：
 * (2,1) 轉 180 度是 (4,5)，(5,2) 轉 180 度是 (1,4)，所以每人自己點對稱；
 * (2,1) 轉 90 度是 (5,2)，所以兩人之間也完全等價。
 */
const SEED_P0 = [at(2, 1), at(4, 5)];
const SEED_P1 = [at(5, 2), at(1, 4)];

/**
 * 三人盤面。方形棋盤做不出精確的三回旋對稱，所以這組位置是搜出來的：
 * 旋轉 120 度與 240 度取格點，再用同強度 AI 自我對局挑出最均衡的一組
 * （困難難度 18 局：均分 12.7 / 12.6 / 12.9，勝場 6 / 6 / 6）。
 * 搜尋與複驗腳本見 scripts/find3p.ts 與 scripts/verify3p.ts。
 */
const TRI_A = [at(2, 1), at(0, 2)];
const TRI_B = [at(5, 3), at(5, 1)];
const TRI_C = [at(2, 5), at(4, 6)];

// ---------------------------------------------------------------- 續作 II

/**
 * II 的 1:1 盤式：圓形棋子開局就固定在盤上，只有兩枚方形是輪流布的。
 *
 * 先手的圓形在 B2 / F6，後手在 F2 / B6（以左上角為 A1）。
 * 跟原版雙人一樣是點對稱、且兩人之間差一個 90 度旋轉，所以位置本身不偏袒誰。
 */
const DUO_CIRCLES_P0 = [at(1, 1), at(5, 5)];
const DUO_CIRCLES_P1 = [at(5, 1), at(1, 5)];

/**
 * 布子順序一律用蛇行。
 *
 * II 的兩個規則來源都明寫是蛇行（三人 1→2→3→3→2→1，1:1 先→後→後→先）。
 * 原版的順序來源沒有記載，這裡跟 II 取一致，少一個特例。
 *
 * 要注意的是：實測過順序本身改變不了座位的強弱。同強度 AI 各 300 局下來，
 * ABAB、蛇行、以及完全不布子的固定開局，勝場差都是 43（都偏向行棋階段的後手），
 * 也就是那個差距來自遊戲本身的後手優勢，不是布子方式造成的。
 * 比較腳本見 scripts/verify-draft.ts。
 */
const SNAKE_2P: PlayerId[] = [0, 1, 1, 0];
const SNAKE_3P: PlayerId[] = [0, 1, 2, 2, 1, 0];

/** II 三人局：每人 1 方 1 圓。前三手各布一枚方形，後三手各布一枚圓形。 */
const TRI_II_KINDS: PieceKind[] = [SQUARE, SQUARE, SQUARE, CIRCLE, CIRCLE, CIRCLE];

export interface SetupInfo {
  id: string;
  label: string;
  playerCount: number;
  /** 一整局下來每人共有幾枚棋（含布子階段放上去的） */
  pawnsPerPlayer: number;
  /** 開局要輪流布幾枚；0 表示開局就全擺好了 */
  draftPerPlayer: number;
  /** 這個盤式用的是續作的方形／圓形棋子嗎 */
  isSequel: boolean;
  config: GameConfig;
}

interface MakeOptions {
  draftOrder?: PlayerId[];
  draftKinds?: PieceKind[];
  startKinds?: PieceKind[][];
  /** <= 0 表示不限牆數 */
  wallBudget?: number;
  /** 每人整局可破牆次數，預設 0 */
  breakBudget?: number;
  /** 原版可以原地不動只蓋牆；II 的兩種棋子都不行 */
  allowStay?: boolean;
  isSequel?: boolean;
}

function make(id: string, label: string, startPositions: number[][], opts: MakeOptions = {}): SetupInfo {
  const playerCount = startPositions.length;
  const draftOrder = opts.draftOrder ?? [];
  const draftPerPlayer = draftOrder.length / playerCount;
  if (!Number.isInteger(draftPerPlayer)) {
    throw new Error(`${id}: 布子輪序長度要能被玩家數整除`);
  }
  for (const p of draftOrder) {
    if (p < 0 || p >= playerCount) throw new Error(`${id}: 布子輪序有不存在的玩家 ${p}`);
  }
  if (opts.draftKinds && opts.draftKinds.length !== draftOrder.length) {
    throw new Error(`${id}: 布子棋種的數量要跟輪序一樣長`);
  }
  // 每個人布到的棋種數量必須相同，否則盤式本身就不公平
  if (opts.draftKinds) {
    const tally = new Map<string, number[]>();
    draftOrder.forEach((p, i) => {
      const key = String(opts.draftKinds![i]);
      const row = tally.get(key) ?? new Array<number>(playerCount).fill(0);
      row[p]++;
      tally.set(key, row);
    });
    for (const [key, row] of tally) {
      if (new Set(row).size !== 1) throw new Error(`${id}: 棋種 ${key} 每人布到的數量不一樣（${row.join('/')}）`);
    }
  }

  return {
    id,
    label,
    playerCount,
    pawnsPerPlayer: startPositions[0].length + draftPerPlayer,
    draftPerPlayer,
    isSequel: opts.isSequel ?? false,
    config: {
      size: S,
      playerCount,
      maxSteps: 2,
      allowStay: opts.allowStay ?? true,
      startPositions,
      ...(opts.startKinds ? { startKinds: opts.startKinds } : {}),
      draftOrder,
      ...(opts.draftKinds ? { draftKinds: opts.draftKinds } : {}),
      wallBudget: opts.wallBudget ?? WALL_BUDGET,
      breakBudget: opts.breakBudget ?? 0,
    },
  };
}

const sequel: MakeOptions = { allowStay: false, wallBudget: 0, isSequel: true };

/**
 * 盤式清單，第一項是預設。
 *
 * 前兩項是續作「牆壁圍棋 II」：棋子分方形與圓形，走法不同，都不能原地不動，
 * 而且兩個規則來源都沒提到牆數上限，所以不設限。
 * 後三項是原版：棋子沒有種類之分，每人 20 道牆。
 */
export const SETUPS: SetupInfo[] = [
  make('2p-ii', 'II · 1:1 · 各 2 方 2 圓', [DUO_CIRCLES_P0, DUO_CIRCLES_P1], {
    ...sequel,
    startKinds: [
      [CIRCLE, CIRCLE],
      [CIRCLE, CIRCLE],
    ],
    draftOrder: SNAKE_2P,
    draftKinds: [SQUARE, SQUARE, SQUARE, SQUARE],
  }),
  make('3p-ii', 'II · 三人 · 各 1 方 1 圓', [[], [], []], {
    ...sequel,
    breakBudget: 1,
    draftOrder: SNAKE_3P,
    draftKinds: TRI_II_KINDS,
  }),
  make('2p4', '原版 · 雙人 · 各 4 枚', [SEED_P0, SEED_P1], { draftOrder: SNAKE_2P }),
  make('3p2', '原版 · 三人 · 各 2 枚', [TRI_A, TRI_B, TRI_C]),
  make('4p2', '原版 · 四人 · 各 2 枚', [QUAD_TL, QUAD_TR, QUAD_BR, QUAD_BL]),
];

export function setupById(id: string): SetupInfo {
  const found = SETUPS.find((s) => s.id === id);
  if (!found) throw new Error(`unknown setup: ${id}`);
  return found;
}
