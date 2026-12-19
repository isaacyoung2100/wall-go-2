import type { GameState, Move } from '../engine/types';
import { createGame, isLegalMove, setupById, withMove } from '../engine';
import { AI_PROFILES, chooseMove } from '../ai';
import type { Difficulty } from '../ai';
import { PLAYER_THEMES } from '../ui/theme';
import { makeRoomCode, normalizeRoomCode } from '../net/protocol';
import { replay } from '../net/replay';
import type { MoveDoc, RoomDoc, RoomStore, SeatDoc } from '../net/roomstore';
import { BaseSession } from './types';
import type { SeatInfo, SessionView } from './types';

export type CloudIntent = { kind: 'create'; setupId: string } | { kind: 'join'; code: string };

export interface CloudOptions {
  store: RoomStore;
  clientId: string;
  name: string;
  intent: CloudIntent;
}

/** 建房時房號撞號的重試次數；房號有 32^4 ≈ 100 萬種，撞到算中獎 */
const CODE_ATTEMPTS = 8;
/** 電腦思考前的停頓，讓對手看得出來「它正在下」而不是瞬間跳一步 */
const AI_THINK_DELAY_MS = 450;
/** 電腦的棋送不出去（斷線）時，隔多久再試：從這個值開始每次加倍，到上限為止 */
const AI_RETRY_MIN_MS = 2_000;
const AI_RETRY_MAX_MS = 30_000;

/**
 * 用即時資料庫（Firestore）而不是自架伺服器的連線對局。
 *
 * 能這樣做是因為整局的狀態就是「開局設定 + 棋譜」，每個客戶端自己重播。
 * 資料庫只需要存一個陣列，不需要會下棋，也不需要一直活著的行程，
 * 所以整個遊戲可以放在 GitHub Pages 這種純靜態空間上。
 *
 * 跟自架伺服器版（OnlineSession）的差別：
 * - 沒有權威伺服器把關，改造過的客戶端能寫進不合法的棋步。但棋譜只能往後加、
 *   不能改寫，而且每個人重播時遇到不合法的一步就會停下來報錯，不會跟著算錯。
 * - 電腦對手由房主的瀏覽器代跑（資料庫不會下棋），所以房主關掉頁面，電腦就不會動。
 */
export class CloudSession extends BaseSession {
  private readonly opts: CloudOptions;
  private readonly store: RoomStore;
  private code: string | null = null;
  private room: RoomDoc | null = null;
  private mySeat = -1;
  private setupId: string;
  private game: GameState;
  private serverMoves: Move[] = [];
  /** 已經送出、還沒從資料庫繞回來的那一步；只為了讓落子的手感是即時的 */
  private optimistic: Move | null = null;
  private status = '連線中…';
  private notice: string | null = null;
  /**
   * 寫入失敗的訊息（多半是斷線）。跟 notice 分開放，因為 notice 每次重播棋譜都會被清掉，
   * 而這個要留到下一次寫入成功、或資料庫推來新棋步為止。
   */
  private sendError: string | null = null;
  /**
   * 這間房已經不能用了（房間被關閉、進不去、連不上）。設了就不會再被清掉。
   *
   * 不能只放在 notice：房間被刪的時候棋譜也跟著清空，緊接著進來的那次重播會把 notice 洗掉，
   * 畫面上就只剩「等待對手出手…」，沒有人知道房間其實已經沒了。
   */
  private fatal: string | null = null;
  private aiRetryMs = 0;
  private disposed = false;
  private unsubs: Array<() => void> = [];
  private aiTimer: ReturnType<typeof setTimeout> | null = null;
  private aiRunning = false;
  /** 後端認得的身分；Firestore 版是匿名登入的 uid，規則靠它驗房主與棋步作者 */
  private me: string;

  constructor(opts: CloudOptions) {
    super();
    this.opts = opts;
    this.store = opts.store;
    this.me = opts.clientId;
    this.setupId = opts.intent.kind === 'create' ? opts.intent.setupId : '2p4';
    this.game = createGame(setupById(this.setupId).config);
    void this.start();
  }

  // ------------------------------------------------------------ 進房

  private async start(): Promise<void> {
    try {
      this.me = (await this.store.identity?.()) ?? this.me;
      const code =
        this.opts.intent.kind === 'create'
          ? await this.createRoom(this.opts.intent.setupId)
          : normalizeRoomCode(this.opts.intent.code);

      if (this.disposed) return;

      if (this.opts.intent.kind === 'join') {
        const existing = await this.store.getRoom(code);
        if (!existing) {
          this.fail(`找不到房號 ${code}`);
          return;
        }
        this.setupId = existing.setupId;
      }

      const seat = await this.store.claimSeat(code, this.me, this.opts.name);
      if (this.disposed) return;
      if (seat < 0) {
        this.fail('這間房已經滿了');
        return;
      }

      this.code = code;
      this.mySeat = seat;
      this.watch(code);
    } catch (err) {
      this.fail(`連線失敗：${(err as Error).message}`);
    }
  }

  private async createRoom(setupId: string): Promise<string> {
    const setup = setupById(setupId);
    for (let i = 0; i < CODE_ATTEMPTS; i++) {
      const code = makeRoomCode();
      const seats: SeatDoc[] = Array.from({ length: setup.config.playerCount }, () => ({
        kind: 'open' as const,
        owner: null,
        name: '',
        difficulty: null,
      }));
      const ok = await this.store.createRoom(code, {
        setupId,
        hostId: this.me,
        seats,
        moveCount: 0,
      });
      if (ok) return code;
    }
    throw new Error('房號產生失敗，請再試一次');
  }

  private watch(code: string): void {
    this.unsubs.push(
      this.store.watchRoom(code, (room) => {
        if (this.disposed) return;
        if (!room) {
          this.fail('房間已經被關閉');
          return;
        }
        const changedSetup = room.setupId !== this.setupId;
        this.room = room;
        this.setupId = room.setupId;
        const seat = room.seats.findIndex((s) => s.owner === this.me);
        if (seat >= 0) this.mySeat = seat;
        if (changedSetup) this.optimistic = null;
        this.rebuild();
      }),
    );
    this.unsubs.push(
      this.store.watchMoves(code, (moves: MoveDoc[]) => {
        if (this.disposed) return;
        this.serverMoves = moves.map((m) =>
          m.brk !== undefined ? { from: m.from, to: m.to, wall: m.wall, brk: m.brk } : { from: m.from, to: m.to, wall: m.wall },
        );
        // 資料庫是權威的，樂觀套用的那一步到此功成身退
        this.optimistic = null;
        this.sendError = null;
        this.rebuild();
      }),
    );
  }

  private fail(message: string): void {
    this.fatal = message;
    this.notice = message;
    this.status = message;
    if (this.aiTimer !== null) clearTimeout(this.aiTimer);
    this.aiTimer = null;
    this.emit();
  }

  // ------------------------------------------------------------ 盤面

  private rebuild(): void {
    const moves = this.optimistic ? [...this.serverMoves, this.optimistic] : this.serverMoves;
    try {
      this.game = replay({ setupId: this.setupId, moves });
      this.notice = this.fatal;
    } catch (err) {
      this.notice = this.fatal ?? `棋譜無法重播：${(err as Error).message}`;
    }
    this.status = this.fatal ?? this.describeStatus();
    this.emit();
    if (!this.fatal) this.maybeRunAi();
  }

  private get ready(): boolean {
    return this.room !== null && this.room.seats.every((s) => s.kind !== 'open');
  }

  private describeStatus(): string {
    const room = this.room;
    if (!room || !this.code) return '連線中…';
    if (!this.ready) {
      const open = room.seats.filter((s) => s.kind === 'open').length;
      return `房號 ${this.code} · 還缺 ${open} 位（把房號或網址給對方）`;
    }
    return `房號 ${this.code} · 已連線`;
  }

  private get isHost(): boolean {
    return this.room !== null && this.room.hostId === this.me;
  }

  // ------------------------------------------------------------ 電腦對手（房主代跑）

  private maybeRunAi(): void {
    if (this.aiTimer !== null || this.aiRunning) return;
    if (!this.isHost || !this.ready || this.game.finished || this.optimistic) return;
    const seat = this.room?.seats[this.game.current];
    if (!seat || seat.kind !== 'ai') return;

    const difficulty = (seat.difficulty ?? 'normal') as Difficulty;
    const at = this.serverMoves.length;
    this.aiTimer = setTimeout(() => {
      this.aiTimer = null;
      // 等待期間別人可能已經重置或換了盤式，條件得重新確認一次
      if (this.disposed || !this.code || this.serverMoves.length !== at) return;
      if (!this.isHost || !this.ready || this.game.finished) return;
      const current = this.room?.seats[this.game.current];
      if (!current || current.kind !== 'ai') return;

      this.aiRunning = true;
      const result = chooseMove(this.game, { profile: AI_PROFILES[difficulty] });
      this.aiRunning = false;
      if (result) void this.push(result.move, at, true);
    }, AI_THINK_DELAY_MS + this.aiRetryMs);
  }

  /**
   * 把一步接上棋譜；被別人搶先時不覆蓋，等資料庫推新狀態過來就好。
   *
   * 寫入本身失敗（斷線、逾時）時一定要把樂觀套用的那一步收回來：不收的話，自己的畫面
   * 顯示「已經下了、等對手」，對手那邊卻根本沒收到，兩邊就這樣互等到有人重新整理。
   */
  private async push(move: Move, at: number, fromAi = false): Promise<void> {
    if (!this.code) return;
    let ok: boolean;
    try {
      ok = await this.store.appendMove(this.code, at, move, this.me);
    } catch {
      if (this.disposed) return;
      this.optimistic = null;
      if (fromAi) {
        // 電腦的棋由房主代送，沒有人會去重按，所以自己隔一陣子再試，間隔逐次拉長
        this.aiRetryMs = Math.min(AI_RETRY_MAX_MS, Math.max(AI_RETRY_MIN_MS, this.aiRetryMs * 2));
        this.sendError = '連線不穩，電腦的這一步還沒送出去，會自動再試';
      } else {
        this.sendError = '這一步沒有送出去（連線不穩），請再下一次';
      }
      this.rebuild();
      return;
    }
    if (this.disposed) return;
    this.aiRetryMs = 0;
    this.sendError = null;
    if (!ok) {
      this.optimistic = null;
      this.rebuild();
    }
  }

  /** 改房間設定的寫入：失敗時講出來，不要讓人以為按了沒反應是自己的問題 */
  private write(work: Promise<unknown>, what: string): void {
    work.then(
      () => {
        if (this.disposed || !this.sendError) return;
        this.sendError = null;
        this.emit();
      },
      () => {
        if (this.disposed) return;
        this.sendError = `${what}沒有送出去（連線不穩），請再試一次`;
        this.emit();
      },
    );
  }

  // ------------------------------------------------------------ Session 介面

  view(): SessionView {
    const seats: SeatInfo[] = (this.room?.seats ?? []).map((seat, index) => ({
      index,
      kind: seat.kind === 'open' ? 'open' : seat.kind === 'ai' ? 'ai' : index === this.mySeat ? 'human' : 'remote',
      label:
        seat.kind === 'open'
          ? '等待加入'
          : seat.name || `${PLAYER_THEMES[index % PLAYER_THEMES.length].name}方`,
      difficulty: (seat.difficulty ?? undefined) as Difficulty | undefined,
      mine: index === this.mySeat,
      connected: true,
    }));

    const myTurnNow = this.ready && this.mySeat === this.game.current && !this.game.finished;

    return {
      mode: 'online',
      game: this.game,
      setupId: this.setupId,
      seats,
      thinking: !myTurnNow && !this.game.finished,
      canUndo: false,
      canConfigure: this.isHost && this.game.turn === 0,
      host: this.isHost,
      closed: this.fatal !== null,
      roomCode: this.code,
      netStatus: this.status,
      notice: this.notice ?? this.sendError,
      emote: this.room?.emote ?? null,
    };
  }

  sendEmote(emoteId: string): void {
    if (!this.code || this.mySeat < 0) return;
    void this.store
      .updateRoom(this.code, { emote: { id: emoteId, by: this.mySeat, at: Date.now() } })
      .catch(() => {});
  }

  submit(move: Move): void {
    if (this.fatal || !this.ready || this.game.finished) return;
    if (this.mySeat !== this.game.current) return;
    if (!isLegalMove(this.game, move)) return;
    const at = this.serverMoves.length;
    this.optimistic = move;
    this.game = withMove(this.game, move);
    this.emit();
    void this.push(move, at);
  }

  undo(): void {
    this.notice = '線上對局不支援悔棋';
    this.emit();
  }

  reset(): void {
    if (!this.code || !this.isHost) {
      this.notice = '只有房主可以重新開局';
      this.emit();
      return;
    }
    this.write(this.store.resetMoves(this.code), '重新開局');
  }

  setSetup(id: string): void {
    if (!this.code || !this.isHost || this.game.turn !== 0) return;
    const players = setupById(id).config.playerCount;
    const old = this.room?.seats ?? [];
    const seats: SeatDoc[] = Array.from({ length: players }, (_, i) =>
      old[i] ?? { kind: 'open' as const, owner: null, name: '', difficulty: null },
    );
    this.write(this.store.updateRoom(this.code, { setupId: id, seats }), '換盤式');
  }

  setSeat(index: number, kind: 'human' | 'ai' | 'open', difficulty?: Difficulty): void {
    if (!this.code || !this.isHost || kind === 'human') return;
    const seats = (this.room?.seats ?? []).map((s) => ({ ...s }));
    if (!seats[index]) return;
    seats[index] =
      kind === 'ai'
        ? { kind: 'ai', owner: null, name: '電腦', difficulty: difficulty ?? 'normal' }
        : { kind: 'open', owner: null, name: '', difficulty: null };
    this.write(this.store.updateRoom(this.code, { seats }), '座位設定');
  }

  leave(): void {
    this.dispose();
  }

  /**
   * 離開時把座位讓出來，留在房裡的人才看得到「有人離開了」，房主也才能把空位補成電腦。
   *
   * 只在「主動離開」時做（dispose 是使用者按了離開房間、或換去別的模式）。
   * 直接關分頁、斷線都不會走到這裡——那些情況座位照樣留著，重新整理或再開連結就回到原位。
   *
   * 房主獨自一人、還沒下過棋的房間會整間刪掉（見 deleteIfAbandoned），不必另外讓座。
   */
  private releaseMySeat(): void {
    const code = this.code;
    const room = this.room;
    if (!code || !room || this.mySeat < 0) return;
    if (!room.seats.some((s) => s.owner === this.me)) return;
    void this.store.releaseSeat(code, this.me).catch(() => {});
  }

  /**
   * 房主離開一間「沒人來、也還沒下過棋」的房間時，順手把它刪掉。
   *
   * 不這樣做的話，每按一次「建立房間」就會在資料庫裡留下一筆永遠清不掉的文件
   * ——試開的、朋友沒來的、按錯的，全部堆著。
   *
   * 三個條件缺一不可，因為刪掉是不可逆的：
   * - 我是房主：別人的房間不歸我管。
   * - 一步棋都還沒下：下過就是有內容的對局，不能因為有人離開就消失。
   * - 沒有別人佔著座位：有人在等我，刪掉會讓對方的畫面整個消失。
   *
   * 失敗就算了（例如舊版規則還沒放行刪除）——房間留著頂多是佔一點空間，
   * 為了清垃圾而讓「離開房間」這個動作失敗或卡住才是本末倒置。
   */
  private deleteIfAbandoned(): boolean {
    const code = this.code;
    const room = this.room;
    if (!code || !room || !this.isHost) return false;
    if (this.serverMoves.length > 0) return false;
    if (room.seats.some((s) => s.owner !== null && s.owner !== this.me)) return false;
    void this.store.deleteRoom(code).catch(() => {});
    return true;
  }

  override dispose(): void {
    if (this.disposed) return;
    // 要趕在把狀態清掉之前判斷，不然就不知道自己是不是房主了
    if (!this.deleteIfAbandoned()) this.releaseMySeat();
    this.disposed = true;
    if (this.aiTimer !== null) clearTimeout(this.aiTimer);
    this.aiTimer = null;
    for (const un of this.unsubs) un();
    this.unsubs = [];
    super.dispose();
  }
}
