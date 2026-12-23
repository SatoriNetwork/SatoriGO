// The network list, with two sets of words under one name: A has wallets on every chain, B only its
// first. Picking a chain on B offers B an Add and never opens A's.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { add, CHAINS, enable, fresh, pick, to, WORDS_A, WORDS_B } from '../test/wordsStore';
import { headerWalletName, walletOnChain } from './liveStore';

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
const aOn = new Map<string, { id: string; address: string }>();

beforeAll(async () => {
  s = await fresh();
  aMain = await add(s, WORDS_A, 'Savings');
  for (const [, chain] of CHAINS) {
    const id = await enable(s, aMain, chain);
    aOn.set(chain, { id, address: s().wallets.find((w) => w.id === id)!.address });
  }
  bMain = await add(s, WORDS_B, 'Savings');
}, 180_000);

const whose = (id: string) => (id === bMain ? 'B' : [aMain, ...[...aOn.values()].map((a) => a.id)].includes(id) ? "A's" : '?');

describe('B has no wallet on the chain, A has: picking it must not open A', () => {
  it.each(CHAINS)('%s', async (_label, chain) => {
    await to(s, bMain);
    const offeredAdd = walletOnChain(s().wallets, chain) === null;
    const open = await pick(s, bMain, chain);
    expect({
      offeredAdd,
      opens: whose(open.id),
      showsAsAddress: open.address === aOn.get(chain)!.address,
      header: headerWalletName(open),
    }).toEqual({ offeredAdd: true, opens: 'B', showsAsAddress: false, header: 'Savings' });
  });

  it('B can Add its own Litecoin, and it is not A\'s that opens', async () => {
    await to(s, bMain);
    expect(await s().enableChain('litecoin-mainnet', '')).toEqual({ ok: true });
    await s().loadWallets();
    const now = s().wallets.find((w) => w.id === s().activeWalletId)!;
    expect({ opens: whose(now.id), showsAsAddress: now.address === aOn.get('litecoin-mainnet')!.address }).toEqual({
      opens: '?',
      showsAsAddress: false,
    });
  });
});

describe('after that pick', () => {
  it('Bitcoin, then back to Evrmore, ends on B again', async () => {
    await pick(s, bMain, 'bitcoin-mainnet');
    await s().switchChain('evrmore-mainnet');
    expect(whose(s().activeWalletId)).toBe('B');
  });
});
