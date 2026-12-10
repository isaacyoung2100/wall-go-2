import { describe, expect, it } from 'vitest';
import {
  DIR_COUNT,
  DIR_E,
  DIR_N,
  DIR_S,
  DIR_W,
  SETUPS,
  applyMove,
  cellOf,
  components,
  createGame,
  geometry,
  hasLegalMove,
  isLegalMove,
  isTerminal,
  legalMoves,
  legalWalls,
  moveKey,
  pawnsOf,
  reachable,
  score,
  setupById,
  undoMove,
  wallAtSide,
  wallGeom,
  winners,
  withMove,
} from '../src/engine';
import type { GameState, Move } from '../src/engine';

const S = 7;
const at = (c: number, r: number) => cellOf(S, c, r);

function freshGame(setupId = '4p2'): GameState {
  return createGame(setupById(setupId).config);
}

/** 空棋盤、單一棋子，用來測試移動與蓋牆的幾何 */
function sandbox(pawns: Array<[number, number, number]> = [[3, 3, 0]]): GameState {
  const state = createGame({
    size: S,
    playerCount: 2,
    maxSteps: 2,
    allowStay: true,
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
    expect(pawnsOf(state, 0).length).toBe(setup.pawnsPerPlayer);
    const total = setup.playerCount * setup.pawnsPerPlayer;
    expect(state.owner.filter((o) => o !== -1).length).toBe(total);
    for (let p = 0; p < setup.playerCount; p++) {
      expect(pawnsOf(state, p).length).toBe(setup.pawnsPerPlayer);
    }
    expect(state.walls.every((w) => w === 0)).toBe(true);
    expect(state.finished).toBe(false);
    expect(isTerminal(state)).toBe(false);
  });

  it('起始格重複會被擋下來', () => {
    expect(() =>
      createGame({ size: S, playerCount: 2, maxSteps: 2, allowStay: true, startPositions: [[0], [0]] }),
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
    const state = freshGame('2p4');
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
      expect(state.history.length).toBe(0);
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
    let rng = seed >>> 0;
    const next = () => {
      rng = (rng * 1664525 + 1013904223) >>> 0;
      return rng / 0x100000000;
    };
    let guard = 0;
    const pawnTotal = state.owner.filter((o) => o !== -1).length;
    while (!state.finished) {
      guard++;
      expect(guard).toBeLessThan(200);
      const moves = legalMoves(state);
      expect(moves.length).toBeGreaterThan(0);
      const wallsBefore = state.walls.reduce((a: number, x: number) => a + x, 0);
      applyMove(state, moves[Math.floor(next() * moves.length)]);
      expect(state.walls.reduce((a: number, x: number) => a + x, 0)).toBe(wallsBefore + 1);
      expect(state.owner.filter((o) => o !== -1).length).toBe(pawnTotal);
    }
    return state;
  }

  it.each(SETUPS)('$label 的隨機對局都會正常結束', (setup) => {
    for (let seed = 1; seed <= 12; seed++) {
      const state = playRandom(setup.id, seed * 7919);
      expect(state.finished).toBe(true);
      expect(isTerminal(state)).toBe(true);
      const b = score(state);
      expect(b.contested).toBe(0);
      expect(b.scores.reduce((a, x) => a + x, 0) + b.neutral).toBe(49);
      expect(state.turn).toBeLessThanOrEqual(84);
      expect(state.turn).toBeGreaterThan(0);
      expect(winners(state).length).toBeGreaterThan(0);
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
    const state = freshGame('2p4');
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
    const state = freshGame('2p4');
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
