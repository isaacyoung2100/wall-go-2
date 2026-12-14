import { describe, expect, it } from 'vitest';
import {
  addOutcome,
  classifyGame,
  emptyStats,
  emptyTally,
  isNewRecord,
  parseStats,
  recordGame,
  winRate,
  type Stats,
} from '../src/ui/stats';

/** 連著記好幾局，省得每個測試都寫一長串 */
function play(stats: Stats, results: Array<'win' | 'draw' | 'loss'>): Stats {
  let out = stats;
  for (const r of results) out = recordGame(out, r, { kind: 'ai', difficulty: 'normal' });
  return out;
}

describe('戰績累計', () => {
  it('勝負平各記各的，總場數是三者相加', () => {
    const s = play(emptyStats(), ['win', 'loss', 'draw', 'win']);
    expect(s.all).toEqual({ games: 4, wins: 2, draws: 1, losses: 1 });
    expect(s.all.wins + s.all.draws + s.all.losses).toBe(s.all.games);
  });

  it('recordGame 是純函式，不會改到傳進去的那份', () => {
    const before = emptyStats();
    const snapshot = JSON.stringify(before);
    recordGame(before, 'win', { kind: 'online' });
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it('難度分開記，跟電腦下的不會算進線上戰績', () => {
    let s = emptyStats();
    s = recordGame(s, 'win', { kind: 'ai', difficulty: 'hard' });
    s = recordGame(s, 'loss', { kind: 'ai', difficulty: 'easy' });
    s = recordGame(s, 'win', { kind: 'online' });
    expect(s.ai.hard.wins).toBe(1);
    expect(s.ai.easy.losses).toBe(1);
    expect(s.ai.normal.games).toBe(0);
    expect(s.online.wins).toBe(1);
    expect(s.all.games).toBe(3);
  });
});

describe('連勝', () => {
  it('連贏會累加，最高連勝跟著往上', () => {
    const s = play(emptyStats(), ['win', 'win', 'win']);
    expect(s.streak).toBe(3);
    expect(s.bestStreak).toBe(3);
  });

  it('輸了歸零，但最高連勝留著', () => {
    const s = play(emptyStats(), ['win', 'win', 'loss']);
    expect(s.streak).toBe(0);
    expect(s.bestStreak).toBe(2);
  });

  it('平手也算斷——「連勝」就該是連續贏', () => {
    const s = play(emptyStats(), ['win', 'win', 'draw']);
    expect(s.streak).toBe(0);
    expect(s.bestStreak).toBe(2);
  });

  it('斷掉之後重新連勝，超過舊紀錄才更新', () => {
    let s = play(emptyStats(), ['win', 'win', 'loss']);
    s = play(s, ['win', 'win']);
    expect(s.bestStreak).toBe(2);
    s = play(s, ['win']);
    expect(s.streak).toBe(3);
    expect(s.bestStreak).toBe(3);
  });

  it('只有真的破紀錄而且至少兩連勝才算新紀錄', () => {
    const start = emptyStats();
    const first = recordGame(start, 'win', { kind: 'online' });
    expect(isNewRecord(start, first)).toBe(false); // 第一勝不特別慶祝
    const second = recordGame(first, 'win', { kind: 'online' });
    expect(isNewRecord(first, second)).toBe(true);
    const lost = recordGame(second, 'loss', { kind: 'online' });
    expect(isNewRecord(second, lost)).toBe(false);
  });
});

describe('勝率', () => {
  it('沒有對局時是 0，不是 NaN', () => {
    expect(winRate(emptyTally())).toBe(0);
  });

  it('平手算在分母裡', () => {
    const t = addOutcome(addOutcome(emptyTally(), 'win'), 'draw');
    expect(winRate(t)).toBe(0.5);
  });
});

describe('讀取壞掉的資料', () => {
  it('沒有資料就是空的', () => {
    expect(parseStats(null)).toEqual(emptyStats());
  });

  it('不是 JSON 不會炸，退回空的', () => {
    expect(parseStats('{壞掉的')).toEqual(emptyStats());
  });

  it('欄位是 NaN 或負數都補成 0', () => {
    const s = parseStats(JSON.stringify({ all: { games: -5, wins: 'abc' }, streak: NaN }));
    expect(s.all).toEqual({ games: 0, wins: 0, draws: 0, losses: 0 });
    expect(s.streak).toBe(0);
    expect(Number.isFinite(s.bestStreak)).toBe(true);
  });

  it('最高連勝不會小於目前連勝', () => {
    const s = parseStats(JSON.stringify({ streak: 7, bestStreak: 2 }));
    expect(s.bestStreak).toBe(7);
  });

  it('讀得回正常存進去的東西', () => {
    const s = play(emptyStats(), ['win', 'win', 'loss']);
    expect(parseStats(JSON.stringify(s))).toEqual(s);
  });
});

describe('判斷這局算不算數、是贏是輸', () => {
  const seat = (index: number, kind: string, mine: boolean, difficulty?: 'easy' | 'normal' | 'hard') => ({
    index,
    kind,
    mine,
    difficulty,
  });

  it('自己跟電腦下，贏了就是贏，難度跟著記', () => {
    const v = classifyGame({
      mode: 'local',
      seats: [seat(0, 'human', true), seat(1, 'ai', false, 'hard')],
      winners: [0],
    });
    expect(v).toEqual({ outcome: 'win', opponent: { kind: 'ai', difficulty: 'hard' } });
  });

  it('贏家不只我一個就是平手', () => {
    const v = classifyGame({
      mode: 'local',
      seats: [seat(0, 'human', true), seat(1, 'ai', false, 'normal')],
      winners: [0, 1],
    });
    expect(v?.outcome).toBe('draw');
  });

  it('贏家沒有我就是輸', () => {
    const v = classifyGame({
      mode: 'local',
      seats: [seat(0, 'human', true), seat(1, 'ai', false, 'normal')],
      winners: [1],
    });
    expect(v?.outcome).toBe('loss');
  });

  it('同一台裝置多人輪流不記——沒有單一的「我」', () => {
    const v = classifyGame({
      mode: 'local',
      seats: [seat(0, 'human', true), seat(1, 'human', true)],
      winners: [0],
    });
    expect(v).toBeNull();
  });

  it('本機局混了其他真人座位也不記', () => {
    const v = classifyGame({
      mode: 'local',
      seats: [seat(0, 'human', true), seat(1, 'ai', false, 'easy'), seat(2, 'human', true)],
      winners: [0],
    });
    expect(v).toBeNull();
  });

  it('純觀戰（沒有座位是我的）不記', () => {
    const v = classifyGame({
      mode: 'online',
      seats: [seat(0, 'remote', false), seat(1, 'remote', false)],
      winners: [0],
    });
    expect(v).toBeNull();
  });

  it('線上局記成 online，不管對面是人還是電腦', () => {
    const v = classifyGame({
      mode: 'online',
      seats: [seat(0, 'human', true), seat(1, 'ai', false, 'easy')],
      winners: [0],
    });
    expect(v?.opponent).toEqual({ kind: 'online' });
  });

  it('三人局混難度時以最難的為準，不灌水', () => {
    const v = classifyGame({
      mode: 'local',
      seats: [seat(0, 'human', true), seat(1, 'ai', false, 'easy'), seat(2, 'ai', false, 'hard')],
      winners: [0],
    });
    expect(v?.opponent).toEqual({ kind: 'ai', difficulty: 'hard' });
  });

  it('電腦座位沒寫難度時當成普通', () => {
    const v = classifyGame({
      mode: 'local',
      seats: [seat(0, 'human', true), seat(1, 'ai', false)],
      winners: [1],
    });
    expect(v?.opponent).toEqual({ kind: 'ai', difficulty: 'normal' });
  });
});
