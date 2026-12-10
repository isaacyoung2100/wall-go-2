import type { GameState, Move } from '../engine/types';
import { createGame, isLegalMove, setupById, withMove } from '../engine';
import type { Difficulty } from '../ai';
import { PLAYER_THEMES } from '../ui/theme';
import { decode, encode, normalizeRoomCode } from '../net/protocol';
import type { ClientMessage, RoomState, ServerMessage } from '../net/protocol';
import { replay } from '../net/replay';
import { wsEndpoint } from '../net/endpoint';
import { BaseSession } from './types';
import type { SeatInfo, SessionView } from './types';

export type OnlineIntent = { kind: 'create'; setupId: string } | { kind: 'join'; code: string };

export interface OnlineOptions {
  clientId: string;
  name: string;
  intent: OnlineIntent;
  /** 可覆寫連線位址，測試用 */
  url?: string;
}

const RETRY_DELAYS = [600, 1200, 2400, 4000, 6000];

export class OnlineSession extends BaseSession {
  private readonly opts: OnlineOptions;
  private ws: WebSocket | null = null;
  private room: RoomState | null = null;
  private mySeat = -1;
  private game: GameState;
  private setupId: string;
  private status = '連線中…';
  private notice: string | null = null;
  private disposed = false;
  private attempt = 0;
  private retryTimer: number | null = null;
  /** 第一次進房之後，重連一律用房號加入，而不是又開一間新房 */
  private rejoinCode: string | null = null;

  constructor(opts: OnlineOptions) {
    super();
    this.opts = opts;

    const fallback = opts.intent.kind === 'create' ? opts.intent.setupId : '2p4';
    this.setupId = fallback;
    this.game = createGame(setupById(fallback).config);
    this.connect();
  }

  // ------------------------------------------------------------ 連線

  private endpoint(): string {
    return this.opts.url ?? wsEndpoint() ?? '';
  }

  private connect(): void {
    if (this.disposed) return;
    this.status = this.attempt === 0 ? '連線中…' : `重新連線中…（第 ${this.attempt} 次）`;
    this.emit();

    let ws: WebSocket;
    try {
      ws = new WebSocket(this.endpoint());
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.attempt = 0;
      this.send({ t: 'hello', version: 1, clientId: this.opts.clientId, name: this.opts.name });
      const code = this.rejoinCode;
      if (code) this.send({ t: 'join', code });
      else if (this.opts.intent.kind === 'create') this.send({ t: 'create', setupId: this.opts.intent.setupId });
      else this.send({ t: 'join', code: normalizeRoomCode(this.opts.intent.code) });
    };

    ws.onmessage = (ev) => {
      const msg = decode<ServerMessage>(typeof ev.data === 'string' ? ev.data : '');
      if (msg) this.handle(msg);
    };

    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      if (this.disposed) return;
      this.status = '連線中斷，正在重試…';
      this.emit();
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      /* onclose 會接著處理，這裡不重複 */
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.retryTimer !== null) return;
    const delay = RETRY_DELAYS[Math.min(this.attempt, RETRY_DELAYS.length - 1)];
    this.attempt++;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(encode(msg));
  }

  private handle(msg: ServerMessage): void {
    switch (msg.t) {
      case 'room':
      case 'sync': {
        this.room = msg.room;
        this.mySeat = msg.yourSeat;
        this.rejoinCode = msg.room.code;
        this.setupId = msg.room.snapshot.setupId;
        try {
          this.game = replay(msg.room.snapshot);
          this.notice = null;
        } catch (err) {
          this.notice = `盤面同步失敗：${(err as Error).message}`;
        }
        this.status = this.describeStatus();
        this.emit();
        break;
      }
      case 'error': {
        this.notice = msg.message;
        this.emit();
        break;
      }
      case 'left': {
        this.room = null;
        this.mySeat = -1;
        this.emit();
        break;
      }
      default:
        break;
    }
  }

  private describeStatus(): string {
    const room = this.room;
    if (!room) return '連線中…';
    if (!room.ready) {
      const open = room.seats.filter((s) => s.kind === 'open').length;
      return `房號 ${room.code} · 還缺 ${open} 位（把房號或網址給對方）`;
    }
    const offline = room.seats.filter((s) => s.kind === 'human' && !s.connected);
    if (offline.length > 0) return `房號 ${room.code} · 等待 ${offline.map((s) => s.name).join('、')} 重新連線`;
    return `房號 ${room.code} · 已連線`;
  }

  // ------------------------------------------------------------ Session 介面

  view(): SessionView {
    const room = this.room;
    const seats: SeatInfo[] = (room?.seats ?? []).map((seat) => ({
      index: seat.index,
      kind: seat.kind === 'open' ? 'open' : seat.kind === 'ai' ? 'ai' : seat.index === this.mySeat ? 'human' : 'remote',
      label: seat.kind === 'open' ? '等待加入' : seat.name || `${PLAYER_THEMES[seat.index % PLAYER_THEMES.length].name}方`,
      mine: seat.index === this.mySeat,
      connected: seat.connected,
    }));

    const ready = room?.ready ?? false;
    const myTurnNow = ready && this.mySeat === this.game.current && !this.game.finished;

    return {
      mode: 'online',
      game: this.game,
      setupId: this.setupId,
      seats,
      thinking: !myTurnNow && !this.game.finished,
      canUndo: false,
      canConfigure: room !== null && this.mySeat === room.hostSeat && this.game.turn === 0,
      roomCode: room?.code ?? null,
      netStatus: this.status,
      notice: this.notice,
    };
  }

  submit(move: Move): void {
    const room = this.room;
    if (!room || !room.ready) return;
    if (this.mySeat !== this.game.current || this.game.finished) return;
    if (!isLegalMove(this.game, move)) return;
    // 先在本機套用，手感才不會被延遲拖住；伺服器的 sync 回來會覆蓋成權威盤面
    this.game = withMove(this.game, move);
    this.emit();
    this.send({ t: 'move', move });
  }

  undo(): void {
    this.notice = '線上對局不支援悔棋';
    this.emit();
  }

  reset(): void {
    this.send({ t: 'reset' });
  }

  setSetup(id: string): void {
    this.send({ t: 'setSetup', setupId: id });
  }

  setSeat(index: number, kind: 'human' | 'ai' | 'open', _difficulty?: Difficulty): void {
    if (kind === 'human') return;
    this.send({ t: 'setSeat', seat: index, kind });
  }

  leave(): void {
    this.send({ t: 'leave' });
  }

  override dispose(): void {
    this.disposed = true;
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.ws?.close();
    this.ws = null;
    super.dispose();
  }
}

export function loadClientId(): string {
  const key = 'wallgo.clientId';
  let id = localStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(key, id);
  }
  return id;
}

export function loadPlayerName(): string {
  return localStorage.getItem('wallgo.name') ?? '';
}

export function savePlayerName(name: string): void {
  localStorage.setItem('wallgo.name', name);
}
