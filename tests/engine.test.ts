import { describe, expect, it } from 'vitest';
import {
  DIR_COUNT,
  DIR_E,
  DIR_N,
  DIR_S,
  DIR_W,
  SETUPS,
  applyMove,
  breakableReach,
  breaksLeft,
  cellOf,
  components,
  CIRCLE,
  NO_WALL,
  SQUARE,
  createGame,
  draftingNow,
  geometry,
  hasBreak,
  hasLegalMove,
  isLegalMove,
  isTerminal,
  largestAreas,
  legalMoves,
  legalWalls,
  moveKey,
  pawnsOf,
  reachable,
  score,
  setupById,
  undoMove,
  wallAtSide,
  wallsLeft,
  wallGeom,
  winners,
  withMove,
} from '../src/engine';
import type { GameState, Move, PieceKind } from '../src/engine';

const S = 7;
const at = (c: number, r: number) => cellOf(S, c, r);

function freshGame(setupId = '4p2'): GameState {
  return createGame(setupById(setupId).config);
}

function lcg(seed: number): () => number {
  let rng = seed >>> 0;
  return () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 0x100000000;
  };
}

/**
 * 把布子階段隨機走完，回到一般行棋的盤面。
 * 測行棋、蓋牆的案例要從這裡拿盤面，不然第一個合法回合會是「放子」。
 */
function afterDraft(setupId: string, seed = 20260101): GameState {
  const state = createGame(setupById(setupId).config);
  const next = lcg(seed);
  while (draftingNow(state)) {
    const moves = legalMoves(state);
    applyMove(state, moves[Math.floor(next() * moves.length)]);
  }
  return state;
}

/** 空棋盤、單一棋子，用來測試移動與蓋牆的幾何 */
function sandbox(pawns: Array<[number, number, number]> = [[3, 3, 0]]): GameState {
  const state = createGame({
    size: S,
    playerCount: 2,
    maxSteps: 2,
    allowStay: true,
    draftOrder: [],
    wallBudget: 0,
    startPositions: [[], []],
  });
  for (const [c, r, player] of pawns) state.owner[at(c, r)] = player;
  return state;
}

function build(state: GameState, c: number, r: number, dir: number): void {
  const id = wallAtSide(S, at(c, r), dir);
  expect(id).toBeGreaterThanOrEqual(0);
  state.walls[id] = 1;
}

// ---------------------------------------------------------------- 幾何

describe('geometry', () => {
  it('牆的數量符合 7x7 盤面', () => {
    const geo = geometry(S);
    expect(geo.cellCount).toBe(49);
    expect(geo.hCount).toBe(42);
    expect(geo.vCount).toBe(42);
    expect(geo.wallCount).toBe(84);
  });

  it('相鄰兩格共用同一道牆（雙向一致）', () => {
    const geo = geometry(S);
    const opposite = [DIR_S, DIR_W, DIR_N, DIR_E];
    for (let cell = 0; cell < geo.cellCount; cell++) {
      for (let dir = 0; dir < DIR_COUNT; dir++) {
        const nb = geo.neighbor[cell * DIR_COUNT + dir];
        const wall = geo.edgeWall[cell * DIR_COUNT + dir];
        if (nb < 0) {
          expect(wall).toBe(-1);
          continue;
        }
        expect(geo.edgeWall[nb * DIR_COUNT + opposite[dir]]).toBe(wall);
        expect(geo.neighbor[nb * DIR_COUNT + opposite[dir]]).toBe(cell);
      }
    }
  });

  it('每道牆都能還原出唯一的幾何位置', () => {
    const geo = geometry(S);
    const seen = new Set<string>();
    for (let id = 0; id < geo.wallCount; id++) {
      const g = wallGeom(S, id);
      const key = `${g.orientation}:${g.c},${g.r}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      if (g.orientation === 'h') {
        expect(wallAtSide(S, at(g.c, g.r), DIR_S)).toBe(id);
        expect(wallAtSide(S, at(g.c, g.r + 1), DIR_N)).toBe(id);
      } else {
        expect(wallAtSide(S, at(g.c, g.r), DIR_E)).toBe(id);
        expect(wallAtSide(S, at(g.c + 1, g.r), DIR_W)).toBe(id);
      }
    }
    expect(seen.size).toBe(84);
  });
});

// ---------------------------------------------------------------- 開局

describe('開局佈置', () => {
  it.each(SETUPS)('$label 的棋子數與對稱性正確', (setup) => {
    const state = createGame(setup.config);
    const onBoard = setup.pawnsPerPlayer - setup.draftPerPlayer;
    expect(state.owner.filter((o) => o !== -1).length).toBe(setup.playerCount * onBoard);
    for (let p = 0; p < setup.playerCount; p++) {
      expect(pawnsOf(state, p).length).toBe(onBoard);
    }
    // 布完之後每個人都該有完整的枚數
    const ready = afterDraft(setup.id);
    for (let p = 0; p < setup.playerCount; p++) {
      expect(pawnsOf(ready, p).length).toBe(setup.pawnsPerPlayer);
    }
    expect(draftingNow(ready)).toBe(false);
    expect(state.walls.every((w) => w === 0)).toBe(true);
    expect(state.finished).toBe(false);
    expect(isTerminal(state)).toBe(false);
  });

  it('起始格重複會被擋下來', () => {
    expect(() =>
      createGame({ size: S, playerCount: 2, maxSteps: 2, allowStay: true, draftOrder: [], wallBudget: 0, startPositions: [[0], [0]] }),
    ).toThrow(/duplicate/);
  });

  it('四人盤面以盤心旋轉 90 度後重合', () => {
    const state = freshGame('4p2');
    const rot = (cell: number) => at(S - 1 - ((cell / S) | 0), cell % S);
    for (let p = 0; p < 4; p++) {
      const next = (p + 1) % 4;
      const rotated = pawnsOf(state, p).map(rot).sort((a, b) => a - b);
      expect(rotated).toEqual(pawnsOf(state, next).sort((a, b) => a - b));
    }
  });
});

// ---------------------------------------------------------------- 移動

describe('移動規則', () => {
  it('空曠盤面中央可達 13 格（含原地）', () => {
    const state = sandbox();
    const dests = reachable(state, at(3, 3));
    expect(dests.length).toBe(13);
    expect(dests).toContain(at(3, 3));
    expect(dests).toContain(at(1, 3));
    expect(dests).toContain(at(2, 2));
    expect(dests).not.toContain(at(0, 3));
    expect(dests).not.toContain(at(2, 1));
  });

  it('不允許原地不動時結果不含起點', () => {
    const state = sandbox();
    const stay = createGame({ ...state.config, allowStay: false, startPositions: [[at(3, 3)], []] });
    expect(reachable(stay, at(3, 3))).not.toContain(at(3, 3));
    expect(reachable(stay, at(3, 3)).length).toBe(12);
  });

  it('角落棋子可達範圍較小', () => {
    const state = sandbox([[0, 0, 0]]);
    const dests = reachable(state, at(0, 0));
    expect(dests.sort((a, b) => a - b)).toEqual(
      [at(0, 0), at(1, 0), at(2, 0), at(0, 1), at(1, 1), at(0, 2)].sort((a, b) => a - b),
    );
  });

  it('牆會阻擋通行，而且是雙向的', () => {
    const state = sandbox();
    build(state, 3, 3, DIR_E);
    const dests = reachable(state, at(3, 3));
    expect(dests).not.toContain(at(4, 3));
    expect(dests).not.toContain(at(5, 3));
    expect(dests).toContain(at(4, 2));
    expect(reachable(sandbox([[4, 3, 0]]), at(4, 3))).toContain(at(3, 3));
    const blocked = sandbox([[4, 3, 0]]);
    build(blocked, 3, 3, DIR_E);
    expect(reachable(blocked, at(4, 3))).not.toContain(at(3, 3));
  });

  it('牆可以繞過：兩步仍能抵達牆後的格子', () => {
    const state = sandbox();
    build(state, 3, 3, DIR_E);
    expect(reachable(state, at(3, 3))).not.toContain(at(4, 3));
    const open = sandbox();
    build(open, 3, 3, DIR_E);
    build(open, 3, 2, DIR_E);
    build(open, 3, 4, DIR_E);
    const dests = reachable(open, at(3, 3));
    expect(dests).not.toContain(at(4, 3));
    expect(dests).not.toContain(at(4, 2));
  });

  it('其他棋子不能穿過也不能落在上面', () => {
    const state = sandbox([
      [3, 3, 0],
      [4, 3, 1],
    ]);
    const dests = reachable(state, at(3, 3));
    expect(dests).not.toContain(at(4, 3));
    expect(dests).not.toContain(at(5, 3));
    expect(dests).toContain(at(4, 2));
    expect(dests).toContain(at(4, 4));
  });

  it('自己的棋子一樣會擋路', () => {
    const state = sandbox([
      [3, 3, 0],
      [3, 2, 0],
    ]);
    const dests = reachable(state, at(3, 3));
    expect(dests).not.toContain(at(3, 2));
    expect(dests).not.toContain(at(3, 1));
  });

  it('四面被牆封死的棋子只能留在原地', () => {
    const state = sandbox();
    build(state, 3, 3, DIR_N);
    build(state, 3, 3, DIR_E);
    build(state, 3, 3, DIR_S);
    build(state, 3, 3, DIR_W);
    expect(reachable(state, at(3, 3))).toEqual([at(3, 3)]);
    expect(legalWalls(state, at(3, 3))).toEqual([]);
    expect(legalMoves(state, 0)).toEqual([]);
    expect(hasLegalMove(state, 0)).toBe(false);
  });
});

// ---------------------------------------------------------------- 蓋牆

describe('蓋牆規則', () => {
  it('邊界不算可蓋位置', () => {
    const state = sandbox();
    expect(legalWalls(state, at(0, 0)).length).toBe(2);
    expect(legalWalls(state, at(3, 0)).length).toBe(3);
    expect(legalWalls(state, at(3, 3)).length).toBe(4);
    expect(legalWalls(state, at(6, 6)).length).toBe(2);
  });

  it('已蓋過的位置不能重複蓋', () => {
    const state = sandbox();
    build(state, 3, 3, DIR_N);
    const walls = legalWalls(state, at(3, 3));
    expect(walls.length).toBe(3);
    expect(walls).not.toContain(wallAtSide(S, at(3, 3), DIR_N));
  });
});

// ---------------------------------------------------------------- 合法回合

describe('合法回合', () => {
  it('每個合法回合都一定蓋得下一道牆', () => {
    const state = freshGame('4p2');
    const moves = legalMoves(state);
    expect(moves.length).toBeGreaterThan(0);
    for (const m of moves) {
      expect(m.wall).toBeGreaterThanOrEqual(0);
      expect(state.owner[m.from]).toBe(state.current);
      expect(isLegalMove(state, m)).toBe(true);
    }
    expect(new Set(moves.map(moveKey)).size).toBe(moves.length);
  });

  it('開局時合法回合數 = 可達格數 × 該格可蓋牆數', () => {
    const state = freshGame('4p2');
    let expected = 0;
    for (const from of pawnsOf(state, 0)) {
      for (const to of reachable(state, from)) expected += legalWalls(state, to).length;
    }
    expect(legalMoves(state, 0).length).toBe(expected);
  });

  it('擋下不合法的回合', () => {
    const state = freshGame('4p2');
    const mine = pawnsOf(state, 0)[0];
    const theirs = pawnsOf(state, 1)[0];
    expect(isLegalMove(state, { from: theirs, to: theirs, wall: legalWalls(state, theirs)[0] })).toBe(false);
    expect(isLegalMove(state, { from: mine, to: at(6, 6), wall: 0 })).toBe(false);
    expect(isLegalMove(state, { from: mine, to: mine, wall: -1 })).toBe(false);
    expect(isLegalMove(state, { from: -5, to: mine, wall: 0 })).toBe(false);
    const legal = legalMoves(state, 0)[0];
    expect(isLegalMove(state, legal, 1)).toBe(false);
    const used = { ...legal };
    state.walls[used.wall] = 1;
    expect(isLegalMove(state, used)).toBe(false);
  });
});

// ---------------------------------------------------------------- 套用與還原

describe('套用與還原', () => {
  it('applyMove 之後 undoMove 能完整還原', () => {
    const state = afterDraft('2p4');
    const baseHistory = state.history.length;
    const snapshot = {
      owner: state.owner.slice(),
      walls: state.walls.slice(),
      current: state.current,
      turn: state.turn,
      finished: state.finished,
    };
    for (const move of legalMoves(state).slice(0, 40)) {
      const undo = applyMove(state, move);
      expect(state.walls[move.wall]).toBe(1);
      expect(state.owner[move.to]).toBe(undo.prevCurrent);
      undoMove(state, undo);
      expect([...state.owner]).toEqual([...snapshot.owner]);
      expect([...state.walls]).toEqual([...snapshot.walls]);
      expect(state.current).toBe(snapshot.current);
      expect(state.turn).toBe(snapshot.turn);
      expect(state.finished).toBe(snapshot.finished);
      expect(state.history.length).toBe(baseHistory);
    }
  });

  it('深層巢狀的 apply/undo 也能還原（AI 搜尋情境）', () => {
    const state = freshGame('2p4');
    const before = { owner: [...state.owner], walls: [...state.walls] };
    const undos = [];
    for (let d = 0; d < 8; d++) {
      const moves = legalMoves(state);
      if (moves.length === 0) break;
      undos.push(applyMove(state, moves[(d * 37) % moves.length]));
    }
    while (undos.length > 0) undoMove(state, undos.pop()!);
    expect([...state.owner]).toEqual(before.owner);
    expect([...state.walls]).toEqual(before.walls);
    expect(state.current).toBe(0);
    expect(state.turn).toBe(0);
  });

  it('輪次依序輪轉', () => {
    const state = freshGame('4p2');
    const seen: number[] = [];
    for (let i = 0; i < 8 && !state.finished; i++) {
      seen.push(state.current);
      applyMove(state, legalMoves(state)[0]);
    }
    expect(seen).toEqual([0, 1, 2, 3, 0, 1, 2, 3]);
  });
});

// ---------------------------------------------------------------- 區域與計分

describe('區域與計分', () => {
  it('空盤是單一連通區域', () => {
    const state = sandbox();
    const { list } = components(state);
    expect(list.length).toBe(1);
    expect(list[0].cells.length).toBe(49);
    expect(list[0].owners).toEqual([0]);
  });

  it('把左上角的 2x2 封起來會形成獨立區域', () => {
    const state = sandbox([[0, 0, 0]]);
    build(state, 1, 0, DIR_E);
    build(state, 1, 1, DIR_E);
    build(state, 0, 1, DIR_S);
    build(state, 1, 1, DIR_S);
    const { list } = components(state);
    expect(list.length).toBe(2);
    const small = list.find((c) => c.cells.length === 4)!;
    expect(small).toBeDefined();
    expect(small.owners).toEqual([0]);
    expect(score(state).scores[0]).toBe(4);
  });

  it('中央縱切成兩半：各自擁有一半', () => {
    const state = sandbox([
      [1, 3, 0],
      [5, 3, 1],
    ]);
    for (let r = 0; r < S; r++) build(state, 3, r, DIR_E);
    const { list } = components(state);
    expect(list.length).toBe(2);
    const breakdown = score(state);
    expect(breakdown.scores[0]).toBe(28);
    expect(breakdown.scores[1]).toBe(21);
    expect(breakdown.contested).toBe(0);
    expect(breakdown.neutral).toBe(0);
    expect(isTerminal(state)).toBe(true);
    expect(winners(state)).toEqual([0]);
  });

  it('同一玩家的兩枚棋在同一區域只算一次面積', () => {
    const state = sandbox([
      [1, 3, 0],
      [2, 3, 0],
      [5, 3, 1],
    ]);
    for (let r = 0; r < S; r++) build(state, 3, r, DIR_E);
    expect(score(state).scores[0]).toBe(28);
  });

  it('沒有棋子的區域算中立，不計入任何人', () => {
    const state = sandbox([[5, 5, 0]]);
    build(state, 1, 0, DIR_E);
    build(state, 1, 1, DIR_E);
    build(state, 0, 1, DIR_S);
    build(state, 1, 1, DIR_S);
    const breakdown = score(state);
    expect(breakdown.neutral).toBe(4);
    expect(breakdown.scores[0]).toBe(45);
    expect(breakdown.scores[1]).toBe(0);
  });

  it('兩方共存的區域算未定，且遊戲尚未結束', () => {
    const state = freshGame('2p4');
    const breakdown = score(state);
    expect(breakdown.contested).toBe(49);
    expect(breakdown.scores).toEqual([0, 0]);
    expect(isTerminal(state)).toBe(false);
  });

  it('計分三者相加必定等於整個盤面', () => {
    const state = freshGame('4p2');
    for (let i = 0; i < 25 && !state.finished; i++) {
      const moves = legalMoves(state);
      if (moves.length === 0) break;
      applyMove(state, moves[(i * 101) % moves.length]);
      const b = score(state);
      expect(b.scores.reduce((a, x) => a + x, 0) + b.contested + b.neutral).toBe(49);
    }
  });

  it('平手時回傳多位勝者', () => {
    const state = sandbox([
      [1, 3, 0],
      [5, 3, 1],
    ]);
    for (let r = 0; r < S; r++) build(state, 2, r, DIR_E);
    for (let r = 0; r < S; r++) build(state, 4, r, DIR_E);
    expect(score(state).scores).toEqual([21, 14]);
    for (let r = 0; r < S; r++) state.walls[wallAtSide(S, at(4, r), DIR_E)] = 0;
    expect(score(state).scores[1]).toBe(28);
    expect(winners(state)).toEqual([1]);
  });
});

// ---------------------------------------------------------------- 完整對局

describe('完整對局', () => {
  function playRandom(setupId: string, seed: number): GameState {
    const state = createGame(setupById(setupId).config);
    const next = lcg(seed);
    const countWalls = () => state.walls.reduce((a: number, x: number) => a + x, 0);
    const countPawns = () => state.owner.filter((o) => o !== -1).length;
    let guard = 0;
    while (!state.finished) {
      guard++;
      expect(guard).toBeLessThan(200);
      const drafting = draftingNow(state);
      const moves = legalMoves(state);
      expect(moves.length).toBeGreaterThan(0);
      const wallsBefore = countWalls();
      const pawnsBefore = countPawns();
      const picked = moves[Math.floor(next() * moves.length)];
      applyMove(state, picked);
      if (drafting) {
        // 布子只放棋、不蓋牆
        expect(countWalls()).toBe(wallsBefore);
        expect(countPawns()).toBe(pawnsBefore + 1);
      } else {
        // 行棋：一般回合牆數 +1；破牆回合破一道再蓋一道，淨變化 0
        expect(countWalls()).toBe(hasBreak(picked) ? wallsBefore : wallsBefore + 1);
        expect(countPawns()).toBe(pawnsBefore);
      }
    }
    return state;
  }

  it.each(SETUPS)('$label 的隨機對局都會正常結束', (setup) => {
    for (let seed = 1; seed <= 12; seed++) {
      const state = playRandom(setup.id, seed * 7919);
      expect(state.finished).toBe(true);

      const b = score(state);
      expect(b.scores.reduce((a, x) => a + x, 0) + b.neutral + b.contested).toBe(49);
      expect(winners(state).length).toBeGreaterThan(0);
      expect(state.turn).toBeGreaterThan(0);

      // 回合數的上限：布子階段 + 每人把牆用光（或蓋滿盤面）+ 每人破牆次數
      const { draftOrder, wallBudget, playerCount } = setup.config;
      const breakCap = playerCount * (setup.config.breakBudget ?? 0);
      const wallCap = wallBudget > 0 ? playerCount * wallBudget : state.walls.length + breakCap;
      expect(state.turn).toBeLessThanOrEqual(draftOrder.length + wallCap);
      if (wallBudget > 0) {
        for (let p = 0; p < playerCount; p++) {
          expect(state.wallsUsed[p]).toBeLessThanOrEqual(wallBudget);
        }
      }

      // 結束的理由只有兩種：所有區域都分乾淨，或沒有人還能出手（牆用完／被封死）
      const anyoneCanMove = Array.from({ length: playerCount }, (_, p) => p).some((p) =>
        hasLegalMove(state, p),
      );
      expect(isTerminal(state) || !anyoneCanMove).toBe(true);
      // 分乾淨的局面不該留下爭議區
      if (isTerminal(state)) expect(b.contested).toBe(0);
    }
  });

  it('結束後不再接受任何回合', () => {
    const state = playRandom('2p4', 12345);
    expect(state.finished).toBe(true);
    const fake: Move = { from: pawnsOf(state, 0)[0], to: pawnsOf(state, 0)[0], wall: 0 };
    expect(isLegalMove(state, fake)).toBe(false);
  });

  it('每回合恰好蓋一道牆，所以牆數 = 回合數', () => {
    const state = playRandom('4p2', 999);
    expect(state.walls.reduce((a: number, x: number) => a + x, 0)).toBe(state.turn);
    expect(state.history.length).toBe(state.turn);
  });
});

describe('牆的歸屬', () => {
  it('記下每道牆是誰蓋的，悔棋會還原', () => {
    const state = afterDraft('2p4');
    const first = legalMoves(state)[0];
    const mover = state.owner[first.from];
    const undo = applyMove(state, first);

    expect(state.wallOwner[first.wall]).toBe(mover);
    expect(state.walls[first.wall]).toBe(1);

    undoMove(state, undo);
    expect(state.wallOwner[first.wall]).toBe(-1);
    expect(state.walls[first.wall]).toBe(0);
  });

  it('沒蓋牆的位置一律是 -1', () => {
    const state = freshGame('2p4');
    expect([...state.wallOwner].every((v) => v === -1)).toBe(true);
  });

  it('withMove 複製出來的盤面也帶著牆的歸屬，且不共用記憶體', () => {
    const state = afterDraft('2p4');
    const move = legalMoves(state)[0];
    const next = withMove(state, move);

    expect(next.wallOwner[move.wall]).toBe(state.owner[move.from]);
    expect(state.wallOwner[move.wall]).toBe(-1);
  });

  it('整盤下完後，每道蓋起來的牆都有歸屬，且歸屬都是合法玩家', () => {
    const state = freshGame('4p2');
    let seed = 20260101;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    while (!state.finished) {
      const moves = legalMoves(state);
      if (moves.length === 0) break;
      applyMove(state, moves[Math.floor(rnd() * moves.length)]);
    }
    let walled = 0;
    for (let w = 0; w < state.walls.length; w++) {
      if (!state.walls[w]) {
        expect(state.wallOwner[w]).toBe(-1);
        continue;
      }
      walled++;
      expect(state.wallOwner[w]).toBeGreaterThanOrEqual(0);
      expect(state.wallOwner[w]).toBeLessThan(state.config.playerCount);
    }
    expect(walled).toBe(state.history.length);
  });
});

// ---------------------------------------------------------------- 布子階段

describe('布子階段', () => {
  it('雙人盤開局是布子，不是行棋', () => {
    const state = freshGame('2p4');
    expect(draftingNow(state)).toBe(true);
    const moves = legalMoves(state);
    // 每一步都是「原地放子、不蓋牆」，而且只能放在空格
    expect(moves.length).toBe(state.owner.filter((o) => o === -1).length);
    for (const m of moves) {
      expect(m.from).toBe(m.to);
      expect(m.wall).toBe(NO_WALL);
      expect(state.owner[m.to]).toBe(-1);
    }
  });

  it('三人與四人盤沒有布子階段', () => {
    for (const id of ['3p2', '4p2']) {
      expect(draftingNow(freshGame(id))).toBe(false);
    }
  });

  it('照 draftOrder 指定的順序輪流放，放完回到一般輪序', () => {
    const state = freshGame('2p4');
    const order = state.config.draftOrder;
    expect(order.length).toBeGreaterThan(0);

    for (let i = 0; i < order.length; i++) {
      expect(state.current).toBe(order[i]);
      // 沒輪到的人一步也走不了
      for (let p = 0; p < state.config.playerCount; p++) {
        if (p !== order[i]) expect(legalMoves(state, p)).toEqual([]);
      }
      applyMove(state, legalMoves(state)[0]);
    }

    expect(draftingNow(state)).toBe(false);
    // 行棋先手接在最後一個布子的人之後
    expect(state.current).toBe((order[order.length - 1] + 1) % state.config.playerCount);
  });

  it('布子階段不接受行棋，行棋階段不接受布子', () => {
    const state = freshGame('2p4');
    const pawn = pawnsOf(state, state.current)[0];
    const target = reachable(state, pawn).find((c) => c !== pawn) as number;
    // 布子時送一般的走法：不合法
    expect(isLegalMove(state, { from: pawn, to: target, wall: legalWalls(state, target)[0] })).toBe(false);
    // 放到已經有棋子的格子：不合法
    expect(isLegalMove(state, { from: pawn, to: pawn, wall: NO_WALL })).toBe(false);

    const ready = afterDraft('2p4');
    const mine = pawnsOf(ready, ready.current)[0];
    const empty = [...ready.owner].findIndex((o) => o === -1);
    // 行棋階段再送布子：不合法
    expect(isLegalMove(ready, { from: empty, to: empty, wall: NO_WALL })).toBe(false);
    expect(draftingNow(ready)).toBe(false);
    expect(ready.owner[mine]).toBe(ready.current);
  });

  it('布子可以完整還原', () => {
    const state = freshGame('2p4');
    const before = [...state.owner];
    const move = legalMoves(state)[7];
    const undo = applyMove(state, move);

    expect(undo.placed).toBe(true);
    expect(state.owner[move.to]).toBe(undo.prevCurrent);
    expect(state.walls.every((w) => w === 0)).toBe(true);

    undoMove(state, undo);
    expect([...state.owner]).toEqual(before);
    expect(state.current).toBe(undo.prevCurrent);
    expect(draftingNow(state)).toBe(true);
  });

  it('布子階段不會提早判定收盤', () => {
    const state = freshGame('2p4');
    while (draftingNow(state)) {
      expect(isTerminal(state)).toBe(false);
      expect(state.finished).toBe(false);
      applyMove(state, legalMoves(state)[0]);
    }
    expect(state.finished).toBe(false);
  });
});

// ---------------------------------------------------------------- 牆數上限

describe('牆數上限', () => {
  it('每蓋一道牆就少一道，悔棋會還回來', () => {
    const state = afterDraft('2p4');
    const budget = state.config.wallBudget;
    const player = state.current;
    expect(wallsLeft(state, player)).toBe(budget);

    const undo = applyMove(state, legalMoves(state)[0]);
    expect(state.wallsUsed[player]).toBe(1);
    expect(wallsLeft(state, player)).toBe(budget - 1);

    undoMove(state, undo);
    expect(state.wallsUsed[player]).toBe(0);
    expect(wallsLeft(state, player)).toBe(budget);
  });

  it('牆用完的人沒有任何合法回合', () => {
    const state = afterDraft('4p2');
    const victim = state.current;
    state.wallsUsed[victim] = state.config.wallBudget;

    expect(wallsLeft(state, victim)).toBe(0);
    expect(legalMoves(state, victim)).toEqual([]);
    expect(hasLegalMove(state, victim)).toBe(false);
    // 其他人不受影響
    const other = (victim + 1) % state.config.playerCount;
    expect(hasLegalMove(state, other)).toBe(true);
  });

  it('所有人的牆都用完，對局就結束', () => {
    const state = afterDraft('4p2');
    // 留一道給現在這位，讓他蓋下最後一道牆
    for (let p = 0; p < state.config.playerCount; p++) {
      state.wallsUsed[p] = state.config.wallBudget;
    }
    state.wallsUsed[state.current] = state.config.wallBudget - 1;

    const moves = legalMoves(state);
    expect(moves.length).toBeGreaterThan(0);
    applyMove(state, moves[0]);

    expect(state.finished).toBe(true);
    expect(isLegalMove(state, moves[0])).toBe(false);
  });

  it('wallBudget <= 0 表示不限，wallsLeft 回傳 Infinity', () => {
    const state = createGame({
      size: S,
      playerCount: 2,
      maxSteps: 2,
      allowStay: true,
      draftOrder: [],
      wallBudget: 0,
      startPositions: [[at(0, 0)], [at(6, 6)]],
    });
    expect(wallsLeft(state, 0)).toBe(Infinity);
    applyMove(state, legalMoves(state)[0]);
    expect(wallsLeft(state, 0)).toBe(Infinity);
  });

  it('沒有人能蓋到超過上限', () => {
    for (const setup of SETUPS) {
      const state = createGame(setup.config);
      const next = lcg(4242);
      while (!state.finished) {
        const moves = legalMoves(state);
        expect(moves.length).toBeGreaterThan(0);
        applyMove(state, moves[Math.floor(next() * moves.length)]);
      }
      if (setup.config.wallBudget > 0) {
        for (let p = 0; p < setup.playerCount; p++) {
          expect(state.wallsUsed[p]).toBeLessThanOrEqual(setup.config.wallBudget);
        }
      }
      // 盤面上的牆總數要跟「各人蓋掉的牆 - 各人破掉的牆」一致
      const onBoard = state.walls.reduce((a: number, x: number) => a + x, 0);
      const claimed = Array.from(state.wallsUsed).reduce((a, x) => a + x, 0);
      const broken = Array.from(state.breaksUsed).reduce((a, x) => a + x, 0);
      expect(onBoard).toBe(claimed - broken);
    }
  });
});

// ---------------------------------------------------------------- II 的走法

/** 空棋盤，自己指定每枚棋子的位置與種類 */
function sandboxII(pieces: Array<[number, number, number, PieceKind]>): GameState {
  const state = createGame({
    size: S,
    playerCount: 2,
    maxSteps: 2,
    allowStay: false,
    draftOrder: [],
    wallBudget: 0,
    startPositions: [[], []],
  });
  for (const [c, r, player, kind] of pieces) {
    state.owner[at(c, r)] = player;
    state.kind[at(c, r)] = kind;
  }
  return state;
}

const sorted = (cells: number[]) => [...cells].sort((a, b) => a - b);
const cells = (list: Array<[number, number]>) => sorted(list.map(([c, r]) => at(c, r)));

describe('II · 方形棋子', () => {
  it('四個方向各能走 1 格或 2 格，而且只有這八格', () => {
    const state = sandboxII([[3, 3, 0, SQUARE]]);
    expect(sorted(reachable(state, at(3, 3)))).toEqual(
      cells([
        [3, 2], [3, 1],
        [4, 3], [5, 3],
        [3, 4], [3, 5],
        [2, 3], [1, 3],
      ]),
    );
  });

  it('不能轉彎，所以斜角一格都到不了', () => {
    const state = sandboxII([[3, 3, 0, SQUARE]]);
    const reach = reachable(state, at(3, 3));
    for (const [c, r] of [[2, 2], [4, 2], [2, 4], [4, 4]] as Array<[number, number]>) {
      expect(reach).not.toContain(at(c, r));
    }
  });

  it('不能原地不動', () => {
    const state = sandboxII([[3, 3, 0, SQUARE]]);
    expect(reachable(state, at(3, 3))).not.toContain(at(3, 3));
  });

  it('中間那格有棋子時，兩格跟一格都走不過去', () => {
    const state = sandboxII([
      [3, 3, 0, SQUARE],
      [3, 2, 1, SQUARE],
    ]);
    const reach = reachable(state, at(3, 3));
    expect(reach).not.toContain(at(3, 2));
    expect(reach).not.toContain(at(3, 1));
    // 其他方向不受影響
    expect(reach).toContain(at(3, 5));
  });

  it('第二步被牆擋住時，還是能走第一步', () => {
    const state = sandboxII([[3, 3, 0, SQUARE]]);
    state.walls[wallAtSide(S, at(3, 2), DIR_N)] = 1;
    const reach = reachable(state, at(3, 3));
    expect(reach).toContain(at(3, 2));
    expect(reach).not.toContain(at(3, 1));
  });
});

describe('II · 圓形棋子', () => {
  it('四個正交鄰格加四個斜角，剛好八格', () => {
    const state = sandboxII([[3, 3, 0, CIRCLE]]);
    expect(sorted(reachable(state, at(3, 3)))).toEqual(
      cells([
        [3, 2], [4, 3], [3, 4], [2, 3],
        [2, 2], [4, 2], [2, 4], [4, 4],
      ]),
    );
  });

  it('永遠走不到直線兩格', () => {
    const state = sandboxII([[3, 3, 0, CIRCLE]]);
    const reach = reachable(state, at(3, 3));
    for (const [c, r] of [[3, 1], [5, 3], [3, 5], [1, 3]] as Array<[number, number]>) {
      expect(reach).not.toContain(at(c, r));
    }
  });

  it('不能原地不動', () => {
    const state = sandboxII([[3, 3, 0, CIRCLE]]);
    expect(reachable(state, at(3, 3))).not.toContain(at(3, 3));
  });

  it('斜角有兩條路徑，擋掉一條還是走得到', () => {
    const state = sandboxII([[3, 3, 0, CIRCLE]]);
    // 擋掉「先上後右」：(3,2) 與 (4,2) 之間
    state.walls[wallAtSide(S, at(3, 2), DIR_E)] = 1;
    // 還有「先右後上」：(3,3) → (4,3) → (4,2)
    expect(reachable(state, at(3, 3))).toContain(at(4, 2));
  });

  it('兩條路徑都被擋才真的到不了', () => {
    const state = sandboxII([[3, 3, 0, CIRCLE]]);
    state.walls[wallAtSide(S, at(3, 2), DIR_E)] = 1;
    state.walls[wallAtSide(S, at(4, 3), DIR_N)] = 1;
    const reach = reachable(state, at(3, 3));
    expect(reach).not.toContain(at(4, 2));
    // 另外三個斜角沒被動到
    expect(reach).toContain(at(2, 2));
    expect(reach).toContain(at(2, 4));
    expect(reach).toContain(at(4, 4));
  });

  it('中繼格有棋子時那條路徑不通', () => {
    const state = sandboxII([
      [3, 3, 0, CIRCLE],
      [3, 2, 1, SQUARE],
      [4, 3, 1, SQUARE],
    ]);
    // (4,2) 的兩條路徑都要經過被占住的格子
    expect(reachable(state, at(3, 3))).not.toContain(at(4, 2));
  });
});

describe('II · 棋子種類會跟著棋子走', () => {
  it('移動之後種類留在新位置，舊位置清空；悔棋會還原', () => {
    const state = sandboxII([[3, 3, 0, CIRCLE]]);
    const to = at(2, 2);
    const move = { from: at(3, 3), to, wall: legalWalls(state, to)[0] };

    const undo = applyMove(state, move);
    expect(state.kind[to]).toBe(CIRCLE);
    expect(state.kind[at(3, 3)]).toBe(-1);
    expect(state.owner[to]).toBe(0);

    undoMove(state, undo);
    expect(state.kind[at(3, 3)]).toBe(CIRCLE);
    expect(state.kind[to]).toBe(-1);
  });

  it('同一方的方形與圓形各走各的', () => {
    const state = sandboxII([
      [1, 1, 0, SQUARE],
      [5, 5, 0, CIRCLE],
    ]);
    // 方形到得了直線兩格，圓形到不了
    expect(reachable(state, at(1, 1))).toContain(at(3, 1));
    expect(reachable(state, at(5, 5))).not.toContain(at(5, 3));
    // 圓形到得了斜角，方形到不了
    expect(reachable(state, at(5, 5))).toContain(at(4, 4));
    expect(reachable(state, at(1, 1))).not.toContain(at(2, 2));
  });
});

describe('II 的盤式', () => {
  it('1:1 開局就有四枚圓形，方形靠布子', () => {
    const setup = setupById('2p-ii');
    const state = createGame(setup.config);
    for (let p = 0; p < 2; p++) {
      const mine = pawnsOf(state, p);
      expect(mine).toHaveLength(2);
      expect(mine.every((c) => state.kind[c] === CIRCLE)).toBe(true);
    }
    const ready = afterDraft('2p-ii');
    for (let p = 0; p < 2; p++) {
      const mine = pawnsOf(ready, p);
      expect(mine.filter((c) => ready.kind[c] === CIRCLE)).toHaveLength(2);
      expect(mine.filter((c) => ready.kind[c] === SQUARE)).toHaveLength(2);
    }
  });

  it('三人局開局空盤，布完每人一方一圓', () => {
    const state = createGame(setupById('3p-ii').config);
    expect(state.owner.every((o) => o === -1)).toBe(true);

    const ready = afterDraft('3p-ii');
    expect(draftingNow(ready)).toBe(false);
    for (let p = 0; p < 3; p++) {
      const mine = pawnsOf(ready, p);
      expect(mine.filter((c) => ready.kind[c] === SQUARE)).toHaveLength(1);
      expect(mine.filter((c) => ready.kind[c] === CIRCLE)).toHaveLength(1);
    }
  });

  it('兩種 II 盤式都是蛇行布子，而且不限牆數', () => {
    for (const id of ['2p-ii', '3p-ii']) {
      const { config } = setupById(id);
      expect(config.wallBudget).toBe(0);
      expect(config.allowStay).toBe(false);
      // 蛇行：順序的後半是前半的倒影
      const half = config.draftOrder.length / 2;
      const front = config.draftOrder.slice(0, half);
      const back = config.draftOrder.slice(half);
      expect(back).toEqual([...front].reverse());
    }
  });

  it('II 盤式裡沒有原版棋子', () => {
    for (const id of ['2p-ii', '3p-ii']) {
      const state = afterDraft(id);
      for (let i = 0; i < state.owner.length; i++) {
        if (state.owner[i] === -1) continue;
        expect([SQUARE, CIRCLE]).toContain(state.kind[i]);
      }
    }
  });
});

function seal(state: GameState, c: number, r: number, dir: number): void {
  const w = wallAtSide(S, at(c, r), dir);
  if (w >= 0) state.walls[w] = 1;
}

/** 在第 x 行與第 x+1 行之間築一道通到底的牆 */
function vline(state: GameState, x: number): void {
  for (let r = 0; r < S; r++) seal(state, x, r, DIR_E);
}

describe('平手改比最大單一領地', () => {
  it('總分相同時，最大的一塊地比較大的人獲勝', () => {
    const state = sandboxII([
      [0, 0, 0, SQUARE],
      [5, 0, 1, SQUARE],
      [5, 6, 1, SQUARE],
    ]);
    // 左邊兩行切給 0 號（14 格一整塊），右邊兩行切給 1 號再從中間橫向剖開
    vline(state, 1);
    vline(state, 4);
    seal(state, 5, 2, DIR_S);
    seal(state, 6, 2, DIR_S);

    const sc = score(state);
    expect(sc.scores[0]).toBe(14);
    expect(sc.scores[1]).toBe(14);

    const areas = largestAreas(state);
    expect(areas[0]).toBe(14);
    expect(areas[1]).toBe(8); // 6 + 8，最大的那塊是 8

    // 同分，但 0 號的單一領地比較大
    expect(winners(state)).toEqual([0]);
  });

  it('總分與最大領地都相同才是真平手', () => {
    const state = sandboxII([
      [0, 0, 0, SQUARE],
      [6, 0, 1, SQUARE],
    ]);
    // 左右各兩行，中間三行沒有人的棋子，算中立
    vline(state, 1);
    vline(state, 4);

    const sc = score(state);
    expect(sc.scores[0]).toBe(14);
    expect(sc.scores[1]).toBe(14);
    expect(sc.neutral).toBe(21);
    expect(largestAreas(state)[0]).toBe(largestAreas(state)[1]);
    expect(winners(state)).toEqual([0, 1]);
  });
});

// ---------------------------------------------------------------- II 三人局破牆

function sandboxBreak(pieces: Array<[number, number, number, PieceKind]>): GameState {
  const state = createGame({
    size: S,
    playerCount: 3,
    maxSteps: 2,
    allowStay: false,
    draftOrder: [],
    wallBudget: 0,
    breakBudget: 1,
    startPositions: [[], [], []],
  });
  for (const [c, r, player, kind] of pieces) {
    state.owner[at(c, r)] = player;
    state.kind[at(c, r)] = kind;
  }
  return state;
}

describe('II 三人局 · 破牆', () => {
  it('只有 II 三人局有破牆次數，其餘盤式都是 0', () => {
    for (const setup of SETUPS) {
      const state = createGame(setup.config);
      const expected = setup.id === '3p-ii' ? 1 : 0;
      for (let p = 0; p < setup.playerCount; p++) {
        expect(breaksLeft(state, p)).toBe(expected);
      }
    }
  });

  it('方形破第一步的牆可停在 1 格或續走 2 格；破第二步的牆只能停在 2 格', () => {
    const state = sandboxBreak([
      [3, 3, 0, SQUARE],
      [0, 0, 1, SQUARE],
      [6, 6, 2, SQUARE],
    ]);
    const wEast1 = wallAtSide(S, at(3, 3), DIR_E);
    const wNorth2 = wallAtSide(S, at(3, 2), DIR_N);
    state.walls[wEast1] = 1;
    state.walls[wNorth2] = 1;

    const br = breakableReach(state, at(3, 3));
    expect(sorted(br.get(wEast1) ?? [])).toEqual(cells([[4, 3], [5, 3]]));
    expect(sorted(br.get(wNorth2) ?? [])).toEqual(cells([[3, 1]]));
  });

  it('圓形破牆同樣只能破擋路那道，並走到對應的鄰格或斜角', () => {
    const state = sandboxBreak([
      [3, 3, 0, CIRCLE],
      [0, 0, 1, SQUARE],
      [6, 6, 2, SQUARE],
    ]);
    const wNorth = wallAtSide(S, at(3, 3), DIR_N);
    const wStep2 = wallAtSide(S, at(4, 3), DIR_S);
    state.walls[wNorth] = 1;
    state.walls[wStep2] = 1;

    const br = breakableReach(state, at(3, 3));
    // 破北牆後可走 (3,2) 以及轉彎的 (2,2)、(4,2)
    expect(sorted(br.get(wNorth) ?? [])).toEqual(cells([[3, 2], [2, 2], [4, 2]]));
    // 破 (4,3) 南牆可走 (4,4)
    expect(sorted(br.get(wStep2) ?? [])).toEqual(cells([[4, 4]]));
  });

  it('不能破無關的遠方牆，也不能破了牆卻沒穿過缺口', () => {
    const state = sandboxBreak([
      [3, 3, 0, SQUARE],
      [0, 0, 1, SQUARE],
      [6, 6, 2, SQUARE],
    ]);
    const farWall = wallAtSide(S, at(0, 0), DIR_E);
    const eastWall = wallAtSide(S, at(3, 3), DIR_E);
    state.walls[farWall] = 1;
    state.walls[eastWall] = 1;

    // 破遠方的牆不合法
    expect(isLegalMove(state, { from: at(3, 3), to: at(3, 2), wall: wallAtSide(S, at(3, 2), DIR_W), brk: farWall })).toBe(false);
    // 破東牆卻往北走（沒穿過缺口）不合法
    expect(isLegalMove(state, { from: at(3, 3), to: at(3, 2), wall: wallAtSide(S, at(3, 2), DIR_W), brk: eastWall })).toBe(false);
    // 破東牆並往東走且蓋牆：合法
    const legal: Move = { from: at(3, 3), to: at(4, 3), wall: wallAtSide(S, at(4, 3), DIR_N), brk: eastWall };
    expect(isLegalMove(state, legal)).toBe(true);
  });

  it('破牆是永久移除、每人整局只能用一次，且悔棋完整還原（含原蓋牆者）', () => {
    const state = sandboxBreak([
      [3, 3, 0, SQUARE],
      [0, 0, 1, SQUARE],
      [6, 6, 2, SQUARE],
    ]);
    const wEast = wallAtSide(S, at(3, 3), DIR_E);
    state.walls[wEast] = 1;
    state.wallOwner[wEast] = 2;

    const newWall = wallAtSide(S, at(4, 3), DIR_N);
    const move: Move = { from: at(3, 3), to: at(4, 3), wall: newWall, brk: wEast };
    expect(isLegalMove(state, move)).toBe(true);

    const undo = applyMove(state, move);
    expect(state.walls[wEast]).toBe(0);
    expect(state.wallOwner[wEast]).toBe(-1);
    expect(state.walls[newWall]).toBe(1);
    expect(state.wallOwner[newWall]).toBe(0);
    expect(breaksLeft(state, 0)).toBe(0);
    // 用完後不能再破第二道牆
    expect(breakableReach(state, at(4, 3)).size).toBe(0);

    undoMove(state, undo);
    expect(state.walls[wEast]).toBe(1);
    expect(state.wallOwner[wEast]).toBe(2);
    expect(state.walls[newWall]).toBe(0);
    expect(state.wallOwner[newWall]).toBe(-1);
    expect(breaksLeft(state, 0)).toBe(1);
    expect(state.owner[at(3, 3)]).toBe(0);
  });

  it('被牆四面圍死的棋子，只要還有破牆機會就算有合法步可以脫困', () => {
    const state = sandboxBreak([
      [3, 3, 0, SQUARE],
      [0, 0, 1, SQUARE],
      [0, 2, 2, SQUARE],
    ]);
    seal(state, 3, 3, DIR_N);
    seal(state, 3, 3, DIR_E);
    seal(state, 3, 3, DIR_S);
    seal(state, 3, 3, DIR_W);

    expect(reachable(state, at(3, 3))).toEqual([]);
    expect(hasLegalMove(state, 0)).toBe(true);
    expect(legalMoves(state, 0).length).toBeGreaterThan(0);

    // 破牆次數用完後才真的動不了
    state.breaksUsed[0] = 1;
    expect(hasLegalMove(state, 0)).toBe(false);
    expect(legalMoves(state, 0)).toEqual([]);
  });

  it('破開牆後可以在同一條邊重新蓋牆，悔棋也能正確還原原蓋牆者', () => {
    const state = sandboxBreak([
      [3, 3, 0, SQUARE],
      [0, 0, 1, SQUARE],
      [6, 6, 2, SQUARE],
    ]);
    const wEast = wallAtSide(S, at(3, 3), DIR_E);
    state.walls[wEast] = 1;
    state.wallOwner[wEast] = 1;

    const move: Move = { from: at(3, 3), to: at(4, 3), wall: wEast, brk: wEast };
    expect(isLegalMove(state, move)).toBe(true);

    const undo = applyMove(state, move);
    expect(state.walls[wEast]).toBe(1);
    expect(state.wallOwner[wEast]).toBe(0);
    expect(breaksLeft(state, 0)).toBe(0);

    undoMove(state, undo);
    expect(state.walls[wEast]).toBe(1);
    expect(state.wallOwner[wEast]).toBe(1);
    expect(breaksLeft(state, 0)).toBe(1);
  });
});

describe('II · 破牆的邊界情況', () => {
  /**
   * 破掉一道牆之後，落點就在缺口旁邊，所以那道牆也是合法的蓋牆面——
   * 可以穿過去再把同一道牆蓋回來（戰術上是「出了這塊地再把門關上」）。
   *
   * 這是 apply/undo 最刁鑽的路徑：同一個牆編號先被清掉又被設起來。
   * AI 搜尋每秒會跑上萬次 apply/undo，順序寫反就會把盤面愈還原愈歪。
   */
  it('破完可以把同一道牆蓋回去，牆數與破牆次數都要算對，悔棋也要還原', () => {
    const state = sandboxBreak([
      [3, 3, 0, SQUARE],
      [0, 0, 1, SQUARE],
      [6, 6, 2, SQUARE],
    ]);
    const wEast = wallAtSide(S, at(3, 3), DIR_E);
    state.walls[wEast] = 1;
    state.wallOwner[wEast] = 2;

    // 往東破牆走到 (4,3)，再把剛破掉的那道（也就是 (4,3) 的西側）蓋回去
    const move: Move = { from: at(3, 3), to: at(4, 3), wall: wEast, brk: wEast };
    expect(isLegalMove(state, move)).toBe(true);

    const beforeWalls = state.wallsUsed[0];
    const undo = applyMove(state, move);

    // 牆還在，但現在是破牆者自己蓋的
    expect(state.walls[wEast]).toBe(1);
    expect(state.wallOwner[wEast]).toBe(0);
    expect(state.wallsUsed[0]).toBe(beforeWalls + 1);
    expect(breaksLeft(state, 0)).toBe(0);
    expect(state.owner[at(4, 3)]).toBe(0);
    expect(state.owner[at(3, 3)]).toBe(-1);

    undoMove(state, undo);
    expect(state.walls[wEast]).toBe(1);
    expect(state.wallOwner[wEast]).toBe(2);
    expect(state.wallsUsed[0]).toBe(beforeWalls);
    expect(breaksLeft(state, 0)).toBe(1);
    expect(state.owner[at(3, 3)]).toBe(0);
    expect(state.owner[at(4, 3)]).toBe(-1);
  });

  it('不能破掉沒有擋住這一步的牆', () => {
    const state = sandboxBreak([
      [3, 3, 0, SQUARE],
      [0, 0, 1, SQUARE],
      [6, 6, 2, SQUARE],
    ]);
    // 這道牆在棋盤另一頭，跟這一步完全無關
    const far = wallAtSide(S, at(1, 5), DIR_E);
    state.walls[far] = 1;
    state.wallOwner[far] = 1;

    const to = at(4, 3);
    const move: Move = { from: at(3, 3), to, wall: legalWalls(state, to)[0], brk: far };
    expect(isLegalMove(state, move)).toBe(false);
    expect(breakableReach(state, at(3, 3)).has(far)).toBe(false);
  });

  it('破牆之後整局都不能再破，連被圍死也一樣', () => {
    const state = sandboxBreak([
      [3, 3, 0, SQUARE],
      [0, 0, 1, SQUARE],
      [6, 6, 2, SQUARE],
    ]);
    state.breaksUsed[0] = 1;
    // 把 (3,3) 四面圍死
    for (const dir of [DIR_N, DIR_E, DIR_S, DIR_W]) {
      const w = wallAtSide(S, at(3, 3), dir);
      if (w >= 0) {
        state.walls[w] = 1;
        state.wallOwner[w] = 1;
      }
    }
    expect(breakableReach(state, at(3, 3)).size).toBe(0);
    expect(reachable(state, at(3, 3))).toHaveLength(0);
    expect(hasLegalMove(state, 0)).toBe(false);
  });
});
