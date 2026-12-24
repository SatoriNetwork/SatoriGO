/**
 * @vitest-environment jsdom
 *
 * News a person read in the open app is not told again: the real screens over the real stores, then the
 * real check, with a chain and relays in memory and a stand-in for the phone. What a screen did not
 * draw in front of the person is still told.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { secp256k1 } from '@noble/curves/secp256k1';
import type { NativeAlerts } from '../../platform/types';

vi.mock('../../services/nostr/relays', () => import('../../test/fakeRelays'));
vi.mock('../../services/prices', () => ({
  fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }),
  parseCoinexTicker: () => undefined,
}));

const world = vi.hoisted(() => ({ chain: null as unknown as import('../../test/fakeChannelWorld').FakeChain, alerts: null as unknown }));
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
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get nativeAlerts() {
    return world.alerts as NativeAlerts | null;
  },
}));

import { liveServers, runCheck, type CheckState } from '../../services/alerts/run';
import type { Watch, AccountKind } from '../../services/alerts/watch';
import { EVRMORE_MAINNET } from '../../services/chain/chainParams';
import { channelScript, signCommitment, timeoutOfDays } from '../../services/chain/channel';
import { p2shAddress, p2shOutputScript } from '../../services/chain/p2sh';
import { publishPayment } from '../../services/nostr/channelRelay';
import { counted, hear, heardIn, heardOf } from '../../services/nostr/heard';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { fakeChain } from '../../test/fakeChannelWorld';
import { fakeRelays, readNotes } from '../../test/fakeRelays';
import { NavProvider } from './LiveNav';

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

// BIP39's own test vector.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PW = 'correct horse battery staple';
const COIN = 100_000_000n;
const NAV = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };
const UPDATED = 'Payment channel updated';

const storage = new MemoryStorageAdapter();
let storeMod: typeof import('../../store/liveStore');
let app: typeof import('../../services/alerts/app');
let LiveChannels: typeof import('./LiveChannels')['LiveChannels'];
const state = () => storeMod.useLiveStore.getState();
const myKey = () => storeMod.liveService().deriveKey(0);

/** The phone: what it keeps to watch, and what the app said it has shown, one record an account. */
let kept = { watch: null as string | null, shown: {} as Record<string, string> };
let checked: CheckState = {};
let visibility = 'visible';

/** One run of the check over the accounts of `kind`: the titles it tells. */
async function check(kind: AccountKind): Promise<string[]> {
  const watch = JSON.parse(kept.watch!) as Watch;
  const told: string[] = [];
  const shown = Object.fromEntries(Object.entries(kept.shown).map(([key, json]) => [key, JSON.parse(json)]));
  await runCheck(
    { ...watch, accounts: watch.accounts.filter((a) => a.kind === kind) },
    checked,
    async (key, alerts, next) => {
      told.push(...alerts.map((a) => a.title));
      checked[key] = next;
    },
    { shown, servers: { ...liveServers, notes: readNotes } },
  );
  return told;
}

/** Lets what a screen says to the phone arrive. */
const arrived = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  world.chain = fakeChain();
  setStorageForTests(storage);
  storeMod = await import('../../store/liveStore');
  app = await import('../../services/alerts/app');
  LiveChannels = (await import('./LiveChannels')).LiveChannels;
  await state().resetLiveWallet();
  await state().init();
  await state().importWallet(PHRASE, PW, 'Mine', 'mainnet');
  await state().loadWallets();
}, 240_000);

beforeEach(async () => {
  world.chain = fakeChain();
  fakeRelays.reset();
  visibility = 'visible';
  kept = { watch: null, shown: {} };
  checked = {};
  world.alerts = {
    watching: async () => kept.watch,
    watch: async (json: string) => void (kept.watch = json),
    shown: async (key: string, json: string) => void (kept.shown[key] = json),
    status: async () => ({ on: false, allowed: false }),
  };
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('no network in unit tests')));
  for (const key of await storage.keys()) if (key.startsWith('channels:')) await storage.remove(key);
});

afterEach(async () => {
  cleanup();
  state().stopAutoRefresh();
  await app.writeWatch();
  world.alerts = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Payment channels: what was read there is not told again', () => {
  let nth = 0;

  /** A channel that pays this wallet, kept on the phone with money on the chain, and its payer. */
  async function channel(name: string, { hidden = false, from = name } = {}) {
    const secret = sha256(utf8ToBytes(`a payer made for this test: ${from}`));
    const payer = { privateKey: secret, publicKey: secp256k1.getPublicKey(secret, true) };
    const script = channelScript({ senderPubkey: payer.publicKey, receiverPubkey: myKey().publicKey, timeout: timeoutOfDays(30 + (name.charCodeAt(0) % 7)) });
    const listKey = `channels:evrmore-mainnet:${bytesToHex(myKey().publicKey)}`;
    const rows = (await storage.get<unknown[]>(listKey)) ?? [];
    await storage.set(listKey, [...rows, { script: bytesToHex(script), hidden, createdAt: new Date(0).toISOString(), commitments: [], coins: [] }]);
    const coin = world.chain.give(bytesToHex(p2shOutputScript(script)), 4n * COIN);
    world.chain.mine();
    const at = () => Math.floor(Date.now() / 1000) - 1000 + ++nth;
    return {
      address: p2shAddress(script, EVRMORE_MAINNET),
      /** The payer writes of it: the script alone, as before a first payment. */
      writes: (date = at()) => publishPayment({ script: bytesToHex(script) }, date, EVRMORE_MAINNET, payer),
      /** The payer pays on it, from the coin that is there, or from one the chain does not list. */
      pays: (amount: bigint, from: { txid: string; vout: number } = coin) => {
        const { commitment } = signCommitment(
          { script, net: EVRMORE_MAINNET },
          { coins: [{ txid: from.txid, vout: from.vout, valueSats: 4n * COIN }], known: [], pay: { coin: amount, assets: {} }, senderKey: secret },
        );
        return publishPayment({ script: bytesToHex(script), ...commitment }, at(), EVRMORE_MAINNET, payer);
      },
    };
  }

  /** The watch written and the check's first, quiet look. */
  async function watched() {
    await app.writeWatch();
    expect(await check('channel')).toEqual([]);
  }

  const list = () =>
    render(
      <NavProvider value={NAV}>
        <LiveChannels onBack={() => {}} />
      </NavProvider>,
    );
  /** The list has asked the chain and the relays and shows the answer. */
  async function read() {
    const view = list();
    await screen.findByTestId('live-channels-key');
    await waitFor(() => expect(screen.queryByTestId('live-channels-asking')).toBeNull());
    await arrived();
    return view;
  }

  it('told while the screen is not opened', async () => {
    const a = await channel('a');
    await watched();
    await a.pays(COIN);
    expect(await check('channel')).toEqual([UPDATED]);
  });

  it('a payment whose card was drawn is not told, and the next one is', async () => {
    const a = await channel('a');
    await watched();
    await a.pays(COIN);
    await read();
    expect(screen.getByTestId(`live-channels-channel-${a.address}`)).toBeInTheDocument();
    expect(await check('channel')).toEqual([]);
    await a.pays(2n * COIN);
    expect(await check('channel')).toEqual([UPDATED]);
  });

  it('a channel newly written of is not told once its card was drawn', async () => {
    const a = await channel('a');
    await watched();
    await a.writes();
    await read();
    expect(await check('channel')).toEqual([]);
  });

  it('what was read of two payers, one after the other, before a run: neither is told', async () => {
    const a = await channel('a');
    const b = await channel('b');
    await watched();
    await a.writes();
    (await read()).unmount();
    await b.writes();
    await read();
    expect(await check('channel')).toEqual([]);
  });

  it('read but not drawn: the screen left before the relays answered', async () => {
    const a = await channel('a');
    await watched();
    await a.writes();
    let answer = () => {};
    fakeRelays.hold = new Promise<void>((done) => (answer = done));
    const view = list();
    // The phone's own read is on the page: its card is drawn, with nothing heard from the relays.
    await screen.findByTestId(`live-channels-channel-${a.address}`);
    view.unmount();
    await act(async () => answer());
    await arrived();
    expect(await check('channel')).toEqual([UPDATED]);
  });

  it('a card drawn with the app behind another', async () => {
    const a = await channel('a');
    await watched();
    await a.writes();
    visibility = 'hidden';
    await read();
    expect(await check('channel')).toEqual([UPDATED]);
  });

  it('a card of a channel the chain did not answer for', async () => {
    const a = await channel('a');
    await watched();
    // The phone has the coins from an earlier look: only the chain's silence now says the card may be old.
    await (await import('../../store/channels')).loadChannels();
    await a.pays(COIN);
    world.chain.down = true;
    await read();
    expect(await check('channel')).toEqual([UPDATED]);
  });

  it('a payment from a coin the card does not count', async () => {
    const a = await channel('a');
    await watched();
    await a.pays(COIN, { txid: 'ab'.repeat(32), vout: 0 });
    await read();
    expect(await check('channel')).toEqual([UPDATED]);
  });

  it('a newer payment on another channel, heard by a claim and held by no card drawn', async () => {
    const a = await channel('a');
    const b = await channel('b', { from: 'a' });
    await watched();
    await a.pays(COIN);
    await b.pays(COIN);
    await read();
    expect(await check('channel')).toEqual([]);
    fireEvent.click(screen.getByTestId(`live-channels-channel-${a.address}`));
    await b.pays(2n * COIN);
    // The claim asks the relays for what this payer wrote: the other channel's payment comes too, and only the claimed
    // one's is written to the phone.
    fireEvent.click(await screen.findByTestId('live-channel-claim'));
    await screen.findByTestId('live-channel-review');
    // Back to the list, which draws what the phone keeps, and it is left before the relays answer again.
    let answer = () => {};
    fakeRelays.hold = new Promise<void>((done) => (answer = done));
    fireEvent.click(screen.getAllByRole('button', { name: 'Back' })[0]);
    await screen.findByTestId('live-channel-claim');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByTestId(`live-channels-channel-${b.address}`);
    await arrived();
    cleanup();
    await act(async () => answer());
    await arrived();
    expect(await check('channel')).toEqual([UPDATED]);
  });

  // KNOWN_LIMITATIONS.md, entry 50. The note is the script alone, dated as the store dates one (SCRIPT_AGE back).
  it('known limit: a script alone that only the search for others heard is told, with its card on the page', async () => {
    // A payer of its own: what other tests heard of theirs stays heard.
    const a = await channel('unpaid');
    await watched();
    const at = Math.floor(Date.now() / 1000) - 2 * 365 * 86_400;
    let written = false;
    // It reaches the relays after the list of one's own is answered: the question for what anyone wrote is the search's.
    fakeRelays.onCall = async (call) => {
      if (written || !('read' in call) || 'from' in call.read || 'named' in call.read) return;
      written = true;
      await a.writes(at);
    };
    await read();
    expect(screen.getByTestId(`live-channels-channel-${a.address}`)).toBeInTheDocument();
    expect(heardOf(a.address).map((n) => n.at)).toEqual([at]);
    expect(kept.shown).toEqual({});
    expect(await check('channel')).toEqual([UPDATED]);
    // Drawn again, after the note was heard, the card does count it.
    cleanup();
    await read();
    expect(Object.values(kept.shown).join()).toContain(String(at));
  });

  it('a hidden channel, until the hidden ones are opened', async () => {
    const a = await channel('a');
    const b = await channel('b', { from: 'a' });
    // Hidden once its coins are read: new money in one shows it again.
    const channels = await import('../../store/channels');
    await channels.loadChannels();
    expect(await channels.hideChannel(b.address, true)).toEqual({ ok: true });
    await watched();
    await b.writes();
    await read();
    expect(screen.getByTestId(`live-channels-channel-${a.address}`)).toBeInTheDocument();
    expect(screen.queryByTestId(`live-channels-channel-${b.address}`)).toBeNull();
    expect(await check('channel')).toEqual([UPDATED]);
    // Told once; written again, and seen under Hidden.
    await b.writes();
    fireEvent.click(screen.getByTestId('live-channels-hidden'));
    cleanup();
    await read();
    fireEvent.click(screen.getByTestId('live-channels-hidden'));
    await arrived();
    expect(await check('channel')).toEqual([]);
  });

  it("what a card drew is noted for the channels' account alone: what was noted of the money stays", async () => {
    const a = await channel('a');
    await watched();
    const money = (JSON.parse(kept.watch!) as Watch).accounts.find((account) => account.kind === 'utxo')!.key;
    const noted = JSON.stringify({ txids: ['ab'.repeat(32)] });
    kept.shown[money] = noted;
    await a.writes();
    await read();
    expect(await check('channel')).toEqual([]);
    expect(kept.shown[money]).toBe(noted);
  });

  it('a phone that does not take the mark leaves the screen as it is', async () => {
    const a = await channel('a');
    await watched();
    await a.writes();
    Object.assign(world.alerts as object, { watching: async () => Promise.reject(new Error('gone')) });
    await read();
    expect(screen.getByTestId(`live-channels-channel-${a.address}`)).toBeInTheDocument();
    Object.assign(world.alerts as object, { watching: async () => 'not json' });
    cleanup();
    await read();
    expect(screen.getByTestId(`live-channels-channel-${a.address}`)).toBeInTheDocument();
  });
});

it('a note heard after a card was worked out is not among what that card takes in', () => {
  const note = (at: number) => ({ pubkey: 'p', tags: [['d', 'x']], created_at: at }) as never;
  hear('a thing of this test', note(1));
  const card = counted([], {});
  hear('a thing of this test', note(2));
  expect(heardIn(card, 'a thing of this test').map((n) => n.at)).toEqual([1]);
});
