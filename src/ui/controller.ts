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
  hasBreak,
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
import { loadClientId, loadPlayerName, savePlayerName } from '../session/online';
import { createOnlineSession, getRoomStore, matchmakingAvailable, onlineAvailable } from '../session/connect';
import { Matchmaker } from '../session/matchmaker';
import type { MatchSnapshot } from '../session/matchmaker';
import type { Session, SessionView } from '../session/types';
import { lastMoveOf } from '../session/types';
import { themeOf } from './theme';
import { classifyGame, isNewRecord, loadStats, recordGame, saveStats, winRate } from './stats';
import type { Stats } from './stats';
import type { BoardLayout } from './layout';
import { cellAtPoint, cellCenter, computeLayout, wallAtPoint, wallRect } from './layout';
import { MOVE_ANIM_DURATION_MS, draw } from './render';
import type { BoardView, MoveAnimation, Particle, ScorePopup } from './render';
import { mountSetupCards } from './setup-cards';
import type { SetupPickerHandle } from './setup-cards';
import * as sound from './sound';
import {
  AVATARS,
  SKINS,
  THEMES,
  applyThemeToDom,
  loadCustomization,
  saveCustomization,
  themeDefOf,
} from './customize';
import type { Customization } from './customize';
import { EMOTES, emoteById, pickAiReaction } from './emotes';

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
  startMatch: HTMLButtonElement;
  pickMatch: HTMLButtonElement;
  matchBar: HTMLElement;
  matchText: HTMLElement;
  matchElapsed: HTMLElement;
  matchNotify: HTMLButtonElement;
  matchEnter: HTMLButtonElement;
  matchCancel: HTMLButtonElement;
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
  rulesList: HTMLElement;
  rulesFoot: HTMLElement;
  firstMoveRow: HTMLElement;
  playerName: HTMLInputElement;
  createRoom: HTMLButtonElement;
  joinCode: HTMLInputElement;
  joinRoom: HTMLButtonElement;
  roomCode: HTMLElement;
  copyLink: HTMLButtonElement;
  leaveRoom: HTMLButtonElement;
  netStatus: HTMLElement;
  netNotice: HTMLElement;
  openCustomize: HTMLButtonElement;
  toggleMute: HTMLButtonElement;
  profileAvatar: HTMLElement;
  profileName: HTMLElement;
  statsStrip: HTMLElement;
  profileTheme: HTMLElement;
  profileCustomize: HTMLButtonElement;
  emoteToggle: HTMLButtonElement;
  emotePicker: HTMLElement;
  emoteStage: HTMLElement;
  customizeModal: HTMLElement;
  customizeBackdrop: HTMLElement;
  closeCustomize: HTMLButtonElement;
  themeGrid: HTMLElement;
  skinGrid: HTMLElement;
  avatarGrid: HTMLElement;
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
  private pendingMode: 'local' | 'ai' | 'online' | 'match' = 'local';
  /** 「自己跟電腦下」時由誰先出手 */
  private firstMove: 'me' | 'ai' = 'me';
  private rulesSignature = '';
  private stats: Stats = loadStats();
  /** 這局記完之後的連勝狀況，給結算卡用；開新局時清掉 */
  private lastResult: { streak: number; record: boolean } | null = null;
  /** 對弈時長：從看到 turn 0（開局）算到終局。中途才加入線上房就不計時 */
  private clockStart: number | null = null;
  private clockEnd: number | null = null;
  private matchmaker: Matchmaker | null = null;
  private matchTick: number | null = null;
  private matchAutoTimer: number | null = null;
  private titleBlinkTimer: number | null = null;
  private resizeRaf: number | null = null;
  private readonly baseTitle = document.title;
  private custom: Customization;
  private particles: Particle[] = [];
  private popups: ScorePopup[] = [];
  private lastTickAt = 0;
  private prevScores: number[] = [];
  private lastEmoteSentAt = 0;
  private lastSeenEmoteAt = 0;
  private aiEmoteTimer: number | null = null;

  constructor(el: Elements) {
    this.el = el;
    const ctx = el.canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d context unavailable');
    this.ctx = ctx;
    this.layout = computeLayout(7, 640);
    this.custom = loadCustomization();
    applyThemeToDom(this.custom.theme);

    this.setupPicker = mountSetupCards(el.setupPicker, this.setupId, (id) => {
      if (id === this.setupId && this.session.view().setupId === id) return;
      this.setupId = id;
      this.session.setSetup(id);
      // setSetup 會把座位打回預設（0 號是人、其餘電腦），所以在設定頁改盤式之後
      // 要把這個模式該有的座位再套一次，否則「同一台裝置」會莫名多出電腦對手。
      if (this.screen === 'setup' && this.pendingMode !== 'online') this.applySeatDefaults();
    });

    this.wireEvents();
    this.buildEmotePicker();
    this.renderCustomizationUi();
    this.updateMuteButton();
    this.el.playerName.value = loadPlayerName();
    this.renderStats();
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
    // 手機直向只有「對局中」才把版面鎖成一屏不捲動：開始畫面比一屏長，要能捲。
    // CSS 那邊靠 body.playing 當開關。
    document.body.classList.toggle('playing', next === 'game');
    this.el.startView.classList.toggle('hidden', next === 'game');
    this.el.gameLayout.classList.toggle('hidden', next !== 'game');
    this.el.homeStep.classList.toggle('hidden', next !== 'home');
    this.el.setupStep.classList.toggle('hidden', next !== 'setup');
    this.el.lobbyStep.classList.toggle('hidden', next !== 'lobby');
    if (next === 'game') this.resize();
    this.refresh();
  }

  /** 從首頁的某張模式卡進到設定頁；帶 joinCode 就是朋友點邀請連結進來的 */
  private enterSetup(mode: 'local' | 'ai' | 'online' | 'match', joinCode = ''): void {
    this.pendingMode = mode;
    const online = mode === 'online';
    const match = mode === 'match';
    const needName = online || match;
    const joining = online && joinCode.length >= 4;
    this.el.setupTitle.textContent = joining
      ? `加入房間 ${joinCode}`
      : match
        ? '快速配對（隨機對戰）'
        : online
          ? '和朋友線上對戰'
          : mode === 'ai'
            ? '自己跟電腦下'
            : '同一台裝置';
    this.el.setupSub.textContent = joining
      ? '朋友邀你一起下，填個暱稱就能進去。'
      : match
        ? '選好盤式就會開始配對，等人的時候直接跟電腦對練。'
        : online
          ? '先選規則，開好房間後把連結傳給朋友。'
          : '先選規則，再決定每個位子坐的是人還是電腦。';
    this.el.setupPicker.classList.toggle('hidden', joining);
    this.setupPicker.reveal(this.setupId);
    this.el.seatsBlock.classList.toggle('hidden', needName);
    this.el.nameBlock.classList.toggle('hidden', !needName);
    this.el.startGame.classList.toggle('hidden', needName);
    this.el.startMatch.classList.toggle('hidden', !match);
    this.el.startMatch.disabled = match && !matchmakingAvailable();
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
    } else if (match && !matchmakingAvailable()) {
      this.showNotice(
        '目前版本沒有啟用雲端資料庫，無法跨裝置快速配對。請改用「自己跟電腦下」或本機對戰。',
      );
    }
    if (!needName) this.applySeatDefaults();
    // 先 showScreen 再畫先手列：renderFirstMove 看的是 this.screen，順序反了就不會顯示
    this.showScreen('setup');
    this.renderFirstMove();
  }

  /** 「同一台裝置」全部是人；「自己跟電腦下」或「排隊練習」只留一個位子給人 */
  private applySeatDefaults(): void {
    const count = this.session.view().seats.length;
    const mySeat = this.pendingMode === 'ai' && this.firstMove === 'ai' ? 1 : 0;
    const vsAi = this.pendingMode === 'ai' || this.pendingMode === 'match';
    for (let i = 0; i < count; i++) {
      if (vsAi) this.session.setSeat(i, i === mySeat ? 'human' : 'ai', 'normal');
      else this.session.setSeat(i, 'human');
    }
  }

  /** 設定頁的「先手」：只有跟電腦下時才需要，人跟人輪流就是座位順序 */
  private renderFirstMove(): void {
    const show = this.screen === 'setup' && this.pendingMode === 'ai';
    this.el.firstMoveRow.classList.toggle('hidden', !show);
    if (!show) return;
    this.el.firstMoveRow.replaceChildren();
    const label = document.createElement('span');
    label.className = 'first-move-label';
    label.textContent = '先手';
    this.el.firstMoveRow.append(
      label,
      this.segmented(
        [
          { value: 'me', label: '我先下' },
          { value: 'ai', label: '電腦先下' },
        ],
        this.firstMove,
        false,
        (v) => {
          this.firstMove = v as 'me' | 'ai';
          this.applySeatDefaults();
          this.renderFirstMove();
        },
      ),
    );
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
    this.particles = [];
    this.popups = [];
    this.seenTurn = -1;
    this.seatSignature = '';
    this.lastSeenEmoteAt = 0;
    if (this.aiEmoteTimer !== null) {
      window.clearTimeout(this.aiEmoteTimer);
      this.aiEmoteTimer = null;
    }
    this.prevScores = score(session.view().game).scores;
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
    if (view.emote && view.emote.at > this.lastSeenEmoteAt) {
      this.lastSeenEmoteAt = view.emote.at;
      const seat = view.seats[view.emote.by];
      if (!seat?.mine) {
        this.spawnEmoteBubble(view.emote.by, view.emote.id, this.nameOf(view, view.emote.by));
        sound.playEmote(view.emote.id);
      }
    }

    if (view.game.turn !== this.seenTurn || view.mode !== this.seenMode) {
      const nextScores = score(view.game).scores;
      if (view.mode === this.seenMode && this.seenTurn >= 0 && view.game.turn === this.seenTurn + 1) {
        const last = lastMoveOf(view.game);
        if (last) {
          const placed = view.game.turn <= view.game.config.draftOrder.length;
          const mover = view.game.owner[last.to] >= 0 ? view.game.owner[last.to] : 0;
          this.activeAnim = { move: last, startedAt: performance.now(), mover, placed };
          this.triggerMoveJuice(view, last, mover, placed, nextScores);
        }
      } else {
        this.activeAnim = null;
        this.particles = [];
        this.popups = [];
      }
      this.prevScores = nextScores;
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
    this.el.pickMatch.addEventListener('click', () => this.enterSetup('match'));
    this.el.backHome.addEventListener('click', () => this.showScreen('home'));
    this.el.backMenu.addEventListener('click', () => {
      void this.cancelMatch();
      if (this.session.view().mode === 'online') this.leaveRoom();
      else this.showScreen('home');
    });

    this.el.startGame.addEventListener('click', () => {
      void this.cancelMatch();
      if (this.session.view().mode === 'online') this.useLocal();
      this.session.reset();
      this.showScreen('game');
    });
    this.el.startMatch.addEventListener('click', () => this.beginQuickMatch());
    this.el.matchCancel.addEventListener('click', () => void this.cancelMatch());
    this.el.matchEnter.addEventListener('click', () => this.enterMatchedRoom());
    this.el.matchNotify.addEventListener('click', () => void this.requestMatchNotification());

    this.el.createRoom.addEventListener('click', () => {
      void this.cancelMatch();
      if (this.useOnline({ kind: 'create', setupId: this.setupId })) this.showScreen('lobby');
    });
    this.el.joinRoom.addEventListener('click', () => {
      const code = normalizeRoomCode(this.el.joinCode.value);
      if (code.length < 4) {
        this.showNotice('請輸入 4 碼房號');
        return;
      }
      void this.cancelMatch();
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

    this.el.openCustomize.addEventListener('click', () => this.openCustomizeModal());
    this.el.profileCustomize.addEventListener('click', () => this.openCustomizeModal());
    this.el.closeCustomize.addEventListener('click', () => this.closeCustomizeModal());
    this.el.customizeBackdrop.addEventListener('click', () => this.closeCustomizeModal());
    this.el.toggleMute.addEventListener('click', () => {
      sound.toggleMute();
      this.updateMuteButton();
    });
    this.el.emoteToggle.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const open = this.el.emotePicker.classList.toggle('hidden');
      this.el.emoteToggle.classList.toggle('active', !open);
    });
    document.addEventListener('click', (ev) => {
      if (!this.el.emotePicker.classList.contains('hidden')) {
        const target = ev.target as Node | null;
        if (target && !this.el.emotePicker.contains(target) && target !== this.el.emoteToggle) {
          this.closeEmotePicker();
        }
      }
    });

    window.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        if (!this.el.customizeModal.classList.contains('hidden')) {
          this.closeCustomizeModal();
          return;
        }
        this.closeEmotePicker();
        this.clearSelection();
        this.refresh();
      }
      if ((ev.key === 'u' || ev.key === 'U') && document.activeElement?.tagName !== 'INPUT') this.session.undo();
    });

    new ResizeObserver(() => this.scheduleResize()).observe(this.el.boardWrap);
    window.addEventListener('resize', () => this.scheduleResize());
    // 網頁字體比首屏晚到，換上去會把文字區撐高或縮矮，棋盤可用高度跟著變。
    // 冷啟動後馬上進對局的話，resize() 會算在舊的字體度量上，盤就偏小。
    void document.fonts?.ready.then(() => this.scheduleResize());
    window.addEventListener('pagehide', () => void this.cancelMatch());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.stopTitleBlink();
    });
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

  private scheduleResize(): void {
    if (this.resizeRaf !== null) return;
    this.resizeRaf = window.requestAnimationFrame(() => {
      this.resizeRaf = null;
      this.resize();
    });
  }

  private resize(): void {
    if (this.screen !== 'game') return;
    const view = this.session?.view();
    const size = view?.game.config.size ?? 7;
    const wrap = this.el.boardWrap;
    const pad = 20;
    const availWidth = (wrap.parentElement?.clientWidth || 660) - pad;
    const availHeight = (wrap.clientHeight || 660) - pad;
    const wide = window.innerWidth >= 980;
    // 手機直向對局時版面已鎖成一屏，棋盤必須連「剩餘高度」一起算，
    // 否則會照寬度長出比可用空間更高的盤，把下方操作列擠出畫面。
    const phone = window.innerWidth <= 720 && document.body.classList.contains('playing');
    const available =
      wide || phone
        ? Math.min(availWidth, availHeight, 720)
        : Math.min(availWidth, 720);
    this.layout = computeLayout(size, Math.max(240, available));
    const dpr = window.devicePixelRatio || 1;
    const { canvas } = this.el;
    canvas.width = Math.round(this.layout.extent * dpr);
    canvas.height = Math.round(this.layout.extent * dpr);
    canvas.style.width = `${this.layout.extent}px`;
    canvas.style.height = `${this.layout.extent}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 上方指揮列與配對列至少保底 520px（或撐滿左欄），才不會在棋盤偏小時跟著縮成窄條、換行吃掉高度
    // 手機上保底 520px 比螢幕還寬，改成跟著容器
    const outerWidth = phone ? '100%' : `${Math.max(520, this.layout.extent + 22)}px`;
    this.el.turnBanner.style.maxWidth = outerWidth;
    this.el.matchBar.style.maxWidth = outerWidth;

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
    this.tickClock(view);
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

  /** turn 0 開始計時；中途加入的線上房看不到 turn 0，就不顯示時長 */
  private tickClock(view: SessionView): void {
    if (view.game.turn === 0 && !view.game.finished) {
      // 還沒有人出手就一直把起點往後推，計到的就是「第一手到終局」。
      // 只在 clockStart 是 null 時設的話，重新開局會沿用上一盤的起點。
      this.clockStart = Date.now();
      this.clockEnd = null;
      this.lastResult = null;
      return;
    }
    if (view.game.finished && this.clockStart !== null && this.clockEnd === null) {
      this.clockEnd = Date.now();
      // 這個分支每局只會進來一次（clockEnd 設了就不再進），拿來記戰績剛好
      this.recordResult(view);
    }
  }

  /**
   * 記一筆戰績。只記「我明確是哪一方」的對局：
   * - 同一台裝置多人輪流 → 有兩個以上座位是我的，沒有單一的「我」，不記
   * - 本機但混了其他真人座位 → 同上，不記
   * 中途加入的線上房看不到 turn 0，clockStart 會是 null，根本不會走到這裡。
   */
  private recordResult(view: SessionView): void {
    const verdict = classifyGame({
      mode: view.mode,
      seats: view.seats,
      winners: winners(view.game),
    });
    if (!verdict) return;

    const before = this.stats;
    this.stats = recordGame(before, verdict.outcome, verdict.opponent);
    saveStats(this.stats);
    this.lastResult = {
      streak: this.stats.streak,
      record: isNewRecord(before, this.stats),
    };
    this.renderStats();
  }

  /** 首頁的戰績條。一局都沒下過就不顯示——不必拿 0 戰 0 勝迎接新玩家 */
  private renderStats(): void {
    const el = this.el.statsStrip;
    if (this.stats.all.games === 0) {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    const cell = (label: string, value: string): HTMLElement => {
      const box = document.createElement('div');
      box.className = 'stat-cell';
      const v = document.createElement('b');
      v.textContent = value;
      const l = document.createElement('small');
      l.textContent = label;
      box.append(v, l);
      return box;
    };
    el.replaceChildren(
      cell('對局', `${this.stats.all.games}`),
      cell('勝率', `${Math.round(winRate(this.stats.all) * 100)}%`),
      cell('連勝', `${this.stats.streak}`),
      cell('最高連勝', `${this.stats.bestStreak}`),
    );
  }

  private elapsedText(): string | null {
    if (this.clockStart === null || this.clockEnd === null) return null;
    const total = Math.max(0, Math.round((this.clockEnd - this.clockStart) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = total % 60;
    if (h > 0) return `${h} 小時 ${m} 分`;
    if (m > 0) return `${m} 分 ${sec} 秒`;
    return `${sec} 秒`;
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
    const dt = this.lastTickAt > 0 ? Math.min(0.05, (now - this.lastTickAt) / 1000) : 0.016;
    this.lastTickAt = now;
    this.stepEffects(dt);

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
      themeId: this.custom.theme,
      skinId: this.custom.skin,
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
      particles: this.particles,
      popups: this.popups,
      compOf,
      compOwners: list.map((c) => c.owners),
      influence: influenceMap(game),
      pulse: now,
    };
    draw(this.ctx, view);

    const needsLoop =
      this.wallChoices.length > 0 ||
      this.breakWallChoices.length > 0 ||
      moveAnim !== null ||
      this.particles.length > 0 ||
      this.popups.length > 0;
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
    this.renderRules(view);
    this.renderMatchBar();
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

    // 列出整個布子輪序，而不是各方手上剩幾枚。蛇行順序會讓同一方連放兩枚
    // （雙人是 青→橙→橙→青），不把順序攤出來，對手突然連下兩手會像是出了錯。
    const order = game.config.draftOrder;
    const strip = document.createElement('div');
    strip.className = 'draft-order';

    const caption = document.createElement('span');
    caption.className = 'draft-caption';
    caption.textContent = '布子順序';
    strip.append(caption);

    const slots = document.createElement('span');
    slots.className = 'draft-slots';
    order.forEach((player, i) => {
      const token = this.makeTokenIcon(player, game.config.draftKinds?.[i] ?? CLASSIC, true, i === game.turn);
      token.classList.add(i < game.turn ? 'draft-done' : i === game.turn ? 'draft-now' : 'draft-todo');
      slots.append(token);
    });
    strip.append(slots);

    const doubled = order.some((p, i) => i > 0 && order[i - 1] === p);
    if (doubled) {
      const note = document.createElement('span');
      note.className = 'draft-note';
      note.textContent = '蛇行：中間同一方連放兩枚';
      strip.append(note);
    }

    this.el.draftTray.replaceChildren(strip);
  }

  /**
   * 規則速覽只列這個盤式用得到的條目。
   * 本來是五種盤式的規則全寫在一起，II 跟原版的走法完全不同卻疊在同一張清單上，
   * 等於要讀的人自己分辨哪幾條跟眼前這盤有關。
   */
  private renderRules(view: SessionView): void {
    const setup = setupById(view.setupId);
    const cfg = view.game.config;
    if (this.rulesSignature === view.setupId) return;
    this.rulesSignature = view.setupId;

    const items: string[] = [];
    if (cfg.draftOrder.length > 0) {
      const doubled = cfg.draftOrder.some((p, i) => i > 0 && cfg.draftOrder[i - 1] === p);
      items.push(
        `<b>開場布子</b>：每人要先輪流放 ${setup.draftPerPlayer} 枚棋子（點空格放下），放完才開始行棋。` +
          (doubled
            ? '順序是<b>蛇行</b>——例如雙人是「青→橙→橙→青」，所以<b>中間會有同一方連放兩枚</b>，那不是出錯。'
            : ''),
      );
    }
    items.push('輪到你時挑一枚自己的棋子移動，移動完<b>必須</b>在落點的某一邊蓋下一道牆。');
    if (setup.isSequel) {
      items.push(
        '棋子分兩種走法：<br /><b>方形 ▢</b>——直線走 1 或 2 格，<b>不能轉彎</b>，走兩格時中間那格必須是空的。' +
          '<br /><b>圓形 ●</b>——走一格，然後可以選擇<b>左轉或右轉再走一格</b>，所以走得到斜角、但走不到直線兩格。' +
          '<br />兩種都<b>不能原地不動</b>。',
      );
    } else {
      items.push('棋子沒有種類之分：移動 <b>0 到 2 格</b>，可以轉彎，也可以原地不動只蓋牆。');
    }
    if ((cfg.breakBudget ?? 0) > 0) {
      items.push(
        `<b>破牆</b>：每人整局有 <b>${cfg.breakBudget} 次</b>。按下「⚡ 破牆」後，只能破掉` +
          '<b>擋住你這一步路徑的那道牆</b>，棋子必須從破開的缺口走過去；破掉的牆永久移除，' +
          '走完這回合照常要蓋一道新牆。',
      );
    }
    items.push(
      cfg.wallBudget > 0
        ? `每人整局只有 <b>${cfg.wallBudget} 道牆</b>，牆用完就不能再出手。`
        : '<b>不設牆數上限</b>，想蓋幾道就蓋幾道。',
    );
    items.push(
      cfg.wallBudget > 0
        ? '當所有棋子都被牆分隔開、或所有人的牆都用完時，對局結束。'
        : '當所有棋子都被牆分隔開時，對局結束。',
    );
    items.push(
      '你獨佔的封閉區域格數就是分數，最多者勝。沒有棋子的區域、以及還有兩方棋子共存的區域，都不算分。',
    );
    items.push('同分時先比<b>最大的單一領地</b>，還是一樣才是平手。');

    this.el.rulesList.innerHTML = items.map((text) => `<li>${text}</li>`).join('');
    this.el.rulesFoot.textContent = cfg.allowStay
      ? '點自己的棋子選取；再點一次同一枚棋子＝原地不動。按 Esc 取消，按 U 悔棋。'
      : '點自己的棋子選取。按 Esc 取消，按 U 悔棋。';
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
      const labelText =
        seat.mine && view.mode === 'local' && view.seats.filter((s) => s.mine).length === 1
          ? `${this.custom.avatar} ${this.nameOf(view, index)}`
          : seat.mine && view.mode === 'online'
            ? `${this.custom.avatar} ${this.nameOf(view, index)}`
            : this.nameOf(view, index);
      who.append(document.createTextNode(labelText));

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
      if (index === 0) {
        const first = document.createElement('span');
        first.className = 'seat-first';
        first.textContent = '先手';
        id.append(first);
      }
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
    // 不是「圍完」就只剩兩種收法：牆用完（只有原版有牆數上限），
    // 或是所有人都被封死動不了——II 不限牆數，寫「牆用完」是錯的。
    const reason = isTerminal(game)
      ? '全部圍完'
      : game.config.wallBudget > 0
        ? '牆用完'
        : '大家都動不了';
    const elapsed = this.elapsedText();
    this.el.hint.textContent =
      `${reason} · 共 ${game.turn} 回合 · 中立 ${neutral} 格` +
      (contested > 0 ? ` · 未分出 ${contested} 格（不計分）` : '') +
      (elapsed ? ` · 對弈 ${elapsed}` : '');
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

    const meta = document.createElement('div');
    meta.className = 'result-meta';
    meta.textContent = elapsed ? `${game.turn} 回合 · 對弈 ${elapsed}` : `${game.turn} 回合`;

    const again = document.createElement('button');
    again.type = 'button';
    again.id = 'resultNew';
    again.textContent = '再來一局';
    again.addEventListener('click', () => this.session.reset());

    // 連勝只在兩連勝以上才說——贏一場就喊「連勝 1」很怪
    const streak = this.lastResult;
    if (streak && streak.streak >= 2) {
      const badge = document.createElement('div');
      badge.className = 'result-streak';
      badge.textContent = streak.record
        ? `🔥 ${streak.streak} 連勝 · 新紀錄！`
        : `🔥 ${streak.streak} 連勝`;
      card.append(title, line, meta, badge, again);
    } else {
      card.append(title, line, meta, again);
    }
    this.el.result.replaceChildren(card);
  }

  // ------------------------------------------------------------ 快速配對與通知

  private beginQuickMatch(): void {
    const store = getRoomStore();
    if (!store) {
      this.showNotice('目前版本沒有啟用雲端資料庫，無法跨裝置快速配對。');
      return;
    }

    const name = this.el.playerName.value.trim().slice(0, 12);
    savePlayerName(name);

    // 在點擊事件當下順手申請桌面通知權限（非阻塞），排到時即使切換分頁也能跳通知
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      void Notification.requestPermission()
        .then(() => this.renderMatchBar())
        .catch(() => {});
    }

    void this.cancelMatch();

    // 馬上開一盤單機對電腦讓玩家在排隊期間先熱身（像鬥陣特攻的練習模式）
    this.pendingMode = 'match';
    this.useLocal();
    this.applySeatDefaults();
    this.session.reset();

    this.matchmaker = new Matchmaker({ store, clientId: loadClientId() });
    this.matchmaker.onChange((snap) => this.onMatchChange(snap));
    this.matchTick = window.setInterval(() => this.renderMatchBar(), 1000);
    void this.matchmaker.start(this.setupId, name || '玩家');
    this.showScreen('game');
    this.renderMatchBar();
    this.scheduleResize();
  }

  private async cancelMatch(): Promise<void> {
    if (this.matchTick !== null) {
      window.clearInterval(this.matchTick);
      this.matchTick = null;
    }
    if (this.matchAutoTimer !== null) {
      window.clearTimeout(this.matchAutoTimer);
      this.matchAutoTimer = null;
    }
    this.stopTitleBlink();
    const mm = this.matchmaker;
    this.matchmaker = null;
    if (mm) await mm.cancel();
    this.renderMatchBar();
  }

  private onMatchChange(snap: MatchSnapshot): void {
    if (snap.status === 'matched') {
      sound.playMatchChime();
      this.notifyMatched();
      if (this.matchAutoTimer === null) {
        this.matchAutoTimer = window.setTimeout(() => this.enterMatchedRoom(), 2500);
      }
    }
    this.renderMatchBar();
  }

  private enterMatchedRoom(): void {
    if (this.matchTick !== null) {
      window.clearInterval(this.matchTick);
      this.matchTick = null;
    }
    if (this.matchAutoTimer !== null) {
      window.clearTimeout(this.matchAutoTimer);
      this.matchAutoTimer = null;
    }
    this.stopTitleBlink();

    const code = this.matchmaker?.consumeMatchedCode() ?? null;
    this.matchmaker = null;
    this.renderMatchBar();
    if (!code) return;

    if (this.useOnline({ kind: 'join', code })) {
      // 進 lobby 之後一旦房間同步到滿員，refresh() 會自動切進 game 畫面，避免還沒載入時閃爍
      this.showScreen('lobby');
    }
  }

  private async requestMatchNotification(): Promise<void> {
    if (typeof Notification === 'undefined') return;
    try {
      await Notification.requestPermission();
    } catch {
      /* 瀏覽器拒絕或不支援時維持靜默 */
    }
    this.renderMatchBar();
  }

  private notifyMatched(): void {
    if (typeof document !== 'undefined' && document.hidden) {
      this.startTitleBlink();
    }
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
      try {
        const n = new Notification('圍牆棋配對成功！', {
          body: '對手已就緒，點此立刻進入對戰',
          tag: 'wallgo-match',
        });
        n.onclick = () => {
          window.focus();
          n.close();
        };
      } catch {
        /* 部份手機瀏覽器不允許直接 new Notification，改依賴音效與分頁標題閃爍 */
      }
    }
  }

  private startTitleBlink(): void {
    if (this.titleBlinkTimer !== null) return;
    let on = true;
    document.title = `【配對成功！】${this.baseTitle}`;
    this.titleBlinkTimer = window.setInterval(() => {
      on = !on;
      document.title = on ? `【配對成功！】${this.baseTitle}` : `【對手來了！】${this.baseTitle}`;
    }, 900);
  }

  private stopTitleBlink(): void {
    if (this.titleBlinkTimer !== null) {
      window.clearInterval(this.titleBlinkTimer);
      this.titleBlinkTimer = null;
    }
    document.title = this.baseTitle;
  }

  private renderMatchBar(): void {
    const snap = this.matchmaker?.snapshot();
    const wasShown = !this.el.matchBar.classList.contains('hidden');
    const show = !!snap && snap.status !== 'idle' && this.screen === 'game';
    this.el.matchBar.classList.toggle('hidden', !show);
    if (wasShown !== show) this.scheduleResize();
    if (!show || !snap) return;

    this.el.matchBar.classList.toggle('is-matched', snap.status === 'matched');
    this.el.matchBar.classList.toggle('is-error', snap.status === 'error');

    const elapsedSec = snap.startedAt ? Math.max(0, Math.floor((Date.now() - snap.startedAt) / 1000)) : 0;
    const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
    const ss = String(elapsedSec % 60).padStart(2, '0');
    this.el.matchElapsed.textContent = `${mm}:${ss}`;

    const label = setupById(snap.setupId).label;
    if (snap.status === 'matched') {
      this.el.matchText.textContent = `🎉 配對成功（${label}）！即將進入對戰…`;
    } else if (snap.status === 'error') {
      this.el.matchText.textContent = snap.error ?? '配對發生錯誤';
    } else if (snap.playersNeeded > 2) {
      this.el.matchText.textContent = `配對中 · ${label}（${snap.playersFound}/${snap.playersNeeded} 位）· 先跟電腦熱身`;
    } else {
      this.el.matchText.textContent = `配對中 · ${label} · 排隊期間可先跟電腦對練`;
    }

    const canAskNotify =
      snap.status === 'searching' &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'default';
    this.el.matchNotify.classList.toggle('hidden', !canAskNotify);
    this.el.matchEnter.classList.toggle('hidden', snap.status !== 'matched');
    this.el.matchCancel.textContent = snap.status === 'error' ? '關閉' : '取消配對';
  }

  // ------------------------------------------------------------ 音效、粒子與戰況反饋

  private triggerMoveJuice(
    view: SessionView,
    move: Move,
    mover: number,
    placed: boolean,
    nextScores: number[],
  ): void {
    const game = view.game;
    const theme = themeOf(mover);

    if (placed) {
      sound.playPlace();
      const pos = cellCenter(this.layout, move.to);
      this.spawnBurst(pos.x, pos.y, theme.base, 8, 'circle');
      return;
    }

    if (hasBreak(move)) {
      sound.playBreak();
      const wr = wallRect(this.layout, move.brk as WallId);
      this.spawnBurst(wr.x + wr.w / 2, wr.y + wr.h / 2, '#fbbf24', 18, 'square');
      this.shakeBoard();
    } else {
      sound.playWall();
    }

    if (move.wall !== NO_WALL) {
      const wr = wallRect(this.layout, move.wall);
      this.spawnBurst(wr.x + wr.w / 2, wr.y + wr.h / 2, theme.light, 9, 'square');
    }

    // 偵測這一步是否新封住領地，畫出漂浮 +N 分數提示
    const pos = cellCenter(this.layout, move.to);
    let maxGain = 0;
    for (let p = 0; p < nextScores.length; p++) {
      const gain = (nextScores[p] ?? 0) - (this.prevScores[p] ?? 0);
      if (gain > 0) {
        if (gain > maxGain) maxGain = gain;
        this.popups.push({
          x: pos.x,
          y: pos.y - 10,
          text: `+${gain}`,
          color: themeOf(p).light,
          life: 0.95,
          maxLife: 0.95,
        });
      }
    }
    if (maxGain > 0 && !game.finished) {
      sound.playSeal(maxGain);
    }

    if (game.finished) {
      sound.playVictory();
      const mid = this.layout.extent / 2;
      for (const w of winners(game)) {
        this.spawnBurst(mid, mid * 0.65, themeOf(w).base, 26, 'square');
        this.spawnBurst(mid, mid * 0.65, '#fde047', 16, 'circle');
      }
    }

    // 本機對電腦時，依關鍵戰況觸發電腦對手表情反應
    if (view.mode === 'local') {
      const seat = view.seats[mover];
      let reaction: string | null = null;
      if (game.finished && seat?.kind === 'ai') {
        reaction = pickAiReaction('aiWin');
      } else if (hasBreak(move) && seat?.kind === 'human') {
        reaction = pickAiReaction('humanBreak');
      } else if (maxGain >= 5) {
        reaction = pickAiReaction(seat?.kind === 'ai' ? 'aiBigSeal' : 'humanBigSeal');
      }
      if (reaction) {
        const aiSeat = view.seats.find((s) => s.kind === 'ai');
        if (aiSeat) this.scheduleAiEmote(aiSeat.index, reaction, this.nameOf(view, aiSeat.index));
      }
    }
  }

  private spawnBurst(x: number, y: number, color: string, count: number, shape: 'square' | 'circle'): void {
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
      const speed = 45 + Math.random() * 115;
      const maxLife = 0.38 + Math.random() * 0.34;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 20,
        size: 3.5 + Math.random() * 4.5,
        color,
        life: maxLife,
        maxLife,
        shape,
      });
    }
  }

  private stepEffects(dt: number): void {
    if (this.particles.length > 0) {
      for (const p of this.particles) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 180 * dt;
        p.life -= dt;
      }
      this.particles = this.particles.filter((p) => p.life > 0);
    }
    if (this.popups.length > 0) {
      for (const pop of this.popups) pop.life -= dt;
      this.popups = this.popups.filter((pop) => pop.life > 0);
    }
  }

  private shakeBoard(): void {
    this.el.boardWrap.classList.remove('shake');
    void this.el.boardWrap.offsetWidth;
    this.el.boardWrap.classList.add('shake');
  }

  // ------------------------------------------------------------ 皇室戰爭風格表情貼圖

  private buildEmotePicker(): void {
    this.el.emotePicker.replaceChildren();
    for (const em of EMOTES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'emote-choice';
      btn.dataset.emoteId = em.id;

      const emoji = document.createElement('span');
      emoji.className = 'emote-choice-emoji';
      emoji.textContent = em.emoji;

      const label = document.createElement('span');
      label.className = 'emote-choice-label';
      label.textContent = em.label;

      btn.append(emoji, label);
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.sendEmoteSticker(em.id);
        this.closeEmotePicker();
      });
      this.el.emotePicker.append(btn);
    }
  }

  private closeEmotePicker(): void {
    this.el.emotePicker.classList.add('hidden');
    this.el.emoteToggle.classList.remove('active');
  }

  private sendEmoteSticker(emoteId: string): void {
    const now = Date.now();
    if (now - this.lastEmoteSentAt < 2200) return;
    this.lastEmoteSentAt = now;

    const view = this.session.view();
    const mySeat = view.seats.find((s) => s.mine)?.index ?? view.game.current;
    this.spawnEmoteBubble(mySeat, emoteId, this.nameOf(view, mySeat));
    sound.playEmote(emoteId);
    this.session.sendEmote?.(emoteId);

    // 暫時進入冷卻視覺提示
    this.el.emoteToggle.disabled = true;
    window.setTimeout(() => {
      this.el.emoteToggle.disabled = false;
    }, 2200);

    if (view.mode === 'local') {
      const aiSeat = view.seats.find((s) => s.kind === 'ai');
      const reply = aiSeat ? pickAiReaction('humanEmote') : null;
      if (aiSeat && reply) {
        this.scheduleAiEmote(aiSeat.index, reply, this.nameOf(view, aiSeat.index));
      }
    }
  }

  private scheduleAiEmote(playerIndex: number, emoteId: string, who: string): void {
    if (this.aiEmoteTimer !== null) window.clearTimeout(this.aiEmoteTimer);
    this.aiEmoteTimer = window.setTimeout(() => {
      this.aiEmoteTimer = null;
      if (this.screen !== 'game') return;
      this.spawnEmoteBubble(playerIndex, emoteId, who);
      sound.playEmote(emoteId);
    }, 550);
  }

  private spawnEmoteBubble(playerIndex: number, emoteId: string, who: string): void {
    const def = emoteById(emoteId);
    if (!def) return;

    // 同一位玩家若連續發送，先清掉他上一顆氣泡避免疊在一起
    const existing = this.el.emoteStage.querySelector(`.emote-bubble.pos-${playerIndex % 4}`);
    existing?.remove();

    const bubble = document.createElement('div');
    bubble.className = `emote-bubble pos-${playerIndex % 4}`;
    bubble.style.setProperty('--bubble-color', themeOf(playerIndex).base);

    const emoji = document.createElement('span');
    emoji.className = 'emote-bubble-emoji';
    emoji.textContent = def.emoji;

    const body = document.createElement('div');
    body.className = 'emote-bubble-body';
    const whoEl = document.createElement('span');
    whoEl.className = 'emote-bubble-who';
    whoEl.textContent = who;
    const textEl = document.createElement('span');
    textEl.className = 'emote-bubble-text';
    textEl.textContent = def.label;
    body.append(whoEl, textEl);

    bubble.append(emoji, body);
    this.el.emoteStage.append(bubble);
    window.setTimeout(() => bubble.remove(), 2450);
  }

  // ------------------------------------------------------------ 外觀與靜音設定

  private openCustomizeModal(): void {
    this.renderCustomizationUi();
    this.el.customizeModal.classList.remove('hidden');
  }

  private closeCustomizeModal(): void {
    this.el.customizeModal.classList.add('hidden');
  }

  private updateMuteButton(): void {
    const m = sound.isMuted();
    this.el.toggleMute.textContent = m ? '🔇' : '🔊';
    this.el.toggleMute.classList.toggle('muted', m);
    this.el.toggleMute.setAttribute('aria-pressed', String(m));
    this.el.toggleMute.title = m ? '目前靜音（點擊開啟音效）' : '音效已開啟（點擊靜音）';
  }

  private renderCustomizationUi(): void {
    const tDef = themeDefOf(this.custom.theme);
    const sDef = SKINS.find((s) => s.id === this.custom.skin) ?? SKINS[0];
    this.el.profileAvatar.textContent = this.custom.avatar;
    this.el.profileName.textContent = this.el.playerName.value.trim() || loadPlayerName() || '玩家';
    this.el.profileTheme.textContent = `${tDef.name} · ${sDef.name}`;

    this.el.themeGrid.replaceChildren(
      ...THEMES.map((t) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `custom-choice${t.id === this.custom.theme ? ' active' : ''}`;
        const sw = document.createElement('span');
        sw.className = 'theme-swatches';
        for (const c of t.swatches) {
          const dot = document.createElement('span');
          dot.style.background = c;
          sw.append(dot);
        }
        const txt = document.createElement('span');
        txt.className = 'custom-choice-text';
        const b = document.createElement('b');
        b.textContent = t.name;
        const sm = document.createElement('small');
        sm.textContent = t.tagline;
        txt.append(b, sm);
        btn.append(sw, txt);
        btn.addEventListener('click', () => {
          this.custom = saveCustomization({ theme: t.id });
          applyThemeToDom(t.id);
          this.renderCustomizationUi();
          this.render();
        });
        return btn;
      }),
    );

    this.el.skinGrid.replaceChildren(
      ...SKINS.map((s) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `custom-choice${s.id === this.custom.skin ? ' active' : ''}`;
        const txt = document.createElement('span');
        txt.className = 'custom-choice-text';
        const b = document.createElement('b');
        b.textContent = s.name;
        const sm = document.createElement('small');
        sm.textContent = s.tagline;
        txt.append(b, sm);
        btn.append(txt);
        btn.addEventListener('click', () => {
          this.custom = saveCustomization({ skin: s.id });
          this.renderCustomizationUi();
          this.render();
        });
        return btn;
      }),
    );

    this.el.avatarGrid.replaceChildren(
      ...AVATARS.map((av) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `avatar-btn${av === this.custom.avatar ? ' active' : ''}`;
        btn.textContent = av;
        btn.addEventListener('click', () => {
          this.custom = saveCustomization({ avatar: av });
          this.renderCustomizationUi();
          this.refresh();
        });
        return btn;
      }),
    );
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
    startMatch: pick<HTMLButtonElement>('startMatch'),
    pickMatch: pick<HTMLButtonElement>('pickMatch'),
    matchBar: pick('matchBar'),
    matchText: pick('matchText'),
    matchElapsed: pick('matchElapsed'),
    matchNotify: pick<HTMLButtonElement>('matchNotify'),
    matchEnter: pick<HTMLButtonElement>('matchEnter'),
    matchCancel: pick<HTMLButtonElement>('matchCancel'),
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
    rulesList: pick('rulesList'),
    rulesFoot: pick('rulesFoot'),
    firstMoveRow: pick('firstMoveRow'),
    playerName: pick<HTMLInputElement>('playerName'),
    createRoom: pick<HTMLButtonElement>('createRoom'),
    joinCode: pick<HTMLInputElement>('joinCode'),
    joinRoom: pick<HTMLButtonElement>('joinRoom'),
    roomCode: pick('roomCode'),
    copyLink: pick<HTMLButtonElement>('copyLink'),
    leaveRoom: pick<HTMLButtonElement>('leaveRoom'),
    netStatus: pick('netStatus'),
    netNotice: pick('netNotice'),
    openCustomize: pick<HTMLButtonElement>('openCustomize'),
    toggleMute: pick<HTMLButtonElement>('toggleMute'),
    profileAvatar: pick('profileAvatar'),
    profileName: pick('profileName'),
    statsStrip: pick('statsStrip'),
    profileTheme: pick('profileTheme'),
    profileCustomize: pick<HTMLButtonElement>('profileCustomize'),
    emoteToggle: pick<HTMLButtonElement>('emoteToggle'),
    emotePicker: pick('emotePicker'),
    emoteStage: pick('emoteStage'),
    customizeModal: pick('customizeModal'),
    customizeBackdrop: pick('customizeBackdrop'),
    closeCustomize: pick<HTMLButtonElement>('closeCustomize'),
    themeGrid: pick('themeGrid'),
    skinGrid: pick('skinGrid'),
    avatarGrid: pick('avatarGrid'),
  });
}

function kindName(kind: number | undefined): string {
  if (kind === SQUARE) return '方形棋子';
  if (kind === CIRCLE) return '圓形棋子';
  return '棋子';
}
