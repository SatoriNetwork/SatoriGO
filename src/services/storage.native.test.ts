// The native app's storage adapter (the iOS shell), tested against plain fakes
// of its two backing stores. What must hold: the vault lives in the secure
// store and NOWHERE else, and a vault read that fails is never mistaken for
// "no wallet here".
import { describe, expect, it } from 'vitest';
import type { StringStore } from '../platform/types';
import { getStorage, NativeStorageAdapter, setStorageForTests } from './storage';

class FakeStore implements StringStore {
  map = new Map<string, string>();
  failReads = false;
  async get(key: string): Promise<string | null> {
    if (this.failReads) throw new Error('Keychain read failed (-25308)');
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  async set(key: string, value: string): Promise<void> {
    this.map.set(key, value);
  }
  async remove(key: string): Promise<void> {
    this.map.delete(key);
  }
  async keys(): Promise<string[]> {
    return [...this.map.keys()];
  }
}

function make() {
  const secure = new FakeStore();
  const plain = new FakeStore();
  return { secure, plain, storage: new NativeStorageAdapter(secure, plain) };
}

const VAULT = { version: 2, wallets: [{ id: 'w1', vault: 'ciphertext' }], activeId: 'w1' };

describe('NativeStorageAdapter: where each key lives', () => {
  it('keeps the vault in the secure store, under the frozen prefix', async () => {
    const { secure, plain, storage } = make();
    await storage.set('liveWallets', VAULT);

    expect(JSON.parse(secure.map.get('evrdemo:liveWallets')!)).toEqual(VAULT);
    expect(plain.map.size).toBe(0);
    await expect(storage.get('liveWallets')).resolves.toEqual(VAULT);
  });

  it('keeps the legacy vault key in the secure store too', async () => {
    const { secure, plain, storage } = make();
    await storage.set('liveWallet', { legacy: true });

    expect(secure.map.has('evrdemo:liveWallet')).toBe(true);
    expect(plain.map.size).toBe(0);
  });

  it('keeps everything else in the plain store and out of the secure one', async () => {
    const { secure, plain, storage } = make();
    await storage.set('settings', { theme: 'dark' });
    await storage.set('autoLockMinutes', 5);

    expect(secure.map.size).toBe(0);
    expect(JSON.parse(plain.map.get('evrdemo:settings')!)).toEqual({ theme: 'dark' });
    await expect(storage.get('autoLockMinutes')).resolves.toBe(5);
  });

  it('a vault written and then removed leaves nothing behind in either store', async () => {
    const { secure, plain, storage } = make();
    await storage.set('liveWallets', VAULT);
    await storage.remove('liveWallets');

    expect(secure.map.size).toBe(0);
    expect(plain.map.size).toBe(0);
    await expect(storage.get('liveWallets')).resolves.toBeUndefined();
  });
});

describe('NativeStorageAdapter: a failed vault read is not an empty wallet', () => {
  it('rejects when the secure store cannot be read', async () => {
    const { secure, storage } = make();
    await storage.set('liveWallets', VAULT);
    secure.failReads = true;

    await expect(storage.get('liveWallets')).rejects.toThrow(/Keychain read failed/);
  });

  it('rejects when the stored vault does not parse, and leaves it in place', async () => {
    const { secure, storage } = make();
    secure.map.set('evrdemo:liveWallets', '{"version":2,"wallets":[');

    await expect(storage.get('liveWallets')).rejects.toThrow(/could not be read/);
    expect(secure.map.get('evrdemo:liveWallets')).toBe('{"version":2,"wallets":[');
  });

  it('a missing vault reads as undefined (a fresh install)', async () => {
    const { storage } = make();
    await expect(storage.get('liveWallets')).resolves.toBeUndefined();
  });

  it('a cache value that does not parse reads as absent', async () => {
    const { plain, storage } = make();
    plain.map.set('evrdemo:balanceCache', 'not json');
    await expect(storage.get('balanceCache')).resolves.toBeUndefined();
  });
});

describe('NativeStorageAdapter: the serialization boundary', () => {
  it('never hands two readers the same object', async () => {
    const { storage } = make();
    await storage.set('liveWallets', VAULT);
    const a = await storage.get<typeof VAULT>('liveWallets');
    const b = await storage.get<typeof VAULT>('liveWallets');

    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    a!.wallets.push({ id: 'w2', vault: 'x' });
    await expect(storage.get('liveWallets')).resolves.toEqual(VAULT);
  });
});

describe('NativeStorageAdapter: keys and clearNamespace', () => {
  it('lists keys from both stores without the prefix, and only this namespace', async () => {
    const { secure, plain, storage } = make();
    await storage.set('liveWallets', VAULT);
    await storage.set('settings', {});
    plain.map.set('someone-elses-key', '1');
    secure.map.set('other:item', '1');

    expect((await storage.keys()).sort()).toEqual(['liveWallets', 'settings']);
  });

  it('clearNamespace removes this namespace from both stores and nothing else', async () => {
    const { secure, plain, storage } = make();
    await storage.set('liveWallets', VAULT);
    await storage.set('settings', {});
    plain.map.set('someone-elses-key', '1');
    secure.map.set('other:item', '1');

    await storage.clearNamespace();

    expect([...plain.map.keys()]).toEqual(['someone-elses-key']);
    expect([...secure.map.keys()]).toEqual(['other:item']);
  });
});

describe('getStorage outside a native build', () => {
  it('is never the native adapter (tests and extension builds have __NATIVE__ false)', () => {
    setStorageForTests(null as never);
    expect(getStorage()).not.toBeInstanceOf(NativeStorageAdapter);
    setStorageForTests(null as never);
  });
});
