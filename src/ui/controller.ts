import type { Cell, GameState, Move, WallId } from '../engine/types';
import {
  CIRCLE,
  CLASSIC,
  NO_WALL,
  SQUARE,
  SETUPS,
  breakableReach,
  breaksLeft,
  components,
  draftingNow,
  isTerminal,
  legalWalls,
  pawnsOf,
  reachable,
  score,
  setupById,
  wallsLeft,
  winners,
} from '../engine';
import { AI_PROFILES, estimate, influenceMap } from '../ai';
import type { Difficulty } from '../ai';
import { normalizeRoomCode } from '../net/protocol';
import { LocalSession } from '../session/local';
import { loadPlayerName, savePlayerName } from '../session/online';
import { createOnlineSession, onlineAvailable } from '../session/connect';
import type { Session, SessionView } from '../session/types';
import { lastMoveOf } from '../session/types';
import { themeOf } from './theme';
import type { BoardLayout } from './layout';
import { cellAtPoint, computeLayout, wallAtPoint } from './layout';
import { MOVE_ANIM_DURATION_MS, draw } from './render';
import type { BoardView, MoveAnimation } from './render';
import { mountSetupCards } from './setup-cards';
import type { SetupPickerHandle } from './setup-cards';

interface Elements {
  app: HTMLElement;
  pieceGuide: HTMLElement;
  turnBanner: HTMLElement;
  stepFlow: HTMLElement;
  draftTray: HTMLElement;
  canvas: HTMLCanvasElement;
  boardWrap: HTMLElement;
  status: HTMLElement;
  hint: HTMLElement;
  breakWall: HTMLButtonElement;
  turnCounter: HTMLElement;
  territoryBar: HTMLElement;
  scores: HTMLElement;
  setupPicker: HTMLElement;
  seats: HTMLElement;
  newGame: HTMLButtonElement;
  undo: HTMLButtonElement;
  influence: HTMLButtonElement;
  result: HTMLElement;
  gameLayout: HTMLElement;
  startView: HTMLElement;
  homeStep: HTMLElement;
  setupStep: HTMLElement;
  lobbyStep: HTMLElement;
  pickOnline: HTMLButtonElement;
  pickLocal: HTMLButtonElement;
  pickAi: HTMLButtonElement;
  backHome: HTMLButtonElement;
  setupTitle: HTMLElement;
  setupSub: HTMLElement;
  seatsBlock: HTMLElement;
  nameBlock: HTMLElement;
  startGame: HTMLButtonElement;
  joinBlock: HTMLElement;
  orLine: HTMLElement;
  inviteUrl: HTMLElement;
  shareLink: HTMLButtonElement;
  lobbySeats: HTMLElement;
  gameRoom: HTMLElement;
  gameRoomCode: HTMLElement;
  gameCopyLink: HTMLButtonElement;
  gameLeave: HTMLButtonElement;
  backMenu: HTMLButtonElement;
  playerName: HTMLInputElement;
  createRoom: HTMLButtonElement;
  joinCode: HTMLInputElement;
  joinRoom: HTMLButtonElement;
  roomCode: HTMLElement;
  copyLink: HTMLButtonElement;
  leaveRoom: HTMLButtonElement;
  netStatus: HTMLElement;
  netNotice: HTMLElement;
}

type Screen = 'home' | 'setup' | 'lobby' | 'game';

interface ActiveAnim {
  move: Move;
  startedAt: number;
  mover: number;
  placed: boolean;
}

export class Controller {
  private readonly el: Elements;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly setupPicker: SetupPickerHandle;

  private session!: Session;
  private layout: BoardLayout;
  private setupId = SETUPS[0].id;

  private selected: Cell | null = null;
  private pendingTo: Cell | null = null;
  private breakMode = false;
  private pendingBreak: WallId | null = null;
  private reachCells: Cell[] = [];
  /** 上一次畫面更新時是不是在布子階段，用來知道什麼時候該清掉整盤的布子高亮 */
  private draftHighlightOn = false;
  private wallChoices: WallId[] = [];
  private breakWallChoices: WallId[] = [];
  private hoverCell = -1;
  private hoverWall = -1;
  private hoverBreakWall = -1;
  private showInfluence = true;
  private raf: number | null = null;
  private seenTurn = -1;
  private seenMode = '';
  private seatSignature = '';
  private guideSignature = '';
  private activeAnim: ActiveAnim | null = null;
  private screen: Screen = 'home';
  private pendingMode: 'local' | 'ai' | 'online' = 'local';

  constructor(el: Elements) {
    this.el = el;
    const ctx = el.canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d context unavailable');
    this.ctx = ctx;
    this.layout = computeLayout(7, 640);

    this.setupPicker = mountSetupCards(el.setupPicker, this.setupId, (id) => {
      if (id === this.setupId && this.session.view().setupId === id) return;
      this.setupId = id;
      this.session.setSetup(id);
      // setSetup 會把座位打回預設（0 號是人、其餘電腦），所以在設定頁改盤式之後
      // 要把這個模式該有的座位再套一次，否則「同一台裝置」會莫名多出電腦對手。
      if (this.screen === 'setup' && this.pendingMode !== 'online') this.applySeatDefaults();
    });

    this.wireEvents();
    this.el.playerName.value = loadPlayerName();
    if (!navigator.share) {
      this.el.shareLink.classList.add('hidden');
      this.el.copyLink.classList.add('primary', 'wide');
    }

    this.useLocal();
    const invited = new URLSearchParams(location.search).get('room');
    if (invited) {
      const code = normalizeRoomCode(invited);
      this.el.joinCode.value = code;
      this.enterSetup('online', code);
    } else {
      this.showScreen('home');
    }
  }

  // ------------------------------------------------------------ 畫面切換

  private showScreen(next: Screen): void {
    this.screen = next;
    this.el.startView.classList.toggle('hidden', next === 'game');
    this.el.gameLayout.classList.toggle('hidden', next !== 'game');
    this.el.homeStep.classList.toggle('hidden', next !== 'home');
    this.el.setupStep.classList.toggle('hidden', next !== 'setup');
    this.el.lobbyStep.classList.toggle('hidden', next !== 'lobby');
    if (next === 'game') this.resize();
    this.refresh();
  }

  /** 從首頁的某張模式卡進到設定頁；帶 joinCode 就是朋友點邀請連結進來的 */
  private enterSetup(mode: 'local' | 'ai' | 'online', joinCode = ''): void {
    this.pendingMode = mode;
    const online = mode === 'online';
    const joining = online && joinCode.length >= 4;
    this.el.setupTitle.textContent = joining
      ? `加入房間 ${joinCode}`
      : online
        ? '和朋友線上對戰'
        : mode === 'ai'
          ? '自己跟電腦下'
          : '同一台裝置';
    this.el.setupSub.textContent = joining
      ? '朋友邀你一起下，填個暱稱就能進去。'
      : online
        ? '先選規則，開好房間後把連結傳給朋友。'
        : '先選規則，再決定每個位子坐的是人還是電腦。';
    this.el.setupPicker.classList.toggle('hidden', joining);
    this.el.seatsBlock.classList.toggle('hidden', online);
    this.el.nameBlock.classList.toggle('hidden', !online);
    this.el.startGame.classList.toggle('hidden', online);
    this.el.createRoom.classList.toggle('hidden', !online || joining);
    this.el.joinBlock.classList.toggle('hidden', !online);
    this.el.orLine.classList.toggle('hidden', joining);
    this.el.joinRoom.textContent = joining ? `加入 ${joinCode}` : '加入';
    this.el.netNotice.classList.add('hidden');
    if (online && !onlineAvailable()) {
      this.showNotice(
        '這個版本沒有設定連線方式，所以不能跟別的裝置連線對戰。' +
          '同一台裝置的多人對戰與電腦對手都正常可用。',
      );
    }
    if (!online) this.applySeatDefaults();
    this.showScreen('setup');
  }

  /** 「同一台裝置」全部是人，「自己跟電腦下」只有第一個位子是人 */
  private applySeatDefaults(): void {
    const count = this.session.view().seats.length;
    for (let i = 0; i < count; i++) {
      if (this.pendingMode === 'ai') this.session.setSeat(i, i === 0 ? 'human' : 'ai', 'normal');
      else this.session.setSeat(i, 'human');
    }
  }

  private leaveRoom(): void {
    history.replaceState(null, '', location.pathname);
    this.el.netNotice.classList.add('hidden');
    this.pendingMode = 'local';
    this.useLocal();
    this.showScreen('home');
  }

  // ------------------------------------------------------------ session 切換

  private adopt(session: Session): void {
    this.session?.dispose();
    this.session = session;
    this.clearSelection();
    this.activeAnim = null;
    this.seenTurn = -1;
    this.seatSignature = '';
    session.onChange(() => this.onSessionChange());
    this.resize();
    this.refresh();
  }

  private useLocal(): void {
    this.adopt(new LocalSession(this.setupId));
  }

  private useOnline(intent: { kind: 'create'; setupId: string } | { kind: 'join'; code: string }): boolean {
    const name = this.el.playerName.value.trim().slice(0, 12);
    savePlayerName(name);
    const session = createOnlineSession(name || '玩家', intent);
    if (!session) {
      this.showNotice('這個版本沒有設定連線方式，無法線上對戰');
      return false;
    }
    this.adopt(session);
    return true;
  }

  private onSessionChange(): void {
    const view = this.session.view();
    if (view.game.turn !== this.seenTurn || view.mode !== this.seenMode) {
      if (view.mode === this.seenMode && this.seenTurn >= 0 && view.game.turn === this.seenTurn + 1) {
        const last = lastMoveOf(view.game);
        if (last) {
          const placed = view.game.turn <= view.game.config.draftOrder.length;
          const mover = view.game.owner[last.to] >= 0 ? view.game.owner[last.to] : 0;
          this.activeAnim = { move: last, startedAt: performance.now(), mover, placed };
        }
      } else {
        this.activeAnim = null;
      }
      this.clearSelection();
      this.seenTurn = view.game.turn;
      this.seenMode = view.mode;
      this.resize();
    }
    this.refresh();
  }

  // ------------------------------------------------------------ 初始化

  private wireEvents(): void {
    const { canvas } = this.el;
    canvas.addEventListener('pointermove', (ev) => this.onPointerMove(ev));
    canvas.addEventListener('pointerleave', () => {
      this.hoverCell = -1;
      this.hoverWall = -1;
      this.hoverBreakWall = -1;
      this.render();
    });
    canvas.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      this.onPointerDown(ev);
    });

    this.el.breakWall.addEventListener('click', () => this.toggleBreakMode());
    this.el.newGame.addEventListener('click', () => this.session.reset());
    this.el.undo.addEventListener('click', () => this.session.undo());
    this.el.influence.addEventListener('click', () => {
      this.showInfluence = !this.showInfluence;
      this.refresh();
    });

    const backToLocal = (mode: 'local' | 'ai') => {
      if (this.session.view().mode === 'online') this.useLocal();
      this.enterSetup(mode);
    };
    this.el.pickLocal.addEventListener('click', () => backToLocal('local'));
    this.el.pickAi.addEventListener('click', () => backToLocal('ai'));
    this.el.pickOnline.addEventListener('click', () => this.enterSetup('online'));
    this.el.backHome.addEventListener('click', () => this.showScreen('home'));
    this.el.backMenu.addEventListener('click', () => {
      if (this.session.view().mode === 'online') this.leaveRoom();
      else this.showScreen('home');
    });

    this.el.startGame.addEventListener('click', () => {
      if (this.session.view().mode === 'online') this.useLocal();
      this.session.reset();
      this.showScreen('game');
    });

    this.el.createRoom.addEventListener('click', () => {
      if (this.useOnline({ kind: 'create', setupId: this.setupId })) this.showScreen('lobby');
    });
    this.el.joinRoom.addEventListener('click', () => {
      const code = normalizeRoomCode(this.el.joinCode.value);
      if (code.length < 4) {
        this.showNotice('請輸入 4 碼房號');
        return;
      }
      if (this.useOnline({ kind: 'join', code })) this.showScreen('lobby');
    });
    this.el.joinCode.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') this.el.joinRoom.click();
    });
    this.el.leaveRoom.addEventListener('click', () => this.leaveRoom());
    this.el.gameLeave.addEventListener('click', () => this.leaveRoom());
    this.el.copyLink.addEventListener('click', () => this.copyInvite(this.el.copyLink));
    this.el.gameCopyLink.addEventListener('click', () => this.copyInvite(this.el.gameCopyLink));
    this.el.shareLink.addEventListener('click', () => this.shareInvite());

    window.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        this.clearSelection();
        this.refresh();
      }
      if ((ev.key === 'u' || ev.key === 'U') && document.activeElement?.tagName !== 'INPUT') this.session.undo();
    });

    new ResizeObserver(() => this.resize()).observe(this.el.boardWrap);
    window.addEventListener('resize', () => this.resize());
  }

  private inviteLink(code: string): string {
    return `${location.origin}${location.pathname}?room=${code}`;
  }

  private async copyInvite(btn: HTMLButtonElement): Promise<void> {
    const code = this.session.view().roomCode;
    if (!code) return;
    const link = this.inviteLink(code);
    const label = btn.textContent ?? '複製連結';
    try {
      await navigator.clipboard.writeText(link);
      btn.textContent = '已複製！';
      window.setTimeout(() => (btn.textContent = label), 1600);
    } catch {
      this.showNotice(link);
    }
  }

  /** 手機上走系統分享面板，直接丟進 LINE 或訊息；桌機沒有這個 API 就退回複製 */
  private async shareInvite(): Promise<void> {
    const code = this.session.view().roomCode;
    if (!code) return;
    if (!navigator.share) {
      await this.copyInvite(this.el.shareLink);
      return;
    }
    try {
      await navigator.share({
        title: '圍牆棋 Wall Go II',
        text: `來下一盤圍牆棋，房號 ${code}`,
        url: this.inviteLink(code),
      });
    } catch {
      // 使用者按取消也會走到這裡，不必提示什麼
    }
  }

  private showNotice(text: string): void {
    this.el.netNotice.textContent = text;
    this.el.netNotice.classList.remove('hidden');
  }

  // ------------------------------------------------------------ 版面

  private resize(): void {
    if (this.screen !== 'game') return;
    const view = this.session?.view();
    const size = view?.game.config.size ?? 7;
    // .board-wrap 在寬版面是 flex 的一格，高度由版面分配、不隨畫布改變，
    // 所以直接量它就好——不必再用 innerHeight 減一個猜出來的常數，
    // 那個常數每次上面多一條列就會失準，正是棋盤會被擠到畫面外的原因。
    const wrap = this.el.boardWrap;
    const pad = 20;
    // 寬度要量外層的 .board-stage，不能量外框：外框是置中的 flex 項目，
    // 寬度由畫布撐出來，拿它回推畫布大小會互相鎖死在最小值。
    // 高度則相反——外框是 flex: 1，高度由版面分配，跟畫布無關，量它才準。
    const availWidth = (wrap.parentElement?.clientWidth || 660) - pad;
    const availHeight = (wrap.clientHeight || 660) - pad;
    const wide = window.innerWidth >= 980;
    const available = wide
      ? Math.min(availWidth, availHeight, 720)
      : Math.min(availWidth, 720);
    this.layout = computeLayout(size, Math.max(280, available));
    const dpr = window.devicePixelRatio || 1;
    const { canvas } = this.el;
    canvas.width = Math.round(this.layout.extent * dpr);
    canvas.height = Math.round(this.layout.extent * dpr);
    canvas.style.width = `${this.layout.extent}px`;
    canvas.style.height = `${this.layout.extent}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 讓上方指揮列與布子匣的寬度跟棋盤外框精準切齊
    const outerWidth = `${this.layout.extent + 22}px`;
    this.el.turnBanner.style.maxWidth = outerWidth;

    this.render();
  }

  private pointerPos(ev: PointerEvent): { x: number; y: number } {
    const rect = this.el.canvas.getBoundingClientRect();
    return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
  }

  // ------------------------------------------------------------ 互動

  private get game(): GameState {
    return this.session.view().game;
  }

  private get myTurn(): boolean {
    const view = this.session.view();
    if (view.game.finished) return false;
    const seat = view.seats[view.game.current];
    return !!seat?.mine && !view.thinking;
  }

  private canBreakNow(): boolean {
    if (!this.myTurn) return false;
    const game = this.game;
    if (draftingNow(game)) return false;
    return breaksLeft(game, game.current) > 0;
  }

  private toggleBreakMode(): void {
    if (!this.canBreakNow()) return;
    this.breakMode = !this.breakMode;
    this.pendingBreak = null;
    this.pendingTo = null;
    this.wallChoices = [];

    if (this.breakMode) {
      if (this.selected !== null) {
        this.loadBreakWallsFor(this.selected);
      } else {
        this.loadAllBreakWalls();
      }
    } else {
      this.breakWallChoices = [];
      this.hoverBreakWall = -1;
      if (this.selected !== null) {
        this.reachCells = reachable(this.game, this.selected);
      } else {
        this.reachCells = [];
      }
    }
    this.refresh();
  }

  private loadBreakWallsFor(cell: Cell): void {
    const map = breakableReach(this.game, cell);
    this.breakWallChoices = [...map.keys()];
    this.reachCells = [];
  }

  private loadAllBreakWalls(): void {
    const seen = new Set<WallId>();
    for (const pawn of pawnsOf(this.game, this.game.current)) {
      for (const wall of breakableReach(this.game, pawn).keys()) seen.add(wall);
    }
    this.breakWallChoices = [...seen];
    this.reachCells = [];
  }

  private onPointerMove(ev: PointerEvent): void {
    const { x, y } = this.pointerPos(ev);
    const prevCell = this.hoverCell;
    const prevWall = this.hoverWall;
    const prevBreak = this.hoverBreakWall;
    this.hoverWall = this.wallChoices.length > 0 ? wallAtPoint(this.layout, this.wallChoices, x, y) : -1;
    this.hoverBreakWall =
      this.pendingTo === null && this.breakWallChoices.length > 0
        ? wallAtPoint(this.layout, this.breakWallChoices, x, y)
        : -1;
    this.hoverCell = this.hoverWall >= 0 || this.hoverBreakWall >= 0 ? -1 : cellAtPoint(this.layout, x, y);
    if (this.hoverCell !== prevCell || this.hoverWall !== prevWall || this.hoverBreakWall !== prevBreak) {
      this.render();
    }
  }

  private onPointerDown(ev: PointerEvent): void {
    if (!this.myTurn) return;
    const { x, y } = this.pointerPos(ev);

    if (draftingNow(this.game)) {
      const cell = cellAtPoint(this.layout, x, y);
      if (cell >= 0 && this.game.owner[cell] === -1) {
        this.commit({ from: cell, to: cell, wall: NO_WALL });
      }
      return;
    }

    if (this.pendingTo !== null) {
      const wall = wallAtPoint(this.layout, this.wallChoices, x, y);
      if (wall >= 0) {
        const move: Move =
          this.pendingBreak !== null
            ? { from: this.selected as Cell, to: this.pendingTo, wall, brk: this.pendingBreak }
            : { from: this.selected as Cell, to: this.pendingTo, wall };
        this.commit(move);
        return;
      }
      const cell = cellAtPoint(this.layout, x, y);
      if (cell === this.pendingTo) return;
      this.clearSelection();
      this.handleSelection(cell);
      this.refresh();
      return;
    }

    if (this.breakMode && this.breakWallChoices.length > 0) {
      const bw = wallAtPoint(this.layout, this.breakWallChoices, x, y);
      if (bw >= 0) {
        this.pickBreakWall(bw);
        this.refresh();
        return;
      }
    }

    this.handleSelection(cellAtPoint(this.layout, x, y));
    this.refresh();
  }

  private pickBreakWall(wall: WallId): void {
    const game = this.game;
    let pawn = this.selected;
    if (pawn === null || !breakableReach(game, pawn).has(wall)) {
      pawn = pawnsOf(game, game.current).find((p) => breakableReach(game, p).has(wall)) ?? null;
    }
    if (pawn === null) return;
    this.selected = pawn;
    this.pendingBreak = wall;
    this.pendingTo = null;
    this.wallChoices = [];
    const map = breakableReach(game, pawn);
    this.breakWallChoices = [...map.keys()];
    this.reachCells = map.get(wall) ?? [];
  }

  private handleSelection(cell: Cell): void {
    const game = this.game;
    if (cell < 0) {
      this.clearSelection();
      return;
    }
    if (game.owner[cell] === game.current) {
      if (this.breakMode) {
        this.selected = cell;
        this.pendingBreak = null;
        this.pendingTo = null;
        this.wallChoices = [];
        this.loadBreakWallsFor(cell);
        return;
      }
      if (this.selected === cell) {
        if (game.config.allowStay) this.setPending(cell);
        else this.clearSelection();
      } else {
        this.select(cell);
      }
      return;
    }
    if (this.selected !== null && this.reachCells.includes(cell)) {
      this.setPending(cell);
      return;
    }
    this.clearSelection();
  }

  private select(cell: Cell): void {
    this.selected = cell;
    this.pendingTo = null;
    this.pendingBreak = null;
    this.wallChoices = [];
    this.breakWallChoices = [];
    this.reachCells = reachable(this.game, cell);
  }

  private setPending(cell: Cell): void {
    this.pendingTo = cell;
    this.wallChoices = legalWalls(this.game, cell, this.pendingBreak ?? NO_WALL);
    this.reachCells = [];
    if (this.wallChoices.length === 0) this.clearSelection();
  }

  private clearSelection(): void {
    this.selected = null;
    this.pendingTo = null;
    this.breakMode = false;
    this.pendingBreak = null;
    this.reachCells = [];
    this.wallChoices = [];
    this.breakWallChoices = [];
    this.hoverWall = -1;
    this.hoverBreakWall = -1;
  }

  private commit(move: Move): void {
    this.clearSelection();
    this.session.submit(move);
    this.refresh();
  }

  // ------------------------------------------------------------ 畫面更新

  private refresh(): void {
    const view = this.session.view();
    if (this.screen === 'lobby' && view.roomCode) {
      // 線上房沒有「房主按開始」這一步——規則與資料格式都不需要為它改動。
      // 人到齊（沒有空位了）或是已經有人下過棋，就自動把棋盤拉出來。
      const filled = view.seats.every((seat) => seat.kind !== 'open');
      if (filled || view.game.turn > 0) {
        this.showScreen('game');
        return;
      }
    }
    this.seenTurn = view.game.turn;
    this.seenMode = view.mode;
    this.syncDraftHighlight(view);
    this.updateHud(view);
    this.render();
  }

  private syncDraftHighlight(view: SessionView): void {
    const game = view.game;
    if (draftingNow(game) && !game.finished && view.seats[game.current]?.mine && !view.thinking) {
      const cells: Cell[] = [];
      for (let i = 0; i < game.owner.length; i++) if (game.owner[i] === -1) cells.push(i);
      this.reachCells = cells;
      this.wallChoices = [];
      this.breakWallChoices = [];
      this.breakMode = false;
      this.pendingBreak = null;
      this.selected = null;
      this.pendingTo = null;
    } else if (draftingNow(game)) {
      this.clearSelection();
    } else if (this.draftHighlightOn) {
      // 剛從布子階段離開（下完最後一手，或換成沒有布子的盤式）。
      // 布子時整盤空格都是「可達格」，不清掉的話會原封不動帶進行棋階段，
      // 變成每個空格都亮一顆點——換到原版四人時整盤都是點就是這樣來的。
      this.clearSelection();
    }
    this.draftHighlightOn = draftingNow(game) && !game.finished;
  }

  private render(): void {
    if (!this.session) return;
    const sessionView = this.session.view();
    const game = sessionView.game;
    const now = performance.now();
    let moveAnim: MoveAnimation | null = null;
    if (this.activeAnim) {
      const elapsedMs = now - this.activeAnim.startedAt;
      if (elapsedMs < MOVE_ANIM_DURATION_MS) {
        moveAnim = {
          move: this.activeAnim.move,
          elapsedMs,
          mover: this.activeAnim.mover,
          placed: this.activeAnim.placed,
        };
      } else {
        this.activeAnim = null;
      }
    }

    const activeDraftKind =
      draftingNow(game) && !game.finished && sessionView.seats[game.current]?.mine && !sessionView.thinking
        ? (game.config.draftKinds?.[game.turn] ?? CLASSIC)
        : null;

    const { compOf, list } = components(game);
    const view: BoardView = {
      game,
      layout: this.layout,
      selected: this.selected,
      pendingTo: this.pendingTo,
      pendingBreak: this.pendingBreak,
      draftKind: activeDraftKind,
      reachable: this.reachCells,
      wallChoices: this.wallChoices,
      breakWallChoices: this.breakWallChoices,
      hoverCell: this.hoverCell,
      hoverWall: this.hoverWall,
      hoverBreakWall: this.hoverBreakWall,
      showInfluence: this.showInfluence,
      lastMove: lastMoveOf(game),
      moveAnim,
      compOf,
      compOwners: list.map((c) => c.owners),
      influence: influenceMap(game),
      pulse: now,
    };
    draw(this.ctx, view);

    const needsLoop =
      this.wallChoices.length > 0 || this.breakWallChoices.length > 0 || moveAnim !== null;
    if (needsLoop && this.raf === null) {
      this.raf = window.requestAnimationFrame(() => {
        this.raf = null;
        this.render();
      });
    }
  }

  private updateHud(view: SessionView): void {
    const game = view.game;
    const breakdown = score(game);
    const est = estimate(game, new Array<number>(game.config.playerCount).fill(0));
    const activeTheme = themeOf(game.current);

    this.el.app.style.setProperty('--turn-color', game.finished ? '#94a3b8' : activeTheme.base);

    this.renderPieceGuide(view.setupId);
    this.renderDraftTray(view);
    this.renderStepFlow(view);
    this.renderTerritoryBar(game, breakdown.scores, est);
    this.renderScores(view, breakdown.scores, est);
    this.renderSeats(view);
    this.renderNet(view);
    this.renderBreakButton(view);

    this.setupPicker.update(view.setupId, !view.canConfigure);
    this.el.newGame.disabled = view.mode === 'online' && !view.canConfigure && !game.finished;
    this.el.undo.disabled = !view.canUndo;
    this.el.influence.classList.toggle('toggled', this.showInfluence);

    this.el.turnCounter.textContent = draftingNow(game)
      ? `布子 ${game.turn}/${game.config.draftOrder.length}`
      : `TURN ${game.turn}`;

    if (game.finished) {
      this.renderResult(view, breakdown.scores, breakdown.neutral);
      return;
    }
    this.el.result.classList.add('hidden');

    const seat = view.seats[game.current];
    const soleSeat = seat?.mine && view.seats.filter((x) => x.mine).length === 1;
    const turnLabel = soleSeat ? '輪到你' : `${this.nameOf(view, game.current)} 的回合`;
    this.el.status.replaceChildren(this.dot(activeTheme.base), document.createTextNode(` ${turnLabel}`));
    this.el.hint.textContent = this.hintFor(view, seat?.kind);
  }

  /** 頂部右上角的棋種走法速覽膠囊（隨目前盤式是 II 或原版自動切換） */
  private renderPieceGuide(setupId: string): void {
    const isSequel = setupById(setupId).isSequel;
    const sig = isSequel ? 'ii' : 'classic';
    if (sig === this.guideSignature) return;
    this.guideSignature = sig;

    this.el.pieceGuide.replaceChildren();
    if (isSequel) {
      this.el.pieceGuide.append(
        this.guidePill('square', '方形', '直走 1–2 格（不可轉彎）'),
        this.guidePill('circle', '圓形', '走 1 格可轉 90°（可到斜角）'),
      );
    } else {
      this.el.pieceGuide.append(this.guidePill('circle', '原版棋子', '移動 0–2 格（可轉彎／原地）· 每人 20 牆'));
    }
  }

  private guidePill(shape: 'square' | 'circle', title: string, desc: string): HTMLElement {
    const pill = document.createElement('div');
    pill.className = 'guide-pill';
    const icon = document.createElement('span');
    icon.className = `token-icon ${shape}`;
    const text = document.createElement('span');
    const bold = document.createElement('b');
    bold.textContent = title;
    text.append(bold, document.createTextNode(` ${desc}`));
    pill.append(icon, text);
    return pill;
  }

  /**
   * 棋盤正上方的「開場布子匣」：
   * 把各方手上「還沒擺上棋盤的方形／圓形棋子」直接列出來，
   * 徹底解決「開局只看到盤上 2 圓、不知道 2 方在哪」的疑惑。
   */
  private renderDraftTray(view: SessionView): void {
    const game = view.game;
    if (!draftingNow(game) || game.finished) {
      this.el.draftTray.classList.add('hidden');
      return;
    }
    this.el.draftTray.classList.remove('hidden');

    // 「這手要放什麼」提示文字已經寫得很清楚了，這裡只列各方手上還沒擺的棋子
    const hands = document.createElement('div');
    hands.className = 'draft-hands';

    let highlightedNext = false;
    for (let p = 0; p < game.config.playerCount; p++) {
      const remaining: Array<{ kind: number; isImmediateNext: boolean }> = [];
      for (let i = game.turn; i < game.config.draftOrder.length; i++) {
        if (game.config.draftOrder[i] !== p) continue;
        const isImmediateNext = !highlightedNext && i === game.turn;
        if (isImmediateNext) highlightedNext = true;
        remaining.push({ kind: game.config.draftKinds?.[i] ?? CLASSIC, isImmediateNext });
      }

      const hand = document.createElement('div');
      hand.className = `draft-hand${p === game.current ? ' active' : ''}`;
      const who = document.createElement('span');
      who.textContent = `${this.nameOf(view, p)}待放`;
      const tokens = document.createElement('span');
      tokens.className = 'draft-hand-tokens';
      if (remaining.length === 0) {
        const done = document.createElement('small');
        done.textContent = '已放完';
        tokens.append(done);
      } else {
        for (const item of remaining) {
          tokens.append(this.makeTokenIcon(p, item.kind, true, item.isImmediateNext));
        }
      }
      hand.append(who, tokens);
      hands.append(hand);
    }

    this.el.draftTray.replaceChildren(hands);
  }

  /** 行棋階段的三步驟進度指示（① 選棋 → ② 移動 → ③ 蓋牆） */
  private renderStepFlow(view: SessionView): void {
    const game = view.game;
    if (game.finished || draftingNow(game) || !this.myTurn) {
      this.el.stepFlow.replaceChildren();
      return;
    }

    const steps = this.breakMode
      ? ['1 選破牆', '2 穿缺口', '3 蓋新牆']
      : ['1 選棋', '2 移動', '3 蓋牆'];
    let activeStep = 0;
    if (this.pendingTo !== null) activeStep = 2;
    else if (this.breakMode ? this.pendingBreak !== null : this.selected !== null) activeStep = 1;

    const nodes = steps.map((label, idx) => {
      const pill = document.createElement('span');
      pill.className = `step-pill${idx === activeStep ? ' active' : idx < activeStep ? ' done' : ''}`;
      pill.textContent = label;
      return pill;
    });
    this.el.stepFlow.replaceChildren(...nodes);
  }

  private makeTokenIcon(player: number, kind: number, dashed: boolean, nextUp = false): HTMLSpanElement {
    const el = document.createElement('span');
    const shape = kind === SQUARE ? 'square' : 'circle';
    el.className = `token-icon ${shape}${dashed ? ' dashed' : ''}${nextUp ? ' next-up' : ''}`;
    el.style.setProperty('--token-color', themeOf(player).base);
    el.title = `${dashed ? '待布子：' : '盤上：'}${kindName(kind)}`;
    return el;
  }

  private renderBreakButton(view: SessionView): void {
    const game = view.game;
    const hasBreakRule = (game.config.breakBudget ?? 0) > 0;
    this.el.breakWall.classList.toggle('hidden', !hasBreakRule);
    if (!hasBreakRule) return;

    const left = breaksLeft(game, game.current);
    const usable = this.canBreakNow() && this.hasAnyBreakableWall(game, game.current);
    this.el.breakWall.classList.toggle('active', this.breakMode);
    this.el.breakWall.setAttribute('aria-pressed', String(this.breakMode));

    if (game.finished) {
      this.el.breakWall.disabled = true;
      this.el.breakWall.textContent = '⚡ 破牆';
      return;
    }
    if (draftingNow(game)) {
      this.el.breakWall.disabled = true;
      this.el.breakWall.textContent = `⚡ 破牆 ×${left}`;
      return;
    }
    if (left <= 0) {
      this.el.breakWall.disabled = true;
      this.el.breakWall.textContent = '⚡ 破牆已用';
      return;
    }
    this.el.breakWall.disabled = !usable && !this.breakMode;
    this.el.breakWall.textContent = this.breakMode ? '⚡ 取消破牆' : `⚡ 破牆（剩 ${left}）`;
    this.el.breakWall.title = usable
      ? '破掉擋住這一步路徑的牆並穿過去（每人整局一次）'
      : '目前沒有擋路的牆可以破';
  }

  private hasAnyBreakableWall(game: GameState, player: number): boolean {
    if (breaksLeft(game, player) <= 0) return false;
    for (const pawn of pawnsOf(game, player)) {
      if (breakableReach(game, pawn).size > 0) return true;
    }
    return false;
  }

  private renderTerritoryBar(game: GameState, scores: number[], est: number[]): void {
    const total = game.config.size * game.config.size;
    const nodes: HTMLElement[] = [];
    for (let p = 0; p < game.config.playerCount; p++) {
      const val = game.finished ? scores[p] : Math.max(scores[p], est[p]);
      if (val <= 0) continue;
      const seg = document.createElement('span');
      seg.className = 'territory-seg';
      seg.style.width = `${(val / total) * 100}%`;
      seg.style.background = themeOf(p).base;
      seg.style.opacity = scores[p] > 0 || game.finished ? '0.95' : '0.45';
      nodes.push(seg);
    }
    this.el.territoryBar.replaceChildren(...nodes);
  }

  private dot(color: string): HTMLSpanElement {
    const el = document.createElement('span');
    el.className = 'dot';
    el.style.background = color;
    return el;
  }

  private nameOf(view: SessionView, index: number): string {
    const seat = view.seats[index];
    const soleController = view.seats.filter((s) => s.mine).length === 1;
    if (seat?.mine && soleController) return '你';
    return seat?.label ?? `${themeOf(index).name}方`;
  }

  private hintFor(view: SessionView, kind: string | undefined): string {
    if (view.mode === 'online' && view.roomCode && view.seats.some((s) => s.kind === 'open')) {
      return '有人離開了 —— 把邀請連結再傳一次，或把空位改成電腦';
    }
    if (kind === 'ai') return '電腦思考中…';
    if (kind === 'remote') return '等待對手出手…';
    if (!view.seats[view.game.current]?.mine) return '等待這一方出手…';
    if (draftingNow(view.game)) {
      const game = view.game;
      const nowKind = game.config.draftKinds?.[game.turn];
      const mine = game.config.draftOrder.filter((p, i) => i >= game.turn && p === game.current).length;
      const who = this.nameOf(view, game.current);
      return `點棋盤任一空格放下手上的「${kindName(nowKind)}」（${who}還剩 ${mine} 枚待放）`;
    }
    if (this.pendingTo !== null) {
      return this.pendingBreak !== null
        ? '破牆後仍須蓋牆：選一道亮起的邊蓋下去（點旁邊可取消）'
        : '選一道亮起的邊蓋牆（點旁邊可取消）';
    }
    if (this.breakMode) {
      if (this.pendingBreak !== null) return '點亮起的格子穿過破開的缺口';
      if (this.breakWallChoices.length === 0) return '這枚棋子路徑上沒有可破的牆，請改選其他棋子或取消破牆';
      return '破牆模式：點亮起的琥珀色牆壁破開缺口';
    }
    if (this.selected !== null) {
      if (this.reachCells.length === 0 && this.hasAnyBreakableWall(view.game, view.game.current)) {
        return '這枚棋子被牆圍住了 —— 可以按「⚡ 破牆」破開缺口脫困';
      }
      const kindOfSelected = view.game.kind[this.selected];
      if (kindOfSelected === SQUARE) return '方形：直線走 1 或 2 格，不能轉彎';
      if (kindOfSelected === CIRCLE) return '圓形：走一格，可以再轉 90° 走一格';
      return '點亮起的格子移動，或再點一次棋子表示原地不動';
    }
    return view.game.config.allowStay ? '點自己的棋子開始行動' : '點自己的棋子開始行動（不可原地不動）';
  }

  private renderScores(view: SessionView, scores: number[], est: number[]): void {
    this.el.scores.replaceChildren();
    const game = view.game;
    const showBreak = (game.config.breakBudget ?? 0) > 0;

    view.seats.forEach((seat, index) => {
      const theme = themeOf(index);
      const row = document.createElement('div');
      row.className = 'score-row';
      row.style.setProperty('--row-color', theme.base);
      if (index === game.current && !game.finished) row.classList.add('active');

      const whoCol = document.createElement('div');
      whoCol.className = 'score-who-col';

      const who = document.createElement('span');
      who.className = 'who';
      who.append(document.createTextNode(this.nameOf(view, index)));

      const badgeText = this.seatBadge(seat.kind, seat.difficulty);
      if (badgeText) {
        const badge = document.createElement('small');
        badge.textContent = badgeText;
        who.append(badge);
      }

      const left = wallsLeft(game, index);
      if (Number.isFinite(left)) {
        const tag = document.createElement('small');
        tag.className = 'walls-left';
        tag.title = left > 0 ? '這一方整局還能蓋幾道牆' : '牆用完了，不能再出手';
        tag.textContent = left > 0 ? `牆 ${left}` : '牆用完';
        if (left <= 3) tag.classList.add('low');
        who.append(tag);
      }

      if (showBreak) {
        const bLeft = breaksLeft(game, index);
        const chip = document.createElement('span');
        chip.className = bLeft > 0 ? 'break-chip' : 'break-chip used';
        chip.title = bLeft > 0 ? '還有 1 次破牆機會' : '破牆已使用';
        chip.textContent = bLeft > 0 ? '⚡破牆' : '已破';
        who.append(chip);
      }

      // 棋子清單：已在盤上的畫實心，還在手上等布子的畫虛線框（一眼看懂 2 圓在盤上、2 方待布子）
      const tokenRow = document.createElement('div');
      tokenRow.className = 'player-tokens';
      const placedCells = pawnsOf(game, index).sort((a, b) => game.kind[b] - game.kind[a]);
      for (const cell of placedCells) {
        tokenRow.append(this.makeTokenIcon(index, game.kind[cell], false));
      }
      let unplacedCount = 0;
      if (draftingNow(game)) {
        for (let i = game.turn; i < game.config.draftOrder.length; i++) {
          if (game.config.draftOrder[i] !== index) continue;
          unplacedCount++;
          const k = game.config.draftKinds?.[i] ?? CLASSIC;
          tokenRow.append(this.makeTokenIcon(index, k, true));
        }
      }
      if (unplacedCount > 0) {
        const note = document.createElement('span');
        note.className = 'player-tokens-note';
        note.textContent = `（${unplacedCount} 待布）`;
        tokenRow.append(note);
      }

      whoCol.append(who, tokenRow);

      const num = document.createElement('span');
      num.className = 'num';
      num.title = '已經封閉、不會再變的領地';
      num.textContent = String(scores[index] ?? 0);

      const guess = document.createElement('span');
      guess.className = 'est';
      guess.title = '依目前距離推估的最終領地';
      guess.textContent = `~${est[index] ?? 0}`;

      row.replaceChildren(this.dot(theme.base), whoCol, num, guess);
      this.el.scores.append(row);
    });
  }

  private seatBadge(kind: string, difficulty?: Difficulty): string {
    if (kind === 'ai') return `電腦·${AI_PROFILES[difficulty ?? 'normal'].label}`;
    if (kind === 'remote') return '線上';
    if (kind === 'open') return '空位';
    return '';
  }

  private renderSeats(view: SessionView): void {
    const signature = [
      view.mode,
      view.canConfigure,
      ...view.seats.map((s) => [s.kind, s.label, s.difficulty, s.mine, s.connected].join(',')),
    ].join('|');
    if (signature === this.seatSignature) return;
    this.seatSignature = signature;

    this.el.seats.replaceChildren();
    view.seats.forEach((seat, index) => {
      const card = document.createElement('div');
      card.className = 'seat-card';

      const top = document.createElement('div');
      top.className = 'seat-top';

      const id = document.createElement('div');
      id.className = 'seat-id';
      const name = document.createElement('span');
      name.className = 'seat-name';
      name.textContent = seat.mine && view.mode === 'online' ? `${seat.label}（你）` : seat.label;
      if (seat.kind === 'human' && !seat.connected) name.textContent += '（離線）';
      id.append(this.dot(themeOf(index).base), name);
      top.append(id);

      if (view.mode === 'local') {
        const isAi = seat.kind === 'ai';
        const kindSeg = this.segmented(
          [
            { value: 'human', label: '玩家' },
            { value: 'ai', label: '電腦' },
          ],
          isAi ? 'ai' : 'human',
          false,
          (v) => this.session.setSeat(index, v as 'human' | 'ai', seat.difficulty),
        );
        top.append(kindSeg);
        card.append(top);

        if (isAi) {
          const diffSeg = this.segmented(
            Object.values(AI_PROFILES).map((p) => ({ value: p.id, label: p.label })),
            seat.difficulty ?? 'normal',
            false,
            (v) => this.session.setSeat(index, 'ai', v as Difficulty),
            true,
          );
          card.append(diffSeg);
        }
      } else {
        const occupied = seat.kind === 'human' || seat.kind === 'remote';
        if (!occupied) {
          const seg = this.segmented(
            [
              { value: 'open', label: '空位' },
              { value: 'ai', label: '電腦' },
            ],
            seat.kind === 'ai' ? 'ai' : 'open',
            !view.canConfigure,
            (v) => this.session.setSeat(index, v as 'open' | 'ai'),
          );
          top.append(seg);
        }
        card.append(top);
      }

      this.el.seats.append(card);
    });
  }

  private segmented(
    options: Array<{ value: string; label: string }>,
    current: string,
    disabled: boolean,
    onPick: (value: string) => void,
    wide = false,
  ): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = `seg${wide ? ' seg-wide' : ''}${disabled ? ' disabled' : ''}`;
    for (const opt of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt.label;
      btn.classList.toggle('active', opt.value === current);
      btn.disabled = disabled;
      btn.addEventListener('click', () => {
        if (opt.value !== current) onPick(opt.value);
      });
      wrap.append(btn);
    }
    return wrap;
  }

  private renderNet(view: SessionView): void {
    const code = view.roomCode;
    this.el.gameRoom.classList.toggle('hidden', !code || this.screen !== 'game');
    if (code) {
      this.el.roomCode.textContent = code;
      this.el.gameRoomCode.textContent = `房間 ${code}`;
      this.el.inviteUrl.textContent = this.inviteLink(code);
    }
    this.el.netStatus.textContent = view.netStatus ?? '';
    if (view.notice) this.showNotice(view.notice);
    if (this.screen === 'lobby') this.renderLobbySeats(view);
  }

  /** 等待畫面的座位名單：誰到了、誰還沒，空位可以由房主補成電腦 */
  private renderLobbySeats(view: SessionView): void {
    this.el.lobbySeats.replaceChildren();
    view.seats.forEach((seat, index) => {
      const row = document.createElement('div');
      row.className = 'lobby-seat';

      const id = document.createElement('div');
      id.className = 'seat-id';
      const name = document.createElement('span');
      name.className = 'seat-name';
      const occupied = seat.kind === 'human' || seat.kind === 'remote';
      if (occupied) name.textContent = seat.mine ? `${seat.label}（你）` : seat.label;
      else if (seat.kind === 'ai') name.textContent = seat.label;
      else {
        name.textContent = '等待玩家加入…';
        name.classList.add('waiting');
      }
      id.append(this.dot(themeOf(index).base), name);
      row.append(id);

      if (occupied) {
        const tag = document.createElement('span');
        tag.className = 'seat-tag';
        tag.textContent = '已就位';
        row.append(tag);
      } else {
        row.append(
          this.segmented(
            [
              { value: 'open', label: '等人' },
              { value: 'ai', label: '電腦' },
            ],
            seat.kind === 'ai' ? 'ai' : 'open',
            !view.canConfigure,
            (v) => this.session.setSeat(index, v as 'open' | 'ai'),
          ),
        );
      }

      this.el.lobbySeats.append(row);
    });
  }

  private renderResult(view: SessionView, scores: number[], neutral: number): void {
    const game = view.game;
    const win = winners(game);
    const names = win.map((p) => this.nameOf(view, p)).join('、');
    const headline = win.length > 1 ? `平手：${names}` : `${names} 獲勝`;
    this.el.status.textContent = headline;
    const contested = score(game).contested;
    const reason = isTerminal(game) ? '全部圍完' : '牆用完';
    this.el.hint.textContent =
      `${reason} · 共 ${game.turn} 回合 · 中立 ${neutral} 格` +
      (contested > 0 ? ` · 未分出 ${contested} 格（不計分）` : '');
    this.el.result.classList.remove('hidden');
    const card = document.createElement('div');
    card.className = 'result-card';

    const title = document.createElement('h2');
    title.textContent = headline;

    const line = document.createElement('div');
    line.className = 'result-scores';
    scores.forEach((value, player) => {
      const span = document.createElement('span');
      span.style.color = themeOf(player).base;
      span.textContent = `${themeOf(player).name} ${value}`;
      line.append(span);
    });

    const again = document.createElement('button');
    again.type = 'button';
    again.id = 'resultNew';
    again.textContent = '再來一局';
    again.addEventListener('click', () => this.session.reset());

    card.append(title, line, again);
    this.el.result.replaceChildren(card);
  }
}

export function mount(): Controller {
  const pick = <T extends HTMLElement>(id: string): T => {
    const node = document.getElementById(id);
    if (!node) throw new Error(`missing element: #${id}`);
    return node as T;
  };
  return new Controller({
    app: pick('app'),
    pieceGuide: pick('pieceGuide'),
    turnBanner: pick('turnBanner'),
    stepFlow: pick('stepFlow'),
    draftTray: pick('draftTray'),
    canvas: pick<HTMLCanvasElement>('board'),
    boardWrap: pick('boardWrap'),
    status: pick('status'),
    hint: pick('hint'),
    breakWall: pick<HTMLButtonElement>('breakWall'),
    turnCounter: pick('turnCounter'),
    territoryBar: pick('territoryBar'),
    scores: pick('scores'),
    setupPicker: pick('setupPicker'),
    seats: pick('seats'),
    newGame: pick<HTMLButtonElement>('newGame'),
    undo: pick<HTMLButtonElement>('undo'),
    influence: pick<HTMLButtonElement>('influence'),
    result: pick('result'),
    gameLayout: pick('gameLayout'),
    startView: pick('startView'),
    homeStep: pick('homeStep'),
    setupStep: pick('setupStep'),
    lobbyStep: pick('lobbyStep'),
    pickOnline: pick<HTMLButtonElement>('pickOnline'),
    pickLocal: pick<HTMLButtonElement>('pickLocal'),
    pickAi: pick<HTMLButtonElement>('pickAi'),
    backHome: pick<HTMLButtonElement>('backHome'),
    setupTitle: pick('setupTitle'),
    setupSub: pick('setupSub'),
    seatsBlock: pick('seatsBlock'),
    nameBlock: pick('nameBlock'),
    startGame: pick<HTMLButtonElement>('startGame'),
    joinBlock: pick('joinBlock'),
    orLine: pick('orLine'),
    inviteUrl: pick('inviteUrl'),
    shareLink: pick<HTMLButtonElement>('shareLink'),
    lobbySeats: pick('lobbySeats'),
    gameRoom: pick('gameRoom'),
    gameRoomCode: pick('gameRoomCode'),
    gameCopyLink: pick<HTMLButtonElement>('gameCopyLink'),
    gameLeave: pick<HTMLButtonElement>('gameLeave'),
    backMenu: pick<HTMLButtonElement>('backMenu'),
    playerName: pick<HTMLInputElement>('playerName'),
    createRoom: pick<HTMLButtonElement>('createRoom'),
    joinCode: pick<HTMLInputElement>('joinCode'),
    joinRoom: pick<HTMLButtonElement>('joinRoom'),
    roomCode: pick('roomCode'),
    copyLink: pick<HTMLButtonElement>('copyLink'),
    leaveRoom: pick<HTMLButtonElement>('leaveRoom'),
    netStatus: pick('netStatus'),
    netNotice: pick('netNotice'),
  });
}

function kindName(kind: number | undefined): string {
  if (kind === SQUARE) return '方形棋子';
  if (kind === CIRCLE) return '圓形棋子';
  return '棋子';
}
