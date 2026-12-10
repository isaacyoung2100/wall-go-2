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

  constructor(private readonly config: FirebaseConfig) {}

  /** 第一次用到才載入 SDK 並匿名登入 */
  private ready(): Promise<void> {
    this.readyPromise ??= (async () => {
      const [app, auth, firestore] = await Promise.all([
        import(/* @vite-ignore */ `${SDK}firebase-app.js`),
        import(/* @vite-ignore */ `${SDK}firebase-auth.js`),
        import(/* @vite-ignore */ `${SDK}firebase-firestore.js`),
      ]);
      const instance = app.initializeApp(this.config as Any);
      const authInstance = auth.getAuth(instance);
      const db = firestore.getFirestore(instance);
      const host = this.config.emulatorHost;
      if (host) {
        auth.connectAuthEmulator(authInstance, `http://${host}:9099`, { disableWarnings: true });
        firestore.connectFirestoreEmulator(db, host, 8080);
      }
      const cred = await auth.signInAnonymously(authInstance);
      this.uid = cred.user.uid;
      this.fs = firestore;
      this.db = db;
    })();
    return this.readyPromise;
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
        tx.set(ref, { ...room, createdAt: this.fs.serverTimestamp(), updatedAt: this.fs.serverTimestamp() });
      });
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
      stop = this.fs.onSnapshot(this.roomRef(code), (snap: Any) => {
        cb(snap.exists() ? (snap.data() as RoomDoc) : null);
      });
    });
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
      stop = this.fs.onSnapshot(q, (snap: Any) => {
        cb(snap.docs.map((d: Any) => d.data() as MoveDoc));
      });
    });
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
      tx.update(ref, { seats, updatedAt: this.fs.serverTimestamp() });
      seat = open;
    });
    return seat;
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
        tx.set(moveRef, payload);
        tx.update(ref, { moveCount: expectedIndex + 1, updatedAt: this.fs.serverTimestamp() });
      });
      return true;
    } catch (err) {
      if ((err as Error).message === 'RACE') return false;
      throw err;
    }
  }

  async updateRoom(code: string, patch: Partial<RoomDoc>): Promise<void> {
    await this.ready();
    await this.fs.updateDoc(this.roomRef(code), { ...patch, updatedAt: this.fs.serverTimestamp() });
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

  async resetMoves(code: string): Promise<void> {
    await this.ready();
    const snap = await this.fs.getDocs(this.movesRef(code));
    const batch = this.fs.writeBatch(this.db);
    for (const d of snap.docs) batch.delete(d.ref);
    batch.update(this.roomRef(code), { moveCount: 0, updatedAt: this.fs.serverTimestamp() });
    await batch.commit();
  }
}
