import { beforeAll, describe, expect, it, vi } from 'vitest';
import { LiveWalletService, type WalletEntry } from '../chain/liveWallet';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../storage';
import type { ElectrumClient } from '../chain/electrumTypes';
import { buildWatch, type WatchChannel, type WatchGroup, type WatchSources } from './watch';

// The test config leaves these engines out; a wallet of every kind needs them.
vi.mock('../chain/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../chain/engine')>()),
  loadEvmModules: async () => import('../chain/evm'),
  loadMoneroModules: async () => ({ ...(await import('../chain/monero')), deleteMoneroCache: async () => {}, deleteAllMoneroCaches: async () => {} }),
}));
vi.mock('../gateway', () => ({
  GATEWAY_URL: 'https://gw.test',
  HAS_GATEWAY: true,
  GATEWAY_CLIENT_TOKEN: 'sgw_test',
  gatewayUrl: () => 'https://gw.test',
  gatewayHeaders: () => ({ 'X-Satori-Client': 'sgw_test' }),
}));

const offline = {
  connect: async () => {},
  isConnected: () => false,
  endpoint: () => 'wss://fake',
  close: () => {},
  request: async () => {
    throw new Error('no network in unit tests');
  },
} as unknown as ElectrumClient;

// Published test phrase and key: never funded here.
const PHRASE = 'test test test test test test test test test test test junk';
const WIF_HEX = '0c28fca386c7a227600b2fe50b7cae11ec86d3bf1fbe471be89827e19d72aa1d';
const PW = 'password-one';

let wallets: WalletEntry[];
let stored: string;
const src = (extra: Partial<WatchSources> = {}): WatchSources => ({ wallets, hideBalances: false, evmChains: ['base', 'bsc'], ...extra });
const of = (family: string) => wallets.find((w) => (w.family ?? 'utxo') === family)!;

beforeAll(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  const svc = new LiveWalletService(offline);
  await svc.import(PHRASE, PW, 'mainnet', 'Evrmore seed');
  // The sibling accounts are made from an open wallet's phrase.
  const source = (await getStorage().get<{ wallets: WalletEntry[] }>('liveWallets'))!.wallets[0].id;
  const fromSource = async (add: () => Promise<unknown>) => {
    await svc.switchWallet(source);
    await svc.unlock(PW);
    await add();
  };
  await fromSource(() => svc.addZcashAccount(source, 'zcash wallet', { password: PW }));
  await fromSource(() => svc.addSubstrateAccount(source, PW, 'tao wallet'));
  // "Add Monero" asks the daemon for its height.
  const height = { jsonrpc: '2.0', id: '0', result: { height: 3_500_000, status: 'OK', nettype: 'mainnet', version: '0.18.4.3' } };
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(height), { headers: { 'content-type': 'application/json' } }));
  await fromSource(() => svc.addMoneroAccount(source, 'monero wallet'));
  vi.unstubAllGlobals();
  await svc.import(PHRASE, PW, 'bitcoin-mainnet', 'Bitcoin seed');
  await svc.importPrivateKey(WIF_HEX, PW, 'ravencoin-mainnet', 'Raven key');
  for (const family of ['evm', 'neb'] as const) await svc.import(PHRASE, PW, 'mainnet', `${family} wallet`, '', { family });
  const record = await getStorage().get<{ wallets: WalletEntry[] }>('liveWallets');
  wallets = record!.wallets;
  stored = JSON.stringify(record);
}, 120_000);

describe('buildWatch on the stored wallet record', () => {
  it('has every kind of wallet there is, and watches each but Monero', () => {
    expect(new Set(wallets.map((w) => w.family ?? 'utxo'))).toEqual(new Set(['utxo', 'evm', 'neb', 'zcash', 'substrate', 'monero']));
    const watch = buildWatch(src());
    expect(watch.accounts.map((a) => `${a.kind}:${a.chain}`).sort()).toEqual(
      [
        'evm:base',
        'evm:bsc',
        'neb:neb:mainnet',
        'tao:tao:mainnet',
        'utxo:bitcoin-mainnet',
        'utxo:mainnet',
        'utxo:ravencoin-mainnet',
        'zcash:zec:mainnet',
      ].sort(),
    );
    expect(watch.accounts.find((a) => a.kind === 'zcash')!.addresses.length).toBeGreaterThanOrEqual(15);
    expect(new Set(watch.accounts.map((a) => a.key)).size).toBe(watch.accounts.length);
  });

  it('holds no key, phrase or password, and nothing of a vault', () => {
    const json = JSON.stringify(
      buildWatch(src({ opened: { [of('utxo').id]: { addresses: ['EXtra'] } }, pinned: { [of('utxo').id]: ['SATORI'] } })),
    );
    expect(stored).toContain('ciphertext');
    for (const word of ['vault', 'ciphertext', 'salt', '"iv"', 'kdf', 'mnemonic', 'password', PHRASE, PW, WIF_HEX, 'seedGroup']) {
      expect(json).not.toContain(word);
    }
    const strings = (v: unknown): string[] =>
      typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
    for (const w of wallets) for (const secret of strings(w.vault)) if (secret.length > 8) expect(json).not.toContain(secret);
  });

  it('adds the addresses of the open wallet, and keeps them once another is open', () => {
    const id = of('utxo').id;
    const first = buildWatch(src({ opened: { [id]: { addresses: [of('utxo').address!, 'Esecond'] } } }));
    const later = buildWatch(src({ previous: first }));
    expect(later.accounts.find((a) => a.walletId === id)!.addresses).toEqual([of('utxo').address, 'Esecond']);
  });

  it('forgets a removed wallet', () => {
    const first = buildWatch(src());
    const left = wallets.filter((w) => w.id !== of('neb').id);
    expect(buildWatch(src({ wallets: left, previous: first })).accounts.some((a) => a.kind === 'neb')).toBe(false);
  });

  it('watches one address once, however many wallets hold it', () => {
    const seed = of('utxo');
    const twin: WalletEntry = { ...seed, id: 'twin' };
    const watch = buildWatch(src({ wallets: [seed, twin], opened: { [seed.id]: { addresses: ['Esecond'] } } }));
    expect(watch.accounts.map((a) => a.walletId)).toEqual([seed.id]);
    const other = buildWatch(src({ wallets: [twin, seed], opened: { [seed.id]: { addresses: ['Esecond'] } } }));
    expect(other.accounts.map((a) => a.walletId)).toEqual([seed.id]);
  });

  it("watches each wallet's shared wallets (multisig), though none of those accounts has an address", () => {
    const seed = of('utxo');
    const twin: WalletEntry = { ...seed, id: 'twin' };
    const groups = (mine: WatchGroup, theirs: WatchGroup) =>
      buildWatch(src({ wallets: [seed, twin], groups: { [seed.id]: mine, twin: theirs } })).accounts.filter((a) => a.kind === 'group');
    const one = { myKeys: ['02aa'], members: ['02bb'] };
    const other = { myKeys: ['02cc'], members: ['02bb'] };
    expect(groups(one, other)).toEqual([
      { key: `${seed.id}:mainnet:group`, walletId: seed.id, walletName: seed.name, kind: 'group', chain: 'mainnet', addresses: [], group: one },
      { key: 'twin:mainnet:group', walletId: 'twin', walletName: seed.name, kind: 'group', chain: 'mainnet', addresses: [], group: other },
    ]);
    // The same key with other members: neither sees all the other would.
    expect(groups(one, { myKeys: ['02aa'], members: ['02dd'] })).toHaveLength(2);
  });

  it('the same keys held twice are one shared wallet account: the one that asks for all the other would', () => {
    const seed = of('utxo');
    const twin: WalletEntry = { ...seed, id: 'twin' };
    const groups = (mine: WatchGroup, theirs: WatchGroup) =>
      buildWatch(src({ wallets: [seed, twin], groups: { [seed.id]: mine, twin: theirs } }))
        .accounts.filter((a) => a.kind === 'group')
        .map((a) => a.walletId);
    const less = { myKeys: ['02aa'], members: ['02bb'] };
    const more = { myKeys: ['02aa', '02cc'], members: ['02bb', '02dd'] };
    expect(groups(less, { ...less })).toEqual([seed.id]);
    expect(groups(less, more)).toEqual(['twin']);
    expect(groups(more, less)).toEqual([seed.id]);
  });

  it('payment channels held twice are watched once for one channel key, by the one that asks for every payer', () => {
    const seed = of('utxo');
    const twin: WalletEntry = { ...seed, id: 'twin' };
    const channels = (mine: WatchChannel, theirs: WatchChannel) =>
      buildWatch(src({ wallets: [seed, twin], channels: { [seed.id]: [mine], twin: [theirs] } }))
        .accounts.filter((a) => a.kind === 'channel')
        .map((a) => a.walletId);
    const less = { myKey: '02aa', payers: ['02bb'] };
    const more = { myKey: '02aa', payers: ['02bb', '02dd'] };
    expect(channels(less, { ...less })).toEqual([seed.id]);
    expect(channels(less, more)).toEqual(['twin']);
    expect(channels(more, less)).toEqual([seed.id]);
  });

  it('two channel keys paid by the same payer are both watched', () => {
    const seed = of('utxo');
    const twin: WalletEntry = { ...seed, id: 'twin' };
    const mine = { myKey: '02aa', payers: ['02bb'] };
    const watch = buildWatch(src({ wallets: [seed, twin], channels: { [seed.id]: [mine], twin: [{ ...mine, myKey: '02cc' }] } }));
    expect(watch.accounts.filter((a) => a.kind === 'channel').map((a) => a.walletId)).toEqual([seed.id, 'twin']);
  });

  it('takes the tokens the wallet shows, with what names them alone', () => {
    const id = of('evm').id;
    const token = { address: '0xMINE', symbol: 'MINE', decimals: 6 };
    const watch = buildWatch(src({ evmTokens: { [id]: { base: [{ ...token, trusted: true } as typeof token] } } }));
    expect(watch.accounts.find((a) => a.chain === 'base')!.tokens).toEqual([token]);
  });
});
