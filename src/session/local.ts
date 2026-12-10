import type { GameState, Move } from '../engine/types';
import { cloneState, createGame, setupById, withMove } from '../engine';
import { AI_PROFILES, chooseMove } from '../ai';
import type { Difficulty } from '../ai';
import { PLAYER_THEMES } from '../ui/theme';
import { BaseSession } from './types';
import type { SeatInfo, SessionView } from './types';

interface LocalSeat {
  kind: 'human' | 'ai';
  difficulty: Difficulty;
}

/** 同一台裝置上的對局：可以多人輪流坐同一台，也可以跟電腦下 */
export class LocalSession extends BaseSession {
  private setupId: string;
  private seats: LocalSeat[] = [];
  private game: GameState;
  private snapshots: GameState[] = [];
  private thinking = false;
  private token = 0;
  private timer: number | null = null;

  constructor(setupId: string) {
    super();
    this.setupId = setupId;
    this.game = createGame(setupById(setupId).config);
    this.seats = this.defaultSeats();
    this.scheduleAi();
  }

  private defaultSeats(): LocalSeat[] {
    const count = setupById(this.setupId).playerCount;
    return Array.from({ length: count }, (_, i) => ({
      kind: i === 0 ? ('human' as const) : ('ai' as const),
      difficulty: 'normal' as Difficulty,
    }));
  }

  view(): SessionView {
    const seats: SeatInfo[] = this.seats.map((seat, index) => ({
      index,
      kind: seat.kind,
      label: `${PLAYER_THEMES[index % PLAYER_THEMES.length].name}方`,
      difficulty: seat.difficulty,
      mine: seat.kind === 'human',
      connected: true,
    }));
    return {
      mode: 'local',
      game: this.game,
      setupId: this.setupId,
      seats,
      thinking: this.thinking,
      canUndo: this.snapshots.length > 0 && !this.thinking,
      canConfigure: true,
      roomCode: null,
      netStatus: null,
      notice: null,
    };
  }

  submit(move: Move): void {
    if (this.game.finished || this.thinking) return;
    if (this.seats[this.game.current]?.kind !== 'human') return;
    this.push(move);
    this.scheduleAi();
  }

  private push(move: Move): void {
    this.snapshots.push(cloneState(this.game));
    this.game = withMove(this.game, move);
    this.token++;
    this.emit();
  }

  undo(): void {
    if (this.snapshots.length === 0) return;
    this.cancel();
    this.thinking = false;
    const anyHuman = this.seats.some((s) => s.kind === 'human');
    let restored = this.snapshots.pop() as GameState;
    // 退回到「換我出手」為止，否則電腦會立刻再走一次，看起來像悔棋沒有生效
    while (anyHuman && this.seats[restored.current]?.kind === 'ai' && this.snapshots.length > 0) {
      restored = this.snapshots.pop() as GameState;
    }
    this.game = restored;
    this.emit();
    this.scheduleAi();
  }

  reset(): void {
    this.cancel();
    this.game = createGame(setupById(this.setupId).config);
    this.snapshots = [];
    this.thinking = false;
    this.emit();
    this.scheduleAi();
  }

  setSetup(id: string): void {
    this.setupId = id;
    this.seats = this.defaultSeats();
    this.reset();
  }

  setSeat(index: number, kind: 'human' | 'ai' | 'open', difficulty?: Difficulty): void {
    const seat = this.seats[index];
    if (!seat) return;
    seat.kind = kind === 'open' ? 'human' : kind;
    if (difficulty) seat.difficulty = difficulty;
    this.cancel();
    this.thinking = false;
    this.emit();
    this.scheduleAi();
  }

  private cancel(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.token++;
  }

  private scheduleAi(): void {
    if (this.game.finished) return;
    const seat = this.seats[this.game.current];
    if (!seat || seat.kind !== 'ai') return;

    const myToken = ++this.token;
    this.thinking = true;
    this.emit();
    // 先讓瀏覽器把「思考中」畫出來，再進入會卡住主執行緒的搜尋
    this.timer = window.setTimeout(() => {
      this.timer = null;
      if (myToken !== this.token) return;
      const result = chooseMove(this.game, { profile: AI_PROFILES[seat.difficulty] });
      if (myToken !== this.token) return;
      this.thinking = false;
      if (!result) {
        this.emit();
        return;
      }
      this.push(result.move);
      this.scheduleAi();
    }, 140);
  }

  override dispose(): void {
    this.cancel();
    super.dispose();
  }
}
