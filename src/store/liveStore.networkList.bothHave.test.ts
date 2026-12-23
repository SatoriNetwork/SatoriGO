// The network list where two sets of words under one name, or words and a key, each have their own
// wallets: a pick opens the one of the same words or key, whatever the names and the list's order.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { add, CHAINS, enable, fresh, pick, to, WORDS_A, WORDS_B } from '../test/wordsStore';
import { walletOnChain } from './liveStore';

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

let s: Awaited<ReturnType<typeof fresh>>;
let aMain = '';
let bMain = '';
const aOn = new Map<string, string>();
const bOn = new Map<string, string>();

beforeAll(async () => {
  s = await fresh();
  aMain = await add(s, WORDS_A, 'Savings');
  for (const [, chain] of CHAINS) aOn.set(chain, await enable(s, aMain, chain));
  bMain = await add(s, WORDS_B, 'Spare');
  for (const [, chain] of CHAINS) bOn.set(chain, await enable(s, bMain, chain));
  for (const w of s().wallets.filter((x) => x.name.startsWith('Spare'))) await s().renameWallet(w.id, w.name.replace('Spare', 'Savings'));
  await s().loadWallets();
}, 180_000);

const whose = (id: string) => ([aMain, ...aOn.values()].includes(id) ? 'A' : [bMain, ...bOn.values()].includes(id) ? 'B' : '?');

describe('each has its own: from B it opens B', () => {
  it.each(CHAINS)('%s', async (_label, chain) => {
    expect(whose((await pick(s, bMain, chain)).id)).toBe('B');
  });
});

describe('each has its own: from A it opens A', () => {
  it.each(CHAINS)('%s', async (_label, chain) => {
    expect(whose((await pick(s, aMain, chain)).id)).toBe('A');
  });
});

describe('a group is proof only once B has one', () => {
  it('B that added Monero before A existed is not given A\'s Zcash', async () => {
    s = await fresh();
    const b = await add(s, WORDS_B, 'Other');
    await enable(s, b, 'xmr:mainnet');
    const a = await add(s, WORDS_A, 'Savings');
    await enable(s, a, 'zec:mainnet');
    await s().renameWallet(b, 'Savings');
    await s().loadWallets();
    await to(s, b);
    expect((await pick(s, b, 'zec:mainnet')).id).toBe(b);
  }, 120_000);
});

// B listed first, and on every chain before A was made: the first wallet of the name on a chain is B's.
describe('the list order turned round', () => {
  const a = new Map<string, string>();
  const b = new Map<string, string>();
  let aFirst: string;
  let bFirst: string;

  beforeAll(async () => {
    s = await fresh();
    bFirst = await add(s, WORDS_B, 'Spare');
    for (const [, chain] of CHAINS) b.set(chain, await enable(s, bFirst, chain));
    aFirst = await add(s, WORDS_A, 'Savings');
    for (const [, chain] of CHAINS) a.set(chain, await enable(s, aFirst, chain));
    for (const w of s().wallets.filter((x) => x.name.startsWith('Spare'))) await s().renameWallet(w.id, w.name.replace('Spare', 'Savings'));
    await s().loadWallets();
  }, 180_000);

  it.each(CHAINS)('%s: from A it opens A, from B it opens B', async (_label, chain) => {
    expect((await pick(s, aFirst, chain)).id).toBe(a.get(chain));
    expect((await pick(s, bFirst, chain)).id).toBe(b.get(chain));
  });
});

describe('the same words with a passphrase, beside those without', () => {
  it('are another wallet: offered Add, never opened for each other', async () => {
    s = await fresh();
    const plain = await add(s, WORDS_A, 'Savings');
    const plainBtc = await enable(s, plain, 'bitcoin-mainnet');
    await s().importWallet(WORDS_A, '', 'Savings', 'mainnet', 'TREZOR');
    await s().loadWallets();
    const spiced = s().activeWalletId;
    expect(walletOnChain(s().wallets, 'bitcoin-mainnet')).toBeNull();
    const spicedBtc = await enable(s, spiced, 'bitcoin-mainnet');
    expect(spicedBtc).not.toBe(plainBtc);
    expect((await pick(s, spiced, 'bitcoin-mainnet')).id).toBe(spicedBtc);
    expect((await pick(s, plain, 'bitcoin-mainnet')).id).toBe(plainBtc);
  }, 120_000);
});

describe('a single key named like a wallet of words', () => {
  const KEY = '0'.repeat(63) + '1';

  it('is offered its own Add on coins and EVM, never the words\' wallet, and finds what it added', async () => {
    s = await fresh();
    const words = await add(s, WORDS_A, 'Savings');
    const wordsOn = new Map<string, string>();
    for (const [, chain] of CHAINS) wordsOn.set(chain, await enable(s, words, chain));
    await s().importPrivateKeyWallet(KEY, '', 'Savings', 'mainnet');
    await s().loadWallets();
    const key = s().activeWalletId;
    for (const [label, chain] of CHAINS) {
      await to(s, key);
      expect(walletOnChain(s().wallets, chain), label).toBeNull();
      await s().switchChain(chain);
      expect(s().activeWalletId, label).toBe(key);
    }
    for (const chain of ['xmr:mainnet', 'zec:mainnet', 'tao:mainnet', 'neb:mainnet']) {
      const answer = await s().enableChain(chain, '');
      expect(answer.error, chain).toMatch(/can only be added to a wallet made from a recovery phrase/);
    }
    const keyBase = await enable(s, key, 'evm:base');
    const keyBtc = await enable(s, key, 'bitcoin-mainnet');
    for (const id of [key, keyBase, keyBtc]) {
      expect((await pick(s, id, 'bitcoin-mainnet')).id).toBe(keyBtc);
      expect((await pick(s, id, 'evm:base')).id).toBe(keyBase);
      expect((await pick(s, id, 'evrmore-mainnet')).id).toBe(key);
    }
    expect((await pick(s, words, 'evm:base')).id).toBe(wordsOn.get('evm:base'));
  }, 180_000);
});

