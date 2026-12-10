import { geometry, wallGeom } from '../engine/board';
import type { Cell, WallId } from '../engine/types';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BoardLayout {
  size: number;
  /** 整張棋盤（含外框留白）的邊長，CSS 像素 */
  extent: number;
  pad: number;
  pitch: number;
  cell: number;
  gap: number;
  wallThickness: number;
}

export function computeLayout(size: number, available: number): BoardLayout {
  const extent = Math.max(260, Math.floor(available));
  const gap = Math.max(6, Math.round(extent / 74));
  const minPad = Math.max(18, Math.round(extent / 24));
  const pitch = Math.floor((extent - minPad * 2 + gap) / size);
  const cell = pitch - gap;
  const gridSpan = size * pitch - gap;
  const pad = Math.floor((extent - gridSpan) / 2);
  return { size, extent, pad, pitch, cell, gap, wallThickness: Math.max(5, Math.round(gap * 0.76)) };
}

export function cellRect(l: BoardLayout, cell: Cell): Rect {
  const c = cell % l.size;
  const r = (cell / l.size) | 0;
  return { x: l.pad + c * l.pitch, y: l.pad + r * l.pitch, w: l.cell, h: l.cell };
}

export function cellCenter(l: BoardLayout, cell: Cell): { x: number; y: number } {
  const rect = cellRect(l, cell);
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

/** 牆佔據的矩形：長度跨滿一個 pitch，讓相鄰的牆在角落自然接合 */
export function wallRect(l: BoardLayout, wall: WallId): Rect {
  const g = wallGeom(l.size, wall);
  const t = l.wallThickness;
  if (g.orientation === 'h') {
    const centerY = l.pad + g.r * l.pitch + l.cell + l.gap / 2;
    return { x: l.pad + g.c * l.pitch - l.gap / 2, y: centerY - t / 2, w: l.pitch, h: t };
  }
  const centerX = l.pad + g.c * l.pitch + l.cell + l.gap / 2;
  return { x: centerX - t / 2, y: l.pad + g.r * l.pitch - l.gap / 2, w: t, h: l.pitch };
}

export function hitRect(rect: Rect, x: number, y: number, slack = 0): boolean {
  return x >= rect.x - slack && x <= rect.x + rect.w + slack && y >= rect.y - slack && y <= rect.y + rect.h + slack;
}

/** 點擊落在哪一格；落在格線縫隙裡回傳 -1 */
export function cellAtPoint(l: BoardLayout, x: number, y: number): Cell {
  const geo = geometry(l.size);
  const c = Math.floor((x - l.pad) / l.pitch);
  const r = Math.floor((y - l.pad) / l.pitch);
  if (c < 0 || r < 0 || c >= l.size || r >= l.size) return -1;
  const cell = r * l.size + c;
  if (cell < 0 || cell >= geo.cellCount) return -1;
  return hitRect(cellRect(l, cell), x, y, l.gap * 0.5) ? cell : -1;
}

/** 在候選牆中找出離點擊位置最近、且確實被按到的那一道 */
export function wallAtPoint(l: BoardLayout, candidates: WallId[], x: number, y: number): WallId {
  let best = -1;
  let bestDist = Infinity;
  const slack = Math.max(5, l.gap * 0.9);
  for (const wall of candidates) {
    const rect = wallRect(l, wall);
    if (!hitRect(rect, x, y, slack)) continue;
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    const d = (cx - x) ** 2 + (cy - y) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = wall;
    }
  }
  return best;
}
