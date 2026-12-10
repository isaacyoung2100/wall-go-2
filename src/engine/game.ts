import type { Cell, Component, GameConfig, GameState, Move, PlayerId, ScoreBreakdown, WallId } from './types';
import { CIRCLE, CLASSIC, DIR_COUNT, NO_WALL, SQUARE, geometry, turns } from './board';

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
  const kind = new Int8Array(geo.cellCount).fill(-1);
  config.startPositions.forEach((cells, player) => {
    cells.forEach((cell, i) => {
      if (cell < 0 || cell >= geo.cellCount) throw new Error(`start cell out of range: ${cell}`);
      if (owner[cell] !== -1) throw new Error(`duplicate start cell: ${cell}`);
      owner[cell] = player;
      kind[cell] = config.startKinds?.[player]?.[i] ?? CLASSIC;
    });
  });
  return {
    config,
    owner,
    kind,
    walls: new Uint8Array(geo.wallCount),
    wallOwner: new Int8Array(geo.wallCount).fill(-1),
    wallsUsed: new Int16Array(config.playerCount),
    breaksUsed: new Int8Array(config.playerCount),
    current: config.draftOrder.length > 0 ? config.draftOrder[0] : 0,
    turn: 0,
    finished: false,
    history: [],
  };
}

export function cloneState(state: GameState): GameState {
  return {
    config: state.config,
    owner: state.owner.slice(),
    kind: state.kind.slice(),
    walls: state.walls.slice(),
    wallOwner: state.wallOwner.slice(),
    wallsUsed: state.wallsUsed.slice(),
    breaksUsed: state.breaksUsed.slice(),
    current: state.current,
    turn: state.turn,
    finished: state.finished,
    history: state.history.slice(),
  };
}

/**
 * 還在布子階段嗎。
 *
 * 用 turn 跟 draftOrder 的長度比，不另外存狀態：這樣重播、悔棋、clone 都
 * 不可能讓階段跟棋譜對不上。
 */
export function draftingNow(state: GameState): boolean {
  return state.turn < state.config.draftOrder.length;
}

/** 這位玩家還剩幾道牆可蓋；沒有上限時回傳 Infinity */
export function wallsLeft(state: GameState, player: PlayerId): number {
  const budget = state.config.wallBudget;
  if (budget <= 0) return Infinity;
  return Math.max(0, budget - state.wallsUsed[player]);
}

/** 這位玩家還剩幾次破牆機會 */
export function breaksLeft(state: GameState, player: PlayerId): number {
  const budget = state.config.breakBudget ?? 0;
  if (budget <= 0) return 0;
  return Math.max(0, budget - state.breaksUsed[player]);
}

/** 這一步是否真的有破牆（省略或 NO_WALL 視為沒破） */
export function hasBreak(move: Move): boolean {
  return move.brk !== undefined && move.brk !== NO_WALL;
}

/** 布子階段中，所有還能放子的空格 */
function emptyCells(state: GameState): Cell[] {
  const out: Cell[] = [];
  for (let i = 0; i < state.owner.length; i++) if (state.owner[i] === -1) out.push(i);
  return out;
}

export function pawnsOf(state: GameState, player: PlayerId): Cell[] {
  const out: Cell[] = [];
  const { owner } = state;
  for (let i = 0; i < owner.length; i++) if (owner[i] === player) out.push(i);
  return out;
}

/** 從 cell 往 dir 踏一格；被牆擋、出界或已經有棋子就回傳 -1 */
function step(state: GameState, cell: Cell, dir: number): Cell {
  const geo = geometry(state.config.size);
  const at = cell * DIR_COUNT + dir;
  const nb = geo.neighbor[at];
  if (nb < 0) return -1;
  if (state.walls[geo.edgeWall[at]]) return -1;
  if (state.owner[nb] !== -1) return -1;
  return nb;
}

/**
 * 方形棋子：直線走 1 或 2 格，不能轉彎、不能原地不動。
 * 走兩格時中間那格也必須是空的、路上不能有牆（step 兩次就自然檢查到了）。
 */
function squareMoves(state: GameState, from: Cell): Cell[] {
  const out: Cell[] = [];
  for (let dir = 0; dir < DIR_COUNT; dir++) {
    const one = step(state, from, dir);
    if (one < 0) continue;
    out.push(one);
    const two = step(state, one, dir);
    if (two >= 0) out.push(two);
  }
  return out;
}

/**
 * 圓形棋子：走一格，然後可以選擇左轉或右轉再走一格。
 *
 * 所以可達格是四個正交鄰格加四個斜角，永遠走不到直線兩格。
 * 斜角有「先直後橫」與「先橫後直」兩條路徑，只要其中一條通就到得了，
 * 兩條都被擋才真的不通——所以要四個方向都試完，不能一條路不通就放棄。
 */
function circleMoves(state: GameState, from: Cell): Cell[] {
  const geo = geometry(state.config.size);
  const sc = scratchFor(geo.cellCount);
  sc.counter++;
  const mark = sc.counter;
  const out: Cell[] = [];

  for (let dir = 0; dir < DIR_COUNT; dir++) {
    const one = step(state, from, dir);
    if (one < 0) continue;
    if (sc.stamp[one] !== mark) {
      sc.stamp[one] = mark;
      out.push(one);
    }
    for (const t of turns(dir)) {
      const two = step(state, one, t);
      if (two < 0 || sc.stamp[two] === mark) continue;
      sc.stamp[two] = mark;
      out.push(two);
    }
  }
  return out;
}

/**
 * 某枚棋子這一步能走到哪些格子。
 *
 * 原版（CLASSIC）：maxSteps 步內的廣度優先搜尋，可轉彎，allowStay 時含原地。
 * II 的方形與圓形各有自己的走法，而且都不能原地不動。
 */
export function reachable(state: GameState, from: Cell): Cell[] {
  const kind = state.kind[from];
  if (kind === SQUARE) return squareMoves(state, from);
  if (kind === CIRCLE) return circleMoves(state, from);
  return classicMoves(state, from);
}

/** 原版走法：maxSteps 步內可達，牆阻擋，棋子不能穿過也不能疊上去 */
function classicMoves(state: GameState, from: Cell): Cell[] {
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

/**
 * 某枚棋子在「破掉擋路的那道牆、並從缺口走過去」的情況下，
 * 每一道可破的牆分別能讓這枚棋子走到哪些格子。
 *
 * 規則（牆壁圍棋 II 三人局）：
 * - 每人整局只能破一次牆（breaksLeft > 0）
 * - 只能破掉擋住這一步的那道牆，而且棋子必須穿過該缺口到達落點
 * - 一次只能破一道牆；走兩格時若第一步破牆，第二步必須沒牆且為空格
 */
export function breakableReach(state: GameState, from: Cell): Map<WallId, Cell[]> {
  const map = new Map<WallId, Cell[]>();
  if (draftingNow(state)) return map;
  const player = state.owner[from];
  if (player < 0 || breaksLeft(state, player) <= 0) return map;

  const geo = geometry(state.config.size);
  const { neighbor, edgeWall } = geo;
  const kind = state.kind[from];

  const add = (wall: WallId, to: Cell): void => {
    let list = map.get(wall);
    if (!list) {
      list = [];
      map.set(wall, list);
    }
    if (!list.includes(to)) list.push(to);
  };

  for (let dir = 0; dir < DIR_COUNT; dir++) {
    const at1 = from * DIR_COUNT + dir;
    const nb1 = neighbor[at1];
    if (nb1 < 0 || state.owner[nb1] !== -1) continue;
    const w1 = edgeWall[at1];

    if (state.walls[w1]) {
      // 第一步就被 w1 擋住：破掉 w1 後可停在 nb1，或繼續不破牆走第二步
      add(w1, nb1);
      if (kind === SQUARE) {
        const at2 = nb1 * DIR_COUNT + dir;
        const nb2 = neighbor[at2];
        if (nb2 >= 0 && state.owner[nb2] === -1 && !state.walls[edgeWall[at2]]) {
          add(w1, nb2);
        }
      } else if (kind === CIRCLE) {
        for (const t of turns(dir)) {
          const at2 = nb1 * DIR_COUNT + t;
          const nb2 = neighbor[at2];
          if (nb2 >= 0 && state.owner[nb2] === -1 && !state.walls[edgeWall[at2]]) {
            add(w1, nb2);
          }
        }
      } else if (state.config.maxSteps >= 2) {
        for (let d2 = 0; d2 < DIR_COUNT; d2++) {
          const at2 = nb1 * DIR_COUNT + d2;
          const nb2 = neighbor[at2];
          if (nb2 >= 0 && nb2 !== from && state.owner[nb2] === -1 && !state.walls[edgeWall[at2]]) {
            add(w1, nb2);
          }
        }
      }
    } else {
      // 第一步沒牆，檢查第二步是否被單一道牆 w2 擋住
      if (kind === SQUARE) {
        const at2 = nb1 * DIR_COUNT + dir;
        const nb2 = neighbor[at2];
        const w2 = edgeWall[at2];
        if (nb2 >= 0 && state.owner[nb2] === -1 && state.walls[w2]) {
          add(w2, nb2);
        }
      } else if (kind === CIRCLE) {
        for (const t of turns(dir)) {
          const at2 = nb1 * DIR_COUNT + t;
          const nb2 = neighbor[at2];
          const w2 = edgeWall[at2];
          if (nb2 >= 0 && state.owner[nb2] === -1 && state.walls[w2]) {
            add(w2, nb2);
          }
        }
      } else if (state.config.maxSteps >= 2) {
        for (let d2 = 0; d2 < DIR_COUNT; d2++) {
          const at2 = nb1 * DIR_COUNT + d2;
          const nb2 = neighbor[at2];
          const w2 = edgeWall[at2];
          if (nb2 >= 0 && nb2 !== from && state.owner[nb2] === -1 && state.walls[w2]) {
            add(w2, nb2);
          }
        }
      }
    }
  }

  return map;
}

/** 某一格四周還能蓋牆的位置；若這回合先破了 brokenWall，那道邊也視為空 */
export function legalWalls(state: GameState, cell: Cell, brokenWall: WallId = NO_WALL): WallId[] {
  const geo = geometry(state.config.size);
  const base = cell * DIR_COUNT;
  const out: WallId[] = [];
  for (let dir = 0; dir < DIR_COUNT; dir++) {
    const wall = geo.edgeWall[base + dir];
    if (wall < 0) continue;
    if (state.walls[wall] && wall !== brokenWall) continue;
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
 * 牆的總數每回合嚴格 +1。
 *
 * 再加上 wallBudget：牆用完的人沒有合法回合，所有人都用完時 applyMove 會收盤，
 * 所以行棋階段最長是 playerCount * wallBudget 回合（沒設上限時則是盤面的
 * (size-1)*size*2 道牆）。布子階段長度固定為 draftOrder.length。
 * 兩段都有界，故對局必然結束。
 */
export function legalMoves(state: GameState, player: PlayerId = state.current): Move[] {
  if (draftingNow(state)) {
    // 布子階段：只有輪到的人能放，任何空格都行
    if (player !== state.config.draftOrder[state.turn]) return [];
    return emptyCells(state).map((cell) => ({ from: cell, to: cell, wall: NO_WALL }));
  }
  // 牆用完就沒有合法回合——每個回合都必須蓋一道牆，蓋不出來就不能走
  if (wallsLeft(state, player) <= 0) return [];

  const out: Move[] = [];
  const canBreak = breaksLeft(state, player) > 0;
  for (const from of pawnsOf(state, player)) {
    for (const to of reachable(state, from)) {
      for (const wall of legalWalls(state, to)) out.push({ from, to, wall });
    }
    if (canBreak) {
      for (const [brk, cells] of breakableReach(state, from)) {
        for (const to of cells) {
          for (const wall of legalWalls(state, to, brk)) out.push({ from, to, wall, brk });
        }
      }
    }
  }
  return out;
}

/** 與 legalMoves().length > 0 等價，但不實際展開所有回合 */
export function hasLegalMove(state: GameState, player: PlayerId): boolean {
  if (draftingNow(state)) {
    if (player !== state.config.draftOrder[state.turn]) return false;
    return state.owner.some((o) => o === -1);
  }
  if (wallsLeft(state, player) <= 0) return false;

  const geo = geometry(state.config.size);
  const { allowStay } = state.config;
  const pawns = pawnsOf(state, player);
  for (const cell of pawns) {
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
  if (breaksLeft(state, player) > 0) {
    for (const cell of pawns) {
      if (breakableReach(state, cell).size > 0) return true;
    }
  }
  return false;
}

export function isLegalMove(state: GameState, move: Move, player: PlayerId = state.current): boolean {
  if (state.finished) return false;

  if (draftingNow(state)) {
    if (player !== state.config.draftOrder[state.turn]) return false;
    if (move.from !== move.to) return false;
    if (move.wall !== NO_WALL) return false;
    if (hasBreak(move)) return false;
    if (move.to < 0 || move.to >= state.owner.length) return false;
    return state.owner[move.to] === -1;
  }
  if (wallsLeft(state, player) <= 0) return false;

  if (move.from < 0 || move.from >= state.owner.length) return false;
  if (state.owner[move.from] !== player) return false;

  if (hasBreak(move)) {
    const brk = move.brk as WallId;
    if (breaksLeft(state, player) <= 0) return false;
    if (brk < 0 || brk >= state.walls.length || !state.walls[brk]) return false;
    const cells = breakableReach(state, move.from).get(brk);
    if (!cells || !cells.includes(move.to)) return false;
    return legalWalls(state, move.to, brk).includes(move.wall);
  }

  if (!reachable(state, move.from).includes(move.to)) return false;
  return legalWalls(state, move.to).includes(move.wall);
}

export interface Undo {
  move: Move;
  prevCurrent: PlayerId;
  prevFinished: boolean;
  /** 這一步是布子還是行棋。還原時不能從棋譜重算，因為階段取決於當下的 turn */
  placed: boolean;
  /** 若這一步有破牆，記錄該道牆原本的蓋牆者（沒有破牆時為 -1） */
  brokenOwner: number;
}

/** 就地套用一步（供 AI 搜尋使用），回傳可還原的資訊 */
export function applyMove(state: GameState, move: Move): Undo {
  const placed = draftingNow(state);
  const undo: Undo = { move, prevCurrent: state.current, prevFinished: state.finished, placed, brokenOwner: -1 };

  if (placed) {
    state.owner[move.to] = state.current;
    state.kind[move.to] = state.config.draftKinds?.[state.turn] ?? CLASSIC;
  } else {
    const player = state.owner[move.from];
    if (hasBreak(move)) {
      const brk = move.brk as WallId;
      if (brk >= 0 && brk < state.walls.length) {
        undo.brokenOwner = state.wallOwner[brk];
        state.walls[brk] = 0;
        state.wallOwner[brk] = -1;
        state.breaksUsed[player]++;
      }
    }
    if (move.to !== move.from) {
      state.owner[move.from] = -1;
      state.owner[move.to] = player;
      state.kind[move.to] = state.kind[move.from];
      state.kind[move.from] = -1;
    }
    if (move.wall >= 0 && move.wall < state.walls.length) {
      state.walls[move.wall] = 1;
      state.wallOwner[move.wall] = player;
      state.wallsUsed[player]++;
    }
  }

  state.turn++;
  state.history.push(move);

  // 布子階段的輪序由 draftOrder 指定，結束後才回到一般輪序
  if (draftingNow(state)) {
    state.current = state.config.draftOrder[state.turn];
    return undo;
  }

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
      // 所有人都動不了（牆用完或被封死），對局結束
      state.finished = true;
    } else {
      state.current = next;
    }
  }
  return undo;
}

export function undoMove(state: GameState, undo: Undo): void {
  const { move } = undo;
  if (undo.placed) {
    state.owner[move.to] = -1;
    state.kind[move.to] = -1;
  } else {
    if (move.wall >= 0 && move.wall < state.walls.length) {
      // 先用 wallOwner 把牆數還回去，再清掉擁有者
      const builder = state.wallOwner[move.wall];
      if (builder >= 0) state.wallsUsed[builder]--;
      state.walls[move.wall] = 0;
      state.wallOwner[move.wall] = -1;
    }
    if (hasBreak(move)) {
      const brk = move.brk as WallId;
      if (brk >= 0 && brk < state.walls.length) {
        const mover = state.owner[move.to];
        if (mover >= 0) state.breaksUsed[mover]--;
        state.walls[brk] = 1;
        state.wallOwner[brk] = undo.brokenOwner;
      }
    }
    if (move.to !== move.from) {
      const player = state.owner[move.to];
      state.owner[move.to] = -1;
      state.owner[move.from] = player;
      state.kind[move.from] = state.kind[move.to];
      state.kind[move.to] = -1;
    }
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
  // 布子還沒結束就不可能分出勝負，也不該提早收盤
  if (draftingNow(state)) return false;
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

/** 每位玩家獨佔的區域中，最大的一塊有幾格 */
export function largestAreas(state: GameState): number[] {
  const out = new Array<number>(state.config.playerCount).fill(0);
  for (const comp of components(state).list) {
    if (comp.owners.length !== 1) continue;
    const p = comp.owners[0];
    if (comp.cells.length > out[p]) out[p] = comp.cells.length;
  }
  return out;
}

/**
 * 總領地最多的人獲勝；同分時先比最大的單一領地，還是一樣才真的是平手。
 * 回傳多於一人就表示平手。
 */
export function winners(state: GameState): PlayerId[] {
  const { scores } = score(state);
  const best = Math.max(...scores);
  const tied: PlayerId[] = [];
  scores.forEach((s, p) => {
    if (s === best) tied.push(p);
  });
  if (tied.length <= 1) return tied;

  const largest = largestAreas(state);
  const bestArea = Math.max(...tied.map((p) => largest[p]));
  return tied.filter((p) => largest[p] === bestArea);
}

export function moveKey(move: Move): string {
  return hasBreak(move) ? `${move.from}-${move.to}-${move.wall}-b${move.brk}` : `${move.from}-${move.to}-${move.wall}`;
}
