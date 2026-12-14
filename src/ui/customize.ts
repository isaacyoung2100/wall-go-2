export type ThemeId = 'royal' | 'wood' | 'sakura' | 'neon';
export type SkinId = 'crown' | 'gem' | 'wood' | 'neon';

export interface BoardPalette {
  boardBgTop: string;
  boardBgBottom: string;
  boardWell: string;
  boardBorder: string;
  boardPeg: string;
  coordText: string;
  cellTop: string;
  cellBottom: string;
  cellBorder: string;
  wallFallback: string;
  reach: string;
  lockedAlpha: number;
}

export interface ThemeDef {
  id: ThemeId;
  name: string;
  tagline: string;
  swatches: [string, string, string];
  board: BoardPalette;
}

export interface SkinDef {
  id: SkinId;
  name: string;
  tagline: string;
}

export interface Customization {
  theme: ThemeId;
  skin: SkinId;
  avatar: string;
}

export const AVATARS = ['👑', '🦊', '🐉', '🐱', '🤖', '🦉', '🐻', '⚡'] as const;

export const THEMES: ThemeDef[] = [
  {
    id: 'sakura',
    name: '和風櫻木',
    tagline: '明亮和紙與櫻粉',
    swatches: ['#f7f1e8', '#eadfd0', '#ec4899'],
    board: {
      boardBgTop: '#efe4d4',
      boardBgBottom: '#e2d2be',
      boardWell: '#d5c1a9',
      boardBorder: 'rgba(136, 92, 62, 0.25)',
      boardPeg: 'rgba(120, 80, 56, 0.26)',
      coordText: 'rgba(92, 62, 48, 0.62)',
      cellTop: '#fbf7f1',
      cellBottom: '#f2e8da',
      cellBorder: 'rgba(120, 80, 56, 0.14)',
      wallFallback: '#475569',
      reach: 'rgba(15, 23, 42, 0.08)',
      lockedAlpha: 0.5,
    },
  },
  {
    id: 'royal',
    name: '皇室競技場',
    tagline: '金邊翠綠戰場',
    swatches: ['#0c1c2c', '#18384a', '#f5b82e'],
    board: {
      boardBgTop: '#142b3d',
      boardBgBottom: '#0b1926',
      boardWell: '#08131d',
      boardBorder: 'rgba(245, 184, 46, 0.32)',
      boardPeg: 'rgba(245, 184, 46, 0.24)',
      coordText: 'rgba(226, 208, 160, 0.56)',
      cellTop: '#1c3a4f',
      cellBottom: '#152c3e',
      cellBorder: 'rgba(245, 184, 46, 0.09)',
      wallFallback: '#fef3c7',
      reach: 'rgba(255, 255, 255, 0.14)',
      lockedAlpha: 0.42,
    },
  },
  {
    id: 'wood',
    name: '經典木質桌遊',
    tagline: '胡桃木與黃銅質感',
    swatches: ['#2b1b12', '#472d1f', '#eab308'],
    board: {
      boardBgTop: '#3c2519',
      boardBgBottom: '#26170f',
      boardWell: '#1c100a',
      boardBorder: 'rgba(234, 179, 8, 0.28)',
      boardPeg: 'rgba(245, 196, 120, 0.26)',
      coordText: 'rgba(240, 210, 170, 0.54)',
      cellTop: '#563928',
      cellBottom: '#442c1e',
      cellBorder: 'rgba(255, 224, 178, 0.08)',
      wallFallback: '#fde68a',
      reach: 'rgba(255, 238, 200, 0.15)',
      lockedAlpha: 0.36,
    },
  },
  {
    id: 'neon',
    name: '電競霓虹',
    tagline: '深邃黑曜石夜光',
    swatches: ['#090d16', '#162033', '#38bdf8'],
    board: {
      boardBgTop: '#131c2e',
      boardBgBottom: '#0a0f1b',
      boardWell: '#070b14',
      boardBorder: 'rgba(56, 189, 248, 0.24)',
      boardPeg: 'rgba(148, 163, 184, 0.22)',
      coordText: 'rgba(148, 163, 184, 0.52)',
      cellTop: '#1f2b40',
      cellBottom: '#182234',
      cellBorder: 'rgba(255, 255, 255, 0.06)',
      wallFallback: '#f1f5f9',
      reach: 'rgba(255, 255, 255, 0.13)',
      lockedAlpha: 0.38,
    },
  },
];

export const SKINS: SkinDef[] = [
  { id: 'crown', name: '皇冠金框', tagline: '尊爵金邊配寶石紋章' },
  { id: 'gem', name: '晶透寶石', tagline: '飽滿立體純色刻紋' },
  { id: 'wood', name: '原木棋石', tagline: '溫潤木紋與深色鑲嵌' },
  { id: 'neon', name: '賽博光環', tagline: '黑曜核心與霓虹邊框' },
];

const STORAGE_KEY = 'wallgo.customize.v1';
const DEFAULTS: Customization = { theme: 'sakura', skin: 'crown', avatar: '👑' };

export function loadCustomization(): Customization {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw) as Partial<Customization>;
    const theme = THEMES.some((t) => t.id === parsed.theme) ? (parsed.theme as ThemeId) : DEFAULTS.theme;
    const skin = SKINS.some((s) => s.id === parsed.skin) ? (parsed.skin as SkinId) : DEFAULTS.skin;
    const avatar = AVATARS.includes(parsed.avatar as (typeof AVATARS)[number])
      ? (parsed.avatar as string)
      : DEFAULTS.avatar;
    return { theme, skin, avatar };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveCustomization(patch: Partial<Customization>): Customization {
  const next: Customization = { ...loadCustomization(), ...patch };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    /* ignore storage errors */
  }
  return next;
}

export function themeDefOf(id: ThemeId): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

export function boardPaletteOf(id: ThemeId): BoardPalette {
  return themeDefOf(id).board;
}

export function applyThemeToDom(themeId: ThemeId): void {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = themeId;
  }
}
