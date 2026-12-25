/**
 * @vitest-environment jsdom
 *
 * Payment channels on screen: the list, a channel's own page, and each thing done with one. Over the real
 * wallet store and the real channel store, with a chain and relays in memory
 * (test/fakeChannelWorld.ts) where the wallet service takes its Electrum client.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { secp256k1 } from '@noble/curves/secp256k1';

vi.mock('../../services/nostr/relays', () => import('../../test/fakeRelays'));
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
  quoted: null as null | ((draft: never) => object),
  opens: [] as unknown[][],
  funds: [] as unknown[][],
  pays: [] as unknown[][],
  /** Each time the list was asked for: whether of the network too. */
  reads: [] as (boolean | undefined)[],
  /** What each look, the own ones' and the others', was given to know by that the page was left. */
  left: [] as (undefined | (() => boolean))[],
  sent: [] as import('../../store/channels').FundDraft[],
  /** Each act the screen asked for, by its name. */
  acts: [] as string[],
  /** A test's own answer to the look at the channels others opened, and what each was asked with. */
  strangers: null as null | (() => ReturnType<Store['loadStrangers']>),
  looks: [] as { ask: boolean | 'more'; most?: number }[],
  on: [] as Parameters<Store['loadStrangers']>[1][],
  /** A test's own answer to keeping one. */
  keeping: null as null | (() => ReturnType<Store['keepChannel']>),
  /** A test's own answer to hiding a channel. */
  hiding: null as null | ReturnType<Store['hideChannel']>,
  /** What each look at one channel, from its page left open, came to. */
  pageLooks: [] as ReturnType<Store['lookAtChannel']>[],
}));
vi.mock('../../store/channels', async (importOriginal) => {
  const real = await importOriginal<Store>();
  const drawn = async (asked: Promise<{ ok: boolean; draft?: unknown }>) => {
    const answer = await asked;
    return answer.ok && store.quoted ? { ok: true, draft: store.quoted(answer.draft as never) } : answer;
  };
  const noted = <A extends unknown[], R>(name: string, act: (...args: A) => R) => (...args: A) => {
    store.acts.push(name);
    return act(...args);
  };
  return {
    ...real,
    loadChannels: async (...asked: Parameters<Store['loadChannels']>) => {
      store.reads.push(asked[0]);
      store.left.push(asked[2]);
      const answer = await real.loadChannels(...asked);
      return store.loaded ? store.loaded(answer) : answer;
    },
    loadStrangers: (...asked: Parameters<Store['loadStrangers']>) => {
      store.left.push(asked[1].isLeft);
      store.looks.push({ ask: asked[0], most: asked[1].most });
      store.on.push(asked[1]);
      return store.strangers?.() ?? real.loadStrangers(...asked);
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
    quotePay: (...args: Parameters<Store['quotePay']>) => {
      store.pays.push(args);
      return drawn(real.quotePay(...args));
    },
    keepChannel: (address: string) => store.keeping?.() ?? real.keepChannel(address),
    hideChannel: (address: string, hidden: boolean) => store.hiding ?? real.hideChannel(address, hidden),
    quoteClaim: (address: string) => drawn(real.quoteClaim(address)),
    quoteTakeBack: (address: string) => drawn(real.quoteTakeBack(address)),
    lookAtChannel: (address: string) => {
      const look = real.lookAtChannel(address);
      store.pageLooks.push(look);
      return look;
    },
    pay: noted('pay', real.pay),
    claim: noted('claim', real.claim),
    takeBack: noted('takeBack', real.takeBack),
  };
});

import { phoneLanguage } from '../../test/phoneLanguage';
import { buildTransferAssetScriptFromHash160 } from '../../services/chain/assetScript';
import { channelScript, timeoutOfDays } from '../../services/chain/channel';
import { addressToHash160, p2pkhScript } from '../../services/chain/keys';
import { p2shAddress, p2shOutputScript } from '../../services/chain/p2sh';
import { EVRMORE_MAINNET } from '../../services/chain/chainParams';
import { resetUnansweredCoinSendsForTests } from '../../services/chain/unansweredSend';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { fakeChain } from '../../test/fakeChannelWorld';
import { KIND } from '../../services/nostr/kinds';
import { flood } from '../../test/fakeGroups';
import { fakeRelays } from '../../test/fakeRelays';
import { pressEveryBack, pressEveryTab, pressPhoneBack, unanswered } from '../../test/pressBack';
import { amountWords, backDay, backWords, coinWords, lockWords, shortWords } from './channelWords';
import { keyProblem } from './group/groups';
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
/** Assets enough that, with the coin, they are chosen from in a drop-down. */
const MANY = ['ALDER', 'ASPEN', 'BIRCH', 'CEDAR', 'ELM', 'SATORI'];
/** What the review of money going into a channel warns, and what it says before that where the channel is there already. */
const THERE_ALREADY = 'This goes into the channel you already have with them.';
/** Someone else's channel key, made for the test. */
const THEIR_KEY = bytesToHex(secp256k1.getPublicKey(sha256(new TextEncoder().encode('the other side of a test channel')), true));

const storage = new MemoryStorageAdapter();
let storeMod: typeof import('../../store/liveStore');
let channels: Store;
let LiveChannels: typeof import('./LiveChannels')['LiveChannels'];
let Review: typeof import('./channelParts')['Review'];
let checkPassword: (password: string) => Promise<boolean>;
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
/** The list has asked the chain and the relays and shows the answer. */
async function settled() {
  await screen.findByTestId('live-channels-key');
  await waitFor(() => expect(screen.queryByTestId('live-channels-asking')).toBeNull());
}
const card = (address: string) => screen.getByTestId(`live-channels-channel-${address}`);
const row = (address: string, id: string) => within(card(address)).getByTestId(id).textContent;
const type = (id: string, text: string) => fireEvent.change(screen.getByTestId(id), { target: { value: text } });
const tap = (id: string) => fireEvent.click(screen.getByTestId(id));
/** How many times the relays were given a payment. */
const given = () => fakeRelays.calls.filter((call) => 'publish' in call).length;
const goBack = () => fireEvent.click(screen.getAllByRole('button', { name: 'Back' })[0]);
/** Opens a channel's own page from its card. */
async function openPage(address: string) {
  renderList();
  await settled();
  fireEvent.click(card(address));
  await screen.findByTestId('live-channel');
}
/** The tick and the password, as asked, and the button. */
async function confirm(password = PW) {
  if (screen.getByTestId('live-channel-tick').getAttribute('aria-checked') !== 'true') tap('live-channel-tick');
  type('live-channel-password', password);
  tap('live-channel-send');
}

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
  fakeRelays.calls = [];
  return quoted.draft;
}

/** The open wallet pays so much on a channel, made through the store. */
async function payment(address: string, coin: bigint) {
  const quoted = await channels.quotePay(address, { coin, assets: {} });
  if (!quoted.ok) throw new Error(quoted.message);
  state().arm(true);
  const answer = await channels.pay(quoted.draft);
  store.pays.length = 0;
  store.acts.length = 0;
  return answer;
}

/** The open wallet has looked at what another opened to it, and the person keeps it: it is their own from then on. */
async function keepsIt(address: string) {
  const own = await channels.loadChannels();
  if (!own.ok) throw new Error(own.message);
  await channels.loadStrangers(true, { tip: own.tip });
  expect(await channels.keepChannel(address)).toEqual({ ok: true });
}

/** A channel of 10 coins from the other wallet to the open one, and what was paid on it. The coins are in a block
 *  unless `mined` is false. */
async function paidByOther(coin = 3n * COIN, days = 30, mined = true) {
  const key = myKey();
  const me = state().activeWalletId!;
  await open(other);
  world.chain.give(myLock(), 20n * COIN);
  const quoted = await channels.quoteOpen(key, days, { coin: 10n * COIN, assets: {} });
  if (!quoted.ok) throw new Error(quoted.message);
  state().arm(true);
  expect(await channels.fund(quoted.draft)).toMatchObject({ ok: true });
  if (mined) world.chain.mine();
  await channels.loadChannels();
  if (coin > 0n) await payment(quoted.draft.address, coin);
  await open(me);
  await keepsIt(quoted.draft.address);
  Object.assign(store, { opens: [], sent: [], acts: [], reads: [], left: [], looks: [] });
  return quoted.draft.address;
}

/** The same with a lock of any kind, and more money put in later, whose own lock ends later. */
async function paidOver(timeout: number, coin: bigint) {
  const key = myKey();
  const me = state().activeWalletId!;
  await open(other);
  const script = channelScript({ senderPubkey: hexToBytes(myKey()), receiverPubkey: hexToBytes(key), timeout });
  const address = p2shAddress(script, EVRMORE_MAINNET);
  await storage.set(`channels:evrmore-mainnet:${myKey()}`, [
    { script: bytesToHex(script), hidden: false, createdAt: new Date(0).toISOString(), commitments: [], coins: [] },
  ]);
  world.chain.give(bytesToHex(p2shOutputScript(script)), 10n * COIN);
  world.chain.mine();
  await channels.loadChannels();
  if (coin > 0n) await payment(address, coin);
  world.chain.mine(5);
  world.chain.give(bytesToHex(p2shOutputScript(script)), 2n * COIN);
  await open(me);
  await keepsIt(address);
  Object.assign(store, { opens: [], sent: [], acts: [], reads: [], left: [], looks: [] });
  return address;
}

/** Moves the chain's clock: its median time is a few seconds past `time` after this. */
function clockTo(time: number) {
  world.chain.mine(1, time - world.chain.clock);
  world.chain.mine(10, 1);
}
const viewOf = async (address: string) => {
  const loaded = await channels.loadChannels();
  if (!loaded.ok) throw new Error(loaded.message);
  return loaded.channels.find((c) => c.address === address)!;
};
/** The store's answer with something of every channel changed on its way to the screen. */
const altered = (change: Partial<import('../../store/channels').ChannelView>) => {
  store.loaded = (answer) => (answer.ok ? { ...answer, channels: answer.channels.map((c) => ({ ...c, ...change })) } : answer);
};

/** Puts a channel among those the phone keeps for the open wallet, with nothing on the chain for it. */
async function keeps(script: Uint8Array) {
  const key = `channels:evrmore-mainnet:${myKey()}`;
  const kept = (await storage.get<unknown[]>(key)) ?? [];
  await storage.set(key, [...kept, { script: bytesToHex(script), hidden: false, createdAt: new Date(0).toISOString(), commitments: [], coins: [] }]);
  return p2shAddress(script, EVRMORE_MAINNET);
}

/** A channel that pays the open wallet, as the phone keeps one it found, with money on the chain. */
async function paysMe(coin = 4n * COIN) {
  const script = channelScript({ senderPubkey: hexToBytes(THEIR_KEY), receiverPubkey: hexToBytes(myKey()), timeout: timeoutOfDays(30) });
  const address = await keeps(script);
  world.chain.give(bytesToHex(p2shOutputScript(script)), coin);
  return address;
}

/** Channels others opened to the open wallet, as the phone keeps those it has not kept, the first with the most in it. */
async function theyOpened(count: number, name = 'somebody') {
  const rows = Array.from({ length: count }, (_, i) => {
    const senderPubkey = secp256k1.getPublicKey(sha256(new TextEncoder().encode(`${name} ${i}`)), true);
    const script = channelScript({ senderPubkey, receiverPubkey: hexToBytes(myKey()), timeout: timeoutOfDays(30) });
    const value = BigInt(count - i) * COIN;
    const { txid, vout, height } = world.chain.give(bytesToHex(p2shOutputScript(script)), value);
    const coins = [{ txid, vout, value: value.toString(), height, since: world.chain.medianTime(height - 1) }];
    return { address: p2shAddress(script, EVRMORE_MAINNET), row: { script: bytesToHex(script), hidden: false, unkept: true, createdAt: new Date(0).toISOString(), commitments: [], coins } };
  });
  const key = `channels:evrmore-mainnet:${myKey()}`;
  await storage.set(key, [...((await storage.get<unknown[]>(key)) ?? []), ...rows.map(({ row }) => row)]);
  return rows.map(({ address }) => address);
}

/** Moves the chain's clock to where the one who is paid is told to claim soon, and gives the words. */
async function toClaimSoon(address: string) {
  const { takeBackFrom, lock } = await viewOf(address);
  clockTo(takeBackFrom! - (lock as { seconds: number }).seconds / 4);
  return `Claim it soon: from ${backDay({ lock, takeBackFrom })} they can take back what you have not claimed.`;
}

/** Relays that answer no read until the given function is called. */
function holdRelays() {
  let answer = () => {};
  fakeRelays.hold = new Promise<void>((done) => (answer = done));
  return answer;
}

/** Does `leave`, and waits for what the phone's own read then draws, with the look still asked for. */
async function redrawn(leave: () => void) {
  store.reads.length = 0;
  leave();
  // The look is asked for only once the phone's own is on the page.
  await waitFor(() => expect(store.reads).toEqual([false, true]));
  await act(async () => {});
}

/** Back to the list, with the relays not answering yet. Gives the way to let the look be answered. */
async function backHeld() {
  const answer = holdRelays();
  await redrawn(goBack);
  expect(screen.getByTestId('live-channels-asking')).toBeInTheDocument();
  return answer;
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
  Review = (await import('./channelParts')).Review;
  checkPassword = state().verifyPassword;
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
  fakeRelays.reset();
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('no network in unit tests')));
  for (const key of await storage.keys()) if (key.startsWith('channels:')) await storage.remove(key);
  Object.assign(store, { loaded: null, quoted: null, opens: [], funds: [], pays: [], reads: [], left: [], strangers: null, looks: [], on: [], keeping: null, sent: [], acts: [], hiding: null, pageLooks: [] });
  await open(mine);
  state().setRequirePasswordToSend(true);
  storeMod.useLiveStore.setState({ verifyPassword: checkPassword });
  state().arm(false);
  world.chain.give(myLock(), 50n * COIN);
});

afterEach(() => {
  state().stopAutoRefresh();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the words for a lock', () => {
  // Mid-day, so that it is one day wherever the test runs.
  const from = Date.UTC(2027, 2, 23, 12) / 1000;
  const days = { seconds: 90 * 86_400 };

  it('for how long it runs', () => {
    expect([days, { seconds: 86_400 }, { seconds: 7200 }, { seconds: 600 }, { blocks: 1 }, { blocks: 1440 }].map(lockWords)).toEqual([
      '90 days',
      '1 day',
      '2 hours',
      '1 hour',
      '1 block',
      '1,440 blocks',
    ]);
  });

  it('for when the money can go back: after a block, from a day or a block, and now', () => {
    const locked = { role: 'payer', lock: days, takeBackFrom: from, lockEnded: false, canTakeBack: false } as const;
    expect(backWords({ ...locked, takeBackFrom: null })).toBe('90 days after the money is in a block');
    expect(backWords(locked)).toBe('From Mar 23, 2027');
    expect(backWords({ ...locked, lock: { blocks: 1440 }, takeBackFrom: 1_234_567 })).toBe('From block 1,234,567');
    expect(backWords({ ...locked, lockEnded: true, canTakeBack: true })).toBe('Now: the lock has ended');
    // It can, and is worth less than it costs; the one who is paid is told of the lock alone.
    expect(backWords({ ...locked, lockEnded: true })).toBe('Nothing now: less than the fee');
    expect(backWords({ ...locked, lockEnded: true, role: 'receiver' })).toBe('Now: the lock has ended');
  });
});

describe('the list of channels', () => {
  it('a page that was left is known for that by every look it began', async () => {
    renderList();
    await settled();
    // The phone and the network, of the own ones and of the others.
    expect(store.left.map((isLeft) => isLeft?.())).toEqual([false, false, false, false]);
    cleanup();
    expect(store.left.map((isLeft) => isLeft?.())).toEqual([true, true, true, true]);
  });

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
    expect(row(draft.address, 'live-channels-paid')).toBe('Paid, not claimed yetNothing');
    expect(paying.takeBackFrom).not.toBeNull();
    expect(row(draft.address, 'live-channels-back')).toBe(`Can come back to you${backWords(paying)}`);
    expect(backWords(paying)).toMatch(/^From (?!block)/);
    expect(card(theirs)).toHaveTextContent('Pays you');
    expect(row(theirs, 'live-channels-left')).toBe('Left in the channel4 EVR');
    expect(row(theirs, 'live-channels-back')).toBe(`Can go back to them${backWords(paid)}`);
    expect(row(theirs, 'live-channels-paid')).toBe('Yours to claimNothing now');
    // The list stays quiet: what can be done with a channel is on its own page.
    for (const name of [/add money/i, /^pay$/i, /^claim$/i, /take .*back/i, /^hide/i]) expect(screen.queryByRole('button', { name }), String(name)).toBeNull();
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
              heldBack: 1_234_567n,
            })),
          }
        : answer;
    renderList();
    await settled();
    expect(row(draft.address, 'live-channels-left')).toBe('Left to pay6.98765432 EVR and 1.5 SATORI');
    expect(row(draft.address, 'live-channels-paid')).toBe('Paid, not claimed yet3.00000001 EVR and 0.25 SATORI');
    // Why the two do not add up to what was put in.
    expect(row(draft.address, 'live-channels-held-back')).toBe('0.01234567 EVR more is held back for the fee of closing it.');
    // What the channel holds on the chain is not a figure of the list.
    expect(card(draft.address)).not.toHaveTextContent('10 EVR');
  });

  it('says how many outputs of a channel were left out, when any', async () => {
    const draft = await opened();
    renderList();
    await settled();
    expect(within(card(draft.address)).queryByTestId('live-channels-left-out')).toBeNull();
    cleanup();
    for (const [leftOut, words] of [[1, '1 amount paid into it cannot be read by this app.'], [3, '3 amounts paid into it cannot be read by this app.']] as const) {
      store.loaded = (answer) => (answer.ok ? { ...answer, channels: answer.channels.map((c) => ({ ...c, leftOut })) } : answer);
      renderList();
      await settled();
      expect(within(card(draft.address)).getByTestId('live-channels-left-out')).toHaveTextContent(words);
      cleanup();
    }
  });

  it('says in the store own words that the chain did not answer, and that the relays did not', async () => {
    const draft = await opened();
    world.chain.down = true;
    fakeRelays.down = true;
    renderList();
    await settled();
    expect(screen.getByTestId('live-channels-chain-note')).toHaveTextContent('The network did not answer just now. This is what the phone last saw.');
    expect(screen.getByTestId('live-channels-relay-note')).toHaveTextContent('The phone could not check for new payments, so one made to you since the last look may not show yet. It checks again the next time you open your payment channels.');
    // What the phone last saw is still there.
    expect(row(draft.address, 'live-channels-left')).toBe('Left to pay10 EVR');
  });

  it('that could not be read says so, in the store own words when it has some, and offers nothing', async () => {
    const answers: [string, () => never | { ok: false; message: string }][] = [
      ['Your channels could not be read. Try again.', () => { throw new Error('disk'); }],
      ['The words of the store.', () => ({ ok: false, message: 'The words of the store.' })],
    ];
    for (const [words, loaded] of answers) {
      store.loaded = loaded;
      renderList();
      expect(await screen.findByTestId('live-channels-unavailable')).toHaveTextContent(words);
      expect(screen.queryByTestId('live-channels-open')).toBeNull();
      expect(screen.queryByTestId('live-channels-empty')).toBeNull();
      cleanup();
    }
  });

  describe('more sent to this wallet than the relays give at once', () => {
    const LINE =
      'More messages were sent to this wallet than can be read at once, so a channel from somebody this phone does not know yet may be missing. ' +
      'If you expect one, ask them to make a payment on it now, then look here again.';
    const flooded = () => fakeRelays.given(flood(myKey(), 500, 'a', KIND.CHANNEL_PAYMENT));

    it('is one dim line under the channels, which are there as before; a list read whole has none', async () => {
      const { address } = await opened();
      renderList();
      await settled();
      expect(screen.queryByTestId('live-channels-cut')).toBeNull();
      cleanup();
      flooded();
      renderList();
      await settled();
      const line = screen.getByTestId('live-channels-cut');
      expect([line.textContent, line.className]).toEqual([LINE, 'text-dim']);
      expect(card(address).compareDocumentPosition(line)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(screen.queryByTestId('live-channels-relay-note')).toBeNull();
    });

    it('with none on the list it does not say there are none yet', async () => {
      flooded();
      renderList();
      await settled();
      expect(screen.getByTestId('live-channels-cut').textContent).toBe(LINE);
      expect(screen.getByTestId('live-channels-empty')).toHaveTextContent('No channels shown');
      expect(document.body.textContent).not.toContain('No channels yet');
    });

    it('is not said while it is still looking, the first time or again', async () => {
      const { address } = await opened();
      flooded();
      const holdUp = () => {
        let release = () => {};
        fakeRelays.hold = new Promise<void>((done) => (release = done));
        return release;
      };
      let release = holdUp();
      renderList();
      await screen.findByTestId('live-channels-asking');
      await screen.findByTestId('live-channels-key');
      expect(screen.queryByTestId('live-channels-cut')).toBeNull();
      release();
      await settled();
      expect(screen.getByTestId('live-channels-cut')).toBeInTheDocument();
      // Hiding one asks again. What the last answer said stands no longer, whatever the store gives first.
      release = holdUp();
      store.loaded = (answer) => (answer.ok ? { ...answer, cut: true } : answer);
      fireEvent.click(card(address));
      fireEvent.click(await screen.findByTestId('live-channel-hide'));
      await screen.findByTestId('live-channels-asking');
      expect(screen.queryByTestId('live-channels-cut')).toBeNull();
      release();
      await settled();
      expect(screen.getByTestId('live-channels-cut')).toBeInTheDocument();
    });

    it('relays that are silent bring no line, only the word that they were', async () => {
      flooded();
      fakeRelays.down = true;
      renderList();
      await settled();
      expect(screen.getByTestId('live-channels-relay-note')).toHaveTextContent('The phone could not check for new payments');
      expect(screen.queryByTestId('live-channels-cut')).toBeNull();
    });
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
    fireEvent.click(card(draft.address));
    expect(await screen.findByTestId('live-channel-hide')).toHaveTextContent('Show it in the list again');
    tap('live-channel-hide');
    await waitFor(() => expect(screen.queryByTestId('live-channel')).toBeNull());
    await settled();
    expect(screen.queryByTestId('live-channels-hidden')).toBeNull();
    expect(card(draft.address)).toBeInTheDocument();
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

describe('channels others opened to this wallet, and the person has not kept', () => {
  const NOT_KEPT = 'Until you keep it you get no notice of it, not even when to claim.';
  const ANYONE = 'Anyone who has your key can do this. What is paid to you here is yours to claim, kept or not.';
  const theirs = () => screen.getByTestId('live-channels-strangers');
  const cardsIn = (where: HTMLElement) => within(where).getAllByTestId(/^live-channels-channel-/).map((each) => each.dataset.testid!.replace('live-channels-channel-', ''));
  const isBefore = (a: HTMLElement, b: HTMLElement) => a.compareDocumentPosition(b) === Node.DOCUMENT_POSITION_FOLLOWING;

  it("stand below the person's own, with what they are and one tap to keep", async () => {
    const mine = await paysMe();
    const [one, two] = await theyOpened(2);
    renderList();
    await settled();
    expect(theirs()).toHaveTextContent(`Somebody opened a channel to you (2)${ANYONE}`);
    expect(cardsIn(theirs())).toEqual([one, two]);
    expect(isBefore(card(mine), theirs())).toBe(true);
    for (const stranger of within(theirs()).getAllByTestId('live-channels-stranger')) {
      expect(stranger).toHaveTextContent(NOT_KEPT);
      // To keep it is no part of what opens its page.
      expect(within(stranger).getByTestId('live-channels-keep').closest('button')!.parentElement).toBe(stranger);
    }
    expect(within(card(mine)).queryByText(NOT_KEPT)).toBeNull();
    expect(screen.queryByTestId('live-channels-more')).toBeNull();
  });

  it("one just kept is the person's own at once, before the network answers, and is there once", async () => {
    const one = await paidByOther();
    const [two] = await theyOpened(1);
    const soon = await toClaimSoon(one);
    // As the phone has one the person has not kept.
    const rows = `channels:evrmore-mainnet:${myKey()}`;
    await storage.set(rows, (await storage.get<object[]>(rows))!.map((kept) => ({ ...kept, unkept: true })));
    renderList();
    await settled();
    expect(cardsIn(theirs())).toEqual([one, two]);
    const answer = holdRelays();
    fireEvent.click(within(theirs()).getAllByTestId('live-channels-keep')[0]);
    await waitFor(() => expect(cardsIn(theirs())).toEqual([two]));
    expect(screen.getByTestId('live-channels-asking')).toBeInTheDocument();
    expect(screen.getAllByTestId(`live-channels-channel-${one}`)).toHaveLength(1);
    expect(isBefore(card(one), theirs())).toBe(true);
    expect(theirs()).toHaveTextContent('Somebody opened a channel to you (1)');
    // What the last look said of it stands until the next is answered.
    expect(row(one, 'live-channels-back')).toMatch(/^Can go back to themFrom /);
    expect(row(one, 'live-channels-claim-soon')).toBe(soon);
    answer();
    await settled();
    expect(cardsIn(theirs())).toEqual([two]);
    expect(isBefore(card(one), theirs())).toBe(true);
  });

  it('one the phone could not keep stays where it is, and it is said', async () => {
    const [one] = await theyOpened(1);
    renderList();
    await settled();
    store.keeping = () => Promise.reject(new Error('full'));
    tap('live-channels-keep');
    expect(await screen.findByTestId('live-channels-keep-problem')).toHaveTextContent('The phone could not save that. Try again.');
    expect(cardsIn(theirs())).toEqual([one]);
    store.keeping = null;
    tap('live-channels-keep');
    await waitFor(() => expect(screen.queryByTestId('live-channels-strangers')).toBeNull());
    expect(card(one)).toBeInTheDocument();
    await settled();
  });

  it('to keep one is on its page too, with what it is, and there it stays open', async () => {
    const [one] = await theyOpened(1);
    await openPage(one);
    expect(screen.getByTestId('live-channel-unkept')).toHaveTextContent(`Somebody opened this channel to you. ${ANYONE} ${NOT_KEPT}`);
    // It says nothing of notices, as none came of it.
    expect(screen.getByTestId('live-channel-hide-note').textContent).toBe('Hidden, it stays on this phone, and new money in it shows it again.');
    tap('live-channel-keep');
    await waitFor(() => expect(screen.queryByTestId('live-channel-keep')).toBeNull());
    expect(screen.queryByTestId('live-channel-unkept')).toBeNull();
    expect(screen.getByTestId('live-channel')).toHaveTextContent('Pays you');
    expect(screen.getByTestId('live-channel-hide-note')).toHaveTextContent('You get no notice of it while it is hidden.');
    goBack();
    await settled();
    expect(card(one)).toBeInTheDocument();
    expect(screen.queryByTestId('live-channels-strangers')).toBeNull();
  });

  it('one that is hidden is on the list again once it is kept', async () => {
    const [one] = await theyOpened(1);
    await channels.hideChannel(one, true);
    renderList();
    await settled();
    expect(screen.queryByTestId('live-channels-strangers')).toBeNull();
    tap('live-channels-hidden');
    fireEvent.click(card(one));
    fireEvent.click(await screen.findByTestId('live-channel-keep'));
    await waitFor(() => expect(screen.queryByTestId('live-channel-keep')).toBeNull());
    goBack();
    await settled();
    expect(card(one)).toBeInTheDocument();
    expect(screen.queryByTestId('live-channels-hidden')).toBeNull();
    expect(screen.getByTestId('live-channels')).toHaveTextContent('Channels that pay you');
  });

  it('a look that goes on knows which one is open', async () => {
    const [one] = await theyOpened(2);
    renderList();
    await settled();
    // The look goes on: what it is handed is asked as it writes.
    const { opened: isOpen } = store.on.at(-1)!;
    expect(isOpen!()).toBeNull();
    fireEvent.click(card(one));
    await screen.findByTestId('live-channel');
    expect(isOpen!()).toBe(one);
    goBack();
    await settled();
    expect(store.on.at(-1)!.opened!()).toBeNull();
  });

  it('50, and 50 more at a tap, and who comes back from one sees as many still', async () => {
    const all = await theyOpened(120);
    renderList();
    await settled();
    expect(theirs()).toHaveTextContent('Somebody opened a channel to you (120)');
    expect(cardsIn(theirs())).toEqual(all.slice(0, 50));
    expect(screen.getByTestId('live-channels-more')).toHaveTextContent('Show more (70 more)');
    store.reads.length = 0;
    tap('live-channels-more');
    await waitFor(() => expect(cardsIn(theirs())).toEqual(all.slice(0, 100)));
    await settled();
    // The person's own are not asked for again for it.
    expect(store.reads).toEqual([]);
    expect(store.looks.slice(2)).toEqual([{ ask: false, most: 100 }, { ask: 'more', most: 100 }]);
    expect(screen.getByTestId('live-channels-more')).toHaveTextContent('Show more (20 more)');

    fireEvent.click(card(all[99]));
    await screen.findByTestId('live-channel');
    store.looks.length = 0;
    const answer = holdRelays();
    goBack();
    await screen.findByTestId('live-channels');
    expect(cardsIn(theirs())).toEqual(all.slice(0, 100));
    answer();
    await settled();
    expect(cardsIn(theirs())).toEqual(all.slice(0, 100));
    expect(store.looks).toEqual([{ ask: false, most: 100 }, { ask: true, most: 100 }]);
  }, 60_000);

  it("only somebody's: it does not say that there are none", async () => {
    await theyOpened(1);
    renderList();
    await settled();
    expect(theirs()).toHaveTextContent('Somebody opened a channel to you (1)');
    expect(screen.queryByTestId('live-channels-empty')).toBeNull();
    expect(document.body.textContent).not.toContain('Channels that pay you');
  });

  it("where they could not be read it is said below the person's own, which stay, and what stood of them stays", async () => {
    const mine = await paysMe();
    const [one] = await theyOpened(1);
    renderList();
    await settled();
    expect(screen.queryByTestId('live-channels-strangers-unread')).toBeNull();
    store.strangers = () => Promise.reject(new Error('no'));
    fireEvent.click(card(mine));
    await screen.findByTestId('live-channel');
    goBack();
    await settled();
    const line = screen.getByTestId('live-channels-strangers-unread');
    expect(line).toHaveTextContent('The channels others opened to you could not be read just now. Look again later.');
    expect(isBefore(card(mine), line)).toBe(true);
    expect(cardsIn(theirs())).toEqual([one]);
    cleanup();
    // The first time, with nothing of them known: there may be some.
    await storage.remove(`channels:evrmore-mainnet:${myKey()}`);
    renderList();
    await settled();
    expect(screen.getByTestId('live-channels-strangers-unread')).toBeInTheDocument();
    expect(screen.getByTestId('live-channels-empty')).toHaveTextContent('No channels shown');
  });

  it('what was not looked up of them is said below them, and the word on the relays once', async () => {
    const mine = await paysMe();
    await theyOpened(1);
    const real = await channels.loadStrangers(false, { tip: null });
    if (!real.ok) throw new Error(real.message);
    const LEFT = 'One channel somebody opened to you took too long to read.';
    store.strangers = async () => ({ ...real, relayNote: 'The relays did not answer.', leftNote: LEFT });
    renderList();
    await settled();
    expect(screen.getByTestId('live-channels-left-note')).toHaveTextContent(LEFT);
    expect(isBefore(theirs(), screen.getByTestId('live-channels-left-note'))).toBe(true);
    expect(screen.getByTestId('live-channels-strangers-relay-note')).toBeInTheDocument();
    expect(screen.queryByTestId('live-channels-relay-note')).toBeNull();
    store.loaded = (answer) => (answer.ok ? { ...answer, relayNote: 'The relays did not answer.' } : answer);
    fireEvent.click(card(mine));
    await screen.findByTestId('live-channel');
    goBack();
    await settled();
    expect(screen.getByTestId('live-channels-relay-note')).toBeInTheDocument();
    expect(screen.queryByTestId('live-channels-strangers-relay-note')).toBeNull();
  });
});

describe('the figures of a channel, in the list and on its page', () => {
  /** What is under `id` on the card and then on the page, null where it is not there. */
  async function both(address: string, id: string) {
    cleanup();
    renderList();
    await settled();
    const on = (place: HTMLElement) => within(place).queryByTestId(id)?.textContent ?? null;
    const listed = on(card(address));
    fireEvent.click(card(address));
    return [listed, on(await screen.findByTestId('live-channel'))];
  }

  it('what is left is left to pay only where more can be paid', async () => {
    const { address } = await opened();
    expect(await both(address, 'live-channels-left')).toEqual(['Left to pay10 EVR', 'Left to pay10 EVR']);
    altered({ noMore: 'No more, says the store.' });
    expect(await both(address, 'live-channels-left')).toEqual(['Left in the channel10 EVR', 'Left in the channel10 EVR']);
  });

  it('MONEY: the one who is paid reads that the money behind a payment is in no block, until it is', async () => {
    const words = 'The money behind this payment is in no block yet. Until it is, they could still take it away.';
    const address = await paidByOther(3n * COIN, 30, false);
    expect(await both(address, 'live-channels-paid')).toEqual(['Yours to claim3 EVR', 'Yours to claim3 EVR']);
    expect(await both(address, 'live-channels-unconfirmed')).toEqual([words, words]);
    world.chain.mine();
    expect(await both(address, 'live-channels-unconfirmed')).toEqual([null, null]);
  });

  it('the one who is paid reads beforehand what a claim costs this wallet, where the payment leaves no coin for it, and no one else', async () => {
    const address = await paidByOther();
    expect(await both(address, 'live-channels-claim-cost')).toEqual([null, null]);
    altered({ needsCoin: 321_000n });
    const words = 'Claiming it takes 0.00321 EVR from this wallet for the network fee.';
    expect(await both(address, 'live-channels-claim-cost')).toEqual([words, words]);
  });

  it('nothing is said of a block where there is nothing to claim, nor to the one who pays', async () => {
    const unpaid = await paidByOther(0n, 30, false);
    expect(await both(unpaid, 'live-channels-unconfirmed')).toEqual([null, null]);
    const { address } = await opened();
    await payment(address, COIN);
    altered({ paidConfirmed: false });
    expect(await both(address, 'live-channels-paid')).toEqual(['Paid, not claimed yet1 EVR', 'Paid, not claimed yet1 EVR']);
    expect(await both(address, 'live-channels-unconfirmed')).toEqual([null, null]);
  });
});

describe('channels with the same other side and nothing in them', () => {
  it('are told apart by what each held and how long its lock runs, in the list and on its page', async () => {
    world.chain.give(bytesToHex(buildTransferAssetScriptFromHash160(addressToHash160(svc().deriveKey(0).address).hash, 'SATORI', 50n * COIN)), 0n);
    const held = [await opened(10n * COIN, 30)];
    const asset = await channels.quoteOpen(THEIR_KEY, 60, { coin: 0n, assets: { SATORI: 5n * COIN } });
    if (!asset.ok) throw new Error(asset.message);
    state().arm(true);
    expect(await channels.fund(asset.draft)).toMatchObject({ ok: true });
    world.chain.mine();
    await channels.loadChannels();
    held.push(asset.draft);
    // And one the phone never saw money in.
    const unseen = await keeps(channelScript({ senderPubkey: svc().deriveKey(0).publicKey, receiverPubkey: hexToBytes(THEIR_KEY), timeout: timeoutOfDays(90) }));
    for (const { script } of held) for (const coin of world.chain.unspent(bytesToHex(p2shOutputScript(hexToBytes(script))))) coin.spent = true;

    renderList();
    await settled();
    const [coin, satori] = held.map(({ address }) => address);
    expect(row(coin, 'live-channels-held')).toBe('Held beforeEVR');
    expect(row(coin, 'live-channels-lock')).toBe('Locked for30 days');
    expect(row(satori, 'live-channels-held')).toBe('Held beforeSATORI');
    expect(row(satori, 'live-channels-lock')).toBe('Locked for60 days');
    expect(row(unseen, 'live-channels-lock')).toBe('Locked for90 days');
    expect(within(card(unseen)).queryByTestId('live-channels-held')).toBeNull();
    for (const address of [coin, satori, unseen]) expect(row(address, 'live-channels-nothing-in')).toBe('Nothing is in it now.');

    fireEvent.click(card(satori));
    await screen.findByTestId('live-channel');
    expect(screen.getByTestId('live-channels-held').textContent).toBe('Held beforeSATORI');
    expect(screen.getByTestId('live-channels-lock').textContent).toBe('Locked for60 days');
  });

  it('name each thing they held once, where the coin went in twice and an asset too', async () => {
    world.chain.give(bytesToHex(buildTransferAssetScriptFromHash160(addressToHash160(svc().deriveKey(0).address).hash, 'SATORI', 50n * COIN)), 0n);
    const { address, script } = await opened(10n * COIN);
    // The same key for as many days: each goes into the same channel.
    expect((await opened(2n * COIN)).address).toBe(address);
    const asset = await channels.quoteOpen(THEIR_KEY, 30, { coin: 0n, assets: { SATORI: 5n * COIN } });
    if (!asset.ok) throw new Error(asset.message);
    state().arm(true);
    expect(await channels.fund(asset.draft)).toMatchObject({ ok: true });
    world.chain.mine();
    await channels.loadChannels();
    const coins = world.chain.unspent(bytesToHex(p2shOutputScript(hexToBytes(script))));
    expect(coins).toHaveLength(3);
    for (const coin of coins) coin.spent = true;

    renderList();
    await settled();
    expect(row(address, 'live-channels-held')).toBe('Held beforeEVR and SATORI');
  });
});

describe('what the old version kept of channels', () => {
  const EVRMORE_ADDRESS = 'eHNUGzw8ZG9PGC8gKtnneyMaQXQTtAUm98';
  const OTHERS = 'eQ4WPqhHeqMjGCqrPq2ZAZP2kmqmTjtRsk';
  const ends = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
  type Unread = Extract<import('../../store/channels').ChannelsLoaded, { ok: true }>['unread'];
  /** The list with this said beside it. */
  async function saying(unread: Unread, phoneNote: string | null = null) {
    store.loaded = (answer) => (answer.ok ? { ...answer, unread, phoneNote } : answer);
    renderList();
    await settled();
  }
  const text = (id: string) => screen.getByTestId(id).textContent;

  it("one of another wallet's is news, with that wallet's name and how to get to it", async () => {
    await saying([{ name: EVRMORE_ADDRESS, why: 'not-mine', wallet: 'Household money' }]);
    expect(text('live-channels-magic-elsewhere')).toBe(
      `A payment channel of the old version (${ends(EVRMORE_ADDRESS)}) is in your wallet Household money. Switch to that wallet to see it.`,
    );
    expect(screen.getByTestId('live-channels-magic-elsewhere').className).toContain('info');
    expect(screen.queryByTestId('live-channels-magic-unread')).toBeNull();
    // There is one, so it is not said that there are none yet.
    expect(screen.getByTestId('live-channels-empty')).toHaveTextContent('No channels shown');
  });

  it('several are one card with a line each, and one of a wallet not known here says what to switch to', async () => {
    await saying([{ name: EVRMORE_ADDRESS, why: 'not-mine', wallet: 'Household money' }, { name: OTHERS, why: 'not-mine' }]);
    expect(screen.getAllByTestId('live-channels-magic-line').map((line) => line.textContent)).toEqual([
      `A payment channel of the old version (${ends(EVRMORE_ADDRESS)}) is in your wallet Household money.`,
      `A payment channel of the old version (${ends(OTHERS)}) was made with a key of another wallet.`,
    ]);
    expect(text('live-channels-magic-elsewhere')).toMatch(/To see one, switch to its wallet\.$/);
    cleanup();
    await saying([{ name: OTHERS, why: 'not-mine' }]);
    expect(text('live-channels-magic-elsewhere')).toMatch(/was made with a key of another wallet\. Switch to the wallet it was made with to see it\.$/);
  });

  it('what could not be read is a warning, in its own words', async () => {
    const all: [Unread[number], string][] = [
      [{ name: null, why: 'locked' }, 'The phone could not bring over what the old version kept, so its payment channels may be missing here. What a channel holds is untouched by this.'],
      [{ name: null, why: 'damaged' }, 'The old version kept payment channels on this phone, and that list could not be read. What a channel holds is untouched by this.'],
      [{ name: OTHERS, why: 'field' }, `One payment channel the old version kept (${ends(OTHERS)}) could not be read, and is not shown here. What a channel holds is untouched by this.`],
      [{ name: OTHERS, why: 'wrong' }, `The old version kept a payment channel whose keys do not give its address (${ends(OTHERS)}). It is not shown here, and it is not safe to pay into.`],
    ];
    await saying(all.map(([unread]) => unread));
    const cards = screen.getAllByTestId('live-channels-magic-unread');
    expect(cards.map((c) => c.textContent)).toEqual(all.map(([, words]) => words));
    expect(cards.map((c) => /warning|danger/.exec(c.className)?.[0])).toEqual(['warning', 'warning', 'warning', 'danger']);
    expect(document.body.textContent).not.toMatch(/magic/i);
  });

  it('that the phone could not give it is said, and the channels it has are there', async () => {
    await saying([], 'The words of the store.');
    expect(screen.getByTestId('live-channels-empty')).toHaveTextContent('No channels shown');
    cleanup();
    const { address } = await opened();
    await saying([], 'The words of the store.');
    expect(text('live-channels-phone-note')).toBe('The words of the store.');
    expect(card(address)).toBeTruthy();
  });

  it('what is in one the chain was never read for is not known, and is not said to be nothing', async () => {
    await opened();
    altered({ holds: { coin: 0n, assets: {} }, fresh: false });
    renderList();
    await settled();
    expect(text('live-channels-nothing-in')).toBe('What is in it is not known yet.');
  });

  it('a channel that takes no more says from which day the money can be taken back, and that it can be now', async () => {
    const { address } = await opened();
    const takeBackFrom = (await viewOf(address)).takeBackFrom!;
    altered({ noMore: 'No more, says the store.' });
    await openPage(address);
    expect(text('live-channel-no-more')).toBe(`No more, says the store. You can take the money back from ${backDay({ lock: { seconds: 1 }, takeBackFrom })}.`);
    cleanup();
    clockTo(takeBackFrom);
    await openPage(address);
    expect(text('live-channel-no-more')).toBe('No more, says the store. Its lock has ended: you can take the money back now.');
    cleanup();
    altered({ noMore: 'No more, says the store.', takeBackFrom: null, canTakeBack: false });
    await openPage(address);
    expect(text('live-channel-no-more')).toBe('No more, says the store.');
  });
});

describe('opening a channel', () => {
  it('asks the key, the amount and the days (90 to start), and sends nothing for a review', async () => {
    renderList();
    await settled();
    tap('live-channels-open');
    expect(screen.getByTestId('live-channel-days')).toHaveValue('90');
    // No day is promised: a claim starts the lock again.
    expect(
      screen.getByText(
        '1 to 388 days. What you have not paid by then can come back to you. When they claim, the lock starts again on what is left.',
      ),
    ).toBeInTheDocument();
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
    const drawn = { receiverKey: '02' + 'ab'.repeat(32), address: 'the address of the draft' };
    store.quoted = (draft: object) => ({ ...draft, ...drawn, pay: { coin: 499_999_999n, assets: { SATORI: 200_000_000n } }, fee: 123_456n, lock: { seconds: 7 * 86_400 } });
    await reviewNew('5');
    await screen.findByTestId('live-channel-review');
    expect(screen.getByTestId('live-channel-review-amount')).toHaveTextContent('4.99999999 EVR and 2 SATORI');
    expect(screen.getByTestId('live-channel-review-fee')).toHaveTextContent('0.00123456 EVR');
    expect(screen.getByTestId('live-channel-review-lock')).toHaveTextContent('7 days');
    expect(screen.getByTestId('live-channel-review-receiver').textContent).toBe(`Can be paid to${drawn.receiverKey}`);
    expect(screen.getByTestId('live-channel-review-address').textContent).toBe(`Channel address${drawn.address}`);
    expect(screen.getByTestId('live-channel-tick').textContent).toBe(
      'I understand that 4.99999999 EVR and 2 SATORI is locked in the channel for 7 days, that each claim starts the lock again on what is left, and that only what I have not paid can come back to me, after the lock ends.',
    );
    // Said once: no box over the rows says again what the one under them says.
    expect(screen.queryByTestId('live-channel-review-warning')).toBeNull();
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
    expect(screen.queryByText('Incorrect password')).toBeNull();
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
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('The channel is open');
    expect(screen.getByTestId('live-channel-sent')).toHaveTextContent(draft.txid);
    // Disarmed again, whatever came of it.
    expect(svc().allowBroadcast).toBe(false);

    tap('live-channel-done');
    await settled();
    expect(row(draft.address, 'live-channels-left')).toBe('Left to pay5 EVR');
    expect(row(draft.address, 'live-channels-back')).toBe(`Can come back to you${lockWords(draft.lock)} after the money is in a block`);
  });

  it('says at the end what was drawn and sent, not what was typed', async () => {
    renderList();
    await settled();
    store.quoted = (draft: object) => ({ ...draft, pay: { coin: 499_999_999n, assets: {} } });
    await reviewNew('5');
    await screen.findByTestId('live-channel-review');
    await confirm();
    expect(await screen.findByTestId('live-channel-sent-amount')).toHaveTextContent('4.99999999 EVR is going into the channel');
  });

  it('with "require password to send" off: no tick and no password, the review is what is confirmed', async () => {
    state().setRequirePasswordToSend(false);
    renderList();
    await settled();
    await reviewNew('5');
    await screen.findByTestId('live-channel-review');
    expect(screen.queryByTestId('live-channel-tick')).toBeNull();
    expect(screen.queryByTestId('live-channel-password')).toBeNull();
    expect(screen.getByTestId('live-send-notice')).toHaveTextContent(
      '5 EVR is locked in the channel for 90 days. Each claim starts the lock again on what is left. Only what you have not paid can come back to you, after the lock ends.',
    );
    expect(screen.queryByTestId('live-channel-review-warning')).toBeNull();
    expect(world.chain.sent).toEqual([]);
    tap('live-channel-send');
    await screen.findByTestId('live-channel-sent');
    expect(world.chain.sent).toEqual([store.sent[0].rawHex]);
  });

  it.each(['passwordless', 'noSendPassword'] as const)('asks the tick alone of a wallet that is %s', async (kind) => {
    const { wallets } = state();
    storeMod.useLiveStore.setState({ wallets: wallets.map((w) => ({ ...w, [kind]: true })) });
    try {
      renderList();
      await settled();
      await reviewNew('5');
      await screen.findByTestId('live-channel-review');
      expect(screen.queryByTestId('live-channel-password')).toBeNull();
      expect(screen.getByTestId('live-channel-send')).toBeDisabled();
      tap('live-channel-tick');
      tap('live-channel-send');
      await screen.findByTestId('live-channel-sent');
      expect(world.chain.sent).toEqual([store.sent[0].rawHex]);
    } finally {
      storeMod.useLiveStore.setState({ wallets });
    }
  });

  it('says under the amount what is wrong with it, in the words Send says it', async () => {
    renderList();
    await settled();
    tap('live-channels-open');
    type('live-channel-key', THEIR_KEY);
    const wrong = () => screen.getByTestId('live-channel-amount').closest('.field')!.querySelector('.error')?.textContent ?? '';
    for (const [typed, words] of [
      ['1,5', 'Enter a valid amount, digits and one decimal point only.'],
      ['0.123456789', 'Too many decimal places: this coin has at most 8.'],
      ['0', 'Enter a valid amount greater than 0.'],
      ['1.5', ''],
    ]) {
      type('live-channel-amount', typed);
      expect([typed, wrong()]).toEqual([typed, words]);
      expect((screen.getByTestId('live-channel-review-open') as HTMLButtonElement).disabled).toBe(words !== '');
    }
  });

  it('takes a comma under the amount as the decimal point, on a phone that writes decimals with one', async () => {
    phoneLanguage('de-DE');
    renderList();
    await settled();
    tap('live-channels-open');
    type('live-channel-key', THEIR_KEY);
    type('live-channel-amount', '1,5');
    expect(screen.getByTestId('live-channel-amount').closest('.field')!.querySelector('.error')).toBeNull();
    expect((screen.getByTestId('live-channel-review-open') as HTMLButtonElement).disabled).toBe(false);
  });

  it('says under the key what is wrong with it as it is typed, in the words a new shared wallet has, and of my own', async () => {
    renderList();
    await settled();
    tap('live-channels-open');
    type('live-channel-amount', '5');
    const field = () => screen.getByTestId('live-channel-key').closest('.field')!;
    const wrong = () => field().querySelector('.error')?.textContent ?? '';
    const NOT_A_KEY = keyProblem('not a key', [])!;
    expect(NOT_A_KEY).toMatch(/^This is not a key\./);
    expect(wrong()).toBe('');
    for (const [typed, words] of [
      ['not a key', NOT_A_KEY],
      [THEIR_KEY.slice(0, 65), NOT_A_KEY],
      ['02' + '00'.repeat(32), NOT_A_KEY],
      [`${THEIR_KEY} ${THEIR_KEY}`, NOT_A_KEY],
      [` ${myKey().toUpperCase()} `, 'This is your own key. Ask the person you will pay for theirs.'],
      [` ${THEIR_KEY.toUpperCase()} `, ''],
      ['', ''],
    ]) {
      type('live-channel-key', typed);
      expect([typed, wrong()]).toEqual([typed, words]);
      expect((screen.getByTestId('live-channel-review-open') as HTMLButtonElement).disabled).toBe(words !== '' || typed === '');
      expect(screen.queryByTestId('live-channel-form-error')).toBeNull();
    }
  });

  it('has one name for the key: Your key and Copy your key here, Their key on the form, which says where they find it', async () => {
    renderList();
    await settled();
    expect(screen.getByTestId('live-channels-key').closest('.card')!.querySelector('.section-label')!.textContent).toBe('Your key');
    expect(screen.getByTestId('live-channels-key-copy')).toHaveTextContent('Copy your key');
    expect(screen.getByTestId('live-channels-key-copy')).toHaveAccessibleName('Copy your key');
    expect(screen.getByTestId('live-channels-empty')).toHaveTextContent('give your key to someone who will pay you');
    expect(document.body.textContent).not.toMatch(/channel key/i);
    tap('live-channels-open');
    expect(screen.getByLabelText('Their key')).toBe(screen.getByTestId('live-channel-key'));
    expect(screen.getByTestId('live-channel-key').closest('.field')).toHaveTextContent(
      'The person you will pay finds it on their Payment channels page, as "Your key". It is not an address.',
    );
    expect(document.body.textContent).not.toMatch(/channel key/i);
  });

  it('says days out of range under the field as they are typed, and Review cannot be pressed', async () => {
    renderList();
    await settled();
    tap('live-channels-open');
    type('live-channel-key', THEIR_KEY);
    type('live-channel-amount', '5');
    const field = () => screen.getByTestId('live-channel-days').closest('.field')!;
    for (const days of ['999', '389', '0']) {
      type('live-channel-days', days);
      expect(field(), days).toHaveTextContent('The lock can be 1 to 388 days.');
      expect(screen.getByTestId('live-channel-review-open'), days).toBeDisabled();
    }
    for (const days of ['1', '388']) {
      type('live-channel-days', days);
      expect(field(), days).not.toHaveTextContent('The lock can be');
      expect(screen.getByTestId('live-channel-review-open'), days).not.toBeDisabled();
    }
    // None typed yet is no fault to say, and nothing to review.
    type('live-channel-days', '');
    expect(field()).not.toHaveTextContent('The lock can be');
    expect(screen.getByTestId('live-channel-review-open')).toBeDisabled();
  });

  it('says more than there is with how much', async () => {
    renderList();
    await settled();
    tap('live-channels-open');
    const refused = async (words: RegExp) => {
      tap('live-channel-review-open');
      expect(await screen.findByTestId('live-channel-form-error')).toHaveTextContent(words);
      expect(screen.queryByTestId('live-channel-review')).toBeNull();
    };
    type('live-channel-key', THEIR_KEY);
    type('live-channel-amount', '5');
    type('live-channel-days', '30');
    type('live-channel-amount', '60');
    await refused(/^Not enough EVR\. This needs 60\.00\d+ EVR: 60 EVR for the channel and a network fee of 0\.00\d+ EVR\. You have 50 EVR\.$/);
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
    const told = await screen.findByTestId('live-channel-form-error');
    expect(told).toHaveTextContent('The network did not take it, so nothing was sent.');
    expect(told).toHaveTextContent('bad-txns-inputs-missingorspent');
    expect(told.textContent).not.toMatch(/[0-9a-f]{20}/);
    expect(screen.queryByTestId('live-channel-sent')).toBeNull();
    expect(world.chain.sent).toEqual([]);

    // The channel is on the phone already, and its card says that nothing is in it.
    goBack();
    cleanup();
    renderList();
    await settled();
    const { address } = store.sent[0];
    expect(row(address, 'live-channels-nothing-in')).toBe('Nothing is in it now.');
    expect(within(card(address)).queryByTestId('live-channels-left')).toBeNull();
  });
});

describe('opening a channel that is there already: the same key for as many days', () => {
  /** The review of it says where the money goes, and it and the end read as adding money does. */
  async function goesIn(address: string) {
    await screen.findByTestId('live-channel-review');
    expect(screen.getByTestId('live-channel-review-address')).toHaveTextContent(address);
    expect(screen.getByTestId('live-channel-review-warning').textContent).toBe(THERE_ALREADY);
    expect(screen.getByTestId('live-channel-send').textContent).toBe('Add money');
    await confirm();
    await screen.findByTestId('live-channel-sent');
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('The money is on its way');
    expect(screen.getByText('Add money')).toBeInTheDocument();
    expect(screen.queryByText('Open a channel')).toBeNull();
  }

  it('says so on the review, and the button and the end are those of adding money; other days still open one', async () => {
    const first = await opened();
    renderList();
    await settled();
    await reviewNew('5', '31');
    await screen.findByTestId('live-channel-review');
    expect(screen.getByTestId('live-channel-review-address')).not.toHaveTextContent(first.address);
    expect(screen.queryByTestId('live-channel-review-warning')).toBeNull();
    expect(screen.getByTestId('live-channel-send').textContent).toBe('Open channel');
    goBack();
    type('live-channel-days', '30');
    tap('live-channel-review-open');
    await goesIn(first.address);
    tap('live-channel-done');
    await settled();
    expect(row(first.address, 'live-channels-left')).toBe('Left to pay15 EVR');
  });

  it('the same where all its money is gone', async () => {
    const { address } = await opened();
    clockTo((await viewOf(address)).takeBackFrom!);
    const back = await channels.quoteTakeBack(address);
    if (!back.ok) throw new Error(back.message);
    state().arm(true);
    expect(await channels.takeBack(back.draft)).toMatchObject({ ok: true });
    world.chain.mine();
    renderList();
    await settled();
    expect(row(address, 'live-channels-nothing-in')).toBe('Nothing is in it now.');
    await reviewNew('5', '30');
    await goesIn(address);
  });

  it('the same where it is hidden', async () => {
    const { address } = await opened();
    expect(await channels.hideChannel(address, true)).toEqual({ ok: true });
    renderList();
    await settled();
    expect(screen.queryByTestId(`live-channels-channel-${address}`)).toBeNull();
    await reviewNew('5', '30');
    await goesIn(address);
  });
});

describe('back at the list, it is what the phone holds then', () => {
  /** The words of all that was put on the page or taken off it from here on: what was there however short a time. */
  function everShown() {
    let words = '';
    const note = (records: MutationRecord[]) =>
      records.forEach((r) => [...r.addedNodes, ...r.removedNodes].forEach((node) => (words += node.textContent)));
    const seen = new MutationObserver(note);
    seen.observe(document.body, { subtree: true, childList: true });
    return () => {
      note(seen.takeRecords());
      seen.disconnect();
      return words;
    };
  }

  /** A new channel reviewed and agreed to on an empty list, which the form then says no to, then back to the list
   *  while the relays do not answer it yet. */
  async function refusedThenBack(form: RegExp, breaks: () => void) {
    renderList();
    await settled();
    expect(screen.getByTestId('live-channels-empty')).toHaveTextContent('No channels yet');
    await reviewNew('5');
    await screen.findByTestId('live-channel-review');
    breaks();
    await confirm();
    await waitFor(() => expect(document.body).toHaveTextContent(form));
    // A refusal the form is sent back to is behind one Back, one the review says is behind two.
    if (screen.queryByTestId('live-channel-review')) goBack();
    let answer = () => {};
    fakeRelays.hold = new Promise<void>((done) => (answer = done));
    const shown = everShown();
    goBack();
    const { address } = store.sent[0];
    await screen.findByTestId(`live-channels-channel-${address}`);
    expect(screen.getByTestId('live-channels-asking')).toBeInTheDocument();
    // The look before did not hear of it, so nothing is claimed of what is in it.
    expect(row(address, 'live-channels-nothing-in')).toBe('What is in it is not known yet.');
    answer();
    await settled();
    expect(card(address)).toBeInTheDocument();
    expect(shown()).not.toContain('No channels yet');
  }

  it('after an open the network refused, the channel it left is there', async () => {
    await refusedThenBack(/The network did not take it, so nothing was sent\./, () => (world.chain.refuse = 'bad-txns-inputs-missingorspent'));
  });

  it('after an open whose answer was lost too', async () => {
    // The server does not show it yet when it is asked after, however often.
    vi.spyOn(svc() as unknown as { pollForBroadcastOutcome(): Promise<boolean> }, 'pollForBroadcastOutcome').mockResolvedValue(false);
    await refusedThenBack(/not known yet whether this was sent/, () => {
      world.chain.onBroadcast = async (rawHex) => {
        world.chain.onBroadcast = null;
        await world.chain.client.request('blockchain.transaction.broadcast', [rawHex]);
        throw new Error('timeout');
      };
    });
  });

  it('after a claim was only reviewed, with the newer payment that its review found', async () => {
    const address = await paidByOther(COIN);
    const older = fakeRelays.notes();
    await open(other);
    await payment(address, 4n * COIN);
    await open(mine);
    const newer = fakeRelays.notes();
    // The relays get it once the channel's page is open.
    newer.forEach((note) => fakeRelays.lose(note));
    fakeRelays.given(older);
    const soon = await toClaimSoon(address);
    await openPage(address);
    fakeRelays.given(newer);
    tap('live-channel-claim');
    await screen.findByTestId('live-channel-review');
    expect(screen.getByTestId('live-channel-review-arrives')).toHaveTextContent('Arrives in this wallet5 EVR');
    goBack();
    const answer = await backHeld();
    expect(row(address, 'live-channels-paid')).toBe('Yours to claim5 EVR');
    expect(row(address, 'live-channels-claim-soon')).toBe(soon);
    answer();
    await settled();
    expect(row(address, 'live-channels-paid')).toBe('Yours to claim5 EVR');
  });

  it('hiding a channel reads it once', async () => {
    const { address } = await opened();
    await openPage(address);
    store.reads.length = 0;
    tap('live-channel-hide');
    // One read: of the phone first, then of the network.
    await waitFor(() => expect(store.reads).toEqual([false, true]));
    await settled();
    expect(screen.queryByTestId(`live-channels-channel-${address}`)).toBeNull();
    expect(store.reads).toEqual([false, true]);
  });
});

describe('back at the list, what the network said a moment ago stands until it answers again', () => {
  const list = () => screen.getByTestId('live-channels').textContent;
  /** A channel this wallet pays into with nothing in it, which the chain answers for. */
  const emptied = () =>
    keeps(channelScript({ senderPubkey: hexToBytes(myKey()), receiverPubkey: hexToBytes(THEIR_KEY), timeout: timeoutOfDays(90) }));

  it('a plain Back changes nothing on the list, and the line of the look is at its foot', async () => {
    const theirs = await paidByOther();
    const { address: ended } = await opened(10n * COIN, 1);
    const empty = await emptied();
    const soon = await toClaimSoon(theirs);
    fakeRelays.down = true;
    renderList();
    await settled();
    const before = list();
    function stands() {
      expect(row(theirs, 'live-channels-claim-soon')).toBe(soon);
      expect(row(ended, 'live-channels-back')).toBe('Can come back to youNow: the lock has ended');
      expect(row(empty, 'live-channels-nothing-in')).toBe('Nothing is in it now.');
      expect(screen.getByTestId('live-channels-relay-note')).toHaveTextContent('The phone could not check for new payments');
      expect(list()).toBe(`${before}Checking the network for news of your channels...`);
    }
    // From the form of a new channel.
    tap('live-channels-open');
    let answer = await backHeld();
    stands();
    fireEvent.click(card(ended));
    expect(screen.getByTestId('live-channel-take-back')).toBeInTheDocument();
    answer();
    // From a channel's page.
    answer = await backHeld();
    stands();
    answer();
    await settled();
    expect(list()).toBe(before);
  });

  /** The review of money going into a channel, agreed to and sent; then Done, with the relays not answering yet. */
  async function addedThenDone() {
    await screen.findByTestId('live-channel-review');
    await confirm();
    await screen.findByTestId('live-channel-sent');
    const answer = holdRelays();
    await redrawn(() => tap('live-channel-done'));
    return answer;
  }

  it('after money is added from its page, an emptied channel is not read as empty', async () => {
    const empty = await emptied();
    await openPage(empty);
    expect(screen.getByTestId('live-channels-nothing-in')).toHaveTextContent('Nothing is in it now.');
    tap('live-channel-add');
    type('live-channel-amount', '5');
    tap('live-channel-review-open');
    const answer = await addedThenDone();
    expect(screen.getByTestId('live-channels-nothing-in')).toHaveTextContent('What is in it is not known yet.');
    // And on the list, before the network has answered.
    await redrawn(goBack);
    expect(row(empty, 'live-channels-nothing-in')).toBe('What is in it is not known yet.');
    answer();
    await settled();
    expect(row(empty, 'live-channels-left')).toBe('Left to pay5 EVR');
  });

  it('nor where the money went in through "Open a channel", with the same key for as many days', async () => {
    const empty = await emptied();
    renderList();
    await settled();
    expect(row(empty, 'live-channels-nothing-in')).toBe('Nothing is in it now.');
    await reviewNew('5', '90');
    expect(await screen.findByTestId('live-channel-review-address')).toHaveTextContent(empty);
    const answer = await addedThenDone();
    expect(row(empty, 'live-channels-nothing-in')).toBe('What is in it is not known yet.');
    answer();
    await settled();
    expect(row(empty, 'live-channels-left')).toBe('Left to pay5 EVR');
  });

  it('after the money is taken back there is no button for it, and "Claim it soon" stands on another channel', async () => {
    const theirs = await paidByOther();
    const { address } = await opened(10n * COIN, 1);
    const soon = await toClaimSoon(theirs);
    await openPage(address);
    tap('live-channel-take-back');
    await screen.findByTestId('live-channel-review');
    await confirm();
    await screen.findByTestId('live-channel-take-back-sent');
    const answer = holdRelays();
    await redrawn(() => tap('live-channel-done'));
    expect(screen.queryByTestId('live-channel-take-back')).toBeNull();
    // Nor after a Back before the network has answered, on the list or on the page opened again.
    await redrawn(goBack);
    expect(row(address, 'live-channels-back')).not.toContain('the lock has ended');
    expect(row(theirs, 'live-channels-claim-soon')).toBe(soon);
    fireEvent.click(card(address));
    expect(screen.queryByTestId('live-channel-take-back')).toBeNull();
    answer();
    await waitFor(() => expect(screen.getByTestId('live-channels-nothing-in')).toHaveTextContent('Nothing is in it now.'));
  });

  it('a look the network does not answer takes the place of all the one before heard', async () => {
    const theirs = await paidByOther();
    const empty = await emptied();
    const soon = await toClaimSoon(theirs);
    fakeRelays.down = true;
    renderList();
    await settled();
    expect(row(theirs, 'live-channels-claim-soon')).toBe(soon);
    expect(row(empty, 'live-channels-nothing-in')).toBe('Nothing is in it now.');
    expect(screen.getByTestId('live-channels-relay-note')).toBeInTheDocument();
    expect(screen.queryByTestId('live-channels-chain-note')).toBeNull();
    // The relays are back, and now the chain is silent.
    fakeRelays.down = false;
    world.chain.down = true;
    const silent = () => {
      expect(screen.getByTestId('live-channels-chain-note')).toHaveTextContent('The network did not answer just now.');
      expect(screen.queryByTestId('live-channels-relay-note')).toBeNull();
      expect(within(card(theirs)).queryByTestId('live-channels-claim-soon')).toBeNull();
      expect(row(empty, 'live-channels-nothing-in')).toBe('What is in it is not known yet.');
    };
    tap('live-channels-open');
    goBack();
    await settled();
    silent();
    // And that is what stands at the next Back.
    tap('live-channels-open');
    const answer = await backHeld();
    silent();
    answer();
    await settled();
  });

  it('none of it outlives the list, or goes to another wallet', async () => {
    fakeRelays.down = true;
    let answer = () => {};
    const holdUp = () => (fakeRelays.hold = new Promise<void>((done) => (answer = done)));
    const note = () => screen.queryByTestId('live-channels-relay-note');
    renderList();
    await settled();
    expect(note()).not.toBeNull();
    // Closed and opened again.
    cleanup();
    holdUp();
    renderList();
    await screen.findByTestId('live-channels-key');
    expect(note()).toBeNull();
    answer();
    await settled();
    expect(note()).not.toBeNull();
    // Another wallet, with the list open.
    holdUp();
    await act(() => open(other));
    await waitFor(() => expect(screen.getByTestId('live-channels-key')).toHaveTextContent(myKey()));
    expect(note()).toBeNull();
    answer();
    await settled();
  });
});

describe('what a channel can hold', () => {
  const holding = (...names: string[]) =>
    act(() => {
      const assets = state().assets.filter((a) => a.isNative);
      const held = (names.length ? names : ['SATORI']).map((name) => ({ name, amountBase: 7n * COIN, scale: 8, decimals: 8, isNative: false }));
      storeMod.useLiveStore.setState({ assets: [...assets, ...held] });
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

  it('one of many, picked in the drop-down, is what goes in, and what was said of the last one goes', async () => {
    renderList();
    await settled();
    tap('live-channels-open');
    holding(...MANY);
    type('live-channel-key', THEIR_KEY);
    type('live-channel-amount', '2');
    type('live-channel-asset-select', 'SATORI');
    tap('live-channel-review-open');
    await screen.findByTestId('live-channel-form-error');
    expect(store.opens).toEqual([[THEIR_KEY, 90, { coin: 0n, assets: { SATORI: 2n * COIN } }]]);
    type('live-channel-asset-select', '');
    expect(screen.queryByTestId('live-channel-form-error')).toBeNull();
    tap('live-channel-review-open');
    await screen.findByTestId('live-channel-review');
    expect(screen.getByTestId('live-channel-review-amount')).toHaveTextContent('2 EVR');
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
    await openPage(first.address);
    tap('live-channel-add');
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
    // Back on the channel's page, read again.
    await waitFor(() => expect(within(screen.getByTestId('live-channel')).getByTestId('live-channels-left')).toHaveTextContent('Left to pay12.5 EVR'));
  });
});

describe('a channel page left open', () => {
  /** A channel that pays the open wallet, and a payment made on it that no relay has yet. Gives the way to have them have
   *  it. */
  async function paymentOnTheWay() {
    const address = await paidByOther(0n);
    const me = state().activeWalletId!;
    const had = new Set(fakeRelays.notes().map((note) => note.id));
    await open(other);
    expect(await payment(address, 3n * COIN)).toMatchObject({ ok: true });
    await open(me);
    const note = fakeRelays.notes().filter(({ id }) => !had.has(id));
    expect(note).toHaveLength(1);
    note.forEach((sent) => fakeRelays.lose(sent));
    return { address, arrives: () => fakeRelays.given(note) };
  }
  /** What the app does every 20 s while it is on screen, and on the way back to it. */
  const refreshes = () => act(() => state().refresh({ silent: true }));
  const paid = () => screen.getByTestId('live-channels-paid').textContent;

  it('shows a payment that arrives, at the next refresh of the wallet and with no press', async () => {
    const { address, arrives } = await paymentOnTheWay();
    await openPage(address);
    expect(paid()).toBe('Yours to claimNothing now');
    expect(screen.queryByTestId('live-channel-claim')).toBeNull();

    arrives();
    store.reads.length = 0;
    store.looks.length = 0;
    await refreshes();
    await waitFor(() => expect(paid()).toBe('Yours to claim3 EVR'));
    expect(screen.getByTestId('live-channel-claim')).toBeInTheDocument();
    // That channel alone was looked at: the list and the channels of others were not read again.
    expect([store.reads, store.looks]).toEqual([[], []]);
  });

  it('asks nothing on its own, between one refresh of the wallet and the next', async () => {
    const { address } = await paymentOnTheWay();
    await openPage(address);
    fakeRelays.calls = [];
    world.chain.asked.length = 0;
    await act(() => new Promise((done) => setTimeout(done, 300)));
    expect([fakeRelays.calls, world.chain.asked]).toEqual([[], []]);
  });

  it('no longer says the relays did not answer once they have', async () => {
    const { address, arrives } = await paymentOnTheWay();
    fakeRelays.down = true;
    await openPage(address);
    expect(screen.getByTestId('live-channel-relay-note')).toBeInTheDocument();

    fakeRelays.down = false;
    arrives();
    await refreshes();
    await waitFor(() => expect(paid()).toBe('Yours to claim3 EVR'));
    expect(screen.queryByTestId('live-channel-relay-note')).toBeNull();
  });

  /** The same refresh, and the page's look after it to its end. Gives what the look found. */
  async function looked() {
    const before = store.pageLooks.length;
    await refreshes();
    await waitFor(() => expect(store.pageLooks.length).toBe(before + 1));
    return act(() => store.pageLooks[before]);
  }

  it('shows the list read again after a payment made from it, not what its last look found', async () => {
    const { address } = await opened();
    await openPage(address);
    expect(await looked()).not.toBeNull();
    tap('live-channel-pay');
    type('live-channel-amount', '1');
    tap('live-channel-review-open');
    await screen.findByTestId('live-channel-review');
    await confirm();
    await screen.findByTestId('live-channel-paid');
    tap('live-channel-done');
    // The store's own figure, the closing fee held back beside the payment.
    const left = amountWords((await viewOf(address)).left, 'EVR');
    expect(left).not.toBe('10 EVR');
    await waitFor(() => expect(screen.getByTestId('live-channels-left').textContent).toBe(`Left to pay${left}`));
  });

  it('keeps what a look put on it when the chain does not answer the next', async () => {
    const { address, arrives } = await paymentOnTheWay();
    await openPage(address);
    arrives();
    await looked();
    expect(paid()).toBe('Yours to claim3 EVR');

    world.chain.down = true;
    expect(await looked()).toBeNull();
    expect(paid()).toBe('Yours to claim3 EVR');
  });

  it('no longer says the chain did not answer once it has', async () => {
    const { address } = await opened();
    world.chain.down = true;
    await openPage(address);
    expect(screen.getByTestId('live-channel-chain-note')).toBeInTheDocument();

    world.chain.down = false;
    expect(await looked()).not.toBeNull();
    expect(screen.queryByTestId('live-channel-chain-note')).toBeNull();
  });

  it('still says the relays did not answer after a look they did not answer', async () => {
    const { address } = await paymentOnTheWay();
    fakeRelays.down = true;
    await openPage(address);
    expect(screen.getByTestId('live-channel-relay-note')).toBeInTheDocument();

    // The chain answers this look, so there is one, and the relays still do not.
    expect(await looked()).not.toBeNull();
    expect(screen.getByTestId('live-channel-relay-note')).toBeInTheDocument();
  });
});

describe('a channel page', () => {
  const page = () => within(screen.getByTestId('live-channel'));
  const offered = () => ['pay', 'add', 'claim', 'take-back', 'hide'].filter((id) => screen.queryByTestId(`live-channel-${id}`));

  it('shows what the card shows, and offers the payer to pay and add money, never to claim', async () => {
    const { address } = await opened();
    await openPage(address);
    expect(page().getByTestId('live-channels-left')).toHaveTextContent('Left to pay10 EVR');
    expect(page().getByTestId('live-channels-back')).toHaveTextContent(/From /);
    expect(offered()).toEqual(['pay', 'add', 'hide']);
    goBack();
    expect(card(address)).toBeInTheDocument();
  });

  it('offers the one who is paid to claim once there is a payment, and nothing that is the payer\'s', async () => {
    const theirs = await paysMe();
    await openPage(theirs);
    expect(offered()).toEqual(['hide']);
    cleanup();
    const paying = await paidByOther();
    await openPage(paying);
    expect(offered()).toEqual(['claim', 'hide']);
    expect(page().getByTestId('live-channels-paid')).toHaveTextContent('Yours to claim3 EVR');
  });

  it('offers a claim and a take-back when the store says so, and not otherwise', async () => {
    const { address } = await opened();
    for (const canTakeBack of [true, false]) {
      altered({ canTakeBack });
      await openPage(address);
      expect(offered().includes('take-back'), String(canTakeBack)).toBe(canTakeBack);
      cleanup();
    }
    store.loaded = null;
    const paying = await paidByOther();
    altered({ canClaim: false });
    await openPage(paying);
    expect(offered()).toEqual(['hide']);
  });

  it('says that the network did not answer, and of the relays only to the one who is paid', async () => {
    const { address } = await opened();
    const paying = await paidByOther();
    // Seen once, so that the phone has it to show.
    await viewOf(paying);
    world.chain.down = true;
    fakeRelays.down = true;
    for (const [channel, told] of [[address, false], [paying, true]] as const) {
      await openPage(channel);
      await screen.findByTestId('live-channel-chain-note');
      expect(screen.queryByTestId('live-channel-relay-note') !== null, channel).toBe(told);
      cleanup();
    }
  });

  it('hides the channel, saying that it stays on the phone, and to the one who is paid that no notice comes of it, and goes back to the list', async () => {
    const { address } = await opened();
    const paid = await paidByOther();
    await openPage(paid);
    expect(screen.getByTestId('live-channel-hide-note').textContent).toBe(
      'Hidden, it stays on this phone, and new money in it shows it again. You get no notice of it while it is hidden.',
    );
    cleanup();
    altered({ hidden: true });
    renderList();
    await settled();
    tap('live-channels-hidden');
    fireEvent.click(card(paid));
    expect((await screen.findByTestId('live-channel-hide-note')).textContent).toBe('It is hidden, and still on this phone. You get no notice of it while it is hidden.');
    cleanup();
    store.loaded = null;
    await openPage(address);
    expect(screen.getByTestId('live-channel-hide-note').textContent).toBe('Hidden, it stays on this phone, and new money in it shows it again.');
    tap('live-channel-hide');
    await waitFor(() => expect(screen.queryByTestId('live-channel')).toBeNull());
    await settled();
    expect(screen.queryByTestId(`live-channels-channel-${address}`)).toBeNull();
    expect(screen.getByTestId('live-channels-hidden')).toHaveTextContent('Hidden channels (1)');
  });

  it('where no more can be paid: no way to pay or add, and the way to take the money back once the lock allows', async () => {
    const { address } = await opened();
    altered({ noMore: 'The words of the store.' });
    await openPage(address);
    expect(screen.getByTestId('live-channel-no-more')).toHaveTextContent('The words of the store.');
    expect(offered()).toEqual(['hide']);
    cleanup();
    store.loaded = null;
    clockTo((await viewOf(address)).takeBackFrom!);
    altered({ noMore: 'The words of the store.' });
    await openPage(address);
    expect(offered()).toEqual(['take-back', 'hide']);
  });

  it.each([
    ['Take the money back', 'live-channel-take-back', (held: Promise<never>) => void vi.spyOn(world.chain.client, 'request').mockImplementationOnce(() => held)],
    ['the payment sent again', 'live-channel-publish', (held: Promise<never>) => void (fakeRelays.hold = held)],
    ['Hide', 'live-channel-hide', (held: Promise<never>) => void (store.hiding = held.catch(() => ({ ok: false, message: 'Not hidden.' })))],
  ])('while %s is unanswered, Pay and Add money open nothing, so that no late answer comes over their form', async (_, asks, holds) => {
    const { address } = await opened();
    altered({ canTakeBack: true, unpublished: true });
    await openPage(address);
    const node = unanswered<never>();
    holds(node.answer);
    tap(asks);
    for (const id of ['live-channel-pay', 'live-channel-add']) {
      tap(id);
      expect(screen.queryByTestId('live-channel'), id).not.toBeNull();
    }
    await act(async () => node.refused(new Error('no answer')));
    fakeRelays.hold = Promise.resolve();
    await waitFor(() => expect(screen.getByTestId('live-channel-pay')).not.toBeDisabled());
    tap('live-channel-add');
    expect(screen.getByTestId('live-channel-into')).toBeInTheDocument();
    goBack();
    tap('live-channel-pay');
    expect(screen.getByTestId('live-channel-pay-form')).toBeInTheDocument();
  });

  it('tells the one who is paid to claim in good time, on the card and on the page, when the store says it is', async () => {
    const paying = await paidByOther();
    renderList();
    await settled();
    expect(screen.queryByTestId('live-channels-claim-soon')).toBeNull();
    cleanup();
    const { takeBackFrom, lock } = await viewOf(paying);
    // A lock of 30 days: from a quarter of it before the end.
    clockTo(takeBackFrom! - (lock as { seconds: number }).seconds / 4);
    renderList();
    await settled();
    const words = `Claim it soon: from ${backDay({ lock, takeBackFrom })} they can take back what you have not claimed.`;
    expect(row(paying, 'live-channels-claim-soon')).toBe(words);
    fireEvent.click(card(paying));
    expect(page().getByTestId('live-channels-claim-soon')).toHaveTextContent(words);
    expect(offered()).toEqual(['claim', 'hide']);
  });

  describe.each([
    ['days', timeoutOfDays(30)],
    ['blocks', 200],
  ])('MONEY: with a lock in %s, once it has ended for the first of its money', (_, timeout) => {
    /** The one who is paid sees it on the card and on the page. */
    async function says(address: string, back: string, red: string | null) {
      cleanup();
      renderList();
      await settled();
      expect(row(address, 'live-channels-back')).toBe(back);
      const line = within(card(address)).queryByTestId('live-channels-claim-soon');
      expect(line && line.textContent).toBe(red);
      fireEvent.click(card(address));
      expect(page().getByTestId('live-channels-back')).toHaveTextContent(back);
      const own = page().queryByTestId('live-channels-claim-soon');
      expect(own && own.textContent).toBe(red);
    }
    /** To the last second, or block, before the end of it: one block more, a second later, is the end. */
    async function lastBefore(address: string) {
      const { chain } = world;
      const { takeBackFrom, lock } = await viewOf(address);
      if ('blocks' in lock) return chain.mine(takeBackFrom! - chain.height - 1);
      clockTo(takeBackFrom! - 6);
      expect(chain.medianTime(chain.height)).toBe(takeBackFrom! - 1);
    }

    it('the one who is paid reads that it is now, and to claim now; a second before, from when', async () => {
      const address = await paidOver(timeout, 3n * COIN);
      await lastBefore(address);
      const day = backDay(await viewOf(address));
      await says(address, `Can go back to themFrom ${day}`, `Claim it soon: from ${day} they can take back what you have not claimed.`);
      expect(offered()).toEqual(['claim', 'hide']);
      world.chain.mine(1, 1);
      await says(address, 'Can go back to themNow: the lock has ended', 'Claim it now: they can already take back what you have not claimed.');
      expect(offered()).toEqual(['claim', 'hide']);
    });

    it('with nothing to claim there is no such line, and never a way to take it back', async () => {
      const address = await paidOver(timeout, 0n);
      await lastBefore(address);
      world.chain.mine(1, 1);
      await says(address, 'Can go back to themNow: the lock has ended', null);
      expect(offered()).toEqual(['hide']);
    });
  });
});

describe('paying on a channel', () => {
  async function reviewPay(address: string, amount = '1') {
    await openPage(address);
    tap('live-channel-pay');
    type('live-channel-amount', amount);
    tap('live-channel-review-open');
    await screen.findByTestId('live-channel-review');
  }
  const signed = async (address: string) => {
    const rows = (await storage.get<{ commitments: unknown[] }[]>(`channels:evrmore-mainnet:${myKey()}`)) ?? [];
    return (await viewOf(address)) && rows[0].commitments.length;
  };
  /** The last payment signed here: a relay that is behind can bring an earlier one back beside it. */
  const newest = async () => ((await storage.get<{ commitments: unknown[] }[]>(`channels:evrmore-mainnet:${myKey()}`)) ?? [])[0].commitments[0];

  it('starts at the coin of many, and one picked in the drop-down is what is quoted, what was said of the last one gone', async () => {
    const { address } = await opened();
    altered({ left: { coin: 10n * COIN, assets: Object.fromEntries(MANY.map((name) => [name, COIN])) } });
    await openPage(address);
    tap('live-channel-pay');
    expect(screen.getByTestId('live-channel-asset-select')).toHaveValue('');
    type('live-channel-amount', '100');
    tap('live-channel-review-open');
    await screen.findByTestId('live-channel-form-error');
    type('live-channel-asset-select', 'CEDAR');
    expect(screen.queryByTestId('live-channel-form-error')).toBeNull();
    type('live-channel-amount', '1');
    tap('live-channel-review-open');
    await waitFor(() => expect(store.pays).toHaveLength(2));
    expect(store.pays[1]).toEqual([address, { coin: 0n, assets: { CEDAR: COIN } }]);
  });

  it('is reviewed: the amount now, what they can claim in all and the fee, each the store\'s; nothing signed without the password', async () => {
    const { address } = await opened();
    await payment(address, 2n * COIN);
    await reviewPay(address, '1.5');
    expect(store.pays).toEqual([[address, { coin: 150_000_000n, assets: {} }]]);
    expect(screen.getByTestId('live-channel-review-amount')).toHaveTextContent('1.5 EVR');
    expect(screen.getByTestId('live-channel-review-total')).toHaveTextContent('3.5 EVR');
    cleanup();
    store.quoted = (draft: object) => ({ ...draft, add: { coin: 111n, assets: {} }, gives: { coin: 222n, assets: {} }, total: { coin: 999n, assets: {} }, fee: 333n });
    await reviewPay(address, '1.5');
    expect(screen.getByTestId('live-channel-review-amount')).toHaveTextContent('0.00000111 EVR');
    expect(screen.getByTestId('live-channel-review-total')).toHaveTextContent('0.00000222 EVR');
    expect(screen.getByTestId('live-channel-review-fee')).toHaveTextContent('0.00000333 EVR');
    cleanup();
    store.quoted = null;
    await reviewPay(address, '1.5');
    expect(screen.getByTestId('live-channel-send')).toBeDisabled();
    await confirm('not the password');
    await screen.findByText('Incorrect password');
    expect(store.acts).toEqual([]);
    expect(await signed(address)).toBe(1);
    expect(given()).toBe(1);
    await confirm();
    expect(await screen.findByTestId('live-channel-paid')).toHaveTextContent('You paid 1.5 EVR');
    expect(screen.getByTestId('live-channel-paid')).toHaveTextContent('They can claim 3.5 EVR in all from this channel.');
    expect(given()).toBe(2);
    expect(svc().allowBroadcast).toBe(false);
    tap('live-channel-done');
    await waitFor(() => expect(within(screen.getByTestId('live-channel')).getByTestId('live-channels-paid')).toHaveTextContent('Paid, not claimed yet3.5 EVR'));
  });

  it('the fee of closing has no line where nothing is held back for it: an asset alone in the channel', async () => {
    const lock = buildTransferAssetScriptFromHash160(addressToHash160(svc().deriveKey(0).address).hash, 'SATORI', 100n * COIN);
    world.chain.give(bytesToHex(lock), 0n);
    const quoted = await channels.quoteOpen(THEIR_KEY, 30, { coin: 0n, assets: { SATORI: 50n * COIN } });
    if (!quoted.ok) throw new Error(quoted.message);
    const { address } = quoted.draft;
    state().arm(true);
    expect(await channels.fund(quoted.draft)).toMatchObject({ ok: true });
    world.chain.mine();
    await reviewPay(address, '10');
    expect(screen.getByTestId('live-channel-review-amount')).toHaveTextContent('10 SATORI');
    expect(screen.queryByTestId('live-channel-review-fee')).toBeNull();
    expect(screen.getByTestId('live-channel-review')).not.toHaveTextContent('Held back');
    cleanup();

    // With coin in the channel too, the fee is held back from it, whichever of the two is paid.
    const more = await channels.quoteFund(address, { coin: 2n * COIN, assets: {} });
    if (!more.ok) throw new Error(more.message);
    state().arm(true);
    expect(await channels.fund(more.draft)).toMatchObject({ ok: true });
    world.chain.mine();
    for (const asset of ['', 'SATORI']) {
      await openPage(address);
      tap('live-channel-pay');
      tap(`live-channel-asset-${asset}`);
      type('live-channel-amount', '1');
      tap('live-channel-review-open');
      await screen.findByTestId('live-channel-review');
      expect(screen.getByTestId('live-channel-review-amount')).toHaveTextContent(asset === '' ? '1 EVR' : '1 SATORI');
      expect(screen.getByTestId('live-channel-review-fee').textContent).toMatch(/^Held back for the fee of closing0\.\d*[1-9]\d* EVR$/);
      cleanup();
    }
  });

  it('pays once when the button is tapped twice', async () => {
    const { address } = await opened();
    await reviewPay(address);
    tap('live-channel-tick');
    type('live-channel-password', PW);
    const send = screen.getByTestId('live-channel-send');
    fireEvent.click(send);
    fireEvent.click(send);
    await screen.findByTestId('live-channel-paid');
    expect(store.acts).toEqual(['pay']);
    expect(await signed(address)).toBe(1);
    expect((await viewOf(address)).paid.coin).toBe(COIN);
  });

  it.each(['paid', 'refused', 'told that the password is wrong'] as const)(
    'MONEY: Back is held from the press, while its password is still being checked, and works again once it is %s',
    async (end) => {
      const { address } = await opened();
      await reviewPay(address);
      const check = unanswered<boolean>();
      storeMod.useLiveStore.setState({ verifyPassword: () => check.answer });
      await confirm();

      pressEveryBack();
      expect(screen.getByTestId('live-channel-review')).toBeInTheDocument();
      expect(screen.getByLabelText('Back')).toBeDisabled();
      expect(screen.getByTestId('live-channel-send')).toBeDisabled();

      // A chain that does not answer: the act is refused, and says so on the review.
      if (end === 'refused') world.chain.down = true;
      await act(async () => check.sent(end !== 'told that the password is wrong'));
      if (end === 'paid') await screen.findByTestId('live-channel-paid');
      else if (end === 'refused') await screen.findByTestId('live-channel-send-error');
      else await screen.findByText('Incorrect password');
      await waitFor(() => expect(screen.getByLabelText('Back')).not.toBeDisabled());
      pressPhoneBack();
      expect(await screen.findByTestId(end === 'paid' ? 'live-channel' : 'live-channel-pay-form')).toBeInTheDocument();
      expect(store.acts).toEqual(end === 'told that the password is wrong' ? [] : ['pay']);
    },
  );

  it.each(['sent', 'refused'] as const)('MONEY: "Send it again" holds that screen\'s Back and Done till it is %s', async (end) => {
    const { address } = await opened();
    fakeRelays.down = true;
    await reviewPay(address);
    await confirm();
    await screen.findByTestId('live-channel-undelivered');
    fakeRelays.down = false;
    fakeRelays.refusing = end === 'refused';
    const node = unanswered<void>();
    fakeRelays.hold = node.answer;
    tap('live-channel-send-again');

    pressEveryBack();
    tap('live-channel-done');
    expect(screen.getByTestId('live-channel-undelivered')).toBeInTheDocument();
    expect(screen.getByLabelText('Back')).toBeDisabled();
    expect(screen.getByTestId('live-channel-done')).toBeDisabled();
    // This screen draws no bottom tabs.
    expect(screen.queryByTestId('live-tab-assets')).toBeNull();

    await act(async () => node.sent());
    if (end === 'sent') await screen.findByTestId('live-channel-paid');
    await waitFor(() => expect(screen.getByTestId('live-channel-done')).not.toBeDisabled());
    pressPhoneBack();
    expect(await screen.findByTestId('live-channel')).toBeInTheDocument();
  });

  it.each(['sent', 'refused'] as const)(
    'MONEY: "Send the payment again" on the channel\'s page holds Back and the bottom tabs till it is %s',
    async (end) => {
      const openTab = vi.spyOn(NAV, 'openTab');
      const openSettings = vi.spyOn(NAV, 'openSettings');
      const { address } = await opened();
      // Refused all the while the list and the page open: they try it again themselves.
      fakeRelays.refusing = true;
      await payment(address, COIN);
      await openPage(address);
      fakeRelays.refusing = end === 'refused';
      const node = unanswered<void>();
      fakeRelays.hold = node.answer;
      tap('live-channel-publish');

      pressEveryBack();
      pressEveryTab();
      expect(screen.getByTestId('live-channel')).toBeInTheDocument();
      expect(screen.getByLabelText('Back')).toBeDisabled();
      expect(openTab).not.toHaveBeenCalled();
      expect(openSettings).not.toHaveBeenCalled();

      await act(async () => node.sent());
      if (end === 'refused') await screen.findByTestId('live-channel-problem');
      await waitFor(() => expect(screen.getByLabelText('Back')).not.toBeDisabled());
      pressEveryTab();
      expect(openTab.mock.calls).toEqual([['assets'], ['activity'], ['network']]);
      expect(openSettings).toHaveBeenCalledTimes(1);
      pressPhoneBack();
      expect(screen.queryByTestId('live-channel')).toBeNull();
    },
  );

  it('after "more was already paid" brings the form back, the next amount goes to its Review, with nothing said of the payment before it', async () => {
    const { address } = await opened();
    const rows = `channels:evrmore-mainnet:${myKey()}`;
    const here = await storage.get(rows);
    await payment(address, 3n * COIN);
    await storage.set(rows, here);
    fakeRelays.down = true;
    await reviewPay(address);
    await confirm();
    await screen.findByTestId('live-channel-undelivered');
    fakeRelays.down = false;
    tap('live-channel-send-again');
    await screen.findByTestId('live-channel-form-error');
    type('live-channel-amount', '0.5');
    tap('live-channel-review-open');
    expect(await screen.findByTestId('live-channel-review')).toHaveTextContent('0.5 EVR');
    expect(screen.queryByTestId('live-channel-undelivered')).toBeNull();
    expect(screen.queryByTestId('live-channel-paid')).toBeNull();
  });

  it('drawn before another payment was made goes back to the form, with the store own words, and cannot be sent as it was', async () => {
    const { address } = await opened();
    await reviewPay(address);
    await payment(address, 2n * COIN);
    await confirm();
    expect(await screen.findByTestId('live-channel-form-error')).toHaveTextContent('The channel has changed since this was drawn. Look at it again.');
    expect(screen.queryByTestId('live-channel-review')).toBeNull();
    expect(screen.queryByTestId('live-channel-send')).toBeNull();
    expect(screen.queryByTestId('live-channel-paid')).toBeNull();
    expect(await signed(address)).toBe(1);
    // Drawn again, it is on top of the other.
    tap('live-channel-review-open');
    await screen.findByTestId('live-channel-review');
    expect(screen.getByTestId('live-channel-review-total')).toHaveTextContent('3 EVR');
  });

  it('refused because another phone with the same words paid more goes back to the form, which by itself shows what is left now', async () => {
    const { address } = await opened();
    await payment(address, 2n * COIN);
    const rows = `channels:evrmore-mainnet:${myKey()}`;
    const here = await storage.get(rows);
    await payment(address, 3n * COIN);
    const left = amountWords((await viewOf(address)).left, 'EVR');
    await storage.set(rows, here);
    // This phone looked while no relay answered, and knows of the 2 alone.
    fakeRelays.down = true;
    await openPage(address);
    fakeRelays.down = false;
    tap('live-channel-pay');
    expect(screen.getByTestId('live-channel-pay-form')).not.toHaveTextContent(`Left to pay: ${left}.`);
    type('live-channel-amount', '1');
    tap('live-channel-review-open');
    await screen.findByTestId('live-channel-review');
    await confirm();
    expect(await screen.findByTestId('live-channel-form-error')).toHaveTextContent('More was already paid on this channel than this phone knew');
    await waitFor(() => expect(screen.getByTestId('live-channel-pay-form')).toHaveTextContent(`Left to pay: ${left}.`));
    expect(screen.getByTestId('live-channel-form-error')).toHaveTextContent('More was already paid on this channel than this phone knew');
    expect(screen.getByTestId('live-channel-amount')).toHaveValue('1');
  });

  it.each([
    ['at once', 'live-channel-form-error'],
    ['from the page', 'live-channel-problem'],
  ])('that no relay answered, sent again %s after another phone with the same words paid more: never shown as sent, it is told why, and what is left now is shown', async (how, words) => {
    const { address } = await opened();
    const rows = `channels:evrmore-mainnet:${myKey()}`;
    const here = await storage.get(rows);
    await payment(address, 3n * COIN);
    const left = amountWords((await viewOf(address)).left, 'EVR');
    await storage.set(rows, here);
    fakeRelays.down = true;
    await reviewPay(address);
    await confirm();
    await screen.findByTestId('live-channel-undelivered');
    if (how === 'from the page') {
      tap('live-channel-done');
      await waitFor(() => expect(screen.getByTestId('live-channel-publish')).not.toBeDisabled());
    }
    fakeRelays.down = false;
    tap(how === 'at once' ? 'live-channel-send-again' : 'live-channel-publish');
    expect(await screen.findByTestId(words)).toHaveTextContent('More was already paid on this channel than this phone knew');
    expect(screen.queryByTestId('live-channel-paid')).toBeNull();
    if (how === 'at once') await waitFor(() => expect(screen.getByTestId('live-channel-pay-form')).toHaveTextContent(`Left to pay: ${left}.`));
    else await waitFor(() => expect(screen.queryByTestId('live-channel-publish')).toBeNull());
    expect(screen.getByTestId(words)).toHaveTextContent('More was already paid on this channel than this phone knew');
  });

  it('that the relays did not take, or did not answer, is never shown as sent, and can be sent again', async () => {
    const { address } = await opened();
    for (const [how, words] of [['refusing', 'but it was turned down on the way.'], ['down', 'but sending it got no answer.']] as const) {
      fakeRelays[how] = true;
      await reviewPay(address);
      await confirm();
      expect(await screen.findByTestId('live-channel-undelivered-note'), how).toHaveTextContent(words);
      expect(screen.queryByTestId('live-channel-paid')).toBeNull();
      expect(screen.getByTestId('live-channel-undelivered')).not.toHaveTextContent(/you paid|is sent|was sent/i);
      // Still not: said again.
      tap('live-channel-send-again');
      await waitFor(() => expect(screen.getByTestId('live-channel-send-again')).not.toBeDisabled());
      expect(screen.queryByTestId('live-channel-paid')).toBeNull();
      // On the channel's page and its card too, with the way to send it.
      tap('live-channel-done');
      await waitFor(() => expect(screen.getByTestId('live-channels-undelivered')).toHaveTextContent('Your newest payment has not reached them yet.'));
      tap('live-channel-publish');
      expect(await screen.findByTestId('live-channel-problem')).toHaveTextContent(words);
      fakeRelays[how] = false;
      const before = await newest();
      tap('live-channel-publish');
      await waitFor(() => expect(screen.queryByTestId('live-channels-undelivered')).toBeNull());
      // The same payment, not another.
      expect(await newest()).toEqual(before);
      cleanup();
    }
    fakeRelays.down = true;
    await reviewPay(address);
    await confirm();
    await screen.findByTestId('live-channel-undelivered');
    fakeRelays.down = false;
    tap('live-channel-send-again');
    expect(await screen.findByTestId('live-channel-paid')).toHaveTextContent('You paid 1 EVR');
  });

  it('says no in the store own words to more than is left', async () => {
    const { address } = await opened();
    await openPage(address);
    tap('live-channel-pay');
    expect(screen.getByTestId('live-channel-pay-form')).toHaveTextContent('Left to pay: 10 EVR');
    type('live-channel-amount', '11');
    tap('live-channel-review-open');
    expect(await screen.findByTestId('live-channel-form-error')).toHaveTextContent(/^Not enough EVR\. This needs 11 EVR\. 10 EVR is left to pay\.$/);
    expect(screen.queryByTestId('live-channel-review')).toBeNull();
    // All that is left: the fee is what is wanted.
    type('live-channel-amount', '10');
    tap('live-channel-review-open');
    expect(await screen.findByTestId('live-channel-form-error')).toHaveTextContent(
      /^Not enough EVR\. This needs 10\.00\d+ EVR: 10 EVR to pay and 0\.00\d+ EVR held back for the fee of closing\. 10 EVR is left to pay\.$/,
    );
  });

  it('where what is left is no longer what the form shows, the form shows it anew beside the sentence, and asks nobody otherwise', async () => {
    const { address, script } = await opened();
    await openPage(address);
    tap('live-channel-pay');
    fakeRelays.calls = [];
    type('live-channel-amount', '20');
    tap('live-channel-review-open');
    expect(await screen.findByTestId('live-channel-form-error')).toHaveTextContent('10 EVR is left to pay.');
    // Time for a look to have asked, were there one.
    await new Promise((done) => setTimeout(done, 50));
    expect(fakeRelays.calls).toEqual([]);
    world.chain.give(bytesToHex(p2shOutputScript(hexToBytes(script))), 5n * COIN);
    tap('live-channel-review-open');
    await waitFor(() => expect(screen.getByTestId('live-channel-form-error')).toHaveTextContent('This needs 20 EVR. 15 EVR is left to pay.'));
    await waitFor(() => expect(screen.getByTestId('live-channel-pay-form')).toHaveTextContent('Left to pay: 15 EVR'));
    expect(screen.getByTestId('live-channel-form-error')).toHaveTextContent('15 EVR is left to pay.');
    expect(screen.getByTestId('live-channel-amount')).toHaveValue('20');
  });
});

describe('more than there is, in words', () => {
  const ASSET = { asset: 'SATORI', needs: 101n * COIN, have: 100n * COIN };
  it.each([
    ['wallet', { needs: 5n * COIN, fee: 220_000n, have: 3n * COIN }, 'Not enough EVR. This needs 5.0022 EVR: 5 EVR for the channel and a network fee of 0.0022 EVR. You have 3 EVR.'],
    ['wallet', { needs: 0n, fee: 220_000n, have: 1n }, 'Not enough EVR. This needs 0.0022 EVR for the network fee. You have 0.00000001 EVR.'],
    ['wallet', ASSET, 'Not enough SATORI. This needs 101 SATORI. You have 100 SATORI.'],
    ['channel', { needs: 11n * COIN, have: 10n * COIN }, 'Not enough EVR. This needs 11 EVR. 10 EVR is left to pay.'],
    ['channel', { needs: 7n * COIN, fee: 385_000n, have: 7n * COIN }, 'Not enough EVR. This needs 7.00385 EVR: 7 EVR to pay and 0.00385 EVR held back for the fee of closing. 7 EVR is left to pay.'],
    ['channel', ASSET, 'Not enough SATORI. This needs 101 SATORI. 100 SATORI is left to pay.'],
  ] as const)('of a %s, case %#', (of, short, words) => {
    expect(shortWords(short, 'EVR', of)).toBe(words);
  });
});

describe('the one review', () => {
  it('MONEY: an act that went through is not run again by a tap that comes before the screen has moved on', async () => {
    state().setRequirePasswordToSend(false);
    const went = vi.fn(async () => null);
    // A screen that stays, as one does till it is drawn again.
    render(<Review warning={null} rows={[]} agree="" notice="" action="Pay" onBack={() => {}} act={went} />);
    await act(async () => tap('live-channel-send'));
    await waitFor(() => expect(screen.getByTestId('live-channel-send')).not.toBeDisabled());
    await act(async () => tap('live-channel-send'));
    expect(went).toHaveBeenCalledTimes(1);
  });

  it('an act that answered what stopped it is run again by the next press', async () => {
    state().setRequirePasswordToSend(false);
    const second = unanswered<string | null>();
    const went = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce('The network said no.').mockReturnValueOnce(second.answer);
    render(<Review warning={null} rows={[]} agree="" notice="" action="Pay" onBack={() => {}} act={went} />);
    await act(async () => tap('live-channel-send'));
    expect(await screen.findByTestId('live-channel-send-error')).toHaveTextContent('The network said no.');
    await waitFor(() => expect(screen.getByTestId('live-channel-send')).not.toBeDisabled());
    await act(async () => tap('live-channel-send'));
    expect(went).toHaveBeenCalledTimes(2);
    // While that try is out, the words of the last one are gone: they would be read as this one's.
    expect(screen.queryByTestId('live-channel-send-error')).toBeNull();
    await act(async () => second.sent(null));
  });

  it('MONEY: an act that throws leaves the wallet disarmed, and what it threw is not swallowed', async () => {
    state().setRequirePasswordToSend(false);
    let armed: boolean | null = null;
    const broke = vi.fn(async (): Promise<string | null> => {
      armed = svc().allowBroadcast;
      throw new Error('broke');
    });
    render(<Review warning={null} rows={[]} agree="" notice="" action="Pay" onBack={() => {}} act={broke} />);
    // The press hands nothing back: what is thrown is seen only where nothing caught it.
    const others = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    try {
      const thrown = new Promise((resolve) => process.once('unhandledRejection', resolve));
      await act(async () => tap('live-channel-send'));
      expect(await thrown).toEqual(new Error('broke'));
    } finally {
      for (const listener of others) process.on('unhandledRejection', listener);
    }
    expect(armed).toBe(true);
    expect(svc().allowBroadcast).toBe(false);
  });
});

describe('claiming and taking back', () => {
  it('a claim is reviewed with what arrives and the fee, both the store\'s, and sent only with the password', async () => {
    const address = await paidByOther();
    await openPage(address);
    store.quoted = (draft: object) => ({ ...draft, paid: { coin: 111n, assets: {} }, fee: 222n, needsCoin: 333n });
    tap('live-channel-claim');
    await screen.findByTestId('live-channel-review');
    expect(screen.getByTestId('live-channel-review-arrives')).toHaveTextContent('0.00000111 EVR');
    expect(screen.getByTestId('live-channel-review-fee')).toHaveTextContent('0.00000222 EVR');
    expect(screen.getByTestId('live-channel-review-own')).toHaveTextContent('0.00000333 EVR');
    goBack();
    store.quoted = null;
    const before = world.chain.sent.length;
    tap('live-channel-claim');
    await screen.findByTestId('live-channel-review');
    expect(screen.getByTestId('live-channel-review-arrives')).toHaveTextContent('Arrives in this wallet3 EVR');
    expect(screen.queryByTestId('live-channel-review-own')).toBeNull();
    await confirm('not the password');
    await screen.findByText('Incorrect password');
    expect(store.acts).toEqual([]);
    expect(world.chain.sent).toHaveLength(before);
    await confirm();
    expect(await screen.findByTestId('live-channel-claim-sent')).toHaveTextContent('3 EVR is going to this wallet.');
    expect(world.chain.sent).toHaveLength(before + 1);
    expect(store.acts).toEqual(['claim']);
    tap('live-channel-done');
    await waitFor(() => expect(screen.queryByTestId('live-channel-claim')).toBeNull());
    expect(within(screen.getByTestId('live-channel')).getByTestId('live-channels-paid')).toHaveTextContent('Yours to claimNothing now');
  });

  it('a take-back is not offered before the day, which is shown, and then is reviewed with what comes back', async () => {
    const { address } = await opened();
    const { takeBackFrom, lock } = await viewOf(address);
    clockTo(takeBackFrom! - 60);
    await openPage(address);
    expect(screen.queryByTestId('live-channel-take-back')).toBeNull();
    expect(screen.getByTestId('live-channels-back')).toHaveTextContent(`From ${backDay({ lock, takeBackFrom })}`);
    cleanup();
    clockTo(takeBackFrom!);
    await openPage(address);
    store.quoted = (draft: object) => ({ ...draft, back: { coin: 999n, assets: {} }, arrives: { coin: 111n, assets: {} }, fee: 222n });
    tap('live-channel-take-back');
    await screen.findByTestId('live-channel-review');
    expect(screen.getByTestId('live-channel-review-arrives')).toHaveTextContent('Comes back to this wallet0.00000111 EVR');
    expect(screen.getByTestId('live-channel-review-fee')).toHaveTextContent('0.00000222 EVR');
    goBack();
    store.quoted = null;
    const before = world.chain.sent.length;
    tap('live-channel-take-back');
    await screen.findByTestId('live-channel-review');
    await confirm('not the password');
    await screen.findByText('Incorrect password');
    expect(world.chain.sent).toHaveLength(before);
    await confirm();
    await screen.findByTestId('live-channel-take-back-sent');
    expect(world.chain.sent).toHaveLength(before + 1);
    tap('live-channel-done');
    await waitFor(() => expect(screen.getByTestId('live-channels-nothing-in')).toHaveTextContent('Nothing is in it now.'));
    expect(screen.queryByTestId('live-channel-pay')).toBeNull();
  });

  it('a take-back says so when what they were paid and have not claimed can go with it', async () => {
    const { address } = await opened();
    await payment(address, COIN);
    clockTo((await viewOf(address)).takeBackFrom!);
    await openPage(address);
    tap('live-channel-take-back');
    await screen.findByTestId('live-channel-review');
    expect(screen.getByTestId('live-channel-review-warning')).toHaveTextContent('They have not claimed all you paid them.');
  });

  it('a take-back says so when more is left than one transaction carries, and not otherwise', async () => {
    const { address } = await opened();
    clockTo((await viewOf(address)).takeBackFrom!);
    for (const more of [true, false]) {
      store.quoted = (draft: object) => ({ ...draft, more });
      await openPage(address);
      tap('live-channel-take-back');
      await screen.findByTestId('live-channel-review');
      expect(screen.queryByTestId('live-channel-review-warning')?.textContent ?? null).toBe(
        more ? 'There is more in this channel than one transaction can carry. Take back the rest after this one.' : null,
      );
      cleanup();
    }
  });

  it('where the lock has ended on nothing worth taking back, no take-back is offered, and no word says there is one', async () => {
    const { address } = await opened();
    clockTo((await viewOf(address)).takeBackFrom!);
    altered({ canTakeBack: false, noMore: 'No more, says the store.' });
    await openPage(address);
    expect(screen.queryByTestId('live-channel-take-back')).toBeNull();
    expect(screen.getByTestId('live-channels-back')).toHaveTextContent('Can come back to youNothing now: less than the fee');
    expect(screen.getByTestId('live-channel-no-more').textContent).toBe('No more, says the store.');
  });

  it('a claim warns while the money behind the payment is in no block, and no longer', async () => {
    const address = await paidByOther();
    for (const paidConfirmed of [false, true]) {
      store.quoted = (draft: object) => ({ ...draft, paidConfirmed });
      await openPage(address);
      tap('live-channel-claim');
      await screen.findByTestId('live-channel-review');
      expect(screen.queryByTestId('live-channel-review-warning')?.textContent ?? null).toBe(
        paidConfirmed ? null : 'The money behind this payment is in no block yet. Until it is, they could still take it away.',
      );
      cleanup();
    }
  });

  it('a claim that is out is not left: no Back leaves its review, and it is told that it was sent', async () => {
    await openPage(await paidByOther());
    tap('live-channel-claim');
    await screen.findByTestId('live-channel-review');
    const network = unanswered<void>();
    let handed = false;
    world.chain.onBroadcast = () => ((handed = true), network.answer);
    await confirm();
    await waitFor(() => expect(handed).toBe(true));

    pressEveryBack();
    expect(screen.getByTestId('live-channel-review')).toBeInTheDocument();
    network.sent();
    expect(await screen.findByTestId('live-channel-claim-sent')).toBeInTheDocument();
  });

  it('a claim says when not every relay answered, beside any other warning, and can still be sent', async () => {
    const address = await paidByOther();
    await openPage(address);
    fakeRelays.down = true;
    const words =
      'Not everything could be checked, so a larger payment to you may not show here. A claim takes this one, and anything more would have to be paid to you again. If there is time, look again later.';
    const warning = () => screen.getByTestId('live-channel-review-warning').textContent;
    store.quoted = (draft: object) => ({ ...draft, paidConfirmed: false });
    tap('live-channel-claim');
    await screen.findByTestId('live-channel-review');
    expect(warning()).toBe(`The money behind this payment is in no block yet. Until it is, they could still take it away. ${words}`);
    goBack();
    store.quoted = null;
    tap('live-channel-claim');
    await screen.findByTestId('live-channel-review');
    expect(warning()).toBe(words);
    await confirm();
    expect(await screen.findByTestId('live-channel-claim-sent')).toHaveTextContent('3 EVR is going to this wallet.');
    expect(store.acts).toEqual(['claim']);
  });

  it('a claim that can no longer be checked whole when it is sent says so, and sends nothing', async () => {
    const address = await paidByOther();
    await openPage(address);
    tap('live-channel-claim');
    await screen.findByTestId('live-channel-review');
    fakeRelays.down = true;
    // What the chain has been handed so far: the channel's own funding.
    const before = world.chain.sent.length;
    await confirm();
    expect(await screen.findByTestId('live-channel-problem')).toHaveTextContent(
      'Not everything could be checked for a larger payment this time, so nothing was claimed yet. Look at it again.',
    );
    expect(store.acts).toEqual(['claim']);
    expect(world.chain.sent).toHaveLength(before);
  });

  it('and when a payment could not be read, beside that', async () => {
    const address = await paidByOther();
    for (const [said, words] of [
      [{ note: null, unread: 'One could not be read.' }, 'One could not be read.'],
      [{ note: 'Not all answered.', unread: 'One could not be read.' }, 'Not all answered. One could not be read.'],
    ] as const) {
      store.quoted = (draft: object) => ({ ...draft, ...said });
      await openPage(address);
      tap('live-channel-claim');
      await screen.findByTestId('live-channel-review');
      expect(screen.getByTestId('live-channel-review-warning').textContent).toBe(words);
      cleanup();
    }
  });

  it('MONEY: more paid while its review is open: nothing is claimed, the page says why with the new figure, and Claim draws that', async () => {
    const address = await paidByOther(COIN);
    const older = fakeRelays.notes();
    await open(other);
    await payment(address, 4n * COIN);
    await open(mine);
    const newer = fakeRelays.notes();
    // The relays get it once the review is open.
    newer.forEach((note) => fakeRelays.lose(note));
    fakeRelays.given(older);
    await openPage(address);
    tap('live-channel-claim');
    await screen.findByTestId('live-channel-review');
    expect(screen.getByTestId('live-channel-review-arrives')).toHaveTextContent('Arrives in this wallet1 EVR');
    fakeRelays.given(newer);
    const before = world.chain.sent.length;
    await confirm();
    const words = 'More was paid to you since this was drawn, so nothing was claimed yet. Look at it again.';
    expect((await screen.findByTestId('live-channel-problem')).textContent).toBe(words);
    await waitFor(() => expect(within(screen.getByTestId('live-channel')).getByTestId('live-channels-paid')).toHaveTextContent('Yours to claim5 EVR'));
    expect(screen.getByTestId('live-channel-problem').textContent).toBe(words);
    expect(world.chain.sent).toHaveLength(before);
    tap('live-channel-claim');
    await screen.findByTestId('live-channel-review');
    expect(screen.getByTestId('live-channel-review-arrives')).toHaveTextContent('Arrives in this wallet5 EVR');
    await confirm();
    expect(await screen.findByTestId('live-channel-claim-sent')).toHaveTextContent('5 EVR is going to this wallet.');
    expect(world.chain.sent).toHaveLength(before + 1);
  });

  it('where the wallet has no coin for the fee, a claim of an asset is refused with the coin by its name, how much and what there is', async () => {
    const key = myKey();
    await open(other);
    world.chain.give(myLock(), 20n * COIN);
    world.chain.give(bytesToHex(buildTransferAssetScriptFromHash160(addressToHash160(svc().deriveKey(0).address).hash, 'SATORI', 6n * COIN)), 0n);
    const funding = await channels.quoteOpen(key, 30, { coin: 0n, assets: { SATORI: 6n * COIN } });
    if (!funding.ok) throw new Error(funding.message);
    state().arm(true);
    expect(await channels.fund(funding.draft)).toMatchObject({ ok: true });
    world.chain.mine();
    const quoted = await channels.quotePay(funding.draft.address, { coin: 0n, assets: { SATORI: 2n * COIN } });
    if (!quoted.ok) throw new Error(quoted.message);
    state().arm(true);
    expect(await channels.pay(quoted.draft)).toMatchObject({ ok: true });
    await open(mine);
    await keepsIt(funding.draft.address);
    world.chain.unspent(myLock()).forEach((coin) => (coin.spent = true));
    const cost = coinWords((await viewOf(funding.draft.address)).needsCoin, 'EVR');
    await openPage(funding.draft.address);
    expect(screen.getByTestId('live-channels-claim-cost').textContent).toBe(`Claiming it takes ${cost} from this wallet for the network fee.`);
    tap('live-channel-claim');
    expect((await screen.findByTestId('live-channel-problem')).textContent).toBe(`Not enough EVR. This needs ${cost} for the network fee. You have 0 EVR.`);
    expect(screen.queryByTestId('live-channel-review')).toBeNull();
  });

  /** A channel that can be claimed, then one whose lock has ended, each with its button. */
  const acts: ['claim' | 'take-back', () => Promise<string>][] = [
    ['claim', () => paidByOther()],
    ['take-back', async () => {
      const { address } = await opened();
      clockTo((await viewOf(address)).takeBackFrom!);
      return address;
    }],
  ];

  it.each(acts)('a %s the store says no to when it is asked for is told on the page', async (act, make) => {
    await openPage(await make());
    world.chain.down = true;
    tap(`live-channel-${act}`);
    expect(await screen.findByTestId('live-channel-problem')).toHaveTextContent('The network did not answer. Try again.');
    expect(screen.queryByTestId('live-channel-review')).toBeNull();
    // Asked again, the words of the last time are gone.
    world.chain.down = false;
    tap(`live-channel-${act}`);
    await screen.findByTestId('live-channel-review');
    goBack();
    expect(screen.queryByTestId('live-channel-problem')).toBeNull();
  });

  it.each(acts)('a %s the network did not answer says nothing of the channel, and the list is not read again', async (what, make) => {
    await openPage(await make());
    world.chain.down = true;
    store.reads.length = 0;
    tap(`live-channel-${what}`);
    await screen.findByTestId('live-channel-problem');
    await act(async () => {});
    expect(store.reads).toEqual([]);
  });

  it('a refusal by the network is told with its reason and none of the bytes, back on the page', async () => {
    const address = await paidByOther();
    await openPage(address);
    tap('live-channel-claim');
    await screen.findByTestId('live-channel-review');
    world.chain.refuse = 'min relay fee not met';
    await confirm();
    const told = await screen.findByTestId('live-channel-problem');
    expect(told).toHaveTextContent('min relay fee not met');
    expect(told.textContent).not.toMatch(/[0-9a-f]{20}/);
    expect(screen.queryByTestId('live-channel-claim-sent')).toBeNull();
  });

  const spend = (coins: { spent: boolean }[]) => coins.forEach((coin) => (coin.spent = true));

  it('the payer took the money back while the page stood open: Claim says there is nothing to claim, and the card says so too', async () => {
    const address = await paidByOther(5n * COIN);
    clockTo((await viewOf(address)).takeBackFrom!);
    await openPage(address);
    expect(screen.getByTestId('live-channels-claim-soon')).toHaveTextContent('Claim it now');
    const [{ script }] = (await storage.get<{ script: string }[]>(`channels:evrmore-mainnet:${myKey()}`))!;
    spend(world.chain.unspent(bytesToHex(p2shOutputScript(hexToBytes(script)))));
    tap('live-channel-claim');
    const words = 'There is no payment to claim on this channel.';
    expect((await screen.findByTestId('live-channel-problem')).textContent).toBe(words);
    await waitFor(() => expect(screen.getByTestId('live-channels-nothing-in')).toHaveTextContent('Nothing is in it now.'));
    expect(screen.queryByTestId('live-channels-claim-soon')).toBeNull();
    expect(screen.queryByTestId('live-channel-claim')).toBeNull();
    expect(screen.getByTestId('live-channel-problem').textContent).toBe(words);
  });

  it.each<[string, (lock: string) => void, string, string, string]>([
    ['another phone of theirs took the money back', (lock) => spend(world.chain.unspent(lock)),
      'There is no money in this channel.', 'live-channels-nothing-in', 'Nothing is in it now.'],
    ['the money was taken back and more put in, so that the lock started again', (lock) => {
      spend(world.chain.unspent(lock));
      world.chain.give(lock, 4n * COIN);
    }, 'The lock has not ended yet.', 'live-channels-back', 'From '],
    ['all but what is not worth its fee was taken', (lock) => {
      world.chain.give(lock, 1000n);
      clockTo(world.chain.clock + 31 * 86_400);
      spend(world.chain.unspent(lock).filter((coin) => coin.value > 1000n));
    }, 'What can be taken back now is worth less than the fee of taking it back.', 'live-channels-back', 'Nothing now: less than the fee'],
  ])('while the page stood open %s: Take the money back says why not, and the card no longer offers it', async (_, happens, words, line, says) => {
    const { address, script } = await opened();
    clockTo((await viewOf(address)).takeBackFrom!);
    await openPage(address);
    happens(bytesToHex(p2shOutputScript(hexToBytes(script))));
    tap('live-channel-take-back');
    expect((await screen.findByTestId('live-channel-problem')).textContent).toBe(words);
    await waitFor(() => expect(screen.queryByTestId('live-channel-take-back')).toBeNull());
    await waitFor(() => expect(screen.getByTestId(line)).toHaveTextContent(says));
    expect(screen.getByTestId('live-channel-problem').textContent).toBe(words);
  });
});

describe('the wallet or its network changed while a review is open', () => {
  const reviews: [string, () => Promise<string>, () => void][] = [
    ['pay', async () => (await opened()).address, () => {
      tap('live-channel-pay');
      type('live-channel-amount', '1');
      tap('live-channel-review-open');
    }],
    ['claim', () => paidByOther(), () => tap('live-channel-claim')],
    ['take-back', async () => {
      const { address } = await opened();
      clockTo((await viewOf(address)).takeBackFrom!);
      return address;
    }, () => tap('live-channel-take-back')],
  ];
  it.each(reviews)('a %s cannot be sent: the review is gone, and nothing was signed or sent', async (_name, make, ask) => {
    const address = await make();
    for (const id of [other, raven]) {
      await openPage(address);
      ask();
      await screen.findByTestId('live-channel-review');
      const [sent, posts] = [world.chain.sent.length, given()];
      await act(() => open(id));
      await settled();
      expect(screen.queryByTestId('live-channel-review'), id).toBeNull();
      expect(screen.queryByTestId('live-channel-send'), id).toBeNull();
      expect(store.acts).toEqual([]);
      expect(world.chain.sent).toHaveLength(sent);
      expect(given()).toBe(posts);
      cleanup();
      await open(mine);
    }
  });
});
