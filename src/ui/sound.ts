/**
 * 純 Web Audio API 合成的遊戲音效（零外部音檔相依）。
 * 所有呼叫皆以 try/catch 保護，瀏覽器尚未解鎖音訊或靜音時靜默略過。
 */

const MUTE_KEY = 'wallgo.muted';

let muted = (() => {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
})();

let sharedCtx: AudioContext | null = null;

function audioCtx(): AudioContext | null {
  if (muted || typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx || sharedCtx.state === 'closed') {
    sharedCtx = new Ctor();
  }
  if (sharedCtx.state === 'suspended') {
    void sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function tone(
  freq: number,
  duration: number,
  opts: { type?: OscillatorType; gain?: number; delay?: number; endFreq?: number } = {},
): void {
  try {
    const ctx = audioCtx();
    if (!ctx) return;
    const t0 = ctx.currentTime + (opts.delay ?? 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = opts.type ?? 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (opts.endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.endFreq), t0 + duration);
    }
    const peak = opts.gain ?? 0.12;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + 0.014);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  } catch {
    /* 音訊未就緒時靜默略過 */
  }
}

export function isMuted(): boolean {
  return muted;
}

export function setMuted(next: boolean): void {
  muted = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(MUTE_KEY, next ? '1' : '0');
    }
  } catch {
    /* ignore storage errors */
  }
}

export function toggleMute(): boolean {
  setMuted(!muted);
  return muted;
}

/** 放子或落子清脆石子聲 */
export function playPlace(): void {
  tone(360, 0.09, { type: 'triangle', gain: 0.14, endFreq: 210 });
  tone(640, 0.06, { type: 'sine', gain: 0.07, delay: 0.015, endFreq: 420 });
}

/** 蓋牆沉穩木塊卡榫聲 */
export function playWall(): void {
  tone(220, 0.11, { type: 'triangle', gain: 0.15, endFreq: 130 });
  tone(480, 0.07, { type: 'sine', gain: 0.06, delay: 0.02, endFreq: 320 });
}

/** 破牆清脆爆裂衝擊聲 */
export function playBreak(): void {
  tone(520, 0.16, { type: 'sawtooth', gain: 0.12, endFreq: 95 });
  tone(170, 0.2, { type: 'square', gain: 0.11, delay: 0.02, endFreq: 55 });
  tone(860, 0.11, { type: 'triangle', gain: 0.08, delay: 0.05, endFreq: 280 });
}

/** 圈到新封閉領地時的升調叮咚 */
export function playSeal(cells: number): void {
  const base = cells >= 6 ? 659.25 : 523.25;
  tone(base, 0.14, { type: 'sine', gain: 0.11 });
  tone(base * 1.25, 0.18, { type: 'sine', gain: 0.12, delay: 0.07 });
}

/** 發送／收到表情貼圖的俏皮音效 */
export function playEmote(emoteId: string): void {
  switch (emoteId) {
    case 'laugh':
      tone(540, 0.07, { type: 'triangle', gain: 0.1 });
      tone(660, 0.07, { type: 'triangle', gain: 0.1, delay: 0.07 });
      tone(780, 0.09, { type: 'triangle', gain: 0.11, delay: 0.14 });
      break;
    case 'shock':
      tone(420, 0.18, { type: 'sine', gain: 0.11, endFreq: 860 });
      break;
    case 'cry':
      tone(520, 0.2, { type: 'sine', gain: 0.1, endFreq: 310 });
      break;
    case 'zap':
    case 'fire':
      tone(620, 0.11, { type: 'sawtooth', gain: 0.09, endFreq: 980 });
      break;
    default:
      tone(587.33, 0.08, { type: 'triangle', gain: 0.1 });
      tone(783.99, 0.12, { type: 'sine', gain: 0.1, delay: 0.06 });
      break;
  }
}

/** 對局結束勝利號角 */
export function playVictory(): void {
  const notes = [523.25, 659.25, 783.99, 1046.5];
  notes.forEach((f, idx) => {
    tone(f, 0.24, { type: 'triangle', gain: 0.13, delay: idx * 0.09 });
  });
}

/** 配對成功雙音提示 */
export function playMatchChime(): void {
  tone(587.33, 0.22, { type: 'sine', gain: 0.14 });
  tone(880, 0.26, { type: 'sine', gain: 0.15, delay: 0.12 });
}
