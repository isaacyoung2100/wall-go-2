import type { Cell, WallId } from './types';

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
