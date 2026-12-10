import type { GameState, Move, PlayerId } from '../engine/types';
import { applyMove, legalMoves, undoMove } from '../engine/game';
import { evaluate } from './evaluate';

export type Difficulty = 'easy' | 'normal' | 'hard';

export interface AiProfile {
  id: Difficulty;
  label: string;
  depth: number;
  /** 每層只保留評分最高的前幾個候選，用來把分支因子壓下來 */
  beam: number;
  /** 毫秒預算，超過就用目前算到的最佳解 */
  budgetMs: number;
  /** 隨機性：0 為完全照分數選，越大越容易選到次佳解 */
  noise: number;
}

/**
 * 難度設定。
 *
 * hard 的深度刻意停在偶數層。實測 depth 5（奇數）對上 depth 4 是 1 勝 5 敗：
 * 奇數層的葉節點剛好落在「我剛蓋完牆、對手還沒回應」的盤面上，領地估算會
 * 系統性地高估自己，搜得更深反而選出更差的棋。加寬 beam（12 → 20）則沒有
 * 明顯差別，所以維持現狀。量測腳本見 scripts/tune.ts。
 */
export const AI_PROFILES: Record<Difficulty, AiProfile> = {
  easy: { id: 'easy', label: '簡單', depth: 1, beam: 999, budgetMs: 200, noise: 3 },
  normal: { id: 'normal', label: '普通', depth: 2, beam: 16, budgetMs: 900, noise: 1 },
  // 實測每步平均 ~300ms、最久 ~730ms（評估函式要同時算勢力範圍與已封領地）；
  // 預算只是遇到病態盤面時的保險絲
  hard: { id: 'hard', label: '困難', depth: 4, beam: 12, budgetMs: 1200, noise: 0 },
};

export interface SearchResult {
  move: Move;
  value: number;
  nodes: number;
  depthReached: number;
  elapsedMs: number;
}

export interface SearchOptions {
  profile?: AiProfile;
  /** 0..1 的隨機源，預設 Math.random */
  random?: () => number;
  now?: () => number;
}

interface Ctx {
  root: PlayerId;
  buf: number[];
  deadline: number;
  nodes: number;
  aborted: boolean;
  now: () => number;
  beam: number;
}

/** 把候選回合用一層淺層評估排序，必要時只留前 beam 個 */
function orderedMoves(state: GameState, ctx: Ctx, limit: number): Move[] {
  const moves = legalMoves(state);
  if (moves.length <= 1) return moves;
  const scored = moves.map((move) => {
    const undo = applyMove(state, move);
    const value = evaluate(state, ctx.root, ctx.buf);
    undoMove(state, undo);
    return { move, value };
  });
  const maximizing = state.current === ctx.root;
  scored.sort((a, b) => (maximizing ? b.value - a.value : a.value - b.value));
  return scored.slice(0, limit).map((s) => s.move);
}

/**
 * 偏執式 alpha-beta：假設所有對手都以壓低 root 的分數為目標。
 * 兩人對局時這就是標準的 minimax；多人對局時是常見且堪用的簡化。
 */
function search(state: GameState, depth: number, alpha: number, beta: number, ctx: Ctx): number {
  ctx.nodes++;
  if (state.finished || depth <= 0) return evaluate(state, ctx.root, ctx.buf);
  if ((ctx.nodes & 63) === 0 && ctx.now() > ctx.deadline) {
    ctx.aborted = true;
    return evaluate(state, ctx.root, ctx.buf);
  }

  const moves = orderedMoves(state, ctx, ctx.beam);
  if (moves.length === 0) return evaluate(state, ctx.root, ctx.buf);

  const maximizing = state.current === ctx.root;
  let best = maximizing ? -Infinity : Infinity;
  let a = alpha;
  let b = beta;

  for (const move of moves) {
    const undo = applyMove(state, move);
    const value = search(state, depth - 1, a, b, ctx);
    undoMove(state, undo);
    if (maximizing) {
      if (value > best) best = value;
      if (best > a) a = best;
    } else {
      if (value < best) best = value;
      if (best < b) b = best;
    }
    if (a >= b) break;
    if (ctx.aborted) break;
  }
  return best;
}

export function chooseMove(state: GameState, options: SearchOptions = {}): SearchResult | null {
  const profile = options.profile ?? AI_PROFILES.normal;
  const random = options.random ?? Math.random;
  const now = options.now ?? (() => Date.now());
  const started = now();

  const rootMoves = legalMoves(state);
  if (rootMoves.length === 0) return null;

  const ctx: Ctx = {
    root: state.current,
    buf: new Array<number>(state.config.playerCount).fill(0),
    deadline: started + profile.budgetMs,
    nodes: 0,
    aborted: false,
    now,
    beam: profile.beam,
  };

  // 先用淺層評估排序，再逐層加深；每層都保留完整結果，超時就沿用上一層的答案。
  let candidates = orderedMoves(state, ctx, Math.max(profile.beam, 24));
  let bestMove = candidates[0];
  let bestValue = Number.NaN;
  let depthReached = 0;

  for (let depth = 1; depth <= profile.depth; depth++) {
    const scored: Array<{ move: Move; value: number }> = [];
    let alpha = -Infinity;
    for (const move of candidates) {
      const undo = applyMove(state, move);
      const value = search(state, depth - 1, alpha, Infinity, ctx);
      undoMove(state, undo);
      scored.push({ move, value });
      if (value > alpha) alpha = value;
      if (ctx.aborted) break;
    }
    if (scored.length === 0) break;
    scored.sort((x, y) => y.value - x.value);

    // 超時且這一層只算了一部分，就不採用（避免被半套結果誤導）
    if (ctx.aborted && scored.length < candidates.length && depth > 1) break;

    depthReached = depth;
    bestValue = scored[0].value;
    const pool = scored.filter((s) => s.value >= bestValue - profile.noise);
    bestMove = pool[Math.floor(random() * pool.length)].move;
    candidates = scored.map((s) => s.move);
    if (ctx.aborted) break;
    if (Math.abs(bestValue) > 500) break; // 勝負已定，不必再往下算
  }

  return {
    move: bestMove,
    value: Number.isNaN(bestValue) ? 0 : bestValue,
    nodes: ctx.nodes,
    depthReached,
    elapsedMs: now() - started,
  };
}
