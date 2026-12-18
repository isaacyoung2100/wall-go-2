// 快速配對成功時提醒玩家：分頁在背景就讓標題閃爍，並在有權限時發系統通知。
export class MatchAlert {
  private readonly baseTitle = document.title;
  private blinkTimer: number | null = null;

  notify(): void {
    if (!document.hidden) return;
    this.startBlink();
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        const n = new Notification('圍牆棋配對成功！', {
          body: '對手已就緒，點此立刻進入對戰',
          tag: 'wallgo-match',
        });
        n.onclick = () => {
          window.focus();
          n.close();
        };
      } catch {
        /* 部份手機瀏覽器不允許直接 new Notification，改依賴音效與分頁標題閃爍 */
      }
    }
  }

  stop(): void {
    if (this.blinkTimer !== null) {
      window.clearInterval(this.blinkTimer);
      this.blinkTimer = null;
    }
    document.title = this.baseTitle;
  }

  private startBlink(): void {
    if (this.blinkTimer !== null) return;
    let on = true;
    document.title = `【配對成功！】${this.baseTitle}`;
    this.blinkTimer = window.setInterval(() => {
      on = !on;
      document.title = on ? `【配對成功！】${this.baseTitle}` : `【對手來了！】${this.baseTitle}`;
    }, 900);
  }
}
