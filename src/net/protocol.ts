import type { Move } from '../engine/types';

export const PROTOCOL_VERSION = 1;

/** 座位的占用狀態。遠端只需要知道「有沒有人、是不是電腦、在不在線」 */
export interface SeatState {
  index: number;
  kind: 'open' | 'human' | 'ai';
  name: string;
  connected: boolean;
  /** 這個座位是不是收訊端自己 */
  self?: boolean;
}

/**
 * 盤面快照只傳「開局設定 + 完整棋譜」。
 * 收到的人用同一套規則引擎重播一次，因此客戶端不可能跟伺服器算出不同盤面。
 */
export interface Snapshot {
  setupId: string;
  moves: Move[];
}

export interface RoomState {
  code: string;
  snapshot: Snapshot;
  seats: SeatState[];
  hostSeat: number;
  /** 所有座位都有人（或設為電腦）才算可以開打 */
  ready: boolean;
}

export type ClientMessage =
  | { t: 'hello'; version: number; clientId: string; name: string }
  | { t: 'create'; setupId: string }
  | { t: 'join'; code: string }
  | { t: 'leave' }
  | { t: 'move'; move: Move }
  | { t: 'undo' }
  | { t: 'reset' }
  | { t: 'setSetup'; setupId: string }
  | { t: 'setSeat'; seat: number; kind: 'open' | 'ai' }
  | { t: 'ping' };

export type ServerMessage =
  | { t: 'welcome'; version: number }
  | { t: 'room'; room: RoomState; yourSeat: number }
  | { t: 'sync'; room: RoomState; yourSeat: number }
  | { t: 'left' }
  | { t: 'error'; code: string; message: string }
  | { t: 'pong' };

export function encode(msg: ClientMessage | ServerMessage): string {
  return JSON.stringify(msg);
}

export function decode<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function makeRoomCode(length = 4): string {
  let out = '';
  for (let i = 0; i < length; i++) out += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  return out;
}

export function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}
