// 不依賴棋局狀態的小型 DOM 元件與文字。
import { CIRCLE, SQUARE } from '../engine';
import { AI_PROFILES } from '../ai';
import type { Difficulty } from '../ai';
import { themeOf } from './theme';

export function guidePill(shape: 'square' | 'circle', title: string, desc: string): HTMLElement {
  const pill = document.createElement('div');
  pill.className = 'guide-pill';
  const icon = document.createElement('span');
  icon.className = `token-icon ${shape}`;
  const text = document.createElement('span');
  const bold = document.createElement('b');
  bold.textContent = title;
  text.append(bold, document.createTextNode(` ${desc}`));
  pill.append(icon, text);
  return pill;
}

export function makeTokenIcon(player: number, kind: number, dashed: boolean, nextUp = false): HTMLSpanElement {
  const el = document.createElement('span');
  const shape = kind === SQUARE ? 'square' : 'circle';
  el.className = `token-icon ${shape}${dashed ? ' dashed' : ''}${nextUp ? ' next-up' : ''}`;
  el.style.setProperty('--token-color', themeOf(player).base);
  el.title = `${dashed ? '待布子：' : '盤上：'}${kindName(kind)}`;
  return el;
}

export function dot(color: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = 'dot';
  el.style.background = color;
  return el;
}

export function seatBadge(kind: string, difficulty?: Difficulty): string {
  if (kind === 'ai') return `電腦·${AI_PROFILES[difficulty ?? 'normal'].label}`;
  if (kind === 'remote') return '線上';
  if (kind === 'open') return '空位';
  return '';
}

export function kindName(kind: number | undefined): string {
  if (kind === SQUARE) return '方形棋子';
  if (kind === CIRCLE) return '圓形棋子';
  return '棋子';
}
