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

/** 一個完整回合：把 from 的棋子移到 to，然後在 to 的某一邊蓋 wall。 */
export interface Move {
  from: Cell;
  to: Cell;
  /** 必定 >= 0：規則保證每個合法回合都蓋得下一道牆（見 legalMoves 的說明） */
  wall: WallId;
}

export interface GameConfig {
  size: number;
  playerCount: number;
  /** 每回合最多可移動幾格（規則為 2） */
  maxSteps: number;
  /** 是否允許原地不動只蓋牆 */
  allowStay: boolean;
  /** 各玩家的起始格索引 */
  startPositions: Cell[][];
}

export interface GameState {
  readonly config: GameConfig;
  /** 長度 size*size，-1 為空格，其餘為該格棋子的擁有者 */
  owner: Int8Array;
  /** 長度 wallCount，0/1 */
  walls: Uint8Array;
  /**
   * 每道牆是誰蓋的，-1 為還沒蓋。
   *
   * 不能從 history 推算：applyMove 會跳過沒棋可下的玩家，所以第 i 步未必是
   * 第 i % playerCount 個玩家下的。只能在蓋牆的當下記起來。
   */
  wallOwner: Int8Array;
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
