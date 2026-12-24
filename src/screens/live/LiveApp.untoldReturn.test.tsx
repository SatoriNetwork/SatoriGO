/**
 * @vitest-environment jsdom
 *
 * A RETURN AT A BAD MOMENT, in the Android app. The page is told a return when the app is in front
 * again, and also when a select's list or a system prompt gives the window back in a stay Android did
 * not tell of (MainActivity.java). The return restarts the chain connection and checks the lock. Here
 * the real app, store, wallet service and connection run over a scripted server, and the return is
 * fired where it could lock the wallet or lose the person's place.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PhoneLockAnswer } from '../../platform/types';

type Coin = { tx_hash: string; tx_pos: number; height: number; value: number };

const net = vi.hoisted(() => {
  const s = {
    /** By `<chain>:<script hash>`. */
    coins: new Map<string, { tx_hash: string; tx_pos: number; height: number; value: number }[]>(),
    raws: new Map<string, string>(),
    /** Every request a server got. */
    got: [] as { chain: string; method: string }[],
    /** Replies this says yes to wait in `held` for release(). */
    hold: null as null | ((method: string, chain: string) => boolean),
    held: [] as (() => void)[],
    broadcasts: [] as string[],
    /** Connections a return has closed with something unanswered. */
    cut: 0,
    release() {
      s.hold = null;
      s.held.splice(0).forEach((send) => send());
    },
  };
  class Server {
    static OPEN = 1;
    readyState = 0;
    onopen: ((e: unknown) => void) | null = null;
    onmessage: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    onclose: ((e: unknown) => void) | null = null;
    private out = 0;
    private chain: string;
    constructor(url: string) {
      this.chain = /rvn|raven/i.test(url) ? 'rvn' : 'evr';
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.({});
      }, 5);
    }
    close() {
      if (this.out > 0) s.cut++;
      this.readyState = 3;
    }
    send(data: string) {
      const { id, method, params } = JSON.parse(data);
      s.got.push({ chain: this.chain, method });
      this.out++;
      const [key, asset] = params as [string, unknown];
      const held = s.coins.get(`${this.chain}:${key}`) ?? [];
      let result: unknown = null;
      let error: unknown;
      if (method === 'server.version') result = ['ElectrumX', '1.10'];
      else if (method === 'blockchain.block.header') result = chainHeader(this.chain === 'rvn' ? 'ravencoin-mainnet' : 'mainnet', params[0] as number);
      else if (method === 'blockchain.scripthash.get_history') result = held.map((c) => ({ tx_hash: c.tx_hash, height: c.height }));
      else if (method === 'blockchain.scripthash.get_balance') result = { confirmed: asset ? 0 : held.reduce((n, c) => n + c.value, 0), unconfirmed: 0 };
      else if (method === 'blockchain.scripthash.listunspent') result = typeof asset === 'string' ? [] : held;
      else if (method === 'blockchain.transaction.get') {
        result = s.raws.get(key);
        if (!result) error = { code: 2, message: 'No such mempool or blockchain transaction.' };
      } else if (method === 'blockchain.transaction.broadcast') {
        s.broadcasts.push(key);
      } else if (method === 'blockchain.estimatefee') result = 0.0001;
      else if (method === 'blockchain.headers.subscribe') result = { height: 100 };
      else error = { code: -32601, message: 'unknown method' };
      const reply = () => {
        if (this.readyState !== 1) return;
        this.out--;
        this.onmessage?.({ data: JSON.stringify(error ? { id, error } : { id, result }) });
      };
      if (method !== 'server.version' && method !== 'blockchain.block.header' && s.hold?.(method, this.chain)) s.held.push(reply);
      else setTimeout(reply, 1);
    }
  }
  (globalThis as { WebSocket: unknown }).WebSocket = Server;
  return s;
});

const phone = vi.hoisted(() => ({
  /** Null: a build with no phone's lock and no fingerprint (an app password is then required). */
  lock: null as null | (() => Promise<PhoneLockAnswer>),
  finger: null as null | (() => Promise<string>),
}));

vi.mock('#platform-native', async (original) => {
  const off = await original<typeof import('#platform-native')>();
  return {
    ...off,
    get nativePhoneLock() {
      return async () => (phone.lock ? phone.lock() : ('passed' as const));
    },
    nativeBiometric: {
      kind: async () => (phone.finger ? 'fingerprint' : null),
      has: async () => !!phone.finger,
      read: async () => ({ value: await phone.finger!() }),
      save: async () => undefined,
      removeAll: async () => undefined,
    },
  };
});
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('./LiveHome', () => ({ LiveHome: (p: { onSend: () => void }) => <button data-testid="go-send" onClick={p.onSend} /> }));

import { LiveApp } from './LiveApp';
import { liveService, useLiveStore } from '../../store/liveStore';
import { planMagicImport, runMagicImport } from '../../services/magicImport';
import { setBiometricUnlockEnabled } from '../../services/biometricUnlock';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET, type ChainNetwork } from '../../services/chain/chainParams';
import { addressToScript, deriveAddress, mnemonicToSeed, scriptToElectrumScripthash } from '../../services/chain/keys';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { coherentUtxos } from '../../test/prevout';
import { chainHeader } from '../../test/electrumChain';
import { bytesToHex } from '@noble/hashes/utils';

/** Phrases BIP39 publishes among its test vectors, never to be funded. */
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const PASSWORD = 'one password for the whole wallet';
const COIN = 100_000_000;

const state = () => useLiveStore.getState();
const slow = { timeout: 60_000 };

const addressOf = async (words: string, chain: ChainNetwork, index = 0) =>
  deriveAddress(await mnemonicToSeed(words), chain, 0, 0, index).address;

async function fund(chain: ChainNetwork, tag: string, words: string, index: number, value: number, txid: string) {
  const script = addressToScript(await addressOf(words, chain, index));
  const coin: Coin = coherentUtxos(
    [{ tx_hash: txid.repeat(64), tx_pos: 0, height: 1, value }],
    net.raws,
    bytesToHex(script),
  )[0];
  const at = `${tag}:${scriptToElectrumScripthash(script)}`;
  net.coins.set(at, [...(net.coins.get(at) ?? []), coin]);
}

/** A select's list, or a prompt, gives the window back in a stay Android did not tell of. */
let reconnects = 0;
const comeBack = () => {
  window.dispatchEvent(new Event('focus'));
  window.dispatchEvent(new Event('satori-resume'));
};
const shown = (ticker: string) => state().assets.find((a) => a.name === ticker)?.amountBase;
const shows = (ticker: string, sats: number) => waitFor(() => expect(shown(ticker)).toBe(BigInt(sats)), slow);

/** Magic's words moved in, the app password set, the app drawn and open on Evrmore. */
async function open(...phrases: string[]) {
  const items = planMagicImport({ mnemonics: JSON.stringify(phrases) }).items;
  await runMagicImport(liveService(), items);
  render(<LiveApp />);
  await waitFor(() => expect(state().phase).toBe('force-app-password'), slow);
  await act(async () => {
    expect((await state().completeForcedAppPassword(PASSWORD)).ok).toBe(true);
    await state().finishForcedAppPassword();
  });
  expect(state().phase).toBe('ready');
}
/** What the open started has ended. */
async function settled() {
  let before = -1;
  await act(async () => {
    while (before !== net.got.length || state().addressScan.scanning) {
      before = net.got.length;
      await new Promise((r) => setTimeout(r, 250));
    }
  });
}

beforeEach(async () => {
  vi.stubGlobal('__NATIVE__', true);
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
  setStorageForTests(new MemoryStorageAdapter());
  net.coins.clear();
  net.raws.clear();
  net.release();
  phone.lock = null;
  phone.finger = null;
  await state().resetLiveWallet();
  useLiveStore.setState({ phase: 'boot' });
  net.got.length = 0;
  net.broadcasts.length = 0;
  net.cut = 0;
  const service = liveService();
  const real = service.reconnect.bind(service);
  reconnects = 0;
  vi.spyOn(service, 'reconnect').mockImplementation(() => {
    reconnects++;
    real();
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a return while the moved wallet's first read of its chain is out", () => {
  it('still ends with everything it holds counted', async () => {
    await fund(EVRMORE_MAINNET, 'evr', WORDS, 0, 2 * COIN, 'a');
    await fund(EVRMORE_MAINNET, 'evr', WORDS, 5, 3 * COIN, 'b');
    net.hold = (method) => method === 'blockchain.scripthash.get_history';
    await open(WORDS);
    await waitFor(() => expect(net.held.length).toBeGreaterThan(1), slow);

    act(comeBack);
    expect(reconnects).toBe(1);
    expect(net.cut).toBeGreaterThan(0);
    net.release();
    await settled();
    // The poll, 20 s later.
    await act(() => state().refresh({ silent: true }));
    await settled();

    expect(state().addressScan.result?.complete).toBe(true);
    expect(shown('EVR')).toBe(BigInt(5 * COIN));
  }, 120_000);
});

describe('a return between picking another chain and that chain being open', () => {
  async function both() {
    await fund(EVRMORE_MAINNET, 'evr', WORDS, 0, 8 * COIN, 'e');
    await fund(RAVENCOIN_MAINNET, 'rvn', WORDS, 0, 5 * COIN, 'f');
    await open(WORDS);
    await shows('EVR', 8 * COIN);
    await settled();
  }

  async function onRavencoin() {
    await settled();
    expect(state().address).toBe(await addressOf(WORDS, RAVENCOIN_MAINNET));
    expect(state().phase).toBe('ready');
    expect(shown('EVR')).toBeUndefined();
    await shows('RVN', 5 * COIN);
    expect(state().error).toBeNull();
    expect(state().network?.state).toBe('connected');
  }

  it('lands on the picked chain when it comes before the switch has begun', async () => {
    await both();
    await act(async () => {
      const switching = state().switchChain(RAVENCOIN_MAINNET.chainId);
      comeBack();
      await switching;
    });
    expect(reconnects).toBe(1);
    await onRavencoin();
  }, 120_000);

  it("and when it comes with the picked chain's first read out", async () => {
    await both();
    net.hold = (method, chain) => chain === 'rvn' && method !== 'blockchain.scripthash.get_history';
    await act(() => state().switchChain(RAVENCOIN_MAINNET.chainId));
    await waitFor(() => expect(net.held.length).toBeGreaterThan(0), slow);
    act(comeBack);
    expect(net.cut).toBeGreaterThan(0);
    net.release();
    await onRavencoin();
  }, 120_000);
});

describe('a return set off by the prompt that opens the wallet', () => {
  /** Returns as the prompt closes, before its answer is in, and again while the answer is being used. */
  function answering<T>(value: T, count: { n: number }) {
    return async () => {
      count.n++;
      await new Promise((r) => setTimeout(r, 50));
      comeBack();
      setTimeout(comeBack, 0);
      return value;
    };
  }

  it('the app password by fingerprint: asked once, open, not locked again', async () => {
    await open(WORDS);
    await settled();
    const asked = { n: 0 };
    await setBiometricUnlockEnabled(true);
    phone.finger = answering(PASSWORD, asked);
    const lockApp = vi.spyOn(liveService(), 'lockApp');
    await act(async () => state().lock());
    expect(lockApp).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(state().phase).toBe('ready'), slow);
    await settled();
    act(comeBack);
    await settled();
    expect(asked.n).toBe(1);
    expect(lockApp).toHaveBeenCalledTimes(1);
    expect(state().phase).toBe('ready');
  }, 120_000);

  it("the phone's lock, for a wallet with no password: asked once, open, not locked again", async () => {
    await liveService().import(WORDS, '', 'mainnet', 'Wallet');
    await state().declineAppPassword();
    render(<LiveApp />);
    await waitFor(() => expect(state().phase).toBe('ready'), slow);
    await settled();
    const asked = { n: 0 };
    phone.lock = answering('passed' as const, asked);
    await act(async () => state().lock());
    const lock = vi.spyOn(state(), 'lock');
    expect(state().phase).toBe('locked');
    await act(async () => {
      await state().unlock('');
    });
    await settled();
    act(comeBack);
    await settled();
    expect(asked.n).toBe(1);
    expect(lock).not.toHaveBeenCalled();
    expect(state().phase).toBe('ready');
  }, 120_000);
});

describe('a return with a payment in hand', () => {
  async function review() {
    await fund(EVRMORE_MAINNET, 'evr', WORDS, 0, 8 * COIN, 'e');
    await open(WORDS);
    await shows('EVR', 8 * COIN);
    await settled();
    const to = await addressOf(OTHER, EVRMORE_MAINNET);
    fireEvent.click(screen.getByTestId('go-send'));
    fireEvent.change(await screen.findByTestId('live-send-to'), { target: { value: to } });
    fireEvent.change(screen.getByTestId('live-send-amount'), { target: { value: '1.5' } });
    act(comeBack);
    await settled();
    expect(screen.getByTestId('live-send-amount')).toHaveValue('1.5');
    expect(screen.getByTestId('live-send-to')).toHaveValue(to);
    fireEvent.click(screen.getByRole('button', { name: /Review transaction/i }));
    await screen.findByTestId('live-send-review', {}, slow);
    return to;
  }

  it('on its review: the same payment stays, and nothing is handed over', async () => {
    const to = await review();
    const plan = state().sendPlan;
    act(comeBack);
    await settled();
    expect(state().sendPlan).toBe(plan);
    expect(screen.getByTestId('live-send-review').textContent).toContain('1.5');
    expect(screen.getByTestId('live-send-review').textContent).toContain(to.slice(-6));
    expect(net.broadcasts).toHaveLength(0);
  }, 120_000);
});
