import { describe, expect, it } from 'vitest';
import { parseEmulator } from '../src/net/firestore-store';

describe('模擬器位址', () => {
  it('只寫主機就用預設埠', () => {
    expect(parseEmulator('localhost')).toEqual({ host: 'localhost', firestorePort: 8080, authPort: 9099 });
  });

  it('預設埠被別的模擬器佔走時可以自己指定', () => {
    expect(parseEmulator('127.0.0.1:8180:9199')).toEqual({ host: '127.0.0.1', firestorePort: 8180, authPort: 9199 });
  });

  it('寫錯的埠退回預設值，不會連到奇怪的地方', () => {
    expect(parseEmulator('localhost:abc:99999')).toEqual({ host: 'localhost', firestorePort: 8080, authPort: 9099 });
  });
});
