import { CIRCLE, CLASSIC, SQUARE, colOf, rowOf } from '../engine/board';
import { SETUPS } from '../engine/setups';
import type { SetupInfo } from '../engine/setups';
import { themeOf } from './theme';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/**
 * 畫一張 7×7 的迷你開局縮圖（SVG）。
 * - 實心棋子：開局就固定在盤上的棋子（圓形或圓角方形）
 * - 虛線空心棋子：全盤空開局（例如 II 三人局）用來示意布子階段要放的棋子
 */
function miniBoardSvg(setup: SetupInfo): SVGSVGElement {
  const size = setup.config.size;
  const cell = 10;
  const gap = 2;
  const pad = 4;
  const pitch = cell + gap;
  const extent = pad * 2 + size * cell + (size - 1) * gap;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${extent} ${extent}`,
    class: 'mini-board',
    'aria-hidden': 'true',
  });

  svg.append(
    svgEl('rect', {
      x: 0,
      y: 0,
      width: extent,
      height: extent,
      rx: 6,
      fill: '#101725',
    }),
  );

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      svg.append(
        svgEl('rect', {
          x: pad + c * pitch,
          y: pad + r * pitch,
          width: cell,
          height: cell,
          rx: 2,
          fill: '#1e2a3e',
        }),
      );
    }
  }

  const drawPiece = (c: number, r: number, player: number, kind: number, dashed: boolean): void => {
    const cx = pad + c * pitch + cell / 2;
    const cy = pad + r * pitch + cell / 2;
    const color = themeOf(player).base;

    if (kind === SQUARE) {
      const half = dashed ? 3.2 : 3.4;
      svg.append(
        svgEl('rect', {
          x: cx - half,
          y: cy - half,
          width: half * 2,
          height: half * 2,
          rx: 1.4,
          fill: dashed ? 'none' : color,
          stroke: color,
          'stroke-width': dashed ? 1.25 : 0.6,
          ...(dashed ? { 'stroke-dasharray': '2 1.5' } : {}),
        }),
      );
    } else {
      svg.append(
        svgEl('circle', {
          cx,
          cy,
          r: dashed ? 3.4 : 3.7,
          fill: dashed ? 'none' : color,
          stroke: color,
          'stroke-width': dashed ? 1.25 : 0.6,
          ...(dashed ? { 'stroke-dasharray': '2 1.5' } : {}),
        }),
      );
    }
  };

  let fixedCount = 0;
  setup.config.startPositions.forEach((cells, player) => {
    cells.forEach((pos, i) => {
      fixedCount++;
      const kind = setup.config.startKinds?.[player]?.[i] ?? CLASSIC;
      drawPiece(colOf(size, pos), rowOf(size, pos), player, kind, false);
    });
  });

  // 全空開局（II 三人局）用對稱的虛線棋子示意「各自布 1 方 1 圓」
  if (fixedCount === 0 && setup.draftPerPlayer > 0) {
    const preview: Array<[number, number, number, number]> = [
      [1, 1, 0, SQUARE],
      [2, 2, 0, CIRCLE],
      [5, 1, 1, SQUARE],
      [4, 2, 1, CIRCLE],
      [3, 5, 2, SQUARE],
      [3, 4, 2, CIRCLE],
    ];
    for (const [c, r, p, k] of preview) {
      if (p < setup.playerCount) drawPiece(c, r, p, k, true);
    }
  }

  return svg;
}

/** 盤式卡片的精簡標題與副標 */
function cardCopy(setup: SetupInfo): { title: string; subtitle: string; badges: string[] } {
  switch (setup.id) {
    case '2p-ii':
      return { title: '1:1 雙人', subtitle: '各 2 方 2 圓', badges: ['布 2 ▢'] };
    case '3p-ii':
      return { title: '三人混戰', subtitle: '各 1 方 1 圓', badges: ['全布子', '⚡ 破牆 ×1'] };
    case '2p4':
      return { title: '雙人', subtitle: '各 4 枚', badges: ['布 2 枚'] };
    case '3p2':
      return { title: '三人', subtitle: '各 2 枚', badges: ['固定開局'] };
    case '4p2':
      return { title: '四人', subtitle: '各 2 枚', badges: ['固定開局'] };
    default:
      return { title: setup.label, subtitle: `${setup.playerCount} 人`, badges: [] };
  }
}

export interface SetupPickerHandle {
  update(selectedId: string, disabled: boolean): void;
}

/**
 * 把盤式選擇渲染成兩組可視化卡片：「牆壁圍棋 II」與「原版」。
 */
export function mountSetupCards(
  container: HTMLElement,
  initialId: string,
  onSelect: (setupId: string) => void,
): SetupPickerHandle {
  const buttons = new Map<string, HTMLButtonElement>();
  container.replaceChildren();

  const groups: Array<{ title: string; note: string; items: SetupInfo[]; sequel: boolean }> = [
    {
      title: '牆壁圍棋 II',
      note: '方形與圓形走法不同',
      items: SETUPS.filter((s) => s.isSequel),
      sequel: true,
    },
    {
      title: '原版',
      note: '每步 0–2 格 · 每人 20 牆',
      items: SETUPS.filter((s) => !s.isSequel),
      sequel: false,
    },
  ];

  for (const group of groups) {
    const section = document.createElement('div');
    section.className = `setup-group${group.sequel ? ' is-sequel' : ''}`;

    const head = document.createElement('div');
    head.className = 'setup-group-head';
    const heading = document.createElement('span');
    heading.className = 'setup-group-title';
    heading.textContent = group.title;
    const note = document.createElement('span');
    note.className = 'setup-group-note';
    note.textContent = group.note;
    head.append(heading, note);

    const grid = document.createElement('div');
    grid.className = `setup-grid cols-${group.items.length}`;

    for (const setup of group.items) {
      const copy = cardCopy(setup);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'setup-card';
      btn.dataset.setupId = setup.id;

      const thumb = miniBoardSvg(setup);

      const meta = document.createElement('div');
      meta.className = 'setup-meta';
      const title = document.createElement('div');
      title.className = 'setup-title';
      title.textContent = copy.title;
      const sub = document.createElement('div');
      sub.className = 'setup-sub';
      sub.textContent = copy.subtitle;
      meta.append(title, sub);

      if (copy.badges.length > 0) {
        const badgeRow = document.createElement('div');
        badgeRow.className = 'setup-badges';
        for (const text of copy.badges) {
          const b = document.createElement('span');
          b.className = text.includes('破牆') ? 'setup-badge accent' : 'setup-badge';
          b.textContent = text;
          badgeRow.append(b);
        }
        meta.append(badgeRow);
      }

      btn.append(thumb, meta);
      btn.addEventListener('click', () => onSelect(setup.id));
      buttons.set(setup.id, btn);
      grid.append(btn);
    }

    section.append(head, grid);
    container.append(section);
  }

  const update = (selectedId: string, disabled: boolean): void => {
    container.classList.toggle('disabled', disabled);
    for (const [id, btn] of buttons) {
      const active = id === selectedId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
      btn.disabled = disabled;
    }
  };

  update(initialId, false);
  return { update };
}
