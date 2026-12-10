import { describe, expect, it } from 'vitest';
import {
  DIR_E,
  SETUPS,
  applyMove,
  cellOf,
  createGame,
  isLegalMove,
  isTerminal,
  legalMoves,
  score,
  setupById,
  wallAtSide,
} from '../src/engine';
import type { GameState } from '../src/engine';
import { AI_PROFILES, chooseMove, estimate } from '../src/ai';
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

  it('AI 對隨機走子應該壓倒性獲勝', () => {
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
