import type { Move } from '../engine/types';
import type { MoveDoc, RoomDoc, RoomStore, SeatDoc } from './roomstore';

/**
 * 試玩用的 RoomStore：用 localStorage 當共用資料，BroadcastChannel 當通知。
 *
 * 用途是「還沒設定 Firebase，但想先試試連線對戰長什麼樣」——
 * 同一台裝置開兩個分頁就能互相對戰，也方便在瀏覽器裡驗證連線流程。
 * 跨裝置當然不會通，所以它不是 Firestore 的替代品，只是開發與試玩的腳手架。
 */
const PREFIX = 'wallgo.demo.';
const CHANNEL = 'wallgo-demo';
const TAB_ID_KEY = 'wallgo.demo.tabId';

/**
 * 每個分頁一個身分，存在 sessionStorage（重新整理還在，另開分頁就是另一個人）。
 *
 * 一般的 clientId 存在 localStorage，同一個瀏覽器的所有分頁共用——對真正的連線對戰
 * 這是對的（重新整理、換分頁都回到原位），但試玩模式的玩法正是「開兩個分頁互打」，
 * 共用身分的話第二個分頁會被當成同一個人：加入房間拿回房主的座位、配對時跳過自己開的房，
 * 永遠配不到。
 */
function tabIdentity(): string {
  try {
    let id = sessionStorage.getItem(TAB_ID_KEY);
    if (!id) {
      id = `tab-${crypto.randomUUID()}`;
      sessionStorage.setItem(TAB_ID_KEY, id);
    }
    return id;
  } catch {
    return `tab-${Math.random().toString(36).slice(2)}`;
  }
}

type Listener = () => void;

export class DemoStore implements RoomStore {
  private channel: BroadcastChannel | null = null;
  private listeners = new Set<Listener>();

  constructor() {
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(CHANNEL);
      this.channel.onmessage = () => this.fire();
    }
    // BroadcastChannel 不會通知自己那一頁，storage 事件則只通知「其他」分頁，
    // 兩者都收，再加上寫入後自己 fire 一次，三邊都不會漏掉更新
    window.addEventListener('storage', (ev) => {
      if (ev.key?.startsWith(PREFIX)) this.fire();
    });
  }

  private read<T>(key: string): T | null {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  private remove(key: string): void {
    localStorage.removeItem(PREFIX + key);
    this.channel?.postMessage(key);
    this.fire();
  }

  private write(key: string, value: unknown): void {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
    this.channel?.postMessage(key);
    this.fire();
  }

  private fire(): void {
    for (const cb of this.listeners) cb();
  }

  private subscribe(cb: Listener): () => void {
    this.listeners.add(cb);
    cb();
    return () => this.listeners.delete(cb);
  }

  private readonly tabId = tabIdentity();

  async identity(): Promise<string> {
    return this.tabId;
  }

  async createRoom(code: string, room: RoomDoc): Promise<boolean> {
    if (this.read<RoomDoc>(`room.${code}`)) return false;
    this.write(`room.${code}`, room);
    this.write(`moves.${code}`, []);
    return true;
  }

  async getRoom(code: string): Promise<RoomDoc | null> {
    return this.read<RoomDoc>(`room.${code}`);
  }

  watchRoom(code: string, cb: (room: RoomDoc | null) => void): () => void {
    return this.subscribe(() => cb(this.read<RoomDoc>(`room.${code}`)));
  }

  watchMoves(code: string, cb: (moves: MoveDoc[]) => void): () => void {
    return this.subscribe(() => cb(this.read<MoveDoc[]>(`moves.${code}`) ?? []));
  }

  async claimSeat(code: string, clientId: string, name: string): Promise<number> {
    const room = this.read<RoomDoc>(`room.${code}`);
    if (!room) return -1;
    const mine = room.seats.findIndex((s) => s.owner === clientId);
    if (mine >= 0) return mine;
    const open = room.seats.findIndex((s) => s.kind === 'open');
    if (open < 0) return -1;
    const seats: SeatDoc[] = room.seats.map((s) => ({ ...s }));
    seats[open] = { kind: 'human', owner: clientId, name, difficulty: null };
    const nextRoom: RoomDoc = { ...room, seats };
    if (nextRoom.queue && seats.every((s) => s.kind !== 'open')) {
      nextRoom.queue = '';
    }
    this.write(`room.${code}`, nextRoom);
    return open;
  }

  async releaseSeat(code: string, clientId: string): Promise<void> {
    const room = this.read<RoomDoc>(`room.${code}`);
    if (!room) return;
    const mine = room.seats.findIndex((s) => s.owner === clientId);
    if (mine < 0) return;
    const seats: SeatDoc[] = room.seats.map((s) => ({ ...s }));
    seats[mine] = { kind: 'open', owner: null, name: '', difficulty: null };
    this.write(`room.${code}`, { ...room, seats });
  }

  async appendMove(code: string, expectedIndex: number, move: Move, by: string): Promise<boolean> {
    const moves = this.read<MoveDoc[]>(`moves.${code}`) ?? [];
    if (moves.length !== expectedIndex) return false;
    const room = this.read<RoomDoc>(`room.${code}`);
    if (!room) return false;
    moves.push({ i: expectedIndex, by, ...move });
    this.write(`moves.${code}`, moves);
    this.write(`room.${code}`, { ...room, moveCount: moves.length });
    return true;
  }

  async updateRoom(code: string, patch: Partial<RoomDoc>): Promise<void> {
    const room = this.read<RoomDoc>(`room.${code}`);
    if (!room) return;
    this.write(`room.${code}`, { ...room, ...patch });
  }

  async findQueuedRooms(setupId: string): Promise<Array<{ code: string; room: RoomDoc }>> {
    const out: Array<{ code: string; room: RoomDoc }> = [];
    const prefix = `${PREFIX}room.`;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const code = k.slice(prefix.length);
      const room = this.read<RoomDoc>(`room.${code}`);
      if (room && room.queue === setupId) out.push({ code, room });
    }
    return out;
  }

  async deleteRoom(code: string): Promise<void> {
    this.remove(`room.${code}`);
    this.remove(`moves.${code}`);
  }

  async resetMoves(code: string): Promise<void> {
    const room = this.read<RoomDoc>(`room.${code}`);
    this.write(`moves.${code}`, []);
    if (room) this.write(`room.${code}`, { ...room, moveCount: 0 });
  }
}
