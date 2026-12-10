/**
 * 連線伺服器的位址。
 *
 * 這個專案有兩種部署方式，差別在於有沒有一台一直活著的伺服器：
 *
 * 1. 自己跑 `npm start`（或 Docker / Render / Fly）—— 同一個行程同時服務靜態檔與
 *    WebSocket，所以直接用同源的 /ws，不必設定任何東西。
 * 2. GitHub Pages 這類純靜態空間 —— 上面不可能跑 WebSocket 伺服器。
 *    build 時把 VITE_WALLGO_WS 設成 'off'，線上對戰就會明確地關閉並說明原因，
 *    而不是無止境地重試一個不存在的位址。
 *    之後若另外架了伺服器，把 VITE_WALLGO_WS 設成它的網址（wss://…/ws）即可接上。
 */
export function wsEndpoint(): string | null {
  const configured = import.meta.env?.VITE_WALLGO_WS?.trim();
  if (configured === 'off') return null;
  if (configured) return configured;
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${location.host}/ws`;
}

/** 這份前端是否帶得動線上對戰。 */
export function onlineAvailable(): boolean {
  return wsEndpoint() !== null;
}
