import type { Cell, GameState, Move, WallId } from '../engine/types';
import { CIRCLE, CLASSIC, NO_WALL, SQUARE, geometry } from '../engine/board';
import { hasBreak } from '../engine/game';
import { COLORS, themeOf } from './theme';
import { boardPaletteOf } from './customize';
import type { BoardPalette, SkinId, ThemeId } from './customize';
import type { BoardLayout, Rect } from './layout';
import { cellCenter, cellRect, wallRect } from './layout';

export interface MoveAnimation {
  move: Move;
  elapsedMs: number;
  mover: number;
  placed: boolean;
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
  shape?: 'square' | 'circle';
}

export interface ScorePopup {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
}

export const MOVE_ANIM_DURATION_MS = 520;

const COLS = 'ABCDEFGHJKLM';

export interface BoardView {
  game: GameState;
  layout: BoardLayout;
  themeId: ThemeId;
  skinId: SkinId;
  selected: Cell | null;
  pendingTo: Cell | null;
  pendingBreak: WallId | null;
  /** 布子階段輪到本機玩家時，目前手上要放的棋子種類；非布子階段為 null */
  draftKind: number | null;
  reachable: Cell[];
  wallChoices: WallId[];
  breakWallChoices: WallId[];
  hoverCell: Cell;
  hoverWall: WallId;
  hoverBreakWall: WallId;
  showInfluence: boolean;
  lastMove: Move | null;
  moveAnim: MoveAnimation | null;
  particles: Particle[];
  popups: ScorePopup[];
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
  const pal = boardPaletteOf(view.themeId);

  ctx.clearRect(0, 0, l.extent, l.extent);
  drawBoardFrame(ctx, l, pal);
  drawCells(ctx, view, geo.cellCount, pal);
  drawPegs(ctx, l, pal);
  drawReachable(ctx, view, pal);
  drawLastMove(ctx, view);
  drawWalls(ctx, view, geo.wallCount, pal);
  drawBreakWallChoices(ctx, view);
  drawWallChoices(ctx, view);
  drawMoveEffects(ctx, view);
  drawPawns(ctx, view, geo.cellCount);
  drawHoverGhost(ctx, view);
  drawParticles(ctx, view.particles);
  drawPopups(ctx, view.popups);

  if (game.finished) drawFinishedVeil(ctx, l);
}

/** 棋盤底座、內凹槽與座標刻字（A–G / 1–7） */
function drawBoardFrame(ctx: CanvasRenderingContext2D, l: BoardLayout, pal: BoardPalette): void {
  const outerR = Math.round(l.extent / 26);
  const bgGrad = ctx.createLinearGradient(0, 0, 0, l.extent);
  bgGrad.addColorStop(0, pal.boardBgTop);
  bgGrad.addColorStop(1, pal.boardBgBottom);
  path(ctx, { x: 0, y: 0, w: l.extent, h: l.extent }, outerR);
  ctx.fillStyle = bgGrad;
  ctx.fill();

  // 外框高光細邊
  path(ctx, { x: 0.75, y: 0.75, w: l.extent - 1.5, h: l.extent - 1.5 }, outerR);
  ctx.strokeStyle = pal.boardBorder;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // 內凹棋盤槽（讓牆溝看起來有立體凹槽深度）
  const gridSpan = l.size * l.pitch - l.gap;
  const wellPad = Math.max(4, Math.round(l.gap * 0.65));
  const well: Rect = {
    x: l.pad - wellPad,
    y: l.pad - wellPad,
    w: gridSpan + wellPad * 2,
    h: gridSpan + wellPad * 2,
  };
  const wellR = Math.max(6, Math.round(l.cell / 6));
  path(ctx, well, wellR);
  ctx.fillStyle = pal.boardWell;
  ctx.fill();
  path(ctx, well, wellR);
  ctx.strokeStyle = pal.cellBorder;
  ctx.lineWidth = 1;
  ctx.stroke();

  // 座標（空間足夠時才畫，小縮圖不擠字）
  if (l.pad >= 20) {
    const fontSize = Math.max(9, Math.min(12, Math.round(l.pad * 0.42)));
    ctx.save();
    ctx.font = `600 ${fontSize}px "JetBrains Mono", ui-monospace, SFMono-Regular, Consolas, monospace`;
    ctx.fillStyle = pal.coordText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const topY = (l.pad - wellPad) / 2 + 1;
    const leftX = (l.pad - wellPad) / 2 + 1;
    for (let i = 0; i < l.size; i++) {
      const center = l.pad + i * l.pitch + l.cell / 2;
      ctx.fillText(COLS[i] ?? String(i + 1), center, topY);
      ctx.fillText(String(i + 1), leftX, center);
    }
    ctx.restore();
  }
}

/** 格線交點的牆柱定位點，讓實體桌遊的「牆槽」結構一目了然 */
function drawPegs(ctx: CanvasRenderingContext2D, l: BoardLayout, pal: BoardPalette): void {
  const r = Math.max(1.4, l.gap * 0.19);
  ctx.fillStyle = pal.boardPeg;
  for (let row = 0; row < l.size - 1; row++) {
    const y = l.pad + row * l.pitch + l.cell + l.gap / 2;
    for (let col = 0; col < l.size - 1; col++) {
      const x = l.pad + col * l.pitch + l.cell + l.gap / 2;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawCells(ctx: CanvasRenderingContext2D, view: BoardView, cellCount: number, pal: BoardPalette): void {
  const { layout: l, game } = view;
  const radius = Math.max(4, Math.round(l.cell / 7.5));

  for (let cell = 0; cell < cellCount; cell++) {
    const rect = cellRect(l, cell);
    const tileGrad = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h);
    tileGrad.addColorStop(0, pal.cellTop);
    tileGrad.addColorStop(1, pal.cellBottom);
    path(ctx, rect, radius);
    ctx.fillStyle = tileGrad;
    ctx.fill();

    const comp = view.compOf[cell];
    const owners = view.compOwners[comp] ?? [];
    if (owners.length === 1) {
      // 已經封閉、只剩單一玩家的區域：這塊地已經定了
      const theme = themeOf(owners[0]);
      path(ctx, rect, radius);
      ctx.fillStyle = theme.soft;
      ctx.fill();
      path(ctx, { x: rect.x + 0.5, y: rect.y + 0.5, w: rect.w - 1, h: rect.h - 1 }, radius);
      ctx.strokeStyle = theme.base;
      ctx.globalAlpha = pal.lockedAlpha;
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else if (owners.length === 0 && game.turn > 0 && !view.draftKind) {
      path(ctx, rect, radius);
      ctx.fillStyle = view.themeId === 'sakura' ? 'rgba(60,40,30,0.08)' : 'rgba(0,0,0,0.22)';
      ctx.fill();
    } else if (view.showInfluence) {
      const inf = view.influence[cell];
      if (inf >= 0) {
        path(ctx, rect, radius);
        ctx.fillStyle = themeOf(inf).faint;
        ctx.fill();
      }
    }

    // 細緻的上緣高光框線，增加棋格厚度感
    path(ctx, { x: rect.x + 0.5, y: rect.y + 0.5, w: rect.w - 1, h: rect.h - 1 }, radius);
    ctx.strokeStyle = pal.cellBorder;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

function drawReachable(ctx: CanvasRenderingContext2D, view: BoardView, pal: BoardPalette): void {
  const { layout: l, game } = view;
  if (view.pendingTo !== null || view.reachable.length === 0) return;
  const radius = Math.max(4, Math.round(l.cell / 7.5));
  const theme = themeOf(game.current);

  if (view.draftKind !== null) {
    if (view.hoverCell === null || !view.reachable.includes(view.hoverCell)) return;
    const rect = cellRect(l, view.hoverCell);
    path(ctx, rect, radius);
    ctx.fillStyle = theme.soft;
    ctx.fill();
    path(ctx, { x: rect.x + 0.75, y: rect.y + 0.75, w: rect.w - 1.5, h: rect.h - 1.5 }, radius);
    ctx.strokeStyle = theme.base;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    return;
  }

  // 行棋階段：用當前玩家主題色標出可達格
  for (const cell of view.reachable) {
    if (cell === view.selected) continue;
    const rect = cellRect(l, cell);
    const isHover = cell === view.hoverCell;
    path(ctx, rect, radius);
    ctx.fillStyle = isHover ? theme.soft : pal.reach;
    ctx.fill();
    path(ctx, { x: rect.x + 0.75, y: rect.y + 0.75, w: rect.w - 1.5, h: rect.h - 1.5 }, radius);
    ctx.strokeStyle = isHover
      ? theme.base
      : view.themeId === 'sakura'
        ? 'rgba(15,23,42,0.22)'
        : 'rgba(255,255,255,0.20)';
    ctx.lineWidth = isHover ? 1.8 : 1;
    ctx.stroke();

    if (!isHover) {
      const { x, y } = cellCenter(l, cell);
      ctx.beginPath();
      ctx.arc(x, y, Math.max(3.2, l.cell * 0.095), 0, Math.PI * 2);
      ctx.fillStyle = theme.base;
      ctx.globalAlpha = 0.85;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
}

/** 滑鼠移到可布子或可移動的格子上時，直接預覽半透明棋子（方形／圓形一眼分明） */
function drawHoverGhost(ctx: CanvasRenderingContext2D, view: BoardView): void {
  const { layout: l, game, hoverCell } = view;
  if (hoverCell < 0 || view.pendingTo !== null) return;
  if (!view.reachable.includes(hoverCell) || hoverCell === view.selected) return;

  const radius = l.cell * 0.32;
  const { x, y } = cellCenter(l, hoverCell);

  if (view.draftKind !== null) {
    ctx.save();
    ctx.globalAlpha = 0.78;
    drawPawn(ctx, x, y, radius, game.current, view.draftKind, view.skinId, { selected: true });
    ctx.restore();
    return;
  }

  if (view.selected !== null) {
    ctx.save();
    ctx.globalAlpha = 0.58;
    drawPawn(ctx, x, y, radius, game.current, game.kind[view.selected], view.skinId, { selected: false });
    ctx.restore();
  }
}

function drawLastMove(ctx: CanvasRenderingContext2D, view: BoardView): void {
  const { layout: l, lastMove } = view;
  if (!lastMove || view.pendingTo !== null) return;
  const radius = Math.max(4, Math.round(l.cell / 7.5));
  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = view.themeId === 'sakura' ? 'rgba(60,40,30,0.34)' : 'rgba(255,255,255,0.26)';
  ctx.lineWidth = 1.5;
  path(ctx, cellRect(l, lastMove.from), radius);
  ctx.stroke();
  ctx.restore();
}

function drawWalls(ctx: CanvasRenderingContext2D, view: BoardView, wallCount: number, pal: BoardPalette): void {
  const { layout: l, game } = view;
  const radius = l.wallThickness / 2;
  for (let wall = 0; wall < wallCount; wall++) {
    if (!game.walls[wall]) continue;
    const rect = wallRect(l, wall);

    if (view.pendingBreak === wall) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      path(ctx, rect, radius);
      ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.9)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      continue;
    }

    const owner = game.wallOwner[wall];
    const theme = owner >= 0 ? themeOf(owner) : null;
    const isLastBuilt = view.lastMove !== null && view.lastMove.wall === wall && view.pendingTo === null;
    ctx.save();
    ctx.shadowColor = isLastBuilt ? (theme?.glow ?? 'rgba(255,255,255,0.5)') : COLORS.wallShadow;
    ctx.shadowBlur = isLastBuilt ? 12 : 6;
    ctx.shadowOffsetY = isLastBuilt ? 0 : 1.5;
    path(ctx, rect, radius);
    ctx.fillStyle = theme ? theme.base : pal.wallFallback;
    ctx.fill();
    ctx.restore();

    if (theme) {
      const core = shorten(inset(rect, l.wallThickness * 0.28), 0.84);
      ctx.save();
      path(ctx, core, Math.min(radius, l.wallThickness * 0.22));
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
    ctx.shadowColor = hot ? 'rgba(251, 146, 60, 0.95)' : 'rgba(245, 158, 11, 0.7)';
    ctx.shadowBlur = hot ? 14 : 9;
    path(ctx, rect, radius);
    ctx.fillStyle = hot ? '#fb923c' : `rgba(251, 191, 36, ${pulse.toFixed(3)})`;
    ctx.fill();
    ctx.strokeStyle = hot ? '#fff7ed' : 'rgba(255, 237, 213, 0.85)';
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

  if (move.from !== move.to && elapsedMs < 460) {
    const t = elapsedMs / 460;
    const from = cellCenter(l, move.from);
    const to = cellCenter(l, move.to);
    ctx.save();
    ctx.globalAlpha = Math.max(0, (1 - t) * 0.75);
    ctx.strokeStyle = theme.base;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
  }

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
  const { layout: l, game } = view;
  if (view.wallChoices.length === 0) return;
  const radius = l.wallThickness / 2;
  const breathe = 0.34 + 0.18 * Math.sin(view.pulse / 260);
  const theme = themeOf(game.current);

  for (const wall of view.wallChoices) {
    const full = wallRect(l, wall);
    const hot = wall === view.hoverWall;
    const rect = hot ? full : shorten(full, 0.58);
    ctx.save();
    if (hot) {
      ctx.shadowColor = theme.glow;
      ctx.shadowBlur = 12;
    }
    path(ctx, rect, radius);
    ctx.fillStyle = hot ? theme.base : `rgba(241,245,249,${breathe.toFixed(3)})`;
    ctx.fill();
    if (hot) {
      const core = shorten(inset(rect, l.wallThickness * 0.28), 0.84);
      path(ctx, core, Math.min(radius, l.wallThickness * 0.22));
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawPawns(ctx: CanvasRenderingContext2D, view: BoardView, cellCount: number): void {
  const { layout: l, game } = view;
  const radius = l.cell * 0.325;

  // 待確認的移動：起點畫殘影，落點畫實體
  if (view.selected !== null && view.pendingTo !== null && view.pendingTo !== view.selected) {
    const from = cellCenter(l, view.selected);
    const to = cellCenter(l, view.pendingTo);
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = themeOf(game.current).base;
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
    drawPawn(ctx, from.x, from.y, radius, game.current, game.kind[view.selected], view.skinId, { ghost: true });
  }

  const anim = view.moveAnim;
  const slideT =
    anim && !anim.placed && anim.move.from !== anim.move.to && anim.elapsedMs < 260
      ? easeOutCubic(anim.elapsedMs / 260)
      : 1;
  const dropT = anim && anim.placed && anim.elapsedMs < 240 ? easeOutCubic(anim.elapsedMs / 240) : 1;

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
    drawPawn(ctx, x, y, r, owner, game.kind[cell], view.skinId, {
      selected: cell === view.selected && view.pendingTo === null,
    });
  }

  if (view.pendingTo !== null) {
    const { x, y } = cellCenter(l, view.pendingTo);
    const kind = view.selected === null ? CLASSIC : game.kind[view.selected];
    drawPawn(ctx, x, y, radius, game.current, kind, view.skinId, { selected: true });
  }
}

/**
 * 棋子的輪廓。方形棋子畫圓角方形，圓形與原版棋子畫圓。
 * 方形半邊長略收，讓視覺重量與圓形均衡、同時四角稜線明顯易辨。
 */
function pawnPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  kind: number,
): void {
  if (kind === SQUARE) {
    const half = radius * 0.87;
    path(ctx, { x: x - half, y: y - half, w: half * 2, h: half * 2 }, half * 0.24);
    return;
  }
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
}

/** 依棋子造型（crown / gem / wood / neon）繪製棋子，保持方形與圓形的清晰區辨 */
function drawPawn(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  player: number,
  kind: number,
  skin: SkinId,
  opts: { selected?: boolean; ghost?: boolean } = {},
): void {
  const theme = themeOf(player);
  if (opts.ghost) {
    ctx.save();
    pawnPath(ctx, x, y, radius, kind);
    ctx.strokeStyle = theme.base;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 2;
    ctx.setLineDash([3, 3]);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // 1. 底部陰影（或選取時的外發光）與底色填充
  ctx.save();
  if (opts.selected) {
    ctx.shadowColor = theme.glow;
    ctx.shadowBlur = radius * 1.1;
    ctx.shadowOffsetY = 0;
  } else {
    ctx.shadowColor = skin === 'neon' ? theme.glow : 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = skin === 'neon' ? radius * 0.55 : radius * 0.45;
    ctx.shadowOffsetY = skin === 'neon' ? 0 : radius * 0.16;
  }

  pawnPath(ctx, x, y, radius, kind);
  if (skin === 'neon') {
    ctx.fillStyle = '#090e1a';
  } else {
    const grad = ctx.createLinearGradient(x - radius, y - radius, x + radius, y + radius);
    grad.addColorStop(0, theme.light);
    grad.addColorStop(0.45, theme.base);
    grad.addColorStop(1, theme.deep);
    ctx.fillStyle = grad;
  }
  ctx.fill();
  ctx.restore();

  // 2. 依造型畫受光面或質感細節
  if (skin !== 'neon') {
    ctx.save();
    pawnPath(ctx, x, y, radius, kind);
    ctx.clip();
    const sheen = ctx.createLinearGradient(x - radius, y - radius, x + radius * 0.35, y + radius * 0.5);
    sheen.addColorStop(0, skin === 'wood' ? 'rgba(255,245,220,0.28)' : 'rgba(255,255,255,0.34)');
    sheen.addColorStop(0.55, 'rgba(255,255,255,0.05)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    ctx.restore();
  }

  // 3. 棋子紋章細節（crown / wood / neon；gem 保留純淨寶石感）
  if (skin === 'crown' || skin === 'wood' || skin === 'neon') {
    ctx.save();
    const strokeCol =
      skin === 'neon'
        ? theme.light
        : skin === 'crown'
          ? 'rgba(255,255,255,0.68)'
          : theme.ink;
    ctx.strokeStyle = strokeCol;
    ctx.globalAlpha = skin === 'neon' ? 0.9 : skin === 'crown' ? 0.62 : 0.48;
    ctx.lineWidth = Math.max(1.3, radius * 0.085);

    if (kind === SQUARE) {
      const inner = radius * 0.45;
      path(ctx, { x: x - inner, y: y - inner, w: inner * 2, h: inner * 2 }, inner * 0.22);
      ctx.stroke();
      if (skin === 'crown' || skin === 'neon') {
        const tickIn = inner * 1.15;
        const tickOut = radius * 0.68;
        ctx.beginPath();
        ctx.moveTo(x, y - tickIn);
        ctx.lineTo(x, y - tickOut);
        ctx.moveTo(x + tickIn, y);
        ctx.lineTo(x + tickOut, y);
        ctx.moveTo(x, y + tickIn);
        ctx.lineTo(x, y + tickOut);
        ctx.moveTo(x - tickIn, y);
        ctx.lineTo(x - tickOut, y);
        ctx.stroke();
      }
    } else if (kind === CIRCLE) {
      ctx.beginPath();
      ctx.arc(x, y, radius * 0.48, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = strokeCol;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1.5, radius * 0.13), 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.arc(x, y, radius * 0.56, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 4. 外緣高光邊框
  ctx.save();
  pawnPath(ctx, x, y, radius, kind);
  if (opts.selected) {
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.8;
  } else if (skin === 'crown') {
    const rim = ctx.createLinearGradient(x - radius, y - radius, x + radius, y + radius);
    rim.addColorStop(0, '#fef08a');
    rim.addColorStop(0.5, '#f59e0b');
    rim.addColorStop(1, '#b45309');
    ctx.strokeStyle = rim;
    ctx.lineWidth = Math.max(2, radius * 0.12);
  } else if (skin === 'neon') {
    ctx.strokeStyle = theme.base;
    ctx.lineWidth = Math.max(2.2, radius * 0.13);
  } else if (skin === 'wood') {
    ctx.strokeStyle = 'rgba(45, 25, 12, 0.55)';
    ctx.lineWidth = 1.6;
  } else {
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1.2;
  }
  ctx.stroke();
  ctx.restore();
}

function drawParticles(ctx: CanvasRenderingContext2D, particles: Particle[]): void {
  for (const p of particles) {
    const alpha = Math.max(0, Math.min(1, p.life / p.maxLife));
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = p.color;
    if (p.shape === 'square') {
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    } else {
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawPopups(ctx: CanvasRenderingContext2D, popups: ScorePopup[]): void {
  for (const pop of popups) {
    const progress = 1 - Math.max(0, Math.min(1, pop.life / pop.maxLife));
    const y = pop.y - easeOutCubic(progress) * 26;
    const alpha = progress < 0.7 ? 1 : 1 - (progress - 0.7) / 0.3;
    ctx.save();
    ctx.globalAlpha = Math.max(0, alpha);
    ctx.font = '800 18px "Plus Jakarta Sans", "Noto Sans TC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(7, 11, 19, 0.85)';
    ctx.strokeText(pop.text, pop.x, y);
    ctx.fillStyle = pop.color;
    ctx.fillText(pop.text, pop.x, y);
    ctx.restore();
  }
}

function drawFinishedVeil(ctx: CanvasRenderingContext2D, l: BoardLayout): void {
  path(ctx, { x: 0, y: 0, w: l.extent, h: l.extent }, Math.round(l.extent / 26));
  ctx.fillStyle = 'rgba(8,12,20,0.42)';
  ctx.fill();
}
