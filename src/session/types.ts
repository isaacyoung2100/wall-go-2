import type { GameState, Move } from '../engine/types';
import type { Difficulty } from '../ai';

export type SeatKind = 'human' | 'ai' | 'open' | 'remote';

export interface SeatInfo {
  index: number;
  kind: SeatKind;
  label: string;
  difficulty?: Difficulty;
  /** 這個座位由本機這位使用者操作 */
  mine: boolean;
  connected: boolean;
}

export interface SessionView {
  mode: 'local' | 'online';
  game: GameState;
  setupId: string;
  seats: SeatInfo[];
  /** 正在等某一方出手（電腦思考中，或還沒輪到我） */
  thinking: boolean;
  canUndo: boolean;
  /** 現在能不能改盤式與座位 */
  canConfigure: boolean;
  /** 線上房間裡我是不是房主。房主隨時可以把空位補成電腦（有人中途離開時），不受 canConfigure 限制 */
  host?: boolean;
  /** 這間線上房已經不能用了（被關閉、連不上）；原因在 notice */
  closed?: boolean;
  roomCode: string | null;
  /** 連線狀態的一句話說明，本機模式為 null */
  netStatus: string | null;
  notice: string | null;
  /** 線上對戰收到的最新表情貼圖事件 */
  emote?: { id: string; by: number; at: number } | null;
}

export interface Session {
  view(): SessionView;
  submit(move: Move): void;
  undo(): void;
  reset(): void;
  setSetup(id: string): void;
  setSeat(index: number, kind: 'human' | 'ai' | 'open', difficulty?: Difficulty): void;
  sendEmote?(emoteId: string): void;
  onChange(cb: () => void): void;
  dispose(): void;
}

export abstract class BaseSession implements Session {
  private listeners: Array<() => void> = [];

  onChange(cb: () => void): void {
    this.listeners.push(cb);
  }

  protected emit(): void {
    for (const cb of this.listeners) cb();
  }

  abstract view(): SessionView;
  abstract submit(move: Move): void;
  abstract undo(): void;
  abstract reset(): void;
  abstract setSetup(id: string): void;
  abstract setSeat(index: number, kind: 'human' | 'ai' | 'open', difficulty?: Difficulty): void;

  dispose(): void {
    this.listeners = [];
  }
}

export function lastMoveOf(game: GameState): Move | null {
  return game.history.length > 0 ? game.history[game.history.length - 1] : null;
}
