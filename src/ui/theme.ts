export interface PlayerTheme {
  name: string;
  light: string;
  base: string;
  deep: string;
  soft: string;
  faint: string;
  glow: string;
  ink: string;
}

export const PLAYER_THEMES: PlayerTheme[] = [
  {
    name: '青',
    light: '#bae6fd',
    base: '#38bdf8',
    deep: '#0369a1',
    soft: 'rgba(56,189,248,0.26)',
    faint: 'rgba(56,189,248,0.10)',
    glow: 'rgba(56,189,248,0.50)',
    ink: '#062232',
  },
  {
    name: '橙',
    light: '#fed7aa',
    base: '#fb923c',
    deep: '#c2410c',
    soft: 'rgba(251,146,60,0.26)',
    faint: 'rgba(251,146,60,0.10)',
    glow: 'rgba(251,146,60,0.50)',
    ink: '#351703',
  },
  {
    name: '綠',
    light: '#bbf7d0',
    base: '#4ade80',
    deep: '#15803d',
    soft: 'rgba(74,222,128,0.26)',
    faint: 'rgba(74,222,128,0.10)',
    glow: 'rgba(74,222,128,0.50)',
    ink: '#052b16',
  },
  {
    name: '紫',
    light: '#e9d5ff',
    base: '#c084fc',
    deep: '#7e22ce',
    soft: 'rgba(192,132,252,0.26)',
    faint: 'rgba(192,132,252,0.10)',
    glow: 'rgba(192,132,252,0.50)',
    ink: '#26083d',
  },
];

export const COLORS = {
  boardBgTop: '#131c2e',
  boardBgBottom: '#0c121f',
  boardWell: '#090e18',
  boardPeg: 'rgba(148,163,184,0.20)',
  coordText: 'rgba(148,163,184,0.48)',
  cellTop: '#1f2b40',
  cellBottom: '#182234',
  cellBorder: 'rgba(255,255,255,0.055)',
  wall: '#f1f5f9',
  /** 彩色牆中間那條白芯，確保任何底色上都看得出有牆 */
  wallCore: 'rgba(255,255,255,0.88)',
  wallShadow: 'rgba(0,0,0,0.55)',
  reach: 'rgba(255,255,255,0.13)',
  reachRing: 'rgba(255,255,255,0.34)',
  lockedLine: 'rgba(255,255,255,0.22)',
  text: '#e2e8f0',
  dim: '#8c9bb3',
} as const;

export function themeOf(player: number): PlayerTheme {
  return PLAYER_THEMES[player % PLAYER_THEMES.length];
}
