import type { Cell, WallId } from './types';

/**
 * 「這回合不蓋牆」的牆編號。只有布子階段會用到。
 *
 * 刻意用一個超出任何盤面範圍的正整數，而不是 -1：線上對戰的 firestore.rules
 * 要求棋步的三個欄位都 >= 0，用正整數就不必請使用者重貼規則。
 * 行棋階段送這個值會被 legalWalls 的白名單擋下來，所以不會變成漏洞。
 */
export const NO_WALL = 9999;

/**
 * 棋子種類。
 *
 * 原版牆壁圍棋的棋子沒有種類之分，一律是 CLASSIC（最多走兩格、可轉彎、可原地不動）。
 * 續作「牆壁圍棋 II」才分方形與圓形，兩者走法完全不同，見 reachable。
 */
export const CLASSIC = 0;
export const SQUARE = 1;
export const CIRCLE = 2;
export type PieceKind = 0 | 1 | 2;

/** 某個方向左右各轉 90 度之後的方向 */
export function turns(dir: number): [number, number] {
  return [(dir + 1) % DIR_COUNT, (dir + 3) % DIR_COUNT];
}

/** 四個方向：北、東、南、西 */
export const DIR_COUNT = 4;
export const DIR_N = 0;
export const DIR_E = 1;
export const DIR_S = 2;
export const DIR_W = 3;

export interface Geometry {
  size: number;
  cellCount: number;
  /** 水平牆數量 = (size-1) * size */
  hCount: number;
  /** 垂直牆數量 = size * (size-1) */
  vCount: number;
  wallCount: number;
  /** cellCount*4，鄰格索引，-1 表示出界 */
  neighbor: Int16Array;
  /** cellCount*4，分隔該方向的牆編號，-1 表示出界（棋盤邊界） */
  edgeWall: Int16Array;
}

const cache = new Map<number, Geometry>();

export function geometry(size: number): Geometry {
  const hit = cache.get(size);
  if (hit) return hit;

  const cellCount = size * size;
  const hCount = (size - 1) * size;
  const vCount = size * (size - 1);
  const neighbor = new Int16Array(cellCount * DIR_COUNT).fill(-1);
  const edgeWall = new Int16Array(cellCount * DIR_COUNT).fill(-1);

  for (let i = 0; i < cellCount; i++) {
    const c = i % size;
    const r = (i / size) | 0;
    const base = i * DIR_COUNT;

    if (r > 0) {
      neighbor[base + DIR_N] = i - size;
      edgeWall[base + DIR_N] = (r - 1) * size + c;
    }
    if (r < size - 1) {
      neighbor[base + DIR_S] = i + size;
      edgeWall[base + DIR_S] = r * size + c;
    }
    if (c < size - 1) {
      neighbor[base + DIR_E] = i + 1;
      edgeWall[base + DIR_E] = hCount + r * (size - 1) + c;
    }
    if (c > 0) {
      neighbor[base + DIR_W] = i - 1;
      edgeWall[base + DIR_W] = hCount + r * (size - 1) + (c - 1);
    }
  }

  const geo: Geometry = { size, cellCount, hCount, vCount, wallCount: hCount + vCount, neighbor, edgeWall };
  cache.set(size, geo);
  return geo;
}

export function cellOf(size: number, c: number, r: number): Cell {
  return r * size + c;
}

export function colOf(size: number, cell: Cell): number {
  return cell % size;
}

export function rowOf(size: number, cell: Cell): number {
  return (cell / size) | 0;
}

export interface WallGeom {
  orientation: 'h' | 'v';
  /** 水平牆：位於 (c,r)-(c,r+1) 之間；垂直牆：位於 (c,r)-(c+1,r) 之間 */
  c: number;
  r: number;
}

export function wallGeom(size: number, id: WallId): WallGeom {
  const geo = geometry(size);
  if (id < geo.hCount) {
    return { orientation: 'h', c: id % size, r: (id / size) | 0 };
  }
  const k = id - geo.hCount;
  return { orientation: 'v', c: k % (size - 1), r: (k / (size - 1)) | 0 };
}

/** 由「某格的某一邊」取得牆編號，出界回傳 -1 */
export function wallAtSide(size: number, cell: Cell, dir: number): WallId {
  return geometry(size).edgeWall[cell * DIR_COUNT + dir];
}
