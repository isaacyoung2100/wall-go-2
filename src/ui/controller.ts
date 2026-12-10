import type { Cell, GameState, Move, WallId } from '../engine/types';
import {
  CIRCLE,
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
  modeLocal: HTMLButtonElement;
  modeOnline: HTMLButtonElement;
  netCard: HTMLElement;
  netIdle: HTMLElement;
  netActive: HTMLElement;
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
  private activeAnim: ActiveAnim | null = null;
  /**
   * 使用者選的分頁。刻意跟 session 的 mode 分開：按下「線上對戰」到真的進房之間，
   * session 仍然是本機的，若用 session.mode 推導分頁狀態就會切過去切不回來。
   */
  private uiMode: 'local' | 'online' = 'local';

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
    });

    this.wireEvents();
    this.el.playerName.value = loadPlayerName();

    const invited = new URLSearchParams(location.search).get('room');
    if (invited) {
      this.el.joinCode.value = normalizeRoomCode(invited);
      this.useOnline({ kind: 'join', code: normalizeRoomCode(invited) });
    } else {
      this.useLocal();
    }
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

  private useOnline(intent: { kind: 'create'; setupId: string } | { kind: 'join'; code: string }): void {
    const name = this.el.playerName.value.trim().slice(0, 12);
    savePlayerName(name);
    this.uiMode = 'online';
    const session = createOnlineSession(name || '玩家', intent);
    if (!session) {
      this.showNotice('這個版本沒有設定連線方式，無法線上對戰');
      return;
    }
    this.adopt(session);
  }

  private onSessionChange(): void {
    const view = this.session.view();
    if (view.game.turn !== this.seenTurn || view.mode !== this.seenMode) {
      // 往前推進一步時播放落子／破牆／蓋牆動畫，避免對手下完沒注意到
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

    this.el.modeLocal.addEventListener('click', () => {
      this.uiMode = 'local';
      this.el.netNotice.classList.add('hidden');
      if (this.session.view().mode === 'online') this.useLocal();
      else this.refresh();
    });
    this.el.modeOnline.addEventListener('click', () => {
      this.uiMode = 'online';
      this.refresh();
    });

    this.el.createRoom.addEventListener('click', () => this.useOnline({ kind: 'create', setupId: this.setupId }));
    this.el.joinRoom.addEventListener('click', () => {
      const code = normalizeRoomCode(this.el.joinCode.value);
      if (code.length < 4) {
        this.showNotice('請輸入 4 碼房號');
        return;
      }
      this.useOnline({ kind: 'join', code });
    });
    this.el.joinCode.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') this.el.joinRoom.click();
    });
    this.el.leaveRoom.addEventListener('click', () => {
      history.replaceState(null, '', location.pathname);
      this.uiMode = 'local';
      this.el.netNotice.classList.add('hidden');
      this.useLocal();
    });
    this.el.copyLink.addEventListener('click', () => this.copyInvite());

    window.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        this.clearSelection();
        this.refresh();
      }
      if ((ev.key === 'u' || ev.key === 'U') && document.activeElement?.tagName !== 'INPUT') this.session.undo();
    });

    new ResizeObserver(() => this.resize()).observe(this.el.boardWrap.parentElement ?? this.el.boardWrap);
    window.addEventListener('resize', () => this.resize());
  }

  private async copyInvite(): Promise<void> {
    const code = this.session.view().roomCode;
    if (!code) return;
    const link = `${location.origin}${location.pathname}?room=${code}`;
    try {
      await navigator.clipboard.writeText(link);
      this.el.copyLink.textContent = '已複製！';
      window.setTimeout(() => (this.el.copyLink.textContent = '複製邀請連結'), 1600);
    } catch {
      this.showNotice(link);
    }
  }

  private showNotice(text: string): void {
    this.el.netNotice.textContent = text;
    this.el.netNotice.classList.remove('hidden');
  }

  // ------------------------------------------------------------ 版面

  private resize(): void {
    const view = this.session?.view();
    const size = view?.game.config.size ?? 7;
    const wide = window.innerWidth >= 960;
    const heightCap = wide ? window.innerHeight - 175 : Number.POSITIVE_INFINITY;
    const available = Math.min((this.el.boardWrap.parentElement?.clientWidth || 640) - 24, heightCap, 700);
    this.layout = computeLayout(size, Math.max(280, available));
    const dpr = window.devicePixelRatio || 1;
    const { canvas } = this.el;
    canvas.width = Math.round(this.layout.extent * dpr);
    canvas.height = Math.round(this.layout.extent * dpr);
    canvas.style.width = `${this.layout.extent}px`;
    canvas.style.height = `${this.layout.extent}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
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

    // 布子階段只有一個動作：點空格放子。沒有「選子 → 移動 → 蓋牆」那三步。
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

    // 破牆模式下先檢查看看是不是點到可破的擋路牆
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
      // 原版再點一次同一枚棋子 = 原地不動，直接進入選牆；II 不允許原地不動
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
    this.seenTurn = view.game.turn;
    this.seenMode = view.mode;
    this.syncDraftHighlight(view);
    this.updateHud(view);
    this.render();
  }

  /**
   * 布子階段輪到我的時候，把所有空格點亮，讓人一眼看出哪裡能放。
   * 借用 reachCells 這個既有的「可落點」通道，不必動到繪圖那一層。
   */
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
    }
  }

  private render(): void {
    if (!this.session) return;
    const game = this.game;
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

    const { compOf, list } = components(game);
    const view: BoardView = {
      game,
      layout: this.layout,
      selected: this.selected,
      pendingTo: this.pendingTo,
      pendingBreak: this.pendingBreak,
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

  private refreshModeButtons(): void {
    this.el.modeLocal.classList.toggle('active', this.uiMode === 'local');
    this.el.modeOnline.classList.toggle('active', this.uiMode === 'online');
    this.el.netCard.classList.toggle('hidden', this.uiMode === 'local');
  }

  private updateHud(view: SessionView): void {
    const game = view.game;
    const breakdown = score(game);
    const est = estimate(game, new Array<number>(game.config.playerCount).fill(0));
    const activeTheme = themeOf(game.current);

    this.el.app.style.setProperty('--turn-color', game.finished ? '#94a3b8' : activeTheme.base);

    this.refreshModeButtons();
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
      : `第 ${game.turn} 回合`;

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
      this.el.breakWall.textContent = `⚡ 破牆（剩 ${left}）`;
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

  /** 玩家顏色的小圓點。名字一律走 textContent，絕不進 innerHTML */
  private dot(color: string): HTMLSpanElement {
    const el = document.createElement('span');
    el.className = 'dot';
    el.style.background = color;
    return el;
  }

  /**
   * 怎麼稱呼某個座位。
   * 只有在「我只操作一個座位」時才叫「你」——本機多人輪流下的時候每個座位都是我，
   * 全叫「你」反而分不出誰是誰，這時一律用顏色稱呼。
   */
  private nameOf(view: SessionView, index: number): string {
    const seat = view.seats[index];
    const soleController = view.seats.filter((s) => s.mine).length === 1;
    if (seat?.mine && soleController) return '你';
    return seat?.label ?? `${themeOf(index).name}方`;
  }

  private hintFor(view: SessionView, kind: string | undefined): string {
    if (this.uiMode === 'online' && !onlineAvailable()) {
      return '這個版本沒有啟用線上對戰 —— 改用「同一台裝置」就能一起玩';
    }
    if (this.uiMode === 'online' && view.mode === 'local') {
      return '尚未連線 —— 在右邊建立房間或輸入房號加入；棋盤仍可先自己練習';
    }
    if (view.mode === 'online' && view.roomCode && view.seats.some((s) => s.kind === 'open')) {
      return '把房號或邀請連結傳給朋友，人到齊就開始';
    }
    if (kind === 'ai') return '電腦思考中…';
    if (kind === 'remote') return '等待對手出手…';
    if (!view.seats[view.game.current]?.mine) return '等待這一方出手…';
    if (draftingNow(view.game)) {
      const game = view.game;
      const mine = game.config.draftOrder.filter((p, i) => i >= game.turn && p === game.current).length;
      const who = this.nameOf(view, game.current);
      return `布子階段：點任一空格放下${kindName(game.config.draftKinds?.[game.turn])}（${who}還要放 ${mine} 枚）`;
    }
    if (this.pendingTo !== null) {
      return this.pendingBreak !== null
        ? '破牆後仍須蓋牆：選一道亮起的邊蓋下去（點旁邊可取消）'
        : '選一道牆蓋下去（點旁邊可取消）';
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
      if (kindOfSelected === CIRCLE) return '圓形：走一格，可以再轉 90 度走一格';
      return '點亮起的格子移動，或再點一次棋子表示原地不動';
    }
    return view.game.config.allowStay ? '點自己的棋子開始' : '點自己的棋子開始（不能原地不動）';
  }

  private renderScores(view: SessionView, scores: number[], est: number[]): void {
    this.el.scores.innerHTML = '';
    const showBreak = (view.game.config.breakBudget ?? 0) > 0;
    view.seats.forEach((seat, index) => {
      const theme = themeOf(index);
      const row = document.createElement('div');
      row.className = 'score-row';
      row.style.setProperty('--row-color', theme.base);
      if (index === view.game.current && !view.game.finished) row.classList.add('active');

      const who = document.createElement('span');
      who.className = 'who';
      who.append(document.createTextNode(this.nameOf(view, index)));

      const badgeText = this.seatBadge(seat.kind, seat.difficulty);
      if (badgeText) {
        const badge = document.createElement('small');
        badge.textContent = badgeText;
        who.append(badge);
      }

      const left = wallsLeft(view.game, index);
      if (Number.isFinite(left)) {
        const tag = document.createElement('small');
        tag.className = 'walls-left';
        tag.title = left > 0 ? '這一方整局還能蓋幾道牆' : '牆用完了，每個回合都必須蓋一道牆，所以這一方不能再出手';
        tag.textContent = left > 0 ? `牆 ${left}` : '牆用完';
        if (left <= 3) tag.classList.add('low');
        who.append(tag);
      }

      if (showBreak) {
        const bLeft = breaksLeft(view.game, index);
        const chip = document.createElement('span');
        chip.className = bLeft > 0 ? 'break-chip' : 'break-chip used';
        chip.title = bLeft > 0 ? '還有 1 次破牆機會' : '破牆已使用';
        chip.textContent = bLeft > 0 ? '⚡破牆' : '已破';
        who.append(chip);
      }

      const num = document.createElement('span');
      num.className = 'num';
      num.title = '已經封閉、不會再變的領地';
      num.textContent = String(scores[index] ?? 0);

      const guess = document.createElement('span');
      guess.className = 'est';
      guess.title = '依目前距離推估的最終領地';
      guess.textContent = `~${est[index] ?? 0}`;

      row.replaceChildren(this.dot(theme.base), who, num, guess);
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
    if (this.uiMode !== 'online') {
      this.el.netNotice.classList.add('hidden');
      return;
    }
    if (!onlineAvailable()) {
      this.el.netIdle.classList.add('hidden');
      this.el.netActive.classList.add('hidden');
      this.showNotice(
        '這個版本沒有設定連線方式，所以不能跟別的裝置連線對戰。' +
          '同一台裝置的多人對戰與電腦對手都正常可用。',
      );
      return;
    }
    const inRoom = view.roomCode !== null;
    this.el.netIdle.classList.toggle('hidden', inRoom);
    this.el.netActive.classList.toggle('hidden', !inRoom);
    this.el.roomCode.textContent = view.roomCode ?? '';
    this.el.netStatus.textContent = view.netStatus ?? '';
    if (view.notice) this.showNotice(view.notice);
    else this.el.netNotice.classList.add('hidden');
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
    modeLocal: pick<HTMLButtonElement>('modeLocal'),
    modeOnline: pick<HTMLButtonElement>('modeOnline'),
    netCard: pick('netCard'),
    netIdle: pick('netIdle'),
    netActive: pick('netActive'),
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

/** 棋子種類的中文名稱，用在布子階段的提示上 */
function kindName(kind: number | undefined): string {
  if (kind === SQUARE) return '方形棋子';
  if (kind === CIRCLE) return '圓形棋子';
  return '棋子';
}
