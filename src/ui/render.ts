import type { Cell, GameState, Move, WallId } from '../engine/types';
import { geometry } from '../engine/board';
import { COLORS, themeOf } from './theme';
import type { BoardLayout, Rect } from './layout';
import { cellCenter, cellRect, wallRect } from './layout';

export interface BoardView {
  game: GameState;
  layout: BoardLayout;
  selected: Cell | null;
  pendingTo: Cell | null;
  reachable: Cell[];
  wallChoices: WallId[];
  hoverCell: Cell;
  hoverWall: WallId;
  showInfluence: boolean;
  lastMove: Move | null;
  /** 每格所屬區域的 id */
  compOf: Int32Array;
  /** 每個區域內出現的擁有者 */
  compOwners: number[][];
  /** 逐格勢力範圍：>=0 玩家、-1 無人可達、-2 等距未定 */
  influence: Int8Array;
  pulse: number;
}

function path(ctx: CanvasRenderingContext2D, rect: Rect, radius: number): void {
  ctx.beginPath();
  ctx.roundRect(rect.x, rect.y, rect.w, rect.h, radius);
}

export function draw(ctx: CanvasRenderingContext2D, view: BoardView): void {
  const { layout: l, game } = view;
  const geo = geometry(l.size);

  ctx.clearRect(0, 0, l.extent, l.extent);
  path(ctx, { x: 0, y: 0, w: l.extent, h: l.extent }, Math.round(l.extent / 28));
  ctx.fillStyle = COLORS.boardBg;
  ctx.fill();

  drawCells(ctx, view, geo.cellCount);
  drawReachable(ctx, view);
  drawLastMove(ctx, view);
  drawWalls(ctx, view, geo.wallCount);
  drawWallChoices(ctx, view);
  drawPawns(ctx, view, geo.cellCount);

  if (game.finished) drawFinishedVeil(ctx, l);
}

function drawCells(ctx: CanvasRenderingContext2D, view: BoardView, cellCount: number): void {
  const { layout: l, game } = view;
  const radius = Math.max(3, Math.round(l.cell / 9));

  for (let cell = 0; cell < cellCount; cell++) {
    const rect = cellRect(l, cell);
    path(ctx, rect, radius);
    ctx.fillStyle = COLORS.cell;
    ctx.fill();

    const comp = view.compOf[cell];
    const owners = view.compOwners[comp] ?? [];
    if (owners.length === 1) {
      // 已經封閉、只剩單一玩家的區域：這塊地已經定了
      path(ctx, rect, radius);
      ctx.fillStyle = themeOf(owners[0]).soft;
      ctx.fill();
      path(ctx, rect, radius);
      ctx.strokeStyle = COLORS.lockedLine;
      ctx.lineWidth = 1;
      ctx.stroke();
    } else if (owners.length === 0 && game.turn > 0) {
      path(ctx, rect, radius);
      ctx.fillStyle = 'rgba(255,255,255,0.03)';
      ctx.fill();
    } else if (view.showInfluence) {
      const inf = view.influence[cell];
      if (inf >= 0) {
        path(ctx, rect, radius);
        ctx.fillStyle = themeOf(inf).faint;
        ctx.fill();
      }
    }
  }
}

function drawReachable(ctx: CanvasRenderingContext2D, view: BoardView): void {
  const { layout: l } = view;
  if (view.pendingTo !== null || view.reachable.length === 0) return;
  const radius = Math.max(3, Math.round(l.cell / 9));
  for (const cell of view.reachable) {
    if (cell === view.selected) continue;
    const rect = cellRect(l, cell);
    path(ctx, rect, radius);
    ctx.fillStyle = cell === view.hoverCell ? 'rgba(255,255,255,0.22)' : COLORS.reach;
    ctx.fill();
    const { x, y } = cellCenter(l, cell);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(3, l.cell * 0.11), 0, Math.PI * 2);
    ctx.fillStyle = COLORS.reachRing;
    ctx.fill();
  }
}

function drawLastMove(ctx: CanvasRenderingContext2D, view: BoardView): void {
  const { layout: l, lastMove } = view;
  if (!lastMove || view.pendingTo !== null) return;
  const radius = Math.max(3, Math.round(l.cell / 9));
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 1.5;
  path(ctx, cellRect(l, lastMove.from), radius);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawWalls(ctx: CanvasRenderingContext2D, view: BoardView, wallCount: number): void {
  const { layout: l, game } = view;
  const radius = l.wallThickness / 2;
  for (let wall = 0; wall < wallCount; wall++) {
    if (!game.walls[wall]) continue;
    const rect = wallRect(l, wall);
    ctx.save();
    ctx.shadowColor = COLORS.wallShadow;
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 1;
    path(ctx, rect, radius);
    ctx.fillStyle = COLORS.wall;
    ctx.fill();
    ctx.restore();
  }
}

/** 把牆的矩形沿長邊縮短，避免四個候選圍成一個看起來像「已經蓋好」的方框 */
function shorten(rect: Rect, factor: number): Rect {
  if (rect.w >= rect.h) {
    const w = rect.w * factor;
    return { x: rect.x + (rect.w - w) / 2, y: rect.y, w, h: rect.h };
  }
  const h = rect.h * factor;
  return { x: rect.x, y: rect.y + (rect.h - h) / 2, w: rect.w, h };
}

function drawWallChoices(ctx: CanvasRenderingContext2D, view: BoardView): void {
  const { layout: l } = view;
  if (view.wallChoices.length === 0) return;
  const radius = l.wallThickness / 2;
  const breathe = 0.26 + 0.14 * Math.sin(view.pulse / 300);

  for (const wall of view.wallChoices) {
    const full = wallRect(l, wall);
    const hot = wall === view.hoverWall;
    const rect = hot ? full : shorten(full, 0.56);
    ctx.save();
    if (hot) {
      ctx.shadowColor = 'rgba(255,255,255,0.8)';
      ctx.shadowBlur = 10;
    }
    path(ctx, rect, radius);
    ctx.fillStyle = hot ? COLORS.wall : `rgba(241,245,249,${breathe.toFixed(3)})`;
    ctx.fill();
    ctx.restore();
  }
}

function drawPawns(ctx: CanvasRenderingContext2D, view: BoardView, cellCount: number): void {
  const { layout: l, game } = view;
  const radius = l.cell * 0.31;

  // 待確認的移動：起點畫殘影，落點畫實體
  if (view.selected !== null && view.pendingTo !== null && view.pendingTo !== view.selected) {
    const from = cellCenter(l, view.selected);
    const to = cellCenter(l, view.pendingTo);
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.setLineDash([]);
    drawPawn(ctx, from.x, from.y, radius, game.current, { ghost: true });
  }

  for (let cell = 0; cell < cellCount; cell++) {
    const owner = game.owner[cell];
    if (owner === -1) continue;
    if (view.pendingTo !== null && cell === view.selected) continue;
    const { x, y } = cellCenter(l, cell);
    drawPawn(ctx, x, y, radius, owner, { selected: cell === view.selected && view.pendingTo === null });
  }

  if (view.pendingTo !== null) {
    const { x, y } = cellCenter(l, view.pendingTo);
    drawPawn(ctx, x, y, radius, game.current, { selected: true });
  }
}

function drawPawn(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  player: number,
  opts: { selected?: boolean; ghost?: boolean } = {},
): void {
  const theme = themeOf(player);
  if (opts.ghost) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.strokeStyle = theme.soft;
    ctx.lineWidth = 2;
    ctx.setLineDash([3, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    return;
  }

  ctx.save();
  if (opts.selected) {
    ctx.shadowColor = theme.base;
    ctx.shadowBlur = radius * 0.9;
  }
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = theme.base;
  ctx.fill();
  ctx.restore();

  ctx.beginPath();
  ctx.arc(x - radius * 0.28, y - radius * 0.32, radius * 0.34, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.strokeStyle = opts.selected ? '#ffffff' : 'rgba(0,0,0,0.35)';
  ctx.lineWidth = opts.selected ? 2.5 : 1.5;
  ctx.stroke();
}

function drawFinishedVeil(ctx: CanvasRenderingContext2D, l: BoardLayout): void {
  path(ctx, { x: 0, y: 0, w: l.extent, h: l.extent }, Math.round(l.extent / 28));
  ctx.fillStyle = 'rgba(10,14,22,0.35)';
  ctx.fill();
}
