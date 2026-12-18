// 「造型」面板（棋盤主題、棋子造型、頭像）與靜音按鈕的畫面。
// 狀態由 Controller 保管；這裡只負責畫出來，使用者選了什麼就透過 onPick 回報。
import * as sound from './sound';
import { AVATARS, SKINS, THEMES, themeDefOf } from './customize';
import type { Customization } from './customize';
import type { Elements } from './elements';

type PanelElements = Pick<Elements, 'profileAvatar' | 'profileName' | 'profileTheme' | 'themeGrid' | 'skinGrid' | 'avatarGrid'>;

export function renderMuteButton(btn: HTMLButtonElement): void {
  const m = sound.isMuted();
  btn.textContent = m ? '🔇' : '🔊';
  btn.classList.toggle('muted', m);
  btn.setAttribute('aria-pressed', String(m));
  btn.title = m ? '目前靜音（點擊開啟音效）' : '音效已開啟（點擊靜音）';
}

function choiceText(name: string, tagline: string): HTMLSpanElement {
  const txt = document.createElement('span');
  txt.className = 'custom-choice-text';
  const b = document.createElement('b');
  b.textContent = name;
  const sm = document.createElement('small');
  sm.textContent = tagline;
  txt.append(b, sm);
  return txt;
}

export function renderCustomizePanel(
  el: PanelElements,
  custom: Customization,
  playerName: string,
  onPick: (patch: Partial<Customization>) => void,
): void {
  const tDef = themeDefOf(custom.theme);
  const sDef = SKINS.find((s) => s.id === custom.skin) ?? SKINS[0];
  el.profileAvatar.textContent = custom.avatar;
  el.profileName.textContent = playerName;
  el.profileTheme.textContent = `${tDef.name} · ${sDef.name}`;

  el.themeGrid.replaceChildren(
    ...THEMES.map((t) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `custom-choice${t.id === custom.theme ? ' active' : ''}`;
      const sw = document.createElement('span');
      sw.className = 'theme-swatches';
      for (const c of t.swatches) {
        const swatch = document.createElement('span');
        swatch.style.background = c;
        sw.append(swatch);
      }
      btn.append(sw, choiceText(t.name, t.tagline));
      btn.addEventListener('click', () => onPick({ theme: t.id }));
      return btn;
    }),
  );

  el.skinGrid.replaceChildren(
    ...SKINS.map((s) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `custom-choice${s.id === custom.skin ? ' active' : ''}`;
      btn.append(choiceText(s.name, s.tagline));
      btn.addEventListener('click', () => onPick({ skin: s.id }));
      return btn;
    }),
  );

  el.avatarGrid.replaceChildren(
    ...AVATARS.map((av) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `avatar-btn${av === custom.avatar ? ' active' : ''}`;
      btn.textContent = av;
      btn.addEventListener('click', () => onPick({ avatar: av }));
      return btn;
    }),
  );
}
