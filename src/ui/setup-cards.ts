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
 * - 實心棋子：開局就固定在盤上的棋子
 * - 虛線棋子：布子階段由玩家自行放上的代表位置示意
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
      rx: 7,
      fill: '#0b101c',
      stroke: 'rgba(255,255,255,0.07)',
      'stroke-width': 1,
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
          rx: 2.2,
          fill: '#1b2639',
        }),
      );
    }
  }

  const drawPiece = (c: number, r: number, player: number, kind: number, dashed: boolean): void => {
    const cx = pad + c * pitch + cell / 2;
    const cy = pad + r * pitch + cell / 2;
    const color = themeOf(player).base;

    if (kind === SQUARE) {
      const half = dashed ? 3.2 : 3.5;
      svg.append(
        svgEl('rect', {
          x: cx - half,
          y: cy - half,
          width: half * 2,
          height: half * 2,
          rx: 1.3,
          fill: dashed ? 'rgba(255,255,255,0.03)' : color,
          stroke: color,
          'stroke-width': dashed ? 1.35 : 0.6,
          ...(dashed ? { 'stroke-dasharray': '2 1.4' } : {}),
        }),
      );
    } else {
      svg.append(
        svgEl('circle', {
          cx,
          cy,
          r: dashed ? 3.4 : 3.7,
          fill: dashed ? 'rgba(255,255,255,0.03)' : color,
          stroke: color,
          'stroke-width': dashed ? 1.35 : 0.6,
          ...(dashed ? { 'stroke-dasharray': '2 1.4' } : {}),
        }),
      );
    }
  };

  setup.config.startPositions.forEach((cells, player) => {
    cells.forEach((pos, i) => {
      const kind = setup.config.startKinds?.[player]?.[i] ?? CLASSIC;
      drawPiece(colOf(size, pos), rowOf(size, pos), player, kind, false);
    });
  });

  // 用虛線框在代表位置畫出「布子階段要自己放上去的棋子」，讓人一眼看懂每種棋子都有
  if (setup.id === '2p-ii') {
    drawPiece(2, 3, 0, SQUARE, true);
    drawPiece(4, 3, 0, SQUARE, true);
    drawPiece(3, 2, 1, SQUARE, true);
    drawPiece(3, 4, 1, SQUARE, true);
  } else if (setup.id === '3p-ii') {
    drawPiece(1, 1, 0, SQUARE, true);
    drawPiece(2, 2, 0, CIRCLE, true);
    drawPiece(5, 1, 1, SQUARE, true);
    drawPiece(4, 2, 1, CIRCLE, true);
    drawPiece(3, 5, 2, SQUARE, true);
    drawPiece(3, 4, 2, CIRCLE, true);
  } else if (setup.id === '2p4') {
    drawPiece(1, 2, 0, CLASSIC, true);
    drawPiece(5, 4, 0, CLASSIC, true);
    drawPiece(4, 1, 1, CLASSIC, true);
    drawPiece(2, 5, 1, CLASSIC, true);
  }

  return svg;
}

function cardCopy(setup: SetupInfo): { title: string; subtitle: string; badges: string[] } {
  switch (setup.id) {
    case '2p-ii':
      return { title: '1:1 雙人', subtitle: '2 圓固定＋布 2 方', badges: ['▢×2 ●×2'] };
    case '3p-ii':
      return { title: '三人混戰', subtitle: '全布子 · 各 1 方 1 圓', badges: ['⚡ 破牆 ×1'] };
    case '2p4':
      return { title: '雙人', subtitle: '2 固定＋布 2 枚', badges: [] };
    case '3p2':
      return { title: '三人', subtitle: '固定各 2 枚', badges: [] };
    case '4p2':
      return { title: '四人', subtitle: '固定各 2 枚', badges: [] };
    default:
      return { title: setup.label, subtitle: `${setup.playerCount} 人`, badges: [] };
  }
}

export interface SetupPickerHandle {
  update(selectedId: string, disabled: boolean): void;
  /** 進設定頁時呼叫：選中的盤式若在收起來的那組裡，就把那組打開 */
  reveal(selectedId: string): void;
}

export function mountSetupCards(
  container: HTMLElement,
  initialId: string,
  onSelect: (setupId: string) => void,
): SetupPickerHandle {
  const buttons = new Map<string, HTMLButtonElement>();
  container.replaceChildren();

  const groups: Array<{
    title: string;
    note: string;
    items: SetupInfo[];
    sequel: boolean;
    /** 預設收起來：現在預設玩的是 II，一代三張卡攤開會把座位與難度擠到看不見 */
    foldable: boolean;
  }> = [
    {
      title: '牆壁圍棋 II',
      note: '方形與圓形走法不同',
      items: SETUPS.filter((s) => s.isSequel),
      sequel: true,
      foldable: false,
    },
    {
      title: '牆壁圍棋 1',
      note: '0–2 格 · 限 20 牆',
      items: SETUPS.filter((s) => !s.isSequel),
      sequel: false,
      foldable: true,
    },
  ];

  /** 可收折的那組：記住 section，選到它裡面的盤式時要自己打開 */
  const foldables: Array<{ section: HTMLElement; head: HTMLElement; ids: Set<string> }> = [];

  for (const group of groups) {
    const section = document.createElement('div');
    section.className = `setup-group${group.sequel ? ' is-sequel' : ''}`;

    const head = document.createElement(group.foldable ? 'button' : 'div');
    head.className = 'setup-group-head';
    const heading = document.createElement('span');
    heading.className = 'setup-group-title';
    heading.textContent = group.title;
    const note = document.createElement('span');
    note.className = 'setup-group-note';
    note.textContent = group.note;
    head.append(heading, note);

    if (head instanceof HTMLButtonElement) {
      head.type = 'button';
      const caret = document.createElement('span');
      caret.className = 'setup-group-caret';
      caret.setAttribute('aria-hidden', 'true');
      head.append(caret);
      section.classList.add('folded');
      head.setAttribute('aria-expanded', 'false');
      head.addEventListener('click', () => {
        const folded = section.classList.toggle('folded');
        head.setAttribute('aria-expanded', String(!folded));
      });
      foldables.push({ section, head, ids: new Set(group.items.map((item) => item.id)) });
    }

    const grid = document.createElement('div');
    // 兩組一律兩欄，卡片與盤面縮圖就都是同一個尺寸。
    // 原版有三種，最後一張自己佔一列——縮圖要看得懂才有做卡片的意義，
    // 為了排整齊把它縮小反而本末倒置。
    grid.className = 'setup-grid';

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

  const reveal = (selectedId: string): void => {
    for (const fold of foldables) {
      if (!fold.ids.has(selectedId)) continue;
      fold.section.classList.remove('folded');
      fold.head.setAttribute('aria-expanded', 'true');
    }
  };

  let lastSelected: string | null = null;
  const update = (selectedId: string, disabled: boolean): void => {
    container.classList.toggle('disabled', disabled);
    // 選到收起來那組裡的盤式時自動展開，不然選了什麼完全看不見。
    // 只在選擇真的換過時才展開——否則使用者手動收起來會馬上被彈回去。
    if (selectedId !== lastSelected) {
      reveal(selectedId);
      lastSelected = selectedId;
    }
    for (const [id, btn] of buttons) {
      const active = id === selectedId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
      btn.disabled = disabled;
    }
  };

  update(initialId, false);
  return { update, reveal };
}
