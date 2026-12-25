// A renamed wallet takes along the names the app made from its old one for other networks of the same
// words or key. Every other name stays. The names here are the ones the app's own Add makes.
import { describe, expect, it, vi } from 'vitest';
import { add, CHAINS, enable, fresh, WORDS_A, WORDS_B } from '../test/wordsStore';
import { getStorage } from '../services/storage';

vi.mock('../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chain/engine')>();
  return {
    ...actual,
    loadEvmModules: async () => await import('../services/chain/evm'),
    loadMoneroModules: async () => ({ ...(await import('../services/chain/monero')), deleteMoneroCache: async () => {}, deleteAllMoneroCaches: async () => {} }),
  };
});
vi.mock('../services/gateway', () => ({
  GATEWAY_URL: 'https://gw.test',
  HAS_GATEWAY: true,
  GATEWAY_CLIENT_TOKEN: 'sgw_test',
  gatewayUrl: () => 'https://gw.test',
  gatewayHeaders: () => ({}),
}));

vi.setConfig({ testTimeout: 180_000 });

const RVN = 'ravencoin-mainnet';
/** A key made for this test. */
const KEY = '11'.repeat(32);

type S = Awaited<ReturnType<typeof fresh>>;
const names = (s: S) => s().wallets.map((w) => w.name);
async function rename(s: S, id: string, name: string) {
  expect(await s().renameWallet(id, name)).toBeUndefined();
}

describe('a renamed wallet', () => {
  it('takes along the name made from its old one on every network, in one write', async () => {
    const s = await fresh();
    const main = await add(s, WORDS_A, 'Wallet 1');
    for (const [, chain] of CHAINS) await enable(s, main, chain);
    const writes = vi.spyOn(getStorage(), 'set');
    await rename(s, main, '  Main ');
    expect(writes.mock.calls.filter(([key]) => key === 'liveWallets')).toHaveLength(1);
    writes.mockRestore();
    expect(names(s)).toEqual([
      'Main',
      'Main (Ravencoin)',
      'Main (Bitcoin)',
      'Main (Litecoin)',
      'Main (Dogecoin)',
      'Main (EVM)',
      'Main (Monero)',
      'Main (Zcash)',
      'Main (Bittensor)',
      'Main (NEB)',
    ]);
  });

  it('of a private key takes its names along too', async () => {
    const s = await fresh();
    await s().importPrivateKeyWallet(KEY, '', 'Cold', 'mainnet');
    await s().loadWallets();
    const main = s().activeWalletId;
    await enable(s, main, RVN);
    await enable(s, main, 'evm:base');
    await rename(s, main, 'Main');
    expect(names(s)).toEqual(['Main', 'Main (Ravencoin)', 'Main (EVM)']);
  });

  it('leaves the wallets of other words, under the same names as they are', async () => {
    const s = await fresh();
    const a = await add(s, WORDS_A, 'Wallet 1');
    await enable(s, a, RVN);
    const b = await add(s, WORDS_B, 'Wallet 1');
    await enable(s, b, RVN);
    await rename(s, a, 'Main');
    expect(names(s)).toEqual(['Main', 'Main (Ravencoin)', 'Wallet 1', 'Wallet 1 (Ravencoin)']);
  });

  it('leaves a name the person chose, and one that is not what its own network would be given', async () => {
    const s = await fresh();
    const main = await add(s, WORDS_A, 'Wallet 1');
    const ravencoin = await enable(s, main, RVN);
    const bitcoin = await enable(s, main, 'bitcoin-mainnet');
    const evm = await enable(s, main, 'evm:base');
    const zcash = await enable(s, main, 'zec:mainnet');
    await rename(s, ravencoin, 'Savings');
    await rename(s, bitcoin, 'Wallet 1 (Ravencoin)');
    await rename(s, evm, 'Wallet 1 (evm)');
    await rename(s, zcash, 'Wallet 1 (Zcash) 2');
    await rename(s, main, 'Main');
    expect(names(s)).toEqual(['Main', 'Savings', 'Wallet 1 (Ravencoin)', 'Wallet 1 (evm)', 'Wallet 1 (Zcash) 2']);
  });

  it('that is the Ravencoin one changes no other', async () => {
    const s = await fresh();
    const main = await add(s, WORDS_A, 'Wallet 1');
    const ravencoin = await enable(s, main, RVN);
    await enable(s, main, 'evm:base');
    await rename(s, ravencoin, 'Coins');
    expect(names(s)).toEqual(['Wallet 1', 'Coins', 'Wallet 1 (EVM)']);
  });

  it('to nothing changes no name', async () => {
    const s = await fresh();
    const main = await add(s, WORDS_A, 'Wallet 1');
    await enable(s, main, RVN);
    await rename(s, main, '   ');
    expect(names(s)).toEqual(['Wallet 1', 'Wallet 1 (Ravencoin)']);
  });

  it('to a name another wallet has is given it all the same', async () => {
    const s = await fresh();
    await add(s, WORDS_B, 'Main (Ravencoin)');
    const main = await add(s, WORDS_A, 'Wallet 1');
    await enable(s, main, RVN);
    await rename(s, main, 'Main');
    expect(names(s)).toEqual(['Main (Ravencoin)', 'Main', 'Main (Ravencoin)']);
  });
});
