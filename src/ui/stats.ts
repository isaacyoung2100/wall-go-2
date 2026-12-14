/**
 * 本機戰績統計。
 *
 * 只記「我明確是哪一方」的對局——同一台裝置多人輪流沒有單一的「我」，
 * 記了也沒有意義（見 controller 的 recordResult）。
 *
 * 跟電腦下的要依難度分開記：贏簡單跟贏困難混在同一個勝率裡，那個數字
 * 就不代表任何事情了。
 *
 * 純函式（recordGame / addOutcome / winRate）與儲存（load / save）分開，
 * 前者可以直接在測試裡跑，不需要 localStorage。
 */
import type { Difficulty } from '../ai';

const STORAGE_KEY = 'wallgo.stats.v1';

export type Outcome = 'win' | 'draw' | 'loss';

/** 這局的對手是誰 */
export type Opponent = { kind: 'ai'; difficulty: Difficulty } | { kind: 'online' };

export interface Tally {
  games: number;
  wins: number;
  draws: number;
  losses: number;
}

export interface Stats {
  v: 1;
  /** 所有有記錄的對局合計 */
  all: Tally;
  ai: Record<Difficulty, Tally>;
  online: Tally;
  /** 目前連勝。平手與落敗都歸零——「連勝」就該是連續贏 */
  streak: number;
  bestStreak: number;
  lastPlayedAt: number;
}

/** classifyGame 需要知道的座位資訊；刻意只取這幾個欄位，好在測試裡手寫 */
export interface SeatLike {
  index: number;
  kind: string;
  mine: boolean;
  difficulty?: Difficulty;
}

/**
 * 判斷這局算不算數、對手是誰、我是贏是輸。回傳 null 代表不該記。
 *
 * 不記的情況：
 * - 沒有任何座位是我的（純觀戰）
 * - 兩個以上座位是我的（同一台裝置多人輪流，沒有單一的「我」）
 * - 本機局但對手不全是電腦（混了其他真人座位）
 */
export function classifyGame(params: {
  mode: 'local' | 'online';
  seats: SeatLike[];
  winners: number[];
}): { outcome: Outcome; opponent: Opponent } | null {
  const mine = params.seats.filter((seat) => seat.mine);
  if (mine.length !== 1) return null;
  const me = mine[0];
  const others = params.seats.filter((seat) => seat.index !== me.index);
  if (others.length === 0) return null;

  let opponent: Opponent;
  if (params.mode === 'online') {
    opponent = { kind: 'online' };
  } else if (others.every((seat) => seat.kind === 'ai')) {
    opponent = { kind: 'ai', difficulty: hardestOf(others) };
  } else {
    return null;
  }

  const won = params.winners;
  const outcome: Outcome = !won.includes(me.index) ? 'loss' : won.length > 1 ? 'draw' : 'win';
  return { outcome, opponent };
}

const DIFFICULTY_ORDER: Difficulty[] = ['easy', 'normal', 'hard'];

/** 多個電腦座位時以最難的那個為準，不然三人局混難度會灌水 */
function hardestOf(seats: SeatLike[]): Difficulty {
  return seats.reduce<Difficulty>((acc, seat) => {
    const level = seat.difficulty ?? 'normal';
    return DIFFICULTY_ORDER.indexOf(level) > DIFFICULTY_ORDER.indexOf(acc) ? level : acc;
  }, 'easy');
}

export function emptyTally(): Tally {
  return { games: 0, wins: 0, draws: 0, losses: 0 };
}

export function emptyStats(): Stats {
  return {
    v: 1,
    all: emptyTally(),
    ai: { easy: emptyTally(), normal: emptyTally(), hard: emptyTally() },
    online: emptyTally(),
    streak: 0,
    bestStreak: 0,
    lastPlayedAt: 0,
  };
}

/** 把一個結果加進一筆累計，回傳新的（不改原本那筆） */
export function addOutcome(tally: Tally, outcome: Outcome): Tally {
  return {
    games: tally.games + 1,
    wins: tally.wins + (outcome === 'win' ? 1 : 0),
    draws: tally.draws + (outcome === 'draw' ? 1 : 0),
    losses: tally.losses + (outcome === 'loss' ? 1 : 0),
  };
}

/** 勝率 0~1。平手不算贏也不算輸，但算在分母裡 */
export function winRate(tally: Tally): number {
  return tally.games === 0 ? 0 : tally.wins / tally.games;
}

/** 記一局。純函式：回傳新的 Stats，不動傳進來的那份 */
export function recordGame(
  stats: Stats,
  outcome: Outcome,
  opponent: Opponent,
  now = Date.now(),
): Stats {
  const streak = outcome === 'win' ? stats.streak + 1 : 0;
  return {
    ...stats,
    all: addOutcome(stats.all, outcome),
    ai:
      opponent.kind === 'ai'
        ? { ...stats.ai, [opponent.difficulty]: addOutcome(stats.ai[opponent.difficulty], outcome) }
        : stats.ai,
    online: opponent.kind === 'online' ? addOutcome(stats.online, outcome) : stats.online,
    streak,
    bestStreak: Math.max(stats.bestStreak, streak),
    lastPlayedAt: now,
  };
}

/** 這局是不是打破了最高連勝紀錄（用來決定結算卡要不要特別說一句） */
export function isNewRecord(before: Stats, after: Stats): boolean {
  return after.bestStreak > before.bestStreak && after.bestStreak >= 2;
}

function readTally(raw: unknown): Tally {
  const t = raw as Partial<Tally> | undefined;
  const num = (v: unknown): number => (typeof v === 'number' && v >= 0 && Number.isFinite(v) ? Math.floor(v) : 0);
  return { games: num(t?.games), wins: num(t?.wins), draws: num(t?.draws), losses: num(t?.losses) };
}

/**
 * 讀出來的東西要當成不可信的：使用者改得到 localStorage，舊版格式也可能還在。
 * 任何一個欄位壞掉就用 0 補，不要讓首頁因為一個 NaN 整個炸掉。
 */
export function parseStats(raw: string | null): Stats {
  if (!raw) return emptyStats();
  try {
    const data = JSON.parse(raw) as Partial<Stats> | null;
    if (!data || typeof data !== 'object') return emptyStats();
    const streak = Math.max(0, Math.floor(Number(data.streak) || 0));
    return {
      v: 1,
      all: readTally(data.all),
      ai: {
        easy: readTally(data.ai?.easy),
        normal: readTally(data.ai?.normal),
        hard: readTally(data.ai?.hard),
      },
      online: readTally(data.online),
      streak,
      bestStreak: Math.max(streak, Math.floor(Number(data.bestStreak) || 0)),
      lastPlayedAt: Math.max(0, Math.floor(Number(data.lastPlayedAt) || 0)),
    };
  } catch {
    return emptyStats();
  }
}

export function loadStats(): Stats {
  if (typeof localStorage === 'undefined') return emptyStats();
  try {
    return parseStats(localStorage.getItem(STORAGE_KEY));
  } catch {
    return emptyStats();
  }
}

export function saveStats(stats: Stats): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
  } catch {
    // 無痕模式或配額滿了都會丟——戰績不是關鍵資料，記不起來就算了
  }
}

export function clearStats(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 同上
  }
}
