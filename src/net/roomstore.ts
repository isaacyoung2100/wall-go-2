import type { Move } from '../engine/types';

/**
 * 房間資料的存取介面。
 *
 * 刻意只描述「這個遊戲需要什麼」，不洩漏 Firestore 的任何型別，理由有二：
 * 1. CloudSession 可以用假的 store 做單元測試，不必連真的 Firebase。
 * 2. 哪天要換成別的即時資料庫（Supabase、Cloudflare Durable Objects），
 *    只要再寫一份這個介面的實作，session 與 UI 完全不用動。
 */
export interface SeatDoc {
  kind: 'open' | 'human' | 'ai';
  /** 佔用這個座位的 clientId；open 時為 null */
  owner: string | null;
  name: string;
  difficulty: string | null;
}

export interface EmoteDoc {
  id: string;
  by: number;
  at: number;
}

export interface RoomDoc {
  setupId: string;
  hostId: string;
  seats: SeatDoc[];
  /** 已下的步數，等於 moves 子集合的文件數。用來做樂觀並行控制 */
  moveCount: number;
  /** 快速配對佇列中的盤式 id；非公開配對或滿員離開佇列時為 '' 或省略 */
  queue?: string;
  /** 配對房主的最近心跳時間戳（Unix ms），用來濾掉已經離線的僵屍等待房 */
  heartbeat?: number;
  /** 最近一則房間內的互動表情貼圖 */
  emote?: EmoteDoc;
}

export interface MoveDoc extends Move {
  i: number;
  by: string;
}

export interface RoomStore {
  /**
   * 這個客戶端在後端眼中的身分。
   *
   * Firestore 版回傳匿名登入的 uid，權限規則才有辦法驗「你真的是房主嗎」、
   * 「這步真的是你下的嗎」。沒實作的 store（試玩、測試）就沿用呼叫端給的 clientId。
   */
  identity?(): Promise<string>;

  /** 建房；房號已被用掉時回傳 false，呼叫端換一個房號再試 */
  createRoom(code: string, room: RoomDoc): Promise<boolean>;
  getRoom(code: string): Promise<RoomDoc | null>;
  /** 訂閱房間設定（座位、盤式）的變化，回傳取消訂閱的函式 */
  watchRoom(code: string, cb: (room: RoomDoc | null) => void): () => void;
  /** 訂閱棋譜；每次都收到「從頭到現在」的完整列表，照 i 排好序 */
  watchMoves(code: string, cb: (moves: MoveDoc[]) => void): () => void;
  /**
   * 把一步棋接到棋譜後面。
   *
   * expectedIndex 是呼叫端認為這步該落在第幾號；若實際上已經有人搶先下了，
   * 回傳 false 而不是覆蓋掉別人的棋。這是整個連線對局的並行控制核心：
   * 棋譜只能往後加，永遠不會被改寫。
   */
  appendMove(code: string, expectedIndex: number, move: Move, by: string): Promise<boolean>;
  /**
   * 認領座位。
   *
   * 必須是不可分割的操作：兩個人同時加入時，不能雙雙拿到同一個座位。
   * 已經有這個 clientId 的座位就直接回傳那個位子（這就是重新連線回到原位的機制）。
   * 回傳座位編號，沒有空位時回傳 -1。
   */
  claimSeat(code: string, clientId: string, name: string): Promise<number>;
  /**
   * 把自己的座位讓出來（變回空位），跟 claimSeat 一樣必須不可分割。
   *
   * 沒有這個的話，離開的人會一直佔著位子：三人配對有人中途取消，房間就永遠湊不滿；
   * 對局中有人按了「離開房間」，其他人只會看到「等待對手出手…」等到天荒地老。
   * 不在房裡、或房間已經不存在都算成功（結果一樣：我不在裡面）。
   */
  releaseSeat(code: string, clientId: string): Promise<void>;
  /** 改房間設定（換盤式、改座位）。棋譜不透過這裡動 */
  updateRoom(code: string, patch: Partial<RoomDoc>): Promise<void>;
  /** 清空棋譜，重新開局 */
  resetMoves(code: string): Promise<void>;
  /**
   * 整間房連同棋譜一起刪掉。
   *
   * 只有房主做得到（Firestore 版由規則把關）。沒有這個方法的話，每一局線上
   * 對戰都會在資料庫裡永遠留下一筆文件，誰也清不掉，只會一直累積。
   */
  deleteRoom(code: string): Promise<void>;
  /** 找正在公開配對中的同盤式房間（不一定每個實作都支援） */
  findQueuedRooms?(setupId: string): Promise<Array<{ code: string; room: RoomDoc }>>;
}
