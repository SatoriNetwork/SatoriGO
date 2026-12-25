/**
 * @vitest-environment jsdom
 *
 * Activity on an EVM chain never passes off somebody else's token log as the
 * person's own payment (address poisoning): a token row that moved nothing, or
 * a "sent" row of a token the wallet does not vouch for, is folded on Home and
 * on an asset's own list, and its own page offers no address to copy. A token
 * the wallet holds no verdict on is not one it vouches for. Nor does
 * Send take its address, or an incoming row's, for one the person has paid.
 * A token row is judged by its contract, never by the name the token gives
 * itself: a copy of a name is not the token.
 *
 * Real store, real EVM registry (Base), no network.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';

vi.mock('../../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/chain/engine')>();
  return { ...actual, loadEvmModules: async () => await import('../../services/chain/evm') };
});

vi.mock('../../store/evmBalances', () => ({
  evmProviderFor: async () => null,
  refreshEvmWallet: async () => null,
  readEvmDiscoveredBalances: async () => ({ rows: [], complete: true }),
  resetEvmProvidersForTests: () => {},
}));

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import type { LiveTransaction } from '../../services/chain/electrumProvider';
import { LiveNav, NavProvider } from './LiveNav';

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

const VECTOR_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PW = 'password123';
const H = (n: string) => `0x${n.repeat(32)}`;
const id = (n: string) => H(n).slice(0, 8);
const STRANGER = '0x4832f70000000000000000000000000000001a2b';
/** "ETH" to the eye: Cherokee and Cyrillic look-alike letters. */
const FAKE = '\u13AC\u13A2\u041D';

type LiveStoreModule = typeof import('../../store/liveStore');
let storeMod: LiveStoreModule;
let LiveHome: typeof import('./LiveHome')['LiveHome'];
let LiveAssetDetail: typeof import('./LiveAssetDetail')['LiveAssetDetail'];
let LiveTxDetail: typeof import('./LiveTxDetail')['LiveTxDetail'];
let LiveSendEvm: typeof import('./LiveSendEvm')['LiveSendEvm'];
const state = () => storeMod.useLiveStore.getState();

const NAV_VALUE = { tab: 'activity' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };
const inNav = (node: React.ReactNode) => render(<NavProvider value={NAV_VALUE}>{node}</NavProvider>);
const renderHome = () =>
  inNav(<LiveHome onReceive={() => {}} onSend={() => {}} onSelectAsset={() => {}} onSelectTx={() => {}} />);
const renderAsset = (name: string, isNative = false) =>
  inNav(
    <LiveAssetDetail
      asset={{ name, amountBase: 0n, scale: 6, decimals: 6, isNative }}
      onBack={() => {}}
      onReceive={() => {}}
      onSend={() => {}}
      onSelectTx={() => {}}
    />,
  );
const renderTx = (txid: string) => inNav(<LiveTxDetail txid={txid} onBack={() => {}} />);

let clock = 1_725_100_000_000;
function row(n: string, over: Partial<LiveTransaction>): LiveTransaction {
  clock -= 1000;
  return {
    txid: H(n),
    asset: 'USDC',
    contractAddress: USDC.address,
    direction: 'out',
    amount: 0,
    feeEvr: 0,
    status: 'confirmed',
    blockHeight: 900_000,
    timestamp: clock,
    counterparty: STRANGER,
    ...over,
  };
}
const token = (symbol: string, trusted: boolean | undefined, n: string) => ({
  address: `0x${n.repeat(40)}`,
  symbol,
  decimals: 6,
  ...(trusted === undefined ? {} : { trusted }),
});

const shows = (n: string) => screen.queryByTestId(`live-tx-row-${id(n)}`) !== null;
const note = () => screen.queryByTestId('live-activity-unlisted-note');

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  storeMod = await import('../../store/liveStore');
  LiveHome = (await import('./LiveHome')).LiveHome;
  LiveAssetDetail = (await import('./LiveAssetDetail')).LiveAssetDetail;
  LiveTxDetail = (await import('./LiveTxDetail')).LiveTxDetail;
  LiveSendEvm = (await import('./LiveSendEvm')).LiveSendEvm;
});

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  await state().resetLiveWallet();
  await state().init();
  for (let i = 0; i < 50 && state().evm.chains.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
});

afterEach(() => {
  state().stopAutoRefresh();
  cleanup();
});

async function onChain(network: 'mainnet' | 'evm:base', txs: LiveTransaction[], tokens: { tracked?: ReturnType<typeof token>[]; discovered?: ReturnType<typeof token>[] } = {}) {
  await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', network);
  await state().loadWallets();
  storeMod.useLiveStore.setState({
    historyLoading: false,
    evmTokens: { tracked: tokens.tracked ?? [], discovered: tokens.discovered ?? [] },
    txs,
  });
}
const onBase = (txs: LiveTransaction[], tokens?: Parameters<typeof onChain>[2]) => onChain('evm:base', txs, tokens);

const USDC = token('USDC', true, 'a');
const FAKE_TOKEN = token(FAKE, false, 'b');
const SPAM = token('SPAM', false, 'c');
/** Base's own USDC, and contracts that only call themselves by a name. */
const BASE_USDC = { asset: 'USDC', contractAddress: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' };
const USDC_COPY = token('USDC', false, '5');
const ETH_COPY = token('ETH', false, 'b');
/** A token's row; COIN makes it the chain's own coin's, which has no contract. */
const of = (t: ReturnType<typeof token>) => ({ asset: t.symbol, contractAddress: t.address });
const COIN = { asset: 'ETH', contractAddress: undefined };
/** A contract the wallet lists nowhere: one past the newest it keeps, or a row of an older page. */
const unlisted = (asset: string) => ({ asset, contractAddress: `0x${'7'.repeat(40)}` });

describe("Home's Activity", () => {
  it('folds a row that moved nothing, out and in, a fake token\'s "sent" and an unlisted arrival, and says so', async () => {
    await onBase(
      [
        row('c1', {}),
        row('c2', { direction: 'in' }),
        row('c3', { ...of(FAKE_TOKEN), amount: 250 }),
        row('c4', { ...of(SPAM), direction: 'in', amount: 9999 }),
        row('c5', { amount: 5 }),
      ],
      { discovered: [USDC, FAKE_TOKEN, SPAM] },
    );
    renderHome();

    expect(['c1', 'c2', 'c3', 'c4', 'c5'].map(shows)).toEqual([false, false, false, false, true]);
    expect(note()).toHaveTextContent('4 transfers hidden: unlisted tokens, or nothing moved. Show');

    fireEvent.click(note()!);
    expect(['c1', 'c2', 'c3', 'c4', 'c5'].map(shows)).toEqual([true, true, true, true, true]);
    expect(note()).toHaveTextContent('Showing 4 transfers of unlisted tokens, or that moved nothing. Hide');
    // Put back, none reads as an ordinary row, and a "Received +0" is not green income.
    for (const n of ['c1', 'c2']) {
      expect(screen.getByTestId(`live-tx-row-${id(n)}`)).toHaveTextContent('nothing moved');
      expect(screen.getByTestId(`live-tx-row-${id(n)}`).style.opacity).toBe('0.6');
    }
    for (const n of ['c3', 'c4']) expect(screen.getByTestId(`live-tx-row-${id(n)}`)).toHaveAttribute('data-unlisted', 'true');
    expect(screen.getByTestId(`live-tx-row-${id('c5')}`).style.opacity).toBe('');
  }, 60_000);

  it('says rows that only moved nothing are just that', async () => {
    await onBase([row('c1', {}), row('c2', { direction: 'in' }), row('c5', { amount: 5 })], { discovered: [USDC] });
    renderHome();
    expect(note()).toHaveTextContent('2 transfers that moved nothing hidden. Show');
    fireEvent.click(note()!);
    expect(note()).toHaveTextContent('Showing 2 transfers that moved nothing. Hide');
  }, 60_000);

  it('keeps a real send: a listed token, one the person tracks, one with our fee, and none still unchecked', async () => {
    const mine = token('MINE', false, 'd');
    const newCoin = token('NEWCOIN', undefined, 'f');
    // Other contracts under the same two names, judged and not vouched for.
    const mineToo = token('MINE', false, 'e');
    const newCoinToo = token('NEWCOIN', false, '9');
    await onBase(
      [
        row('d1', { amount: 5 }),
        row('d2', { ...of(mine), amount: 7 }),
        row('d3', { ...of(newCoin), amount: 3 }),
        row('d4', { ...of(FAKE_TOKEN), amount: 2, feeEvr: 0.00001 }),
        row('d5', { feeEvr: 0.00001 }),
        row('d6', { ...of(mineToo), amount: 7 }),
        row('d7', { ...of(newCoinToo), amount: 3 }),
      ],
      { tracked: [mine], discovered: [USDC, mineToo, newCoin, newCoinToo, FAKE_TOKEN] },
    );
    renderHome();
    expect(['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'].map(shows)).toEqual([true, true, false, true, true, false, false]);
    expect(note()).toHaveTextContent('3 transfers hidden: unlisted tokens');
  }, 60_000);

  it("never folds the chain's own coin, whatever a token calls itself", async () => {
    await onBase(
      [
        row('e1', { ...COIN }),
        row('e2', { ...COIN, amount: 0.5 }),
        row('e3', { ...COIN, direction: 'in', amount: 1 }),
        row('e5', { ...of(ETH_COPY), amount: 1 }),
      ],
      { discovered: [ETH_COPY] },
    );
    renderHome();
    expect(['e1', 'e2', 'e3', 'e5'].map(shows)).toEqual([true, true, true, false]);
  }, 60_000);

  it('never folds a staking row', async () => {
    await onBase([row('e4', { ...COIN, staking: { kind: 'claim', validator: 'val' } })], { discovered: [USDC] });
    renderHome();
    expect(shows('e4')).toBe(true);
    expect(note()).toBeNull();
  }, 60_000);

  it("keeps a chain's own token although a copy of its name was found and not vouched for", async () => {
    // USDC is one of Base's own tokens: it need not be among the found ones.
    await onBase(
      [
        row('f1', { ...BASE_USDC, amount: 5 }),
        row('f2', { ...BASE_USDC, direction: 'in', amount: 6 }),
        row('f3', { ...of(USDC_COPY), amount: 5 }),
        row('f4', { ...of(USDC_COPY), direction: 'in', amount: 6 }),
      ],
      { discovered: [USDC_COPY] },
    );
    renderHome();
    expect(['f1', 'f2', 'f3', 'f4'].map(shows)).toEqual([true, true, false, false]);
  }, 60_000);

  it('folds and counts a token row it holds no verdict on, whatever the name, and never draws it as money', async () => {
    const waiting = token('WAITING', undefined, 'f');
    const added = token('ADDED', undefined, '9');
    await onBase(
      [
        row('a1', { ...unlisted('USDC'), direction: 'in', amount: 10_000 }),
        row('a2', { ...unlisted('ETH'), direction: 'in', amount: 3 }),
        row('a3', { ...unlisted('t.me/s/US_POOL'), direction: 'in', amount: 4 }),
        row('a4', { ...unlisted('$TRUMP - Claim'), amount: 4 }),
        row('a5', { ...of(waiting), direction: 'in', amount: 4 }),
        row('a6', { ...of(added), direction: 'in', amount: 4 }),
        // The person's own: a fee of ours, or a token they added.
        row('b1', { ...unlisted('NOBODY'), amount: 4, feeEvr: 0.00001 }),
        row('b2', { ...of(added), amount: 4 }),
      ],
      { tracked: [added], discovered: [USDC, waiting] },
    );
    renderHome();
    const rows = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'b1', 'b2'];
    expect(rows.map(shows)).toEqual([false, false, false, false, false, false, true, true]);
    expect(note()).toHaveTextContent('6 transfers hidden, some not checked yet. Show');
    fireEvent.click(note()!);
    const drawn = (n: string) => {
      const el = screen.getByTestId(`live-tx-row-${id(n)}`);
      return [el.getAttribute('data-unlisted'), el.style.opacity];
    };
    for (const n of rows.slice(0, 6)) expect(drawn(n)).toEqual(['true', '0.6']);
    for (const n of rows.slice(6)) expect(drawn(n)).toEqual([null, '']);
  }, 60_000);

  it.each([
    ["the coin's own name", 'ETH'],
    ['a vouched name with a mark that is not drawn', 'USDC \u2705'],
    ['a vouched name with a space of no width in it', 'US\u200BDC'],
    ['a vouched name in other capitals', 'Usdc'],
  ])('calls an arrival under %s unlisted, not one still being checked', async (_, name) => {
    const taker = token(name, undefined, 'f');
    await onBase([row('a8', { ...of(taker), direction: 'in', amount: 4 })], { discovered: [USDC, taker] });
    renderHome();
    expect(note()).toHaveTextContent('1 incoming transfer of unlisted tokens hidden. Show');
  }, 60_000);

  it("marks a send with our fee under a vouched name whose contract is another's", async () => {
    await onBase(
      [row('b3', { ...of(USDC_COPY), amount: 5, feeEvr: 0.00001 }), row('b4', { amount: 5, feeEvr: 0.00001 })],
      { discovered: [USDC, USDC_COPY] },
    );
    renderHome();
    const copy = screen.getByTestId(`live-tx-row-${id('b3')}`);
    expect(copy).toHaveAttribute('data-unlisted', 'true');
    expect(copy).toHaveTextContent('unlisted');
    expect(screen.getByTestId(`live-tx-row-${id('b4')}`)).not.toHaveAttribute('data-unlisted');
  }, 60_000);

  it("leaves another chain's rows as they were", async () => {
    await onChain('mainnet', [row('a7', { asset: 'SATORIEVR', contractAddress: undefined })]);
    renderHome();
    expect(shows('a7')).toBe(true);
    expect(note()).toBeNull();
  }, 60_000);
});

describe("the Activity tab's badge", () => {
  const badge = () => screen.queryByTestId('live-activity-badge')?.textContent ?? null;
  /** Rows as a history read leaves them: held, and counted as the store counts them. */
  async function read(txs: LiveTransaction[], tokens: Parameters<typeof onChain>[2]) {
    await onBase(txs, tokens);
    storeMod.useLiveStore.setState({ unreadActivity: storeMod.countUnread(txs, state().activitySeen) });
    inNav(<LiveNav />);
  }
  const spam = () => row('c4', { ...of(SPAM), direction: 'in', amount: 9999 });

  it('is not lit by rows the list hides', async () => {
    await read([spam(), row('c1', {}), row('c3', { ...of(FAKE_TOKEN), amount: 250 })], { discovered: [USDC, FAKE_TOKEN, SPAM] });
    expect(badge()).toBeNull();
  }, 60_000);

  it('is not lit by an unlisted arrival that goes by a listed name', async () => {
    await read([row('c7', { ...of(USDC_COPY), direction: 'in', amount: 9 })], { discovered: [USDC, USDC_COPY] });
    expect(badge()).toBeNull();
  }, 60_000);

  it('is still lit by a real payment in', async () => {
    await read([row('c6', { direction: 'in', amount: 6 }), spam()], { discovered: [USDC, SPAM] });
    expect(badge()).toBe('1');
  }, 60_000);

  it('is lit by a row already held only once its token is judged listed, with no new read', async () => {
    const news = token('NEWS', true, 'f');
    await read([row('c6', { ...of(news), direction: 'in', amount: 6 })], {});
    expect(badge()).toBeNull();
    act(() => storeMod.useLiveStore.setState({ evmTokens: { tracked: [], discovered: [news] } }));
    expect(badge()).toBe('1');
    act(() => storeMod.useLiveStore.setState({ evmTokens: { tracked: [], discovered: [{ ...news, trusted: false }] } }));
    expect(badge()).toBeNull();
  }, 60_000);

  it('does not count the person\'s own payment, not yet reported, on top of what the store counts', async () => {
    const readBefore = spam();
    const paidIn = row('c6', { direction: 'in', amount: 6, blockHeight: 900_001 });
    const own = row('d1', { amount: 5, feeEvr: 0.00001, status: 'pending', blockHeight: undefined });
    await onBase([own, paidIn, readBefore], { discovered: [USDC, SPAM] });
    const seen = { height: 900_000, txids: [] };
    storeMod.useLiveStore.setState({ activitySeen: seen, unreadActivity: storeMod.countUnread([paidIn, readBefore], seen) });
    inNav(<LiveNav />);
    expect(badge()).toBe('1');
  }, 60_000);
});

describe("an asset's own list", () => {
  it('folds the rows that moved nothing by the same line, and puts them back quiet', async () => {
    await onBase([row('c1', {}), row('c2', { direction: 'in' }), row('c5', { amount: 5 })], { discovered: [USDC] });
    renderAsset('USDC');
    expect(['c1', 'c2', 'c5'].map(shows)).toEqual([false, false, true]);
    expect(note()).toHaveTextContent('2 transfers that moved nothing hidden. Show');

    fireEvent.click(note()!);
    expect(['c1', 'c2', 'c5'].map(shows)).toEqual([true, true, true]);
    expect(note()).toHaveTextContent('Showing 2 transfers that moved nothing. Hide');
    expect(screen.getByTestId(`live-tx-row-${id('c1')}`)).toHaveTextContent('nothing moved');
    expect(screen.getByTestId(`live-tx-row-${id('c2')}`).style.opacity).toBe('0.6');
    expect(screen.getByTestId(`live-tx-row-${id('c5')}`).style.opacity).toBe('');
  }, 60_000);

  it("does not fold an unlisted token's rows on its own page for being unlisted", async () => {
    await onBase(
      [
        row('c1', { ...of(FAKE_TOKEN) }),
        row('c3', { ...of(FAKE_TOKEN), amount: 250 }),
        row('c4', { ...of(FAKE_TOKEN), direction: 'in', amount: 250 }),
      ],
      { discovered: [FAKE_TOKEN] },
    );
    renderAsset(FAKE);
    expect(['c1', 'c3', 'c4'].map(shows)).toEqual([false, true, true]);
    expect(note()).toHaveTextContent('1 transfer that moved nothing hidden. Show');
  }, 60_000);

  it('draws a row of its name whose token has no verdict quiet and marked, an added token\'s own too', async () => {
    const mine = token('MINE', false, 'd');
    const fresh = token('FRESH', undefined, 'f');
    await onBase(
      [
        row('c1', { ...of(mine), direction: 'in', amount: 5 }),
        row('c2', { ...unlisted('MINE'), direction: 'in', amount: 6 }),
        row('c3', { ...unlisted('MINE'), amount: 6 }),
      ],
      { tracked: [mine] },
    );
    const drawn = (n: string) => {
      const el = screen.getByTestId(`live-tx-row-${id(n)}`);
      return [el.style.opacity, /unlisted/.test(el.textContent ?? '')];
    };
    renderAsset('MINE');
    expect(['c1', 'c2', 'c3'].map(drawn)).toEqual([['', false], ['0.6', true], ['0.6', true]]);
    cleanup();
    storeMod.useLiveStore.setState({
      evmTokens: { tracked: [fresh], discovered: [] },
      txs: [row('d1', { ...of(fresh), direction: 'in', amount: 5 }), row('d2', { ...of(fresh), amount: 5 })],
    });
    renderAsset('FRESH');
    expect(['d1', 'd2'].map(drawn)).toEqual([['0.6', false], ['', false]]);
    expect(screen.getByTestId(`live-tx-row-${id('d1')}`)).toHaveTextContent('not checked yet');
  }, 60_000);

  it('holds no row of a copy of its name, judged or not', async () => {
    await onBase(
      [
        row('a1', { amount: 5 }),
        row('a2', { ...BASE_USDC, direction: 'in', amount: 6 }),
        row('a3', { ...of(USDC_COPY), amount: 5 }),
        row('a4', { ...of(USDC_COPY), direction: 'in', amount: 9 }),
        row('a5', { ...unlisted('USDC'), direction: 'in', amount: 9 }),
      ],
      { discovered: [USDC, USDC_COPY] },
    );
    renderAsset('USDC');
    expect(['a1', 'a2', 'a3', 'a4', 'a5'].map(shows)).toEqual([true, true, false, false, false]);
    expect(note()).toBeNull();
  }, 60_000);

  it("the coin's own holds no token's row, whatever the token calls itself", async () => {
    await onBase(
      [row('b1', { ...COIN, direction: 'in', amount: 1 }), row('b2', { ...of(ETH_COPY), direction: 'in', amount: 9 })],
      { discovered: [ETH_COPY] },
    );
    renderAsset('ETH', true);
    expect(['b1', 'b2'].map(shows)).toEqual([true, false]);
  }, 60_000);

  it('still says why the list is empty when every row is folded', async () => {
    await onBase([row('c1', {})], { discovered: [USDC] });
    renderAsset('USDC');
    expect(note()).toHaveTextContent('1 transfer that moved nothing hidden. Show');
    expect(screen.queryByText('No USDC activity yet')).toBeNull();
  }, 60_000);
});

describe("a row's page", () => {
  const page = () => screen.getByTestId('live-tx-detail');

  for (const direction of ['out', 'in'] as const) {
    it(`a row that moved nothing (${direction}) is not called the person's, and offers no address to copy`, async () => {
      await onBase([row('c1', { direction })], { discovered: [USDC] });
      renderTx(H('c1'));
      expect(screen.getByTestId('live-tx-not-payment')).toHaveTextContent(
        'Nothing moved: anyone can put a row like this in your history, so do not copy its address.',
      );
      expect(page()).not.toHaveTextContent(/Sent|Received/);
      expect(screen.getByTestId('live-tx-amount').textContent).toBe('0 USDC');
      expect(screen.queryByRole('button', { name: 'Copy address' })).toBeNull();
    }, 60_000);
  }

  it('a "sent" row of an unlisted token says what it is', async () => {
    await onBase([row('c3', { ...of(FAKE_TOKEN), amount: 250 })], { discovered: [FAKE_TOKEN] });
    renderTx(H('c3'));
    expect(screen.getByTestId('live-tx-not-payment')).toHaveTextContent(
      'An unlisted token can show a payment you never made, so do not copy this address.',
    );
    expect(page()).not.toHaveTextContent(/Sent|Received/);
    expect(screen.queryByRole('button', { name: 'Copy address' })).toBeNull();
  }, 60_000);

  it('a copy that came in is marked unlisted, and the token it copies is not', async () => {
    await onBase([row('a1', { ...of(USDC_COPY), direction: 'in', amount: 9 }), row('a2', { direction: 'in', amount: 9 })], {
      discovered: [USDC, USDC_COPY],
    });
    renderTx(H('a1'));
    expect(screen.getByTestId('live-tx-copy')).toHaveTextContent('unlisted');
    cleanup();
    renderTx(H('a2'));
    expect(screen.queryByTestId('live-tx-copy')).toBeNull();
  }, 60_000);

  it('an arrival of a token with no verdict is marked unlisted and not drawn as money, whatever its name', async () => {
    await onBase([row('a1', { ...unlisted('NOBODY'), direction: 'in', amount: 9 }), row('a2', { direction: 'in', amount: 9 })], {
      discovered: [USDC],
    });
    const green = () => document.querySelector('[data-testid="live-tx-detail"] .row-icon.success') !== null;
    renderTx(H('a2'));
    expect(green()).toBe(true);
    cleanup();
    renderTx(H('a1'));
    expect(screen.getByTestId('live-tx-copy')).toHaveTextContent('unlisted');
    expect(green()).toBe(false);
  }, 60_000);

  it('a real send and an unlisted arrival read as before', async () => {
    await onBase([row('c5', { amount: 5 }), row('c4', { ...of(SPAM), direction: 'in', amount: 9 })], {
      discovered: [USDC, SPAM],
    });
    renderTx(H('c5'));
    expect(page()).toHaveTextContent('Sent');
    expect(screen.getByRole('button', { name: 'Copy address' })).toBeInTheDocument();
    expect(screen.queryByTestId('live-tx-not-payment')).toBeNull();
    cleanup();
    renderTx(H('c4'));
    expect(page()).toHaveTextContent('Received');
    expect(screen.queryByTestId('live-tx-not-payment')).toBeNull();
  }, 60_000);
});

describe("an EVM Send's warnings", () => {
  // The same first and last four, another middle: what a person compares. The
  // letters' case is what tells the two apart in the banner's short form.
  const PAID = '0x12ABaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaCd78';
  const PLANTED = '0x12abbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbcd78';
  const CONTACT = '0x9999000000000000000000000000000000009999';
  const realSend = () => row('f1', { amount: 40, feeEvr: 0.00001, counterparty: PAID });
  /** One the person added and the wallet does not vouch for. */
  const ADDED = token('MINE', false, 'd');

  async function paste(address: string, planted: LiveTransaction) {
    await onBase([planted, realSend()], { tracked: [ADDED], discovered: [USDC, FAKE_TOKEN] });
    storeMod.useLiveStore.setState({ addressBook: [{ label: 'Friend', address: CONTACT }] });
    inNav(<LiveSendEvm onBack={() => {}} onDone={() => {}} />);
    fireEvent.change(screen.getByTestId('live-send-to'), { target: { value: address } });
  }

  it.each([
    ['a "sent" row that moved nothing', { counterparty: PLANTED }],
    ['a fake token\'s "sent" row', { ...of(FAKE_TOKEN), amount: 40, counterparty: PLANTED }],
    ['a "sent" row of a contract the wallet lists nowhere', { ...unlisted('NOBODY'), amount: 40, counterparty: PLANTED }],
    ['dust that came in', { ...COIN, direction: 'in' as const, amount: 0.000001, counterparty: PLANTED }],
    ['a "sent" row with no fee of ours of a token they added', { ...of(ADDED), amount: 40, counterparty: PLANTED }],
  ])('%s does not make a look-alike one the person has paid', async (_, over) => {
    await paste(PLANTED, row('f2', over));
    expect(screen.getByTestId('live-send-lookalike')).toHaveTextContent('(0x12AB…Cd78)');
    expect(screen.getByTestId('live-send-first-time')).toBeInTheDocument();
  });

  it('sends the token the wallet vouches for, not a stranger\'s copy of its name', async () => {
    const degen = token('DEGEN', true, '6');
    const copy = token('DEGEN', false, '5');
    await onBase([], { discovered: [copy, degen] });
    const quote = vi.fn(async () => null);
    storeMod.useLiveStore.setState({
      assets: [{ name: 'DEGEN', amountBase: 5_000_000n, scale: 6, decimals: 6, isNative: false }],
      quoteEvmSend: quote,
    });
    inNav(<LiveSendEvm asset="DEGEN" onBack={() => {}} onDone={() => {}} />);
    fireEvent.change(screen.getByTestId('live-send-to'), { target: { value: CONTACT } });
    fireEvent.change(screen.getByTestId('live-send-amount'), { target: { value: '1' } });
    fireEvent.submit(screen.getByTestId('live-send-amount').closest('form')!);
    expect(quote).toHaveBeenCalledWith(expect.objectContaining({ assetId: degen.address }));
  });

  it.each([
    ['a vouched token, whatever copies of its name there are', {}],
    ["the chain's own coin", COIN],
  ])('a send with no fee of %s is one paid', async (_, over) => {
    await onBase([row('f3', { ...over, amount: 40, counterparty: PAID })], { discovered: [USDC, USDC_COPY] });
    inNav(<LiveSendEvm onBack={() => {}} onDone={() => {}} />);
    fireEvent.change(screen.getByTestId('live-send-to'), { target: { value: PAID } });
    expect(screen.queryByTestId('live-send-first-time')).toBeNull();
  });

  it.each([
    ['the address a real send went to', PAID],
    ['an address in contacts', CONTACT],
  ])('says nothing about %s', async (_, address) => {
    await paste(address, row('f2', { counterparty: PLANTED }));
    expect(screen.queryByTestId('live-send-lookalike')).toBeNull();
    expect(screen.queryByTestId('live-send-first-time')).toBeNull();
  });
});
