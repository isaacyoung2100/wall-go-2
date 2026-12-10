export interface PlayerTheme {
  name: string;
  base: string;
  soft: string;
  faint: string;
  ink: string;
}

export const PLAYER_THEMES: PlayerTheme[] = [
  { name: '青', base: '#38bdf8', soft: 'rgba(56,189,248,0.30)', faint: 'rgba(56,189,248,0.11)', ink: '#07293a' },
  { name: '橙', base: '#fb923c', soft: 'rgba(251,146,60,0.30)', faint: 'rgba(251,146,60,0.11)', ink: '#3a1d04' },
  { name: '綠', base: '#4ade80', soft: 'rgba(74,222,128,0.30)', faint: 'rgba(74,222,128,0.11)', ink: '#06301a' },
  { name: '紫', base: '#c084fc', soft: 'rgba(192,132,252,0.30)', faint: 'rgba(192,132,252,0.11)', ink: '#2a0b43' },
];

export const COLORS = {
  boardBg: '#141b2b',
  cell: '#1f2a3d',

  cellLine: 'rgba(255,255,255,0.05)',
  wall: '#f1f5f9',
  /** 彩色牆中間那條白芯，確保任何底色上都看得出有牆 */
  wallCore: 'rgba(255,255,255,0.80)',
  wallShadow: 'rgba(0,0,0,0.45)',


  reach: 'rgba(255,255,255,0.14)',
  reachRing: 'rgba(255,255,255,0.30)',
  lockedLine: 'rgba(255,255,255,0.14)',
  text: '#e2e8f0',
  dim: '#8c9bb3',
} as const;

export function themeOf(player: number): PlayerTheme {
  return PLAYER_THEMES[player % PLAYER_THEMES.length];
}
