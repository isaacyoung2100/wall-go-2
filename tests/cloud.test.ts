import { describe, expect, it } from 'vitest';
import { CloudSession } from '../src/session/cloud';
import { FakeStore } from './fake-store';
import { breaksLeft, draftingNow, hasBreak, legalMoves, pawnsOf } from '../src/engine/game';
import { NO_WALL } from '../src/engine/board';
import { setupById } from '../src/engine/setups';

/** 等所有已排入的 microtask 跑完（FakeStore 的 Promise 都是立即解決的） */
const flush = () => new Promise((r) => setTimeout(r, 0));

async function host(store: FakeStore, setupId = '2p4') {
  const s = new CloudSession({ store, clientId: 'host-1', name: '房主', intent: { kind: 'create', setupId } });
  await flush();
  return s;
}

async function guest(store: FakeStore, code: string, clientId = 'guest-1', name = '客人') {
  const s = new CloudSession({ store, clientId, name, intent: { kind: 'join', code } });
  await flush();
  return s;
}

describe('CloudSession 進房', () => {
  it('建房會產生房號，房主坐第一個位子', async () => {
    const store = new FakeStore();
    const s = await host(store);
    const v = s.view();
    expect(v.roomCode).toMatch(/^[A-Z0-9]{4}$/);
    expect(v.seats).toHaveLength(2);
    expect(v.seats[0].mine).toBe(true);
    expect(v.seats[1].kind).toBe('open');
    s.dispose();
  });

  it('座位數跟著盤式走', async () => {
    const store = new FakeStore();
    const s = await host(store, '4p2');
    expect(s.view().seats).toHaveLength(4);
    expect(setupById('4p2').config.playerCount).toBe(4);
    s.dispose();
  });

  it('第二個人加入會拿到下一個空位，雙方都看到滿員', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    const b = await guest(store, code);
    await flush();

    expect(b.view().seats[1].mine).toBe(true);
    expect(b.view().seats[0].kind).toBe('remote');
    expect(a.view().netStatus).toContain('已連線');
    expect(b.view().netStatus).toContain('已連線');
    a.dispose();
    b.dispose();
  });

  it('同一個 clientId 重新加入會回到原座位', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    const b1 = await guest(store, code, 'guest-1');
    expect(b1.view().seats[1].mine).toBe(true);
    b1.dispose();

    const b2 = await guest(store, code, 'guest-1');
    expect(b2.view().seats[1].mine).toBe(true);
    expect(store.roomOf(code)!.seats.filter((s) => s.owner === 'guest-1')).toHaveLength(1);
    a.dispose();
    b2.dispose();
  });

  it('房間滿了就進不去，而且會講原因', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    const b = await guest(store, code, 'guest-1');
    const c = await guest(store, code, 'guest-2');

    expect(c.view().roomCode).toBeNull();
    expect(c.view().notice).toContain('滿');
    a.dispose();
    b.dispose();
    c.dispose();
  });

  it('房號不存在會講清楚，不會卡在連線中', async () => {
    const store = new FakeStore();
    const s = await guest(store, 'ZZZZ');
    expect(s.view().notice).toContain('找不到房號');
    s.dispose();
  });
});

describe('CloudSession 對局同步', () => {
  it('一方下棋，另一方重播出同樣的盤面', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    const b = await guest(store, code);
    await flush();

    const move = legalMoves(a.view().game)[0];
    a.submit(move);
    await flush();

    expect(store.movesOf(code)).toHaveLength(1);
    expect(b.view().game.history).toHaveLength(1);
    expect(b.view().game.walls).toEqual(a.view().game.walls);
    expect(b.view().game.current).toBe(1);
    a.dispose();
    b.dispose();
  });

  it('不是你的回合，送出會被忽略', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    const b = await guest(store, code);
    await flush();

    const move = legalMoves(b.view().game)[0];
    b.submit(move); // 現在是 0 號的回合，b 是 1 號
    await flush();

    expect(store.movesOf(code)).toHaveLength(0);
    a.dispose();
    b.dispose();
  });

  it('兩個人搶同一個索引，只有一個寫得進去', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    const move = legalMoves(a.view().game)[0];

    const [first, second] = await Promise.all([
      store.appendMove(code, 0, move, 'host-1'),
      store.appendMove(code, 0, move, 'guest-1'),
    ]);

    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(store.movesOf(code)).toHaveLength(1);
    a.dispose();
  });

  it('棋譜只往後加，索引連續', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    const b = await guest(store, code);
    await flush();

    // 不能假設一定是輪流：布子階段的順序由 draftOrder 決定，可能是蛇行
    for (let i = 0; i < 4; i++) {
      const turn = a.view().game.current === 0 ? a : b;
      const move = legalMoves(turn.view().game)[0];
      turn.submit(move);
      await flush();
    }

    expect(store.movesOf(code).map((m) => m.i)).toEqual([0, 1, 2, 3]);
    a.dispose();
    b.dispose();
  });

  it('布子階段也能完整同步，布完後兩邊都進到行棋', async () => {
    const store = new FakeStore();
    const a = await host(store, '2p4');
    const code = a.view().roomCode!;
    const b = await guest(store, code);
    await flush();

    expect(draftingNow(a.view().game)).toBe(true);

    // 走完整個布子階段
    while (draftingNow(a.view().game)) {
      const turn = a.view().game.current === 0 ? a : b;
      const move = legalMoves(turn.view().game)[0];
      // 布子是「原地放子、不蓋牆」，這個編碼要原封不動傳過去才重播得出來
      expect(move.from).toBe(move.to);
      expect(move.wall).toBe(NO_WALL);
      turn.submit(move);
      await flush();
    }

    // 兩邊重播出完全一樣的盤面
    expect(draftingNow(b.view().game)).toBe(false);
    expect([...b.view().game.owner]).toEqual([...a.view().game.owner]);
    expect(b.view().game.current).toBe(a.view().game.current);
    for (let p = 0; p < 2; p++) {
      expect(pawnsOf(a.view().game, p)).toHaveLength(setupById('2p4').pawnsPerPlayer);
    }

    // 接著下一步真的行棋，牆也要同步過去
    const mover = a.view().game.current === 0 ? a : b;
    const play = legalMoves(mover.view().game)[0];
    expect(play.wall).not.toBe(NO_WALL);
    mover.submit(play);
    await flush();

    expect([...b.view().game.walls]).toEqual([...a.view().game.walls]);
    expect(b.view().game.walls[play.wall]).toBe(1);
    a.dispose();
    b.dispose();
  });
});

describe('CloudSession 房主權限', () => {
  it('房主換盤式，座位數跟著改，客人也看得到', async () => {
    const store = new FakeStore();
    const a = await host(store, '2p4');
    const code = a.view().roomCode!;
    const b = await guest(store, code);
    await flush();

    a.setSetup('4p2');
    await flush();

    expect(a.view().seats).toHaveLength(4);
    expect(b.view().seats).toHaveLength(4);
    expect(b.view().setupId).toBe('4p2');
    a.dispose();
    b.dispose();
  });

  it('不是房主就不能換盤式', async () => {
    const store = new FakeStore();
    const a = await host(store, '2p4');
    const code = a.view().roomCode!;
    const b = await guest(store, code);
    await flush();

    b.setSetup('4p2');
    await flush();

    expect(store.roomOf(code)!.setupId).toBe('2p4');
    a.dispose();
    b.dispose();
  });

  it('房主可以把空位改成電腦', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;

    a.setSeat(1, 'ai', 'easy');
    await flush();

    expect(store.roomOf(code)!.seats[1]).toMatchObject({ kind: 'ai', difficulty: 'easy' });
    expect(a.view().netStatus).toContain('已連線');
    a.dispose();
  });

  it('重新開局會清空棋譜', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    const b = await guest(store, code);
    await flush();

    a.submit(legalMoves(a.view().game)[0]);
    await flush();
    expect(store.movesOf(code)).toHaveLength(1);

    a.reset();
    await flush();

    expect(store.movesOf(code)).toHaveLength(0);
    expect(a.view().game.history).toHaveLength(0);
    expect(b.view().game.history).toHaveLength(0);
    a.dispose();
    b.dispose();
  });

  it('線上對局不給悔棋', async () => {
    const store = new FakeStore();
    const a = await host(store);
    a.undo();
    expect(a.view().canUndo).toBe(false);
    expect(a.view().notice).toContain('悔棋');
    a.dispose();
  });
});

describe('CloudSession 電腦對手', () => {
  it('房主的瀏覽器會代跑電腦座位', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;

    a.setSeat(1, 'ai', 'easy');
    await flush();

    // 0 號是房主自己，先下一步讓輪到電腦
    a.submit(legalMoves(a.view().game)[0]);
    await new Promise((r) => setTimeout(r, 900));

    expect(store.movesOf(code).length).toBeGreaterThanOrEqual(2);
    expect(store.movesOf(code)[1].by).toBe('host-1');
    a.dispose();
  });

  it('不是房主就不會代跑電腦，避免兩邊重複下', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    a.setSeat(1, 'ai', 'easy');
    await flush();
    a.dispose(); // 房主離開，沒有人代跑電腦了

    const b = await guest(store, code, 'guest-1');
    await new Promise((r) => setTimeout(r, 700));

    expect(store.movesOf(code)).toHaveLength(0);
    b.dispose();
  });

  it('II 三人局的破牆棋步（帶 brk）能完整同步到所有玩家', async () => {
    const store = new FakeStore();
    const p0 = await host(store, '3p-ii');
    const code = p0.view().roomCode!;
    const p1 = await guest(store, code, 'guest-1', '玩家二');
    const p2 = await guest(store, code, 'guest-2', '玩家三');
    await flush();

    const sessions = [p0, p1, p2];
    // 先走完布子階段，再下幾步直到盤面上出現可破的牆
    let broke: { brk?: number; wall: number } | null = null;
    for (let step = 0; step < 30 && !broke; step++) {
      const cur = p0.view().game.current;
      const moves = legalMoves(sessions[cur].view().game);
      const breakMove = moves.find((m) => hasBreak(m));
      const chosen = breakMove ?? moves[0];
      sessions[cur].submit(chosen);
      await flush();
      if (breakMove) broke = breakMove;
    }

    expect(broke).not.toBeNull();
    expect(p1.view().game.walls).toEqual(p0.view().game.walls);
    expect(p2.view().game.walls).toEqual(p0.view().game.walls);
    expect(p1.view().game.breaksUsed).toEqual(p0.view().game.breaksUsed);
    expect(p2.view().game.breaksUsed).toEqual(p0.view().game.breaksUsed);
    // 至少有一位玩家用掉了破牆機會
    expect([0, 1, 2].some((p) => breaksLeft(p2.view().game, p) === 0)).toBe(true);

    p0.dispose();
    p1.dispose();
    p2.dispose();
  });
});

describe('房主離開時自動清掉空房', () => {
  it('沒人來、也沒下過棋，房間會跟著消失', async () => {
    const store = new FakeStore();
    const p0 = await host(store);
    const code = p0.view().roomCode!;
    expect(await store.getRoom(code)).not.toBeNull();

    p0.dispose();
    await flush();

    expect(store.deleted).toEqual([code]);
    expect(await store.getRoom(code)).toBeNull();
  });

  it('已經有人加入就不刪——否則對方的畫面會整個消失', async () => {
    const store = new FakeStore();
    const p0 = await host(store);
    const code = p0.view().roomCode!;
    const p1 = await guest(store, code);
    await flush();

    p0.dispose();
    await flush();

    expect(store.deleted).toEqual([]);
    expect(await store.getRoom(code)).not.toBeNull();
    p1.dispose();
  });

  it('下過棋就不刪——那是一局有內容的對局', async () => {
    const store = new FakeStore();
    const p0 = await host(store);
    const code = p0.view().roomCode!;
    const p1 = await guest(store, code);
    await flush();

    const cur = p0.view().game.current;
    const sessions = [p0, p1];
    sessions[cur].submit(legalMoves(p0.view().game)[0]);
    await flush();
    p1.dispose();
    await flush();

    p0.dispose();
    await flush();

    expect(store.deleted).toEqual([]);
    expect(await store.getRoom(code)).not.toBeNull();
  });

  it('不是房主的人離開，不會把別人的房間刪掉', async () => {
    const store = new FakeStore();
    const p0 = await host(store);
    const code = p0.view().roomCode!;
    const p1 = await guest(store, code);
    await flush();

    p1.dispose();
    await flush();

    expect(store.deleted).toEqual([]);
    expect(await store.getRoom(code)).not.toBeNull();
    p0.dispose();
  });
});

describe('房號重複使用時不會繼承舊棋譜', () => {
  it('建房會清掉同房號殘留的孤兒棋譜', async () => {
    const store = new FakeStore();
    // TTL 把舊房間收走了，但它的棋譜還留在同一個房號底下
    store.plantOrphanMoves('ABCD', [
      { i: 0, by: '別人', from: 0, to: 1, wall: 3 },
      { i: 1, by: '別人', from: 1, to: 2, wall: 4 },
    ]);

    const s = new CloudSession({
      store,
      clientId: 'host-1',
      name: '房主',
      intent: { kind: 'create', setupId: '2p4' },
    });
    await flush();
    const code = s.view().roomCode!;
    if (code === 'ABCD') {
      // 真的抽到同一個房號：新局必須從第 0 手開始，不能接著別人的棋譜下
      expect(s.view().game.turn).toBe(0);
    }

    // 不論抽到哪個房號，直接驗 store 的約定：建房等於一份空棋譜
    await store.createRoom('ABCD', {
      setupId: '2p4',
      hostId: 'host-2',
      seats: [],
      moveCount: 0,
    });
    let seen: unknown[] = [];
    store.watchMoves('ABCD', (m) => {
      seen = m;
    })();
    expect(seen).toEqual([]);

    s.dispose();
  });
});

describe('CloudSession 表情貼圖互動', () => {
  it('一方發送表情貼圖，另一方會收到對應的 emote 資訊', async () => {
    const store = new FakeStore();
    const p0 = await host(store);
    const code = p0.view().roomCode!;
    const p1 = await guest(store, code);
    await flush();

    p0.sendEmote('laugh');
    await flush();

    expect(p1.view().emote).toMatchObject({ id: 'laugh', by: 0 });
    p1.sendEmote('fire');
    await flush();
    expect(p0.view().emote).toMatchObject({ id: 'fire', by: 1 });

    p0.dispose();
    p1.dispose();
  });
});

describe('連線不穩時不會讓兩邊互等', () => {
  it('棋步送不出去：收回那一步、講清楚，網路回來後再下一次就成功', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    const b = await guest(store, code);
    await flush();

    store.offline = true;
    const move = legalMoves(a.view().game)[0];
    a.submit(move);
    await flush();

    // 以前：畫面顯示「已經下了、等對手」，對手那邊卻沒收到，兩邊就這樣卡住
    expect(store.movesOf(code)).toHaveLength(0);
    expect(a.view().game.history).toHaveLength(0);
    expect(a.view().game.current).toBe(0);
    expect(a.view().thinking).toBe(false);
    expect(a.view().notice).toMatch(/沒有送出去/);
    expect(b.view().game.history).toHaveLength(0);

    store.offline = false;
    a.submit(move);
    await flush();
    expect(store.movesOf(code)).toHaveLength(1);
    expect(b.view().game.history).toHaveLength(1);
    expect(a.view().notice).toBeNull();
    a.dispose();
    b.dispose();
  });

  it('電腦的棋送不出去：房主的瀏覽器會自己再試，不會一直狂送', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    a.setSeat(1, 'ai', 'easy');
    await flush();
    a.submit(legalMoves(a.view().game)[0]);
    await flush();
    expect(store.movesOf(code)).toHaveLength(1);

    store.offline = true;
    await new Promise((r) => setTimeout(r, 900));
    const tries = store.appendCalls;
    expect(store.movesOf(code)).toHaveLength(1);
    expect(a.view().notice).toMatch(/自動再試/);
    // 失敗後要隔 2 秒以上才重試；900 毫秒內只會試一次
    expect(tries).toBe(2);

    store.offline = false;
    await new Promise((r) => setTimeout(r, 2_800));
    expect(store.movesOf(code).length).toBeGreaterThanOrEqual(2);
    expect(a.view().notice).toBeNull();
    a.dispose();
  }, 10_000);

  it('重新開局送不出去也會講，不會像按了沒反應', async () => {
    const store = new FakeStore();
    const a = await host(store);
    store.offline = true;
    a.reset();
    await flush();
    expect(a.view().notice).toMatch(/重新開局沒有送出去/);
    store.offline = false;
    a.reset();
    await flush();
    expect(a.view().notice).toBeNull();
    a.dispose();
  });
});

describe('有人離開房間', () => {
  it('客人按離開：座位空出來，房主看得到、可以補成電腦繼續下', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    const b = await guest(store, code);
    await flush();
    a.submit(legalMoves(a.view().game)[0]);
    await flush();
    expect(a.view().seats[1].kind).toBe('remote');

    b.dispose();
    await flush();
    expect(store.roomOf(code)!.seats[1]).toMatchObject({ kind: 'open', owner: null });
    expect(a.view().seats[1].kind).toBe('open');
    expect(a.view().host).toBe(true);
    // 棋譜還在：補上電腦就接著下
    expect(store.movesOf(code)).toHaveLength(1);
    a.setSeat(1, 'ai', 'easy');
    await new Promise((r) => setTimeout(r, 900));
    expect(store.movesOf(code).length).toBeGreaterThanOrEqual(2);
    a.dispose();
  });

  it('離開的人用同一個連結回來，會坐回空出來的位子', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    const b = await guest(store, code);
    await flush();
    b.dispose();
    await flush();
    const again = await guest(store, code);
    await flush();
    expect(again.view().seats[1].mine).toBe(true);
    expect(a.view().seats.every((s) => s.kind !== 'open')).toBe(true);
    a.dispose();
    again.dispose();
  });

  it('進不去的人（房間已滿）離開時不會動到別人的座位', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    const b = await guest(store, code);
    const c = await guest(store, code, 'guest-2', '第三人');
    await flush();
    c.dispose();
    await flush();
    expect(store.roomOf(code)!.seats.map((s) => s.owner)).toEqual(['host-1', 'guest-1']);
    a.dispose();
    b.dispose();
  });
});

describe('房間被關閉', () => {
  it('對局中房間消失：一直看得到原因，也不能再下棋', async () => {
    const store = new FakeStore();
    const a = await host(store);
    const code = a.view().roomCode!;
    const b = await guest(store, code);
    await flush();
    a.submit(legalMoves(a.view().game)[0]);
    await flush();

    // 刪房會連棋譜一起清掉；以前緊接著的那次重播會把「房間已經被關閉」洗掉
    await store.deleteRoom(code);
    await flush();
    expect(b.view().notice).toBe('房間已經被關閉');
    expect(b.view().netStatus).toBe('房間已經被關閉');

    const calls = store.appendCalls;
    const mine = legalMoves(b.view().game)[0];
    if (mine) b.submit(mine);
    await flush();
    expect(store.appendCalls).toBe(calls);
    expect(b.view().notice).toBe('房間已經被關閉');
    a.dispose();
    b.dispose();
  });
});
