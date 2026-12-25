/**
 * @vitest-environment jsdom
 *
 * A token arrives while the chain's token list is out of reach. The wallet has
 * no verdict on it: it vouches for nothing, and it does not call the token
 * unlisted either.
 *
 * Real store, history read and token check, in a build with a gateway (so a
 * mark alone vouches for nothing), over a fake gateway, Base node and Blockscout.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { resetEvmProvidersForTests } from '../../store/evmBalances';
import { resetEvmIndexersForTests } from '../../store/evmHistory';
import { clearTokenListCacheForTests } from '../../services/chain/evm/tokenSearch';
import { useShownUnread } from './foldedActivity';
import { NavProvider } from './LiveNav';

vi.mock('../../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/chain/engine')>();
  return { ...actual, loadEvmModules: async () => await import('../../services/chain/evm') };
});
// The gateway is a build-time define: the marks and the token list are bound to one here.
vi.mock('../../services/chain/evm/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/chain/evm/endpoints')>()),
  evmGatewayUrl: () => 'https://gateway.test',
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

const VECTOR_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ME = '0x9858effd232b4033e47d90003d41ec34ecaeda94';
const REAL = '0x1111111111111111111111111111111111111111';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
const H = (n: number) => `0x${n.toString(16).repeat(64)}`;
const word = (hex: string) => hex.padStart(64, '0');
const abiString = (s: string) =>
  `0x${word('20')}${word(s.length.toString(16))}${Buffer.from(s, 'utf8').toString('hex').padEnd(64, '0')}`;

interface World {
  /** The token list answers. It carries REAL and nothing else. */
  listUp: boolean;
  /** What the gateway answers for any token's mark. */
  mark: 200 | 404 | 500;
  /** The name the token at REAL gives itself. */
  symbol: string;
  /** What each transfer to the person moved. */
  values: string[];
}
let world: World;
let listAsked = 0;

async function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const u = String(url);
  if (u.startsWith('https://gateway.test/evm/tokenlist/')) {
    listAsked++;
    const tokens = [{ address: REAL, name: 'Real', symbol: 'REAL', decimals: 18 }];
    return world.listUp ? new Response(JSON.stringify({ tokens })) : new Response('', { status: 502 });
  }
  if (u.startsWith('https://gateway.test/evm/marks/')) return new Response(world.mark === 200 ? PNG : '', { status: world.mark });
  if (u.startsWith('https://base.blockscout.com/api')) {
    const transfers = world.values.map((value, i) => ({
      hash: H(i + 1),
      blockNumber: String(50_000_000 + i),
      timeStamp: String(1_725_000_000 + i),
      from: '0x3535353535353535353535353535353535353535',
      to: ME,
      contractAddress: REAL,
      value,
      tokenSymbol: world.symbol,
      tokenName: world.symbol,
      tokenDecimal: '18',
      gasUsed: '50000',
      gasPrice: '6000000',
      confirmations: '10',
    }));
    const result = new URL(u).searchParams.get('action') === 'tokentx' ? transfers : [];
    return new Response(JSON.stringify({ status: result.length ? '1' : '0', message: result.length ? 'OK' : 'No transactions found', result }));
  }
  type Req = { id: number; method: string; params: unknown[] };
  const body = JSON.parse(String(init?.body)) as Req | Req[];
  const answer = (req: Req) => {
    const results: Record<string, unknown> = {
      eth_chainId: '0x2105',
      eth_blockNumber: '0x2faf100',
      eth_getBlockByNumber: { timestamp: '0x66f00000' },
      eth_getBalance: String(req.params[0]).toLowerCase() === ME ? '0xde0b6b3a7640000' : '0x0',
    };
    let result = results[req.method] ?? null;
    if (req.method === 'eth_call') {
      const { to, data } = req.params[0] as { to: string; data: string };
      const real = to.toLowerCase() === REAL;
      if (real && data.startsWith('0x95d89b41')) result = abiString(world.symbol);
      else if (real && data.startsWith('0x313ce567')) result = `0x${word('12')}`;
      else result = `0x${word((5n * 10n ** 18n).toString(16))}`;
    }
    return { jsonrpc: '2.0', id: req.id, result };
  };
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)));
}

let storeMod: typeof import('../../store/liveStore');
let LiveHome: typeof import('./LiveHome')['LiveHome'];
let LiveTxDetail: typeof import('./LiveTxDetail')['LiveTxDetail'];
const state = () => storeMod.useLiveStore.getState();
const settle = () => new Promise((r) => setTimeout(r, 300));

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  storeMod = await import('../../store/liveStore');
  LiveHome = (await import('./LiveHome')).LiveHome;
  LiveTxDetail = (await import('./LiveTxDetail')).LiveTxDetail;
});

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  resetEvmProvidersForTests();
  resetEvmIndexersForTests();
  clearTokenListCacheForTests();
  world = { listUp: false, mark: 200, symbol: 'REAL', values: ['5000000000000000000'] };
  listAsked = 0;
  await state().resetLiveWallet();
  await state().init();
  await vi.waitFor(() => expect(state().evm.chains.length).toBeGreaterThan(0));
});

afterEach(() => {
  state().stopAutoRefresh();
  cleanup();
  vi.unstubAllGlobals();
});

/** Open the wallet on Base and wait for its history and the token check that follows. */
async function arrive(over: Partial<World> = {}) {
  Object.assign(world, over);
  vi.stubGlobal('fetch', fakeFetch);
  await state().importWallet(VECTOR_MNEMONIC, 'password123', 'Mine', 'evm:base');
  await state().loadWallets();
  await vi.waitFor(
    () => {
      expect(state().txs).toHaveLength(world.values.length);
      expect(state().evmTokens.discovered).toHaveLength(1);
      expect(listAsked).toBeGreaterThan(0);
    },
    { timeout: 10_000 },
  );
  await settle();
}

/** The next look, as the clock takes it every 20 seconds. */
async function nextRefresh() {
  await state().refresh({ silent: true });
  await settle();
}

const NAV = { tab: 'activity' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };
const activity = () =>
  render(
    <NavProvider value={NAV}>
      <LiveHome onReceive={() => {}} onSend={() => {}} onSelectAsset={() => {}} onSelectTx={() => {}} />
    </NavProvider>,
  );
const note = () => screen.queryByTestId('live-activity-unlisted-note');
const row = (n: number) => screen.queryByTestId(`live-tx-row-${H(n).slice(0, 8)}`);
const onHome = () => state().assets.map((a) => a.name);
const badge = () => renderHook(() => useShownUnread()).result.current;

describe('a token that arrives while the token list is out of reach', () => {
  it('is folded as not checked yet, never as unlisted, and drawn as any row once the list answers', async () => {
    await arrive();
    expect(state().evmTokens.discovered[0].trusted).toBeUndefined();
    expect(onHome()).not.toContain('REAL');
    expect(badge()).toBe(0);

    activity();
    expect(row(1)).toBeNull();
    expect(note()).toHaveTextContent('1 incoming transfer hidden: token not checked yet. Show');
    fireEvent.click(note()!);
    expect(note()).toHaveTextContent('Showing 1 incoming transfer of a token not checked yet. Hide');
    expect(row(1)).toHaveTextContent('not checked yet');
    expect(row(1)).not.toHaveTextContent('unlisted');
    expect(row(1)).toHaveAttribute('data-unlisted', 'true');
    cleanup();

    world.listUp = true;
    await nextRefresh();
    expect(onHome()).toContain('REAL');
    activity();
    expect(note()).toBeNull();
    expect(row(1)).not.toHaveTextContent('not checked yet');
    expect(row(1)).not.toHaveAttribute('data-unlisted');
  }, 60_000);

  it('lights the badge and shows on Home once the list answers, where Activity was not opened meanwhile', async () => {
    await arrive();
    expect(badge()).toBe(0);
    world.listUp = true;
    await nextRefresh();
    expect(onHome()).toContain('REAL');
    expect(badge()).toBe(1);
  }, 60_000);

  it('says not checked yet on its own page too, and is not drawn there as money received', async () => {
    await arrive();
    render(
      <NavProvider value={NAV}>
        <LiveTxDetail txid={H(1)} onBack={() => {}} />
      </NavProvider>,
    );
    expect(screen.getByTestId('live-tx-copy')).toHaveTextContent('not checked yet');
    expect(screen.getByTestId('live-tx-detail').querySelector('.row-icon')).toHaveClass('neutral');
  }, 60_000);

  it('is not drawn as money received when put back on Home', async () => {
    await arrive();
    activity();
    fireEvent.click(note()!);
    const icon = () => row(1)!.querySelector('svg')!.parentElement!.style.color;
    expect(icon()).toBe('var(--text-dim)');
    cleanup();
    // The same row once the list answers is money received, and green.
    world.listUp = true;
    await nextRefresh();
    activity();
    expect(icon()).toBe('var(--success)');
  }, 60_000);

  it('is said among other hidden rows as some not checked yet', async () => {
    await arrive({ values: ['5000000000000000000', '0'] });
    // A second reason to fold: a "sent" row of a contract the wallet holds nowhere, that moved nothing.
    storeMod.useLiveStore.setState((s) => ({
      txs: [...s.txs, { ...s.txs[0], txid: H(9), direction: 'out' as const, amount: 0, contractAddress: `0x${'7'.repeat(40)}` }],
    }));
    activity();
    expect(note()).toHaveTextContent('3 transfers hidden, some not checked yet. Show');
    fireEvent.click(note()!);
    expect(note()).toHaveTextContent('Showing 3 transfers, some not checked yet. Hide');
    expect(row(1)).toHaveTextContent('not checked yet');
    expect(row(9)).toHaveTextContent('nothing moved');
  }, 60_000);

  it('is still called unlisted where it goes by the name of a token the wallet vouches for', async () => {
    await arrive({ symbol: 'USDC' });
    expect(state().evmTokens.discovered[0].trusted).toBeUndefined();
    activity();
    fireEvent.click(note()!);
    expect(row(1)).toHaveTextContent('unlisted');
    expect(row(1)).not.toHaveTextContent('not checked yet');
  }, 60_000);

  it('is not what an added token is called once the look for found tokens has judged it unlisted', async () => {
    // No mark: judged unlisted, list or no list. Then added by hand while the marks do not answer.
    Object.assign(world, { mark: 404 });
    vi.stubGlobal('fetch', fakeFetch);
    await state().importWallet(VECTOR_MNEMONIC, 'password123', 'Mine', 'evm:base');
    await state().loadWallets();
    await vi.waitFor(() => expect(state().evmTokens.discovered[0]?.trusted).toBe(false), { timeout: 10_000 });
    world.mark = 500;
    expect((await state().addAsset(REAL)).ok).toBe(true);
    await settle();
    expect(state().evmTokens.tracked[0].trusted).toBeUndefined();
    activity();
    fireEvent.click(note()!);
    expect(row(1)).toHaveTextContent('unlisted');
    expect(row(1)).not.toHaveTextContent('not checked yet');
  }, 60_000);
});
