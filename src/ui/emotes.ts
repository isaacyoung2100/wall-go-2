export interface EmoteDef {
  id: string;
  emoji: string;
  label: string;
}

export const EMOTES: EmoteDef[] = [
  { id: 'laugh', emoji: '😂', label: '哈哈哈' },
  { id: 'shock', emoji: '😱', label: '慘了！' },
  { id: 'think', emoji: '🤔', label: '讓我想想' },
  { id: 'cool', emoji: '😎', label: '穩了' },
  { id: 'clap', emoji: '👏', label: '好棋！' },
  { id: 'fire', emoji: '🔥', label: '神操作' },
  { id: 'cry', emoji: '😭', label: '放過我' },
  { id: 'zap', emoji: '⚡', label: '破你牆！' },
];

export function emoteById(id: string): EmoteDef | null {
  return EMOTES.find((e) => e.id === id) ?? null;
}

export type AiReactionEvent =
  | 'humanBreak'
  | 'humanBigSeal'
  | 'aiBigSeal'
  | 'aiWin'
  | 'humanEmote';

const POOLS: Record<AiReactionEvent, string[]> = {
  humanBreak: ['shock', 'cry', 'zap'],
  humanBigSeal: ['clap', 'shock', 'cry'],
  aiBigSeal: ['cool', 'laugh', 'fire'],
  aiWin: ['laugh', 'cool', 'clap'],
  humanEmote: ['laugh', 'cool', 'clap', 'think'],
};

/** 本機跟電腦下時，電腦依戰況偶爾噴一張互動貼圖 */
export function pickAiReaction(event: AiReactionEvent, random = Math.random): string | null {
  if (event === 'humanEmote' && random() > 0.72) return null;
  const pool = POOLS[event];
  return pool[Math.floor(random() * pool.length)] ?? null;
}
