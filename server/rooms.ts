import type { WebSocket } from 'ws';
import type { GameState, Move } from '../src/engine/types';
import { applyMove, createGame, isLegalMove, setupById } from '../src/engine';
import { AI_PROFILES, chooseMove } from '../src/ai';
import type { Difficulty } from '../src/ai';
import { encode, makeRoomCode } from '../src/net/protocol';
import type { RoomState, SeatState, ServerMessage } from '../src/net/protocol';

export type SeatKind = 'open' | 'human' | 'ai';

export class RoomError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const AI_THINK_DELAY_MS = 450;

/**
 * 一間房。盤面以這裡為唯一真相：客戶端送上來的每一步都重新驗證過才會生效，
 * 廣播出去的則是「開局設定 + 完整棋譜」，由各端用同一套引擎重播。
 */
export class Room {
  readonly code: string;
  setupId: string;
  state: GameState;
  seatKind: SeatKind[];
  seatOwner: Array<string | null>;
  seatName: string[];
  seatDifficulty: Difficulty[];
  hostClientId: string;
  readonly sockets = new Map<WebSocket, string>();
  lastActivity = Date.now();
  private aiTimer: NodeJS.Timeout | null = null;

  constructor(code: string, setupId: string, hostClientId: string) {
    this.code = code;
    this.setupId = setupId;
    this.hostClientId = hostClientId;
    const setup = setupById(setupId);
    this.state = createGame(setup.config);
    this.seatKind = Array.from({ length: setup.playerCount }, () => 'open' as SeatKind);
    this.seatOwner = Array.from({ length: setup.playerCount }, () => null);
    this.seatName = Array.from({ length: setup.playerCount }, () => '');
    this.seatDifficulty = Array.from({ length: setup.playerCount }, () => 'normal' as Difficulty);
  }

  // ------------------------------------------------------------ 狀態

  get ready(): boolean {
    return this.seatKind.every((k) => k !== 'open');
  }

  get hostSeat(): number {
    const seat = this.seatOf(this.hostClientId);
    return seat >= 0 ? seat : 0;
  }

  seatOf(clientId: string): number {
    return this.seatOwner.findIndex((owner) => owner === clientId);
  }

  private connectedClients(): Set<string> {
    return new Set(this.sockets.values());
  }

  toRoomState(forClientId: string): RoomState {
    const online = this.connectedClients();
    const seats: SeatState[] = this.seatKind.map((kind, index) => ({
      index,
      kind,
      name: kind === 'ai' ? `電腦（${AI_PROFILES[this.seatDifficulty[index]].label}）` : this.seatName[index],
      connected: kind === 'ai' ? true : this.seatOwner[index] !== null && online.has(this.seatOwner[index] as string),
      self: this.seatOwner[index] === forClientId,
    }));
    return {
      code: this.code,
      snapshot: { setupId: this.setupId, moves: this.state.history.map((m) => ({ ...m })) },
      seats,
      hostSeat: this.hostSeat,
      ready: this.ready,
    };
  }

  // ------------------------------------------------------------ 連線

  attach(socket: WebSocket, clientId: string, name: string): number {
    this.sockets.set(socket, clientId);
    this.lastActivity = Date.now();

    // 原本就有座位的人（重新整理、斷線重連）回到自己的位置
    let seat = this.seatOf(clientId);
    if (seat < 0) {
      seat = this.seatKind.findIndex((k) => k === 'open');
      if (seat >= 0) {
        this.seatKind[seat] = 'human';
        this.seatOwner[seat] = clientId;
      }
    }
    if (seat >= 0) this.seatName[seat] = name || this.seatName[seat] || `玩家${seat + 1}`;
    this.broadcast('sync');
    this.scheduleAi();
    return seat;
  }

  detach(socket: WebSocket): void {
    this.sockets.delete(socket);
    this.lastActivity = Date.now();
    // 最後一個人離開就把排好的 AI 停掉，別讓空房自己把棋下完
    if (!this.watched) this.cancelAi();
    this.broadcast('sync');
  }

  get isEmpty(): boolean {
    return this.sockets.size === 0;
  }

  // ------------------------------------------------------------ 指令

  play(clientId: string, move: Move): void {
    if (!this.ready) throw new RoomError('not-ready', '還在等其他玩家加入');
    const seat = this.seatOf(clientId);
    if (seat < 0) throw new RoomError('no-seat', '你目前是觀戰者');
    if (this.state.finished) throw new RoomError('finished', '這局已經結束了');
    if (seat !== this.state.current) throw new RoomError('not-your-turn', '還沒輪到你');
    if (!isLegalMove(this.state, move)) throw new RoomError('illegal-move', '這一步不合規則');

    applyMove(this.state, move);
    this.lastActivity = Date.now();
    this.broadcast('sync');
    this.scheduleAi();
  }

  private requireHost(clientId: string): void {
    if (clientId !== this.hostClientId) throw new RoomError('not-host', '只有房主能改這個設定');
  }

  reset(clientId: string): void {
    this.requireHost(clientId);
    this.cancelAi();
    this.state = createGame(setupById(this.setupId).config);
    this.lastActivity = Date.now();
    this.broadcast('sync');
    this.scheduleAi();
  }

  setSetup(clientId: string, setupId: string): void {
    this.requireHost(clientId);
    if (this.state.turn > 0) throw new RoomError('game-started', '對局已經開始，不能換盤式');
    const setup = setupById(setupId);
    this.cancelAi();
    this.setupId = setupId;
    this.state = createGame(setup.config);

    // 盤式換了，座位數可能也變了：保留還在線上的人，其餘重設為空位
    const kept = this.seatOwner.slice(0, setup.playerCount);
    const keptNames = this.seatName.slice(0, setup.playerCount);
    this.seatKind = Array.from({ length: setup.playerCount }, (_, i) => (kept[i] ? 'human' : 'open'));
    this.seatOwner = Array.from({ length: setup.playerCount }, (_, i) => kept[i] ?? null);
    this.seatName = Array.from({ length: setup.playerCount }, (_, i) => keptNames[i] ?? '');
    this.seatDifficulty = Array.from({ length: setup.playerCount }, () => 'normal' as Difficulty);
    this.broadcast('sync');
    this.scheduleAi();
  }

  setSeat(clientId: string, seat: number, kind: 'open' | 'ai'): void {
    this.requireHost(clientId);
    if (this.state.turn > 0) throw new RoomError('game-started', '對局已經開始，不能改座位');
    if (seat < 0 || seat >= this.seatKind.length) throw new RoomError('bad-seat', '沒有這個座位');
    // 全部都是電腦的房間沒有人在玩，只會讓伺服器自己跟自己下完一整盤
    if (kind === 'ai' && this.seatKind.every((k, i) => i === seat || k === 'ai')) {
      throw new RoomError('all-ai', '至少要留一個座位給人');
    }
    const owner = this.seatOwner[seat];
    if (owner && owner !== clientId && this.connectedClients().has(owner)) {
      throw new RoomError('seat-taken', '這個座位已經有人了');
    }
    this.seatKind[seat] = kind;
    this.seatOwner[seat] = null;
    this.seatName[seat] = '';
    this.broadcast('sync');
    this.scheduleAi();
  }

  // ------------------------------------------------------------ 電腦出手

  private cancelAi(): void {
    if (this.aiTimer) {
      clearTimeout(this.aiTimer);
      this.aiTimer = null;
    }
  }

  /**
   * 房裡還有沒有人在看。
   *
   * 沒有人連著就不該繼續跑 AI：對局最多 84 回合、困難難度每步要算 ~170ms，
   * 空房自己下完等於白燒 CPU，而且開一堆這種房就能把伺服器拖垮。
   * 有人重新連上時 attach() 會再呼叫 scheduleAi，所以對局不會卡住。
   */
  private get watched(): boolean {
    return this.sockets.size > 0;
  }

  private scheduleAi(): void {
    this.cancelAi();
    if (!this.ready || this.state.finished || !this.watched) return;
    if (this.seatKind[this.state.current] !== 'ai') return;

    this.aiTimer = setTimeout(() => {
      this.aiTimer = null;
      if (!this.ready || this.state.finished || !this.watched) return;
      if (this.seatKind[this.state.current] !== 'ai') return;
      const result = chooseMove(this.state, { profile: AI_PROFILES[this.seatDifficulty[this.state.current]] });
      if (!result) return;
      applyMove(this.state, result.move);
      this.lastActivity = Date.now();
      this.broadcast('sync');
      this.scheduleAi();
    }, AI_THINK_DELAY_MS);
  }

  // ------------------------------------------------------------ 廣播

  broadcast(kind: 'room' | 'sync'): void {
    for (const [socket, clientId] of this.sockets) {
      this.sendTo(socket, clientId, kind);
    }
  }

  sendTo(socket: WebSocket, clientId: string, kind: 'room' | 'sync'): void {
    const msg: ServerMessage = { t: kind, room: this.toRoomState(clientId), yourSeat: this.seatOf(clientId) };
    safeSend(socket, msg);
  }

  shutdown(): void {
    this.cancelAi();
  }
}

export function safeSend(socket: WebSocket, msg: ServerMessage): void {
  if (socket.readyState !== 1) return;
  try {
    socket.send(encode(msg));
  } catch {
    /* 連線已經斷了，交給 close 事件處理 */
  }
}

const ROOM_IDLE_MS = 2 * 60 * 60 * 1000;
const EMPTY_ROOM_MS = 10 * 60 * 1000;

export class RoomRegistry {
  private readonly rooms = new Map<string, Room>();

  create(setupId: string, hostClientId: string): Room {
    setupById(setupId); // 盤式不存在就直接拋錯
    let code = makeRoomCode();
    let guard = 0;
    while (this.rooms.has(code) && guard++ < 50) code = makeRoomCode();
    if (this.rooms.has(code)) code = makeRoomCode(6);
    const room = new Room(code, setupId, hostClientId);
    this.rooms.set(code, room);
    return room;
  }

  get(code: string): Room {
    const room = this.rooms.get(code);
    if (!room) throw new RoomError('no-room', `找不到房號 ${code}`);
    return room;
  }

  roomOfSocket(socket: WebSocket): Room | null {
    for (const room of this.rooms.values()) if (room.sockets.has(socket)) return room;
    return null;
  }

  get size(): number {
    return this.rooms.size;
  }

  sweep(now = Date.now()): number {
    let removed = 0;
    for (const [code, room] of this.rooms) {
      const idle = now - room.lastActivity;
      if ((room.isEmpty && idle > EMPTY_ROOM_MS) || idle > ROOM_IDLE_MS) {
        room.shutdown();
        this.rooms.delete(code);
        removed++;
      }
    }
    return removed;
  }
}
