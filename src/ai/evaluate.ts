import type { GameState, PlayerId } from '../engine/types';
import { DIR_COUNT, geometry } from '../engine/board';
import { breaksLeft } from '../engine/game';

const UNASSIGNED = -1;
const TIED = -2;

interface EstScratch {
  dist: Int16Array;
  own: Int8Array;
  queue: Int32Array;
  /** 給 sealedInto 用的連通區域標記；跟 queue 不會同時使用 */
  seen: Uint8Array;
}

const cache = new Map<number, EstScratch>();

function scratchFor(cellCount: number): EstScratch {
  let s = cache.get(cellCount);
  if (!s) {
    s = {
      dist: new Int16Array(cellCount),
      own: new Int8Array(cellCount),
      queue: new Int32Array(cellCount),
      seen: new Uint8Array(cellCount),
    };
    cache.set(cellCount, s);
  }
  return s;
}

/** 逐格歸屬：>=0 為該玩家的勢力範圍，-1 為任何棋子都到不了，-2 為兩方等距、尚未分出 */
function computeInfluence(state: GameState): Int8Array {
  const geo = geometry(state.config.size);
  const { neighbor, edgeWall } = geo;
  const { dist, own, queue } = scratchFor(geo.cellCount);

  dist.fill(-1);
  own.fill(UNASSIGNED);

  let tail = 0;
  for (let i = 0; i < geo.cellCount; i++) {
    const o = state.owner[i];
    if (o === -1) continue;
    dist[i] = 0;
    own[i] = o;
    queue[tail++] = i;
  }

  let head = 0;
  while (head < tail) {
    const cell = queue[head++];
    const d = dist[cell];
    const o = own[cell];
    const base = cell * DIR_COUNT;
    for (let dir = 0; dir < DIR_COUNT; dir++) {
      const nb = neighbor[base + dir];
      if (nb < 0) continue;
      if (state.walls[edgeWall[base + dir]]) continue;
      if (dist[nb] === -1) {
        dist[nb] = d + 1;
        own[nb] = o;
        queue[tail++] = nb;
      } else if (dist[nb] === d + 1 && own[nb] !== o && own[nb] !== TIED) {
        own[nb] = TIED;
      }
    }
  }
  return own;
}

/**
 * 估算各玩家最終能圈到的面積。
 *
 * 做法是從所有棋子同時做一次 BFS（牆阻擋，棋子不阻擋，因為棋子還會移動），
 * 每格歸給最近的一方；距離相同則視為未定、不歸任何人。
 *
 * 所有區域都分乾淨時，這個估算與真正的計分完全一致：每個區域只剩單一玩家，
 * BFS 會把整個區域都歸給他，沒有棋子的區域則維持中立。
 *
 * 但牆用完而結束的對局不是這樣——盤上可能還留著兩方共存的區域，那些格子
 * 誰都拿不到分，估算卻會把它們分給最近的一方。所以 evaluate 遇到已結束的
 * 盤面會改用真正的計分，不要在那裡依賴這個函式。
 */
export function estimate(state: GameState, out: number[]): number[] {
  const own = computeInfluence(state);
  out.fill(0);
  for (let i = 0; i < own.length; i++) {
    const o = own[i];
    if (o >= 0) out[o]++;
  }
  return out;
}

/** 供畫面顯示用的勢力範圍圖（回傳副本，呼叫端可自由保留） */
export function influenceMap(state: GameState): Int8Array {
  return computeInfluence(state).slice();
}

/**
 * 真正的計分：只有單一玩家獨佔的連通區域才算分。
 *
 * 跟 engine 的 score() 算出一樣的結果，但完全不配置記憶體——評估函式幾乎每個
 * 葉節點都要叫一次，用 score() 的話每次都在建陣列和 Set，實測會讓困難難度
 * 從每步 170ms 變成 290ms。
 */
function sealedInto(state: GameState, out: number[]): void {
  const geo = geometry(state.config.size);
  const { neighbor, edgeWall } = geo;
  const { queue, seen } = scratchFor(geo.cellCount);
  seen.fill(0);
  out.fill(0);

  for (let start = 0; start < geo.cellCount; start++) {
    if (seen[start]) continue;
    let size = 0;
    let mask = 0;
    seen[start] = 1;
    queue[0] = start;
    let head = 0;
    let tail = 1;

    while (head < tail) {
      const cell = queue[head++];
      size++;
      const o = state.owner[cell];
      if (o !== -1) mask |= 1 << o;
      const base = cell * DIR_COUNT;
      for (let dir = 0; dir < DIR_COUNT; dir++) {
        const nb = neighbor[base + dir];
        if (nb < 0) continue;
        if (state.walls[edgeWall[base + dir]]) continue;
        if (seen[nb]) continue;
        seen[nb] = 1;
        queue[tail++] = nb;
      }
    }

    // mask 剛好只有一個位元 = 這塊地只有一位玩家的棋子
    if (mask !== 0 && (mask & (mask - 1)) === 0) out[31 - Math.clz32(mask)] += size;
  }
}

const TERMINAL_BONUS = 1000;

/**
 * 還剩多少比例的牆可用：1 是開局，0 是全部用完。
 *
 * 牆有上限的時候，「勢力範圍」跟「真的圍得到的地」會隨著牆變少而愈差愈遠——
 * 你可能離某塊地最近，但已經沒有牆把它封起來了。這個比例就是用來決定
 * 要相信估算到什麼程度。
 */
/** 插值時要同時持有兩組數字，所以另外留一個同樣不配置記憶體的緩衝區 */
const sealedCache = new Map<number, number[]>();
function sealedBuf(size: number): number[] {
  let b = sealedCache.get(size);
  if (!b) {
    b = new Array<number>(size).fill(0);
    sealedCache.set(size, b);
  }
  return b;
}

function wallFraction(state: GameState): number {
  const budget = state.config.wallBudget;
  if (budget <= 0) return 1;
  let used = 0;
  for (let p = 0; p < state.wallsUsed.length; p++) used += state.wallsUsed[p];
  return Math.max(0, 1 - used / (budget * state.config.playerCount));
}

/** 從 root 的角度評估盤面：自己的估計面積減去最強對手的估計面積 */
export function evaluate(state: GameState, root: PlayerId, buf: number[]): number {
  if (state.finished) {
    // 已成定局就用真正的計分。牆用完時盤面上可能還有沒分乾淨的區域，
    // 那些格子誰都不得分；用估算會讓 AI 以為自己拿得到，進而甘願把牆耗光。
    sealedInto(state, buf);
  } else {
    estimate(state, buf);
    const frac = wallFraction(state);
    if (frac < 1) {
      // 在「已經封好的地」與「推估圍得到的地」之間插值。牆還多的時候相信估算，
      // 牆快用完就只相信已經到手的。沒有這一段的話，AI 會一路追求勢力範圍，
      // 直到牆用光才發現大半盤面是沒分出來的爭議區，誰都拿不到分。
      const sealed = sealedBuf(buf.length);
      sealedInto(state, sealed);
      for (let p = 0; p < buf.length; p++) {
        buf[p] = sealed[p] + frac * (buf[p] - sealed[p]);
      }
    }
    // 還沒用掉的破牆機會帶有戰術價值，避免 AI 為了一格小利就輕易浪費掉
    if ((state.config.breakBudget ?? 0) > 0) {
      for (let p = 0; p < buf.length; p++) {
        if (breaksLeft(state, p) > 0) buf[p] += 1.5;
      }
    }
  }
  const mine = buf[root];
  let best = -Infinity;
  for (let p = 0; p < buf.length; p++) {
    if (p === root) continue;
    if (buf[p] > best) best = buf[p];
  }
  let value = mine - best;
  if (state.finished) {
    if (value > 0) value += TERMINAL_BONUS;
    else if (value < 0) value -= TERMINAL_BONUS;
  }
  return value;
}
