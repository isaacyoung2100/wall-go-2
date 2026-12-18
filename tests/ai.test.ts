import { describe, expect, it } from 'vitest';
import {
  DIR_E,
  SETUPS,
  applyMove,
  cellOf,
  createGame,
  draftingNow,
  isLegalMove,
  isTerminal,
  legalMoves,
  score,
  setupById,
  wallAtSide,
} from '../src/engine';
import type { GameState } from '../src/engine';
import { AI_PROFILES, chooseMove, estimate, evaluate } from '../src/ai';
import type { AiProfile } from '../src/ai';

const S = 7;
const at = (c: number, r: number) => cellOf(S, c, r);

const DETERMINISTIC: AiProfile = { id: 'hard', label: 'test', depth: 2, beam: 999, budgetMs: 5000, noise: 0 };
const zero = () => 0;

function rngFrom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe('領地估算', () => {
  it('估算總和不超過盤面格數', () => {
    const state = createGame(setupById('4p2').config);
    const buf = new Array<number>(4).fill(0);
    for (let i = 0; i < 20 && !state.finished; i++) {
      estimate(state, buf);
      expect(buf.reduce((a, x) => a + x, 0)).toBeLessThanOrEqual(49);
      expect(buf.every((x) => x >= 0)).toBe(true);
      const moves = legalMoves(state);
      applyMove(state, moves[(i * 61) % moves.length]);
    }
  });

  // 開局對每一方都必須公平，否則先天就有人吃虧。三人盤面做不出精確的三回旋對稱，
  // 位置是用 scripts/find3p.ts 搜出來的，這條測試確保它（和其他盤式）不會被改壞。
  it.each(SETUPS)('$label 開局時各方勢力完全均等', (setup) => {
    const state = createGame(setup.config);
    // II 三人局開局盤上一枚棋都沒有（全靠布子），沒有「開局勢力」可比
    if (state.owner.every((o) => o === -1)) return;
    const buf = new Array<number>(setup.playerCount).fill(0);
    estimate(state, buf);
    expect(new Set(buf).size).toBe(1);
    // 等距的格子算未定、不歸任何人，所以總和會小於 49；重點是每一方都拿到同樣多
    expect(buf.every((v) => v > 0)).toBe(true);
    expect(buf.reduce((a, x) => a + x, 0)).toBeGreaterThanOrEqual(36);
  });

  it('終局時估算與實際計分完全一致', () => {
    for (const setup of SETUPS) {
      for (let seed = 1; seed <= 6; seed++) {
        const state = createGame(setup.config);
        const next = rngFrom(seed * 7717);
        while (!state.finished) {
          const moves = legalMoves(state);
          applyMove(state, moves[Math.floor(next() * moves.length)]);
        }
        // 只有「所有區域都分乾淨」的結局才會跟估算一致。牆用完而結束的局面
        // 盤上還留著兩方共存的區域，那些格子誰都不得分，估算卻會分給最近的一方。
        if (!isTerminal(state)) continue;
        const buf = new Array<number>(setup.playerCount).fill(0);
        estimate(state, buf);
        expect(buf).toEqual(score(state).scores);
      }
    }
  });
});

describe('AI 選步', () => {
  it.each(SETUPS)('$label 的每個難度都回傳合法回合', (setup) => {
    for (const profile of Object.values(AI_PROFILES)) {
      const state = createGame(setup.config);
      const result = chooseMove(state, { profile, random: zero });
      expect(result).not.toBeNull();
      expect(isLegalMove(state, result!.move)).toBe(true);
      expect(result!.depthReached).toBeGreaterThanOrEqual(1);
      expect(result!.nodes).toBeGreaterThan(0);
    }
  });

  it('沒有合法回合時回傳 null', () => {
    const state = createGame({
      size: S,
      playerCount: 2,
      maxSteps: 2,
      allowStay: true,
      draftOrder: [],
      wallBudget: 0,
      startPositions: [[at(0, 0)], [at(6, 6)]],
    });
    state.walls[wallAtSide(S, at(0, 0), DIR_E)] = 1;
    state.walls[wallAtSide(S, at(0, 1), DIR_E)] = 1;
    state.walls[wallAtSide(S, at(0, 0), 2)] = 1;
    // 把 (0,0) 單格封死
    const sealed = createGame({
      size: S,
      playerCount: 2,
      maxSteps: 2,
      allowStay: true,
      draftOrder: [],
      wallBudget: 0,
      startPositions: [[at(0, 0)], [at(6, 6)]],
    });
    sealed.walls[wallAtSide(S, at(0, 0), DIR_E)] = 1;
    sealed.walls[wallAtSide(S, at(0, 0), 2)] = 1;
    expect(legalMoves(sealed, 0)).toEqual([]);
    expect(chooseMove(sealed, { profile: DETERMINISTIC, random: zero })).toBeNull();
  });

  it('找得到一步封死、直接鎖定勝利的關鍵位置', () => {
    const state = createGame({
      size: S,
      playerCount: 2,
      maxSteps: 2,
      allowStay: true,
      draftOrder: [],
      wallBudget: 0,
      startPositions: [[at(3, 6)], [at(5, 3)]],
    });
    for (let r = 0; r <= 5; r++) state.walls[wallAtSide(S, at(3, r), DIR_E)] = 1;
    expect(isTerminal(state)).toBe(false);

    const result = chooseMove(state, { profile: DETERMINISTIC, random: zero });
    expect(result).not.toBeNull();
    expect(result!.move.wall).toBe(wallAtSide(S, at(3, 6), DIR_E));
    applyMove(state, result!.move);
    expect(state.finished).toBe(true);
    expect(score(state).scores).toEqual([28, 21]);
  });

  it('不會選擇把自己關進小空間的自殺步', () => {
    // (0,0) 只差一道牆就會把自己困在 1 格裡；對手在遠方，沒有任何理由這樣做
    const state = createGame({
      size: S,
      playerCount: 2,
      maxSteps: 2,
      allowStay: true,
      draftOrder: [],
      wallBudget: 0,
      startPositions: [[at(0, 0)], [at(6, 6)]],
    });
    state.walls[wallAtSide(S, at(0, 0), 2)] = 1; // 南側
    const result = chooseMove(state, { profile: DETERMINISTIC, random: zero })!;
    const suicide = result.move.to === at(0, 0) && result.move.wall === wallAtSide(S, at(0, 0), DIR_E);
    expect(suicide).toBe(false);
  });

  it('遵守時間預算', () => {
    const state = createGame(setupById('2p4').config);
    let clock = 0;
    const result = chooseMove(state, {
      profile: { id: 'hard', label: 'tight', depth: 8, beam: 999, budgetMs: 50, noise: 0 },
      random: zero,
      now: () => (clock += 7),
    });
    expect(result).not.toBeNull();
    expect(isLegalMove(state, result!.move)).toBe(true);
  });
});

describe('AI 對局強度', () => {
  function playMatch(setupId: string, aiSeat: number, seed: number, profile: AiProfile): GameState {
    const state = createGame(setupById(setupId).config);
    const next = rngFrom(seed);
    let guard = 0;
    while (!state.finished) {
      expect(++guard).toBeLessThan(200);
      if (state.current === aiSeat) {
        const result = chooseMove(state, { profile, random: zero });
        expect(result).not.toBeNull();
        expect(isLegalMove(state, result!.move)).toBe(true);
        applyMove(state, result!.move);
      } else {
        const moves = legalMoves(state);
        applyMove(state, moves[Math.floor(next() * moves.length)]);
      }
    }
    return state;
  }

  // 要完整下 10 局，單機約 5–8 秒；vitest 5 會照實計時，所以明確給比預設 5 秒寬的上限
  it('AI 對隨機走子應該壓倒性獲勝', { timeout: 30_000 }, () => {
    let wins = 0;
    let games = 0;
    const margins: number[] = [];
    for (let seat = 0; seat <= 1; seat++) {
      for (let seed = 1; seed <= 5; seed++) {
        const state = playMatch('2p4', seat, seed * 104729, AI_PROFILES.normal);
        const { scores } = state.finished ? score(state) : score(state);
        const mine = scores[seat];
        const theirs = scores[1 - seat];
        margins.push(mine - theirs);
        if (mine > theirs) wins++;
        games++;
      }
    }
    expect(games).toBe(10);
    expect(wins).toBeGreaterThanOrEqual(9);
    expect(Math.min(...margins)).toBeGreaterThan(-10);
  });

  it('AI 互相對戰也能正常結束', () => {
    const state = createGame(setupById('4p2').config);
    let guard = 0;
    while (!state.finished) {
      expect(++guard).toBeLessThan(200);
      const result = chooseMove(state, { profile: AI_PROFILES.easy, random: rngFrom(guard) });
      expect(result).not.toBeNull();
      applyMove(state, result!.move);
    }
    expect(isTerminal(state)).toBe(true);
    const b = score(state);
    expect(b.contested).toBe(0);
    expect(b.scores.reduce((a, x) => a + x, 0) + b.neutral).toBe(49);
  });
});

describe('評估函式的計分路徑', () => {
  it('對局結束時 evaluate 填進 buf 的就是真正的分數', () => {
    // evaluate 內部有一套不配置記憶體的計分（sealedInto），必須跟 engine 的
    // score() 完全一致，否則 AI 會對已成定局的盤面給出錯誤的評價。
    let checked = 0;
    for (const setup of SETUPS) {
      for (let seed = 1; seed <= 5; seed++) {
        const state = createGame(setup.config);
        const next = rngFrom(seed * 104729);
        while (!state.finished) {
          const moves = legalMoves(state);
          applyMove(state, moves[Math.floor(next() * moves.length)]);
        }
        const buf = new Array<number>(setup.playerCount).fill(0);
        evaluate(state, 0, buf);
        expect(buf).toEqual(score(state).scores);
        checked++;
      }
    }
    expect(checked).toBe(SETUPS.length * 5);
  });

  it('牆還很多時相信估算，牆用完時只相信已經封好的地', () => {
    const state = createGame(setupById('2p4').config);
    while (draftingNow(state)) applyMove(state, legalMoves(state)[0]);

    const budget = state.config.wallBudget;
    const buf = new Array<number>(2).fill(0);
    const est = new Array<number>(2).fill(0);
    const sealed = score(state).scores;
    estimate(state, est);

    // 開局：牆還是滿的，評估值應該貼近純估算
    evaluate(state, 0, buf);
    expect(buf[0]).toBeCloseTo(est[0], 5);

    // 把兩邊的牆都當成用光：評估值應該退回實際已封的領地
    state.wallsUsed[0] = budget;
    state.wallsUsed[1] = budget;
    evaluate(state, 0, buf);
    expect(buf[0]).toBeCloseTo(sealed[0], 5);
    expect(buf[1]).toBeCloseTo(sealed[1], 5);
  });
});
