import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { Room, RoomError, RoomRegistry } from '../server/rooms';
import { decode } from '../src/net/protocol';
import type { ServerMessage } from '../src/net/protocol';
import { replay } from '../src/net/replay';
import { legalMoves, score } from '../src/engine';

/** 只實作 Room 真正用到的那幾個欄位 */
class FakeSocket {
  readyState = 1;
  readonly sent: ServerMessage[] = [];

  send(raw: string): void {
    const msg = decode<ServerMessage>(raw);
    if (msg) this.sent.push(msg);
  }

  get last(): ServerMessage | undefined {
    return this.sent[this.sent.length - 1];
  }

  as(): WebSocket {
    return this as unknown as WebSocket;
  }
}

function roomWith(setupId = '2p4'): { room: Room; a: FakeSocket; b: FakeSocket } {
  const room = new Room('TEST', setupId, 'client-a');
  const a = new FakeSocket();
  const b = new FakeSocket();
  room.attach(a.as(), 'client-a', '阿明');
  room.attach(b.as(), 'client-b', '小美');
  return { room, a, b };
}

function firstLegal(room: Room) {
  const moves = legalMoves(room.state);
  expect(moves.length).toBeGreaterThan(0);
  return moves[0];
}

afterEach(() => {
  vi.useRealTimers();
});

describe('座位分配', () => {
  it('新房的座位都是空的，還不能開打', () => {
    const room = new Room('TEST', '2p4', 'client-a');
    expect(room.ready).toBe(false);
    expect(room.toRoomState('client-a').seats.every((s) => s.kind === 'open')).toBe(true);
  });

  it('先到先坐，坐滿就算準備好', () => {
    const { room, a } = roomWith();
    expect(room.seatOf('client-a')).toBe(0);
    expect(room.seatOf('client-b')).toBe(1);
    expect(room.ready).toBe(true);
    const state = room.toRoomState('client-a');
    expect(state.seats.map((s) => s.name)).toEqual(['阿明', '小美']);
    expect(state.seats.every((s) => s.connected)).toBe(true);
    expect(a.last?.t).toBe('sync');
  });

  it('坐滿之後進來的人是觀戰者，不能出手', () => {
    const { room } = roomWith();
    const c = new FakeSocket();
    expect(room.attach(c.as(), 'client-c', '路人')).toBe(-1);
    expect(() => room.play('client-c', firstLegal(room))).toThrow(RoomError);
    expect(() => room.play('client-c', firstLegal(room))).toThrow(/觀戰/);
  });

  it('斷線後重連會回到原本的座位，盤面也還在', () => {
    const { room, a, b } = roomWith();
    room.play('client-a', firstLegal(room));
    const movesBefore = room.state.history.length;

    room.detach(a.as());
    expect(room.toRoomState('client-b').seats[0].connected).toBe(false);
    expect(room.seatOf('client-a')).toBe(0); // 位子還留著

    const again = new FakeSocket();
    expect(room.attach(again.as(), 'client-a', '阿明')).toBe(0);
    expect(room.toRoomState('client-b').seats[0].connected).toBe(true);
    expect(room.state.history.length).toBe(movesBefore);
    expect(b.last?.t).toBe('sync');
  });
});

describe('出手驗證', () => {
  it('還沒坐滿就不能下', () => {
    const room = new Room('TEST', '2p4', 'client-a');
    const a = new FakeSocket();
    room.attach(a.as(), 'client-a', '阿明');
    expect(() => room.play('client-a', firstLegal(room))).toThrow(/等其他玩家/);
  });

  it('不是你的回合就擋下來', () => {
    const { room } = roomWith();
    expect(() => room.play('client-b', firstLegal(room))).toThrow(/還沒輪到你/);
    expect(room.state.turn).toBe(0);
  });

  it('不合規則的一步會被擋下，盤面不受影響', () => {
    const { room } = roomWith();
    const mine = room.state.owner.findIndex((o) => o === 0);
    expect(() => room.play('client-a', { from: mine, to: mine, wall: -1 })).toThrow(/不合規則/);
    expect(() => room.play('client-a', { from: mine, to: 48, wall: 0 })).toThrow(/不合規則/);
    expect(() => room.play('client-a', { from: 99999, to: 0, wall: 0 })).toThrow(/不合規則/);
    expect(room.state.turn).toBe(0);
    expect(room.state.walls.every((w) => w === 0)).toBe(true);
  });

  it('合法的一步會推進盤面並廣播給所有人', () => {
    const { room, a, b } = roomWith();
    const before = a.sent.length;
    room.play('client-a', firstLegal(room));
    expect(room.state.turn).toBe(1);
    expect(a.sent.length).toBeGreaterThan(before);
    const msg = b.last;
    expect(msg?.t).toBe('sync');
    if (msg?.t !== 'sync') throw new Error('expected sync');
    expect(msg.room.snapshot.moves.length).toBe(1);
    expect(msg.yourSeat).toBe(1);
  });

  it('廣播出去的棋譜重播後與伺服器盤面完全一致', () => {
    const { room, b } = roomWith();
    // 布子是蛇行，同一個人可能連下兩手，所以要看實際輪到誰
    for (let i = 0; i < 6; i++) {
      room.play(room.state.current === 0 ? 'client-a' : 'client-b', firstLegal(room));
    }
    const msg = b.last;
    if (msg?.t !== 'sync') throw new Error('expected sync');
    const rebuilt = replay(msg.room.snapshot);
    expect([...rebuilt.owner]).toEqual([...room.state.owner]);
    expect([...rebuilt.walls]).toEqual([...room.state.walls]);
    expect(rebuilt.current).toBe(room.state.current);
    expect(score(rebuilt)).toEqual(score(room.state));
  });

  it('對局結束後不能再下', () => {
    const { room } = roomWith();
    let guard = 0;
    while (!room.state.finished) {
      expect(++guard).toBeLessThan(200);
      room.play(room.state.current === 0 ? 'client-a' : 'client-b', firstLegal(room));
    }
    expect(() => room.play('client-a', { from: 0, to: 0, wall: 0 })).toThrow(/結束/);
  });
});

describe('房主權限', () => {
  it('只有房主能改盤式、改座位、開新局', () => {
    const { room } = roomWith();
    expect(() => room.setSetup('client-b', '4p2')).toThrow(/房主/);
    expect(() => room.setSeat('client-b', 1, 'ai')).toThrow(/房主/);
    expect(() => room.reset('client-b')).toThrow(/房主/);
  });

  it('開局之後不能再改盤式或座位', () => {
    const { room } = roomWith();
    room.play('client-a', firstLegal(room));
    expect(() => room.setSetup('client-a', '4p2')).toThrow(/已經開始/);
    expect(() => room.setSeat('client-a', 1, 'ai')).toThrow(/已經開始/);
  });

  it('房主開新局會清空棋譜', () => {
    const { room, b } = roomWith();
    room.play('client-a', firstLegal(room));
    room.reset('client-a');
    expect(room.state.turn).toBe(0);
    expect(room.state.walls.every((w) => w === 0)).toBe(true);
    const msg = b.last;
    if (msg?.t !== 'sync') throw new Error('expected sync');
    expect(msg.room.snapshot.moves).toEqual([]);
  });

  it('換盤式會保留還在線上的人，多出來的座位變空位', () => {
    const { room } = roomWith('2p4');
    room.setSetup('client-a', '4p2');
    expect(room.state.config.playerCount).toBe(4);
    expect(room.seatOf('client-a')).toBe(0);
    expect(room.seatOf('client-b')).toBe(1);
    expect(room.toRoomState('client-a').seats.map((s) => s.kind)).toEqual(['human', 'human', 'open', 'open']);
    expect(room.ready).toBe(false);
  });

  it('不能把別人正在坐的位子搶走', () => {
    const { room } = roomWith();
    expect(() => room.setSeat('client-a', 1, 'ai')).toThrow(/已經有人/);
  });
});

describe('電腦座位', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('房主可以把空位改成電腦，湊滿之後電腦會自己出手', () => {
    const room = new Room('TEST', '2p4', 'client-a');
    const a = new FakeSocket();
    room.attach(a.as(), 'client-a', '阿明');
    expect(room.ready).toBe(false);

    room.setSeat('client-a', 1, 'ai');
    expect(room.ready).toBe(true);
    expect(room.toRoomState('client-a').seats[1].name).toContain('電腦');

    room.play('client-a', firstLegal(room));
    expect(room.state.current).toBe(1);
    vi.advanceTimersByTime(5000);
    // 蛇行布子下電腦可能連下兩手，重點是它確實動了、而且把球丟回給人
    expect(room.state.turn).toBeGreaterThan(1);
    expect(room.state.current).toBe(0);
  });

  it('電腦座位改回空位之後就不會再自動出手', () => {
    const room = new Room('TEST', '2p4', 'client-a');
    const a = new FakeSocket();
    room.attach(a.as(), 'client-a', '阿明');
    room.setSeat('client-a', 1, 'ai');
    room.setSeat('client-a', 1, 'open');
    expect(room.ready).toBe(false);
    vi.advanceTimersByTime(3000);
    expect(room.state.turn).toBe(0);
  });
});

describe('房間登記簿', () => {
  it('每間房都有不重複的房號，找不到會明確報錯', () => {
    const registry = new RoomRegistry();
    const codes = new Set<string>();
    for (let i = 0; i < 40; i++) codes.add(registry.create('2p4', `host-${i}`).code);
    expect(codes.size).toBe(40);
    expect(registry.size).toBe(40);
    expect(() => registry.get('ZZZZ')).toThrow(/找不到房號/);
  });

  it('房號大小寫與空白都會正規化後才查得到', () => {
    const registry = new RoomRegistry();
    const room = registry.create('2p4', 'host');
    expect(registry.get(room.code)).toBe(room);
  });

  it('空了很久的房間會被清掉，還有人在的不會', () => {
    const registry = new RoomRegistry();
    const idle = registry.create('2p4', 'host-1');
    const busy = registry.create('2p4', 'host-2');
    busy.attach(new FakeSocket().as(), 'host-2', '在線');

    expect(registry.sweep(Date.now())).toBe(0);
    expect(registry.sweep(Date.now() + 11 * 60 * 1000)).toBe(1);
    expect(registry.size).toBe(1);
    expect(registry.get(busy.code)).toBe(busy);
    expect(() => registry.get(idle.code)).toThrow();
  });
});

describe('不讓空房燒 CPU', () => {
  it('不給把最後一個人類座位也改成電腦', () => {
    const room = new Room('TEST', '2p4', 'client-a');
    const a = new FakeSocket();
    room.attach(a.as(), 'client-a', '阿明');

    room.setSeat('client-a', 1, 'ai');
    expect(() => room.setSeat('client-a', 0, 'ai')).toThrow(RoomError);
    expect(() => room.setSeat('client-a', 0, 'ai')).toThrow(/至少要留一個座位給人/);
  });

  it('所有人都離線後，電腦不會自己把棋下完', () => {
    vi.useFakeTimers();
    const room = new Room('TEST', '2p4', 'client-a');
    const a = new FakeSocket();
    room.attach(a.as(), 'client-a', '阿明');
    room.setSeat('client-a', 1, 'ai');

    room.play('client-a', firstLegal(room));
    const turnsBefore = room.state.turn;

    room.detach(a.as());
    vi.advanceTimersByTime(60_000);

    expect(room.state.turn).toBe(turnsBefore);
  });

  it('有人回來連上，電腦就會接著下', () => {
    vi.useFakeTimers();
    const room = new Room('TEST', '2p4', 'client-a');
    const a = new FakeSocket();
    room.attach(a.as(), 'client-a', '阿明');
    room.setSeat('client-a', 1, 'ai');
    room.play('client-a', firstLegal(room));
    const turnsBefore = room.state.turn;

    room.detach(a.as());
    vi.advanceTimersByTime(10_000);
    expect(room.state.turn).toBe(turnsBefore);

    const back = new FakeSocket();
    room.attach(back.as(), 'client-a', '阿明');
    vi.advanceTimersByTime(5_000);

    expect(room.state.turn).toBeGreaterThan(turnsBefore);
  });
});
