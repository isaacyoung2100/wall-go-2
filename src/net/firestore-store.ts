import type { Move } from '../engine/types';
import { hasBreak } from '../engine/game';
import type { MoveDoc, RoomDoc, RoomStore, SeatDoc } from './roomstore';

/**
 * RoomStore 的 Firestore 實作。
 *
 * SDK 從 gstatic 動態載入，不進 npm 相依、也不進打包結果，所以沒用到線上對戰的
 * 部署（例如關掉連線的 GitHub Pages 版）完全不會下載 Firebase。
 *
 * 用匿名登入：玩家不必註冊，但每個瀏覽器都有一個 uid，權限規則才有東西可以依據。
 */
const SDK = 'https://www.gstatic.com/firebasejs/13.4.0/';

/**
 * 房間閒置多久之後，交給 Firestore 的 TTL 政策自動收走。
 * 每次有人動它（認領座位、下棋、換盤式）都會把期限往後推，
 * 所以進行中的對局不會過期，只有沒人理的房間會自己消失。
 */
const ROOM_IDLE_DAYS = 7;

/**
 * 棋步自己的保存期限。
 *
 * Firestore 的 TTL 刪掉一份文件時**不會連帶刪掉它的子集合**，所以只對房間設
 * TTL，棋譜就會變成沒有房間、也沒人清得掉的孤兒。棋步只能新增不能改寫（規則
 * 擋著），沒辦法像房間那樣一路把期限往後推，只好在寫入當下就給一個夠長的期限：
 * 長到任何真實對局都不可能活得比它久，但仍然有上限，不會無限累積。
 */
const MOVE_KEEP_DAYS = 365;

/**
 * 建房時最多願意替一個房號清掉幾筆殘留棋步。
 *
 * 一局正常的棋大約九十步（每步蓋一道牆，整盤只有 84 個牆位，加上布子最多六手），
 * 所以這個數字對真實的殘留綽綽有餘。超過就不是殘留而是有人在灌：清它既吃掉
 * 大量讀寫，又可能撞上 Firestore 單一批次 500 筆的上限而整個失敗，結果是那個
 * 房號從此沒人開得成。與其硬清，不如換一個房號——房號有的是。
 */
const MAX_STALE_MOVES = 200;

/** TTL 政策看的是一個時間戳欄位；Firestore 會把 Date 存成 Timestamp */
function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * 86_400_000);
}

/** Firebase 的網頁設定是公開識別碼，不是密碼；真正的把關在 firestore.rules */
export interface FirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  /**
   * 指向本機模擬器，例如 'localhost'。設了就不會碰到真正的專案，
   * 本機開發與自動化測試都用這個，免得把測試資料寫進線上資料庫。
   *
   * 預設連 Firestore 8080、Auth 9099。那兩個埠被別的模擬器佔走時可以寫成
   * 'localhost:8180:9199'（主機:Firestore 埠:Auth 埠）。
   */
  emulatorHost?: string;
}

/** 從 build 時的環境變數讀設定；沒設定就代表這份前端不提供雲端對戰 */
export function firebaseConfigFromEnv(): FirebaseConfig | null {
  const env = import.meta.env;
  const apiKey = env?.VITE_FIREBASE_API_KEY?.trim();
  const projectId = env?.VITE_FIREBASE_PROJECT_ID?.trim();
  const appId = env?.VITE_FIREBASE_APP_ID?.trim();
  if (!apiKey || !projectId || !appId) return null;
  return {
    apiKey,
    projectId,
    appId,
    authDomain: env?.VITE_FIREBASE_AUTH_DOMAIN?.trim() || `${projectId}.firebaseapp.com`,
    storageBucket: env?.VITE_FIREBASE_STORAGE_BUCKET?.trim(),
    messagingSenderId: env?.VITE_FIREBASE_SENDER_ID?.trim(),
    emulatorHost: env?.VITE_FIREBASE_EMULATOR?.trim() || undefined,
  };
}

/** 'localhost' 或 'localhost:8180:9199' → 主機與兩個埠 */
export function parseEmulator(spec: string): { host: string; firestorePort: number; authPort: number } {
  const [host, fsPort, authPort] = spec.split(':');
  const port = (text: string | undefined, fallback: number): number => {
    const n = Number(text);
    return Number.isInteger(n) && n > 0 && n < 65536 ? n : fallback;
  };
  return { host: host || 'localhost', firestorePort: port(fsPort, 8080), authPort: port(authPort, 9099) };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const pad = (i: number): string => String(i).padStart(4, '0');

/** 房號當文件 id 用，先擋掉會讓路徑出事的字元 */
function safeCode(code: string): string {
  if (!/^[A-Z0-9]{3,8}$/.test(code)) throw new Error('房號格式不對');
  return code;
}

export class FirestoreStore implements RoomStore {
  private readyPromise: Promise<void> | null = null;
  private fs: Any = null;
  private db: Any = null;
  private uid = '';
  private emulatorWired = false;

  constructor(private readonly config: FirebaseConfig) {}

  /** 第一次用到才載入 SDK 並匿名登入 */
  private ready(): Promise<void> {
    this.readyPromise ??= this.connect().catch((err) => {
      // 失敗的結果不能留著：離線時打開過一次（SDK 載不下來），之後網路回來了
      // 也會一直拿到同一個失敗，要重新整理頁面才能連線。清掉，下次呼叫重新試。
      this.readyPromise = null;
      throw err;
    });
    return this.readyPromise;
  }

  private async connect(): Promise<void> {
    const [app, auth, firestore] = await Promise.all([
      import(/* @vite-ignore */ `${SDK}firebase-app.js`),
      import(/* @vite-ignore */ `${SDK}firebase-auth.js`),
      import(/* @vite-ignore */ `${SDK}firebase-firestore.js`),
    ]);
    // 上一次試到一半失敗的話 app 已經建過了，再建一次會丟 duplicate-app
    const instance = app.getApps().length ? app.getApp() : app.initializeApp(this.config as Any);
    const authInstance = auth.getAuth(instance);
    const db = firestore.getFirestore(instance);
    if (this.config.emulatorHost && !this.emulatorWired) {
      const emu = parseEmulator(this.config.emulatorHost);
      auth.connectAuthEmulator(authInstance, `http://${emu.host}:${emu.authPort}`, { disableWarnings: true });
      firestore.connectFirestoreEmulator(db, emu.host, emu.firestorePort);
      this.emulatorWired = true;
    }
    const cred = await auth.signInAnonymously(authInstance);
    this.uid = cred.user.uid;
    this.fs = firestore;
    this.db = db;
  }

  private roomRef(code: string): Any {
    return this.fs.doc(this.db, 'rooms', safeCode(code));
  }

  private movesRef(code: string): Any {
    return this.fs.collection(this.db, 'rooms', safeCode(code), 'moves');
  }

  /** 匿名登入的 uid；規則用它驗身分，所以房主與棋步作者都存這個值 */
  async identity(): Promise<string> {
    await this.ready();
    return this.uid;
  }

  async createRoom(code: string, room: RoomDoc): Promise<boolean> {
    await this.ready();
    const ref = this.roomRef(code);
    try {
      await this.fs.runTransaction(this.db, async (tx: Any) => {
        const snap = await tx.get(ref);
        if (snap.exists()) throw new Error('TAKEN');
        tx.set(ref, {
          ...room,
          createdAt: this.fs.serverTimestamp(),
          updatedAt: this.fs.serverTimestamp(),
          expiresAt: daysFromNow(ROOM_IDLE_DAYS),
        });
      });
      // 房號是隨機四碼，遲早會重複用到。萬一上一間同號房的棋譜還沒被 TTL 收走
      //（房間先過期、子集合晚一步），新房間就會直接繼承別人的棋步。建房成功後
      // 掃一次，確保新局是從空棋譜開始的。
      try {
        if (!(await this.purgeMoves(code))) {
          // 這個房號底下堆著清不完的棋步，換一個就好，不必跟它硬碰
          const undo = this.fs.writeBatch(this.db);
          undo.delete(ref);
          await undo.commit().catch(() => {});
          return false;
        }
      } catch (err) {
        // 掃不乾淨就不能把房間留著——那會是一間「繼承了別人下到一半的棋」的房間。
        // 房間已經建好了，所以要自己收回去，否則呼叫端換房號重試之後，這個房號
        // 會永遠卡著一間沒人用、別人也建不進來的空房。
        const undo = this.fs.writeBatch(this.db);
        undo.delete(ref);
        await undo.commit().catch(() => {});
        throw err;
      }
      return true;
    } catch (err) {
      if ((err as Error).message === 'TAKEN') return false;
      throw err;
    }
  }

  async getRoom(code: string): Promise<RoomDoc | null> {
    await this.ready();
    const snap = await this.fs.getDoc(this.roomRef(code));
    return snap.exists() ? (snap.data() as RoomDoc) : null;
  }

  watchRoom(code: string, cb: (room: RoomDoc | null) => void): () => void {
    let stop: (() => void) | null = null;
    let cancelled = false;
    void this.ready().then(() => {
      if (cancelled) return;
      stop = this.fs.onSnapshot(
        this.roomRef(code),
        (snap: Any) => {
          cb(snap.exists() ? (snap.data() as RoomDoc) : null);
        },
        (err: unknown) => console.error('房間訂閱中斷', code, err),
      );
    }, (err) => console.error('連不上資料庫', err));
    return () => {
      cancelled = true;
      stop?.();
    };
  }

  watchMoves(code: string, cb: (moves: MoveDoc[]) => void): () => void {
    let stop: (() => void) | null = null;
    let cancelled = false;
    void this.ready().then(() => {
      if (cancelled) return;
      const q = this.fs.query(this.movesRef(code), this.fs.orderBy('i'));
      stop = this.fs.onSnapshot(
        q,
        (snap: Any) => {
          cb(snap.docs.map((d: Any) => d.data() as MoveDoc));
        },
        (err: unknown) => console.error('棋譜訂閱中斷', code, err),
      );
    }, (err) => console.error('連不上資料庫', err));
    return () => {
      cancelled = true;
      stop?.();
    };
  }

  async claimSeat(code: string, clientId: string, name: string): Promise<number> {
    await this.ready();
    const ref = this.roomRef(code);
    let seat = -1;
    await this.fs.runTransaction(this.db, async (tx: Any) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) {
        seat = -1;
        return;
      }
      const seats = (snap.data().seats ?? []) as SeatDoc[];
      const mine = seats.findIndex((s) => s.owner === clientId);
      if (mine >= 0) {
        seat = mine;
        return;
      }
      const open = seats.findIndex((s) => s.kind === 'open');
      if (open < 0) {
        seat = -1;
        return;
      }
      seats[open] = { kind: 'human', owner: clientId, name, difficulty: null };
      const patch: Record<string, unknown> = {
        seats,
        updatedAt: this.fs.serverTimestamp(),
        expiresAt: daysFromNow(ROOM_IDLE_DAYS),
      };
      // 最後一個空位也被搶走後立刻退出公開佇列，避免其他人白查一次
      if (snap.data().queue && seats.every((s) => s.kind !== 'open')) {
        patch.queue = '';
      }
      tx.update(ref, patch);
      seat = open;
    });
    return seat;
  }

  async releaseSeat(code: string, clientId: string): Promise<void> {
    await this.ready();
    const ref = this.roomRef(code);
    await this.fs.runTransaction(this.db, async (tx: Any) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return;
      const seats = (snap.data().seats ?? []) as SeatDoc[];
      const mine = seats.findIndex((s) => s.owner === clientId);
      if (mine < 0) return;
      seats[mine] = { kind: 'open', owner: null, name: '', difficulty: null };
      tx.update(ref, {
        seats,
        updatedAt: this.fs.serverTimestamp(),
        expiresAt: daysFromNow(ROOM_IDLE_DAYS),
      });
    });
  }

  async appendMove(code: string, expectedIndex: number, move: Move, by: string): Promise<boolean> {
    await this.ready();
    const ref = this.roomRef(code);
    const moveRef = this.fs.doc(this.db, 'rooms', safeCode(code), 'moves', pad(expectedIndex));
    try {
      await this.fs.runTransaction(this.db, async (tx: Any) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) throw new Error('RACE');
        // 索引對不上代表別人搶先下了這一步；寧可失敗也不覆蓋棋譜
        if ((snap.data().moveCount ?? 0) !== expectedIndex) throw new Error('RACE');
        const payload: Record<string, unknown> = {
          i: expectedIndex,
          by,
          from: move.from,
          to: move.to,
          wall: move.wall,
        };
        if (hasBreak(move)) payload.brk = move.brk;
        payload.expiresAt = daysFromNow(MOVE_KEEP_DAYS);
        tx.set(moveRef, payload);
        tx.update(ref, {
          moveCount: expectedIndex + 1,
          updatedAt: this.fs.serverTimestamp(),
          expiresAt: daysFromNow(ROOM_IDLE_DAYS),
        });
      });
      return true;
    } catch (err) {
      if ((err as Error).message === 'RACE') return false;
      throw err;
    }
  }

  async updateRoom(code: string, patch: Partial<RoomDoc>): Promise<void> {
    await this.ready();
    await this.fs.updateDoc(this.roomRef(code), {
      ...patch,
      updatedAt: this.fs.serverTimestamp(),
      expiresAt: daysFromNow(ROOM_IDLE_DAYS),
    });
  }

  async findQueuedRooms(setupId: string): Promise<Array<{ code: string; room: RoomDoc }>> {
    await this.ready();
    // 單一欄位等值查詢不需要額外建立複合索引
    const q = this.fs.query(
      this.fs.collection(this.db, 'rooms'),
      this.fs.where('queue', '==', setupId),
      this.fs.limit(10),
    );
    const snap = await this.fs.getDocs(q);
    return snap.docs.map((d: Any) => ({ code: d.id as string, room: d.data() as RoomDoc }));
  }

  async deleteRoom(code: string): Promise<void> {
    await this.ready();
    // 棋譜是子集合，刪掉父文件不會自動帶走它，不先刪就會變成沒有房間的孤兒棋譜。
    const snap = await this.fs.getDocs(this.movesRef(code));
    const batch = this.fs.writeBatch(this.db);
    for (const d of snap.docs) batch.delete(d.ref);
    batch.delete(this.roomRef(code));
    await batch.commit();
  }

  /**
   * 刪光某個房號底下的棋譜，不動房間本身。清乾淨回傳 true。
   *
   * 只撈到上限加一筆就停手：這樣讀取量有界，而且永遠不會超過 Firestore 單一
   * 批次 500 筆的限制。超過上限代表那不是正常殘留，回傳 false 讓呼叫端換房號。
   */
  private async purgeMoves(code: string): Promise<boolean> {
    const snap = await this.fs.getDocs(
      this.fs.query(this.movesRef(code), this.fs.limit(MAX_STALE_MOVES + 1)),
    );
    if (snap.empty) return true;
    if (snap.size > MAX_STALE_MOVES) return false;
    const batch = this.fs.writeBatch(this.db);
    for (const d of snap.docs) batch.delete(d.ref);
    await batch.commit();
    return true;
  }

  async resetMoves(code: string): Promise<void> {
    await this.ready();
    const snap = await this.fs.getDocs(this.movesRef(code));
    const batch = this.fs.writeBatch(this.db);
    for (const d of snap.docs) batch.delete(d.ref);
    batch.update(this.roomRef(code), {
      moveCount: 0,
      updatedAt: this.fs.serverTimestamp(),
      expiresAt: daysFromNow(ROOM_IDLE_DAYS),
    });
    await batch.commit();
  }
}
