import { describe, expect, it } from 'vitest';
import { Matchmaker } from '../src/session/matchmaker';
import { FakeStore } from './fake-store';

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('Matchmaker 快速配對', () => {
  it('雙人盤式：A 開等待房後，B 自動加入並清出佇列，雙方配對成功', async () => {
    const store = new FakeStore();
    const mmA = new Matchmaker({ store, clientId: 'player-a' });
    const mmB = new Matchmaker({ store, clientId: 'player-b' });

    await mmA.start('2p-ii', '玩家A');
    await flush();

    const snapA1 = mmA.snapshot();
    expect(snapA1.status).toBe('searching');
    expect(snapA1.code).toMatch(/^[A-Z0-9]{4}$/);
    expect(snapA1.playersFound).toBe(1);
    expect(snapA1.playersNeeded).toBe(2);
    expect(store.roomOf(snapA1.code!)?.queue).toBe('2p-ii');

    await mmB.start('2p-ii', '玩家B');
    await flush();

    const snapA2 = mmA.snapshot();
    const snapB2 = mmB.snapshot();
    expect(snapA2.status).toBe('matched');
    expect(snapB2.status).toBe('matched');
    expect(snapA2.code).toBe(snapB2.code);
    // 滿員後 queue 已清空，不會再被第三個人搜到
    expect(store.roomOf(snapA2.code!)?.queue).toBe('');

    const codeA = mmA.consumeMatchedCode();
    const codeB = mmB.consumeMatchedCode();
    expect(codeA).toBe(snapA2.code);
    expect(codeB).toBe(snapA2.code);
    // consumeMatchedCode 不會把房間刪掉
    expect(store.roomOf(codeA!)).not.toBeNull();

    mmA.dispose();
    mmB.dispose();
  });

  it('三人盤式：要等滿三個人才算配對完成', async () => {
    const store = new FakeStore();
    const mm1 = new Matchmaker({ store, clientId: 'p1' });
    const mm2 = new Matchmaker({ store, clientId: 'p2' });
    const mm3 = new Matchmaker({ store, clientId: 'p3' });

    await mm1.start('3p-ii', '一號');
    await flush();
    expect(mm1.snapshot().playersFound).toBe(1);
    expect(mm1.snapshot().playersNeeded).toBe(3);

    await mm2.start('3p-ii', '二號');
    await flush();
    expect(mm1.snapshot().status).toBe('searching');
    expect(mm2.snapshot().status).toBe('searching');
    expect(mm1.snapshot().playersFound).toBe(2);
    expect(mm2.snapshot().code).toBe(mm1.snapshot().code);

    await mm3.start('3p-ii', '三號');
    await flush();
    expect(mm1.snapshot().status).toBe('matched');
    expect(mm2.snapshot().status).toBe('matched');
    expect(mm3.snapshot().status).toBe('matched');
    expect(mm3.snapshot().code).toBe(mm1.snapshot().code);

    mm1.dispose();
    mm2.dispose();
    mm3.dispose();
  });

  it('會跳過心跳超過 45 秒的僵屍等待房', async () => {
    const store = new FakeStore();
    let clock = 1_000_000;
    await store.createRoom('DEAD', {
      setupId: '2p-ii',
      hostId: 'ghost',
      seats: [
        { kind: 'human', owner: 'ghost', name: '幽靈', difficulty: null },
        { kind: 'open', owner: null, name: '', difficulty: null },
      ],
      moveCount: 0,
      queue: '2p-ii',
      heartbeat: clock - 60_000,
    });

    const mm = new Matchmaker({ store, clientId: 'fresh-player', now: () => clock });
    await mm.start('2p-ii', '新玩家');
    await flush();

    expect(mm.snapshot().status).toBe('searching');
    expect(mm.snapshot().code).not.toBe('DEAD');
    mm.dispose();
  });

  it('同時開房時，房號較大的一方在重查後會併入對方房間，不會兩邊乾等', async () => {
    const store = new FakeStore();
    const clock = 1_000_000;

    const mmB = new Matchmaker({
      store,
      clientId: 'host-b',
      now: () => clock,
      recheckMs: 25,
      heartbeatMs: 5_000,
    });
    // 先讓 B 開房，再放進一間同時建立、字典序更小的等待房（模擬競態條件）
    await mmB.start('2p-ii', 'B');
    await flush();
    const codeB = mmB.snapshot().code!;
    expect(mmB.snapshot().status).toBe('searching');

    await store.createRoom('0000', {
      setupId: '2p-ii',
      hostId: 'host-0',
      seats: [
        { kind: 'human', owner: 'host-0', name: 'Zero', difficulty: null },
        { kind: 'open', owner: null, name: '', difficulty: null },
      ],
      moveCount: 0,
      queue: '2p-ii',
      heartbeat: clock,
    });

    await new Promise((r) => setTimeout(r, 70));

    expect(mmB.snapshot().status).toBe('matched');
    expect(mmB.snapshot().code).toBe('0000');
    expect(store.deleted).toContain(codeB);

    mmB.dispose();
  });

  it('取消配對時會把還只有自己一人的空等待房刪掉', async () => {
    const store = new FakeStore();
    const mm = new Matchmaker({ store, clientId: 'host-cancel' });

    await mm.start('2p-ii', '取消測試');
    await flush();
    const code = mm.snapshot().code!;
    expect(store.roomOf(code)).not.toBeNull();

    await mm.cancel();
    expect(mm.snapshot().status).toBe('idle');
    expect(store.roomOf(code)).toBeNull();
    expect(store.deleted).toContain(code);
  });
});
