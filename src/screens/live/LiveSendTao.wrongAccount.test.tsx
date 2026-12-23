/**
 * @vitest-environment jsdom
 *
 * A Bittensor review that is slow to come back, and another wallet opened meanwhile. The real screen,
 * the real store and the real signer; only the node is a fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const node = vi.hoisted(() => ({
  submitted: [] as string[],
  /** How many times a fee was asked for. Each is asked with a send already signed. */
  priced: 0,
  /** The next payment_queryInfo waits on this: a node that is slow for one review. */
  hold: null as Promise<void> | null,
  /** The answer to a transaction handed over waits on this. */
  taking: null as Promise<void> | null,
}));

// A build with no gateway has no Bittensor at all; the address is never reached (fetch refuses).
vi.mock('../../services/gateway', async (original) => ({
  ...(await original<typeof import('../../services/gateway')>()),
  gatewayUrl: () => 'https://gateway.test',
}));

vi.mock('../../store/taoBalances', async (original) => {
  const real = await original<typeof import('../../store/taoBalances')>();
  const { encodeAccountInfo } = await import('../../services/chain/substrate/scale');
  const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
  const rpc = {
    nodeSet: 'main',
    async runtime(): Promise<never> {
      throw new Error('no digest');
    },
    async call(method: string, params: unknown[]): Promise<unknown> {
      switch (method) {
        case 'state_getRuntimeVersion':
          return { specName: 'node-subtensor', specVersion: 470, transactionVersion: 1 };
        case 'chain_getFinalizedHead':
          return hash(9_168_516);
        case 'chain_getHeader':
          return { number: '0x8be6c4', parentHash: hash(9_168_515) };
        case 'state_getStorage':
          return encodeAccountInfo({ nonce: 3, consumers: 0, providers: 1, sufficients: 0, free: 5_000_000_000n, reserved: 0n, frozen: 0n, flags: 0n });
        case 'system_accountNextIndex':
          return 3;
        case 'payment_queryInfo': {
          node.priced++;
          const held = node.hold;
          node.hold = null;
          if (held) await held;
          return { partialFee: '83124' };
        }
        case 'state_call':
          return '0x00' + '00'.repeat(40);
        case 'author_submitExtrinsic':
          node.submitted.push(String(params[0]));
          await node.taking;
          return hash(1);
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
  };
  return { ...real, taoRpcClient: () => rpc };
});

import { useLiveStore } from '../../store/liveStore';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { abortTaoInclusionPolls } from '../../store/taoSend';
import { decodeSignedExtrinsic } from '../../services/chain/substrate/extrinsic';
import { TAO_PROFILE } from '../../services/chain/substrate/tao';
import { ss58Encode } from '../../services/chain/substrate/ss58';
import { LiveSendTao } from './LiveSendTao';
import { NavProvider, type NavContextValue } from './LiveNav';

// Words published by BIP39 itself.
const PHRASE_A = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const PHRASE_B = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const PW = 'password123';
const TO_A = ss58Encode(new Uint8Array(32).fill(7), 42);
const TO_B = ss58Encode(new Uint8Array(32).fill(9), 42);
const NAV: NavContextValue = { tab: 'assets', section: 'home', openTab: vi.fn(), openSettings: vi.fn() };

const state = () => useLiveStore.getState();

class NoNetWebSocket {
  constructor() {
    throw new Error('no network in unit tests');
  }
}

async function taoWallet(phrase: string, name: string): Promise<{ id: string; address: string }> {
  await state().importWallet(phrase, PW, name, 'mainnet');
  await state().loadWallets();
  const added = await state().enableChain('tao:mainnet', PW);
  expect(added).toEqual({ ok: true });
  await state().loadWallets();
  const w = state().wallets.find((x) => x.id === state().activeWalletId)!;
  return { id: w.id, address: w.address! };
}

const openSend = () =>
  render(
    <NavProvider value={NAV}>
      <LiveSendTao onBack={vi.fn()} onDone={vi.fn()} />
    </NavProvider>,
  );

async function review(to: string, amount: string): Promise<void> {
  fireEvent.change(screen.getByTestId('live-tao-send-to'), { target: { value: to } });
  fireEvent.change(screen.getByTestId('live-tao-send-amount'), { target: { value: amount } });
  await act(async () => {
    fireEvent.click(screen.getByTestId('live-tao-send-submit'));
  });
}

/** Another wallet, opened as a person opens it: switched to, and its password typed where it asks. */
async function open(id: string): Promise<void> {
  await state().switchWallet(id);
  if (state().phase !== 'ready') expect(await state().unlock(PW)).toBe(true);
}

/** A presses Review and the node is slow; B is opened, and B's own review is drawn. */
async function slowReviewThenAnotherWallet() {
  const a = await taoWallet(PHRASE_A, 'Alpha');
  const b = await taoWallet(PHRASE_B, 'Beta');
  await open(a.id);

  let answer!: () => void;
  node.hold = new Promise<void>((resolve) => (answer = resolve));
  openSend();
  await review(TO_A, '1');
  await waitFor(() => expect(node.hold).toBeNull()); // A's review is now waiting on the node
  // A wallet switch replaces the whole app with the switching screen (LiveApp), so this one goes.
  cleanup();
  await act(() => open(b.id));

  openSend();
  await review(TO_B, '0.5');
  await screen.findByTestId('live-tao-send-review');
  expect(state().taoSend?.to).toBe(TO_B);

  // Now the node answers the first wallet's review.
  await act(async () => {
    answer();
    await new Promise((r) => setTimeout(r, 50));
  });
  return { a, b };
}

async function pressConfirm(): Promise<void> {
  const password = screen.queryByTestId('live-tao-send-password');
  if (password) fireEvent.change(password, { target: { value: PW } });
  const tick = screen.queryByRole('checkbox');
  if (tick) fireEvent.click(tick);
  await act(async () => {
    fireEvent.click(screen.getByTestId('live-tao-broadcast'));
  });
}

async function confirm(): Promise<void> {
  await pressConfirm();
  await waitFor(() => expect(node.submitted.length).toBe(1), { timeout: 5000 });
}

const sent = () => {
  const x = decodeSignedExtrinsic(node.submitted[0], TAO_PROFILE);
  return { signer: ss58Encode(x.signer, 42), to: x.call.dest ? ss58Encode(x.call.dest, 42) : '' };
};
const sentRao = () => decodeSignedExtrinsic(node.submitted[0], TAO_PROFILE).call.rao;

beforeEach(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  vi.stubGlobal('fetch', async () => {
    throw new Error('no network in unit tests');
  });
  node.submitted = [];
  node.priced = 0;
  node.hold = null;
  node.taking = null;
  setStorageForTests(new MemoryStorageAdapter());
  await state().resetLiveWallet();
});

afterEach(() => {
  cleanup();
  abortTaoInclusionPolls();
  state().stopAutoRefresh();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a Bittensor review answered after another wallet was opened', () => {
  it('does not replace the review on the screen', async () => {
    await slowReviewThenAnotherWallet();

    expect(state().taoSend?.to).toBe(TO_B);
  });

  it('does not make the first wallet pay when the second wallet confirms', async () => {
    const { b } = await slowReviewThenAnotherWallet();

    await confirm();

    expect(sent()).toEqual({ signer: b.address, to: TO_B });
  });

  it('does not make the second wallet pay the first wallet’s recipient, once that review is old', async () => {
    const { b } = await slowReviewThenAnotherWallet();
    // Past TAO_PLAN_MAX_AGE_MS the send is signed again, by whoever is open (sender.ts rebuild()).
    const later = Date.now() + 11 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);

    await confirm();

    expect(sent()).toEqual({ signer: b.address, to: TO_B });
  });
});

describe('another wallet’s review in the store all the same', () => {
  it.each([
    ['just made', 0],
    ['old enough to be signed again', 11 * 60_000],
  ])('%s: Confirm says why, signs nothing and sends nothing', async (_, age) => {
    const a = await taoWallet(PHRASE_A, 'Alpha');
    const b = await taoWallet(PHRASE_B, 'Beta');
    await open(a.id);
    const plan = await state().buildTaoSend({ to: TO_A, amount: '1', sweep: false });
    await open(b.id);
    openSend();
    await review(TO_B, '0.5');
    await screen.findByTestId('live-tao-send-review');
    act(() => useLiveStore.setState({ taoSend: plan }));
    const later = Date.now() + age;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    node.priced = 0;

    await pressConfirm();

    expect(await screen.findByText('The wallet changed. Start the payment again.', {}, { timeout: 5000 })).toBeTruthy();
    expect(node.priced).toBe(0);
    expect(node.submitted).toEqual([]);
  });
});

describe('two reviews asked for on one wallet, with another opened between', () => {
  it('Confirm pays the newer one, though the older is answered last', async () => {
    const a = await taoWallet(PHRASE_A, 'Alpha');
    const b = await taoWallet(PHRASE_B, 'Beta');
    await open(a.id);
    let answer!: () => void;
    node.hold = new Promise<void>((resolve) => (answer = resolve));
    openSend();
    await review(TO_A, '1');
    await waitFor(() => expect(node.hold).toBeNull());
    cleanup();
    await act(() => open(b.id));
    await act(() => open(a.id));
    openSend();
    await review(TO_A, '2');
    await screen.findByTestId('live-tao-send-review');
    await act(async () => {
      answer();
      await new Promise((r) => setTimeout(r, 50));
    });

    await confirm();

    expect(sentRao()).toBe(2_000_000_000n);
  });

  it('the older answer shows nothing, and the newer is still waited for', async () => {
    const a = await taoWallet(PHRASE_A, 'Alpha');
    await open(a.id);
    const ask = async (amount: string) => {
      let answer!: () => void;
      node.hold = new Promise<void>((resolve) => (answer = resolve));
      const slow = state().buildTaoSend({ to: TO_A, amount, sweep: false }).catch(() => null);
      await waitFor(() => expect(node.hold).toBeNull());
      return { slow, answer };
    };
    const old = await ask('1');
    const newer = await ask('2');

    old.answer();
    await old.slow;
    expect(state().taoSend).toBeNull();
    expect(state().loadingTaoSend).toBe(true);

    newer.answer();
    await newer.slow;
    expect(state().taoSend?.amountTao).toBe('2');
    expect(state().loadingTaoSend).toBe(false);
  });
});

describe('a review made while another wallet’s payment is with the node', () => {
  it('stays on the screen once that payment is through', async () => {
    const a = await taoWallet(PHRASE_A, 'Alpha');
    const b = await taoWallet(PHRASE_B, 'Beta');
    await open(a.id);
    openSend();
    await review(TO_A, '1');
    await screen.findByTestId('live-tao-send-review');
    let taken!: () => void;
    node.taking = new Promise<void>((resolve) => (taken = resolve));
    await confirm();
    cleanup();
    await act(() => open(b.id));
    openSend();
    await review(TO_B, '0.5');
    await screen.findByTestId('live-tao-send-review');

    await act(async () => {
      taken();
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(state().taoSend?.to).toBe(TO_B);
    expect(screen.getByTestId('live-tao-send-review')).toBeTruthy();
  });
});

describe('a Bittensor review left before the node answers', () => {
  async function leftWaiting() {
    const a = await taoWallet(PHRASE_A, 'Alpha');
    await open(a.id);
    let answer!: () => void;
    node.hold = new Promise<void>((resolve) => (answer = resolve));
    const screenLeft = openSend();
    await review(TO_A, '1');
    await waitFor(() => expect(node.hold).toBeNull());
    expect(state().loadingTaoSend).toBe(true);
    screenLeft.unmount();
    return async () => {
      answer();
      await new Promise((r) => setTimeout(r, 50));
    };
  }

  it('does not come back', async () => {
    const answer = await leftWaiting();
    expect(state().loadingTaoSend).toBe(false);

    await act(answer);

    expect(state().taoSend).toBeNull();
    expect(state().loadingTaoSend).toBe(false);
    expect(state().error).toBeNull();
  });

  it('leaves room for the one asked for next', async () => {
    const answer = await leftWaiting();
    openSend();
    await review(TO_A, '2');
    await screen.findByTestId('live-tao-send-review');

    await act(answer);

    expect(state().taoSend?.amountTao).toBe('2');
    expect(state().loadingTaoSend).toBe(false);
  });
});
