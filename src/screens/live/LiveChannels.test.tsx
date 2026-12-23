/**
 * @vitest-environment jsdom
 *
 * Payment channels on screen: the list, and opening a channel or adding money to one. Over the real
 * wallet store and the real channel store, with a chain and a relay in memory
 * (test/fakeChannelWorld.ts) where the wallet service takes its Electrum client.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { secp256k1 } from '@noble/curves/secp256k1';

vi.mock('../../services/prices', () => ({
  fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }),
  parseCoinexTicker: () => undefined,
}));

// The wallet's one Electrum client asks the chain of the test.
const world = vi.hoisted(() => ({ chain: null as unknown as import('../../test/fakeChannelWorld').FakeChain }));
vi.mock('../../services/chain/electrumClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/chain/electrumClient')>()),
  createElectrumClient: () => ({
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: (method: string, params?: unknown[]) => world.chain.client.request(method, params),
  }),
}));

// The channel store as it is, with a way for a test to change an answer on its way to the screen
// (so that a figure on screen can only be the store's) and a note of what the screen asked of it.
type Store = typeof import('../../store/channels');
const store = vi.hoisted(() => ({
  loaded: null as null | ((answer: Awaited<ReturnType<Store['loadChannels']>>) => Awaited<ReturnType<Store['loadChannels']>>),
  quoted: null as null | ((draft: import('../../store/channels').FundDraft) => import('../../store/channels').FundDraft),
  opens: [] as unknown[][],
  funds: [] as unknown[][],
  sent: [] as import('../../store/channels').FundDraft[],
}));
vi.mock('../../store/channels', async (importOriginal) => {
  const real = await importOriginal<Store>();
  const drawn = async (asked: ReturnType<Store['quoteOpen']>) => {
    const answer = await asked;
    return answer.ok && store.quoted ? { ok: true as const, draft: store.quoted(answer.draft) } : answer;
  };
  return {
    ...real,
    loadChannels: async (ask?: boolean) => {
      const answer = await real.loadChannels(ask);
      return store.loaded ? store.loaded(answer) : answer;
    },
    quoteOpen: (...args: Parameters<Store['quoteOpen']>) => {
      store.opens.push(args);
      return drawn(real.quoteOpen(...args));
    },
    quoteFund: (...args: Parameters<Store['quoteFund']>) => {
      store.funds.push(args);
      return drawn(real.quoteFund(...args));
    },
    fund: (draft: import('../../store/channels').FundDraft) => {
      store.sent.push(draft);
      return real.fund(draft);
    },
  };
});

import { channelScript, timeoutOfDays } from '../../services/chain/channel';
import { addressToHash160, p2pkhScript } from '../../services/chain/keys';
import { p2shAddress, p2shOutputScript } from '../../services/chain/p2sh';
import { EVRMORE_MAINNET } from '../../services/chain/chainParams';
import { SATORI_RELAY_URL } from '../../services/chain/satoriRelay';
import { resetUnansweredCoinSendsForTests } from '../../services/chain/unansweredSend';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { fakeChain, fakeRelay, type FakeRelay } from '../../test/fakeChannelWorld';
import { amountWords, backWords, lockWords } from './channelWords';
import { NavProvider } from './LiveNav';

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

// BIP39's own test vectors.
const MY_PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const RAVEN_PHRASE = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const PW = 'correct horse battery staple';
const COIN = 100_000_000n;
/** Someone else's channel key, made for the test. */
const THEIR_KEY = bytesToHex(secp256k1.getPublicKey(sha256(new TextEncoder().encode('the other side of a test channel')), true));

const storage = new MemoryStorageAdapter();
let relay: FakeRelay;
let storeMod: typeof import('../../store/liveStore');
let channels: Store;
let LiveChannels: typeof import('./LiveChannels')['LiveChannels'];
let mine = '';
let other = '';
let raven = '';
const state = () => storeMod.useLiveStore.getState();
const svc = () => storeMod.liveService();
const myKey = () => bytesToHex(svc().deriveKey(0).publicKey);
const myLock = () => bytesToHex(p2pkhScript(addressToHash160(svc().deriveKey(0).address).hash));
const NAV = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };

function renderList(onBack = () => {}) {
  return render(
    <NavProvider value={NAV}>
      <LiveChannels onBack={onBack} />
    </NavProvider>,
  );
}
/** The list has asked the chain and the relay and shows the answer. */
async function settled() {
  await screen.findByTestId('live-channels-key');
  await waitFor(() => expect(screen.queryByTestId('live-channels-asking')).toBeNull());
}
const card = (address: string) => screen.getByTestId(`live-channels-channel-${address}`);
const row = (address: string, id: string) => within(card(address)).getByTestId(id).textContent;
const type = (id: string, text: string) => fireEvent.change(screen.getByTestId(id), { target: { value: text } });
const tap = (id: string) => fireEvent.click(screen.getByTestId(id));

/** Makes a wallet the open one, unlocked. */
async function open(id: string) {
  if (state().activeWalletId !== id) await state().switchWallet(id);
  if (!svc().isUnlocked()) expect(await state().unlock(PW)).toBe(true);
}

/** A channel of the open wallet's to the other key, in a block and seen there by the phone, made
 *  through the store. */
async function opened(coin = 10n * COIN, days = 30) {
  const quoted = await channels.quoteOpen(THEIR_KEY, days, { coin, assets: {} });
  if (!quoted.ok) throw new Error(quoted.message);
  state().arm(true);
  expect(await channels.fund(quoted.draft)).toMatchObject({ ok: true });
  world.chain.mine();
  await channels.loadChannels();
  store.opens.length = 0;
  store.sent.length = 0;
  return quoted.draft;
}

/** A channel that pays the open wallet, as the phone keeps one it found, with money on the chain. */
async function paysMe(coin = 4n * COIN) {
  const script = channelScript({ senderPubkey: hexToBytes(THEIR_KEY), receiverPubkey: hexToBytes(myKey()), timeout: timeoutOfDays(30) });
  const key = `channels:evrmore-mainnet:${myKey()}`;
  const kept = (await storage.get<unknown[]>(key)) ?? [];
  await storage.set(key, [...kept, { script: bytesToHex(script), from: 'relay', hidden: false, createdAt: new Date(0).toISOString(), commitments: [], coins: [] }]);
  world.chain.give(bytesToHex(p2shOutputScript(script)), coin);
  return p2shAddress(script, EVRMORE_MAINNET);
}

/** The form of a new channel, filled in, and its review asked for. */
async function reviewNew(amount = '5', days?: string) {
  tap('live-channels-open');
  type('live-channel-key', THEIR_KEY);
  type('live-channel-amount', amount);
  if (days !== undefined) type('live-channel-days', days);
  tap('live-channel-review-open');
}

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  world.chain = fakeChain();
  setStorageForTests(storage);
  storeMod = await import('../../store/liveStore');
  channels = await import('../../store/channels');
  LiveChannels = (await import('./LiveChannels')).LiveChannels;
  await state().resetLiveWallet();
  await state().init();
  await state().importWallet(RAVEN_PHRASE, PW, 'On Ravencoin', 'ravencoin-mainnet');
  raven = svc().activeWalletId()!;
  await state().importWallet(OTHER_PHRASE, PW, 'Other', 'mainnet');
  other = svc().activeWalletId()!;
  await state().importWallet(MY_PHRASE, PW, 'Mine', 'mainnet');
  mine = svc().activeWalletId()!;
  await state().loadWallets();
  expect(new Set([raven, other, mine]).size).toBe(3);
}, 240_000);

beforeEach(async () => {
  resetUnansweredCoinSendsForTests();
  world.chain = fakeChain();
  relay = fakeRelay();
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).startsWith(SATORI_RELAY_URL) ? relay.fetch(input, init) : Promise.reject(new TypeError('no network in unit tests')),
  );
  for (const key of await storage.keys()) if (key.startsWith('channels:')) await storage.remove(key);
  Object.assign(store, { loaded: null, quoted: null, opens: [], funds: [], sent: [] });
  await open(mine);
  state().setRequirePasswordToSend(true);
  state().arm(false);
  world.chain.give(myLock(), 50n * COIN);
});

afterEach(() => {
  state().stopAutoRefresh();
  cleanup();
  vi.unstubAllGlobals();
});

describe('the list of channels', () => {
  it('with none: says so, and shows the key to give a payer, which can be copied', async () => {
    renderList();
    await settled();
    expect(screen.getByTestId('live-channels-empty')).toHaveTextContent('No channels yet');
    expect(screen.getByTestId('live-channels-key')).toHaveTextContent(myKey());
    expect(screen.getByTestId('live-channels-key-copy')).toBeInTheDocument();
    expect(screen.queryByTestId('live-channels-hidden')).toBeNull();
    expect(screen.queryByTestId('live-channels-chain-note')).toBeNull();
    expect(screen.queryByTestId('live-channels-relay-note')).toBeNull();
  });

  it('shows the channels the wallet pays into and those that pay it, each with what is left, what was paid and the day', async () => {
    const draft = await opened();
    const theirs = await paysMe();
    renderList();
    await settled();
    const loaded = await channels.loadChannels(false);
    if (!loaded.ok) throw new Error(loaded.message);
    const [paying, paid] = [draft.address, theirs].map((address) => loaded.channels.find((c) => c.address === address)!);
    expect(card(draft.address)).toHaveTextContent('You pay');
    expect(row(draft.address, 'live-channels-left')).toBe('Left to pay10 EVR');
    expect(row(draft.address, 'live-channels-paid')).toBe('Paid so farNothing yet');
    expect(paying.takeBackFrom).not.toBeNull();
    expect(row(draft.address, 'live-channels-back')).toBe(`Can come back to you${backWords(paying)}`);
    expect(backWords(paying)).toMatch(/^From (?!block)/);
    expect(card(theirs)).toHaveTextContent('Pays you');
    expect(row(theirs, 'live-channels-left')).toBe('Left in the channel4 EVR');
    expect(row(theirs, 'live-channels-back')).toBe(`Can go back to them${backWords(paid)}`);
    // Money is added only to a channel the wallet pays from.
    expect(within(card(draft.address)).getByTestId('live-channels-add')).toBeInTheDocument();
    expect(within(card(theirs)).queryByTestId('live-channels-add')).toBeNull();
    expect(screen.queryByTestId('live-channels-empty')).toBeNull();
  });

  it('every amount is the one the store gave, whatever the channel holds', async () => {
    const draft = await opened();
    store.loaded = (answer) =>
      answer.ok
        ? {
            ...answer,
            channels: answer.channels.map((c) => ({
              ...c,
              left: { coin: 698_765_432n, assets: { SATORI: 150_000_000n } },
              paid: { coin: 300_000_001n, assets: { SATORI: 25_000_000n } },
            })),
          }
        : answer;
    renderList();
    await settled();
    expect(row(draft.address, 'live-channels-left')).toBe('Left to pay6.98765432 EVR and 1.5 SATORI');
    expect(row(draft.address, 'live-channels-paid')).toBe('Paid so far3.00000001 EVR and 0.25 SATORI');
    // What the channel holds on the chain is not a figure of the list.
    expect(card(draft.address)).not.toHaveTextContent('10 EVR');
  });

  it('says how many outputs of a channel were left out, when any', async () => {
    const draft = await opened();
    renderList();
    await settled();
    expect(within(card(draft.address)).queryByTestId('live-channels-left-out')).toBeNull();
    cleanup();
    for (const [leftOut, words] of [[1, 'There is 1 more thing'], [3, 'There are 3 more things']] as const) {
      store.loaded = (answer) => (answer.ok ? { ...answer, channels: answer.channels.map((c) => ({ ...c, leftOut })) } : answer);
      renderList();
      await settled();
      expect(within(card(draft.address)).getByTestId('live-channels-left-out')).toHaveTextContent(words);
      cleanup();
    }
  });

  it('says in the store own words that the chain did not answer, and that the relay did not', async () => {
    const draft = await opened();
    world.chain.down = true;
    relay.down = true;
    renderList();
    await settled();
    expect(screen.getByTestId('live-channels-chain-note')).toHaveTextContent('The network did not answer just now. This is what the phone last saw.');
    expect(screen.getByTestId('live-channels-relay-note')).toHaveTextContent('The relays did not answer, so a payment made to you since the last look may not show yet.');
    // What the phone last saw is still there.
    expect(row(draft.address, 'live-channels-left')).toBe('Left to pay10 EVR');
  });

  it('keeps a hidden channel out of the list, with a way back', async () => {
    const draft = await opened();
    await channels.hideChannel(draft.address, true);
    renderList();
    await settled();
    expect(screen.queryByTestId(`live-channels-channel-${draft.address}`)).toBeNull();
    expect(screen.getByTestId('live-channels-empty')).toHaveTextContent('No channels shown');
    expect(screen.getByTestId('live-channels-hidden')).toHaveTextContent('Hidden channels (1)');
    tap('live-channels-hidden');
    expect(row(draft.address, 'live-channels-left')).toBe('Left to pay10 EVR');
    tap('live-channels-show');
    await waitFor(() => expect(screen.queryByTestId('live-channels-hidden')).toBeNull());
    expect(card(draft.address)).toBeInTheDocument();
    expect(within(card(draft.address)).getByTestId('live-channels-add')).toBeInTheDocument();
  });

  it('shows the other wallet own channels once the wallet or its network is changed, never the old ones', async () => {
    const draft = await opened();
    const myOwnKey = myKey();
    renderList();
    await settled();
    expect(card(draft.address)).toBeInTheDocument();
    for (const id of [other, raven]) {
      await act(() => open(id));
      await settled();
      expect(screen.queryByTestId(`live-channels-channel-${draft.address}`), id).toBeNull();
      expect(screen.getByTestId('live-channels-key')).toHaveTextContent(myKey());
      expect(myKey()).not.toBe(myOwnKey);
      expect(screen.getByTestId('live-channels-empty')).toBeInTheDocument();
    }
    await act(() => open(mine));
    await settled();
    expect(card(draft.address)).toBeInTheDocument();
  });

  it('drops a review half done when the wallet changes: the other wallet list, and nothing to send', async () => {
    renderList();
    await settled();
    await reviewNew();
    await screen.findByTestId('live-channel-review');
    await act(() => open(other));
    await settled();
    expect(screen.queryByTestId('live-channel-review')).toBeNull();
    expect(screen.queryByTestId('live-channel-send')).toBeNull();
    expect(screen.getByTestId('live-channels-empty')).toBeInTheDocument();
    expect(world.chain.sent).toEqual([]);
  });
});

describe('opening a channel', () => {
  it('asks the key, the amount and the days (90 to start), and sends nothing for a review', async () => {
    renderList();
    await settled();
    tap('live-channels-open');
    expect(screen.getByTestId('live-channel-days')).toHaveValue('90');
    expect(screen.getByTestId('live-channel-review-open')).toBeDisabled();
    type('live-channel-key', `  ${THEIR_KEY.toUpperCase()} `);
    type('live-channel-amount', '5');
    tap('live-channel-review-open');
    await screen.findByTestId('live-channel-review');
    expect(store.opens).toEqual([[`  ${THEIR_KEY.toUpperCase()} `, 90, { coin: 5n * COIN, assets: {} }]]);
    expect(store.sent).toEqual([]);
    expect(world.chain.sent).toEqual([]);
  });

  it('reviews what the store drew: the amount, who can be paid, the lock and the fee', async () => {
    renderList();
    await settled();
    // The store answers with other figures than were typed: the review can only be showing its own.
    store.quoted = (draft) => ({ ...draft, pay: { coin: 499_999_999n, assets: { SATORI: 200_000_000n } }, fee: 123_456n, lock: { seconds: 7 * 86_400 } });
    await reviewNew('5');
    await screen.findByTestId('live-channel-review');
    expect(screen.getByTestId('live-channel-review-amount')).toHaveTextContent('4.99999999 EVR and 2 SATORI');
    expect(screen.getByTestId('live-channel-review-fee')).toHaveTextContent('0.00123456 EVR');
    expect(screen.getByTestId('live-channel-review-lock')).toHaveTextContent('7 days');
    expect(screen.getByTestId('live-channel-review-receiver')).toHaveTextContent(THEIR_KEY);
    expect(screen.getByTestId('live-channel-tick')).toHaveTextContent('4.99999999 EVR and 2 SATORI is locked in the channel for 7 days');
    expect(screen.getByTestId('live-channel-review')).not.toHaveTextContent('5 EVR');
  });

  it('sends nothing without the tick and the password, then exactly what was reviewed', async () => {
    renderList();
    await settled();
    await reviewNew('5', '45');
    await screen.findByTestId('live-channel-review');
    const send = screen.getByTestId('live-channel-send');
    expect(send).toBeDisabled();
    fireEvent.click(send);
    tap('live-channel-tick');
    expect(send).not.toBeDisabled();
    // No password, then a wrong one.
    fireEvent.click(send);
    await screen.findByText('Incorrect password');
    type('live-channel-password', 'not the password');
    fireEvent.click(send);
    await screen.findByText('Incorrect password');
    expect(store.sent).toEqual([]);
    expect(world.chain.sent).toEqual([]);
    expect(svc().allowBroadcast).toBe(false);

    type('live-channel-password', PW);
    fireEvent.click(send);
    await screen.findByTestId('live-channel-sent');
    expect(store.sent).toHaveLength(1);
    const [draft] = store.sent;
    expect(world.chain.sent).toEqual([draft.rawHex]);
    expect(draft).toMatchObject({ pay: { coin: 5n * COIN, assets: {} }, receiverKey: THEIR_KEY, lock: { seconds: Math.ceil((45 * 86_400) / 512) * 512 } });
    expect(screen.getByTestId('live-channel-sent-amount')).toHaveTextContent('5 EVR is going into the channel');
    expect(screen.getByTestId('live-channel-sent')).toHaveTextContent(draft.txid);
    // Disarmed again, whatever came of it.
    expect(svc().allowBroadcast).toBe(false);

    tap('live-channel-done');
    await settled();
    expect(row(draft.address, 'live-channels-left')).toBe('Left to pay5 EVR');
    expect(row(draft.address, 'live-channels-back')).toBe(`Can come back to you${lockWords(draft.lock)} after the money is in a block`);
  });

  it('with "require password to send" off: no tick and no password, the review is what is confirmed', async () => {
    state().setRequirePasswordToSend(false);
    renderList();
    await settled();
    await reviewNew('5');
    await screen.findByTestId('live-channel-review');
    expect(screen.queryByTestId('live-channel-tick')).toBeNull();
    expect(screen.queryByTestId('live-channel-password')).toBeNull();
    expect(screen.getByTestId('live-send-notice')).toHaveTextContent('5 EVR is locked in the channel for 90 days');
    expect(world.chain.sent).toEqual([]);
    tap('live-channel-send');
    await screen.findByTestId('live-channel-sent');
    expect(world.chain.sent).toEqual([store.sent[0].rawHex]);
  });

  it('says the store own words for a key that is not one, a lock too long and more than there is', async () => {
    renderList();
    await settled();
    tap('live-channels-open');
    const refused = async (words: RegExp) => {
      tap('live-channel-review-open');
      expect(await screen.findByTestId('live-channel-form-error')).toHaveTextContent(words);
      expect(screen.queryByTestId('live-channel-review')).toBeNull();
    };
    type('live-channel-key', 'not a key');
    type('live-channel-amount', '5');
    await refused(/That is not a channel key/);
    type('live-channel-key', THEIR_KEY);
    type('live-channel-days', '400');
    await refused(/The lock can be 1 to 388 days/);
    type('live-channel-days', '30');
    type('live-channel-amount', '60');
    await refused(/There is not enough for that/);
    type('live-channel-amount', 'five');
    expect(screen.getByTestId('live-channel-review-open')).toBeDisabled();
    expect(world.chain.sent).toEqual([]);
  });

  it('says what the network refused on the review, with nothing counted as sent', async () => {
    renderList();
    await settled();
    await reviewNew('5');
    await screen.findByTestId('live-channel-review');
    world.chain.refuse = 'bad-txns-inputs-missingorspent';
    tap('live-channel-tick');
    type('live-channel-password', PW);
    tap('live-channel-send');
    // What was drawn is no longer so: back to the form, with the store's words.
    expect(await screen.findByTestId('live-channel-form-error')).toHaveTextContent('The network did not take it, so nothing was sent.');
    expect(screen.queryByTestId('live-channel-sent')).toBeNull();
    expect(world.chain.sent).toEqual([]);
  });
});

describe('what a channel can hold', () => {
  const holding = () =>
    act(() => {
      const assets = state().assets.filter((a) => a.isNative);
      storeMod.useLiveStore.setState({ assets: [...assets, { name: 'SATORI', amountBase: 7n * COIN, scale: 8, decimals: 8, isNative: false }] });
    });

  it('on Evrmore: the coin, or an asset the wallet holds', async () => {
    renderList();
    await settled();
    tap('live-channels-open');
    holding();
    expect(screen.getByTestId('live-channel-asset-')).toHaveTextContent('EVR');
    tap('live-channel-asset-SATORI');
    type('live-channel-key', THEIR_KEY);
    type('live-channel-amount', '2');
    tap('live-channel-review-open');
    await screen.findByTestId('live-channel-form-error');
    expect(store.opens).toEqual([[THEIR_KEY, 90, { coin: 0n, assets: { SATORI: 2n * COIN } }]]);
  });

  it('on Ravencoin: the coin alone, with no asset to choose', async () => {
    await open(raven);
    world.chain.give(myLock(), 50n * COIN);
    renderList();
    await settled();
    tap('live-channels-open');
    holding();
    expect(screen.queryByTestId('live-channel-asset')).toBeNull();
    expect(screen.queryByTestId('live-channel-asset-SATORI')).toBeNull();
    type('live-channel-key', THEIR_KEY);
    type('live-channel-amount', '2');
    tap('live-channel-review-open');
    await screen.findByTestId('live-channel-review');
    expect(store.opens).toEqual([[THEIR_KEY, 90, { coin: 2n * COIN, assets: {} }]]);
    expect(screen.getByTestId('live-channel-review-amount')).toHaveTextContent('2 RVN');
    expect(screen.getByTestId('live-channel-review-fee').textContent).toMatch(/^Network fee0\.\d+ RVN$/);
  });
});

describe('more money into a channel the wallet pays from', () => {
  it('asks the amount alone, is reviewed and confirmed the same way, and adds to what is left', async () => {
    const first = await opened();
    renderList();
    await settled();
    tap('live-channels-add');
    expect(screen.queryByTestId('live-channel-key')).toBeNull();
    expect(screen.queryByTestId('live-channel-days')).toBeNull();
    expect(screen.getByTestId('live-channel-into')).toHaveTextContent('30 days');
    type('live-channel-amount', '2.5');
    tap('live-channel-review-open');
    await screen.findByTestId('live-channel-review');
    expect(store.funds).toEqual([[first.address, { coin: 250_000_000n, assets: {} }]]);
    expect(screen.getByTestId('live-channel-review-amount')).toHaveTextContent(amountWords({ coin: 250_000_000n, assets: {} }, 'EVR'));
    expect(screen.getByTestId('live-channel-review-receiver')).toHaveTextContent(THEIR_KEY);
    expect(screen.getByTestId('live-channel-review-address')).toHaveTextContent(first.address);
    expect(world.chain.sent).toHaveLength(1);

    tap('live-channel-tick');
    type('live-channel-password', 'not the password');
    tap('live-channel-send');
    await screen.findByText('Incorrect password');
    expect(world.chain.sent).toHaveLength(1);
    type('live-channel-password', PW);
    tap('live-channel-send');
    await screen.findByTestId('live-channel-sent');
    expect(world.chain.sent).toEqual([first.rawHex, store.sent[0].rawHex]);
    tap('live-channel-done');
    await settled();
    expect(row(first.address, 'live-channels-left')).toBe('Left to pay12.5 EVR');
  });
});
