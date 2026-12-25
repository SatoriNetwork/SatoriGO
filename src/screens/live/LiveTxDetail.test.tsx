/**
 * @vitest-environment jsdom
 *
 * LiveTxDetail against a mocked store. Two things the 1.4.3 audit found on a
 * Monero row: the amount was rounded to 8 decimals for a 12-decimal coin, and
 * the counterparty placeholder was cut to "Monero (pr…rivate)" next to a Copy
 * button that copied the placeholder. The decimals now come from the chain
 * and a hidden counterparty is worded, not copied.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { LiveTransaction } from '../../services/chain/electrumProvider';

const hoisted = vi.hoisted(() => ({
  family: 'monero' as 'monero' | 'utxo' | 'evm' | 'zcash' | 'substrate' | 'neb',
  evmChain: null as null | { key: string; explorerTxUrl: string; nativeTicker: string; nativeDecimals: number },
  ticker: 'XMR',
  decimals: 12,
  state: {
    txs: [] as LiveTransaction[],
    explorerUrlTemplate: '',
    evm: { chains: [] as unknown[] },
    evmStaking: { snapshot: null },
    addressScan: {},
    evmTokens: { tracked: [], discovered: [] },
  },
}));

vi.mock('../../store/liveStore', () => {
  const useLiveStore = (selector: (s: typeof hoisted.state) => unknown) => selector(hoisted.state);
  useLiveStore.getState = () => hoisted.state;
  return {
    useLiveStore,
    nativeTickerFor: () => hoisted.ticker,
    nativeDecimalsFor: () => hoisted.decimals,
    isNativeAssetId: (asset: string) => asset.toUpperCase() === hoisted.ticker,
    activeFamily: () => hoisted.family,
    activeEvmChain: () => hoisted.evmChain,
  };
});

import { LiveTxDetail, MONERO_COUNTERPARTY_NOTE, resolveExplorerUrl } from './LiveTxDetail';
import { MONERO_EXPLORER_TX_URL } from '../../store/moneroChains';
import { ZCASH_EXPLORER_TX_URL } from '../../store/zcashChain';
import { TAO_EXPLORER_TX_URL } from '../../store/taoChain';
import { NavProvider, type NavContextValue } from './LiveNav';

const NAV: NavContextValue = { tab: 'activity', section: 'home', openTab: vi.fn(), openSettings: vi.fn() };

function tx(over: Partial<LiveTransaction>): LiveTransaction {
  return {
    txid: 'abc123',
    asset: 'XMR',
    direction: 'in',
    amount: 1,
    feeEvr: 0,
    status: 'confirmed',
    timestamp: 1_700_000_000_000,
    counterparty: '',
    ...over,
  };
}

function renderDetail(txid = 'abc123') {
  return render(
    <NavProvider value={NAV}>
      <LiveTxDetail txid={txid} onBack={vi.fn()} />
    </NavProvider>,
  );
}

describe('LiveTxDetail', () => {
  afterEach(() => {
    cleanup();
    hoisted.family = 'monero';
    hoisted.ticker = 'XMR';
    hoisted.decimals = 12;
    hoisted.evmChain = null;
    hoisted.state.explorerUrlTemplate = '';
  });

  it('shows a Monero amount at the chain\'s 12 decimals, not a fixed 8', () => {
    hoisted.state.txs = [tx({ amount: 0.123456789012 })];
    renderDetail();
    expect(screen.getByTestId('live-tx-amount').textContent).toBe('+0.123456789012 XMR');
  });

  it('words a hidden Monero counterparty in full and offers nothing to copy', () => {
    hoisted.state.txs = [tx({ direction: 'out', amount: 0.5, feeEvr: 0.000004 })];
    renderDetail();
    const note = screen.getByTestId('live-tx-counterparty-private');
    expect(note.textContent).toBe(MONERO_COUNTERPARTY_NOTE);
    expect(note.textContent).not.toContain('…');
    expect(screen.queryByLabelText('Copy address')).toBeNull();
    // The txid itself is still copyable.
    expect(screen.getByTestId('live-tx-copy-txid')).toBeTruthy();
    expect(screen.getByText('0.000004 XMR')).toBeTruthy();
  });

  it('a UTXO row keeps its copyable counterparty and 8 decimals', () => {
    hoisted.family = 'utxo';
    hoisted.ticker = 'EVR';
    hoisted.decimals = 8;
    hoisted.state.txs = [tx({ asset: 'EVR', amount: 0.123456789012, counterparty: 'Ef4EiYqL2C8LN6Y8AcV1shGFv6MV8hHCgF' })];
    renderDetail();
    expect(screen.getByTestId('live-tx-amount').textContent).toBe('+0.12345679 EVR');
    expect(screen.getByLabelText('Copy address')).toBeTruthy();
    expect(screen.queryByTestId('live-tx-counterparty-private')).toBeNull();
  });

  describe('View on explorer (every chain family)', () => {
    const HASH = '8d393b5a304d2ba25b9a50aaf817a784b992025fa7aec173943e268120790356';

    function explorerLink(): HTMLAnchorElement {
      const a = screen.getByTestId('live-tx-explorer') as HTMLAnchorElement;
      expect(a.tagName).toBe('A');
      expect(a.className).toBe('link');
      expect(a.target).toBe('_blank');
      expect(a.rel).toContain('noopener');
      expect(a.textContent).toBe('View on explorer');
      return a;
    }

    it('UTXO: resolves the active chain template', () => {
      hoisted.family = 'utxo';
      hoisted.ticker = 'RVN';
      hoisted.decimals = 8;
      hoisted.state.explorerUrlTemplate = 'https://rvn.cryptoscope.io/tx/?txid={txid}';
      hoisted.state.txs = [tx({ txid: HASH, asset: 'RVN' })];
      renderDetail(HASH);
      expect(explorerLink().href).toBe(`https://rvn.cryptoscope.io/tx/?txid=${HASH}`);
    });

    it("EVM: uses the chain's own explorerTxUrl, never a foreign stored template", () => {
      hoisted.family = 'evm';
      hoisted.ticker = 'ETH';
      hoisted.decimals = 18;
      hoisted.evmChain = { key: 'ethereum', explorerTxUrl: 'https://etherscan.io/tx/{txid}', nativeTicker: 'ETH', nativeDecimals: 18 };
      // The EVM target's stored slot is Evrmore's bare key, so it can hold Evrmore's explorer.
      hoisted.state.explorerUrlTemplate = 'https://evr.cryptoscope.io/tx/?txid={txid}';
      const evmHash = `0x${'ab'.repeat(32)}`;
      hoisted.state.txs = [tx({ txid: evmHash, asset: 'ETH' })];
      renderDetail(evmHash);
      expect(explorerLink().href).toBe(`https://etherscan.io/tx/${evmHash}`);
    });

    it('Monero: links the public tx hash only, never a key or any other private data', () => {
      hoisted.state.explorerUrlTemplate = MONERO_EXPLORER_TX_URL;
      hoisted.state.txs = [tx({ txid: HASH })];
      renderDetail(HASH);
      const href = explorerLink().href;
      expect(href).toBe(`https://xmrchain.net/tx/${HASH}`);
      expect(href).not.toMatch(/viewkey|view_key|key=|[?&#]/i);
    });

    it('Zcash: links to zcashexplorer.app', () => {
      hoisted.family = 'zcash';
      hoisted.ticker = 'ZEC';
      hoisted.decimals = 8;
      hoisted.state.explorerUrlTemplate = ZCASH_EXPLORER_TX_URL;
      hoisted.state.txs = [tx({ txid: HASH, asset: 'ZEC' })];
      renderDetail(HASH);
      expect(explorerLink().href).toBe(`https://mainnet.zcashexplorer.app/transactions/${HASH}`);
    });

    it('Zcash: a local unrecognised:<sha256> placeholder id gets no link', () => {
      hoisted.family = 'zcash';
      hoisted.ticker = 'ZEC';
      hoisted.decimals = 8;
      hoisted.state.explorerUrlTemplate = ZCASH_EXPLORER_TX_URL;
      const pseudo = `unrecognised:${HASH}`;
      hoisted.state.txs = [tx({ txid: pseudo, asset: 'ZEC' })];
      renderDetail(pseudo);
      expect(screen.queryByTestId('live-tx-explorer')).toBeNull();
      expect(resolveExplorerUrl(ZCASH_EXPLORER_TX_URL, pseudo)).toBe('');
    });

    it('Bittensor: links the extrinsic hash on taostats.io', () => {
      hoisted.family = 'substrate';
      hoisted.ticker = 'TAO';
      hoisted.decimals = 9;
      hoisted.state.explorerUrlTemplate = TAO_EXPLORER_TX_URL;
      const extrinsic = `0x${'cd'.repeat(32)}`;
      hoisted.state.txs = [tx({ txid: extrinsic, asset: 'TAO' })];
      renderDetail(extrinsic);
      expect(explorerLink().href).toBe(`https://taostats.io/extrinsic/${extrinsic}`);
    });

    it('a chain with no known explorer shows no link at all', () => {
      hoisted.family = 'utxo';
      hoisted.ticker = 'WJK';
      hoisted.decimals = 8;
      hoisted.state.explorerUrlTemplate = '';
      hoisted.state.txs = [tx({ txid: HASH, asset: 'WJK' })];
      renderDetail(HASH);
      expect(screen.queryByTestId('live-tx-explorer')).toBeNull();
    });
  });

  // On the Bitcoin kind and on Zcash a sent row of the coin is what left the wallet, the fee inside it; on the
  // others the row's amount is already what was sent.
  describe('Amount and Network fee on a sent payment', () => {
    /** The page's figures for one row of a `family` wallet whose coin is `ticker`: the one at the top, and the two rows. */
    function figures(family: typeof hoisted.family, ticker: string, over: Partial<LiveTransaction>) {
      hoisted.family = family;
      hoisted.ticker = ticker;
      hoisted.decimals = 8;
      hoisted.state.txs = [tx({ asset: ticker, direction: 'out', amount: 5.002486, feeEvr: 0.002486, ...over })];
      renderDetail();
      const rows = Object.fromEntries(
        [...document.querySelectorAll('.sum-row')].map((row) => [row.children[0].textContent, row.children[1].textContent]),
      );
      return { top: screen.getByTestId('live-tx-amount').textContent, amount: rows['Amount'], fee: rows['Network fee'] };
    }

    it.each([
      ['Evrmore', 'EVR', 'pending'],
      ['Evrmore', 'EVR', 'confirmed'],
      ['Ravencoin', 'RVN', 'confirmed'],
      ['the Bitcoin kind', 'BTC', 'confirmed'],
    ] as const)('on %s (%s, %s) Amount is what went to the receiver, the top what left the wallet', (_chain, coin, status) => {
      expect(figures('utxo', coin, { status })).toEqual({
        top: `−5.002486 ${coin}`,
        amount: `5 ${coin}`,
        fee: `0.002486 ${coin}`,
      });
    });

    it.each(['pending', 'confirmed'] as const)('on Zcash (%s) Amount is what went to the receiver', (status) => {
      expect(figures('zcash', 'ZEC', { status, amount: 1.0001, feeEvr: 0.0001 })).toEqual({
        top: '−1.0001 ZEC',
        amount: '1 ZEC',
        fee: '0.0001 ZEC',
      });
    });

    it('a payment to oneself has no Amount: only the fee left the wallet', () => {
      expect(figures('utxo', 'EVR', { amount: 0.002486 })).toEqual({
        top: '−0.002486 EVR',
        amount: undefined,
        fee: '0.002486 EVR',
      });
    });

    // A row from one address's read, or one the phone kept from before, can carry a float's leftovers past
    // the coin's 8 places.
    it('a payment to oneself has no Amount where its row carries the leftovers of a float', () => {
      expect(figures('utxo', 'EVR', { amount: 0.0024860000000000004 })).toEqual({
        top: '−0.002486 EVR',
        amount: undefined,
        fee: '0.002486 EVR',
      });
    });

    it('an asset sent keeps its Amount: the fee is in the coin', () => {
      expect(figures('utxo', 'EVR', { asset: 'SATORIEVR', amount: 12 })).toEqual({
        top: '−12 SATORIEVR',
        amount: '12 SATORIEVR',
        fee: '0.002486 EVR',
      });
    });

    it('a row whose fee is not known says its Amount as before', () => {
      expect(figures('zcash', 'ZEC', { feeEvr: 0 })).toEqual({ top: '−5.002486 ZEC', amount: '5.002486 ZEC', fee: undefined });
    });

    it('a payment received has nothing taken off its Amount', () => {
      expect(figures('utxo', 'EVR', { direction: 'in' })).toEqual({ top: '+5.002486 EVR', amount: '5.002486 EVR', fee: undefined });
    });

    it.each([
      ['evm', 'ETH'],
      ['monero', 'XMR'],
      ['substrate', 'TAO'],
      ['neb', 'NEB'],
    ] as const)('on %s (%s) the fee is not inside the amount, which stays as it is', (family, coin) => {
      expect(figures(family, coin, { amount: 5 })).toEqual({ top: `−5 ${coin}`, amount: `5 ${coin}`, fee: `0.002486 ${coin}` });
    });

    // A contract call that moves no coin and no token (an approve): the row's amount is 0 before any fee is
    // taken off, so it is not a payment to oneself and the line stays.
    it('a call of no value on an EVM chain keeps its Amount line, reading 0', () => {
      expect(figures('evm', 'ETH', { amount: 0 })).toEqual({ top: '−0 ETH', amount: '0 ETH', fee: '0.002486 ETH' });
    });
  });

  it('says an asset was made and what was destroyed for it, not who it came from', () => {
    hoisted.family = 'utxo';
    hoisted.ticker = 'EVR';
    hoisted.decimals = 8;
    hoisted.state.txs = [
      tx({ asset: 'WALKNINE', amount: 100, feeEvr: 0.00339, destroyedNative: 500, counterparty: 'EXissueAssetXXXXXXXXXXXXXXXXYiYRBD' }),
    ];
    renderDetail();
    const rows = [...document.querySelectorAll('.sum-row')].map((row) => [...row.children].map((c) => c.textContent).join(': '));
    expect(rows).toEqual(
      expect.arrayContaining(['Action: Made', 'Amount: 100 WALKNINE', 'Destroyed for good: 500 EVR', 'Network fee: 0.00339 EVR']),
    );
    expect(rows.filter((row) => /^(From|To|Direction):/.test(row))).toEqual([]);
    expect(screen.getByTestId('live-tx-amount').textContent).toBe('+100 WALKNINE');
  });
});
