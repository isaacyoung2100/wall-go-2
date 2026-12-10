import type { GameState, PlayerId } from '../engine/types';
import { DIR_COUNT, geometry } from '../engine/board';

const UNASSIGNED = -1;
const TIED = -2;

interface EstScratch {
  dist: Int16Array;
  own: Int8Array;
  queue: Int32Array;
}

const cache = new Map<number, EstScratch>();

function scratchFor(cellCount: number): EstScratch {
  let s = cache.get(cellCount);
  if (!s) {
    s = { dist: new Int16Array(cellCount), own: new Int8Array(cellCount), queue: new Int32Array(cellCount) };
    cache.set(cellCount, s);
  }
  return s;
}

/**
 * 估算各玩家最終能圈到的面積。
 *
 * 做法是從所有棋子同時做一次 BFS（牆阻擋，棋子不阻擋，因為棋子還會移動），
 * 每格歸給最近的一方；距離相同則視為未定、不歸任何人。
 *
 * 這個估算在終局時與真正的計分完全一致：終局時每個區域只剩單一玩家，
 * BFS 會把整個區域都歸給他，沒有棋子的區域則維持中立。
 */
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
 * 這個估算在終局時與真正的計分完全一致：終局時每個區域只剩單一玩家，
 * BFS 會把整個區域都歸給他，沒有棋子的區域則維持中立。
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

const TERMINAL_BONUS = 1000;

/** 從 root 的角度評估盤面：自己的估計面積減去最強對手的估計面積 */
export function evaluate(state: GameState, root: PlayerId, buf: number[]): number {
  estimate(state, buf);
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
