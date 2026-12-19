import type { Move } from '../src/engine/types';
import type { MoveDoc, RoomDoc, RoomStore } from '../src/net/roomstore';

/**
 * 記憶體版的 RoomStore，給測試用。
 *
 * 刻意模仿 Firestore 的兩個關鍵性質：
 * 1. 寫入後訂閱者會收到通知（這裡是同步觸發，省去測試等待）。
 * 2. appendMove 帶索引檢查，搶輸的人拿到 false 而不是覆蓋別人的棋。
 */
export class FakeStore implements RoomStore {
  private rooms = new Map<string, RoomDoc>();
  private moves = new Map<string, MoveDoc[]>();
  private roomSubs = new Map<string, Array<(room: RoomDoc | null) => void>>();
  private moveSubs = new Map<string, Array<(moves: MoveDoc[]) => void>>();
  /** 測試可以觀察實際發生的寫入次數 */
  appendCalls = 0;
  /** 測試用：設成 true 之後所有寫入都會失敗，模擬網路斷線 */
  offline = false;

  private guard(): void {
    if (this.offline) throw new Error('unavailable');
  }

  async createRoom(code: string, room: RoomDoc): Promise<boolean> {
    if (this.rooms.has(code)) return false;
    this.rooms.set(code, structuredClone(room));
    this.moves.set(code, []);
    return true;
  }

  async getRoom(code: string): Promise<RoomDoc | null> {
    const room = this.rooms.get(code);
    return room ? structuredClone(room) : null;
  }

  watchRoom(code: string, cb: (room: RoomDoc | null) => void): () => void {
    const list = this.roomSubs.get(code) ?? [];
    list.push(cb);
    this.roomSubs.set(code, list);
    const room = this.rooms.get(code);
    cb(room ? structuredClone(room) : null);
    return () => {
      const cur = this.roomSubs.get(code) ?? [];
      this.roomSubs.set(code, cur.filter((f) => f !== cb));
    };
  }

  watchMoves(code: string, cb: (moves: MoveDoc[]) => void): () => void {
    const list = this.moveSubs.get(code) ?? [];
    list.push(cb);
    this.moveSubs.set(code, list);
    cb(structuredClone(this.moves.get(code) ?? []));
    return () => {
      const cur = this.moveSubs.get(code) ?? [];
      this.moveSubs.set(code, cur.filter((f) => f !== cb));
    };
  }

  async claimSeat(code: string, clientId: string, name: string): Promise<number> {
    const room = this.rooms.get(code);
    if (!room) return -1;
    const mine = room.seats.findIndex((s) => s.owner === clientId);
    if (mine >= 0) return mine;
    const open = room.seats.findIndex((s) => s.kind === 'open');
    if (open < 0) return -1;
    room.seats[open] = { kind: 'human', owner: clientId, name, difficulty: null };
    if (room.queue && room.seats.every((s) => s.kind !== 'open')) {
      room.queue = '';
    }
    this.notifyRoom(code);
    return open;
  }

  async releaseSeat(code: string, clientId: string): Promise<void> {
    this.guard();
    const room = this.rooms.get(code);
    if (!room) return;
    const mine = room.seats.findIndex((s) => s.owner === clientId);
    if (mine < 0) return;
    room.seats[mine] = { kind: 'open', owner: null, name: '', difficulty: null };
    this.notifyRoom(code);
  }

  async appendMove(code: string, expectedIndex: number, move: Move, by: string): Promise<boolean> {
    this.appendCalls++;
    this.guard();
    const list = this.moves.get(code);
    const room = this.rooms.get(code);
    if (!list || !room) return false;
    if (list.length !== expectedIndex) return false;
    list.push({ i: expectedIndex, by, ...move });
    room.moveCount = list.length;
    this.notifyMoves(code);
    return true;
  }

  async updateRoom(code: string, patch: Partial<RoomDoc>): Promise<void> {
    this.guard();
    const room = this.rooms.get(code);
    if (!room) return;
    Object.assign(room, structuredClone(patch));
    this.notifyRoom(code);
  }

  /**
   * 測試用：在某個房號底下種下「沒有房間的孤兒棋譜」。
   *
   * 真實世界裡這是 TTL 造成的——Firestore 刪掉過期房間時不會連帶刪子集合，
   * 所以房間先消失、棋譜還留著。房號是隨機四碼會重複用到，新房間要是繼承了
   * 這些棋步就會從一局別人下到一半的棋開始。
   */
  plantOrphanMoves(code: string, moves: MoveDoc[]): void {
    this.moves.set(code, structuredClone(moves));
  }

  /** 測試可以觀察哪些房間被刪過 */
  deleted: string[] = [];

  async findQueuedRooms(setupId: string): Promise<Array<{ code: string; room: RoomDoc }>> {
    const out: Array<{ code: string; room: RoomDoc }> = [];
    for (const [code, room] of this.rooms) {
      if (room.queue === setupId) out.push({ code, room: structuredClone(room) });
    }
    return out;
  }

  async deleteRoom(code: string): Promise<void> {
    this.deleted.push(code);
    this.rooms.delete(code);
    this.moves.delete(code);
    this.notifyRoom(code);
    this.notifyMoves(code);
  }

  async resetMoves(code: string): Promise<void> {
    this.guard();
    this.moves.set(code, []);
    const room = this.rooms.get(code);
    if (room) room.moveCount = 0;
    this.notifyMoves(code);
    this.notifyRoom(code);
  }

  /** 測試輔助：目前的棋譜 */
  movesOf(code: string): MoveDoc[] {
    return structuredClone(this.moves.get(code) ?? []);
  }

  roomOf(code: string): RoomDoc | null {
    const room = this.rooms.get(code);
    return room ? structuredClone(room) : null;
  }

  /** 測試輔助：目前存在的房號 */
  codes(): string[] {
    return [...this.rooms.keys()];
  }

  private notifyRoom(code: string): void {
    const room = this.rooms.get(code);
    for (const cb of this.roomSubs.get(code) ?? []) cb(room ? structuredClone(room) : null);
  }

  private notifyMoves(code: string): void {
    const list = this.moves.get(code) ?? [];
    for (const cb of this.moveSubs.get(code) ?? []) cb(structuredClone(list));
  }
}
