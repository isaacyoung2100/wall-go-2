import type { Session } from './types';
import { OnlineSession, loadClientId } from './online';
import { CloudSession } from './cloud';
import { FirestoreStore, firebaseConfigFromEnv } from '../net/firestore-store';
import { DemoStore } from '../net/demo-store';
import type { RoomStore } from '../net/roomstore';
import { wsEndpoint } from '../net/endpoint';

export type OnlineIntent = { kind: 'create'; setupId: string } | { kind: 'join'; code: string };

/**
 * 這份前端用哪種方式連線。兩種都是 build 時決定的：
 *
 * - 'cloud'：設了 Firebase 設定 → 用 Firestore，不需要自架伺服器，
 *   所以整個遊戲可以放在 GitHub Pages 這種純靜態空間。
 * - 'ws'：沒有 Firebase 但有連線伺服器位址 → 用自架的 WebSocket 伺服器（權威式，
 *   會擋掉不合法的棋步），自己在區網跑或部署到 Render / Fly 時用這個。
 * - 'demo'：設了 VITE_WALLGO_DEMO=1 → 用 localStorage 在同一台裝置的分頁之間模擬，
 *   還沒設定 Firebase 時可以先試玩，跨裝置不會通。
 * - 'none'：都沒有 → 介面上明講不支援連線對戰，不要讓人空等。
 */
export type Transport = 'cloud' | 'ws' | 'demo' | 'none';

let cachedStore: RoomStore | null = null;

export function transport(): Transport {
  if (firebaseConfigFromEnv()) return 'cloud';
  if (wsEndpoint()) return 'ws';
  if (import.meta.env?.VITE_WALLGO_DEMO === '1') return 'demo';
  return 'none';
}

export function onlineAvailable(): boolean {
  return transport() !== 'none';
}

/** 連線方式的一句話說明，給介面顯示用 */
export function transportLabel(): string {
  switch (transport()) {
    case 'cloud':
      return '雲端對戰';
    case 'ws':
      return '伺服器對戰';
    case 'demo':
      return '試玩（同裝置分頁）';
    default:
      return '未啟用';
  }
}

export function createOnlineSession(name: string, intent: OnlineIntent): Session | null {
  const clientId = loadClientId();
  const kind = transport();
  if (kind === 'cloud') {
    const config = firebaseConfigFromEnv();
    if (!config) return null;
    cachedStore ??= new FirestoreStore(config);
    return new CloudSession({ store: cachedStore, clientId, name, intent });
  }
  if (kind === 'ws') {
    return new OnlineSession({ clientId, name, intent });
  }
  if (kind === 'demo') {
    cachedStore ??= new DemoStore();
    return new CloudSession({ store: cachedStore, clientId, name, intent });
  }
  return null;
}
