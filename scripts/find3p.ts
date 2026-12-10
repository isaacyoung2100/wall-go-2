/**
 * 搜尋公平的三人開局。
 *
 * 方形棋盤無法做到精確的三回旋對稱，所以改成：把一組「種子棋對」繞盤心旋轉
 * 120 度與 240 度後四捨五入到格點，再用兩道實測指標挑選——
 *   1. 開局時三方的勢力範圍（Voronoi 面積）要盡量相等
 *   2. 同強度 AI 自我對局時，三個座位的平均得分不能系統性偏向某一方
 *
 * 用法：npx tsx scripts/find3p.ts
 */
import { applyMove, cellOf, createGame, score } from '../src/engine/index';
import { WALL_BUDGET } from '../src/engine/setups';
import type { GameConfig } from '../src/engine/index';
import { AI_PROFILES, chooseMove, estimate } from '../src/ai/index';

const S = 7;
const CENTER = (S - 1) / 2;

function rotate(cell: number, turns: number): number | null {
  const angle = (turns * 2 * Math.PI) / 3;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dc = (cell % S) - CENTER;
  const dr = ((cell / S) | 0) - CENTER;
  const c = Math.round(CENTER + dc * cos - dr * sin);
  const r = Math.round(CENTER + dc * sin + dr * cos);
  if (c < 0 || r < 0 || c >= S || r >= S) return null;
  return cellOf(S, c, r);
}

function layoutFrom(a: number, b: number): number[][] | null {
  const groups: number[][] = [[a, b]];
  for (const turns of [1, 2]) {
    const ra = rotate(a, turns);
    const rb = rotate(b, turns);
    if (ra === null || rb === null) return null;
    groups.push([ra, rb]);
  }
  const all = groups.flat();
  if (new Set(all).size !== 6) return null;
  return groups;
}

function configOf(startPositions: number[][]): GameConfig {
  // 三人盤沒有布子階段；牆數上限沿用正式設定，座位比較才跟實際對局一致
  return { size: S, playerCount: 3, maxSteps: 2, allowStay: true, startPositions, draftOrder: [], wallBudget: WALL_BUDGET };
}

function openingSpread(groups: number[][]): number {
  const state = createGame(configOf(groups));
  const buf = [0, 0, 0];
  estimate(state, buf);
  return Math.max(...buf) - Math.min(...buf);
}

/** 棋子離盤心的平均距離，太靠邊或全擠在中間的佈局都不好玩 */
function spreadRadius(groups: number[][]): number {
  const all = groups.flat();
  const d = all.map((c) => Math.hypot((c % S) - CENTER, ((c / S) | 0) - CENTER));
  return d.reduce((x, y) => x + y, 0) / d.length;
}

function selfPlay(groups: number[][], seeds: number[]): { avg: number[]; spread: number; neutral: number } {
  const totals = [0, 0, 0];
  let neutral = 0;
  for (const seed of seeds) {
    const state = createGame(configOf(groups));
    let s = seed >>> 0;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0x100000000);
    while (!state.finished) {
      const r = chooseMove(state, { profile: AI_PROFILES.normal, random: rnd });
      if (!r) break;
      applyMove(state, r.move);
    }
    const sc = score(state);
    sc.scores.forEach((v, i) => (totals[i] += v));
    neutral += sc.neutral;
  }
  const avg = totals.map((t) => t / seeds.length);
  return { avg, spread: Math.max(...avg) - Math.min(...avg), neutral: neutral / seeds.length };
}

// --- 第一階段：幾何篩選 -------------------------------------------------
const candidates: Array<{ groups: number[][]; spread: number; radius: number }> = [];
for (let a = 0; a < S * S; a++) {
  for (let b = a + 1; b < S * S; b++) {
    const groups = layoutFrom(a, b);
    if (!groups) continue;
    const spread = openingSpread(groups);
    const radius = spreadRadius(groups);
    if (spread > 1) continue;
    if (radius < 1.6 || radius > 2.9) continue;
    candidates.push({ groups, spread, radius });
  }
}
candidates.sort((x, y) => x.spread - y.spread || Math.abs(y.radius - 2.3) - Math.abs(x.radius - 2.3));
console.log(`幾何上可用的佈局：${candidates.length} 組，進入實測的前 12 組：\n`);

// --- 第二階段：AI 自我對局實測 ------------------------------------------
const seeds = [101, 202, 303, 404, 505, 606];
const show = (cells: number[]) => cells.map((c) => `(${c % S},${(c / S) | 0})`).join('');

const ranked = candidates.slice(0, 12).map((c) => ({ ...c, play: selfPlay(c.groups, seeds) }));
ranked.sort((x, y) => x.play.spread - y.play.spread);

for (const r of ranked) {
  console.log(
    `開局差 ${r.spread}  半徑 ${r.radius.toFixed(2)}  座位均分 ${r.play.avg.map((v) => v.toFixed(1)).join('/')}` +
      `  偏差 ${r.play.spread.toFixed(2)}  中立 ${r.play.neutral.toFixed(1)}   ${r.groups.map(show).join(' | ')}`,
  );
}
