// Payment channels as the wallet keeps and uses them (store/channels.ts), over the real wallet service
// and the real engine, with a chain and a relay in memory (test/fakeChannelWorld.ts).

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('./liveStore', () => ({ liveService: () => world.current }));

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { buildTransferAssetScriptFromHash160 } from '../services/chain/assetScript';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { addressToHash160, p2pkhScript } from '../services/chain/keys';
import { LiveWalletService } from '../services/chain/liveWallet';
import { resetUnansweredCoinSendsForTests } from '../services/chain/unansweredSend';
import { SIGHASH_SINGLE_ANYONECANPAY, p2shOutputScript, signP2shInput } from '../services/chain/p2sh';
import { serializeSignedTx, unsignedTx } from '../services/chain/txBuilder';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { fakeChain, fakeRelay, type FakeChain, type FakeRelay } from '../test/fakeChannelWorld';
import {
  fund,
  hideChannel,
  loadChannels,
  pay,
  publishAgain,
  quoteFund,
  quoteOpen,
  quotePay,
  type ChannelView,
  type FundDraft,
  type Paid,
  type PayDraft,
} from './channels';

// BIP39's own test vectors.
const PAYER_PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const RECEIVER_PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const COIN = 100_000_000n;
const DAY = 86_400;
const money = (coin: bigint, assets: Record<string, bigint> = {}) => ({ coin, assets });

/** Storage that can be made to fail a write. */
class TestStorage extends MemoryStorageAdapter {
  failOn: string | null = null;
  /** Writes that still go through before it fails. */
  letThrough = 0;
  async set(key: string, value: unknown): Promise<void> {
    if (this.failOn && key.startsWith(this.failOn) && this.letThrough-- <= 0) throw new Error('disk full');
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

const view = async (who: LiveWalletService, address: string) => (await channelsOf(who)).find((c) => c.address === address)!;
/** The payer reviews a payment of this much more. */
async function payment(address: string, coin: bigint, assets: Record<string, bigint> = {}): Promise<PayDraft> {
  as(payer);
  const quoted = await quotePay(address, money(coin, assets));
  if (!quoted.ok) throw new Error(quoted.message);
  return quoted.draft;
}
async function paid(address: string, coin: bigint, assets: Record<string, bigint> = {}): Promise<Paid> {
  const draft = await payment(address, coin, assets);
  payer.allowBroadcast = true;
  return pay(draft);
}
const signedHere = async () => ((await kept(payer))[0].commitments as { partialTxHex: string }[]).map((c) => c.partialTxHex);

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
  storage.letThrough = 0;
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

describe('rule 3: a person says what to pay now, and the channel pays the total', () => {
  it('each payment adds to what was given so far', async () => {
    const address = await opened();
    expect(await paid(address, COIN)).toEqual({ ok: true, published: true, note: null });
    const second = await payment(address, 2n * COIN);
    expect(second).toMatchObject({ add: money(2n * COIN), total: money(3n * COIN), gives: money(3n * COIN) });
    payer.allowBroadcast = true;
    expect(await pay(second)).toMatchObject({ ok: true, published: true });
    expect((await view(payer, address)).paid).toEqual(money(3n * COIN));
    expect((await view(receiver, address)).paid).toEqual(money(3n * COIN));
  });

  it('a second tap on the same payment pays nothing more', async () => {
    const address = await opened();
    const draft = await payment(address, COIN);
    payer.allowBroadcast = true;
    expect(await pay(draft)).toMatchObject({ ok: true });
    payer.allowBroadcast = true;
    expect(await pay(draft)).toMatchObject({ ok: false, changed: true });
    expect(await signedHere()).toHaveLength(1);
    expect((await view(receiver, address)).paid).toEqual(money(COIN));
  });

  it('nor do two taps at the same moment', async () => {
    const address = await opened();
    const draft = await payment(address, COIN);
    payer.allowBroadcast = true;
    const both = await Promise.all([pay(draft), pay(draft)]);
    expect(both.filter((done) => done.ok)).toHaveLength(1);
    expect(both.find((done) => !done.ok)).toMatchObject({ changed: true });
    expect(await signedHere()).toHaveLength(1);
    expect((await view(receiver, address)).paid).toEqual(money(COIN));
  });

  it('two payments drawn at once neither overwrite nor double each other', async () => {
    const address = await opened();
    const one = await payment(address, COIN);
    const two = await payment(address, 2n * COIN);
    payer.allowBroadcast = true;
    expect(await pay(two)).toMatchObject({ ok: true });
    payer.allowBroadcast = true;
    expect(await pay(one)).toMatchObject({ ok: false, changed: true });
    expect((await view(receiver, address)).paid).toEqual(money(2n * COIN));
    // Drawn again, it goes on top.
    expect(await paid(address, COIN)).toMatchObject({ ok: true });
    expect((await view(receiver, address)).paid).toEqual(money(3n * COIN));
  });

  it('says no to nothing, to more than the channel holds, and to the receiver', async () => {
    const address = await opened();
    expect(await quotePay(address, money(0n))).toMatchObject({ ok: false, message: expect.stringMatching(/amount/) });
    expect(await quotePay(address, money(11n * COIN))).toMatchObject({ ok: false, message: expect.stringMatching(/not enough/i) });
    await paid(address, COIN);
    await channelsOf(receiver);
    expect(await quotePay(address, money(COIN))).toMatchObject({ ok: false, message: expect.stringMatching(/pays into/) });
  });
});

describe('rule 1, payments: a signed payment is on the phone before it is published', () => {
  it('kept first, then given to the relay', async () => {
    const address = await opened();
    let atPost: Array<Record<string, unknown>> = [];
    relay.onPost = async () => {
      atPost = await kept(payer);
    };
    await paid(address, COIN);
    const there = atPost[0].commitments as { partialTxHex: string }[];
    expect(there).toHaveLength(1);
    expect(relay.posts[0].partialTxHex).toBe(there[0].partialTxHex);
  });

  it('and not given to it when it cannot be kept', async () => {
    const address = await opened();
    const draft = await payment(address, COIN);
    // The look at the chain is written; the payment is not.
    storage.failOn = 'channels:';
    storage.letThrough = 1;
    payer.allowBroadcast = true;
    expect(await pay(draft)).toMatchObject({ ok: false });
    expect(relay.posts).toEqual([]);
  });
});

describe('rule 2: a payment that was signed counts as given, whatever the relay answered', () => {
  it.each([
    ['says no', () => (relay.refuse = true), () => (relay.refuse = false)],
    ['does not answer', () => (relay.down = true), () => (relay.down = false)],
  ])('when the relay %s, nothing says sent, and trying again sends the same one', async (_, breakIt, mendIt) => {
    const address = await opened();
    breakIt();
    const done = await paid(address, COIN);
    expect(done).toMatchObject({ ok: true, published: false });
    expect(done.ok && done.note).toMatch(/kept on this phone/);
    expect(done.ok && done.note).not.toMatch(/\bsent\b/i);
    expect(relay.records.size).toBe(0);
    expect(await view(payer, address)).toMatchObject({ unpublished: true, paid: money(COIN) });
    // It counts: the next payment is drawn on top of it.
    expect((await payment(address, COIN)).total).toEqual(money(2n * COIN));
    expect(await publishAgain(address)).toMatchObject({ ok: false });

    mendIt();
    expect(await publishAgain(address)).toEqual({ ok: true });
    const [signed] = await signedHere();
    expect(relay.posts.map((post) => post.partialTxHex)).toEqual([signed, signed, signed]);
    expect((await view(payer, address)).unpublished).toBe(false);
    expect((await view(receiver, address)).paid).toEqual(money(COIN));
  });

  it('after a restart the same payment is still there to send', async () => {
    const address = await opened();
    relay.down = true;
    await paid(address, COIN);
    relay.down = false;
    vi.resetModules();
    (await import('../services/storage')).setStorageForTests(storage);
    const again = await import('./channels');
    as(payer);
    expect(await again.publishAgain(address)).toEqual({ ok: true });
    expect(relay.posts[1].partialTxHex).toBe(relay.posts[0].partialTxHex);
    expect(relay.records.get(address)).toMatchObject({ format: 2, senderPubkey: keyOf(payer), receiverPubkey: keyOf(receiver) });
  });
});

describe('rule 8, payments', () => {
  it('nothing is signed unless armed, and it is disarmed after', async () => {
    const address = await opened();
    const draft = await payment(address, COIN);
    expect(await pay(draft)).toMatchObject({ ok: false });
    expect(await signedHere()).toEqual([]);
    payer.allowBroadcast = true;
    expect(await pay(draft)).toMatchObject({ ok: true });
    expect(payer.allowBroadcast).toBe(false);
  });

  it('nor for another wallet than the one it was reviewed on', async () => {
    const address = await opened();
    const draft = await payment(address, COIN);
    as(receiver);
    receiver.allowBroadcast = true;
    expect(await pay(draft)).toMatchObject({ ok: false, changed: true });
    expect(await signedHere()).toEqual([]);
    expect(relay.posts).toEqual([]);
    expect(receiver.allowBroadcast).toBe(false);
  });
});

describe('rule 5: a payment never gives more than the person has seen', () => {
  it('one that would is not drawn, and the least that can be paid is said', async () => {
    const draft = await drawn();
    payer.allowBroadcast = true;
    await fund(draft);
    chain.mine();
    const more = await quoteFund(draft.address, money(5n * COIN));
    if (!more.ok) throw new Error(more.message);
    payer.allowBroadcast = true;
    await fund(more.draft);
    chain.mine();
    await channelsOf(payer);

    // A payment over both coins laid out as another program does: the second coin's own output
    // pays the receiver, so the payer's signature there gives that whole coin away.
    const script = hexToBytes(draft.script);
    const coins = chain.unspent(bytesToHex(p2shOutputScript(script))).sort((a, b) => Number(b.value - a.value));
    const tx = unsignedTx(coins, [
      { valueSats: 14n * COIN - 700_000n, scriptPubKey: p2shOutputScript(script) },
      { valueSats: COIN, scriptPubKey: hexToBytes(lockOf(receiver)) },
    ]);
    const key = payer.deriveKey(0).privateKey;
    const senderSigs = coins.map((_, i) => bytesToHex(signP2shInput(tx, i, script, key, SIGHASH_SINGLE_ANYONECANPAY)));
    const rows = await kept(payer);
    rows[0].commitments = [{ partialTxHex: serializeSignedTx(tx).rawHex, senderSigs }];
    await storage.set(`channels:${payer.activeWalletId()}:evrmore-mainnet`, rows);

    const quoted = await quotePay(draft.address, money(COIN));
    expect(quoted.ok).toBe(false);
    const least = (quoted as { least?: { coin: bigint } }).least!;
    expect(least.coin).toBeGreaterThan(3n * COIN);
    // Asked for that much, it is drawn as asked.
    const asked = await payment(draft.address, least.coin);
    expect(asked.gives.coin - asked.total.coin).toBeLessThanOrEqual(asked.fee + 546n);
    payer.allowBroadcast = true;
    expect(await pay(asked)).toMatchObject({ ok: true });
  });
});

describe('rule 4: paid is what the payment and the chain say', () => {
  it('a receiver with nothing but its key finds the channel at the relay, once money is on it', async () => {
    const address = await opened();
    await paid(address, COIN);
    expect(await kept(receiver)).toEqual([]);
    const [theirs] = await channelsOf(receiver);
    expect(theirs).toMatchObject({ address, role: 'receiver', from: 'relay', otherKey: keyOf(payer), needsCoin: 0n, paidConfirmed: true });
    expect(theirs.paid).toEqual(money(COIN));
    expect(theirs.holds).toEqual(money(10n * COIN));
  });

  it('not what is written beside the payment', async () => {
    const address = await opened();
    await paid(address, COIN);
    Object.assign(relay.records.get(address)!, { offeredAmounts: { EVR: 9e8 }, payAmountSats: 9e8, remainderSats: 0, fee: 0 });
    expect((await view(receiver, address)).paid).toEqual(money(COIN));
  });

  it('a payment the relay no longer has is still ours', async () => {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    relay.records.clear();
    expect((await view(receiver, address)).paid).toEqual(money(COIN));
    expect((await kept(receiver))[0].commitments).toHaveLength(1);
  });

  it('an older, smaller payment put back at the relay takes nothing away', async () => {
    const address = await opened();
    await paid(address, COIN);
    const older = { ...relay.records.get(address)! };
    await paid(address, 2n * COIN);
    await channelsOf(receiver);
    relay.records.set(address, older);
    expect((await view(receiver, address)).paid).toEqual(money(3n * COIN));
    // Asked for by the address too, when the list leaves it out.
    relay.records.set(address, { ...older, receiverPubkey: keyOf(payer) });
    expect((await view(receiver, address)).paid).toEqual(money(3n * COIN));
  });

  it('a payment the payer did not sign counts for nothing', async () => {
    const address = await opened();
    await paid(address, COIN);
    const record = relay.records.get(address)!;
    const [signature] = record.senderSigs as string[];
    // Another signature of the right form.
    record.senderSigs = [signature.slice(0, 20) + (signature[20] === '0' ? '1' : '0') + signature.slice(21)];
    const [theirs] = await channelsOf(receiver);
    expect(theirs).toMatchObject({ address, paid: money(0n) });
    expect((await kept(receiver))[0].commitments).toEqual([]);
  });

  it('says so while the money it spends is in no block', async () => {
    const draft = await drawn();
    payer.allowBroadcast = true;
    await fund(draft);
    await paid(draft.address, COIN);
    expect(await view(receiver, draft.address)).toMatchObject({ paid: money(COIN), paidConfirmed: false, takeBackFrom: null });
    chain.mine();
    expect(await view(receiver, draft.address)).toMatchObject({ paid: money(COIN), paidConfirmed: true });
  });

  it('a channel only the relay speaks of, with no money on the chain, is not taken up', async () => {
    const draft = await drawn();
    relay.records.set(draft.address, {
      p2shAddress: draft.address,
      senderPubkey: keyOf(payer),
      receiverPubkey: keyOf(receiver),
      partialTxHex: '00'.repeat(60),
      senderSigs: ['30'.repeat(70)],
    });
    expect(await channelsOf(receiver)).toEqual([]);
    expect(await kept(receiver)).toEqual([]);
  });
});

describe('rule 9: the relay down, or lying', () => {
  it('down: every channel is still there with what was paid, and it is said', async () => {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    relay.down = true;
    as(receiver);
    const loaded = await loadChannels();
    if (!loaded.ok) throw new Error(loaded.message);
    expect(loaded.relayNote).not.toBeNull();
    expect(loaded.channels).toHaveLength(1);
    expect(loaded.channels[0]).toMatchObject({ address, paid: money(COIN), fresh: true });
    as(payer);
    expect(await loadChannels()).toMatchObject({ ok: true, channels: [{ address, paid: money(COIN) }] });
  });

  it('an answer that is not one changes nothing', async () => {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    vi.stubGlobal('fetch', async () => new Response('{"channels": "none"}', { status: 200 }));
    as(receiver);
    const loaded = await loadChannels();
    expect(loaded).toMatchObject({ ok: true, channels: [{ address, paid: money(COIN) }] });
    expect(loaded.ok && loaded.relayNote).not.toBeNull();
  });
});

describe('an asset in a channel', () => {
  const whole = (who: LiveWalletService, amount: bigint) =>
    bytesToHex(buildTransferAssetScriptFromHash160(addressToHash160(who.deriveKey(0).address).hash, 'WHOLE', amount));

  it('is funded, paid and read in the steps its divisions allow, and not read at all while they are not known', async () => {
    chain.divisions.WHOLE = 0;
    chain.give(whole(payer, 10n * COIN), 0n);
    as(payer);
    expect(await quoteOpen(keyOf(receiver), 30, money(COIN, { WHOLE: COIN / 2n }))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/split/),
    });
    const address = await opened(30, money(COIN, { WHOLE: 6n * COIN }));
    expect((await view(payer, address)).holds).toEqual(money(COIN, { WHOLE: 6n * COIN }));
    expect(await quotePay(address, money(0n, { WHOLE: COIN / 2n }))).toMatchObject({ ok: false, message: expect.stringMatching(/split/) });
    expect(await paid(address, 0n, { WHOLE: 2n * COIN })).toMatchObject({ ok: true, published: true });

    // The receiver's server does not say how the asset divides: nothing is read as paid in it.
    chain.divisions.WHOLE = 99;
    expect((await view(receiver, address)).paid).toEqual(money(0n));
    chain.divisions.WHOLE = 0;
    expect((await view(receiver, address)).paid).toEqual(money(0n, { WHOLE: 2n * COIN }));
  });
});
