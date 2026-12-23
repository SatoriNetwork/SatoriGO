// What lies on the Base address of each Evrmore address of the open account's words, through the
// real store, the real wallet service and the real EVM modules, against a fake Base node that
// counts what it is asked. No network; words are made fresh on each run.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HDKey } from '@scure/bip32';
import { generateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
}));

// The read is the Android app's alone, as what it is read for is (liveStore.ts).
const app = vi.hoisted(() => ({ isAndroid: true }));
vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  get isAndroid() {
    return app.isAndroid;
  },
}));

import type { WalletEntry } from '../services/chain/liveWallet';
import { MULTICALL3, SATORI_REWARD_CONTRACTS, SATORI_REWARD_SELECTORS, publicKeyToEvmAddress } from '../services/chain/evm';
import { answerAggregate3 } from '../services/chain/evm/testing/multicall3';
import { SATORI_BASE_TOKEN } from '../services/assetNotes';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { resetEvmProvidersForTests } from './evmBalances';
import { resetEvmIndexersForTests } from './evmHistory';

const ONE = 10n ** 18n;
const word = (value: bigint | number) => BigInt(value).toString(16).padStart(64, '0');
const BALANCE_OF = '0x70a08231';
type Part = 'airdrop' | 'held';

interface Req {
  id: number;
  method: string;
  params: unknown[];
}

let words: string;
let storage: MemoryStorageAdapter;
/** What the chain holds, by lowercased address. */
let claimable: Map<string, bigint>;
let held: Map<string, bigint>;
/** What the node does to one inner read: undefined answers it. */
let spoil: (address: string, part: Part) => 'reverts' | 'garbage' | undefined;
/** What it does to a whole request for many reads. */
let manyReads: 'answers' | 'silent' | 'refuses' | 'garbage';
/** The address and part of every inner read, one list for each request. */
let asked: { address: string; part: Part }[][];
let hold: Promise<void> | null;
/** Requests for many reads that `hold` has kept waiting. */
let waiting = 0;

const at = (path: string) => publicKeyToEvmAddress(HDKey.fromMasterSeed(mnemonicToSeedSync(words)).derive(path).publicKey!);
const evr = (rest: string) => `m/44'/175'/0'/${rest}`;
const key = (rest: string) => at(evr(rest)).toLowerCase();

function innerRead(to: string, data: string, request: { address: string; part: Part }[]): string | null {
  const address = `0x${data.slice(-40)}`.toLowerCase();
  const contract = to.toLowerCase();
  const part: Part | null =
    contract === SATORI_REWARD_CONTRACTS.airdrop.toLowerCase() && data.startsWith(SATORI_REWARD_SELECTORS.claimableAirdrop)
      ? 'airdrop'
      : contract === SATORI_BASE_TOKEN.toLowerCase() && data.startsWith(BALANCE_OF)
        ? 'held'
        : null;
  if (!part) return null;
  request.push({ address, part });
  const harm = spoil(address, part);
  if (harm === 'reverts') return null;
  if (harm === 'garbage') return '0x';
  const from = { airdrop: claimable, held }[part];
  return `0x${word(from.get(address) ?? 0n)}`;
}

function answer(req: Req): Record<string, unknown> {
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id: req.id, result });
  const err = (message: string) => ({ jsonrpc: '2.0', id: req.id, error: { code: 3, message } });
  if (req.method === 'eth_chainId') return ok('0x2105');
  if (req.method === 'eth_blockNumber') return ok('0x100');
  if (req.method === 'eth_getBalance') return ok('0x0');
  if (req.method !== 'eth_call') return err('not here');
  const { to = '', data = '' } = req.params[0] as { to?: string; data?: string };
  if (to.toLowerCase() !== MULTICALL3.toLowerCase()) return ok(`0x${word(0)}${word(1)}`.slice(0, data.startsWith('0x60d8fdd8') ? 130 : 66));
  const request: { address: string; part: Part }[] = [];
  asked.push(request);
  if (manyReads === 'silent') throw new TypeError('Failed to fetch');
  const result = answerAggregate3(data, (inner, call) => innerRead(inner, call, request));
  if (manyReads === 'refuses') return err('out of gas');
  return ok(manyReads === 'garbage' ? '0x' : result);
}

const fakeFetch = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  if (init?.method !== 'POST') return new Response('{}', { status: 404 });
  const body = JSON.parse(String(init.body)) as Req | Req[];
  if (hold && String(init.body).toLowerCase().includes(MULTICALL3.slice(2).toLowerCase())) {
    waiting += 1;
    await hold;
  }
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)), { status: 200 });
};

let mod: typeof import('./liveStore');
const state = () => mod.useLiveStore.getState();
const found = () => state().satoriRewards.allotments;
const place = (rest: string) => found()!.places.find((p) => p.path === evr(rest))!;
const until = (f: () => unknown) => vi.waitFor(f, { timeout: 30_000, interval: 5 });
/** One read, and its first answers in. */
async function read(): Promise<void> {
  const before = found();
  await state().refreshSatoriRewards();
  await until(() => expect(found() !== before && found() !== null).toBe(true));
}
/** Let the waits between the asks pass. */
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** The words' Evrmore wallet with these counts, then their Base account, open. */
async function openWith(counts: Partial<WalletEntry>): Promise<void> {
  const svc = mod.liveService();
  await svc.import(words, '', 'mainnet', 'Evrmore');
  const store = (await storage.get<{ wallets: WalletEntry[] }>('liveWallets'))!;
  Object.assign(store.wallets[0], counts);
  await storage.set('liveWallets', store);
  await state().importWallet(words, '', 'Base', 'evm:base');
  await until(() => expect(state().evm.activeChainKey).toBe('base'));
  // The import's own reads end before a test starts to count.
  await new Promise((r) => setTimeout(r, 50));
  asked = [];
}

beforeAll(async () => {
  vi.stubGlobal('WebSocket', class {
    static readonly OPEN = 1;
    constructor() {
      throw new Error('no network in unit tests');
    }
  });
  mod = await import('./liveStore');
});

beforeEach(async () => {
  app.isAndroid = true;
  words = generateMnemonic(wordlist);
  claimable = new Map();
  held = new Map();
  spoil = () => undefined;
  manyReads = 'answers';
  asked = [];
  hold = null;
  waiting = 0;
  storage = new MemoryStorageAdapter();
  setStorageForTests(storage);
  resetEvmProvidersForTests();
  resetEvmIndexersForTests();
  vi.stubGlobal('fetch', fakeFetch);
  await state().resetLiveWallet();
  await state().init();
  await until(() => expect(state().evm.chains.length).toBeGreaterThan(0));
});

afterEach(() => {
  vi.useRealTimers();
  state().stopAutoRefresh();
});

describe('what lies on the Evrmore addresses of the open Base account', () => {
  it('is read on change and on later receive addresses: what can be claimed, and what was claimed and not moved', async () => {
    claimable.set(key('0/3'), 40n * ONE);
    held.set(key('1/1'), 100n * ONE);
    await openWith({ addressCount: 4, changeCount: 2 });
    await read();

    expect(found()!.mainAddress).toBe(state().address);
    expect(found()!.places).toHaveLength(6);
    expect(place('0/3')).toEqual({
      path: evr('0/3'),
      address: at(evr('0/3')),
      claimableBase: 40n * ONE,
      heldBase: 0n,
      outcome: 'something',
    });
    expect(place('1/1')).toMatchObject({ claimableBase: 0n, heldBase: 100n * ONE, outcome: 'something' });
    for (const rest of ['0/0', '0/1', '0/2', '1/0']) expect(place(rest).outcome).toBe('nothing');
  });

  it("holds today's one key too, and leaves today's card as it was", async () => {
    held.set(key('0/0'), 3n * ONE);
    await openWith({ addressCount: 2 });
    await read();
    expect(place('0/0')).toMatchObject({ heldBase: 3n * ONE, outcome: 'something' });
    expect(state().satoriRewards.evrKey!.address).toBe(at(evr('0/0')));
    expect(state().satoriRewards.snapshot!.address).toBe(state().address);
  });

  it('is nothing new for a single key: no address, no question', async () => {
    await openWith({ addressCount: 4, changeCount: 4 });
    const { privateKey } = HDKey.fromMasterSeed(mnemonicToSeedSync(words)).derive(evr('0/0'));
    await mod.liveService().importPrivateKey(`0x${Buffer.from(privateKey!).toString('hex')}`, '', 'mainnet', 'Key', {
      family: 'evm',
      evmChainKey: 'base',
    });
    const id = mod.liveService().activeWalletId()!;
    await state().switchWallet(id);
    await until(() => expect(state().address).toBe(at(evr('0/0'))));
    asked = [];
    await read();
    expect(found()!.places).toEqual([]);
    expect(state().satoriRewards.evrKey).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe('an address that was not answered', () => {
  it.each(['reverts', 'garbage'] as const)('is not nothing, and is asked again by itself: one inner read %s', async (how) => {
    claimable.set(key('0/2'), 9n * ONE);
    await openWith({ addressCount: 3 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    spoil = (address, part) => (address === key('0/2') && part === 'airdrop' ? how : undefined);
    await read();
    expect(place('0/2')).toMatchObject({ claimableBase: null, heldBase: 0n, outcome: 'unanswered' });
    expect(place('0/1').outcome).toBe('nothing');

    spoil = () => undefined;
    asked = [];
    await wait(2_100);
    await until(() => expect(place('0/2')).toMatchObject({ claimableBase: 9n * ONE, outcome: 'something' }));
    // Only the one that owed an answer.
    expect(new Set(asked.flat().map((q) => q.address))).toEqual(new Set([key('0/2')]));
    asked = [];
    await wait(30_000);
    expect(asked).toEqual([]);
  });

  it('with SATORI known to be there says so, and its missing part is asked again', async () => {
    held.set(key('0/1'), 2n * ONE);
    await openWith({ addressCount: 2 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    spoil = (address, part) => (address === key('0/1') && part === 'airdrop' ? 'reverts' : undefined);
    await read();
    expect(place('0/1')).toMatchObject({ claimableBase: null, heldBase: 2n * ONE, outcome: 'something' });
    spoil = () => undefined;
    await wait(2_100);
    await until(() => expect(place('0/1')).toMatchObject({ claimableBase: 0n }));
  });

  it.each(['silent', 'refuses', 'garbage'] as const)('is every address of a node that %s: none is nothing', async (how) => {
    held.set(key('1/0'), 2n * ONE);
    await openWith({ addressCount: 2, changeCount: 1 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    manyReads = how;
    await read();
    expect(found()!.places.map((p) => p.outcome)).toEqual(['unanswered', 'unanswered', 'unanswered']);
    // It is left alone after a few asks.
    await wait(60_000);
    asked = [];
    await wait(60_000);
    expect(asked).toEqual([]);
    // The next refresh asks again.
    manyReads = 'answers';
    await read();
    expect(place('1/0')).toMatchObject({ heldBase: 2n * ONE, outcome: 'something' });
    expect(place('0/1').outcome).toBe('nothing');
  });
});

describe('an amount once read', () => {
  it('stays when a later read has no answer for it, which is counted; a new answer replaces it, 0 too', async () => {
    claimable.set(key('0/1'), 4n * ONE);
    held.set(key('0/1'), 2n * ONE);
    await openWith({ addressCount: 3 });
    await read();
    expect(found()!.unread).toBe(0);

    spoil = (address) => (address === key('0/1') || address === key('0/2') ? 'reverts' : undefined);
    held.set(key('0/1'), 9n * ONE);
    await read();
    expect(place('0/1')).toMatchObject({ claimableBase: 4n * ONE, heldBase: 2n * ONE, outcome: 'something' });
    // Read as empty before, and not answered now: not "nothing".
    expect(place('0/2')).toMatchObject({ claimableBase: null, heldBase: null, outcome: 'unanswered' });
    expect(found()!.unread).toBe(2);

    spoil = () => undefined;
    claimable.set(key('0/1'), 0n);
    await read();
    expect(place('0/1')).toMatchObject({ claimableBase: 0n, heldBase: 9n * ONE });
    expect(found()!.unread).toBe(0);
  });

  it('is of its own account: another one starts with nothing known', async () => {
    held.set(key('0/0'), 3n * ONE);
    await openWith({ addressCount: 1 });
    await read();
    const { withKnown } = await import('./satoriAllotments');
    const silent = found()!.places.map((p) => ({ ...p, claimableBase: null, heldBase: null, outcome: 'unanswered' as const }));
    expect(withKnown(state().address!, silent, found(), []).places[0].outcome).toBe('something');
    expect(withKnown(`0x${'11'.repeat(20)}`, silent, found(), []).places[0].outcome).toBe('unanswered');
  });
});

describe('outside the Android app', () => {
  it('nothing is asked about the addresses and nothing is kept for the screen', async () => {
    app.isAndroid = false;
    held.set(key('0/3'), 40n * ONE);
    await openWith({ addressCount: 4, changeCount: 2 });
    await state().refreshSatoriRewards();
    await state().refreshSatoriAllotments();
    // 0/0 is today's one key, which its own card asks about in every build.
    const others = ['0/1', '0/2', '0/3', '1/0', '1/1'].map(key);
    expect(asked.flat().filter((r) => others.includes(r.address))).toEqual([]);
    expect(found()).toBeNull();
  });
});

describe('what it costs', () => {
  it('500 used addresses are ten requests a read, and no request is one address', async () => {
    held.set(key('1/99'), ONE);
    await openWith({ addressCount: 400, changeCount: 100 });
    const start = performance.now();
    await read();
    await until(() => expect(asked).toHaveLength(10));
    await until(() => expect(place('1/99').outcome).toBe('something'));
    process.stdout.write(`>> 500 addresses, keys and read: ${(performance.now() - start).toFixed(0)} ms, ${asked.length} requests, ${asked.flat().length} reads\n`);
    expect(found()!.places).toHaveLength(500);
    expect(found()!.places.filter((p) => p.outcome === 'unanswered')).toHaveLength(0);

    asked = [];
    const again = performance.now();
    await read();
    process.stdout.write(`>> read again: ${(performance.now() - again).toFixed(0)} ms, ${asked.length} requests\n`);
    expect(asked).toHaveLength(10);
  });

  it("never holds up today's card", async () => {
    await openWith({ addressCount: 3 });
    let release = () => {};
    hold = new Promise((r) => (release = r));
    await state().refreshSatoriRewards();
    expect(state().satoriRewards.loading).toBe(false);
    expect(state().satoriRewards.snapshot).not.toBeNull();
    expect(found()).toBeNull();
    await until(() => expect(waiting).toBe(1));
    release();
    await until(() => expect(found()).not.toBeNull());
  });

  it('is not written for an account the person has left', async () => {
    held.set(key('0/0'), ONE);
    await openWith({ addressCount: 3 });
    let release = () => {};
    hold = new Promise((r) => (release = r));
    await state().refreshSatoriRewards();
    await until(() => expect(waiting).toBe(1));
    const first = state().address;
    await state().addEvmAccount();
    await until(() => expect(state().address).not.toBe(first));
    release();
    await until(() => expect(asked.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 100));
    expect(found()?.mainAddress).not.toBe(first);
  });
});
