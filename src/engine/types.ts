import type { PieceKind } from './board';

export type { PieceKind };

/** 玩家編號，0 起算 */
export type PlayerId = number;

/** 棋盤格索引（r * size + c） */
export type Cell = number;

/**
 * 牆的編號。
 * 0 .. hCount-1          → 水平牆，位於 (c, r) 與 (c, r+1) 之間
 * hCount .. hCount+vCount-1 → 垂直牆，位於 (c, r) 與 (c+1, r) 之間
 */
export type WallId = number;

/**
 * 一個完整回合。
 *
 * 行棋階段：把 from 的棋子移到 to，然後在 to 的某一邊蓋 wall。
 * 布子階段：from === to === 放子的格子，wall 固定為 NO_WALL。
 *
 * 三個欄位一律 >= 0（布子用 NO_WALL 這個超出範圍的正整數表示「這回合不蓋牆」，
 * 而不是用 -1）。這是為了讓線上對戰的 firestore.rules 不必跟著改——那份規則
 * 要求 from/to/wall 都是 >= 0 的整數，使用者已經貼上去發布了。
 */
export interface Move {
  from: Cell;
  to: Cell;
  wall: WallId;
}

export interface GameConfig {
  size: number;
  playerCount: number;
  /** 每回合最多可移動幾格（規則為 2） */
  maxSteps: number;
  /** 是否允許原地不動只蓋牆 */
  allowStay: boolean;
  /** 各玩家的起始格索引（開局就擺在盤上的那些） */
  startPositions: Cell[][];
  /**
   * 跟 startPositions 一一對應的棋子種類。省略時一律是 CLASSIC。
   * II 的 1:1 盤式用這個把開局固定的四枚圓形擺上去。
   */
  startKinds?: PieceKind[][];
  /**
   * 布子階段的輪序，每一項是該手要放子的玩家。空陣列表示沒有布子階段。
   *
   * 用明確的順序表而不是「輪流」，是因為原作沒有寫清楚雙人布子是 ABAB 還是
   * 蛇行 ABBA，兩種都得能表示出來才能實測比較（見 scripts/verify-draft.ts）。
   * 布子結束後回到一般輪序，由最後一個布子的人的下一位接著走。
   */
  draftOrder: PlayerId[];
  /**
   * 跟 draftOrder 一一對應：第 i 手布的是哪一種棋子。省略時一律是 CLASSIC。
   * II 的三人局每人要布 1 方 1 圓，就是用這個指定的。
   */
  draftKinds?: PieceKind[];
  /** 每人整局可蓋的牆數上限；<= 0 視為不限 */
  wallBudget: number;
}

export interface GameState {
  readonly config: GameConfig;
  /** 長度 size*size，-1 為空格，其餘為該格棋子的擁有者 */
  owner: Int8Array;
  /**
   * 跟 owner 平行：該格棋子的種類，-1 為空格。
   *
   * 種類決定走法，而且棋子會移動，所以要跟著 owner 一起搬——不能從開局位置推算。
   */
  kind: Int8Array;
  /** 長度 wallCount，0/1 */
  walls: Uint8Array;
  /**
   * 每道牆是誰蓋的，-1 為還沒蓋。
   *
   * 不能從 history 推算：applyMove 會跳過沒棋可下的玩家，所以第 i 步未必是
   * 第 i % playerCount 個玩家下的。只能在蓋牆的當下記起來。
   */
  wallOwner: Int8Array;
  /** 每位玩家已經蓋掉幾道牆，用來檢查 wallBudget */
  wallsUsed: Int16Array;
  /** 輪到誰 */
  current: PlayerId;
  /** 已完成的回合數 */
  turn: number;
  finished: boolean;
  /** 棋譜，供悔棋與重播使用 */
  history: Move[];
}

export interface Component {
  cells: Cell[];
  /** 此區域內出現過的棋子擁有者 */
  owners: PlayerId[];
}

export interface ScoreBreakdown {
  /** 每位玩家獨佔的區域格數（已定案的領地） */
  scores: number[];
  /** 仍有兩方以上棋子共存、尚未分出的格數 */
  contested: number;
  /** 無人棋子的中立格數 */
  neutral: number;
}
