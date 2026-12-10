import type { Cell, GameState, Move, WallId } from '../engine/types';
import { CLASSIC, NO_WALL, SQUARE, geometry } from '../engine/board';
import { hasBreak } from '../engine/game';
import { COLORS, themeOf } from './theme';
import type { BoardLayout, Rect } from './layout';
import { cellCenter, cellRect, wallRect } from './layout';

export interface MoveAnimation {
  move: Move;
  elapsedMs: number;
  mover: number;
  placed: boolean;
}

export const MOVE_ANIM_DURATION_MS = 520;

export interface BoardView {
  game: GameState;
  layout: BoardLayout;
  selected: Cell | null;
  pendingTo: Cell | null;
  pendingBreak: WallId | null;
  reachable: Cell[];
  wallChoices: WallId[];
  breakWallChoices: WallId[];
  hoverCell: Cell;
  hoverWall: WallId;
  hoverBreakWall: WallId;
  showInfluence: boolean;
  lastMove: Move | null;
  moveAnim: MoveAnimation | null;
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
  drawBreakWallChoices(ctx, view);
  drawWallChoices(ctx, view);
  drawMoveEffects(ctx, view);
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

/**
 * 牆用蓋牆者的顏色畫，才看得出這道牆是誰下的。
 *
 * 牆的作用對所有人都一樣（誰都會被擋），顏色純粹是資訊；所以底色用該玩家的色，
 * 再壓一條白色細芯，確保在任何底色上都還是一眼看得出「這裡有牆」。
 */
function drawWalls(ctx: CanvasRenderingContext2D, view: BoardView, wallCount: number): void {
  const { layout: l, game } = view;
  const radius = l.wallThickness / 2;
  for (let wall = 0; wall < wallCount; wall++) {
    if (!game.walls[wall]) continue;
    const rect = wallRect(l, wall);

    // 準備破掉的牆畫成半透明琥珀虛線框，讓人一眼看得出缺口已經打開
    if (view.pendingBreak === wall) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      path(ctx, rect, radius);
      ctx.fillStyle = 'rgba(245, 158, 11, 0.16)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.85)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      continue;
    }

    const owner = game.wallOwner[wall];
    const isLastBuilt = view.lastMove !== null && view.lastMove.wall === wall && view.pendingTo === null;
    ctx.save();
    ctx.shadowColor = isLastBuilt ? 'rgba(255,255,255,0.45)' : COLORS.wallShadow;
    ctx.shadowBlur = isLastBuilt ? 10 : 6;
    ctx.shadowOffsetY = isLastBuilt ? 0 : 1;
    path(ctx, rect, radius);
    ctx.fillStyle = owner >= 0 ? themeOf(owner).base : COLORS.wall;
    ctx.fill();
    ctx.restore();

    if (owner >= 0) {
      const core = shorten(inset(rect, l.wallThickness * 0.3), 0.82);
      ctx.save();
      path(ctx, core, Math.min(radius, l.wallThickness * 0.2));
      ctx.fillStyle = isLastBuilt ? '#ffffff' : COLORS.wallCore;
      ctx.fill();
      ctx.restore();
    }
  }
}

/** 破牆模式下，把擋路且可破的既有牆標成琥珀橘色脈衝，滑過時高亮 */
function drawBreakWallChoices(ctx: CanvasRenderingContext2D, view: BoardView): void {
  const { layout: l } = view;
  if (view.breakWallChoices.length === 0) return;
  const radius = l.wallThickness / 2;
  const pulse = 0.55 + 0.35 * Math.sin(view.pulse / 220);

  for (const wall of view.breakWallChoices) {
    if (wall === view.pendingBreak) continue;
    const rect = wallRect(l, wall);
    const hot = wall === view.hoverBreakWall;
    ctx.save();
    ctx.shadowColor = hot ? 'rgba(251, 146, 60, 0.95)' : 'rgba(245, 158, 11, 0.65)';
    ctx.shadowBlur = hot ? 14 : 9;
    path(ctx, rect, radius);
    ctx.fillStyle = hot ? '#fb923c' : `rgba(251, 191, 36, ${pulse.toFixed(3)})`;
    ctx.fill();
    ctx.strokeStyle = hot ? '#fff7ed' : 'rgba(255, 237, 213, 0.8)';
    ctx.lineWidth = hot ? 2 : 1.2;
    ctx.stroke();
    ctx.restore();
  }
}

function easeOutCubic(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return 1 - (1 - u) ** 3;
}

/** 對手或自己剛落子時的視覺反饋：移動軌跡、破牆閃光、新牆脈衝、布子落點環 */
function drawMoveEffects(ctx: CanvasRenderingContext2D, view: BoardView): void {
  const anim = view.moveAnim;
  if (!anim) return;
  const { layout: l } = view;
  const { move, elapsedMs, mover, placed } = anim;
  const theme = themeOf(mover);

  if (placed) {
    const t = Math.min(1, elapsedMs / 320);
    if (t < 1) {
      const { x, y } = cellCenter(l, move.to);
      const r = l.cell * (0.28 + 0.28 * easeOutCubic(t));
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.strokeStyle = theme.base;
      ctx.globalAlpha = 1 - t;
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();
    }
    return;
  }

  // 1. 破牆閃光特效
  if (hasBreak(move) && elapsedMs < MOVE_ANIM_DURATION_MS) {
    const t = elapsedMs / MOVE_ANIM_DURATION_MS;
    const rect = wallRect(l, move.brk as WallId);
    const grow = 2 + 5 * easeOutCubic(t);
    ctx.save();
    ctx.globalAlpha = Math.max(0, 1 - t);
    path(
      ctx,
      { x: rect.x - grow, y: rect.y - grow, w: rect.w + grow * 2, h: rect.h + grow * 2 },
      l.wallThickness,
    );
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.restore();
  }

  // 2. 棋子移動軌跡線
  if (move.from !== move.to && elapsedMs < 460) {
    const t = elapsedMs / 460;
    const from = cellCenter(l, move.from);
    const to = cellCenter(l, move.to);
    ctx.save();
    ctx.globalAlpha = Math.max(0, (1 - t) * 0.7);
    ctx.strokeStyle = theme.base;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
  }

  // 3. 新蓋牆壁的登場亮光脈衝
  if (move.wall !== NO_WALL && elapsedMs >= 80 && elapsedMs < MOVE_ANIM_DURATION_MS) {
    const t = (elapsedMs - 80) / (MOVE_ANIM_DURATION_MS - 80);
    const rect = wallRect(l, move.wall);
    const expand = 4 * easeOutCubic(t);
    ctx.save();
    ctx.globalAlpha = Math.max(0, (1 - t) * 0.9);
    path(
      ctx,
      { x: rect.x - expand, y: rect.y - expand, w: rect.w + expand * 2, h: rect.h + expand * 2 },
      l.wallThickness,
    );
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }
}

/** 把矩形的短邊往內縮，長邊不動 */
function inset(rect: Rect, amount: number): Rect {
  const horizontal = rect.w >= rect.h;
  const d = Math.min(amount, (horizontal ? rect.h : rect.w) / 2 - 0.5);
  return horizontal
    ? { x: rect.x, y: rect.y + d, w: rect.w, h: rect.h - d * 2 }
    : { x: rect.x + d, y: rect.y, w: rect.w - d * 2, h: rect.h };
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
    drawPawn(ctx, from.x, from.y, radius, game.current, game.kind[view.selected], { ghost: true });
  }

  const anim = view.moveAnim;
  const slideT = anim && !anim.placed && anim.move.from !== anim.move.to && anim.elapsedMs < 260
    ? easeOutCubic(anim.elapsedMs / 260)
    : 1;
  const dropT = anim && anim.placed && anim.elapsedMs < 240
    ? easeOutCubic(anim.elapsedMs / 240)
    : 1;

  for (let cell = 0; cell < cellCount; cell++) {
    const owner = game.owner[cell];
    if (owner === -1) continue;
    if (view.pendingTo !== null && cell === view.selected) continue;
    let { x, y } = cellCenter(l, cell);
    let r = radius;
    if (anim && cell === anim.move.to) {
      if (slideT < 1) {
        const from = cellCenter(l, anim.move.from);
        x = from.x + (x - from.x) * slideT;
        y = from.y + (y - from.y) * slideT;
      } else if (dropT < 1) {
        r = radius * (0.45 + 0.55 * dropT);
      }
    }
    drawPawn(ctx, x, y, r, owner, game.kind[cell], {
      selected: cell === view.selected && view.pendingTo === null,
    });
  }

  if (view.pendingTo !== null) {
    const { x, y } = cellCenter(l, view.pendingTo);
    // 還沒落定，棋子本體仍在 selected 上，所以種類要從那裡取
    const kind = view.selected === null ? CLASSIC : game.kind[view.selected];
    drawPawn(ctx, x, y, radius, game.current, kind, { selected: true });
  }
}

/**
 * 棋子的輪廓。方形棋子畫圓角方形，圓形與原版棋子畫圓。
 *
 * 方形的半邊長刻意比圓的半徑小一點，這樣兩種棋子擺在一起看起來差不多大
 * ——同樣尺寸的話，方形的面積會比圓大三成，視覺上會重得多。
 */
function pawnPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  kind: number,
): void {
  if (kind === SQUARE) {
    const half = radius * 0.86;
    path(ctx, { x: x - half, y: y - half, w: half * 2, h: half * 2 }, half * 0.3);
    return;
  }
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
}

function drawPawn(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  player: number,
  kind: number,
  opts: { selected?: boolean; ghost?: boolean } = {},
): void {
  const theme = themeOf(player);
  if (opts.ghost) {
    pawnPath(ctx, x, y, radius, kind);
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
  pawnPath(ctx, x, y, radius, kind);
  ctx.fillStyle = theme.base;
  ctx.fill();
  ctx.restore();

  // 左上角的高光，讓棋子看起來是立體的
  ctx.beginPath();
  ctx.arc(x - radius * 0.28, y - radius * 0.32, radius * 0.34, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.fill();

  pawnPath(ctx, x, y, radius, kind);
  ctx.strokeStyle = opts.selected ? '#ffffff' : 'rgba(0,0,0,0.35)';
  ctx.lineWidth = opts.selected ? 2.5 : 1.5;
  ctx.stroke();
}

function drawFinishedVeil(ctx: CanvasRenderingContext2D, l: BoardLayout): void {
  path(ctx, { x: 0, y: 0, w: l.extent, h: l.extent }, Math.round(l.extent / 28));
  ctx.fillStyle = 'rgba(10,14,22,0.35)';
  ctx.fill();
}
