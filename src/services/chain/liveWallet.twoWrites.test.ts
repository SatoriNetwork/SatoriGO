// Two writes of one page to the wallet list at once: the scan an unlock runs
// writes by itself, while the person does something else.

import { beforeEach, describe, expect, it } from 'vitest';
import { LiveWalletService } from './liveWallet';
import { MemoryStorageAdapter, setStorageForTests } from '../storage';

const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));

describe('two writes to the wallet list at once', () => {
  it('both land', async () => {
    const svc = new LiveWalletService();
    await svc.import(WORDS, 'pw', 'bitcoin-mainnet');
    await svc.import(WORDS, 'pw', 'litecoin-mainnet');
    const [a, b] = await svc.listWallets();

    await Promise.all([svc.renameWallet(a.id, 'Savings'), svc.renameWallet(b.id, 'Spending')]);

    expect((await svc.listWallets()).map((w) => w.name)).toEqual(['Savings', 'Spending']);
  });

  it('a write that failed does not stop the next one', async () => {
    const svc = new LiveWalletService();
    await svc.import(WORDS, 'pw', 'bitcoin-mainnet');
    const [a] = await svc.listWallets();

    await expect(svc.renameWallet('no-such-wallet', 'x')).rejects.toThrow('unknown-wallet');
    await svc.renameWallet(a.id, 'Savings');

    expect((await svc.listWallets()).map((w) => w.name)).toEqual(['Savings']);
  });
});
