/**
 * @vitest-environment jsdom
 *
 * Activity on an EVM chain never passes off somebody else's token log as the
 * person's own payment (address poisoning): a token row that moved nothing, or
 * a "sent" row of a token the wallet does not vouch for, is folded on Home and
 * on an asset's own list, and its own page offers no address to copy. Nor does
 * Send take its address, or an incoming row's, for one the person has paid.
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
const renderAsset = (name: string) =>
  inNav(
    <LiveAssetDetail
      asset={{ name, amountBase: 0n, scale: 6, decimals: 6, isNative: false }}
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

describe("Home's Activity", () => {
  it('folds a row that moved nothing, out and in, a fake token\'s "sent" and an unlisted arrival, and says so', async () => {
    await onBase(
      [
        row('c1', {}),
        row('c2', { direction: 'in' }),
        row('c3', { asset: FAKE, amount: 250 }),
        row('c4', { asset: 'SPAM', direction: 'in', amount: 9999 }),
        row('c5', { amount: 5 }),
      ],
      { discovered: [USDC, FAKE_TOKEN, token('SPAM', false, 'c')] },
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

  it('keeps a real send: a listed token, one the person tracks, one still unchecked, one with our fee', async () => {
    await onBase(
      [
        row('d1', { amount: 5 }),
        row('d2', { asset: 'MINE', amount: 7 }),
        row('d3', { asset: 'NEWCOIN', amount: 3 }),
        row('d4', { asset: FAKE, amount: 2, feeEvr: 0.00001 }),
        row('d5', { feeEvr: 0.00001 }),
      ],
      {
        tracked: [token('MINE', false, 'd')],
        // NEWCOIN has a second contract not vouched for: whose row it is cannot be told, so it stays.
        discovered: [USDC, token('MINE', false, 'e'), token('NEWCOIN', undefined, 'f'), token('NEWCOIN', false, '9'), FAKE_TOKEN],
      },
    );
    renderHome();
    expect(['d1', 'd2', 'd3', 'd4', 'd5'].map(shows)).toEqual([true, true, true, true, true]);
    expect(note()).toBeNull();
  }, 60_000);

  it("never folds the chain's own coin, whatever a token calls itself", async () => {
    await onBase(
      [
        row('e1', { asset: 'ETH' }),
        row('e2', { asset: 'ETH', amount: 0.5 }),
        row('e3', { asset: 'ETH', direction: 'in', amount: 1 }),
      ],
      { discovered: [token('ETH', false, 'b')] },
    );
    renderHome();
    expect(['e1', 'e2', 'e3'].map(shows)).toEqual([true, true, true]);
    expect(note()).toBeNull();
  }, 60_000);

  it('never folds a staking row', async () => {
    await onBase([row('e4', { staking: { kind: 'claim', validator: 'val' } })], { discovered: [USDC] });
    renderHome();
    expect(shows('e4')).toBe(true);
    expect(note()).toBeNull();
  }, 60_000);

  it("keeps a chain's own token although a copy of its name was found and not vouched for", async () => {
    // USDC is one of Base's own tokens: it need not be among the found ones.
    await onBase([row('f1', { amount: 5 }), row('f2', { direction: 'in', amount: 6 })], {
      discovered: [token('USDC', false, 'b')],
    });
    renderHome();
    expect(['f1', 'f2'].map(shows)).toEqual([true, true]);
    expect(note()).toBeNull();
  }, 60_000);

  it("leaves another chain's rows as they were", async () => {
    await onChain('mainnet', [row('a7', { asset: 'SATORIEVR' })]);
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
  const SPAM = token('SPAM', false, 'c');
  const spam = () => row('c4', { asset: 'SPAM', direction: 'in', amount: 9999 });

  it('is not lit by rows the list hides', async () => {
    await read([spam(), row('c1', {}), row('c3', { asset: FAKE, amount: 250 })], { discovered: [USDC, FAKE_TOKEN, SPAM] });
    expect(badge()).toBeNull();
  }, 60_000);

  it('is still lit by a real payment in', async () => {
    await read([row('c6', { direction: 'in', amount: 6 }), spam()], { discovered: [USDC, SPAM] });
    expect(badge()).toBe('1');
  }, 60_000);

  it('goes out when a row already held is judged unlisted, with no new read', async () => {
    await read([spam()], {});
    expect(badge()).toBe('1');
    act(() => storeMod.useLiveStore.setState({ evmTokens: { tracked: [], discovered: [SPAM] } }));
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
      [row('c1', { asset: FAKE }), row('c3', { asset: FAKE, amount: 250 }), row('c4', { asset: FAKE, direction: 'in', amount: 250 })],
      { discovered: [FAKE_TOKEN] },
    );
    renderAsset(FAKE);
    expect(['c1', 'c3', 'c4'].map(shows)).toEqual([false, true, true]);
    expect(note()).toHaveTextContent('1 transfer that moved nothing hidden. Show');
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
    await onBase([row('c3', { asset: FAKE, amount: 250 })], { discovered: [FAKE_TOKEN] });
    renderTx(H('c3'));
    expect(screen.getByTestId('live-tx-not-payment')).toHaveTextContent(
      'An unlisted token can show a payment you never made, so do not copy this address.',
    );
    expect(page()).not.toHaveTextContent(/Sent|Received/);
    expect(screen.queryByRole('button', { name: 'Copy address' })).toBeNull();
  }, 60_000);

  it('a real send and an unlisted arrival read as before', async () => {
    await onBase([row('c5', { amount: 5 }), row('c4', { asset: 'SPAM', direction: 'in', amount: 9 })], {
      discovered: [USDC, token('SPAM', false, 'c')],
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

  async function paste(address: string, planted: LiveTransaction) {
    await onBase([planted, realSend()], { discovered: [USDC, FAKE_TOKEN] });
    storeMod.useLiveStore.setState({ addressBook: [{ label: 'Friend', address: CONTACT }] });
    inNav(<LiveSendEvm onBack={() => {}} onDone={() => {}} />);
    fireEvent.change(screen.getByTestId('live-send-to'), { target: { value: address } });
  }

  it.each([
    ['a "sent" row that moved nothing', { counterparty: PLANTED }],
    ['a fake token\'s "sent" row', { asset: FAKE, amount: 40, counterparty: PLANTED }],
    ['dust that came in', { asset: 'ETH', direction: 'in' as const, amount: 0.000001, counterparty: PLANTED }],
  ])('%s does not make a look-alike one the person has paid', async (_, over) => {
    await paste(PLANTED, row('f2', over));
    expect(screen.getByTestId('live-send-lookalike')).toHaveTextContent('(0x12AB…Cd78)');
    expect(screen.getByTestId('live-send-first-time')).toBeInTheDocument();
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
