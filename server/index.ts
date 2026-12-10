import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { RoomError, RoomRegistry, safeSend } from './rooms';
import { PROTOCOL_VERSION, decode, normalizeRoomCode } from '../src/net/protocol';
import type { ClientMessage, ServerMessage } from '../src/net/protocol';
import type { Move } from '../src/engine/types';
import { NO_WALL } from '../src/engine/board';

const PORT = Number(process.env.WALLGO_PORT ?? process.env.PORT ?? 8787);
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const STATIC_DIR = join(ROOT, 'dist');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
};

const registry = new RoomRegistry();

// ---------------------------------------------------------------- HTTP

async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: registry.size }));
    return;
  }

  if (!existsSync(STATIC_DIR)) {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('圍牆棋連線伺服器執行中。開發時請由 Vite（5181 埠）開啟畫面。');
    return;
  }

  // 防路徑穿越：解析後必須仍落在 dist 目錄內
  const requested = decodeURIComponent(url.pathname);
  const candidate = resolve(join(STATIC_DIR, normalize(requested)));
  const inside = candidate === STATIC_DIR || candidate.startsWith(STATIC_DIR + sep);
  const target = inside && existsSync(candidate) && extname(candidate) !== '' ? candidate : join(STATIC_DIR, 'index.html');

  try {
    const body = await readFile(target);
    res.writeHead(200, { 'content-type': MIME[extname(target)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('404');
  }
}

const httpServer = createServer((req, res) => {
  serveStatic(req, res).catch(() => {
    res.writeHead(500);
    res.end('500');
  });
});

// ---------------------------------------------------------------- WebSocket

const wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: 64 * 1024 });

interface SocketInfo {
  clientId: string;
  name: string;
  /** 粗略的洪水防護 */
  windowStart: number;
  count: number;
}

const info = new WeakMap<WebSocket, SocketInfo>();

function fail(socket: WebSocket, code: string, message: string): void {
  const msg: ServerMessage = { t: 'error', code, message };
  safeSend(socket, msg);
}

function isMove(value: unknown): value is Move {
  if (typeof value !== 'object' || value === null) return false;
  const m = value as Record<string, unknown>;
  const validInt = (n: unknown): boolean => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= NO_WALL;
  if (!validInt(m.from) || !validInt(m.to) || !validInt(m.wall)) return false;
  if (m.brk !== undefined && !validInt(m.brk)) return false;
  return true;
}

function rateLimited(socket: WebSocket): boolean {
  const meta = info.get(socket);
  if (!meta) return false;
  const now = Date.now();
  if (now - meta.windowStart > 1000) {
    meta.windowStart = now;
    meta.count = 0;
  }
  meta.count++;
  return meta.count > 40;
}

wss.on('connection', (socket: WebSocket) => {
  info.set(socket, { clientId: '', name: '', windowStart: Date.now(), count: 0 });
  safeSend(socket, { t: 'welcome', version: PROTOCOL_VERSION });

  socket.on('message', (raw) => {
    if (rateLimited(socket)) {
      fail(socket, 'rate-limit', '動作太頻繁');
      return;
    }
    const msg = decode<ClientMessage>(raw.toString());
    if (!msg || typeof msg.t !== 'string') return;
    try {
      handle(socket, msg);
    } catch (err) {
      if (err instanceof RoomError) {
        fail(socket, err.code, err.message);
        // 出錯有可能讓前端盤面跟伺服器不同步，順手補一份權威盤面回去
        const room = registry.roomOfSocket(socket);
        const meta = info.get(socket);
        if (room && meta) room.sendTo(socket, meta.clientId, 'sync');
      } else {
        fail(socket, 'server-error', '伺服器處理失敗');
        console.error('[wall-go] unexpected error:', err);
      }
    }
  });

  socket.on('close', () => {
    const room = registry.roomOfSocket(socket);
    room?.detach(socket);
  });
});

function handle(socket: WebSocket, msg: ClientMessage): void {
  const meta = info.get(socket);
  if (!meta) return;

  if (msg.t === 'hello') {
    if (typeof msg.clientId !== 'string' || msg.clientId.length < 8 || msg.clientId.length > 64) {
      throw new RoomError('bad-client', '無效的連線識別');
    }
    meta.clientId = msg.clientId;
    meta.name = typeof msg.name === 'string' ? msg.name.slice(0, 16) : '';
    return;
  }

  if (!meta.clientId) throw new RoomError('no-hello', '尚未完成連線交握');

  if (msg.t === 'ping') {
    safeSend(socket, { t: 'pong' });
    return;
  }

  if (msg.t === 'create') {
    registry.roomOfSocket(socket)?.detach(socket);
    const room = registry.create(String(msg.setupId), meta.clientId);
    room.attach(socket, meta.clientId, meta.name);
    room.sendTo(socket, meta.clientId, 'room');
    return;
  }

  if (msg.t === 'join') {
    const code = normalizeRoomCode(String(msg.code));
    const room = registry.get(code);
    const existing = registry.roomOfSocket(socket);
    if (existing && existing !== room) existing.detach(socket);
    room.attach(socket, meta.clientId, meta.name);
    room.sendTo(socket, meta.clientId, 'room');
    return;
  }

  const room = registry.roomOfSocket(socket);
  if (!room) throw new RoomError('no-room', '你還沒有加入任何房間');

  switch (msg.t) {
    case 'move':
      if (!isMove(msg.move)) throw new RoomError('bad-move', '無效的指令');
      room.play(meta.clientId, msg.move);
      break;
    case 'reset':
      room.reset(meta.clientId);
      break;
    case 'setSetup':
      room.setSetup(meta.clientId, String(msg.setupId));
      break;
    case 'setSeat':
      room.setSeat(meta.clientId, Number(msg.seat), msg.kind === 'ai' ? 'ai' : 'open');
      break;
    case 'leave':
      room.detach(socket);
      safeSend(socket, { t: 'left' });
      break;
    case 'undo':
      throw new RoomError('no-undo', '線上對局不支援悔棋');
    default:
      break;
  }
}

setInterval(() => {
  const removed = registry.sweep();
  if (removed > 0) console.log(`[wall-go] 清掉 ${removed} 間閒置房間，剩 ${registry.size} 間`);
}, 60_000).unref();

httpServer.listen(PORT, () => {
  console.log(`[wall-go] 連線伺服器啟動：http://localhost:${PORT}（WebSocket 在 /ws）`);
});
