import { setupById } from '../engine';
import { makeRoomCode } from '../net/protocol';
import type { RoomDoc, RoomStore, SeatDoc } from '../net/roomstore';

export type MatchStatus = 'idle' | 'searching' | 'matched' | 'error';

export interface MatchSnapshot {
  status: MatchStatus;
  setupId: string;
  code: string | null;
  playersFound: number;
  playersNeeded: number;
  startedAt: number | null;
  error: string | null;
}

export interface MatchmakerOptions {
  store: RoomStore;
  clientId: string;
  now?: () => number;
  heartbeatMs?: number;
  staleMs?: number;
  recheckMs?: number;
}

const DEFAULT_HEARTBEAT_MS = 15_000;
const DEFAULT_STALE_MS = 45_000;
const DEFAULT_RECHECK_MS = 6_000;
const CODE_ATTEMPTS = 8;

/**
 * 純 Firestore 的快速配對協調器。
 *
 * 原理：
 * 1. 先查同盤式、`queue === setupId` 且心跳在 45 秒內的公開等待房，用 transaction 搶空位。
 * 2. 沒找到就自己開一間帶 `queue` 與 `heartbeat` 的公開房等人進來。
 * 3. 若兩個人幾乎同時各自開房，房號字典序較大的一方在定期重查時會主動放棄自己的空房、
 *    跳進對方房間，避免兩個人各佔一間房永遠配不到。
 */
export class Matchmaker {
  private readonly store: RoomStore;
  private readonly clientId: string;
  private readonly now: () => number;
  private readonly heartbeatMs: number;
  private readonly staleMs: number;
  private readonly recheckMs: number;

  private listeners = new Set<(snap: MatchSnapshot) => void>();
  private me: string;
  private opToken = 0;
  private unsubRoom: (() => void) | null = null;
  private hbTimer: ReturnType<typeof setInterval> | null = null;
  private recheckTimer: ReturnType<typeof setInterval> | null = null;
  private isHost = false;
  private latestRoom: RoomDoc | null = null;
  private currentName = '';

  private state: MatchSnapshot = {
    status: 'idle',
    setupId: '',
    code: null,
    playersFound: 0,
    playersNeeded: 0,
    startedAt: null,
    error: null,
  };

  constructor(opts: MatchmakerOptions) {
    this.store = opts.store;
    this.clientId = opts.clientId;
    this.me = opts.clientId;
    this.now = opts.now ?? (() => Date.now());
    this.heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    this.staleMs = opts.staleMs ?? DEFAULT_STALE_MS;
    this.recheckMs = opts.recheckMs ?? DEFAULT_RECHECK_MS;
  }

  snapshot(): MatchSnapshot {
    return { ...this.state };
  }

  onChange(fn: (snap: MatchSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const snap = this.snapshot();
    for (const fn of this.listeners) fn(snap);
  }

  private clearWatchers(): void {
    this.unsubRoom?.();
    this.unsubRoom = null;
    if (this.hbTimer !== null) {
      clearInterval(this.hbTimer);
      this.hbTimer = null;
    }
    if (this.recheckTimer !== null) {
      clearInterval(this.recheckTimer);
      this.recheckTimer = null;
    }
  }

  async start(setupId: string, name: string): Promise<void> {
    await this.cancel();
    const token = ++this.opToken;
    const setup = setupById(setupId);
    this.currentName = name || '玩家';

    this.state = {
      status: 'searching',
      setupId,
      code: null,
      playersFound: 1,
      playersNeeded: setup.playerCount,
      startedAt: this.now(),
      error: null,
    };
    this.emit();

    try {
      this.me = (await this.store.identity?.()) ?? this.clientId;
      if (token !== this.opToken) return;
      await this.findOrCreate(setupId, this.currentName, token);
    } catch (err) {
      if (token !== this.opToken) return;
      this.clearWatchers();
      this.state = {
        ...this.state,
        status: 'error',
        error: `配對失敗：${(err as Error).message}`,
      };
      this.emit();
    }
  }

  private async findOrCreate(setupId: string, name: string, token: number): Promise<void> {
    const joined = await this.tryJoinExisting(setupId, name, token);
    if (token !== this.opToken) return;
    if (joined) {
      this.attachToRoom(joined, false, token);
      return;
    }

    const created = await this.createQueuedRoom(setupId, name);
    if (token !== this.opToken) {
      void this.store.deleteRoom(created).catch(() => {});
      return;
    }
    this.attachToRoom(created, true, token);
  }

  private isJoinableCandidate(room: RoomDoc): boolean {
    if (room.hostId === this.me) return false;
    if (room.moveCount !== 0) return false;
    if (!room.seats.some((s) => s.kind === 'open')) return false;
    const hb = room.heartbeat ?? 0;
    return this.now() - hb <= this.staleMs;
  }

  private async tryJoinExisting(
    setupId: string,
    name: string,
    token: number,
    codeLessThan?: string,
  ): Promise<string | null> {
    if (!this.store.findQueuedRooms) return null;
    const candidates = (await this.store.findQueuedRooms(setupId))
      .filter((c) => this.isJoinableCandidate(c.room) && (!codeLessThan || c.code < codeLessThan))
      .sort((a, b) => (b.room.heartbeat ?? 0) - (a.room.heartbeat ?? 0));

    for (const c of candidates) {
      if (token !== this.opToken) return null;
      const seat = await this.store.claimSeat(c.code, this.me, name);
      if (seat >= 0) return c.code;
    }
    return null;
  }

  private async createQueuedRoom(setupId: string, name: string): Promise<string> {
    const setup = setupById(setupId);
    for (let i = 0; i < CODE_ATTEMPTS; i++) {
      const code = makeRoomCode();
      const seats: SeatDoc[] = Array.from({ length: setup.playerCount }, (_, idx) =>
        idx === 0
          ? { kind: 'human' as const, owner: this.me, name, difficulty: null }
          : { kind: 'open' as const, owner: null, name: '', difficulty: null },
      );
      const ok = await this.store.createRoom(code, {
        setupId,
        hostId: this.me,
        seats,
        moveCount: 0,
        queue: setupId,
        heartbeat: this.now(),
      });
      if (ok) return code;
    }
    throw new Error('建立配對房間失敗');
  }

  private attachToRoom(code: string, isHost: boolean, token: number): void {
    this.clearWatchers();
    this.isHost = isHost;
    this.latestRoom = null;
    this.state = {
      ...this.state,
      code,
    };
    this.emit();

    this.unsubRoom = this.store.watchRoom(code, (room) => {
      if (token !== this.opToken) return;
      if (!room) {
        // 房主在滿員前離開把房間刪了：如果是房客，自動重新排進別的房間
        if (this.state.status === 'searching' && !this.isHost) {
          this.clearWatchers();
          this.state = { ...this.state, code: null, playersFound: 1 };
          this.emit();
          void this.findOrCreate(this.state.setupId, this.currentName, token);
        }
        return;
      }

      this.latestRoom = room;
      const found = room.seats.filter((s) => s.kind !== 'open').length;
      const needed = room.seats.length;
      if (found >= needed) {
        // 必須先把 timer 清掉，避免匹配後還送心跳
        if (this.hbTimer !== null) {
          clearInterval(this.hbTimer);
          this.hbTimer = null;
        }
        if (this.recheckTimer !== null) {
          clearInterval(this.recheckTimer);
          this.recheckTimer = null;
        }
        this.state = {
          ...this.state,
          status: 'matched',
          code,
          playersFound: found,
          playersNeeded: needed,
        };
        this.emit();
      } else if (this.state.status === 'searching') {
        this.state = {
          ...this.state,
          code,
          playersFound: found,
          playersNeeded: needed,
        };
        this.emit();
      }
    });

    if (isHost) {
      this.hbTimer = setInterval(() => {
        if (token !== this.opToken || this.state.status !== 'searching' || !this.isHost) return;
        const stillOpen = this.latestRoom ? this.latestRoom.seats.some((s) => s.kind === 'open') : true;
        if (!stillOpen) return;
        void this.store.updateRoom(code, { heartbeat: this.now() }).catch(() => {});
      }, this.heartbeatMs);

      this.recheckTimer = setInterval(() => {
        if (token !== this.opToken || this.state.status !== 'searching' || !this.isHost) return;
        // 只有當我這間房還是只有我自己一個人時，才主動併入字典序較小的等待房
        const humans = this.latestRoom
          ? this.latestRoom.seats.filter((s) => s.kind !== 'open').length
          : 1;
        if (humans > 1) return;
        void this.tryMergeIntoEarlierRoom(code, token);
      }, this.recheckMs);
    }
  }

  private async tryMergeIntoEarlierRoom(myCode: string, token: number): Promise<void> {
    try {
      const freshBefore = await this.store.getRoom(myCode);
      if (!freshBefore || freshBefore.seats.filter((s) => s.kind !== 'open').length > 1 || freshBefore.moveCount > 0) {
        return;
      }
      const target = await this.tryJoinExisting(this.state.setupId, this.currentName, token, myCode);
      if (!target || token !== this.opToken || this.state.status !== 'searching') return;
      const freshMine = await this.store.getRoom(myCode);
      if (freshMine && freshMine.seats.filter((s) => s.kind !== 'open').length <= 1 && freshMine.moveCount === 0) {
        await this.store.deleteRoom(myCode).catch(() => {});
      }
      if (token !== this.opToken) return;
      this.attachToRoom(target, false, token);
    } catch {
      /* 定期合併失敗不中斷等待，下一輪再試 */
    }
  }

  /**
   * 取消配對：清掉訂閱與計時器；如果目前是房主且房間裡只有自己、還沒下過棋，順手刪掉空房。
   */
  async cancel(): Promise<void> {
    this.opToken++;
    const prevCode = this.state.code;
    const wasHost = this.isHost;
    const wasSearching = this.state.status === 'searching';
    const room = this.latestRoom;

    this.clearWatchers();
    this.isHost = false;
    this.latestRoom = null;
    this.state = {
      status: 'idle',
      setupId: '',
      code: null,
      playersFound: 0,
      playersNeeded: 0,
      startedAt: null,
      error: null,
    };
    this.emit();

    if (wasSearching && wasHost && prevCode) {
      const solo = !room || (room.moveCount === 0 && room.seats.filter((s) => s.kind !== 'open').length <= 1);
      if (solo) {
        await this.store.deleteRoom(prevCode).catch(() => {});
      }
    }
  }

  /**
   * 領取已配對成功的房號，交給 CloudSession 接手；不會刪掉房間。
   */
  consumeMatchedCode(): string | null {
    if (this.state.status !== 'matched' || !this.state.code) return null;
    const code = this.state.code;
    this.opToken++;
    this.clearWatchers();
    this.isHost = false;
    this.latestRoom = null;
    this.state = {
      status: 'idle',
      setupId: '',
      code: null,
      playersFound: 0,
      playersNeeded: 0,
      startedAt: null,
      error: null,
    };
    this.emit();
    return code;
  }

  dispose(): void {
    void this.cancel();
    this.listeners.clear();
  }
}
