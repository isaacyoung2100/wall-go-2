import type { Cell, Component, GameConfig, GameState, Move, PlayerId, ScoreBreakdown, WallId } from './types';
import { DIR_COUNT, geometry } from './board';

interface Scratch {
  stamp: Int32Array;
  dist: Int8Array;
  queue: Int32Array;
  comp: Int32Array;
  counter: number;
}

const scratchCache = new Map<number, Scratch>();

function scratchFor(cellCount: number): Scratch {
  let s = scratchCache.get(cellCount);
  if (!s) {
    s = {
      stamp: new Int32Array(cellCount),
      dist: new Int8Array(cellCount),
      queue: new Int32Array(cellCount),
      comp: new Int32Array(cellCount),
      counter: 0,
    };
    scratchCache.set(cellCount, s);
  }
  return s;
}

export function createGame(config: GameConfig): GameState {
  const geo = geometry(config.size);
  const owner = new Int8Array(geo.cellCount).fill(-1);
  config.startPositions.forEach((cells, player) => {
    for (const cell of cells) {
      if (cell < 0 || cell >= geo.cellCount) throw new Error(`start cell out of range: ${cell}`);
      if (owner[cell] !== -1) throw new Error(`duplicate start cell: ${cell}`);
      owner[cell] = player;
    }
  });
  return {
    config,
    owner,
    walls: new Uint8Array(geo.wallCount),
    wallOwner: new Int8Array(geo.wallCount).fill(-1),
    current: 0,
    turn: 0,
    finished: false,
    history: [],
  };
}

export function cloneState(state: GameState): GameState {
  return {
    config: state.config,
    owner: state.owner.slice(),
    walls: state.walls.slice(),
    wallOwner: state.wallOwner.slice(),
    current: state.current,
    turn: state.turn,
    finished: state.finished,
    history: state.history.slice(),
  };
}

export function pawnsOf(state: GameState, player: PlayerId): Cell[] {
  const out: Cell[] = [];
  const { owner } = state;
  for (let i = 0; i < owner.length; i++) if (owner[i] === player) out.push(i);
  return out;
}

/**
 * 從 from 出發、在 maxSteps 步內可抵達的所有格子。
 * 牆阻擋通行；其他棋子既不能穿過也不能落在上面。
 * 允許原地不動時，結果會包含 from 本身。
 */
export function reachable(state: GameState, from: Cell): Cell[] {
  const { size, maxSteps, allowStay } = state.config;
  const geo = geometry(size);
  const { neighbor, edgeWall } = geo;
  const sc = scratchFor(geo.cellCount);
  sc.counter++;
  const mark = sc.counter;

  const out: Cell[] = allowStay ? [from] : [];
  sc.stamp[from] = mark;
  sc.dist[from] = 0;
  sc.queue[0] = from;
  let head = 0;
  let tail = 1;

  while (head < tail) {
    const cell = sc.queue[head++];
    const d = sc.dist[cell];
    if (d >= maxSteps) continue;
    const base = cell * DIR_COUNT;
    for (let dir = 0; dir < DIR_COUNT; dir++) {
      const nb = neighbor[base + dir];
      if (nb < 0) continue;
      const wall = edgeWall[base + dir];
      if (state.walls[wall]) continue;
      if (state.owner[nb] !== -1) continue;
      if (sc.stamp[nb] === mark) continue;
      sc.stamp[nb] = mark;
      sc.dist[nb] = (d + 1) as number;
      sc.queue[tail++] = nb;
      out.push(nb);
    }
  }
  return out;
}

/** 某一格四周還能蓋牆的位置 */
export function legalWalls(state: GameState, cell: Cell): WallId[] {
  const geo = geometry(state.config.size);
  const base = cell * DIR_COUNT;
  const out: WallId[] = [];
  for (let dir = 0; dir < DIR_COUNT; dir++) {
    const wall = geo.edgeWall[base + dir];
    if (wall < 0) continue;
    if (state.walls[wall]) continue;
    out.push(wall);
  }
  return out;
}

/**
 * 列出某位玩家所有合法的回合。
 *
 * 關鍵不變量：每個合法回合都必定蓋下一道牆。
 * 證明：若落點與起點不同，最後一步必定穿過一條未蓋牆的邊，那條邊就是落點的
 * 一個可蓋位置；若落點等於起點（原地不動），則起點四邊全封時棋子根本無法行動，
 * 此時該棋子不產生任何合法回合。因此不存在「什麼都沒改變」的空回合，
 * 牆的總數每回合嚴格 +1，盤面最多 (size-1)*size*2 道牆，故對局必然結束。
 */
export function legalMoves(state: GameState, player: PlayerId = state.current): Move[] {
  const out: Move[] = [];
  for (const from of pawnsOf(state, player)) {
    for (const to of reachable(state, from)) {
      for (const wall of legalWalls(state, to)) out.push({ from, to, wall });
    }
  }
  return out;
}

/** 與 legalMoves().length > 0 等價，但不實際展開所有回合 */
export function hasLegalMove(state: GameState, player: PlayerId): boolean {
  const geo = geometry(state.config.size);
  const { allowStay } = state.config;
  for (const cell of pawnsOf(state, player)) {
    const base = cell * DIR_COUNT;
    let openSide = false;
    let openStep = false;
    for (let dir = 0; dir < DIR_COUNT; dir++) {
      const wall = geo.edgeWall[base + dir];
      if (wall < 0 || state.walls[wall]) continue;
      openSide = true;
      if (state.owner[geo.neighbor[base + dir]] === -1) openStep = true;
    }
    if (allowStay && openSide) return true;
    if (openStep) return true;
  }
  return false;
}

export function isLegalMove(state: GameState, move: Move, player: PlayerId = state.current): boolean {
  if (state.finished) return false;
  if (move.from < 0 || move.from >= state.owner.length) return false;
  if (state.owner[move.from] !== player) return false;
  if (!reachable(state, move.from).includes(move.to)) return false;
  return legalWalls(state, move.to).includes(move.wall);
}

export interface Undo {
  move: Move;
  prevCurrent: PlayerId;
  prevFinished: boolean;
}

/** 就地套用一步（供 AI 搜尋使用），回傳可還原的資訊 */
export function applyMove(state: GameState, move: Move): Undo {
  const undo: Undo = { move, prevCurrent: state.current, prevFinished: state.finished };
  const player = state.owner[move.from];

  if (move.to !== move.from) {
    state.owner[move.from] = -1;
    state.owner[move.to] = player;
  }
  if (move.wall >= 0) {
    state.walls[move.wall] = 1;
    state.wallOwner[move.wall] = player;
  }

  state.turn++;
  state.history.push(move);

  if (isTerminal(state)) {
    state.finished = true;
  } else {
    let next = (state.current + 1) % state.config.playerCount;
    let guard = 0;
    while (!hasLegalMove(state, next) && guard < state.config.playerCount) {
      next = (next + 1) % state.config.playerCount;
      guard++;
    }
    if (guard >= state.config.playerCount) {
      state.finished = true;
    } else {
      state.current = next;
    }
  }
  return undo;
}

export function undoMove(state: GameState, undo: Undo): void {
  const { move } = undo;
  if (move.wall >= 0) {
    state.walls[move.wall] = 0;
    state.wallOwner[move.wall] = -1;
  }
  if (move.to !== move.from) {
    const player = state.owner[move.to];
    state.owner[move.to] = -1;
    state.owner[move.from] = player;
  }
  state.turn--;
  state.history.pop();
  state.current = undo.prevCurrent;
  state.finished = undo.prevFinished;
}

/** 回傳套用一步後的新狀態，原狀態不變（供 UI 使用） */
export function withMove(state: GameState, move: Move): GameState {
  const next = cloneState(state);
  applyMove(next, move);
  return next;
}

/** 以牆為界，把棋盤切成互不連通的區域 */
export function components(state: GameState): { compOf: Int32Array; list: Component[] } {
  const geo = geometry(state.config.size);
  const { neighbor, edgeWall } = geo;
  const sc = scratchFor(geo.cellCount);
  const compOf = sc.comp;
  compOf.fill(-1);
  const list: Component[] = [];
  const stack: number[] = [];

  for (let start = 0; start < geo.cellCount; start++) {
    if (compOf[start] !== -1) continue;
    const id = list.length;
    const cells: Cell[] = [];
    const ownerSet = new Set<PlayerId>();
    compOf[start] = id;
    stack.push(start);

    while (stack.length > 0) {
      const cell = stack.pop() as number;
      cells.push(cell);
      const o = state.owner[cell];
      if (o !== -1) ownerSet.add(o);
      const base = cell * DIR_COUNT;
      for (let dir = 0; dir < DIR_COUNT; dir++) {
        const nb = neighbor[base + dir];
        if (nb < 0) continue;
        if (state.walls[edgeWall[base + dir]]) continue;
        if (compOf[nb] !== -1) continue;
        compOf[nb] = id;
        stack.push(nb);
      }
    }
    list.push({ cells, owners: [...ownerSet].sort((a, b) => a - b) });
  }
  return { compOf: compOf.slice(), list };
}

/** 所有區域都只剩單一玩家的棋子時，勝負已定，遊戲結束 */
export function isTerminal(state: GameState): boolean {
  const { list } = components(state);
  for (const comp of list) if (comp.owners.length > 1) return false;
  return true;
}

export function score(state: GameState): ScoreBreakdown {
  const scores = new Array<number>(state.config.playerCount).fill(0);
  let contested = 0;
  let neutral = 0;
  for (const comp of components(state).list) {
    if (comp.owners.length === 1) scores[comp.owners[0]] += comp.cells.length;
    else if (comp.owners.length === 0) neutral += comp.cells.length;
    else contested += comp.cells.length;
  }
  return { scores, contested, neutral };
}

export function winners(state: GameState): PlayerId[] {
  const { scores } = score(state);
  const best = Math.max(...scores);
  const out: PlayerId[] = [];
  scores.forEach((s, p) => {
    if (s === best) out.push(p);
  });
  return out;
}

export function moveKey(move: Move): string {
  return `${move.from}-${move.to}-${move.wall}`;
}
