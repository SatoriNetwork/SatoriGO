// Payment channels as the wallet keeps and uses them (store/channels.ts), over the real wallet service
// and the real engine, with a chain and a relay in memory (test/fakeChannelWorld.ts).

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('./liveStore', () => ({ liveService: () => world.current }));

import { bytesToHex } from '@noble/hashes/utils';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { addressToHash160, p2pkhScript } from '../services/chain/keys';
import { LiveWalletService } from '../services/chain/liveWallet';
import { resetUnansweredCoinSendsForTests } from '../services/chain/unansweredSend';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { fakeChain, fakeRelay, type FakeChain, type FakeRelay } from '../test/fakeChannelWorld';
import { fund, hideChannel, loadChannels, quoteFund, quoteOpen, type ChannelView, type FundDraft } from './channels';

// BIP39's own test vectors.
const PAYER_PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const RECEIVER_PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const COIN = 100_000_000n;
const DAY = 86_400;
const money = (coin: bigint, assets: Record<string, bigint> = {}) => ({ coin, assets });

/** Storage that can be made to fail a write. */
class TestStorage extends MemoryStorageAdapter {
  failOn: string | null = null;
  async set(key: string, value: unknown): Promise<void> {
    if (this.failOn && key.startsWith(this.failOn)) throw new Error('disk full');
    return super.set(key, value);
  }
}

const storage = new TestStorage();
let chain: FakeChain;
let relay: FakeRelay;
let payer: LiveWalletService;
let receiver: LiveWalletService;

const keyOf = (who: LiveWalletService) => bytesToHex(who.deriveKey(0).publicKey);
const lockOf = (who: LiveWalletService) => bytesToHex(p2pkhScript(addressToHash160(who.deriveKey(0).address).hash));
const as = (who: LiveWalletService) => (world.current = who);
/** What the phone keeps for `who`, as it lies in storage. */
async function kept(who: LiveWalletService): Promise<Array<Record<string, unknown>>> {
  return (await storage.get(`channels:${who.activeWalletId()}:evrmore-mainnet`)) ?? [];
}
async function channelsOf(who: LiveWalletService, ask = true): Promise<ChannelView[]> {
  as(who);
  const loaded = await loadChannels(ask);
  if (!loaded.ok) throw new Error(loaded.message);
  return loaded.channels;
}
/** The payer reviews a new channel to the receiver. */
async function drawn(days = 30, pay = money(10n * COIN)): Promise<FundDraft> {
  as(payer);
  const quoted = await quoteOpen(keyOf(receiver), days, pay);
  if (!quoted.ok) throw new Error(quoted.message);
  return quoted.draft;
}
/** A channel of 10 coins, open and in a block. */
async function opened(days = 30, pay = money(10n * COIN)): Promise<string> {
  const draft = await drawn(days, pay);
  payer.allowBroadcast = true;
  expect(await fund(draft)).toMatchObject({ ok: true });
  chain.mine();
  return draft.address;
}

beforeAll(async () => {
  setStorageForTests(storage);
  const client = { ...fakeChain().client, request: (method: string, params?: unknown[]) => chain.client.request(method, params) };
  payer = new LiveWalletService(client as ElectrumClient, { broadcastPollDelaysMs: [] });
  receiver = new LiveWalletService(client as ElectrumClient, { broadcastPollDelaysMs: [] });
  await payer.import(PAYER_PHRASE, 'pw');
  await receiver.import(RECEIVER_PHRASE, 'pw');
}, 60_000);

beforeEach(async () => {
  resetUnansweredCoinSendsForTests();
  chain = fakeChain();
  relay = fakeRelay();
  vi.stubGlobal('fetch', relay.fetch);
  storage.failOn = null;
  for (const key of await storage.keys()) if (key.startsWith('channels:')) await storage.remove(key);
  payer.allowBroadcast = false;
  receiver.allowBroadcast = false;
  chain.give(lockOf(payer), 50n * COIN);
  as(payer);
});

afterEach(() => vi.unstubAllGlobals());

describe('opening a channel', () => {
  it('is reviewed first: where the money goes, how much, and the fee', async () => {
    const draft = await drawn();
    expect(draft.pay).toEqual(money(10n * COIN));
    expect(draft.fee).toBeGreaterThan(0n);
    expect(draft.key).toBe(keyOf(payer));
    // Nothing is kept, and nothing sent, for a review.
    expect(await kept(payer)).toEqual([]);
    expect(chain.sent).toEqual([]);
  });

  it('puts the money on the address of the script, for both sides to see', async () => {
    const address = await opened();
    const [mine] = await channelsOf(payer);
    expect(mine).toMatchObject({ address, role: 'payer', from: 'here', hidden: false, otherKey: keyOf(receiver), fresh: true });
    expect(mine.holds).toEqual(money(10n * COIN));
    expect(mine.lock).toEqual({ seconds: Math.ceil((30 * DAY) / 512) * 512 });
    expect(mine.paid).toEqual(money(0n));
  });

  it('says no in plain words to a key that is not one, a lock too long, more than there is', async () => {
    const bad = async (key: string, days: number, coin: bigint) => {
      const quoted = await quoteOpen(key, days, money(coin));
      expect(quoted.ok).toBe(false);
      return quoted.ok ? '' : quoted.message;
    };
    expect(await bad('02' + '00'.repeat(32), 30, COIN)).toMatch(/channel key/);
    expect(await bad(keyOf(payer), 30, COIN)).toMatch(/channel key/);
    expect(await bad(keyOf(receiver), 400, COIN)).toMatch(/388 days/);
    expect(await bad(keyOf(receiver), 30, 60n * COIN)).toMatch(/not enough/i);
    expect(chain.sent).toEqual([]);
  });

  it('adds money to one that is open', async () => {
    const address = await opened();
    const quoted = await quoteFund(address, money(5n * COIN));
    if (!quoted.ok) throw new Error(quoted.message);
    payer.allowBroadcast = true;
    expect(await fund(quoted.draft)).toMatchObject({ ok: true });
    const [mine] = await channelsOf(payer);
    expect(mine.holds).toEqual(money(15n * COIN));
    expect(await kept(payer)).toHaveLength(1);
  });

  it('a coin the server lies about is not spent', async () => {
    const request = chain.client.request;
    chain.client.request = (async (method: string, params?: unknown[]) => {
      const answer = await request(method, params);
      // A coin said to be smaller than it is would leave the rest to the miners.
      return method === 'blockchain.scripthash.listunspent' ? (answer as { value: number }[]).map((row) => ({ ...row, value: 12 * 1e8 })) : answer;
    }) as typeof request;
    const quoted = await quoteOpen(keyOf(receiver), 30, money(10n * COIN));
    expect(quoted).toMatchObject({ ok: false, message: expect.stringMatching(/does not match/) });
  });
});

describe('rule 1: what could be lost is on the phone before it leaves the phone', () => {
  it("the channel's script is kept before the funding is sent", async () => {
    const draft = await drawn();
    let atBroadcast: Array<Record<string, unknown>> = [];
    chain.onBroadcast = async () => {
      atBroadcast = await kept(payer);
    };
    payer.allowBroadcast = true;
    expect(await fund(draft)).toMatchObject({ ok: true, txid: draft.txid });
    expect(atBroadcast).toHaveLength(1);
    expect(atBroadcast[0].script).toBe(draft.script);
  });

  it('and nothing is sent when it cannot be kept', async () => {
    const draft = await drawn();
    storage.failOn = 'channels:';
    payer.allowBroadcast = true;
    expect(await fund(draft)).toMatchObject({ ok: false });
    expect(chain.sent).toEqual([]);
  });

  it('a funding the server did not answer for is not known yet, never "nothing left this phone", and pressed again it goes once', async () => {
    const draft = await drawn();
    chain.down = true;
    payer.allowBroadcast = true;
    const lost = await fund(draft);
    expect(lost).toMatchObject({ ok: false, message: expect.stringMatching(/not known yet whether this was sent\. Press again to check\. It cannot be sent twice\./) });
    chain.down = false;
    payer.allowBroadcast = true;
    expect(await fund(draft)).toMatchObject({ ok: true, txid: draft.txid });
    expect(chain.sent).toHaveLength(1);
  });

  it('a stop between the two goes on from the channel that was kept', async () => {
    const draft = await drawn();
    chain.down = true;
    payer.allowBroadcast = true;
    expect(await fund(draft)).toMatchObject({ ok: false });
    chain.down = false;

    // The app starts again: nothing but what is in storage.
    vi.resetModules();
    (await import('../services/storage')).setStorageForTests(storage);
    const again = await import('./channels');
    const loaded = await again.loadChannels();
    if (!loaded.ok) throw new Error(loaded.message);
    expect(loaded.channels).toHaveLength(1);
    expect(loaded.channels[0]).toMatchObject({ address: draft.address, role: 'payer', holds: money(0n) });

    const quoted = await again.quoteFund(draft.address, money(10n * COIN));
    if (!quoted.ok) throw new Error(quoted.message);
    payer.allowBroadcast = true;
    expect(await again.fund(quoted.draft)).toMatchObject({ ok: true });
    const after = await again.loadChannels();
    expect(after.ok && after.channels[0].holds).toEqual(money(10n * COIN));
    expect(await kept(payer)).toHaveLength(1);
  });
});

describe('rule 8: only the wallet and chain it was reviewed on, and only when armed', () => {
  it('funding refuses unless armed as a send is, and is disarmed after every try', async () => {
    const draft = await drawn();
    expect(await fund(draft)).toMatchObject({ ok: false });
    expect(chain.sent).toEqual([]);
    expect(await kept(payer)).toEqual([]);
    payer.allowBroadcast = true;
    expect(await fund(draft)).toMatchObject({ ok: true });
    expect(payer.allowBroadcast).toBe(false);
  });

  it('funding reviewed on one wallet is not sent from another', async () => {
    const draft = await drawn();
    as(receiver);
    receiver.allowBroadcast = true;
    expect(await fund(draft)).toMatchObject({ ok: false, changed: true });
    expect(chain.sent).toEqual([]);
    expect(await kept(receiver)).toEqual([]);
    expect(receiver.allowBroadcast).toBe(false);
  });

  it('a locked wallet is told to unlock, and nothing is read', async () => {
    const locked = new LiveWalletService(chain.client);
    as(locked);
    expect(await loadChannels()).toMatchObject({ ok: false });
    expect(await quoteOpen(keyOf(receiver), 30, money(COIN))).toMatchObject({ ok: false });
  });
});

describe('rule 6: a channel is hidden, never deleted', () => {
  it('stays on the phone, and comes back when new money shows up in it', async () => {
    const address = await opened();
    await channelsOf(payer);
    expect(await hideChannel(address, true)).toEqual({ ok: true });
    expect(await kept(payer)).toHaveLength(1);
    // The money that was there when it was hidden does not bring it back.
    expect((await channelsOf(payer))[0]).toMatchObject({ address, hidden: true, holds: money(10n * COIN) });

    const quoted = await quoteFund(address, money(COIN));
    if (!quoted.ok) throw new Error(quoted.message);
    payer.allowBroadcast = true;
    await fund(quoted.draft);
    expect((await channelsOf(payer))[0]).toMatchObject({ address, hidden: false, holds: money(11n * COIN) });
  });

  it('can be shown again by hand', async () => {
    const address = await opened();
    await hideChannel(address, true);
    await hideChannel(address, false);
    expect((await channelsOf(payer))[0].hidden).toBe(false);
  });
});

describe('rule 9, the chain: a server that does not answer hides nothing', () => {
  it('shows what the phone last saw, and says it is not fresh', async () => {
    const address = await opened();
    await channelsOf(payer);
    chain.down = true;
    as(payer);
    const loaded = await loadChannels();
    if (!loaded.ok) throw new Error(loaded.message);
    expect(loaded.chainNote).not.toBeNull();
    expect(loaded.channels[0]).toMatchObject({ address, fresh: false, holds: money(10n * COIN) });
    // Asked not to ask: the same, with no request at all.
    chain.down = false;
    chain.asked.length = 0;
    expect((await channelsOf(payer, false))[0]).toMatchObject({ address, fresh: false, holds: money(10n * COIN) });
    expect(chain.asked.filter((method) => method !== 'blockchain.scripthash.listunspent')).toEqual([]);
  });
});
