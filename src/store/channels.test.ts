// Payment channels as the wallet keeps and uses them (store/channels.ts), over the real wallet service
// and the real engine, with a chain (test/fakeChannelWorld.ts) and relays (test/fakeRelays.ts) in memory.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('./liveStore', () => ({ liveService: () => world.current }));
vi.mock('../services/nostr/relays', () => import('../test/fakeRelays'));

import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { EVRMORE_ISSUE, issueOutputs, type Issue } from '../services/chain/assetIssue';
import { buildTransferAssetScriptFromHash160 } from '../services/chain/assetScript';
import { channelScript, offered, passesAfterAsset, signCommitment, timeoutOfDays, type Commitment } from '../services/chain/channel';
import { EVRMORE_MAINNET } from '../services/chain/chainParams';
import { addressToHash160, scriptToElectrumScripthash } from '../services/chain/keys';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { LiveWalletService } from '../services/chain/liveWallet';
import { resetUnansweredCoinSendsForTests } from '../services/chain/unansweredSend';
import { SIGHASH_SINGLE_ANYONECANPAY, p2shAddress, p2shAssetScript, p2shOutputScript, signP2shInput, txFromHex, verifyP2shSignature } from '../services/chain/p2sh';
import { serializeSignedTx, unsignedTx } from '../services/chain/txBuilder';
import { parseTx } from '../services/chain/verifyUtxo';
import { setStorageForTests } from '../services/storage';
import { NostrError } from '../services/nostr/errors';
import { KIND } from '../services/nostr/kinds';
import { sealNote, type Note } from '../services/nostr/note';
import { putBackRecords } from '../services/chain/backupRecords';
import { fakeChain, lockOfKey, nameOf, ONE_PHRASE as PAYER_PHRASE, OTHER_PHRASE as RECEIVER_PHRASE, TestStorage, walletsOn, type FakeChain } from '../test/fakeChannelWorld';
import { flood as manyNotes, junkNote } from '../test/fakeGroups';
import { fakeRelays } from '../test/fakeRelays';
import { listingTwice } from '../test/listingTwice';
import { openNote } from '../test/openNote';
import { backDay, backWords, noMoreWords } from '../screens/live/channelWords';
import {
  claim,
  fund,
  hideChannel,
  keepChannel,
  keptChannelLists,
  loadChannels,
  loadStrangers,
  LOCK_DAYS,
  pay,
  publishAgain,
  quoteClaim,
  quoteFund,
  quoteOpen,
  quotePay,
  quoteTakeBack,
  takeBack,
  unclaimed,
  type ChannelView,
  type ClaimDraft,
  type FundDraft,
  type Paid,
  type PayDraft,
  type Row,
} from './channels';

const COIN = 100_000_000n;
const DAY = 86_400;
const money = (coin: bigint, assets: Record<string, bigint> = {}) => ({ coin, assets });

const storage = new TestStorage();
let chain: FakeChain;
let payer: LiveWalletService;
let receiver: LiveWalletService;

const walletOf = walletsOn(() => chain);
const keyOf = (who: LiveWalletService) => bytesToHex(who.deriveKey(0).publicKey);
const lockOf = (who: LiveWalletService, index = 0) => lockOfKey(who.deriveKey(index));
const as = (who: LiveWalletService) => (world.current = who);
/** What the phone keeps for `who`, as it lies in storage. */
async function kept(who: LiveWalletService): Promise<Array<Record<string, unknown>>> {
  return (await storage.get(nameOf(who))) ?? [];
}
/** The two looks the page takes, one after the other. */
async function looked(who: LiveWalletService, ask = true, most?: number) {
  as(who);
  const loaded = await loadChannels(ask);
  if (!loaded.ok) throw new Error(loaded.message);
  const others = await loadStrangers(ask, { tip: loaded.tip, most });
  if (!others.ok) throw new Error(others.message);
  return { own: loaded, others };
}
/** All its channels: the person's own, then those somebody opened to this wallet and it has not kept. */
async function channelsOf(who: LiveWalletService, ask = true): Promise<ChannelView[]> {
  const { own, others } = await looked(who, ask);
  return [...own.channels, ...others.channels];
}
/** The payer reviews a new channel to the receiver. */
async function drawn(days = 30, pay = money(10n * COIN)): Promise<FundDraft> {
  as(payer);
  const quoted = await quoteOpen(keyOf(receiver), days, pay);
  if (!quoted.ok) throw new Error(quoted.message);
  return quoted.draft;
}
/** A channel of 10 coins, open and in a block. What the relays were told of it is not counted after. */
async function opened(days = 30, pay = money(10n * COIN)): Promise<string> {
  const draft = await drawn(days, pay);
  payer.allowBroadcast = true;
  expect(await fund(draft)).toMatchObject({ ok: true });
  chain.mine();
  fakeRelays.calls = [];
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
/** Every note the relays were given, taken or not, in order. */
const given = (): Note[] => fakeRelays.calls.flatMap((call) => ('publish' in call ? call.publish : []));
/** What a note of the payer's says. */
const says = (note: Note) => JSON.parse(openNote(note, payer.deriveKey(0).privateKey)!) as { script: string; partialTxHex: string; senderSigs: string[] };
/** The one note the relays hold. */
function held(): Note {
  const notes = fakeRelays.notes();
  expect(notes).toHaveLength(1);
  return notes[0];
}
/** A note saying `content` of the channel at `address`, from the payer to the receiver. */
const written = (address: string, content: object, at?: number): Note =>
  sealNote({ kind: KIND.CHANNEL_PAYMENT, name: address, to: keyOf(receiver), content: JSON.stringify(content), at }, payer.deriveKey(0).privateKey);
/** What is written to the relays from now on is answered once the function returned is called. */
function heldUp(): () => void {
  let release = () => {};
  fakeRelays.holdWrites = new Promise<void>((done) => (release = done));
  return release;
}
const HOUR = 3600;
/** The phone's clock is set, and runs on from there no more. */
const phoneClock = (seconds: number) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(seconds * 1000);
};
/** The app closed and opened again: everything but storage and the relays is new. */
async function restarted(): Promise<typeof import('./channels')> {
  vi.resetModules();
  (await import('../services/storage')).setStorageForTests(storage);
  return import('./channels');
}
const wipe = async (who: LiveWalletService) => storage.remove(nameOf(who));
/** Somebody else who pays `to`, a channel key: their channel, and the notes they write of it. */
function otherPayer(name: string, to: string) {
  const secret = sha256(new TextEncoder().encode(name));
  const key = bytesToHex(secp256k1.getPublicKey(secret, true));
  const script = channelScript({ senderPubkey: hexToBytes(key), receiverPubkey: hexToBytes(to), timeout: timeoutOfDays(30) });
  const address = p2shAddress(script, EVRMORE_MAINNET);
  const content = JSON.stringify({ v: 1, blockchain: 'evrmore_mainnet', script: bytesToHex(script) });
  return {
    key,
    address,
    script,
    /** The note that says the channel is there. */
    says: (at: number) => sealNote({ kind: KIND.CHANNEL_PAYMENT, name: address, to, content, at }, secret),
  };
}
/** As many other notes of `from` to `to` as a relay gives at once, a second apart from `at` on. */
const crowd = (from: string, to: string, at: number, names = (i: number) => [`note ${i}`]) =>
  Array.from({ length: 500 }, (_, i) => junkNote(from, to, names(i), at + i, KIND.CHANNEL_PAYMENT));
/** The name a relay keeps a note by. */
const underName = (note: Note) => note.tags.find(([tag]) => tag === 'd')![1];
const signedHere = async () => ((await kept(payer))[0].commitments as { partialTxHex: string }[]).map((c) => c.partialTxHex);

beforeAll(async () => {
  setStorageForTests(storage);
  payer = await walletOf(PAYER_PHRASE);
  receiver = await walletOf(RECEIVER_PHRASE);
}, 60_000);

beforeEach(async () => {
  resetUnansweredCoinSendsForTests();
  chain = fakeChain();
  fakeRelays.reset();
  storage.failOn = null;
  storage.letThrough = 0;
  storage.room = Infinity;
  for (const key of await storage.keys()) if (key.startsWith('channels:')) await storage.remove(key);
  payer.allowBroadcast = false;
  receiver.allowBroadcast = false;
  chain.give(lockOf(payer), 50n * COIN);
  as(payer);
});

afterEach(() => vi.useRealTimers());

describe('opening a channel', () => {
  it('is reviewed first: where the money goes, how much, and the fee', async () => {
    const draft = await drawn();
    expect(draft.pay).toEqual(money(10n * COIN));
    expect(draft.fee).toBeGreaterThan(0n);
    expect(draft.key).toBe(keyOf(payer));
    // Who is paid and for how long, read back from the script that is signed for.
    expect(draft.receiverKey).toBe(keyOf(receiver));
    expect(draft.lock).toEqual({ seconds: Math.ceil((30 * DAY) / 512) * 512 });
    // Nothing is kept, and nothing sent, for a review.
    expect(await kept(payer)).toEqual([]);
    expect(chain.sent).toEqual([]);
  });

  it('puts the money on the address of the script, for both sides to see', async () => {
    const address = await opened();
    const [mine] = await channelsOf(payer);
    expect(mine).toMatchObject({ address, role: 'payer', hidden: false, otherKey: keyOf(receiver), fresh: true });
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
    // The form says both under the field: this is for whatever comes past it.
    for (const key of ['02' + '00'.repeat(32), 'not a key', keyOf(payer)]) expect(await bad(key, 30, COIN)).toBe('That key cannot be paid. Ask the other person for theirs, not your own.');
    expect(await bad(keyOf(receiver), 400, COIN)).toMatch(/388 days/);
    // The limits a form shows are the ones the script takes.
    for (const days of [LOCK_DAYS.least - 1, LOCK_DAYS.most + 1]) expect(await bad(keyOf(receiver), days, COIN)).toMatch(/1 to 388 days/);
    for (const days of [LOCK_DAYS.least, LOCK_DAYS.usual, LOCK_DAYS.most]) expect((await quoteOpen(keyOf(receiver), days, money(COIN))).ok).toBe(true);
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

  it('takes more money from the payer alone: what the one who is paid put in would be the payer\'s to take back', async () => {
    const address = await opened();
    await paid(address, COIN);
    chain.give(lockOf(receiver), 5n * COIN);
    await channelsOf(receiver);
    expect(await kept(receiver)).toHaveLength(1);
    const sent = chain.sent.length;
    expect(await quoteFund(address, money(COIN))).toEqual({ ok: false, message: 'Only the one who pays into this channel can do that.' });
    expect(chain.sent).toHaveLength(sent);
    as(payer);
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

describe('the name the channels are kept under', () => {
  const namesKept = async () => (await storage.keys()).filter((key) => key.startsWith('channels:'));

  it('is the chain and the first public key of the wallet, the one the shared wallets are kept under', async () => {
    await opened();
    expect(await namesKept()).toEqual([`channels:evrmore-mainnet:${keyOf(payer)}`]);
    expect(bytesToHex((await payer.channelAccess()).keys[0].publicKey)).toBe(keyOf(payer));
  });

  it('so the same words brought in again, as a new wallet, find the same channels and what was paid', async () => {
    const address = await opened();
    await paid(address, COIN);
    const again = new LiveWalletService(chain.client, { broadcastPollDelaysMs: [] });
    await again.import(PAYER_PHRASE, 'pw');
    expect(again.activeWalletId()).not.toBe(payer.activeWalletId());
    // From the phone alone: nothing is asked of the chain or the relays.
    fakeRelays.down = true;
    const [found] = await channelsOf(again, false);
    expect(found).toMatchObject({ address, role: 'payer', holds: money(10n * COIN), paid: money(COIN) });
    expect(await namesKept()).toHaveLength(1);

    // And what was reviewed in the one is the other's too: a draft is tied to the key, not to the entry.
    as(payer);
    const quoted = await quoteFund(address, money(COIN));
    if (!quoted.ok) throw new Error(quoted.message);
    as(again);
    again.allowBroadcast = true;
    expect(await fund(quoted.draft)).toMatchObject({ ok: true });
    as(payer);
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

  it('comes back when the relays bring a payment the phone did not have, and not for one it had', async () => {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    expect(await hideChannel(address, true)).toEqual({ ok: true });
    expect((await channelsOf(receiver))[0]).toMatchObject({ address, hidden: true, paid: money(COIN) });

    await paid(address, COIN);
    expect((await channelsOf(receiver))[0]).toMatchObject({ address, hidden: false, paid: money(2n * COIN) });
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

  describe('more than there is is said with how much was asked and how much there is', () => {
    /** What was short, of a quote that was refused for it. */
    const short = async (asked: ReturnType<typeof quotePay> | ReturnType<typeof quoteOpen>) => {
      const quoted = await asked;
      if (quoted.ok) throw new Error('there was enough');
      expect(quoted.message).toBe('There is not enough for that.');
      return quoted.short;
    };

    it('to open a channel and to add to one: all the coin of the wallet, and the fee', async () => {
      const open = await short(quoteOpen(keyOf(receiver), 30, money(60n * COIN)));
      expect(open).toEqual({ needs: 60n * COIN, fee: expect.any(BigInt), have: 50n * COIN });
      // Its one coin less that fee is the most that goes in.
      expect((await quoteOpen(keyOf(receiver), 30, money(50n * COIN - open!.fee!))).ok).toBe(true);
      expect((await short(quoteOpen(keyOf(receiver), 30, money(50n * COIN - open!.fee! + 1n))))?.have).toBe(50n * COIN);
      const address = await opened();
      const left = sumOf(chain.unspent(lockOf(payer)));
      as(payer);
      expect(await short(quoteFund(address, money(60n * COIN)))).toMatchObject({ needs: 60n * COIN, have: left });
    });

    it('with no coin at all, and for an asset alone, with the fee it takes: that much is enough, and one less is not', async () => {
      chain.unspent(lockOf(payer)).forEach((coin) => (coin.spent = true));
      const coin = await short(quoteOpen(keyOf(receiver), 30, money(5n * COIN)));
      expect(coin).toEqual({ needs: 5n * COIN, fee: expect.any(BigInt), have: 0n });
      chain.give(bytesToHex(buildTransferAssetScriptFromHash160(addressToHash160(payer.deriveKey(0).address).hash, 'SATORI', 5n * COIN)), 0n);
      const asset = await short(quoteOpen(keyOf(receiver), 30, money(0n, { SATORI: COIN })));
      expect(asset).toEqual({ needs: 0n, fee: expect.any(BigInt), have: 0n });
      for (const [asked, { needs, fee }] of [[money(5n * COIN), coin!], [money(0n, { SATORI: COIN }), asset!]] as const) {
        for (const less of [1n, 0n]) {
          const own = chain.give(lockOf(payer), needs + fee! - less);
          expect((await quoteOpen(keyOf(receiver), 30, asked)).ok).toBe(less === 0n);
          own.spent = true;
        }
      }
    });

    it('of an asset, by its name', async () => {
      const { hash } = addressToHash160(payer.deriveKey(0).address);
      chain.give(bytesToHex(buildTransferAssetScriptFromHash160(hash, 'SATORI', 5n * COIN)), 0n);
      expect(await short(quoteOpen(keyOf(receiver), 30, money(COIN, { SATORI: 6n * COIN })))).toEqual({ asset: 'SATORI', needs: 6n * COIN, have: 5n * COIN });
    });

    it('to pay: what this payment asks beside what is left to pay, as the page shows it, whatever was paid before', async () => {
      const address = await opened();
      as(payer);
      expect(await short(quotePay(address, money(11n * COIN)))).toEqual({ needs: 11n * COIN, have: 10n * COIN });
      // All of it: the fee of the claim is what is wanted.
      const all = await short(quotePay(address, money(10n * COIN)));
      expect(all).toEqual({ needs: 10n * COIN, fee: expect.any(BigInt), have: 10n * COIN });
      expect((await quotePay(address, money(10n * COIN - all!.fee!))).ok).toBe(true);
      await paid(address, 3n * COIN);
      const { left } = await view(payer, address);
      expect(await short(quotePay(address, money(8n * COIN)))).toEqual({ needs: 8n * COIN, have: left.coin });
      expect(await short(quotePay(address, money(COIN, { SATORI: 2n })))).toEqual({ asset: 'SATORI', needs: 2n, have: 0n });
      // Never less asked for than there is.
      for (const over of [1n, 100n, 10_000n, 400_000n, 1_000_000n]) {
        const said = await quotePay(address, money(left.coin + over));
        if (!said.ok && said.short) expect(said.short.needs + (said.short.fee ?? 0n)).toBeGreaterThan(said.short.have);
      }
      // More coins in the channel make a larger claim: of its fee only what is not held back already is said.
      chain.give(bytesToHex(p2shOutputScript(hexToBytes((await kept(payer))[0].script as string))), 5n * COIN);
      chain.mine();
      const two = await view(payer, address);
      const grown = await short(quotePay(address, money(two.left.coin)));
      expect((await quotePay(address, money(two.left.coin - grown!.fee!))).ok).toBe(true);
      expect((await quotePay(address, money(two.left.coin - grown!.fee! + 1n))).ok).toBe(false);
    });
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
  it('kept first, with the time of its note, then given to the relays', async () => {
    const address = await opened();
    const release = heldUp();
    const paying = paid(address, COIN);
    await vi.waitFor(() => expect(given()).toHaveLength(1));
    const [there] = await kept(payer);
    release();
    await paying;
    expect(there.commitments).toHaveLength(1);
    expect(says(given()[0]).partialTxHex).toBe((there.commitments as { partialTxHex: string }[])[0].partialTxHex);
    expect(given()[0].created_at).toBe(there.lastNote);
  });

  it('and not given to them when it, or the time of its note, cannot be kept', async () => {
    const address = await opened();
    const draft = await payment(address, COIN);
    // The look at the chain is written; the payment is not.
    storage.failOn = 'channels:';
    storage.letThrough = 1;
    payer.allowBroadcast = true;
    expect(await pay(draft)).toMatchObject({ ok: false });
    storage.letThrough = 2;
    payer.allowBroadcast = true;
    const done = await pay(draft);
    expect(done).toMatchObject({ ok: true, published: false, note: expect.stringMatching(/kept on this phone, but it could not be sent/) });
    expect(given()).toEqual([]);
  });
});

describe('rule 2: a payment that was signed counts as given, whatever the relays answered', () => {
  it.each([
    ['say no', () => (fakeRelays.refusing = true), () => (fakeRelays.refusing = false)],
    ['do not answer', () => (fakeRelays.down = true), () => (fakeRelays.down = false)],
  ])('when the relays %s, nothing says sent, and trying again sends the same one', async (_, breakIt, mendIt) => {
    const address = await opened();
    breakIt();
    const done = await paid(address, COIN);
    expect(done).toMatchObject({ ok: true, published: false });
    expect(done.ok && done.note).toMatch(/kept on this phone/);
    expect(done.ok && done.note).not.toMatch(/\bsent\b/i);
    // They hold the script, from when the channel was opened.
    expect(says(held())).not.toHaveProperty('partialTxHex');
    expect(await view(payer, address)).toMatchObject({ unpublished: true, paid: money(COIN) });
    // It counts: the next payment is drawn on top of it.
    expect((await payment(address, COIN)).total).toEqual(money(2n * COIN));
    expect(await publishAgain(address)).toMatchObject({ ok: false });

    mendIt();
    expect(await publishAgain(address)).toEqual({ ok: true });
    const [signed] = await signedHere();
    expect(given().length).toBeGreaterThanOrEqual(3);
    expect(new Set(given().map((note) => says(note).partialTxHex))).toEqual(new Set([signed]));
    expect((await view(payer, address)).unpublished).toBe(false);
    expect((await view(receiver, address)).paid).toEqual(money(COIN));
  });

  it('after a restart the same payment is still there to send', async () => {
    const address = await opened();
    fakeRelays.down = true;
    await paid(address, COIN);
    fakeRelays.down = false;
    const again = await restarted();
    expect(await again.publishAgain(address)).toEqual({ ok: true });
    expect(says(held())).toEqual(says(given()[0]));
  });
});

describe('MONEY: a new payment takes the place of the earlier ones on exactly the same coins, and of no other', () => {
  const payments = async () => (await kept(payer))[0].commitments as Commitment[];
  const channelLock = async () => bytesToHex(p2shOutputScript(hexToBytes((await kept(payer))[0].script as string)));
  async function added(address: string, coin: bigint) {
    const quoted = await quoteFund(address, money(coin));
    if (!quoted.ok) throw new Error(quoted.message);
    payer.allowBroadcast = true;
    expect(await fund(quoted.draft)).toMatchObject({ ok: true });
  }

  it('one made before more money was put in stays, and is the best and what the relays are told when that money vanishes', async () => {
    const address = await opened();
    await paid(address, COIN);
    const [first] = await payments();
    await added(address, 5n * COIN);
    await paid(address, 2n * COIN);
    await paid(address, COIN);
    const both = await payments();
    expect(both.map((c) => parseTx(c.partialTxHex).inputs.length)).toEqual([2, 1]);
    expect(both[1]).toEqual(first);
    expect(says(held()).partialTxHex).toBe(both[0].partialTxHex);

    // The money put in later was in no block, and its transaction is gone.
    chain.unspent(await channelLock()).find((coin) => coin.height === 0)!.spent = true;
    expect(await view(payer, address)).toMatchObject({ holds: money(10n * COIN), paid: money(COIN), unpublished: false });
    expect(says(held())).toMatchObject(first);
    expect(await view(receiver, address)).toMatchObject({ paid: money(COIN), canClaim: true });
  });

  it('one made on other coins stays: when the claim of it vanishes, its own coin is there again and it can be claimed again', async () => {
    const address = await opened();
    await paid(address, COIN);
    const [first] = await payments();
    const [opening] = chain.unspent(await channelLock());
    await channelsOf(receiver);
    const quoted = await quoteClaim(address);
    if (!quoted.ok) throw new Error(quoted.message);
    receiver.allowBroadcast = true;
    expect(await claim(quoted.draft)).toMatchObject({ ok: true });
    // What the claim gave back to the channel, one coin as before.
    await paid(address, 2n * COIN);
    expect((await payments()).map((c) => parseTx(c.partialTxHex).inputs.length)).toEqual([1, 1]);
    expect((await payments())[1]).toEqual(first);

    for (const coin of chain.unspent(await channelLock())) coin.spent = true;
    opening.spent = false;
    expect(await view(payer, address)).toMatchObject({ holds: money(10n * COIN), paid: money(COIN), unpublished: false });
    expect(says(held())).toMatchObject(first);
    expect((await payment(address, COIN)).total).toEqual(money(2n * COIN));
  });

  it('of three on the same coins the last is kept, and the next gives no coin for less than with all three', async () => {
    const address = await opened();
    await added(address, 5n * COIN);
    chain.mine();
    const all: Commitment[] = [];
    for (const coin of [2n, 9n, 1n]) {
      await paid(address, coin * COIN);
      all.unshift((await payments())[0]);
    }
    expect(await payments()).toEqual([all[0]]);

    const script = hexToBytes((await kept(payer))[0].script as string);
    const coins = chain.unspent(await channelLock()).map((c) => ({ txid: c.txid, vout: c.vout, valueSats: c.value, height: c.height }));
    expect(coins).toHaveLength(2);
    const channel = { script, net: EVRMORE_MAINNET };
    for (const coin of coins) {
      const bound = offered(channel, all, [coin]);
      expect(bound.coin).toBeGreaterThan(0n);
      expect(offered(channel, await payments(), [coin])).toEqual(bound);
    }
    expect((await payment(address, COIN)).total).toEqual(money(13n * COIN));
    expect((await view(receiver, address)).paid).toEqual(money(12n * COIN));
  });

  it('one laid out another way, brought by a relay, is taken the place of too, and no coin is given for less than it gave', async () => {
    const address = await opened();
    await added(address, 5n * COIN);
    chain.mine();
    await view(payer, address);
    // Another program with the same words: all of the coin that a payment of ours takes from last, and little of the other.
    const script = hexToBytes((await kept(payer))[0].script as string);
    const coins = chain.unspent(await channelLock()).sort((a, b) => (a.txid < b.txid ? -1 : 1));
    const [little, all] = coins;
    const tx = unsignedTx(coins, [
      { valueSats: little.value - 1_000_000n, scriptPubKey: p2shOutputScript(script) },
      { valueSats: all.value, scriptPubKey: hexToBytes(lockOf(receiver)) },
    ]);
    const key = payer.deriveKey(0).privateKey;
    const theirs = {
      partialTxHex: serializeSignedTx(tx).rawHex,
      senderSigs: coins.map((_, i) => bytesToHex(signP2shInput(tx, i, script, key, SIGHASH_SINGLE_ANYONECANPAY))),
    };
    fakeRelays.given([written(address, { v: 1, blockchain: 'evrmore_mainnet', script: bytesToHex(script), ...theirs })]);
    const seen = await view(payer, address);
    expect(seen.paid.coin).toBeGreaterThanOrEqual(all.value);
    expect(await payments()).toEqual([theirs]);

    expect(await paid(address, COIN)).toMatchObject({ ok: true, published: true });
    expect(await payments()).toHaveLength(1);
    expect(await payments()).not.toEqual([theirs]);
    const gives = async (by: Commitment[]) =>
      coins.map((c) => offered({ script, net: EVRMORE_MAINNET }, by, [{ txid: c.txid, vout: c.vout, valueSats: c.value }]).coin);
    expect(await gives([theirs])).toEqual([1_000_000n, all.value]);
    const [first, last] = await gives(await payments());
    expect(first).toBeGreaterThan(1_000_000n);
    expect(last).toBe(all.value);
    expect((await view(receiver, address)).paid.coin).toBe(seen.paid.coin + COIN);
  });

  it('earlier ones that slow relays bring back change nothing, and are gone with the next payment', async () => {
    const address = await opened();
    const notes: Note[] = [];
    for (let i = 0; i < 3; i++) {
      await paid(address, COIN);
      notes.push(held());
    }
    const [newest] = await payments();
    for (const older of [notes[0], notes[1], notes[0], notes[1]]) {
      fakeRelays.behind = [older];
      expect(await view(payer, address)).toMatchObject({ paid: money(3n * COIN), unpublished: false });
      expect((await payments())[0]).toEqual(newest);
    }
    expect(await payments()).toHaveLength(3);
    fakeRelays.behind = [notes[1]];
    expect(await paid(address, COIN)).toMatchObject({ ok: true, published: true });
    expect(await payments()).toHaveLength(1);
    expect((await view(payer, address)).paid).toEqual(money(4n * COIN));
    expect((await view(receiver, address)).paid).toEqual(money(4n * COIN));
  });
});

describe('MONEY: a backup put back on a phone that has a payment under broken signatures', () => {
  it('its signed one counts: the channel shows it, and the next payment adds to it', async () => {
    const address = await opened();
    await paid(address, 5n * COIN);
    const file = structuredClone(await kept(payer));
    const [signed] = file[0].commitments as Commitment[];
    // The phone has nothing else of it: the relays lost its note.
    fakeRelays.lose(held());
    await storage.set(nameOf(payer), [{ ...file[0], commitments: [{ ...signed, senderSigs: signed.senderSigs.map(() => '') }] }]);
    await putBackRecords(storage, { [nameOf(payer)]: file });
    expect((await channelsOf(payer, false))[0].paid).toEqual(money(5n * COIN));
    expect((await payment(address, COIN)).total).toEqual(money(6n * COIN));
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
    expect(given()).toEqual([]);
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
    await storage.set(nameOf(payer), rows);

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
  it('a receiver with nothing but its key finds the channel at the relays, once money is on it', async () => {
    const address = await opened();
    await paid(address, COIN);
    expect(await kept(receiver)).toEqual([]);
    const [theirs] = await channelsOf(receiver);
    expect(theirs).toMatchObject({ address, role: 'receiver', otherKey: keyOf(payer), paidConfirmed: true });
    expect(theirs.paid).toEqual(money(COIN));
    expect(theirs.holds).toEqual(money(10n * COIN));
  });

  it('and what is left is what the channel holds less all the payment lets the receiver take, its fee too', async () => {
    const address = await opened();
    expect((await view(payer, address)).left).toEqual(money(10n * COIN));
    const draft = await payment(address, 3n * COIN);
    payer.allowBroadcast = true;
    await pay(draft);
    as(payer);
    const more = await quoteFund(address, money(5n * COIN));
    if (!more.ok) throw new Error(more.message);
    payer.allowBroadcast = true;
    await fund(more.draft);
    for (const who of [payer, receiver]) {
      const { holds, left } = await view(who, address);
      expect(holds).toEqual(money(15n * COIN));
      expect(left).toEqual(money(12n * COIN - draft.fee));
    }
    expect(draft.fee).toBeGreaterThan(0n);
  });

  it('a payment the relays no longer have is still ours', async () => {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    fakeRelays.lose(held());
    expect((await view(receiver, address)).paid).toEqual(money(COIN));
    expect((await kept(receiver))[0].commitments).toHaveLength(1);
  });

  it('a payment the payer did not sign counts for nothing', async () => {
    const address = await opened();
    await paid(address, COIN);
    const { senderSigs, ...rest } = says(held());
    const [signature] = senderSigs;
    // Another signature of the right form.
    const other = signature.slice(0, 20) + (signature[20] === '0' ? '1' : '0') + signature.slice(21);
    fakeRelays.lose(held());
    fakeRelays.behind = [written(address, { ...rest, senderSigs: [other] })];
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

  it('a channel only the relays speak of, with no money on the chain, is not taken up', async () => {
    const { address, script } = await drawn();
    fakeRelays.behind = [written(address, { v: 1, blockchain: 'evrmore_mainnet', script, partialTxHex: '00'.repeat(60), senderSigs: ['30'.repeat(70)] })];
    expect(await channelsOf(receiver)).toEqual([]);
    expect(await kept(receiver)).toEqual([]);
  });
});

describe('whose channel it is', () => {
  it('a script with neither of the two keys this wallet\'s is no channel of it, money on it or not', async () => {
    const third = secp256k1.getPublicKey(sha256(new TextEncoder().encode('a key of no wallet in this test')), true);
    const script = channelScript({ senderPubkey: third, receiverPubkey: hexToBytes(keyOf(receiver)), timeout: timeoutOfDays(30) });
    await storage.set(nameOf(payer), [
      { script: bytesToHex(script), hidden: false, createdAt: new Date(0).toISOString(), commitments: [], coins: [] },
    ]);
    chain.give(bytesToHex(p2shOutputScript(script)), 5n * COIN);
    expect(await channelsOf(payer)).toEqual([]);
    const address = p2shAddress(script, EVRMORE_MAINNET);
    for (const quoted of [await quotePay(address, money(COIN)), await quoteFund(address, money(COIN)), await quoteClaim(address), await quoteTakeBack(address)]) {
      expect(quoted).toEqual({ ok: false, message: 'This wallet has no such channel.' });
    }
    // It is the one's whose key is in it.
    expect(await channelsOf(receiver, false)).toEqual([]);
    await storage.set(nameOf(receiver), await kept(payer));
    expect((await channelsOf(receiver))[0]).toMatchObject({ address, role: 'receiver', holds: money(5n * COIN) });
    as(payer);
  });
});

describe('rule 9: the relays down', () => {
  it('every channel is still there with what was paid, and it is said', async () => {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    fakeRelays.down = true;
    const { own, others } = await looked(receiver);
    for (const answer of [own, others]) expect(answer.relayNote).toMatch(/^The phone could not check for new payments/);
    expect(own.channels).toEqual([]);
    expect(others.channels).toMatchObject([{ address, paid: money(COIN), fresh: true }]);
    as(payer);
    expect(await loadChannels()).toMatchObject({ ok: true, channels: [{ address, paid: money(COIN) }] });
  });

  it('one of them silent and another answering puts no word on the list: one that is gone for good would keep it there', async () => {
    await paid(await opened(), COIN);
    fakeRelays.silent = true;
    expect(await looked(receiver)).toMatchObject({ own: { relayNote: null }, others: { relayNote: null } });
  });
});

describe('MONEY: an older payment never takes the place of a newer one, whatever the relays give and when', () => {
  /** Paid 1, then 2 more, and the note of each. */
  async function paidTwice() {
    const address = await opened();
    await paid(address, COIN);
    const older = held();
    await paid(address, 2n * COIN);
    return { address, older, newer: held() };
  }

  it('they give only the older, once the newer was seen', async () => {
    const { address, older, newer } = await paidTwice();
    expect((await view(receiver, address)).paid).toEqual(money(3n * COIN));
    fakeRelays.lose(newer);
    fakeRelays.behind = [older];
    expect((await view(receiver, address)).paid).toEqual(money(3n * COIN));
    expect(await claimDrawn(address)).toMatchObject({ paid: money(3n * COIN) });
  });

  it('the older comes first, the newer after it, then the older again', async () => {
    const { address, older, newer } = await paidTwice();
    fakeRelays.lose(newer);
    fakeRelays.behind = [older];
    expect((await view(receiver, address)).paid).toEqual(money(COIN));
    for (const behind of [[newer], [older]]) {
      fakeRelays.behind = behind;
      expect((await view(receiver, address)).paid).toEqual(money(3n * COIN));
    }
  });

  it('they give both at once, the older dated before the newer or after it', async () => {
    const { address, older, newer } = await paidTwice();
    for (const at of [older.created_at, newer.created_at + HOUR]) {
      await wipe(receiver);
      fakeRelays.behind = [written(address, says(older), at)];
      expect((await view(receiver, address)).paid).toEqual(money(3n * COIN));
      expect((await kept(receiver))[0].commitments).toHaveLength(1);
    }
  });

  it('the payer, given back only an older one of its own, pays on from the newer', async () => {
    const { address, older, newer } = await paidTwice();
    fakeRelays.lose(newer);
    fakeRelays.behind = [older];
    for (const knowsOlder of [true, false]) {
      const rows = await kept(payer);
      rows[0].commitments = (rows[0].commitments as { partialTxHex: string }[]).filter((c) => knowsOlder || c.partialTxHex !== says(older).partialTxHex);
      await storage.set(nameOf(payer), rows);
      expect((await view(payer, address)).paid).toEqual(money(3n * COIN));
      expect((await payment(address, COIN)).total).toEqual(money(4n * COIN));
      expect(await signedHere()).toHaveLength(2);
    }
  });
});

describe('MONEY: each note is dated after the one before, so that no clock hides a payment', () => {
  const NOW = 1_800_000_000;
  // The channels are opened the day before, whatever day it is.
  beforeEach(() => phoneClock(NOW - DAY));
  const dates = () => given().map((note) => note.created_at);

  it('the clock set back an hour between two payments', async () => {
    const address = await opened();
    phoneClock(NOW);
    await paid(address, COIN);
    phoneClock(NOW - HOUR);
    expect(await paid(address, 2n * COIN)).toMatchObject({ published: true });
    expect(dates()).toEqual([NOW, NOW + 1]);
    // One who never looked before finds the newer.
    expect((await view(receiver, address)).paid).toEqual(money(3n * COIN));
  });

  it('and through a restart', async () => {
    const address = await opened();
    phoneClock(NOW);
    await paid(address, COIN);
    phoneClock(NOW - HOUR);
    const again = await restarted();
    const quoted = await again.quotePay(address, money(2n * COIN));
    if (!quoted.ok) throw new Error(quoted.message);
    payer.allowBroadcast = true;
    expect(await again.pay(quoted.draft)).toMatchObject({ published: true });
    expect(dates()).toEqual([NOW, NOW + 1]);
    expect((await view(receiver, address)).paid).toEqual(money(3n * COIN));
  });

  it('and on a phone that knows of its payment from the relays alone', async () => {
    const address = await opened();
    phoneClock(NOW);
    await paid(address, COIN);
    await wipe(payer);
    phoneClock(NOW - HOUR);
    await channelsOf(payer);
    expect(await paid(address, 2n * COIN)).toMatchObject({ published: true });
    expect(dates()).toEqual([NOW, NOW + 1]);
    expect((await view(receiver, address)).paid).toEqual(money(3n * COIN));
  });

  it('one sent again after a lost answer is dated after its first try, which may have landed', async () => {
    const address = await opened();
    phoneClock(NOW);
    fakeRelays.down = true;
    await paid(address, COIN);
    fakeRelays.down = false;
    phoneClock(NOW - HOUR);
    expect(await publishAgain(address)).toEqual({ ok: true });
    expect(dates()).toEqual([NOW, NOW + 1]);
  });

  it.each(['first', 'last'])('two sends at once, the older payment\'s landing %s: the newer payment stands, and is dated later', async (order) => {
    const address = await opened();
    phoneClock(NOW);
    fakeRelays.down = true;
    await paid(address, COIN);
    fakeRelays.down = false;
    const older = heldUp();
    const again = publishAgain(address);
    await vi.waitFor(() => expect(given()).toHaveLength(2));
    const draft = await payment(address, 2n * COIN);
    const newer = heldUp();
    payer.allowBroadcast = true;
    const paying = pay(draft);
    await vi.waitFor(() => expect(given()).toHaveLength(3));
    if (order === 'first') {
      older();
      expect(await again).toEqual({ ok: true });
      newer();
      expect(await paying).toMatchObject({ published: true });
    } else {
      newer();
      expect(await paying).toMatchObject({ published: true });
      older();
      // Refused, as a newer one is there: nothing waits, so nothing is told as not sent.
      expect(await again).toEqual({ ok: true });
    }
    // The one refused gave back no date that another had been given.
    expect((await kept(payer))[0].lastNote).toBe(NOW + 2);
    expect(dates()).toEqual([NOW, NOW + 1, NOW + 2]);
    expect(says(held()).partialTxHex).toBe((await signedHere())[0]);
    expect((await view(payer, address)).unpublished).toBe(false);
    expect((await view(receiver, address)).paid).toEqual(money(3n * COIN));
  });

  it('a refusal gives the date back: a phone once a year ahead pays on when its clock is right', async () => {
    const address = await opened();
    phoneClock(NOW);
    await paid(address, COIN);
    phoneClock(NOW + 365 * DAY);
    fakeRelays.refusing = true;
    expect(await paid(address, COIN)).toMatchObject({ published: false });
    fakeRelays.refusing = false;
    phoneClock(NOW + HOUR);
    expect(await publishAgain(address)).toEqual({ ok: true });
    expect(dates()).toEqual([NOW, NOW + 365 * DAY, NOW + 1]);
  });

  it('a new payment takes the time of the phone, and one told again only the second after the last', async () => {
    const address = await opened();
    phoneClock(NOW);
    await paid(address, COIN);
    phoneClock(NOW + HOUR);
    await publishAgain(address);
    fakeRelays.lose(held());
    await view(payer, address);
    expect(dates()).toEqual([NOW, NOW + 1, NOW + 2]);
    await paid(address, COIN);
    expect(dates().slice(3)).toEqual([NOW + HOUR]);
  });

  it('where nothing was ever told, one told again takes the time of the phone too', async () => {
    fakeRelays.refusing = true;
    const address = await opened();
    await paid(address, COIN);
    expect((await kept(payer))[0].lastNote).toBeUndefined();
    fakeRelays.refusing = false;
    fakeRelays.calls = [];
    phoneClock(NOW);
    expect(await publishAgain(address)).toEqual({ ok: true });
    expect(dates()).toEqual([NOW]);
  });
});

describe('MONEY: what the relays hold of a channel I pay into is my best payment, and with none its script', () => {
  const tellsOf = () => given().map((note) => says(note).partialTxHex);
  /** The payer's phone, and what it keeps, put back later as another phone with the same words. */
  const phone = async () => structuredClone(await kept(payer));
  const nowOn = (rows: Array<Record<string, unknown>>) => storage.set(nameOf(payer), structuredClone(rows));
  /** What one who never looked before finds. */
  async function fresh(who: LiveWalletService, address: string) {
    await wipe(who);
    return view(who, address);
  }
  /** All of it goes to the receiver, who claims what was paid. */
  async function claimed(address: string) {
    await channelsOf(receiver);
    const draft = await claimDrawn(address);
    receiver.allowBroadcast = true;
    expect(await claim(draft)).toMatchObject({ ok: true });
    chain.mine();
  }
  async function allTakenBack(address: string) {
    clockTo((await view(payer, address)).takeBackFrom!);
    const quoted = await quoteTakeBack(address);
    if (!quoted.ok) throw new Error(quoted.message);
    payer.allowBroadcast = true;
    expect(await takeBack(quoted.draft)).toMatchObject({ ok: true });
  }

  describe('two phones with the same words', () => {
    /** This phone signed 1 that no relay took; the other has paid 3 since. This one is back in hand. */
    async function otherPaidMore() {
      const address = await opened();
      const other = await phone();
      fakeRelays.down = true;
      await paid(address, COIN);
      fakeRelays.down = false;
      const here = await phone();
      await nowOn(other);
      await paid(address, 3n * COIN);
      await nowOn(here);
      return { address, more: held() };
    }

    it('the smaller payment signed here, sent again, never takes the place of the larger one the other phone made', async () => {
      const { address, more } = await otherPaidMore();
      expect(await view(payer, address)).toMatchObject({ paid: money(3n * COIN), unpublished: false });
      expect(await publishAgain(address)).toEqual({ ok: true });
      expect(says(held())).toEqual(says(more));
      expect((await fresh(receiver, address)).paid).toEqual(money(3n * COIN));
    });

    /** The other phone has paid 3. This one signed 1 an hour after that, which no relay took, and has not looked since. */
    async function signedAfterMore() {
      phoneClock(1_800_000_000);
      const address = await opened();
      const here = await phone();
      await paid(address, 3n * COIN);
      const more = held();
      await nowOn(here);
      phoneClock(1_800_000_000 + HOUR);
      fakeRelays.down = true;
      expect(await paid(address, COIN)).toMatchObject({ ok: true, published: false });
      fakeRelays.down = false;
      fakeRelays.calls = [];
      return { address, more };
    }

    it('nor does it when it was signed after the larger, and is sent again with no look between: it is told that more was paid', async () => {
      const { address, more } = await signedAfterMore();
      expect(await publishAgain(address)).toEqual({ ok: false, changed: true, message: expect.stringMatching(/^More was already paid on this channel than this phone knew/) });
      expect(given()).toEqual([]);
      expect(held()).toEqual(more);
      expect((await channelsOf(payer, false))[0]).toMatchObject({ paid: money(3n * COIN), unpublished: false });
      expect((await fresh(receiver, address)).paid).toEqual(money(3n * COIN));
    });

    it('nor when the phone has no room left to keep the larger one: nothing is told, and it is said that it was not sent', async () => {
      const { address, more } = await signedAfterMore();
      // What it keeps now can be written again, a new date with it, and not one payment more.
      storage.room = JSON.stringify(await kept(payer)).length + 20;
      expect(await publishAgain(address)).toEqual({ ok: false, message: expect.stringMatching(/kept on this phone, but it could not be sent/) });
      expect(given()).toEqual([]);
      expect(held()).toEqual(more);
      // With room again, the same tap brings the larger.
      storage.room = Infinity;
      expect(await publishAgain(address)).toMatchObject({ ok: false, changed: true });
      expect((await view(payer, address)).paid).toEqual(money(3n * COIN));
      expect(held()).toEqual(more);
    });

    it('nor does a look at the list tell it', async () => {
      const { address, more } = await otherPaidMore();
      const before = given().length;
      await view(payer, address);
      expect(given()).toHaveLength(before);
      expect(held()).toEqual(more);
    });

    it('and the larger, lost by the relays, is told again by the phone that did not make it', async () => {
      const { address, more } = await otherPaidMore();
      await view(payer, address);
      fakeRelays.lose(more);
      await view(payer, address);
      expect(says(held())).toEqual(says(more));
    });

    describe('the larger only on a relay that is silent when this phone looks', () => {
      const NOW = 1_800_000_000;
      /** Opened yesterday; 1 signed here two hours ago, which no relay took; 3 paid by the other phone an hour ago. */
      async function onSilent() {
        phoneClock(NOW - DAY);
        const address = await opened();
        const other = await phone();
        phoneClock(NOW - 2 * HOUR);
        fakeRelays.down = true;
        await paid(address, COIN);
        fakeRelays.down = false;
        const here = await phone();
        await nowOn(other);
        phoneClock(NOW - HOUR);
        await paid(address, 3n * COIN);
        await nowOn(here);
        phoneClock(NOW);
        fakeRelays.calls = [];
        fakeRelays.silent = true;
        return { address, more: held() };
      }
      const tellAgain: [string, (address: string) => Promise<unknown>][] = [
        ['a look tells the smaller again', (address) => view(payer, address)],
        ['the smaller is sent again by hand', (address) => publishAgain(address)],
      ];

      it.each(tellAgain)('%s: when it is back, the larger still stands there, and the receiver reads it', async (_, again) => {
        const { address, more } = await onSilent();
        await again(address);
        const [smaller] = await signedHere();
        expect(tellsOf()).toEqual([smaller]);
        // The relay that answers has taken it.
        expect(fakeRelays.behind.map((note) => says(note).partialTxHex)).toEqual([smaller]);
        fakeRelays.silent = false;
        expect(held()).toEqual(more);
        expect((await fresh(receiver, address)).paid).toEqual(money(3n * COIN));
        // And the one that was given the smaller is given the larger.
        expect(await view(payer, address)).toMatchObject({ paid: money(3n * COIN), unpublished: false });
        expect(tellsOf()).toEqual([smaller, says(more).partialTxHex]);
      });

      it.each(tellAgain)('%s, and every relay refuses it for the larger: once a look has read that, nothing is shown as not there', async (_, again) => {
        const { address, more } = await onSilent();
        // The one that answers holds a later note too, one this phone cannot read.
        fakeRelays.behind = [written(address, { v: 1 }, more.created_at)];
        await again(address);
        expect(given()).toHaveLength(1);
        expect((await channelsOf(payer, false))[0].unpublished).toBe(true);
        fakeRelays.silent = false;
        expect(await view(payer, address)).toMatchObject({ paid: money(3n * COIN), unpublished: false });
        expect(held()).toEqual(more);
        expect(given()).toHaveLength(1);
      });
    });

    describe('a new payment asks the relays first', () => {
      /** This phone knows of 5 paid, and has drawn 1 more; the other phone has paid up to 8 since. */
      async function oneMoreDrawn() {
        const address = await opened();
        await paid(address, 5n * COIN);
        const here = await phone();
        await paid(address, 3n * COIN);
        const eight = held();
        await nowOn(here);
        const draft = await payment(address, COIN);
        expect(draft.total).toEqual(money(6n * COIN));
        fakeRelays.calls = [];
        payer.allowBroadcast = true;
        return { address, eight, draft };
      }

      it('they hold more than this phone knew was paid: nothing is signed, it is told why, and 1 more is then on top of that', async () => {
        const { address, eight, draft } = await oneMoreDrawn();
        expect(await pay(draft)).toEqual({
          ok: false,
          changed: true,
          message: 'More was already paid on this channel than this phone knew, so nothing was paid now. Look at the channel again.',
        });
        expect(payer.allowBroadcast).toBe(false);
        expect(given()).toEqual([]);
        expect(held()).toEqual(eight);
        // The 5 it knew and the 8 it has read, and none of its own beside them.
        expect(await signedHere()).toHaveLength(2);
        expect((await channelsOf(payer, false))[0]).toMatchObject({ paid: money(8n * COIN), unpublished: false });

        expect(await paid(address, COIN)).toMatchObject({ ok: true, published: true });
        expect((await channelsOf(payer, false))[0].paid).toEqual(money(9n * COIN));
        expect((await fresh(receiver, address)).paid).toEqual(money(9n * COIN));
      });

      it('nor is a payment of this phone that waited for them shown as not there any more, once they hold more', async () => {
        const { address } = await otherPaidMore();
        expect((await channelsOf(payer, false))[0].unpublished).toBe(true);
        expect(await paid(address, COIN)).toMatchObject({ ok: false, changed: true });
        expect((await channelsOf(payer, false))[0]).toMatchObject({ paid: money(3n * COIN), unpublished: false });
      });

      it('what one relay says counts when another is silent', async () => {
        const { eight, draft } = await oneMoreDrawn();
        fakeRelays.silent = true;
        fakeRelays.behind = [eight];
        expect(await pay(draft)).toMatchObject({ ok: false, changed: true });
        expect(given()).toEqual([]);
      });

      it('with every relay silent it pays, as far as this phone knows', async () => {
        const { address, draft } = await oneMoreDrawn();
        fakeRelays.down = true;
        expect(await pay(draft)).toMatchObject({ ok: true, published: false });
        expect(tellsOf()).toEqual([(await signedHere())[0]]);
        expect((await channelsOf(payer, false))[0]).toMatchObject({ paid: money(6n * COIN), unpublished: true });
        // The 8 is there all the same, and the next look finds it.
        fakeRelays.down = false;
        expect(await view(payer, address)).toMatchObject({ paid: money(8n * COIN), unpublished: false });
      });

      it('nor is it stopped by what this phone knows already, or by a smaller one it did not know', async () => {
        const address = await opened();
        await paid(address, COIN);
        const smaller = held();
        await paid(address, 2n * COIN);
        const rows = await phone();
        rows[0].commitments = (rows[0].commitments as unknown[]).slice(0, 1);
        await nowOn(rows);
        fakeRelays.behind = [smaller];
        expect(await paid(address, COIN)).toMatchObject({ ok: true, published: true });
        expect((await fresh(receiver, address)).paid).toEqual(money(4n * COIN));
      });
    });

    it('a channel opened again to the same person for as many days is the same one: its script never takes the place of a payment', async () => {
      const at = Math.floor(Date.now() / 1000);
      phoneClock(at - HOUR);
      const address = await opened();
      await paid(address, COIN);
      const payment = held();
      await wipe(payer);
      phoneClock(at);
      expect(await opened()).toBe(address);
      expect(held()).toEqual(payment);
      expect(await fresh(receiver, address)).toMatchObject({ paid: money(COIN), holds: money(20n * COIN) });
    });

    it('and nothing is told of it when no relay answered for what this wallet itself wrote', async () => {
      const at = Math.floor(Date.now() / 1000);
      phoneClock(at - HOUR);
      await paid(await opened(), COIN);
      const payment = held();
      await wipe(payer);
      phoneClock(at);
      const draft = await drawn();
      fakeRelays.calls = [];
      fakeRelays.onCall = (call) => {
        if ('read' in call && call.read.from) throw new NostrError('unreachable');
      };
      payer.allowBroadcast = true;
      expect(await fund(draft)).toMatchObject({ ok: true });
      expect(fakeRelays.calls.length).toBeGreaterThan(0);
      expect(given()).toEqual([]);
      expect(held()).toEqual(payment);
    });

    describe('a script alone takes the place of no payment, on a relay that is silent when asked and hears what is written', () => {
      const NOW = 1_800_000_000;
      const scriptOf = async () => ({ v: 1, blockchain: 'evrmore_mainnet', script: (await kept(payer))[0].script });

      it('told by a phone that lost its rows and opened the same channel again', async () => {
        phoneClock(NOW - HOUR);
        await paid(await opened(), COIN);
        const payment = held();
        await wipe(payer);
        phoneClock(NOW);
        fakeRelays.silent = true;
        const address = await opened();
        // The one that answers has none, and is told the script.
        expect(fakeRelays.behind.map(says)).toEqual([await scriptOf()]);
        expect(held()).toEqual(payment);
        fakeRelays.silent = false;
        expect(await fresh(receiver, address)).toMatchObject({ paid: money(COIN), canClaim: true });
      });

      it('told by a look that is not shown the coin the payment was made from; and the payment, told again, is still dated just after its last', async () => {
        phoneClock(NOW - HOUR);
        const address = await opened();
        const [first] = chain.unspent(bytesToHex(p2shOutputScript(hexToBytes((await kept(payer))[0].script as string))));
        await paid(address, COIN);
        const payment = held();
        const more = await quoteFund(address, money(5n * COIN));
        if (!more.ok) throw new Error(more.message);
        payer.allowBroadcast = true;
        expect(await fund(more.draft)).toMatchObject({ ok: true });
        chain.mine();
        const ask = chain.client.request;
        chain.client.request = (async (method: string, params?: unknown[]) => {
          const answer = await ask(method, params);
          return method === ELECTRUM_METHODS.listUnspent ? (answer as { tx_hash: string }[]).filter((coin) => coin.tx_hash !== first.txid) : answer;
        }) as typeof ask;
        phoneClock(NOW);
        fakeRelays.silent = true;
        expect(await view(payer, address)).toMatchObject({ holds: money(5n * COIN), paid: money(0n) });
        expect(fakeRelays.behind.map(says)).toEqual([await scriptOf()]);
        expect(held()).toEqual(payment);

        chain.client.request = ask;
        expect(await view(payer, address)).toMatchObject({ holds: money(15n * COIN), paid: money(COIN) });
        expect(fakeRelays.behind.map(says)).toEqual([says(payment)]);
        expect(fakeRelays.behind[0].created_at).toBe(payment.created_at + 1);
        fakeRelays.silent = false;
        expect(await fresh(receiver, address)).toMatchObject({ paid: money(COIN), canClaim: true });
      });
    });
  });

  describe('a payment the relays lost', () => {
    it('is told again by the next look, dated after the last, and by no look after that', async () => {
      const address = await opened();
      await paid(address, COIN);
      await paid(address, 2n * COIN);
      const lost = held();
      fakeRelays.lose(lost);
      expect(await view(payer, address)).toMatchObject({ unpublished: false, paid: money(3n * COIN) });
      expect(says(held())).toEqual(says(lost));
      expect(held().created_at).toBeGreaterThan(lost.created_at);
      expect((await kept(payer))[0].lastNote).toBe(held().created_at);
      const told = given().length;
      await view(payer, address);
      expect(given()).toHaveLength(told);
      expect((await fresh(receiver, address)).paid).toEqual(money(3n * COIN));
    });

    it('is told when they still hold an older one', async () => {
      const address = await opened();
      await paid(address, COIN);
      const older = held();
      await paid(address, 2n * COIN);
      const newer = held();
      fakeRelays.lose(newer);
      fakeRelays.behind = [older];
      await view(payer, address);
      expect(says(held())).toEqual(says(newer));
    });

    it.each(['an older payment', 'the script alone'])('held by one relay while another still has %s: is told again, once, so that who reads that one alone has it too', async (what) => {
      const address = await opened();
      if (what === 'an older payment') await paid(address, COIN);
      const older = held();
      await paid(address, 2n * COIN);
      const newer = held();
      fakeRelays.behind = [older];
      fakeRelays.calls = [];
      expect((await view(payer, address)).unpublished).toBe(false);
      expect(given().map(says)).toEqual([says(newer)]);
      expect(held().created_at).toBeGreaterThan(newer.created_at);
      fakeRelays.behind = [held()];
      await view(payer, address);
      expect(given()).toHaveLength(1);
    });

    it('is told to the relay that answers without it while another is silent: one that is gone for good stops no telling', async () => {
      const address = await opened();
      await paid(address, COIN);
      const older = held();
      await paid(address, 2n * COIN);
      const newer = held();
      fakeRelays.behind = [older];
      fakeRelays.silent = true;
      fakeRelays.calls = [];
      expect((await view(payer, address)).unpublished).toBe(false);
      expect(given().map(says)).toEqual([says(newer)]);
      expect((await fresh(receiver, address)).paid).toEqual(money(3n * COIN));
    });

    it('nor is it shown as not there, when the one that is behind does not take it', async () => {
      const address = await opened();
      await paid(address, COIN);
      const older = held();
      await paid(address, 2n * COIN);
      fakeRelays.behind = [older];
      fakeRelays.refusing = true;
      fakeRelays.calls = [];
      expect((await view(payer, address)).unpublished).toBe(false);
      expect(given()).toHaveLength(1);
      expect((await channelsOf(payer, false))[0].unpublished).toBe(false);
    });

    it('and not taken, is shown as not there yet, till a look finds that it is', async () => {
      const address = await opened();
      await paid(address, COIN);
      const payment = held();
      fakeRelays.lose(payment);
      fakeRelays.refusing = true;
      expect((await view(payer, address)).unpublished).toBe(true);
      fakeRelays.refusing = false;
      // The other phone gives it.
      fakeRelays.behind = [payment];
      const told = given().length;
      expect((await view(payer, address)).unpublished).toBe(false);
      expect(given()).toHaveLength(told);
    });

    it('is told by no look the relays did not answer for all of, nor one the chain did not answer', async () => {
      const address = await opened();
      await paid(address, COIN);
      fakeRelays.lose(held());
      const told = given().length;
      fakeRelays.down = true;
      await view(payer, address);
      fakeRelays.down = false;
      chain.down = true;
      await view(payer, address);
      expect(given()).toHaveLength(told);
      chain.down = false;
      await view(payer, address);
      expect(given()).toHaveLength(told + 1);
    });

    it('by two looks at once is told once or twice, each later than the one before', async () => {
      const address = await opened();
      await paid(address, COIN);
      const lost = held();
      fakeRelays.lose(lost);
      fakeRelays.calls = [];
      as(payer);
      await Promise.all([loadChannels(), loadChannels()]);
      expect([1, 2]).toContain(given().length);
      expect(new Set(tellsOf())).toEqual(new Set([says(lost).partialTxHex]));
      const dates = [lost, ...given()].map((note) => note.created_at);
      expect(dates).toEqual([...new Set(dates)].sort((a, b) => a - b));
      expect((await view(payer, address)).unpublished).toBe(false);
    });

    it.each(['first', 'last'])('told by a look while a larger one is signed, and landing %s: the larger stands', async (order) => {
      const address = await opened();
      await paid(address, COIN);
      fakeRelays.lose(held());
      fakeRelays.calls = [];
      as(payer);
      const older = heldUp();
      const look = loadChannels();
      await vi.waitFor(() => expect(given()).toHaveLength(1));
      const draft = await payment(address, 2n * COIN);
      const newer = heldUp();
      payer.allowBroadcast = true;
      const paying = pay(draft);
      await vi.waitFor(() => expect(given()).toHaveLength(2));
      if (order === 'first') {
        older();
        await look;
        // The larger still waits, and is not taken for given.
        expect((await kept(payer))[0].unpublished).toBe(true);
        newer();
        await paying;
      } else {
        newer();
        await paying;
        older();
        await look;
      }
      expect((await kept(payer))[0].unpublished).toBeUndefined();
      expect(says(held()).partialTxHex).toBe((await signedHere())[0]);
      expect((await fresh(receiver, address)).paid).toEqual(money(3n * COIN));
    });

    it('holds up the list no longer than a moment: relays that take no answer are left to it, and what comes of it is kept', async () => {
      const address = await opened();
      await paid(address, COIN);
      const lost = held();
      fakeRelays.lose(lost);
      const release = heldUp();
      expect(await view(payer, address)).toMatchObject({ paid: money(COIN), unpublished: true });
      expect(fakeRelays.notes()).toEqual([]);
      release();
      await vi.waitFor(async () => expect((await channelsOf(payer, false))[0].unpublished).toBe(false));
      expect(says(held())).toEqual(says(lost));
      expect(given()).toHaveLength(2);
    });

    it('signed, and the phone stopped before it was told: the next look tells it', async () => {
      const address = await opened();
      const draft = await payment(address, COIN);
      // The look at the chain and the payment are written; that it is about to be told is not.
      storage.failOn = 'channels:';
      storage.letThrough = 2;
      payer.allowBroadcast = true;
      expect(await pay(draft)).toMatchObject({ ok: true, published: false });
      storage.failOn = null;
      expect(given()).toEqual([]);
      const again = await restarted();
      expect(await again.loadChannels()).toMatchObject({ ok: true, channels: [{ address, unpublished: false }] });
      expect(tellsOf()).toEqual(await signedHere());
      expect((await fresh(receiver, address)).paid).toEqual(money(COIN));
    });
  });

  describe('a payment whose money is gone from the channel', () => {
    it('is told no more: once claimed, neither it nor the script is told by a look', async () => {
      const address = await opened();
      await paid(address, COIN);
      await claimed(address);
      const told = given().length;
      expect(await view(payer, address)).toMatchObject({ paid: money(0n), unpublished: false });
      expect(given()).toHaveLength(told);
      // Lost, the script is told, for what is still in it.
      const claimedNote = held();
      fakeRelays.lose(claimedNote);
      expect(await view(payer, address)).toMatchObject({ paid: money(0n), unpublished: false });
      expect(says(held())).toEqual({ v: 1, blockchain: 'evrmore_mainnet', script: says(claimedNote).script });
    });

    it('sent again after they claimed the one before, it is not told, and the person hears why', async () => {
      const address = await opened();
      await paid(address, COIN);
      const first = held();
      fakeRelays.down = true;
      await paid(address, COIN);
      fakeRelays.down = false;
      await claimed(address);
      as(payer);
      const told = given().length;
      expect(await publishAgain(address)).toMatchObject({ ok: false, message: expect.stringMatching(/cannot be claimed any more/) });
      expect(given()).toHaveLength(told);
      expect(held()).toEqual(first);
      expect((await channelsOf(payer, false))[0].unpublished).toBe(false);
    });

    it('nor is anything told of a channel with nothing in it', async () => {
      const address = await opened();
      fakeRelays.down = true;
      await paid(address, COIN);
      fakeRelays.down = false;
      fakeRelays.lose(held());
      const told = given().length;
      await allTakenBack(address);
      fakeRelays.lose(fakeRelays.notes()[0]);
      const after = given().length;
      expect(after).toBeGreaterThanOrEqual(told);
      expect(await view(payer, address)).toMatchObject({ holds: money(0n), unpublished: false });
      expect(given()).toHaveLength(after);
      expect(fakeRelays.notes()).toEqual([]);
    });
  });

  describe('a channel opened and never paid on', () => {
    it('is told once its funding is accepted: its script and nothing more, to the one it is for', async () => {
      const draft = await drawn();
      expect(fakeRelays.notes()).toEqual([]);
      payer.allowBroadcast = true;
      expect(await fund(draft)).toEqual({ ok: true, txid: draft.txid });
      expect(says(held())).toEqual({ v: 1, blockchain: 'evrmore_mainnet', script: draft.script });
      expect((await view(payer, draft.address)).unpublished).toBe(false);
      expect(given()).toHaveLength(1);
    });

    it('and with one relay silent, to the one that answers', async () => {
      const draft = await drawn();
      fakeRelays.silent = true;
      payer.allowBroadcast = true;
      expect(await fund(draft)).toMatchObject({ ok: true });
      expect(fakeRelays.behind.map(says)).toEqual([{ v: 1, blockchain: 'evrmore_mainnet', script: draft.script }]);
    });

    it('and not when it is refused, nor for more money into one that is told', async () => {
      const draft = await drawn();
      chain.refuse = 'min relay fee not met';
      payer.allowBroadcast = true;
      expect(await fund(draft)).toMatchObject({ ok: false });
      expect(given()).toEqual([]);
      chain.refuse = null;
      payer.allowBroadcast = true;
      expect(await fund(draft)).toMatchObject({ ok: true });
      chain.mine();
      await channelsOf(payer);
      const more = await quoteFund(draft.address, money(COIN));
      if (!more.ok) throw new Error(more.message);
      payer.allowBroadcast = true;
      expect(await fund(more.draft)).toMatchObject({ ok: true });
      expect(given()).toHaveLength(1);
    });

    it.each(['refusing', 'down'] as const)('the relays %s: the funding is told as ever, nothing is shown, and the next look tells it', async (how) => {
      const draft = await drawn();
      fakeRelays[how] = true;
      payer.allowBroadcast = true;
      expect(await fund(draft)).toEqual({ ok: true, txid: draft.txid });
      expect((await view(payer, draft.address)).unpublished).toBe(false);
      expect(fakeRelays.notes()).toEqual([]);
      fakeRelays[how] = false;
      expect((await view(payer, draft.address)).unpublished).toBe(false);
      expect(says(held())).toEqual({ v: 1, blockchain: 'evrmore_mainnet', script: draft.script });
    });

    it('its script is dated two years back, and the first payment, dated now, takes its place, on a phone that found it by the words alone too', async () => {
      const NOW = 1_800_000_000;
      phoneClock(NOW);
      const address = await opened();
      expect(held().created_at).toBe(NOW - 2 * 365 * DAY);
      await wipe(payer);
      expect(await channelsOf(payer)).toMatchObject([{ address, role: 'payer' }]);
      expect(await fresh(receiver, address)).toMatchObject({ role: 'receiver', holds: money(10n * COIN), canClaim: false });
      await paid(address, COIN);
      expect(held().created_at).toBe(NOW);
      expect(says(held()).partialTxHex).toBe((await signedHere())[0]);
      expect((await fresh(receiver, address)).paid).toEqual(money(COIN));
    });

    it('found by the words alone, its first payment signed and the phone stopped before it was told: the next look dates it now', async () => {
      const NOW = 1_800_000_000;
      phoneClock(NOW - HOUR);
      const address = await opened();
      await wipe(payer);
      await channelsOf(payer);
      const draft = await payment(address, COIN);
      phoneClock(NOW);
      // The look at the chain and the payment are written; that it is about to be told is not.
      storage.failOn = 'channels:';
      storage.letThrough = 2;
      payer.allowBroadcast = true;
      expect(await pay(draft)).toMatchObject({ ok: true, published: false });
      storage.failOn = null;
      expect(given()).toEqual([]);
      expect((await view(payer, address)).unpublished).toBe(false);
      expect(held().created_at).toBe(NOW);
      expect((await fresh(receiver, address)).paid).toEqual(money(COIN));
    });

    it('is found by the words alone, and what is in it taken back when the lock ends', async () => {
      const address = await opened();
      await wipe(payer);
      expect(await channelsOf(payer)).toMatchObject([{ address, role: 'payer', holds: money(10n * COIN), paid: money(0n), hidden: false, unpublished: false }]);
      const before = sumOf(chain.unspent(lockOf(payer)));
      await allTakenBack(address);
      expect(sumOf(chain.unspent(lockOf(payer)))).toBeGreaterThan(before + 9n * COIN);
      expect((await view(payer, address)).holds).toEqual(money(0n));
    });

    it('is, for the one it is for, a channel with nothing to claim, once the chain shows money on it', async () => {
      const { address, script } = await drawn();
      fakeRelays.behind = [written(address, { v: 1, blockchain: 'evrmore_mainnet', script })];
      expect(await channelsOf(receiver)).toEqual([]);
      expect(await kept(receiver)).toEqual([]);
      chain.give(bytesToHex(p2shOutputScript(hexToBytes(script))), 10n * COIN);
      expect(await channelsOf(receiver)).toMatchObject([{ address, role: 'receiver', holds: money(10n * COIN), paid: money(0n), canClaim: false }]);
      expect(await quoteClaim(address)).toMatchObject({ ok: false, message: 'There is no payment to claim on this channel.' });
    });
  });

  describe('a date far ahead of this phone\'s clock', () => {
    const NOW = 1_800_000_000;
    /** Opened yesterday. Then, the clock ahead by this much, a payment of 1 that no relay answered; and the clock put right. */
    async function paidAhead(seconds: number) {
      phoneClock(NOW - DAY);
      const address = await opened();
      phoneClock(NOW + seconds);
      fakeRelays.down = true;
      await paid(address, COIN);
      fakeRelays.down = false;
      phoneClock(NOW);
      fakeRelays.latest = NOW + 15 * 60;
      fakeRelays.calls = [];
      return address;
    }
    const dates = () => given().map((note) => note.created_at);

    it('refused, it is tried once more dated now, and the next is dated after that', async () => {
      const address = await paidAhead(3 * 365 * DAY);
      expect(await publishAgain(address)).toEqual({ ok: true });
      expect(dates()).toEqual([NOW + 3 * 365 * DAY + 1, NOW]);
      expect(held().created_at).toBe(NOW);
      expect((await kept(payer))[0].lastNote).toBe(NOW);
      await paid(address, COIN);
      expect(dates().slice(2)).toEqual([NOW + 1]);
      expect((await fresh(receiver, address)).paid).toEqual(money(2n * COIN));
    });

    it('a relay that holds a later note refuses that one too: the newer payment stands, and the date is as it was', async () => {
      const address = await paidAhead(3 * 365 * DAY);
      // The other phone, its clock ten minutes ahead, has paid more.
      const here = await phone();
      phoneClock(NOW + 600);
      const rows = await phone();
      delete rows[0].lastNote;
      await nowOn(rows);
      await paid(address, 2n * COIN);
      const more = held();
      expect(more.created_at).toBe(NOW + 600);
      await nowOn(here);
      phoneClock(NOW);
      fakeRelays.calls = [];
      // It gets there once this phone has asked them.
      fakeRelays.lose(more);
      fakeRelays.onCall = (call) => 'publish' in call && fakeRelays.given([more]);
      expect(await publishAgain(address)).toMatchObject({ ok: false });
      expect(dates()).toEqual([NOW + 3 * 365 * DAY + 1, NOW]);
      expect(held()).toEqual(more);
      expect((await kept(payer))[0]).toMatchObject({ lastNote: NOW + 3 * 365 * DAY });
      expect((await fresh(receiver, address)).paid).toEqual(money(3n * COIN));
    });

    it('two sends at once: only the last dated, which has the larger payment, is tried again', async () => {
      const address = await paidAhead(3 * 365 * DAY);
      const ahead = NOW + 3 * 365 * DAY;
      const draft = await payment(address, COIN);
      const older = heldUp();
      const again = publishAgain(address);
      await vi.waitFor(() => expect(given()).toHaveLength(1));
      const newer = heldUp();
      payer.allowBroadcast = true;
      const paying = pay(draft);
      await vi.waitFor(() => expect(given()).toHaveLength(2));
      fakeRelays.holdWrites = Promise.resolve();
      older();
      await again;
      newer();
      expect(await paying).toMatchObject({ ok: true, published: true });
      expect(dates()).toEqual([ahead + 1, ahead + 2, NOW]);
      expect(says(held()).partialTxHex).toBe((await signedHere())[0]);
      expect((await fresh(receiver, address)).paid).toEqual(money(2n * COIN));
    });

    it('one no more than 15 minutes ahead is tried once', async () => {
      const address = await paidAhead(15 * 60 - 1);
      fakeRelays.refusing = true;
      expect(await publishAgain(address)).toMatchObject({ ok: false });
      expect(dates()).toEqual([NOW + 15 * 60]);
    });
  });
});

describe('a channel only a relay spoke of', () => {
  const rowOf = async (who: LiveWalletService, address: string) => (await kept(who)).find((row) => p2shAddress(hexToBytes(row.script as string), EVRMORE_MAINNET) === address)!;
  /** A channel somebody opened to the receiver, whose phone has it from the relays alone. */
  async function somebodys(name = 'somebody'): Promise<string> {
    const other = otherPayer(name, keyOf(receiver));
    chain.give(bytesToHex(p2shOutputScript(other.script)), COIN);
    fakeRelays.given([other.says(1_800_000_000)]);
    await channelsOf(receiver);
    return other.address;
  }

  it('is marked as that, one more of a payer who is kept too; one this wallet opened, or one from before there was a mark, is not', async () => {
    const mine = await opened();
    const theirs = await somebodys();
    expect(await view(receiver, theirs)).toMatchObject({ role: 'receiver', unkept: true });
    expect(await rowOf(receiver, theirs)).toMatchObject({ unkept: true });
    // The payer's own, from its phone and then from its words alone.
    for (const again of [false, true]) {
      if (again) await wipe(payer);
      expect(await view(payer, mine)).toMatchObject({ role: 'payer', unkept: false });
      expect(await rowOf(payer, mine)).not.toHaveProperty('unkept');
    }
    // A row as this app wrote it before: the relays speak of its channel too, and mark it no more than they did.
    const before = { ...(await rowOf(receiver, mine)) };
    delete before.unkept;
    await storage.set(nameOf(receiver), [before]);
    const second = await opened(60);
    expect(await view(receiver, mine)).toMatchObject({ unkept: false });
    expect(await rowOf(receiver, mine)).not.toHaveProperty('unkept');
    expect(await view(receiver, second)).toMatchObject({ unkept: true });
  });

  it('is kept with one tap, over a reopen, whatever the relays say of it after', async () => {
    const address = await somebodys();
    const other = await somebodys('somebody else');
    expect(await keepChannel(address)).toEqual({ ok: true });
    const again = await restarted();
    for (const ask of [false, true, false]) {
      const own = await again.loadChannels(ask);
      expect(own).toMatchObject({ ok: true, channels: [{ address, unkept: false }] });
      expect(own.ok && (await again.loadStrangers(ask, { tip: own.tip }))).toMatchObject({ channels: [{ address: other, unkept: true }], count: 1, more: 0 });
    }
    expect(await keepChannel('no such channel')).toMatchObject({ ok: false });
  });

  it('one that is hidden is shown again by keeping it, and is watched; a claim of it leaves it hidden', async () => {
    const address = await somebodys();
    await hideChannel(address, true);
    expect(await keepChannel(address)).toEqual({ ok: true });
    expect(await rowOf(receiver, address)).toMatchObject({ hidden: false });
    expect(await rowOf(receiver, address)).not.toHaveProperty('unkept');

    const other = await opened();
    await paid(other, COIN);
    await channelsOf(receiver);
    await hideChannel(other, true);
    const draft = await claimDrawn(other);
    receiver.allowBroadcast = true;
    expect(await claim(draft)).toEqual({ ok: true, txid: draft.txid });
    expect(await rowOf(receiver, other)).toMatchObject({ hidden: true });
    expect(await rowOf(receiver, other)).not.toHaveProperty('unkept');
  });

  it('is in no list that is read with no wallet open until it is kept, and is from then on', async () => {
    const address = await somebodys();
    const listed = async () => (await keptChannelLists()).flatMap((list) => list.rows.map((row) => row.script));
    expect(await listed()).toEqual([]);
    await keepChannel(address);
    expect(await listed()).toEqual([(await rowOf(receiver, address)).script]);
  });

  it('MONEY: what is paid in it is claimed with no tap before, and it is kept from then on', async () => {
    const address = await opened();
    await paid(address, COIN);
    expect(await view(receiver, address)).toMatchObject({ unkept: true, canClaim: true, paid: money(COIN) });
    const draft = await claimDrawn(address);
    expect(await view(receiver, address)).toMatchObject({ unkept: true });
    receiver.allowBroadcast = true;
    expect(await claim(draft)).toEqual({ ok: true, txid: draft.txid });
    expect(await view(receiver, address)).toMatchObject({ unkept: false, paid: money(0n) });
  });

  it('MONEY: the claim goes though the phone could not write that it is kept', async () => {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    const draft = await claimDrawn(address);
    // What the claim reads of the channel is written still, and nothing after it.
    Object.assign(storage, { failOn: 'channels:', letThrough: 1 });
    receiver.allowBroadcast = true;
    expect(await claim(draft)).toEqual({ ok: true, txid: draft.txid });
    storage.failOn = null;
    expect(sumOf(chain.unspent(lockOf(receiver)))).toBe(COIN);
    expect(await view(receiver, address)).toMatchObject({ unkept: true });
  });

  it('a claim that is not sent keeps nothing', async () => {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    const draft = await claimDrawn(address);
    await paid(address, COIN);
    as(receiver);
    receiver.allowBroadcast = true;
    expect(await claim(draft)).toMatchObject({ ok: false, changed: true });
    expect(await view(receiver, address)).toMatchObject({ unkept: true });
  });

  /** A row of the receiver's phone for a channel `name` opened to it, which it has not kept, with `coins` in it as last
   *  read, on the chain too where it is `there`. */
  function rowFor(name: string, coins: bigint[], { there = true, ...more }: Partial<Row> & { there?: boolean } = {}) {
    const other = otherPayer(name, keyOf(receiver));
    const kept = coins.map((coin, i) => {
      const { txid, vout, height } = there ? chain.give(bytesToHex(p2shOutputScript(other.script)), coin) : { txid: bytesToHex(sha256(new TextEncoder().encode(`${name} ${i}`))), vout: 0, height: 5 };
      return { txid, vout, value: coin.toString(), height, since: chain.medianTime(height - 1) };
    });
    const row: Row = { script: bytesToHex(other.script), hidden: false, unkept: true, createdAt: new Date(0).toISOString(), commitments: [], coins: kept, ...more };
    return { ...other, row };
  }
  /** A payment nobody can claim: that one is kept is all that is asked of it. */
  const SOME: Commitment[] = [{ partialTxHex: '00', senderSigs: [] }];
  const spentAll = (row: Row): Row => ({ ...row, coins: row.coins.map((coin) => ({ ...coin, spent: true })) });
  const lockHash = (script: Uint8Array) => scriptToElectrumScripthash(p2shOutputScript(script));
  /** The channels' locks in the order the chain is asked for them, each once. */
  function looksUp(): () => string[] {
    const asked = new Set<string>();
    const ask = chain.client.request;
    chain.client.request = ((method: string, params?: unknown[]) => {
      if (method === ELECTRUM_METHODS.listUnspent) asked.add((params as string[])[0]);
      return ask(method, params);
    }) as typeof ask;
    return () => {
      const all = [...asked];
      asked.clear();
      return all;
    };
  }
  const questions = () => fakeRelays.calls.flatMap((call) => ('read' in call ? [call.read] : []));

  it('is given apart, and a second one of a payer who is kept too', async () => {
    const mine = await opened();
    await channelsOf(receiver);
    await keepChannel(mine);
    const second = await opened(60);
    const theirs = await somebodys();
    const { own, others } = await looked(receiver);
    expect(own.channels.map((c) => c.address)).toEqual([mine]);
    expect(others.channels.map((c) => c.address).sort()).toEqual([second, theirs].sort());
    expect(others).toMatchObject({ count: 2, more: 0, ownNews: false, cut: false, chainNote: null, relayNote: null, leftNote: null });
    // The payer's own are all its own.
    expect((await looked(payer)).others).toMatchObject({ channels: [], count: 0, more: 0 });
  });

  it('one that a payer who is kept names in the note of theirs is no less one of them, and the own ones do not wait for it', async () => {
    const mine = await opened();
    await channelsOf(receiver);
    await keepChannel(mine);
    const script = channelScript({ senderPubkey: hexToBytes(keyOf(payer)), receiverPubkey: hexToBytes(keyOf(receiver)), timeout: timeoutOfDays(77) });
    chain.give(bytesToHex(p2shOutputScript(script)), COIN);
    fakeRelays.given([written(mine, { v: 1, blockchain: 'evrmore_mainnet', script: bytesToHex(script) }, 1_900_000_000)]);
    const asked = looksUp();
    as(receiver);
    const own = await loadChannels();
    expect(own).toMatchObject({ ok: true, channels: [{ address: mine }] });
    expect(asked()).not.toContain(lockHash(script));
    expect(own.ok && (await loadStrangers(true, { tip: own.tip }))).toMatchObject({ channels: [{ address: p2shAddress(script, EVRMORE_MAINNET), unkept: true }] });
  });

  it('MONEY: a payment on one that is kept is kept though the chain has not shown its coin yet', async () => {
    const address = await opened();
    await channelsOf(receiver);
    await keepChannel(address);
    await paid(address, COIN);
    // As after a read that missed the coin, and before the next.
    const [row] = await kept(receiver);
    await storage.set(nameOf(receiver), [{ ...row, coins: [] }]);
    chain.down = true;
    await channelsOf(receiver);
    chain.down = false;
    expect((await kept(receiver))[0].commitments).toHaveLength(1);
  });

  it('MONEY: what is paid in it is said, and to claim it soon near its lock', async () => {
    const address = await opened(1);
    await paid(address, COIN);
    const { others } = await looked(receiver);
    expect(others.channels).toMatchObject([{ address, unkept: true, paid: money(COIN), canClaim: true, claimSoon: true }]);
  });

  it('MONEY: with 1,000 of them the own ones are asked for first, and nothing is asked then that is not of them', async () => {
    const mine = await opened();
    const [row] = await kept(payer);
    const strangers = Array.from({ length: 1000 }, (_, i) => rowFor(`one of many ${i}`, [COIN], { there: false }));
    await storage.set(nameOf(receiver), [...strangers.map((each) => each.row), { script: row.script, hidden: false, createdAt: new Date(0).toISOString(), commitments: [], coins: [] }]);
    await paid(mine, COIN);
    fakeRelays.calls = [];
    const asked = looksUp();
    as(receiver);
    const own = await loadChannels();
    if (!own.ok) throw new Error(own.message);
    expect(own.channels).toMatchObject([{ address: mine, paid: money(COIN), canClaim: true, fresh: true }]);
    expect(asked()).toEqual([lockHash(hexToBytes(row.script as string))]);
    expect(questions()).toEqual([
      { kinds: [KIND.CHANNEL_PAYMENT], to: [keyOf(receiver)], named: [{ from: keyOf(payer), d: expect.any(String) }] },
      { kinds: [KIND.CHANNEL_PAYMENT], from: [keyOf(receiver)] },
    ]);

    fakeRelays.calls = [];
    const others = await loadStrangers(true, { tip: own.tip });
    expect(others.ok && others.channels.length).toBe(50);
    // The page that is shown, and nothing more: no note has news of the others.
    expect(asked()).toHaveLength(50);
    const named = questions().flatMap((read) => read.named ?? []);
    expect(new Set(named.map(({ from }) => from)).size).toBe(50);
    expect(questions().filter((read) => !read.named)).toEqual(
      expect.arrayContaining([{ kinds: [KIND.CHANNEL_PAYMENT], to: [keyOf(receiver)] }, { kinds: [KIND.CHANNEL_PAYMENT], to: [keyOf(receiver)], from: [keyOf(payer)] }]),
    );
  }, 60_000);

  it('the chain is asked for 150 of them at most: the page, those the notes have news of, and those with nothing in them, in turn', async () => {
    const NOW = 1_800_000_000;
    const page = Array.from({ length: 60 }, (_, i) => rowFor(`with a coin ${i}`, [BigInt(100 - i) * COIN]));
    const empty = Array.from({ length: 60 }, (_, i) => rowFor(`empty ${i}`, [COIN], { there: false, commitments: SOME }));
    const fresh = Array.from({ length: 60 }, (_, i) => rowFor(`new ${i}`, [BigInt(i + 1)]));
    await storage.set(nameOf(receiver), [...page.map(({ row }) => row), ...empty.map(({ row }) => spentAll(row))]);
    fakeRelays.given(fresh.map((each, i) => each.says(NOW + i)));
    const locks = (all: { script: Uint8Array }[]) => all.map(({ script }) => lockHash(script));
    const asked = looksUp();
    const { others } = await looked(receiver);
    expect(asked()).toEqual([...locks(page.slice(0, 50)), ...locks([...fresh].reverse().slice(0, 50)), ...locks(empty.slice(0, 50))]);
    expect(others.leftNote).toMatch(/\b10 more are not on this list/);
    expect(others).toMatchObject({ count: 110, more: 60 });
    // The next time: what was left of the news, and the ten whose turn had not come before the others.
    await looked(receiver);
    expect(asked()).toEqual([...locks(page.slice(0, 50)), ...locks([...fresh].reverse().slice(50)), ...locks(empty.slice(50)), ...locks(empty.slice(0, 40))]);
  });

  it("news of a payer who is kept goes before a stranger's newer", async () => {
    const mine = await opened();
    await channelsOf(receiver);
    await keepChannel(mine);
    const second = await opened(60);
    const fresh = Array.from({ length: 50 }, (_, i) => rowFor(`newer ${i}`, [COIN]));
    fakeRelays.given(fresh.map((each) => each.says(1_900_000_000)));
    const { others } = await looked(receiver);
    expect(others.channels.map((c) => c.address)).toContain(second);
    expect(others.leftNote).toMatch(/\b1 more is not on this list/);
  });

  it('those to claim soon are first, then those with something to claim, then the rest, each by what they hold; hidden ones last', async () => {
    // Its payer signs over the coins there are. The one to claim soon holds less than the other.
    const [plain, soon] = [await opened(30, money(3n * COIN)), await opened(1, money(2n * COIN))];
    for (const address of [plain, soon]) await paid(address, COIN);
    const [less, more, hidden] = [rowFor('less', [4n * COIN]), rowFor('more', [5n * COIN]), rowFor('hidden', [9n * COIN], { hidden: true })];
    await storage.set(nameOf(receiver), [hidden, less, more].map(({ row }) => row));
    const { own, others } = await looked(receiver);
    const order = [soon, plain, more.address, less.address, hidden.address];
    expect(others.channels.map((c) => c.address)).toEqual(order);
    expect(others).toMatchObject({ count: 4, more: 0 });
    // From the phone alone too, and only as many as are asked for.
    expect(await loadStrangers(false, { tip: own.tip, most: 2 })).toMatchObject({ channels: [{ address: soon, claimSoon: true }, { address: plain }], count: 4, more: 3 });
  });

  it('the next page asks for its own alone, and what was heard of the first stands', async () => {
    const all = Array.from({ length: 53 }, (_, i) => rowFor(`of two pages ${i}`, [BigInt(100 - i) * COIN]));
    await storage.set(nameOf(receiver), all.map(({ row }) => row));
    const { own, others } = await looked(receiver);
    expect(others).toMatchObject({ count: 53, more: 3 });
    fakeRelays.calls = [];
    const asked = looksUp();
    const next = await loadStrangers('more', { tip: own.tip, last: others, most: 100 });
    if (!next.ok) throw new Error(next.message);
    expect(next.channels.map((c) => c.address)).toEqual(all.map(({ address }) => address));
    expect(next.channels.every((c) => c.fresh)).toBe(true);
    expect(next.more).toBe(0);
    expect(asked()).toEqual(all.slice(50).map(({ script }) => lockHash(script)));
    expect(questions()).toHaveLength(1);
    expect(questions()[0].named?.map(({ from }) => from)).toEqual(all.slice(50).map(({ key }) => key));
  });

  it('one with nothing in it and no payment goes once the chain has said so, and is back with a coin', async () => {
    const address = await somebodys();
    const coin = chain.unspent(bytesToHex(p2shOutputScript(otherPayer('somebody', keyOf(receiver)).script)))[0];
    coin.spent = true;
    chain.down = true;
    expect((await channelsOf(receiver)).map((c) => c.address)).toEqual([address]);
    chain.down = false;
    // The chain does not list it: undone with its block, say.
    expect(await channelsOf(receiver)).toEqual([]);
    expect(await kept(receiver)).toEqual([]);
    coin.spent = false;
    expect(await channelsOf(receiver)).toMatchObject([{ address, unkept: true, holds: money(COIN) }]);
  });

  it('MONEY: one with a payment and nothing in it stays on the phone, unshown, and is back when its coin is, though no relay has its note', async () => {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    const [coin] = chain.unspent(bytesToHex(p2shOutputScript(hexToBytes((await kept(payer))[0].script as string))));
    coin.spent = true;
    fakeRelays.reset();
    expect((await looked(receiver)).others).toMatchObject({ channels: [], count: 0 });
    chain.down = true;
    await channelsOf(receiver);
    chain.down = false;
    expect(await kept(receiver)).toMatchObject([{ unkept: true, commitments: [expect.anything()] }]);
    coin.spent = false;
    expect(await channelsOf(receiver)).toMatchObject([{ address, paid: money(COIN), canClaim: true }]);
    expect((await kept(receiver))[0]).not.toHaveProperty('looked');
  });

  it('one from a file nothing proves, with neither a coin nor a payment yet, is looked up all the same', async () => {
    const { address, row } = rowFor('of a file', [COIN]);
    await storage.set(nameOf(receiver), [{ ...row, coins: [] }]);
    expect((await looked(receiver, false)).others.channels).toEqual([]);
    expect(await channelsOf(receiver)).toMatchObject([{ address, holds: money(COIN) }]);
  });

  it('a payment on a coin the chain has not shown is not kept; it is once the chain does, and can be claimed', async () => {
    const address = await opened();
    await channelsOf(receiver);
    // More money in, and a payment on all of it, before the receiver's server lists the coin.
    as(payer);
    const quoted = await quoteFund(address, money(5n * COIN));
    if (!quoted.ok) throw new Error(quoted.message);
    payer.allowBroadcast = true;
    expect(await fund(quoted.draft)).toMatchObject({ ok: true });
    await paid(address, 12n * COIN);
    const coins = chain.unspent(bytesToHex(p2shOutputScript(hexToBytes((await kept(payer))[0].script as string))));
    const late = coins.find((coin) => coin.value === 5n * COIN)!;
    late.spent = true;
    expect(await channelsOf(receiver)).toMatchObject([{ address, holds: money(10n * COIN), paid: money(0n) }]);
    expect((await kept(receiver))[0].commitments).toEqual([]);
    late.spent = false;
    expect(await channelsOf(receiver)).toMatchObject([{ address, holds: money(15n * COIN), paid: money(12n * COIN), canClaim: true }]);
    expect((await claimDrawn(address)).paid).toEqual(money(12n * COIN));
  });

  it('MONEY: a payment on one that is kept, brought by the notes of anyone alone, is taken, and it is said', async () => {
    const address = await opened();
    await channelsOf(receiver);
    await keepChannel(address);
    const own = await loadChannels();
    if (!own.ok) throw new Error(own.message);
    // Made after the own ones were asked for: as with a relay that does not look a note up by its name.
    await paid(address, COIN);
    as(receiver);
    expect(await loadStrangers(true, { tip: own.tip })).toMatchObject({ channels: [], ownNews: true });
    expect(await loadChannels(false, own)).toMatchObject({ channels: [{ address, paid: money(COIN), canClaim: true, fresh: true }] });
    expect(await loadStrangers(true, { tip: own.tip })).toMatchObject({ ownNews: false });
  });

  describe('what its payer signs, on every set of the coins in it', () => {
    const NOW = 1_800_000_000;
    /** A channel somebody opened to the receiver. `gives` puts a coin in it, or an asset; `signs` is a payment on some of
     *  those, whatever its payer signed before, and `writes` the note of one, each under a name of its own. */
    function signer(name = 'signs a lot') {
      const other = otherPayer(name, keyOf(receiver));
      const secret = sha256(new TextEncoder().encode(name));
      const channel = { script: other.script, net: EVRMORE_MAINNET, steps: { SATORI: 1n, JUNK: 1n } };
      const lock = p2shOutputScript(other.script);
      type Coin = { txid: string; vout: number; valueSats: bigint; assetName?: string; height: number };
      const gives = (value: bigint, assetName?: string, confirmed = true): Coin => {
        const { txid, vout, height } = chain.give(bytesToHex(assetName ? p2shAssetScript(other.script, assetName, value, EVRMORE_MAINNET) : lock), assetName ? 0n : value, confirmed);
        return { txid, vout, valueSats: value, assetName, height };
      };
      const signs = (coins: Coin[], pay: { coin: bigint; assets: Record<string, bigint> }): Commitment =>
        signCommitment(channel, { coins, known: [], pay, senderKey: secret }).commitment;
      const writes = (commitment: Commitment, i: number): Note =>
        sealNote(
          { kind: KIND.CHANNEL_PAYMENT, name: `${other.address} ${i}`, to: keyOf(receiver), content: JSON.stringify({ v: 1, blockchain: 'evrmore_mainnet', script: bytesToHex(other.script), ...commitment }), at: NOW + i },
          secret,
        );
      return { ...other, gives, signs, writes };
    }
    const hexOf = (commitments: unknown) => (commitments as Commitment[]).map((c) => c.partialTxHex);
    const stored = async () => hexOf((await kept(receiver))[0].commitments);

    it('MONEY: of 40 payments the ten that pay the most stay and the newest, a claim takes the largest, and once it is kept all are taken', async () => {
      const { address, gives, signs, writes } = signer();
      const small = Array.from({ length: 6 }, () => gives(COIN / 10n));
      // Every set of them pays another amount, a larger set never less than one in it: none stands for another.
      const sets = Array.from({ length: 63 }, (_, i) => small.filter((_, bit) => ((i + 1) >> bit) & 1)).sort((a, b) => a.length - b.length).slice(-40);
      const all = sets.map((coins, i) => ({ of: signs(coins, money(BigInt(coins.length) * 8_000_000n + BigInt(i) * 100n)) }));
      // The largest is written first and the smallest last.
      const byTime = [...all].reverse();
      fakeRelays.given(byTime.map(({ of }, at) => writes(of, at)));
      const [shown] = await channelsOf(receiver);
      const most = all.slice(-10).map(({ of }) => of.partialTxHex);
      expect((await stored()).sort()).toEqual([...most, all[0].of.partialTxHex].sort());
      expect((await stored())[0]).toBe(all[0].of.partialTxHex);
      const largest = 6n * 8_000_000n + 39n * 100n;
      expect(shown).toMatchObject({ address, canClaim: true, paid: money(largest) });
      expect((await claimDrawn(address)).paid).toEqual(money(largest));
      // One more, on the same coins as the largest, which it stands for.
      const larger = signs(small, money(largest + 1000n));
      fakeRelays.given([writes(larger, 100)]);
      expect(await channelsOf(receiver)).toMatchObject([{ paid: money(largest + 1000n) }]);
      expect(await stored()).toHaveLength(11);
      expect((await stored())[0]).toBe(larger.partialTxHex);

      await keepChannel(address);
      await channelsOf(receiver);
      expect((await stored()).sort()).toEqual([...all.slice(0, -1).map(({ of }) => of.partialTxHex), larger.partialTxHex].sort());
    }, 60_000);

    it('MONEY: what pays the most of an asset does not go for what pays coin, nor for another asset', async () => {
      const { gives, signs, writes } = signer();
      const [satori, junk] = [gives(5_000n, 'SATORI'), gives(9_000n, 'JUNK')];
      const coins = Array.from({ length: 24 }, () => gives(COIN / 10n));
      const real = signs([satori, coins[0]], money(0n, { SATORI: 5_000n }));
      const inCoin = coins.slice(1, 13).map((coin, i) => signs([coin], money(5_000_000n + BigInt(i))));
      const inJunk = coins.slice(12).map((coin, i) => signs([junk, coin], money(0n, { JUNK: 8_000n + BigInt(i) })));
      fakeRelays.given([real, ...inCoin, ...inJunk].map(writes));
      await channelsOf(receiver);
      expect(await stored()).toContain(real.partialTxHex);
      // Ten in coin, ten in JUNK, the one in SATORI, and the newest.
      expect(await stored()).toHaveLength(22);
    }, 60_000);

    it.each(['in no block yet', 'gone since'])('MONEY: what stands does not go for larger ones on a coin that is %s', async (what) => {
      const { address, script, gives, signs, writes } = signer();
      const firm = gives(COIN);
      const real = signs([firm], money(COIN / 2n));
      const big = gives(3n * COIN, undefined, what === 'gone since');
      const dust = Array.from({ length: 12 }, () => gives(COIN / 100n));
      const larger = dust.map((coin, i) => signs([big, coin], money(2n * COIN + BigInt(i))));
      fakeRelays.given([real, ...larger.slice(0, 9)].map(writes));
      await channelsOf(receiver);
      const coin = chain.unspent(bytesToHex(p2shOutputScript(script))).find((each) => each.txid === big.txid)!;
      if (what === 'gone since') coin.spent = true;
      fakeRelays.given(larger.slice(9).map((of, i) => writes(of, 50 + i)));
      await channelsOf(receiver);
      expect(await stored()).toHaveLength(11);
      // Asked before the coin goes: a payment let go comes back with its note at the next look, for as long as a relay has it.
      expect(await stored()).toContain(real.partialTxHex);
      coin.spent = true;
      expect(await channelsOf(receiver)).toMatchObject([{ address, canClaim: true, paid: money(COIN / 2n) }]);
      expect(await stored()).toContain(real.partialTxHex);
    }, 60_000);

    describe('has a place on the phone up to a limit, which all that are not kept share', () => {
      const LIMIT = 2_000_000;
      const bytes = (rows: unknown[]) => rows.reduce<number>((sum, row) => sum + JSON.stringify(row).length, 0);
      const theirs = async () => (await kept(receiver)).filter((row) => row.unkept);
      const scripts = async () => (await theirs()).map((row) => row.script);
      const padded = (row: Row, size: number): Row => ({ ...row, createdAt: 'x'.repeat(size - JSON.stringify({ ...row, createdAt: '' }).length) });
      /** One of so many bytes, with a coin and a payment of COIN made on it, so it holds more than that, for the fee: what
       *  holds the most stands first. */
      function large(name: string, size: number, holds: bigint, more: Partial<Row> = {}) {
        const { address, gives, signs } = signer(name);
        const { txid, vout, height, valueSats } = gives(holds);
        const coins = [{ txid, vout, value: holds.toString(), height, since: chain.medianTime(height - 1) }];
        const { row } = rowFor(name, [], { commitments: [signs([{ txid, vout, height, valueSats }], money(COIN))], coins, ...more });
        return { address, row: padded(row, size) };
      }

      it("MONEY: 40 channels with eleven large payments each: no more is stored, whole ones go from the end of the list, and the person's own stay as they are", async () => {
        const first = signer('the first of them');
        const coins = Array.from({ length: 71 }, () => first.gives(COIN));
        const payments = Array.from({ length: 11 }, (_, i) => first.signs([...coins.slice(0, 60), coins[60 + i]], money(COIN + BigInt(i) * 1000n)));
        const holding = (value: bigint) => coins.map(({ txid, vout, height }) => ({ txid, vout, value: value.toString(), height, since: chain.medianTime(height - 1) }));
        const row = { ...rowFor('the first of them', []).row, commitments: payments, coins: holding(COIN) };
        // The others hold less. What came of them is as large, and signed by nobody.
        const others = Array.from({ length: 39 }, (_, i) => ({ ...row, script: rowFor(`one of them ${i}`, []).row.script, coins: holding(1000n) }));
        const { unkept, ...own } = padded(rowFor('kept', [COIN]).row, 2_500_000);
        expect(unkept).toBe(true);
        await storage.set(nameOf(receiver), [...others.slice(0, 20), own, ...others.slice(20), row]);
        expect(bytes([...others, row])).toBeGreaterThan(2 * LIMIT);
        chain.down = true;
        const { others: said } = await looked(receiver);

        const stay = await theirs();
        expect(bytes(stay)).toBeLessThanOrEqual(LIMIT);
        expect(bytes(stay)).toBeGreaterThan(LIMIT - bytes([row]) - 1000);
        expect(stay.find((each) => each.script === row.script)).toMatchObject({ commitments: payments, coins: row.coins });
        expect(JSON.stringify((await kept(receiver)).filter((each) => !each.unkept))).toBe(JSON.stringify([own]));
        expect(said.count).toBe(stay.length);
        expect(said.leftNote).toMatch(new RegExp(`\\b${40 - stay.length} more are not on this list`));

        chain.down = false;
        const draft = await claimDrawn(first.address);
        expect(draft.paid).toEqual(money(COIN + 10_000n));
        receiver.allowBroadcast = true;
        expect(await claim(draft)).toEqual({ ok: true, txid: draft.txid });
      }, 60_000);

      it('MONEY: one there was no room for is counted, and is back from its note and can be claimed once another is kept', async () => {
        const address = await opened();
        await paid(address, COIN);
        const [one, two] = [large('one', 999_900, 200n * COIN), large('two', 999_900, 100n * COIN)];
        await storage.set(nameOf(receiver), [one.row, two.row]);
        for (let i = 0; i < 2; i++) {
          const { others } = await looked(receiver);
          expect(others.channels.map((c) => c.address)).toEqual([one.address, two.address]);
          expect(others.leftNote).toMatch(/\b1 more is not on this list/);
          expect(await scripts()).toEqual([one.row.script, two.row.script]);
        }
        expect(await keepChannel(one.address)).toEqual({ ok: true });
        const { own, others } = await looked(receiver);
        expect(own.channels.map((c) => c.address)).toEqual([one.address]);
        expect(others).toMatchObject({ channels: [{ address: two.address }, { address, paid: money(COIN), canClaim: true }], leftNote: null });
        const draft = await claimDrawn(address);
        receiver.allowBroadcast = true;
        expect(await claim(draft)).toEqual({ ok: true, txid: draft.txid });
      }, 60_000);

      it('MONEY: hiding one makes room: the next look has the one that was left out, and it can be claimed', async () => {
        const address = await opened();
        await paid(address, COIN);
        const [one, two] = [large('one', 999_900, 200n * COIN), large('two', 999_900, 100n * COIN)];
        await storage.set(nameOf(receiver), [one.row, two.row]);
        await looked(receiver);
        expect(await scripts()).toEqual([one.row.script, two.row.script]);
        expect(await hideChannel(two.address, true)).toEqual({ ok: true });
        const { others } = await looked(receiver);
        expect(others.channels).toMatchObject([{ address: one.address }, { address, paid: money(COIN), canClaim: true }]);
        const draft = await claimDrawn(address);
        receiver.allowBroadcast = true;
        expect(await claim(draft)).toEqual({ ok: true, txid: draft.txid });
      }, 60_000);

      it('hidden ones go before those that are shown, and those with nothing in them before hidden ones', async () => {
        const [shown, hidden, empty, more] = [
          large('shown', 900_000, 2n * COIN),
          large('hidden', 900_000, 9n * COIN, { hidden: true }),
          large('empty', 900_000, 9n * COIN),
          large('more', 900_000, 3n * COIN),
        ];
        chain.down = true;
        await storage.set(nameOf(receiver), [spentAll(empty.row), hidden.row, shown.row]);
        await looked(receiver);
        expect(await scripts()).toEqual([hidden.row.script, shown.row.script]);
        await storage.set(nameOf(receiver), [...(await kept(receiver)), more.row]);
        await looked(receiver);
        expect(await scripts()).toEqual([shown.row.script, more.row.script]);
      }, 60_000);

      it('one larger than all the room goes alone, and none that comes after it', async () => {
        const [huge, small] = [large('huge', LIMIT + 1, 9n * COIN), large('small', 1500, 2n * COIN)];
        await storage.set(nameOf(receiver), [huge.row, small.row]);
        await looked(receiver);
        expect(await scripts()).toEqual([small.row.script]);
      });

      it('what the look itself writes on them is in the count', async () => {
        chain.down = true;
        await storage.set(nameOf(receiver), [large('half', LIMIT / 2, 3n * COIN).row, large('the other half', LIMIT / 2, 2n * COIN).row]);
        await looked(receiver);
        expect(bytes(await theirs())).toBeLessThanOrEqual(LIMIT);
      });

      it('MONEY: one the person keeps while the look goes on stays', async () => {
        const [one, two, last] = [large('one', 999_900, 9n * COIN), large('two', 999_900, 8n * COIN), large('last', 1500, 2n * COIN)];
        await storage.set(nameOf(receiver), [one.row, two.row, last.row]);
        const { own } = await looked(receiver, false);
        const ask = chain.client.request;
        let keeps: Promise<unknown> | undefined;
        chain.client.request = (async (method: string, params?: unknown[]) => {
          await (keeps ??= keepChannel(last.address));
          return ask(method, params);
        }) as typeof ask;
        await loadStrangers(true, { tip: own.tip });
        expect(await keeps).toEqual({ ok: true });
        const stays = (await kept(receiver)).find((row) => row.script === last.row.script);
        expect(stays).toMatchObject({ commitments: last.row.commitments });
        expect(stays).not.toHaveProperty('unkept');
      });

      it('the page gets a turn between two that are measured', async () => {
        chain.down = true;
        await storage.set(nameOf(receiver), ['one', 'two', 'three'].map((name) => large(name, 1500, 2n * COIN).row));
        const seen: string[] = [];
        let took = 0;
        const now = performance.now.bind(performance);
        const stringify = JSON.stringify;
        const spies = [
          vi.spyOn(performance, 'now').mockImplementation(() => now() + took),
          vi.spyOn(JSON, 'stringify').mockImplementation((value: unknown, replacer?: (number | string)[] | null, space?: string | number) => {
            if ((value as Partial<Row> | null)?.unkept) {
              took += 40;
              seen.push('one');
              setTimeout(() => seen.push('turn'), 0);
            }
            return stringify(value, replacer, space);
          }),
        ];
        try {
          as(receiver);
          expect(await loadStrangers(true, { tip: null })).toMatchObject({ ok: true });
        } finally {
          spies.forEach((spy) => spy.mockRestore());
        }
        expect(seen.filter((each) => each === 'one')).toHaveLength(3);
        expect(seen.join(' ')).not.toContain('one one');
      });

      it('the one the person is on stays, and goes once they are not', async () => {
        const [one, two, last] = [large('one', 999_900, 9n * COIN), large('two', 999_900, 8n * COIN), large('last', 1500, 2n * COIN)];
        await storage.set(nameOf(receiver), [one.row, two.row, last.row]);
        const { own } = await looked(receiver, false);
        const look = (opened: string | null) => loadStrangers(true, { tip: own.tip, opened: () => opened });
        expect(await look(last.address)).toMatchObject({ count: 3, leftNote: null });
        expect(await scripts()).toHaveLength(3);
        expect(await look(null)).toMatchObject({ count: 2, leftNote: expect.stringMatching(/\b1 more is not on this list/) });
        expect(await scripts()).toEqual([one.row.script, two.row.script]);
      });
    });

    describe('takes a phone long to check, so the page gets a turn in between', () => {
      /** The app closed and opened again, so that it remembers nothing. `seen` has each signature checked, each payment
       *  weighed or read, and each turn the page got after one; each takes longer here than the page may stand still.
       *  `at` is done at each. */
      async function opensAgain(at: (checked: number) => void = () => {}) {
        const again = await restarted();
        const [p2sh, engine] = [await import('../services/chain/p2sh'), await import('../services/chain/channel')];
        const { verifyP2shSignature } = p2sh;
        const { weigh, readCommitment } = engine;
        const seen: ('signature' | 'payment' | 'turn')[] = [];
        let took = 0;
        const now = performance.now.bind(performance);
        const works = <A extends unknown[], R>(what: 'signature' | 'payment', real: (...args: A) => R) => (...args: A): R => {
          took += 40;
          seen.push(what);
          setTimeout(() => seen.push('turn'), 0);
          at(count('signature'));
          return real(...args);
        };
        const count = (what: string) => seen.filter((each) => each === what).length;
        const spies = [
          vi.spyOn(performance, 'now').mockImplementation(() => now() + took),
          vi.spyOn(p2sh, 'verifyP2shSignature').mockImplementation(works('signature', verifyP2shSignature)),
          vi.spyOn(engine, 'weigh').mockImplementation(works('payment', weigh)),
          vi.spyOn(engine, 'readCommitment').mockImplementation(works('payment', readCommitment)),
        ];
        restore = () => spies.forEach((spy) => spy.mockRestore());
        /** The most of them one after the other, with no turn between; and it begins anew. */
        const longest = () => Math.max(...seen.splice(0).join(' ').split('turn').map((part) => part.trim().split(/ +/).filter(Boolean).length));
        const tip = async () => {
          const own = await again.loadChannels();
          if (!own.ok) throw new Error(own.message);
          return own.tip;
        };
        return { again, seen, count, longest, tip };
      }
      let restore = () => {};
      afterEach(() => restore());

      /** Seven payments, each on two coins all of them spend and one of its own, so that none stands for another. */
      function seven(name: string) {
        const who = signer(name);
        const [a, b, ...rest] = Array.from({ length: 9 }, () => who.gives(COIN));
        const all = rest.map((coin, i) => who.signs([a, b, coin], money(COIN + BigInt(i) * 1000n)));
        const notes = all.map(who.writes);
        return { ...who, all, notes };
      }

      it.each([
        ['one that is not kept', false],
        ['one that is', true],
      ])('of %s: of those on the phone, of those that come, and at a claim; and none is checked a second time', async (_, isKept) => {
        const { address, notes } = seven(`slowly, ${isKept}`);
        fakeRelays.given(notes.slice(0, 3));
        await channelsOf(receiver);
        if (isKept) await keepChannel(address);
        as(receiver);
        const { again, count, longest, tip } = await opensAgain();
        const reads = (ask: boolean) => (isKept ? again.loadChannels(ask) : again.loadStrangers(ask, { tip: null }));

        await reads(false);
        expect(count('signature')).toBe(9);
        expect(longest()).toBe(1);
        await reads(false);
        expect(count('signature')).toBe(0);
        longest();

        fakeRelays.given(notes.slice(3, 6));
        // Of a kept channel only the note under its name is asked for with the own ones, the others by its payer.
        if (isKept) await again.loadStrangers(true, { tip: await tip() });
        else await reads(true);
        expect(count('signature')).toBe(9);
        expect(longest()).toBe(1);
        expect(await stored()).toHaveLength(6);

        fakeRelays.given(notes.slice(6));
        expect(await again.quoteClaim(address)).toMatchObject({ ok: true, draft: { paid: money(COIN + 6000n) } });
        // Once each: what was paid just now, and it alone.
        expect(count('signature')).toBe(3);
        const [first] = (await reads(false) as { channels: ChannelView[] }).channels;
        expect(first).toMatchObject({ address, paid: money(COIN + 6000n) });
        expect(count('signature')).toBe(3);
      }, 60_000);

      it('MONEY: one on the phone that its payer did not sign pays nothing, at the first read and at each after', async () => {
        const { script, gives, signs } = signer('not signed');
        const [one, two] = [gives(COIN), gives(5n * COIN)];
        const good = signs([one], money(COIN / 2n));
        const bad = signs([two], money(4n * COIN));
        // Both have the same script; the larger has one byte of its signature another.
        const byte = bad.senderSigs[0].slice(20, 22) === '00' ? '01' : '00';
        const changed = { ...bad, senderSigs: [`${bad.senderSigs[0].slice(0, 20)}${byte}${bad.senderSigs[0].slice(22)}`] };
        const { row } = rowFor('not signed', []);
        await storage.set(nameOf(receiver), [{ ...row, script: bytesToHex(script), commitments: [changed, good] }]);
        as(receiver);
        const { again, count, tip } = await opensAgain();
        const at = await tip();
        for (const ask of [true, false, false]) expect(await again.loadStrangers(ask, { tip: at })).toMatchObject({ channels: [{ paid: money(COIN / 2n) }] });
        expect(count('signature')).toBe(2);
        // The payment as it was signed is another one, and is not refused for it.
        fakeRelays.given([signer('not signed').writes(bad, 0)]);
        expect(await again.loadStrangers(true, { tip: at })).toMatchObject({ channels: [{ paid: money(4n * COIN) }] });
      }, 60_000);

      it('a page that was left has no more of them checked, and what was not is checked by the next', async () => {
        const { address, notes } = seven('left');
        fakeRelays.given(notes);
        as(receiver);
        let isLeft = false;
        let leavesAfter = 4;
        const { again, count, tip } = await opensAgain((checked) => (isLeft ||= checked === leavesAfter));
        const at = await tip();
        await expect(again.loadStrangers(true, { tip: at, isLeft: () => isLeft })).rejects.toThrow('left');
        expect(count('signature')).toBe(4);
        expect(await kept(receiver)).toEqual([]);
        [isLeft, leavesAfter] = [false, Infinity];
        expect(await again.loadStrangers(true, { tip: at })).toMatchObject({ channels: [{ address, paid: money(COIN + 6000n) }] });
        // The first payment is known, the second begins again.
        expect(count('signature')).toBe(4 + 18);
      }, 60_000);

      it("MONEY: a page that was left ends no look at the person's own before what came is on the phone", async () => {
        const address = await opened();
        await paid(address, COIN);
        await channelsOf(receiver);
        await keepChannel(address);
        const before = await stored();
        await paid(address, COIN);
        const [signed] = await signedHere();
        expect(before).not.toContain(signed);
        as(receiver);
        let isLeft = false;
        const { again } = await opensAgain((checked) => (isLeft ||= checked === 1));
        await expect(again.loadChannels(true, null, () => isLeft)).rejects.toThrow('left');
        expect(await stored()).toContain(signed);
      }, 60_000);

      it('MONEY: nor before the relays are told of a payment none of them has', async () => {
        const address = await opened();
        await paid(address, COIN);
        const [signed] = await signedHere();
        fakeRelays.lose(held());
        expect(fakeRelays.notes()).toEqual([]);
        as(payer);
        let isLeft = false;
        const { again } = await opensAgain((checked) => (isLeft ||= checked === 1));
        await expect(again.loadChannels(true, null, () => isLeft)).rejects.toThrow('left');
        expect(says(held()).partialTxHex).toBe(signed);
      }, 60_000);

      it('none is checked of a payment on coins the chain has not shown', async () => {
        const { signs, writes, gives } = signer('on no coin');
        gives(COIN);
        const none = { txid: 'ab'.repeat(32), vout: 0, valueSats: COIN, height: 5 };
        fakeRelays.given([writes(signs([none], money(COIN / 2n)), 0)]);
        as(receiver);
        const { again, count, tip } = await opensAgain();
        expect(await again.loadStrangers(true, { tip: await tip() })).toMatchObject({ channels: [{ paid: money(0n) }] });
        expect(count('signature')).toBe(0);
      });

      it('MONEY: what was worked out ahead does not count where the row is another by the time it is written', async () => {
        const { script, gives, signs, writes } = signer('meanwhile');
        const satori = gives(5_000n, 'SATORI');
        const [less, more] = [1_000n, 4_000n].map((amount) => signs([satori], money(0n, { SATORI: amount })));
        const { row } = rowFor('meanwhile', []);
        const rows = (steps?: Row['steps']): Row[] => [{ ...row, script: bytesToHex(script), commitments: [less], ...(steps ? { steps } : {}) }];
        await storage.set(nameOf(receiver), rows());
        fakeRelays.given([writes(more, 0)]);
        const ask = chain.client.request;
        chain.client.request = ((method: string, params?: unknown[]) => (method === ELECTRUM_METHODS.assetGetMeta ? Promise.reject(new Error('timeout')) : ask(method, params))) as typeof ask;
        as(receiver);
        let learnt: Promise<void> | null = null;
        // While the first is checked another look learns how the asset divides: only so can both be read.
        const { again, tip } = await opensAgain(() => void (learnt ??= storage.set(nameOf(receiver), rows({ SATORI: '1' }))));
        await again.loadStrangers(true, { tip: await tip() });
        expect(learnt).not.toBeNull();
        expect(await stored()).toEqual([more.partialTxHex]);
      }, 60_000);
    });
  });

  describe('one the chain does not answer for', () => {
    /** The requests for the coins of these are never answered. */
    function neverAnswers(scripts: Uint8Array[]) {
      const silent = new Set(scripts.map(lockHash));
      const ask = chain.client.request;
      const never = new Promise(() => {});
      chain.client.request = ((method: string, params?: unknown[]) => (silent.has((params as string[])?.[0]) ? never : ask(method, params))) as typeof ask;
    }
    /** How many seconds of the clock `work` took. */
    async function secondsOf(work: Promise<unknown>): Promise<number> {
      let ended = false;
      void work.finally(() => (ended = true)).catch(() => undefined);
      let seconds = 0;
      for (; !ended && seconds < 200; seconds++) await vi.advanceTimersByTimeAsync(1000);
      return seconds;
    }
    const looksNow = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    /** Five more than are read at once, the first four never answered for, each with a coin and a payment. */
    async function nine() {
      const all = Array.from({ length: 9 }, (_, i) => rowFor(`slow ${i}`, [BigInt(100 - i) * COIN], { commitments: SOME }));
      await storage.set(nameOf(receiver), all.map(({ row }) => row));
      return { all, slow: all.slice(0, 4), rest: all.slice(4), locks: (of: typeof all) => of.map(({ script }) => lockHash(script)) };
    }

    it('is waited for 20 seconds, then those behind it are read in the same look; it stays as it was, and is counted as not looked up', async () => {
      const { all, slow, rest } = await nine();
      const before = await kept(receiver);
      const more = chain.give(bytesToHex(p2shOutputScript(rest[0].script)), COIN);
      neverAnswers(slow.map(({ script }) => script));
      as(receiver);
      const own = await loadChannels();
      if (!own.ok) throw new Error(own.message);
      looksNow();
      const loading = loadStrangers(true, { tip: own.tip });
      const seconds = await secondsOf(loading);
      expect(seconds).toBeGreaterThanOrEqual(20);
      // Not once for each of the four.
      expect(seconds).toBeLessThan(40);
      const others = await loading;
      if (!others.ok) throw new Error(others.message);
      expect(others.channels.map((c) => [c.address, c.fresh])).toEqual(all.map(({ address }, i) => [address, i > 3]));
      expect(others.channels[4].holds).toEqual(money(96n * COIN + more.value));
      // Said of those that were slow, and nothing of many.
      expect(others.leftNote).toMatch(/^4 channels opened to you by others took too long/);
      expect(others.count).toBe(9);
      const after = await kept(receiver);
      expect(after.slice(0, 4)).toMatchObject(before.slice(0, 4));
    });

    it('one with no coin and no payment is not taken for empty, and one not on the phone is not taken up', async () => {
      const [row, note] = [rowFor('slow and empty', [COIN]), rowFor('slow and new', [COIN])];
      await storage.set(nameOf(receiver), [{ ...row.row, coins: [] }]);
      fakeRelays.given([note.says(1_800_000_000)]);
      neverAnswers([row.script, note.script]);
      looksNow();
      const loading = looked(receiver);
      await secondsOf(loading);
      const { others } = await loading;
      expect((await kept(receiver)).map((each) => each.script)).toEqual([row.row.script]);
      expect(others.leftNote).toMatch(/^2 channels opened to you by others took too long/);
    });

    it('is said apart from those there was no place for', async () => {
      const all = Array.from({ length: 52 }, (_, i) => rowFor(`one of many ${i}`, [COIN]));
      fakeRelays.given(all.map(({ says }, i) => says(1_800_000_000 + i)));
      neverAnswers([all[51].script]);
      looksNow();
      const loading = looked(receiver);
      await secondsOf(loading);
      expect((await loading).others.leftNote).toMatch(/^There is no room .* 2 more are not on this list\. One channel somebody opened to you took too long/);
    }, 60_000);

    it('and one on the next page as well: the two are said in one sentence', async () => {
      const all = Array.from({ length: 52 }, (_, i) => rowFor(`on two pages ${i}`, [BigInt(100 - i) * COIN]));
      await storage.set(nameOf(receiver), all.map(({ row }) => row));
      neverAnswers([all[0].script, all[51].script]);
      looksNow();
      const first = looked(receiver);
      await secondsOf(first);
      const { own, others } = await first;
      expect(others.leftNote).toMatch(/^One channel somebody opened to you took too long/);
      const next = loadStrangers('more', { tip: own.tip, last: others, most: 100 });
      await secondsOf(next);
      expect(await next).toMatchObject({ more: 0, leftNote: expect.stringMatching(/^2 channels opened to you by others took too long to read\. They [^.]*\. Look again later\.$/) });
    }, 60_000);

    it('nothing more of it is asked once the time is over', async () => {
      const { script, row } = rowFor('many coins', Array.from({ length: 40 }, () => COIN));
      await storage.set(nameOf(receiver), [{ ...row, coins: [] }]);
      as(receiver);
      const own = await loadChannels();
      if (!own.ok) throw new Error(own.message);
      looksNow();
      const ask = chain.client.request;
      let asked = 0;
      // Four at once, and four seconds each: half of them in the time there is.
      chain.client.request = (async (method: string, params?: unknown[]) => {
        if (method === ELECTRUM_METHODS.txGet) {
          asked++;
          await new Promise((done) => setTimeout(done, 4000));
        }
        return ask(method, params);
      }) as typeof ask;
      await secondsOf(loadStrangers(true, { tip: own.tip }));
      const then = asked;
      expect(then).toBeGreaterThan(15);
      expect(then).toBeLessThan(30);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(asked).toBe(then);
      expect((await kept(receiver))[0]).toMatchObject({ script: bytesToHex(script), coins: [] });
    });

    it('nor for the step of an asset in it', async () => {
      const { script, row } = rowFor('some assets', [COIN]);
      for (const name of ['SATORI', 'JUNK', 'MORE']) chain.give(bytesToHex(p2shAssetScript(script, name, 5n, EVRMORE_MAINNET)), 0n);
      await storage.set(nameOf(receiver), [row]);
      const ask = chain.client.request;
      const never = new Promise(() => {});
      let asked = 0;
      chain.client.request = ((method: string, params?: unknown[]) => {
        if (method !== ELECTRUM_METHODS.assetGetMeta) return ask(method, params);
        asked++;
        return never;
      }) as typeof ask;
      looksNow();
      const loading = looked(receiver);
      expect(await secondsOf(loading)).toBeLessThan(40);
      const { others } = await loading;
      expect(others).toMatchObject({ channels: [{ fresh: false }], relayNote: null, leftNote: expect.stringMatching(/^One channel somebody opened to you took too long/) });
      // As it was: what was read of it without the steps is not taken in.
      expect(others.channels[0].holds).toEqual(money(COIN));
      expect(asked).toBe(1);
    });

    describe('and whose server closed the connection', () => {
      /** The client as the app has it: what it is doing is on the object itself, and who asks while it connects waits for
       *  that. `opens` is how it connects. */
      class Connection implements ElectrumClient {
        open = false;
        opened = 0;
        connecting: Promise<void> | null = null;
        constructor(private readonly opens: () => Promise<void>) {}
        async connect(): Promise<void> {
          this.connecting ??= this.start();
          return this.connecting;
        }
        private async start(): Promise<void> {
          this.opened++;
          await this.opens();
          this.open = true;
          this.connecting = null;
        }
        async request<T>(method: string, params?: unknown[]): Promise<T> {
          if (!this.open) throw new Error('electrum-not-connected');
          return chain.client.request<T>(method, params);
        }
        close(): void {
          this.open = false;
        }
        isConnected(): boolean {
          return this.open;
        }
        endpoint(): string | null {
          return null;
        }
      }
      /** The receiver's wallet on that connection, its own channels looked at, and the connection closed since. */
      async function closedSince(opens: () => Promise<void>) {
        const all = Array.from({ length: 6 }, (_, i) => rowFor(`after it closed ${i}`, [COIN]));
        await storage.set(nameOf(receiver), all.map(({ row }) => row));
        const real = receiver.channelAccess.bind(receiver);
        const access = vi.spyOn(receiver, 'channelAccess');
        const shared = new Connection(() => Promise.resolve());
        access.mockImplementation(async () => ({ ...(await real()), client: shared }));
        undo = () => access.mockRestore();
        await shared.connect();
        as(receiver);
        const own = await loadChannels();
        if (!own.ok) throw new Error(own.message);
        shared.close();
        Object.assign(shared, { opened: 0, opens });
        return { shared, look: () => loadStrangers(true, { tip: own.tip }) };
      }
      let undo = () => {};
      afterEach(() => undo());

      it('it is opened once, for the whole app: none of them has one of its own', async () => {
        const { shared, look } = await closedSince(() => new Promise((done) => setTimeout(done, 5)));
        const others = await look();
        expect(others).toMatchObject({ ok: true, count: 6, chainNote: null, relayNote: null });
        expect(others.ok && others.channels.every((c) => c.fresh)).toBe(true);
        expect([shared.isConnected(), shared.opened]).toEqual([true, 1]);
      });

      it('one that is never opened is waited for no longer than the rest', async () => {
        const { look } = await closedSince(() => new Promise(() => {}));
        looksNow();
        const loading = look();
        // Four at once, and there are six.
        expect(await secondsOf(loading)).toBeLessThan(60);
        expect(await loading).toMatchObject({ ok: true, count: 6, leftNote: expect.stringMatching(/^6 channels opened to you by others took too long/) });
      });
    });

    it("the person's own are waited for as long as the server is", async () => {
      const { address, script, row } = rowFor('kept and slow', [COIN]);
      await storage.set(nameOf(receiver), [{ ...row, unkept: undefined }]);
      const ask = chain.client.request;
      chain.client.request = (async (method: string, params?: unknown[]) => {
        if (params?.[0] === lockHash(script)) await new Promise((done) => setTimeout(done, 30_000));
        return ask(method, params);
      }) as typeof ask;
      looksNow();
      const loading = looked(receiver);
      expect(await secondsOf(loading)).toBeGreaterThanOrEqual(30);
      expect((await loading).own).toMatchObject({ channels: [{ address, fresh: true }], chainNote: null });
    });

    it('is asked for after those a look that was cut short did not come to, and after a look that ended too', async () => {
      const { slow, rest, locks } = await nine();
      neverAnswers(slow.map(({ script }) => script));
      as(receiver);
      const own = await loadChannels();
      if (!own.ok) throw new Error(own.message);
      looksNow();
      const asked = looksUp();
      // The app is closed ten seconds into the look.
      void loadStrangers(true, { tip: own.tip }).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(asked()).toEqual(locks(slow));
      const left = await kept(receiver);
      vi.useRealTimers();
      const again = await restarted();
      looksNow();
      const next = again.loadStrangers(true, { tip: own.tip });
      await vi.advanceTimersByTimeAsync(0);
      await secondsOf(next);
      expect(left.filter((row) => row.looked)).toHaveLength(4);
      expect(asked()).toEqual([...locks(rest), ...locks(slow)]);
      const last = again.loadStrangers(true, { tip: own.tip });
      await secondsOf(last);
      expect(asked()).toEqual([...locks(rest), ...locks(slow)]);
    });
  });

  it("the mark on a payer's row says nothing, and goes", async () => {
    const address = await opened();
    await storage.set(nameOf(payer), (await kept(payer)).map((row) => ({ ...row, unkept: true })));
    expect((await channelsOf(payer, false)).map((c) => [c.address, c.unkept])).toEqual([[address, false]]);
    expect(await rowOf(payer, address)).not.toHaveProperty('unkept');
  });
});

describe('a flood of notes from strangers', () => {
  const NOW = 1_800_000_000;
  const stranger = (i: number) => sha256(new TextEncoder().encode(`a stranger ${i}`));
  /** `count` notes to `to`, each from another key and on a channel of its own, dated a second apart from `from` on. */
  function flood(to: LiveWalletService, count: number, from = NOW) {
    return Array.from({ length: count }, (_, i) => {
      const secret = stranger(i);
      const script = channelScript({ senderPubkey: secp256k1.getPublicKey(secret, true), receiverPubkey: hexToBytes(keyOf(to)), timeout: timeoutOfDays(30) });
      const address = p2shAddress(script, EVRMORE_MAINNET);
      const content = JSON.stringify({ v: 1, blockchain: 'evrmore_mainnet', script: bytesToHex(script) });
      return { address, script, note: sealNote({ kind: KIND.CHANNEL_PAYMENT, name: address, to: keyOf(to), content, at: from + i }, secret) };
    });
  }
  /** The channels' locks in the order the chain is asked for them. */
  function looksUp(): string[] {
    const asked: string[] = [];
    const ask = chain.client.request;
    chain.client.request = ((method: string, params?: unknown[]) => {
      if (method === ELECTRUM_METHODS.listUnspent) asked.push((params as string[])[0]);
      return ask(method, params);
    }) as typeof ask;
    return asked;
  }
  const lockHash = (script: Uint8Array) => scriptToElectrumScripthash(p2shOutputScript(script));

  it('has its 50 newest looked up and no more, and how many were not is said', async () => {
    const all = flood(receiver, 53);
    fakeRelays.behind = all.map(({ note }) => note);
    // Money on the newest that is left out, and on the oldest that is not.
    for (const i of [2, 3]) chain.give(bytesToHex(p2shOutputScript(all[i].script)), COIN);
    const asked = looksUp();
    const { others } = await looked(receiver);
    expect(others.channels.map((c) => c.address)).toEqual([all[3].address]);
    expect(new Set(asked)).toEqual(new Set(all.slice(3).map(({ script }) => lockHash(script))));
    expect(others.leftNote).toMatch(/\b3 more are not on this list/);
    // On the phone now, it is one of them no longer.
    expect((await looked(receiver)).others.leftNote).toMatch(/\b2 more are not on this list/);
    fakeRelays.behind = fakeRelays.behind.slice(3);
    expect((await looked(receiver)).others.relayNote).toBeNull();
  });

  it('never keeps out, nor goes before, what the phone keeps and what my own notes name', async () => {
    const address = await opened();
    await paid(address, COIN);
    const mine = hexToBytes((await kept(payer))[0].script as string);
    await wipe(payer);
    const [theirs, ...rest] = flood(payer, 61);
    chain.give(bytesToHex(p2shOutputScript(theirs.script)), COIN);
    fakeRelays.behind = [theirs.note];
    await channelsOf(payer);
    // The phone knows the one that pays it; its own it has only from its note, older than all the others.
    await storage.set(nameOf(payer), (await kept(payer)).filter((row) => row.script === bytesToHex(theirs.script)));
    fakeRelays.behind = [theirs, ...rest].map(({ note }) => note);
    const asked = looksUp();
    const { own, others } = await looked(payer);
    expect(own.channels.map((c) => c.address)).toEqual([address]);
    expect(others.channels.map((c) => c.address)).toEqual([theirs.address]);
    expect([...new Set(asked)].slice(0, 2)).toEqual([lockHash(mine), lockHash(theirs.script)]);
    expect(new Set(asked).size).toBe(52);
    expect(others.leftNote).toMatch(/\b10 more are not on this list/);
  });
});

describe('more sent to this wallet than the relays give at once', () => {
  /** A stranger's notes to the receiver, as many as a relay gives at once, dated now. */
  const flooded = () => fakeRelays.given(manyNotes(keyOf(receiver), 500, 'a', KIND.CHANNEL_PAYMENT));
  async function look(who = receiver, ask = true) {
    const { own, others } = await looked(who, ask);
    return { cut: others.cut, channels: [...own.channels, ...others.channels] };
  }
  const NOW = 1_800_000_000;

  it('is said by the list of what was asked, to the one it was sent to, and not of what the phone alone holds', async () => {
    await opened();
    expect(await look()).toMatchObject({ cut: false, channels: [{ role: 'receiver' }] });
    flooded();
    expect((await look()).cut).toBe(true);
    expect((await look(receiver, false)).cut).toBe(false);
    expect((await look(payer)).cut).toBe(false);
  });

  it.each(['both silent', 'one silent, the other not full'])('is not said of relays that did not answer: %s', async (which) => {
    flooded();
    if (which === 'both silent') fakeRelays.down = true;
    else fakeRelays.silent = true;
    expect((await look()).cut).toBe(false);
  });

  it('a new channel of a payer the person kept a channel of is listed all the same, and it is said', async () => {
    phoneClock(NOW);
    const one = await opened(30);
    await look();
    await keepChannel(one);
    const two = await opened(60);
    await paid(two, COIN);
    phoneClock(NOW + 60);
    flooded();
    const loaded = await look();
    expect(loaded.cut).toBe(true);
    expect(loaded.channels.map((c) => [c.address, c.paid.coin])).toEqual([[one, 0n], [two, COIN]]);
  });

  // What the list tells a person to ask for.
  it.each([['paid on', COIN], ['opened, with nothing paid yet', 0n]])('a channel of a payer it does not know, %s, is behind them until a payment is made on it now', async (_, before) => {
    phoneClock(NOW);
    const address = await opened();
    if (before > 0n) await paid(address, before);
    phoneClock(NOW + 60);
    flooded();
    expect(await look()).toMatchObject({ cut: true, channels: [] });
    // The payer's phone has nothing to send again, and what it told again would be dated just after the last.
    expect((await view(payer, address)).unpublished).toBe(false);
    await publishAgain(address);
    expect(await look()).toMatchObject({ cut: true, channels: [] });
    phoneClock(NOW + 120);
    await paid(address, COIN);
    expect(await look()).toMatchObject({ cut: true, channels: [{ address, paid: money(before + COIN), canClaim: true }] });
  });

  describe.each([['kept', true], ['not kept', false]])('MONEY: a later payment of a payer this phone knows, %s, is listed and can be claimed, though 500 newer notes came from', (_, isKept) => {
    const others = ['a stranger whose channel is on the list', 'another payer who is kept'];
    /** Their channel is on the receiver's list: a look found it, or the phone had it from before. */
    async function listed(who: string, other: ReturnType<typeof otherPayer>) {
      chain.give(bytesToHex(p2shOutputScript(other.script)), COIN);
      if (who === others[0]) fakeRelays.given([other.says(NOW - 100)]);
      else
        await storage.set(nameOf(receiver), [
          ...(await kept(receiver)),
          { script: bytesToHex(other.script), hidden: false, createdAt: new Date(0).toISOString(), commitments: [], coins: [] },
        ]);
      expect((await look()).channels.map((c) => c.address)).toContain(other.address);
    }
    /** A channel the receiver has seen with nothing paid, then a payment on it, and 500 newer notes of `other`, who is
     *  listed, as each of `more` is. It gives the payment's note. */
    async function crowded(who: string, more: { who: string; other: ReturnType<typeof otherPayer> }[] = []) {
      phoneClock(NOW);
      const address = await opened();
      const other = otherPayer('the crowd', keyOf(receiver));
      for (const each of [{ who, other }, ...more]) await listed(each.who, each.other);
      expect(await view(receiver, address)).toMatchObject({ paid: money(0n), canClaim: false });
      if (isKept) await keepChannel(address);
      await paid(address, COIN);
      const note = given().at(-1)!;
      phoneClock(NOW + 1000);
      fakeRelays.given(crowd(other.key, keyOf(receiver), NOW + 60));
      return { address, note, other };
    }
    /** The payment is on the list, and its claim is of all of it. */
    async function comes(address: string) {
      expect((await look()).channels.find((c) => c.address === address)).toMatchObject({ paid: money(COIN), canClaim: true });
      expect(await claimDrawn(address)).toMatchObject({ paid: money(COIN), note: null });
    }

    it.each(others)('%s', async (who) => {
      await comes((await crowded(who)).address);
    });

    it('one of them, and though 500 fresh keys wrote under the very name of its note, each newer than the payment', async () => {
      const { address, note } = await crowded(others[0]);
      const names = [underName(note)];
      const fresh = (i: number) => bytesToHex(sha256(new TextEncoder().encode(`fresh ${i}`)));
      fakeRelays.given(Array.from({ length: 500 }, (_, i) => junkNote(fresh(i), keyOf(receiver), names, NOW + 100 + i, KIND.CHANNEL_PAYMENT)));
      await comes(address);
    });

    it('one of them, and though the payers of other listed channels, kept and unkept, wrote one note each under every other’s name', async () => {
      const more = [others[1], others[0], others[1]].map((who, i) => ({ who, other: otherPayer(`listed ${i}`, keyOf(receiver)) }));
      const { address, note, other } = await crowded(others[0], more);
      const all = [other, ...more.map((each) => each.other)];
      const names = [underName(note), ...all.map((each) => underName(each.says(0)))];
      for (const [i, each] of all.entries())
        fakeRelays.given(names.flatMap((name, n) => (n === i + 1 ? [] : [junkNote(each.key, keyOf(receiver), [name], NOW + 700 + n, KIND.CHANNEL_PAYMENT)])));
      await comes(address);
    });

    it('one of them, and though they wrote 500 more that name its note second, each under a fresh first name', async () => {
      const { address, note, other } = await crowded(others[0]);
      fakeRelays.given(crowd(other.key, keyOf(receiver), NOW + 100, (i) => [`fresh ${i}`, underName(note)]));
      await comes(address);
    });

    it('one of them, with more channels than one question holds: each is asked for', async () => {
      const { address, other } = await crowded(others[0]);
      const lots = Array.from({ length: 21 }, (_, i) => otherPayer(`of many ${i}`, keyOf(receiver)));
      for (const each of lots) chain.give(bytesToHex(p2shOutputScript(each.script)), COIN);
      const row = (each: (typeof lots)[number]) => ({ script: bytesToHex(each.script), hidden: false, createdAt: new Date(0).toISOString(), commitments: [], coins: [] });
      // The one that was paid on is last: in the last question there is.
      await storage.set(nameOf(receiver), [...lots.map(row), ...(await kept(receiver)).reverse()]);
      fakeRelays.calls = [];
      await comes(address);
      const asked = new Set(fakeRelays.calls.flatMap((call) => ('read' in call ? (call.read.named ?? []) : [])).map(({ from, d }) => `${from} ${d}`));
      const names = [other, ...lots].map((each) => `${each.key} ${underName(each.says(0))}`);
      expect([...asked]).toEqual(expect.arrayContaining(names));
    });
  });

  it.each(['its payer', 'this wallet'])('a claim is not said to lack a relay’s answer because %s wrote 500 other notes', async (who) => {
    phoneClock(NOW);
    const address = await opened();
    await paid(address, COIN);
    await look();
    phoneClock(NOW + 1000);
    const [writer, to] = who === 'its payer' ? [payer, receiver] : [receiver, payer];
    fakeRelays.given(crowd(keyOf(writer), keyOf(to), NOW + 60));
    expect(await claimDrawn(address)).toMatchObject({ paid: money(COIN), note: null });
  });

  it('changes no word of a claim, nor what it takes', async () => {
    const address = await opened();
    await paid(address, COIN);
    await look();
    const before = await claimDrawn(address);
    flooded();
    expect(await claimDrawn(address)).toEqual(before);
    expect(before.note).toBeNull();
  });
});

describe('several channels are read from the chain at once', () => {
  const LIST = ELECTRUM_METHODS.listUnspent;
  const HEADER = 'blockchain.block.header';
  const hashOf = (row: Record<string, unknown>) => scriptToElectrumScripthash(p2shOutputScript(hexToBytes(row.script as string)));
  const give = (row: Record<string, unknown>, coin: bigint) => chain.give(bytesToHex(p2shOutputScript(hexToBytes(row.script as string))), coin);
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  /** Six channels of 1 to 6 coins, in this order on the phone, which has not looked at the chain since. */
  async function six(): Promise<string[]> {
    const addresses: string[] = [];
    for (let i = 1; i <= 6; i++) addresses.push(await opened(i, money(BigInt(i) * COIN)));
    return addresses;
  }
  /** Each request is answered once `first` has let it go; one it throws for is not answered. */
  function answersAfter(first: (method: string, param: unknown) => unknown) {
    const ask = chain.client.request;
    chain.client.request = (async (method: string, params: unknown[] = []) => {
      await first(method, params[0]);
      return ask(method, params);
    }) as typeof ask;
  }
  /** The channels asked for first are answered last. */
  const lastFirst = () => {
    let asked = 0;
    answersAfter((method) => method === LIST && wait(30 - 5 * (asked++ % 6)));
  };

  it.each(['the list of its coins', "a coin's transaction", 'the header of a block'])('one that hangs at %s holds up no other, and keeps the row it had', async (what) => {
    await six();
    await channelsOf(payer);
    const before = await kept(payer);
    // New money in each, that of the second in a block far from the others' and from the tip.
    const others = before.filter((_, i) => i !== 1);
    others.forEach((row) => give(row, COIN));
    chain.mine(20);
    const coin = give(before[1], COIN);
    chain.mine(20);
    const height = chain.height - 20;
    expect(coin.height).toBe(height);
    const hangs = (method: string, param: unknown) =>
      what === 'the list of its coins' ? method === LIST && param === hashOf(before[1])
      : what === "a coin's transaction" ? param === coin.txid
      : method === HEADER && param === height - 1;
    let end = () => {};
    const hung = new Promise((_, fail) => (end = () => fail(new Error('request timeout'))));
    hung.catch(() => undefined);
    const waits: string[] = [];
    const listed = new Set<unknown>();
    answersAfter((method, param) => {
      if (method === LIST) listed.add(param);
      if (!hangs(method, param)) return undefined;
      waits.push(method);
      return hung;
    });
    const loading = channelsOf(payer);
    // All the others are looked up while it hangs: more of them than are read at once.
    await vi.waitFor(() => expect([waits.length, listed.size]).toEqual([1, 6]));
    await wait(20);
    end();
    const shown = await loading;
    expect(shown.map((c) => [c.fresh, c.holds.coin / COIN])).toEqual([[true, 2n], [false, 2n], [true, 4n], [true, 5n], [true, 6n], [true, 7n]]);
    const after = await kept(payer);
    expect(after[1]).toEqual(before[1]);
    expect(after.map((row) => (row.coins as unknown[]).length)).toEqual([2, 1, 2, 2, 2, 2]);
  });

  it('no more than four at a time, and no more than sixteen requests in all', async () => {
    for (let i = 1; i <= 6; i++) {
      await opened(i, money(BigInt(i) * COIN));
      // Its next block far from this one: no header is of two channels.
      chain.mine(15);
    }
    for (const row of await kept(payer)) {
      for (let i = 0; i < 6; i++) give(row, COIN + BigInt(i));
      chain.mine(15);
    }
    let out = 0;
    let most = 0;
    let lists = 0;
    let mostLists = 0;
    const ask = chain.client.request;
    chain.client.request = (async (method: string, params?: unknown[]) => {
      most = Math.max(most, ++out);
      if (method === LIST) mostLists = Math.max(mostLists, ++lists);
      await wait(2);
      out--;
      if (method === LIST) lists--;
      return ask(method, params);
    }) as typeof ask;
    expect((await channelsOf(payer)).map((c) => c.fresh)).toEqual(Array(6).fill(true));
    expect(mostLists).toBe(4);
    expect(most).toBe(16);
  });

  it('the rows are written once, when the last of them has been read', async () => {
    await six();
    const steps: string[] = [];
    lastFirst();
    const ask = chain.client.request;
    chain.client.request = (async (method: string, params?: unknown[]) => {
      const answer = await ask(method, params);
      steps.push('read');
      return answer;
    }) as typeof ask;
    const set = vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
      if (key === nameOf(payer)) steps.push('written');
      return TestStorage.prototype.set.call(storage, key, value);
    });
    await channelsOf(payer);
    set.mockRestore();
    expect(steps.filter((step) => step === 'written')).toHaveLength(1);
    expect(steps.at(-1)).toBe('written');
    expect((await kept(payer)).map((row) => (row.coins as unknown[]).length)).toEqual(Array(6).fill(1));
  });

  it('the list, the rows and what the relays are told are the same whoever answers first', async () => {
    phoneClock(chain.clock);
    const addresses = await six();
    for (const i of [0, 2, 5]) await paid(addresses[i], COIN / 2n);
    const rows = await kept(payer);
    // The phone lost the last two, which the relays have; of the other four the relays have nothing.
    const notes = fakeRelays.notes().filter((note) => [rows[4], rows[5]].some((row) => row.script === says(note).script));
    expect(notes).toHaveLength(2);
    const look = async () => {
      fakeRelays.reset();
      fakeRelays.given(notes);
      await storage.set(nameOf(payer), rows.slice(0, 4));
      const shown = await channelsOf(payer);
      return { shown, rows: await kept(payer), told: given().map((note) => ({ ...says(note), at: note.created_at })) };
    };
    const inTurn = await look();
    lastFirst();
    expect(await look()).toEqual(inTurn);
    expect(inTurn.shown.slice(0, 4).map((c) => c.address)).toEqual(addresses.slice(0, 4));
    expect(inTurn.shown.slice(4).map((c) => c.address).sort()).toEqual(addresses.slice(4).sort());
    // Each of the four once, in the list's order: its payment, or with none its script.
    expect(inTurn.told.map((said) => [said.script, !!said.partialTxHex])).toEqual(rows.slice(0, 4).map((row, i) => [row.script, i === 0 || i === 2]));
  });
});

describe('MONEY: coins read earlier are never written over coins read later', () => {
  const LIST = ELECTRUM_METHODS.listUnspent;
  const lockIn = (row: Record<string, unknown>) => bytesToHex(p2shOutputScript(hexToBytes(row.script as string)));
  const give = (row: Record<string, unknown>, coin: bigint) => chain.give(lockIn(row), coin);
  const rowOf = async (who: LiveWalletService, address: string) =>
    (await kept(who)).find((row) => p2shAddress(hexToBytes(row.script as string), EVRMORE_MAINNET) === address)!;
  type Kept = { txid: string; value: string; spent?: true };
  /** What the phone holds for unspent on a channel, in whole coins. */
  const unspentOf = (row: Record<string, unknown>) => (row.coins as Kept[]).filter((c) => !c.spent).map((c) => Number(c.value) / 1e8);
  /** Begins `work` and is back once the chain has given it a list of coins, those `of` each of these rows or any one: as
   *  they are now, and still on their way. `end` lets them arrive. */
  async function slow<T>(work: () => Promise<T>, ...of: Record<string, unknown>[]): Promise<{ end: () => Promise<T> }> {
    const ask = chain.client.request;
    const waited = new Set(of.map((row) => scriptToElectrumScripthash(hexToBytes(lockIn(row)))));
    let arrive = () => {};
    const onTheirWay = new Promise<void>((done) => (arrive = done));
    let listed = 0;
    chain.client.request = (async (method: string, params: unknown[] = []) => {
      const answer = ask(method, params);
      if (method !== LIST || (of.length > 0 ? !waited.delete(params[0] as string) : listed > 0)) return answer;
      listed++;
      await onTheirWay;
      return answer;
    }) as typeof ask;
    const working = work();
    working.catch(() => undefined);
    await vi.waitFor(() => expect(listed).toBe(Math.max(1, of.length)));
    return { end: () => (arrive(), working) };
  }
  /** A channel of 10 with 1 paid, which the one who is paid has looked at. */
  async function seen(): Promise<string> {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    return address;
  }

  it('a look that ends after a later one: the coin that came in between is there, and the payment made from it can be claimed', async () => {
    const address = await seen();
    const first = await slow(() => channelsOf(receiver));
    give(await rowOf(receiver, address), 5n * COIN);
    chain.mine();
    await paid(address, 12n * COIN);
    expect((await channelsOf(receiver))[0]).toMatchObject({ holds: money(15n * COIN), paid: money(13n * COIN) });
    const later = await kept(receiver);
    // What it gives is right too, for whoever still draws it.
    expect((await first.end())[0]).toMatchObject({ holds: money(15n * COIN), paid: money(13n * COIN) });
    expect(await kept(receiver)).toEqual(later);
    // What the check of the closed app goes by.
    expect(unclaimed(EVRMORE_MAINNET, later[0] as unknown as Row)).toEqual({ spends: [expect.any(String), expect.any(String)] });
  });

  it.each(['payer', 'receiver'])('a claim sent in between: the coins it spent do not come back for the %s', async (which) => {
    const address = await seen();
    const who = which === 'payer' ? payer : receiver;
    const first = await slow(() => channelsOf(who));
    const draft = await claimDrawn(address);
    receiver.allowBroadcast = true;
    expect(await claim(draft)).toMatchObject({ ok: true });
    chain.mine();
    const [after] = await channelsOf(who);
    expect(after).toMatchObject({ holds: money(9n * COIN - draft.fee), paid: money(0n), canClaim: false });
    await first.end();
    expect((await channelsOf(who, false))[0]).toMatchObject({ holds: after.holds, paid: money(0n), canClaim: false });
  });

  it('a claim drawn in between, and not sent: what it read stays, though no look has ended since', async () => {
    const address = await seen();
    const first = await slow(() => channelsOf(receiver));
    give(await rowOf(receiver, address), 5n * COIN);
    chain.mine();
    await paid(address, 12n * COIN);
    expect((await claimDrawn(address)).paid).toEqual(money(13n * COIN));
    await first.end();
    expect((await channelsOf(receiver, false))[0]).toMatchObject({ holds: money(15n * COIN), paid: money(13n * COIN), canClaim: true });
  });

  it('an act that reads the coins and ends after a later look: it writes nothing over that, and goes by what is there', async () => {
    const address = await opened();
    as(payer);
    const quoting = await slow(() => quotePay(address, money(12n * COIN)));
    give(await rowOf(payer, address), 5n * COIN);
    chain.mine();
    await channelsOf(payer);
    // More than the coins it read itself.
    expect(await quoting.end()).toMatchObject({ ok: true, draft: { total: money(12n * COIN) } });
    expect(unspentOf(await rowOf(payer, address))).toEqual([10, 5]);
  });

  it('is said of each channel by itself: what nobody read since is written', async () => {
    const [one, two] = [await opened(1), await opened(2, money(20n * COIN))];
    give(await rowOf(payer, two), 3n * COIN);
    const first = await slow(() => channelsOf(payer), await rowOf(payer, one));
    give(await rowOf(payer, one), 5n * COIN);
    chain.mine();
    // Reads the first of the two alone.
    await payment(one, COIN);
    await first.end();
    expect(unspentOf(await rowOf(payer, one))).toEqual([10, 5]);
    expect(unspentOf(await rowOf(payer, two))).toEqual([20, 3]);
  });

  it('nor does the one side of a channel stand for the other, both on this phone', async () => {
    const address = await seen();
    give(await rowOf(payer, address), 5n * COIN);
    const first = await slow(() => channelsOf(payer));
    await channelsOf(receiver);
    await first.end();
    expect(unspentOf(await rowOf(payer, address))).toEqual([10, 5]);
  });

  it('a payment only the earlier look heard of is taken in, beside the coins of the later', async () => {
    const address = await opened();
    await channelsOf(receiver);
    await paid(address, COIN);
    const first = await slow(() => channelsOf(receiver));
    give(await rowOf(receiver, address), 5n * COIN);
    fakeRelays.down = true;
    expect((await channelsOf(receiver))[0]).toMatchObject({ holds: money(15n * COIN), paid: money(0n) });
    expect((await first.end())[0]).toMatchObject({ holds: money(15n * COIN), paid: money(COIN), canClaim: true });
    expect((await channelsOf(receiver, false))[0]).toMatchObject({ holds: money(15n * COIN), paid: money(COIN), canClaim: true });
  });

  it('and one only a claim heard of, as it is drawn, is claimed with the coins of the later look', async () => {
    const address = await opened();
    await channelsOf(receiver);
    await paid(address, COIN);
    as(receiver);
    const quoting = await slow(() => quoteClaim(address));
    give(await rowOf(receiver, address), 5n * COIN);
    fakeRelays.down = true;
    await channelsOf(receiver);
    expect(await quoting.end()).toMatchObject({ ok: true, draft: { paid: money(COIN) } });
    expect((await channelsOf(receiver, false))[0]).toMatchObject({ holds: money(15n * COIN), paid: money(COIN), canClaim: true });
  });

  it('and so is, for the payer, that no more can be paid', async () => {
    const address = await opened();
    const { script } = await rowOf(payer, address);
    fakeRelays.given([written(address, { v: 1, blockchain: 'evrmore_mainnet', script, noMore: true }, Math.floor(Date.now() / 1000) + 5)]);
    const first = await slow(() => channelsOf(payer));
    give(await rowOf(payer, address), 5n * COIN);
    fakeRelays.down = true;
    expect((await channelsOf(payer))[0].noMore).toBeNull();
    await first.end();
    expect((await channelsOf(payer, false))[0]).toMatchObject({ holds: money(15n * COIN), noMore: expect.any(String) });
  });

  it('a channel nobody kept, its coin gone by the later look, is not taken up for the coin of the earlier', async () => {
    const address = await opened();
    await paid(address, COIN);
    const first = await slow(() => channelsOf(receiver));
    chain.unspent(lockIn(await rowOf(payer, address)))[0].spent = true;
    expect(await channelsOf(receiver)).toEqual([]);
    expect(await first.end()).toEqual([]);
    expect(await kept(receiver)).toEqual([]);
  });

  it('a later look the phone could not write counts for nothing: the coins of the earlier are written', async () => {
    const address = await seen();
    give(await rowOf(receiver, address), 5n * COIN);
    const first = await slow(() => channelsOf(receiver));
    storage.failOn = nameOf(receiver);
    await expect(channelsOf(receiver)).rejects.toThrow('disk full');
    storage.failOn = null;
    await first.end();
    expect(unspentOf(await rowOf(receiver, address))).toEqual([10, 5]);
  });

  it('the relays are told what they lack all the same, by the coins of the later', async () => {
    const address = await opened();
    chain.unspent(lockIn(await rowOf(payer, address)))[0].spent = true;
    await channelsOf(payer);
    fakeRelays.reset();
    // With no money in it there is nothing to tell.
    const first = await slow(() => channelsOf(payer));
    give(await rowOf(payer, address), 5n * COIN);
    await payment(address, COIN);
    expect(given()).toEqual([]);
    await first.end();
    expect(given().map(says)).toEqual([expect.objectContaining({ script: (await rowOf(payer, address)).script })]);
  });

  describe('where it meets the rest of a look', () => {
    async function look(who: LiveWalletService) {
      const { own, others } = await looked(who);
      return { cut: others.cut, channels: [...own.channels, ...others.channels] };
    }
    const flooded = (who: LiveWalletService) => fakeRelays.given(manyNotes(keyOf(who), 500, 'a', KIND.CHANNEL_PAYMENT));

    it('four are read at once: each channel by its latest, whether an act read it after the look, before its turn or not at all', async () => {
      const all: string[] = [];
      for (const days of [1, 2, 3, 4, 5, 6]) all.push(await opened(days, money(5n * COIN)));
      const rows = await Promise.all(all.map((address) => rowOf(payer, address)));
      // The first four are out: the fifth and the sixth wait for their turn.
      const first = await slow(() => look(payer), ...rows.slice(0, 4));
      for (const at of [0, 1, 5]) give(rows[at], COIN);
      await payment(all[0], COIN);
      await payment(all[5], COIN);
      give(rows[5], 2n * COIN);
      const { channels } = await first.end();
      const unspentNow = await Promise.all(all.map(async (address) => unspentOf(await rowOf(payer, address))));
      // The second was read before its new coin came, and by nobody since: the next look has it.
      expect(unspentNow).toEqual([[5, 1], [5], [5], [5], [5], [5, 1, 2]]);
      expect(channels.map((c) => Number(c.holds.coin / COIN))).toEqual([6, 5, 5, 5, 5, 8]);
      expect((await look(payer)).channels.map((c) => Number(c.holds.coin / COIN))).toEqual([6, 6, 5, 5, 5, 8]);
    });

    it.each([
      ['answer: it is told again, and nothing is left to send', false],
      // They have it, and the channel offers to send it again: the look heard them before the payment, and cannot ask
      // now. It is the same payment, and the next look they answer takes the offer back.
      ['fall silent: it is offered to be sent again though they have it, until a look they answer', true],
    ])('a payment is made while a look is out that heard the relays before it: counted once, and they hold it. They %s', async (_, down) => {
      const address = await seen();
      const { partialTxHex: heard } = says(held());
      const first = await slow(() => look(payer));
      expect(await paid(address, 2n * COIN)).toMatchObject({ ok: true, published: true });
      const { partialTxHex } = says(held());
      fakeRelays.down = down;
      const told = given().length;
      const [after] = (await first.end()).channels;
      expect(after).toMatchObject({ paid: money(3n * COIN), unpublished: down });
      expect(given().slice(told).map((note) => says(note).partialTxHex)).toEqual([partialTxHex]);
      // The one the look had heard is kept behind it, and adds nothing.
      expect(await signedHere()).toEqual([partialTxHex, heard]);
      expect(says(held()).partialTxHex).toBe(partialTxHex);
      fakeRelays.down = false;
      expect((await look(payer)).channels[0]).toMatchObject({ paid: money(3n * COIN), unpublished: false });
      expect((await claimDrawn(address)).paid).toEqual(money(3n * COIN));
    });

    it('a claim is written by another look between a payment reading the coins and signing on them: it is not said to have reached them', async () => {
      const address = await seen();
      const draft = await payment(address, 2n * COIN);
      const drawnClaim = await claimDrawn(address);
      // The payment has read the coin; the claim takes it; another look sees that, and writes right after the payment's read.
      as(payer);
      payer.allowBroadcast = true;
      const paying = await slow(() => pay(draft));
      receiver.allowBroadcast = true;
      as(receiver);
      expect(await claim(drawnClaim)).toMatchObject({ ok: true });
      chain.mine();
      const set = storage.set.bind(storage);
      const order: string[] = [];
      let go = () => {};
      const hold = new Promise<void>((done) => (go = done));
      const spy = vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
        order.push(unspentIn(value));
        if (order.length === 1) await hold;
        return set(key, value);
      });
      const unspentIn = (value: unknown) => JSON.stringify((value as Record<string, unknown>[]).map(unspentOf));
      as(payer);
      const ended = paying.end();
      await vi.waitFor(() => expect(order).toHaveLength(1));
      const other = look(payer);
      // Long enough for it to have read the chain and wait for its turn to write.
      await new Promise((done) => setTimeout(done, 100));
      go();
      const answer = await ended;
      await other;
      spy.mockRestore();
      expect(order.slice(0, 2)).toEqual(['[[10]]', expect.not.stringContaining('10')]);
      expect(answer).not.toMatchObject({ ok: true, published: true });
      expect((await look(payer)).channels[0].paid).toEqual(money(0n));
    });

    it('a take-back is sent while a look is out: what it spent does not come back, nor can it be taken again', async () => {
      const address = await opened(1);
      clockTo((await view(payer, address)).takeBackFrom!);
      const first = await slow(() => look(payer));
      as(payer);
      const quoted = await quoteTakeBack(address);
      if (!quoted.ok) throw new Error(quoted.message);
      payer.allowBroadcast = true;
      expect(await takeBack(quoted.draft)).toMatchObject({ ok: true });
      chain.mine();
      expect((await look(payer)).channels[0]).toMatchObject({ holds: money(0n), canTakeBack: false });
      await first.end();
      expect((await channelsOf(payer, false))[0]).toMatchObject({ holds: money(0n), canTakeBack: false });
      expect(await quoteTakeBack(address)).toEqual({ ok: false, changed: true, message: 'There is no money in this channel.' });
    });

    it('the relays cut an answer short in a look that is overtaken: no payment is lost, and it is still said', async () => {
      const address = await seen();
      flooded(receiver);
      const first = await slow(() => look(receiver));
      give(await rowOf(receiver, address), 5n * COIN);
      chain.mine();
      await paid(address, 12n * COIN);
      expect((await claimDrawn(address)).paid).toEqual(money(13n * COIN));
      expect(await first.end()).toMatchObject({ cut: true, channels: [{ holds: money(15n * COIN), paid: money(13n * COIN), canClaim: true }] });
    });

    it('nor is a channel only the earlier look heard of, its note behind a flood by the later', async () => {
      phoneClock(1_800_000_000);
      const address = await opened();
      await paid(address, COIN);
      const first = await slow(() => look(receiver), await rowOf(payer, address));
      phoneClock(1_800_000_060);
      flooded(receiver);
      expect(await look(receiver)).toMatchObject({ cut: true, channels: [] });
      expect(await first.end()).toMatchObject({ cut: false, channels: [{ address, paid: money(COIN), canClaim: true }] });
      expect(await look(receiver)).toMatchObject({ cut: true, channels: [{ address, paid: money(COIN), canClaim: true }] });
    });

    it('and the one who pays, sent as many notes, tells the relays nothing again for it', async () => {
      const address = await seen();
      flooded(payer);
      const first = await slow(() => look(payer));
      give(await rowOf(payer, address), 5n * COIN);
      await payment(address, COIN);
      fakeRelays.calls = [];
      expect(await first.end()).toMatchObject({ cut: true, channels: [{ holds: money(15n * COIN), unpublished: false }] });
      expect(given()).toEqual([]);
    });
  });
});

describe('a phone with nothing but the words', () => {
  it('finds the channel it pays into and what it paid, or the payment it can claim', async () => {
    const address = await opened();
    await paid(address, COIN);
    await paid(address, 2n * COIN);
    await channelsOf(receiver);
    await wipe(payer);
    await wipe(receiver);
    expect(await channelsOf(payer)).toMatchObject([{ address, role: 'payer', paid: money(3n * COIN), unpublished: false, hidden: false }]);
    // The next adds to it.
    expect((await payment(address, COIN)).total).toEqual(money(4n * COIN));
    expect(await channelsOf(receiver)).toMatchObject([{ address, role: 'receiver', paid: money(3n * COIN), canClaim: true }]);
    const draft = await claimDrawn(address);
    receiver.allowBroadcast = true;
    expect(await claim(draft)).toMatchObject({ ok: true });
    expect(sumOf(chain.unspent(lockOf(receiver)))).toBe(3n * COIN);
  });
});

describe('MONEY: a channel on another of the wallet\'s keys than its first', () => {
  // Fresh wallets of the same words, each counting one address: a key past that is one it gave out and does not count.
  let from: LiveWalletService;
  let to: LiveWalletService;
  beforeEach(async () => {
    from = await walletOf(PAYER_PHRASE);
    to = await walletOf(RECEIVER_PHRASE);
  });
  const LATER = 3;
  const hexOf = (who: LiveWalletService, index: number) => bytesToHex(who.deriveKey(index).publicKey);
  const countOf = async (who: LiveWalletService) => (await who.channelAccess()).keys.length;
  const scriptOf = (sender: Uint8Array, paidTo: string) => channelScript({ senderPubkey: sender, receiverPubkey: hexToBytes(paidTo), timeout: timeoutOfDays(30) });
  /** The phone of `who` has the channel of `script`, on its key `key` when one is said, and nothing else of it. */
  async function keeps(who: LiveWalletService, script: Uint8Array, key?: string) {
    const row = { script: bytesToHex(script), ...(key ? { key } : {}), hidden: false, createdAt: new Date(0).toISOString(), commitments: [], coins: [] };
    await storage.set(nameOf(who), [...(await kept(who)), row]);
    return p2shAddress(script, EVRMORE_MAINNET);
  }
  /** 10 coins in the channel of `script`, in a block. */
  function filled(script: Uint8Array) {
    chain.mine();
    chain.give(bytesToHex(p2shOutputScript(script)), 10n * COIN, false);
    chain.mine();
  }
  /** The keys the relays were asked with since `calls` was emptied, those of `others` left out. */
  const askedWith = (...others: string[]) =>
    new Set(fakeRelays.calls.flatMap((call) => ('read' in call ? [...(call.read.to ?? []), ...(call.read.from ?? [])] : [])).filter((key) => !others.includes(key)));
  /** The channel the wallet pays from its key LATER, to the receiver's first. */
  async function paidFromLater() {
    const script = scriptOf(from.deriveKey(LATER).publicKey, keyOf(receiver));
    filled(script);
    return keeps(from, script, hexOf(from, LATER));
  }
  async function pays(address: string, coin: bigint): Promise<Paid> {
    as(from);
    const quoted = await quotePay(address, money(coin));
    if (!quoted.ok) throw new Error(quoted.message);
    from.allowBroadcast = true;
    return pay(quoted.draft);
  }

  it('paid to a later one: its payment is asked for with that key, and it is claimed with it, to it', async () => {
    as(payer);
    const quoted = await quoteOpen(hexOf(to, LATER), 30, money(10n * COIN));
    if (!quoted.ok) throw new Error(quoted.message);
    payer.allowBroadcast = true;
    expect(await fund(quoted.draft)).toMatchObject({ ok: true });
    chain.mine();
    const { address, script } = quoted.draft;
    await paid(address, 2n * COIN);

    expect(await countOf(to)).toBe(1);
    expect(await keeps(to, hexToBytes(script), hexOf(to, LATER))).toBe(address);
    fakeRelays.calls = [];
    expect(await channelsOf(to)).toMatchObject([{ address, role: 'receiver', paid: money(2n * COIN), canClaim: true }]);
    expect(await countOf(to)).toBe(LATER + 1);
    // With the first key and with that one, and with none of the others the wallet has.
    expect(askedWith(keyOf(payer))).toEqual(new Set([keyOf(to), hexOf(to, LATER)]));

    // More was paid since, which the claim asks for.
    await paid(address, COIN);
    as(to);
    const drawnClaim = await quoteClaim(address);
    if (!drawnClaim.ok) throw new Error(drawnClaim.message);
    expect(drawnClaim.draft.paid).toEqual(money(3n * COIN));
    to.allowBroadcast = true;
    expect(await claim(drawnClaim.draft)).toMatchObject({ ok: true });
    expect(sumOf(chain.unspent(lockOf(to, LATER)))).toBe(3n * COIN);
    expect(chain.unspent(lockOf(to))).toEqual([]);
  });

  it('a claim asks of its own channel alone: no key that only another channel is on, and nobody who pays only another', async () => {
    const other = secp256k1.getPublicKey(sha256(new TextEncoder().encode('somebody else who pays')), true);
    const [first, later] = [keyOf(to), hexOf(to, LATER)];
    const own = [first, later].map((key) => scriptOf(payer.deriveKey(0).publicKey, key));
    own.forEach(filled);
    const [near, far] = [await keeps(to, own[0], first), await keeps(to, own[1], later)];
    for (const key of [first, later, hexOf(to, 1)]) await keeps(to, scriptOf(other, key), key);
    await keeps(to, scriptOf(to.deriveKey(2).publicKey, bytesToHex(other)), hexOf(to, 2));
    for (const script of own) await paid(await keeps(payer, script), COIN);
    fakeRelays.calls = [];
    expect(await channelsOf(to)).toHaveLength(6);
    expect(askedWith()).toEqual(new Set([first, later, hexOf(to, 1), hexOf(to, 2), keyOf(payer), bytesToHex(other)]));

    const kinds = [KIND.CHANNEL_PAYMENT];
    const anyone = (key: string) => [{ read: { kinds, to: [key] } }, { read: { kinds, from: [key] } }];
    const paidTo = (key: string, address: string) => [
      { read: { kinds, to: [key], named: [{ from: keyOf(payer), d: underName(sealNote({ kind: kinds[0], name: address, to: key, content: 'x' }, payer.deriveKey(0).privateKey)) }] } },
      { read: { kinds, to: [key], from: [keyOf(payer)] } },
      ...anyone(key),
    ];
    // The first key is asked for whatever channel it is, as before a payment.
    const claims: [string, unknown[]][] = [
      [near, paidTo(first, near)],
      [far, [...anyone(first), ...paidTo(later, far)]],
    ];
    for (const [address, questions] of claims) {
      fakeRelays.calls = [];
      as(to);
      expect(await quoteClaim(address)).toMatchObject({ ok: true, draft: { paid: money(COIN), note: null } });
      expect(fakeRelays.calls).toHaveLength(questions.length);
      expect(fakeRelays.calls).toEqual(expect.arrayContaining(questions));
    }
  });

  it('paid from a later one: it is paid on, told and taken back with that key', async () => {
    const address = await paidFromLater();
    expect(await channelsOf(from)).toMatchObject([{ address, role: 'payer', holds: money(10n * COIN) }]);
    expect(await pays(address, COIN)).toMatchObject({ ok: true, published: true });
    expect(await pays(address, 2n * COIN)).toMatchObject({ ok: true, published: true });
    expect(new Set(given().map((note) => note.pubkey))).toEqual(new Set([hexOf(from, LATER).slice(2)]));
    expect(await view(receiver, address)).toMatchObject({ role: 'receiver', paid: money(3n * COIN), canClaim: true });

    chain.mine(1, 31 * DAY);
    chain.mine(12);
    as(from);
    const quoted = await quoteTakeBack(address);
    if (!quoted.ok) throw new Error(quoted.message);
    from.allowBroadcast = true;
    expect(await takeBack(quoted.draft)).toMatchObject({ ok: true });
    expect(sumOf(chain.unspent(lockOf(from, LATER)))).toBe(quoted.draft.arrives.coin);
    expect(quoted.draft.arrives.coin).toBeGreaterThan(9n * COIN);
  });

  it('what another phone with the same words paid from it is asked for with that key, before a payment, before one is told again, and by a look', async () => {
    const address = await paidFromLater();
    await channelsOf(from);
    await pays(address, COIN);
    const older = await kept(from);
    await pays(address, 4n * COIN);
    const more = { ok: false, changed: true, message: expect.stringMatching(/More was already paid/) };
    const note = held();
    for (const act of [() => pays(address, COIN), async () => (as(from), publishAgain(address))]) {
      await storage.set(nameOf(from), older.map((row) => ({ ...row, unpublished: true })));
      fakeRelays.calls = [];
      expect(await act()).toEqual(more);
      expect(askedWith()).toEqual(new Set([keyOf(from), hexOf(from, LATER)]));
      expect(held()).toEqual(note);
    }
    await storage.set(nameOf(from), older);
    expect((await view(from, address)).paid).toEqual(money(5n * COIN));
    // Lost by the relays, it is told again with it too.
    fakeRelays.lose(held());
    await channelsOf(from);
    expect(held().pubkey).toBe(hexOf(from, LATER).slice(2));
  });

  it('more money into it: the relays are asked of it with that key, and hear nothing they have', async () => {
    const address = await paidFromLater();
    await channelsOf(from);
    await pays(address, COIN);
    chain.give(lockOf(from), 5n * COIN);
    const quoted = await quoteFund(address, money(COIN));
    if (!quoted.ok) throw new Error(quoted.message);
    fakeRelays.calls = [];
    from.allowBroadcast = true;
    expect(await fund(quoted.draft)).toMatchObject({ ok: true });
    expect(askedWith()).toContain(hexOf(from, LATER));
    expect(given()).toEqual([]);
  });

  it('a new one is opened from the first key, which is the one to give out, and is kept with no key of its own', async () => {
    await paidFromLater();
    as(from);
    expect(await loadChannels()).toMatchObject({ ok: true, key: keyOf(from), phoneNote: null });
    const quoted = await quoteOpen(keyOf(receiver), 60, money(COIN));
    if (!quoted.ok) throw new Error(quoted.message);
    expect(quoted.draft.script).toBe(
      bytesToHex(channelScript({ senderPubkey: from.deriveKey(0).publicKey, receiverPubkey: hexToBytes(keyOf(receiver)), timeout: timeoutOfDays(60) })),
    );
    from.allowBroadcast = true;
    expect(await fund(quoted.draft)).toMatchObject({ ok: true });
    expect((await kept(from)).map((row) => row.key)).toEqual([hexOf(from, LATER), undefined]);
    expect((await storage.keys()).filter((key) => key.startsWith('channels:'))).toEqual([nameOf(from)]);
  });

  it('one the relays bring to that key is kept with it, so that it is asked for with it on another phone too', async () => {
    const [one, two] = [30, 40].map((days) =>
      channelScript({ senderPubkey: payer.deriveKey(0).publicKey, receiverPubkey: hexToBytes(hexOf(to, LATER)), timeout: timeoutOfDays(days) }),
    );
    [one, two].forEach(filled);
    await keeps(to, one, hexOf(to, LATER));
    fakeRelays.given([
      sealNote(
        { kind: KIND.CHANNEL_PAYMENT, name: p2shAddress(two, EVRMORE_MAINNET), to: hexOf(to, LATER), content: JSON.stringify({ v: 1, blockchain: 'evrmore_mainnet', script: bytesToHex(two) }) },
        payer.deriveKey(0).privateKey,
      ),
    ]);
    expect(await channelsOf(to)).toHaveLength(2);
    expect((await kept(to)).map((row) => row.key)).toEqual([hexOf(to, LATER), hexOf(to, LATER)]);
    // A backup of it on a phone where the wallet has one address again.
    const again = await walletOf(RECEIVER_PHRASE);
    await storage.set(nameOf(to), (await kept(to)).slice(1));
    expect(await countOf(again)).toBe(1);
    expect(await channelsOf(again)).toHaveLength(1);
    expect(await countOf(again)).toBe(LATER + 1);
  });

  it('between two keys of the wallet it is the one who pays: all that is in it comes back', async () => {
    await from.addReceiveAddress();
    const script = scriptOf(from.deriveKey(1).publicKey, keyOf(from));
    filled(script);
    const address = await keeps(from, script);
    expect(await channelsOf(from)).toMatchObject([{ address, role: 'payer' }]);
  });

  it("a stranger's note never makes the wallet count one more address, nor does a row that does not say its key", async () => {
    const strangers = secp256k1.getPublicKey(sha256(new TextEncoder().encode('a stranger')), true);
    const scripts = [keyOf(to), hexOf(to, LATER), hexOf(to, 1)].map((key) => scriptOf(strangers, key));
    scripts.forEach(filled);
    const told = scripts.slice(0, 2).map((script, i) =>
      sealNote(
        { kind: KIND.CHANNEL_PAYMENT, name: p2shAddress(script, EVRMORE_MAINNET), to: hexOf(to, i * LATER), content: JSON.stringify({ v: 1, blockchain: 'evrmore_mainnet', script: bytesToHex(script) }) },
        sha256(new TextEncoder().encode('a stranger')),
      ),
    );
    fakeRelays.given(told);
    await keeps(to, scripts[2]);
    for (let look = 0; look < 2; look++) {
      as(to);
      expect(await loadChannels()).toMatchObject({ ok: true, phoneNote: null });
      expect((await channelsOf(to)).map((c) => c.address)).toEqual([p2shAddress(scripts[0], EVRMORE_MAINNET)]);
      expect(await countOf(to)).toBe(1);
      expect(askedWith(bytesToHex(strangers))).toEqual(new Set([keyOf(to)]));
    }
  });

  it('further on than the phone looks, it is said, and it is there once enough new addresses are made', async () => {
    const strangers = secp256k1.getPublicKey(sha256(new TextEncoder().encode('a stranger')), true);
    const scripts = [0, 25, 26].map((index) => scriptOf(strangers, hexOf(to, index)));
    scripts.forEach(filled);
    const [near, far, farther] = scripts.map((script) => p2shAddress(script, EVRMORE_MAINNET));
    await keeps(to, scripts[0]);
    await keeps(to, scripts[1], hexOf(to, 25));
    const loaded = async (ask = true) => {
      as(to);
      const answer = await loadChannels(ask);
      return answer.ok && { note: answer.phoneNote, shown: answer.channels.map((c) => c.address) };
    };
    const one = 'A payment channel of this wallet is on a later address than the wallet has here, so it is not shown. Make a new address in Receive, then look here again. If this still stands here then, make another.';
    // Twenty past the last it has are looked at: with five more, the 25th is one of those.
    for (let made = 0; made < 5; made++) {
      expect(await loaded(false)).toEqual({ note: one, shown: [near] });
      expect(await loaded()).toEqual({ note: one, shown: [near] });
      await to.addReceiveAddress();
    }
    expect(await loaded()).toEqual({ note: null, shown: [near, far] });

    // Two of them, on a phone where the wallet has one address again.
    await keeps(to, scripts[2], hexOf(to, 26));
    to = await walletOf(RECEIVER_PHRASE);
    expect(await loaded()).toEqual({ note: expect.stringMatching(/^2 payment channels of this wallet are on later addresses than the wallet has here, so they are not shown\. /), shown: [near] });
    for (let made = 0; made < 5; made++) await to.addReceiveAddress();
    // The first is found, and the other is then near enough to be too.
    expect(await loaded()).toEqual({ note: null, shown: [near, far, farther] });
  });

  describe('beside one on the first', () => {
    let far: string;
    let later: string;
    beforeEach(async () => {
      later = hexOf(to, LATER);
      const scripts = [keyOf(to), later].map((key) => scriptOf(payer.deriveKey(0).publicKey, key));
      scripts.forEach(filled);
      await keeps(payer, scripts[1]);
      far = await keeps(to, scripts[1], later);
      await keeps(to, scripts[0]);
      await paid(far, COIN);
      await channelsOf(to);
      fakeRelays.calls = [];
    });
    /** Done as the relays are asked with the later key, and once what they are asked with the first is answered. */
    const whenAskedWithLater = (then: () => void) => {
      fakeRelays.onCall = async (call) => {
        if (!('read' in call) || ![...(call.read.to ?? []), ...(call.read.from ?? [])].includes(later)) return;
        await new Promise((resolve) => setTimeout(resolve));
        then();
      };
    };

    it('no relay answering for the later key alone is said', async () => {
      whenAskedWithLater(() => {
        throw new NostrError('unreachable');
      });
      const silent = expect.stringMatching(/^The phone could not check for new payments/);
      expect(await looked(to)).toMatchObject({ own: { relayNote: silent }, others: { relayNote: silent } });
      fakeRelays.onCall = () => undefined;
      expect(await looked(to)).toMatchObject({ own: { relayNote: null }, others: { relayNote: null } });
    });

    it('a relay silent for the later key alone: the claim warns that a larger payment may not show', async () => {
      as(to);
      expect(await quoteClaim(far)).toMatchObject({ ok: true, draft: { note: null } });
      whenAskedWithLater(() => (fakeRelays.silent = true));
      expect(await quoteClaim(far)).toMatchObject({ ok: true, draft: { note: expect.stringMatching(/^Not everything could be checked, so a larger payment/) } });
    });

    it.each<[string, () => Promise<unknown>]>([
      ['a look', () => channelsOf(to)],
      ['a claim', () => (as(to), quoteClaim(far))],
    ])('%s asks for the payer of the later one by itself with that key, so that no flood of strangers there can put the payment out', async (_, asks) => {
      await asks();
      expect(fakeRelays.calls).toContainEqual({ read: { kinds: [KIND.CHANNEL_PAYMENT], to: [later], from: [keyOf(payer)] } });
    });

    it('MONEY: a later payment to it is listed and can be claimed, though 500 newer notes came to that key from a stranger whose channel is on the list', async () => {
      const at = Math.floor(Date.now() / 1000);
      const other = otherPayer('the crowd', later);
      chain.give(bytesToHex(p2shOutputScript(other.script)), COIN);
      fakeRelays.given([other.says(at - 100)]);
      expect((await channelsOf(to)).map((c) => c.address)).toContain(other.address);
      await paid(far, COIN);
      fakeRelays.given(crowd(other.key, later, at + 60));
      expect((await channelsOf(to)).find((c) => c.address === far)).toMatchObject({ paid: money(2n * COIN), canClaim: true });
    });
  });

  it('where the phone could not look for its key, it is said, and the others are there', async () => {
    const strangers = secp256k1.getPublicKey(sha256(new TextEncoder().encode('a stranger')), true);
    const [near, far] = [keyOf(to), hexOf(to, LATER)].map((key) => scriptOf(strangers, key));
    await keeps(to, near);
    await keeps(to, far, hexOf(to, LATER));
    storage.failOn = 'liveWallets';
    as(to);
    const failed = await loadChannels();
    expect(failed).toMatchObject({ ok: true, phoneNote: expect.stringMatching(/some may be missing here/), channels: [{ address: p2shAddress(near, EVRMORE_MAINNET) }] });
    storage.failOn = null;
    const loaded = await loadChannels();
    expect(loaded).toMatchObject({ ok: true, phoneNote: null });
    expect(loaded.ok && loaded.channels).toHaveLength(2);
  });
});

describe('the relays and the key', () => {
  it('are asked nothing until the tool is opened, nor for a review', async () => {
    const address = await opened();
    await channelsOf(payer, false);
    await payment(address, COIN);
    expect(fakeRelays.calls).toEqual([]);
    await channelsOf(payer);
    expect(fakeRelays.calls.length).toBeGreaterThan(0);
  });

  it.each<[string, string, (address: string) => Promise<unknown>]>([
    ['a look', 'the payers of the channels that are kept', () => channelsOf(receiver)],
    ['a claim', 'the payer of its channel, which nobody kept,', (address) => claimDrawn(address)],
  ])('%s asks for %s by themselves, so that no flood of strangers can put their payment out', async (what, _, asks) => {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    if (what === 'a look') await keepChannel(address);
    else expect(await kept(receiver)).toMatchObject([{ unkept: true }]);
    fakeRelays.calls = [];
    await asks(address);
    expect(fakeRelays.calls).toContainEqual({ read: { kinds: [KIND.CHANNEL_PAYMENT], to: [keyOf(receiver)], from: [keyOf(payer)] } });
  });

  it('the key is in nothing the phone keeps for a channel, and without it nothing is sent again', async () => {
    const address = await opened();
    fakeRelays.down = true;
    await paid(address, COIN);
    fakeRelays.down = false;
    expect(JSON.stringify(await kept(payer))).not.toContain(bytesToHex(payer.deriveKey(0).privateKey));
    const tries = given().length;
    const locked = vi.spyOn(payer, 'deriveKey').mockImplementation(() => {
      throw new Error('locked');
    });
    expect(await publishAgain(address)).toEqual({ ok: false, message: 'Open and unlock a wallet on Evrmore or Ravencoin first.' });
    locked.mockRestore();
    expect(given()).toHaveLength(tries);
  });
});

describe('a payment too large for a note', () => {
  it('is refused before anything is signed, in plain words: a stranger can put many small coins on the address', async () => {
    const address = await opened();
    const lock = bytesToHex(p2shOutputScript(hexToBytes((await kept(payer))[0].script as string)));
    for (let i = 0; i < 300; i++) chain.give(lock, 1000n);
    as(payer);
    expect(await quotePay(address, money(COIN))).toEqual({
      ok: false,
      message: 'This channel holds too many separate amounts for one payment. When its lock ends, take back what is left, and open a new one to go on paying.',
    });
    expect(await signedHere()).toEqual([]);
    expect(given()).toEqual([]);
  });
});

describe('a wallet of the same words on another chain', () => {
  it('MONEY: does not have the channel on its list, though its key is the same', async () => {
    const address = await opened();
    const raven = new LiveWalletService(chain.client, { broadcastPollDelaysMs: [] });
    await raven.import(PAYER_PHRASE, 'pw', 'ravencoin-mainnet');
    expect(keyOf(raven)).toBe(keyOf(payer));
    as(raven);
    expect(await loadChannels(false)).toMatchObject({ ok: true, channels: [] });
    as(payer);
    expect(await loadChannels(false)).toMatchObject({ ok: true, channels: [{ address }] });
  });
});

describe('an asset in a channel', () => {
  const whole = (who: LiveWalletService, amount: bigint) =>
    bytesToHex(buildTransferAssetScriptFromHash160(addressToHash160(who.deriveKey(0).address).hash, 'WHOLE', amount));

  it('is said to be possible on Evrmore, and not on Ravencoin, where one sent to a script is lost', async () => {
    const loaded = await loadChannels(false);
    expect(loaded.ok && loaded.holdsAssets).toBe(true);
    const raven = new LiveWalletService(chain.client, { broadcastPollDelaysMs: [] });
    await raven.import(PAYER_PHRASE, 'pw', 'ravencoin-mainnet');
    as(raven);
    expect(await loadChannels(false)).toMatchObject({ ok: true, holdsAssets: false });
    as(payer);
  });

  /** The payer's address as the 20 bytes an asset's script carries. */
  const mine = () => addressToHash160(payer.deriveKey(0).address).hash;
  /** A coin of an asset that has moved since it was made: it lies in a transfer script. */
  const moved = (name: string, amount: bigint) => chain.give(bytesToHex(buildTransferAssetScriptFromHash160(mine(), name, amount)), 0n);
  /** A coin as an issue of the payer's own leaves it on its address, never moved: what it made, or the owner token that
   *  came with a new one, in the script that made it. */
  function made(issue: Issue, what: 'asset' | 'owner' = 'asset') {
    const { address } = payer.deriveKey(0);
    const outputs = issueOutputs(EVRMORE_ISSUE, issue, { to: address, changeAddress: address, changeSats: 0n });
    return chain.give(bytesToHex(outputs[outputs.length - (what === 'asset' ? 1 : 2)].scriptPubKey), 0n);
  }
  const issued = (amountSats: bigint, name = 'FRESH'): Issue => ({ type: 'new', name, amountSats, units: 8, reissuable: true });
  const reissued = (addSats: bigint): Issue => ({ type: 'reissue', name: 'FRESH', addSats, units: 8, oldUnits: 8, supplySats: 100n * COIN, reissuable: true });
  /** Whether the input that spends `coin` is signed as a node checks a coin of an ordinary address: over the script the
   *  chain holds for it, by the payer's key. */
  function signedOver(rawHex: string, coin: { txid: string; scriptHex: string }): boolean {
    const tx = txFromHex(rawHex);
    const at = tx.inputs.findIndex((input) => input.txid === coin.txid);
    if (at < 0) return false;
    const sig = tx.inputs[at].scriptSig;
    const [signature, publicKey] = [sig.slice(1, 1 + sig[0]), sig.slice(2 + sig[0])];
    return bytesToHex(publicKey) === keyOf(payer) && verifyP2shSignature(tx, at, hexToBytes(coin.scriptHex), signature, publicKey);
  }
  /** What a funding writes of assets: the outputs that carry no coin, the channel's first, then what comes back. */
  const assetsOut = (rawHex: string) => parseTx(rawHex).outputs.filter((out) => out.nValue === 0n).map((out) => out.scriptHex);
  const intoChannel = (draft: FundDraft, name: string, amount: bigint) =>
    bytesToHex(p2shAssetScript(hexToBytes(draft.script), name, amount, EVRMORE_MAINNET));
  const backToPayer = (name: string, amount: bigint) => bytesToHex(buildTransferAssetScriptFromHash160(mine(), name, amount));

  it.each([
    ['a new asset', 'FRESH', () => made(issued(10n * COIN)), 4n * COIN, 6n * COIN],
    ['an owner token', 'FRESH!', () => made(issued(10n * COIN), 'owner'), COIN, 0n],
    ['more made of an asset', 'FRESH', () => made(reissued(10n * COIN)), 4n * COIN, 6n * COIN],
  ])('MONEY: %s goes into a channel as it lies, signed over the script that made it', async (_, name, give, put, back) => {
    chain.divisions['FRESH!'] = 0;
    const coin = give();
    const draft = await drawn(30, money(COIN, { [name]: put }));
    expect(signedOver(draft.rawHex, coin)).toBe(true);
    expect(assetsOut(draft.rawHex)).toEqual([intoChannel(draft, name, put), ...(back > 0n ? [backToPayer(name, back)] : [])]);
    payer.allowBroadcast = true;
    expect(await fund(draft)).toMatchObject({ ok: true });
    chain.mine();
    expect((await view(payer, draft.address)).holds).toEqual(money(COIN, { [name]: put }));
  });

  it('MONEY: one just made and one that has moved, both needed for the amount, each signed over its own script', async () => {
    const coins = [made(issued(10n * COIN)), moved('FRESH', 5n * COIN)];
    const draft = await drawn(30, money(COIN, { FRESH: 12n * COIN }));
    expect(coins.map((coin) => signedOver(draft.rawHex, coin))).toEqual([true, true]);
    expect(assetsOut(draft.rawHex)).toEqual([intoChannel(draft, 'FRESH', 12n * COIN), backToPayer('FRESH', 3n * COIN)]);
  });

  it.each([
    ['another name', () => made(issued(10n * COIN, 'OTHER'))],
    ['another amount', () => made(issued(9n * COIN))],
    [
      'another address',
      () => {
        const { address } = receiver.deriveKey(0);
        const outputs = issueOutputs(EVRMORE_ISSUE, issued(10n * COIN), { to: address, changeAddress: address, changeSats: 0n });
        return chain.give(bytesToHex(outputs[outputs.length - 1].scriptPubKey), 0n);
      },
    ],
  ])('MONEY: the server lists as 10 FRESH of the payer a coin whose script says %s: nothing is signed', async (_, give) => {
    const coin = give();
    const request = chain.client.request;
    chain.client.request = (async (method: string, params?: unknown[]) =>
      method === ELECTRUM_METHODS.listUnspent && params?.[1] === 'FRESH'
        ? [{ tx_hash: coin.txid, tx_pos: coin.vout, height: coin.height, value: Number(10n * COIN), asset: 'FRESH' }]
        : request(method, params)) as typeof request;
    as(payer);
    expect(await quoteOpen(keyOf(receiver), 30, money(COIN, { FRESH: 5n * COIN }))).toMatchObject({
      ok: false,
      message: 'What the server said does not match the chain, so nothing was signed. Try again.',
    });
  });

  describe('a funding with it takes the largest coins of it, each checked against its own transaction, until they hold the amount', () => {
    /** The payer has coins of FRESH of these amounts, moved since they were made. */
    const has = (...amounts: bigint[]) =>
      amounts.map((amount) => chain.give(bytesToHex(buildTransferAssetScriptFromHash160(addressToHash160(payer.deriveKey(0).address).hash, 'FRESH', amount)), 0n).txid);
    /** One of this amount, still in the script that made it. */
    function justMade(amountSats: bigint) {
      const { address } = payer.deriveKey(0);
      const made = issueOutputs(
        EVRMORE_ISSUE,
        { type: 'new', name: 'FRESH', amountSats, units: 8, reissuable: false },
        { to: address, changeAddress: address, changeSats: 0n },
      );
      return chain.give(bytesToHex(made[made.length - 1].scriptPubKey), 0n).txid;
    }
    /** The funding of this much of it and 1 coin, and how many transactions the server was asked for. */
    async function funding(amount: bigint) {
      as(payer);
      chain.asked = [];
      const quoted = await quoteOpen(keyOf(receiver), 30, money(COIN, { FRESH: amount }));
      const read = chain.asked.filter((method) => method === ELECTRUM_METHODS.txGet).length;
      return { quoted, read, spent: quoted.ok ? parseTx(quoted.draft.rawHex).inputs.map((input) => input.txid) : [] };
    }
    /** For the coin of the wallet's own beside it, which pays the fee. */
    const plain = 1;

    it('and asks for the transaction of no other', async () => {
      const all = has(...Array.from({ length: 60 }, (_, i) => COIN + BigInt(i)));
      const one = await funding(COIN);
      expect(one.spent.filter((txid) => all.includes(txid))).toEqual([all[59]]);
      expect(one.read).toBe(plain + 1);
      const three = await funding(3n * COIN);
      expect(three.spent.filter((txid) => all.includes(txid))).toEqual([all[59], all[58], all[57]]);
      expect(three.read).toBe(plain + 3);
    });

    it('MONEY: one still in the script that made it counts as any other: the largest is taken first, whichever script it lies in', async () => {
      const made = [justMade(20n * COIN), justMade(10n * COIN)];
      const [five, three, one] = has(5n * COIN, 3n * COIN, COIN);
      const { spent, read } = await funding(7n * COIN);
      expect(spent.filter((txid) => [...made, five, three, one].includes(txid))).toEqual([made[0]]);
      expect(read).toBe(plain + 1);
      expect((await funding(39n * COIN)).quoted).toMatchObject({ ok: true });
      expect((await funding(39n * COIN + 1n)).quoted).toEqual({
        ok: false,
        message: 'There is not enough for that.',
        short: { asset: 'FRESH', needs: 39n * COIN + 1n, have: 39n * COIN },
      });
    });

    it('MONEY: of coins the server lists twice, all there is takes each once', async () => {
      const coins = has(7n * COIN, 3n * COIN);
      chain.client.request = listingTwice({ ...chain.client }).request;
      const { spent } = await funding(10n * COIN);
      expect(spent.filter((txid) => coins.includes(txid))).toEqual(coins);
    });

    it('MONEY: coins the server lists twice count once: one more than there is is not enough', async () => {
      has(7n * COIN, 3n * COIN);
      chain.client.request = listingTwice({ ...chain.client }).request;
      expect((await funding(10n * COIN + 1n)).quoted).toEqual({
        ok: false,
        message: 'There is not enough for that.',
        short: { asset: 'FRESH', needs: 10n * COIN + 1n, have: 10n * COIN },
      });
    });

    it.each([
      ['the first it takes', 5n * COIN, false],
      ['the second it takes', 3n * COIN, false],
      ['one it does not take', COIN, true],
    ])('MONEY: the server lies about the amount of %s', async (_, lied, ok) => {
      has(5n * COIN, 3n * COIN, COIN);
      const request = chain.client.request;
      chain.client.request = (async (method: string, params?: unknown[]) => {
        const answer = await request(method, params);
        if (method !== ELECTRUM_METHODS.listUnspent || params?.[1] !== 'FRESH') return answer;
        return (answer as { value: number }[]).map((row) => (row.value === Number(lied) ? { ...row, value: row.value - 1 } : row));
      }) as typeof request;
      const { quoted } = await funding(7n * COIN);
      expect(quoted).toMatchObject(ok ? { ok } : { ok, message: expect.stringMatching(/does not match the chain, so nothing was signed/) });
    });
  });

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

    // The receiver's server does not say how the asset divides: nothing is read as paid in it, and that is not said to be so.
    const UNREAD = 'The network did not answer just now. This is what the phone last saw.';
    const says = async () => {
      const { others } = await looked(receiver);
      return { paid: others.channels[0].paid, fresh: others.channels[0].fresh, note: others.chainNote };
    };
    chain.divisions.WHOLE = 99;
    expect(await says()).toEqual({ paid: money(0n), fresh: false, note: UNREAD });
    chain.divisions.WHOLE = 0;
    expect(await says()).toEqual({ paid: money(0n, { WHOLE: 2n * COIN }), fresh: true, note: null });
    // Once learnt it is kept.
    chain.divisions.WHOLE = 99;
    expect(await says()).toEqual({ paid: money(0n, { WHOLE: 2n * COIN }), fresh: true, note: null });
  });

  it('a payment in one whose step is not known is not told that it cannot be split so, but that the network did not answer', async () => {
    chain.divisions.WHOLE = 0;
    chain.give(whole(payer, 10n * COIN), 0n);
    const address = await opened(30, money(COIN, { WHOLE: 6n * COIN }));
    const rows = await kept(payer);
    delete rows[0].steps;
    await storage.set(nameOf(payer), rows);
    chain.divisions.WHOLE = 99;
    as(payer);
    expect(await quotePay(address, money(0n, { WHOLE: 2n * COIN }))).toEqual({ ok: false, message: 'The network did not answer. Try again.' });
    chain.divisions.WHOLE = 0;
    expect(await quotePay(address, money(0n, { WHOLE: COIN / 2n }))).toEqual({ ok: false, message: 'That asset cannot be split that small.' });
    expect((await quotePay(address, money(0n, { WHOLE: 2n * COIN }))).ok).toBe(true);
  });
});

/** How long a lock of so many days runs: whole units of 512 seconds. */
const lockOfDays = (days: number) => Math.ceil((days * DAY) / 512) * 512;
/** Moves the chain's clock: its median time is a few seconds past `time` after this. */
function clockTo(time: number) {
  chain.mine(1, time - chain.clock);
  chain.mine(10, 1);
}
const sumOf = (coins: { value: bigint }[]) => coins.reduce((sum, coin) => sum + coin.value, 0n);
async function claimDrawn(address: string): Promise<ClaimDraft> {
  as(receiver);
  const quoted = await quoteClaim(address);
  if (!quoted.ok) throw new Error(quoted.message);
  return quoted.draft;
}

describe('what a screen is given, so that it adds up nothing itself', () => {
  it('what is held back for the fee of the claim: with what was paid and what is left, all the channel holds', async () => {
    const address = await opened();
    expect((await view(payer, address)).heldBack).toBe(0n);
    const draft = await payment(address, 3n * COIN);
    payer.allowBroadcast = true;
    await pay(draft);
    for (const who of [payer, receiver]) {
      const { holds, paid: given, left, heldBack } = await view(who, address);
      expect(heldBack).toBe(draft.fee);
      expect(given.coin + left.coin + heldBack).toBe(holds.coin);
    }
    expect(draft.fee).toBeGreaterThan(0n);
  });

  it('whether there is a payment to claim: only for the one who is paid, and not once it is claimed', async () => {
    const address = await opened();
    expect((await view(payer, address)).canClaim).toBe(false);
    await paid(address, COIN);
    expect((await view(payer, address)).canClaim).toBe(false);
    expect((await view(receiver, address)).canClaim).toBe(true);
    const draft = await claimDrawn(address);
    receiver.allowBroadcast = true;
    await claim(draft);
    expect((await view(receiver, address)).canClaim).toBe(false);
  });

  it('that nothing is in it before its funding is out, and once all of it is gone', async () => {
    const draft = await drawn();
    chain.refuse = 'bad-txns-inputs-missingorspent';
    payer.allowBroadcast = true;
    expect(await fund(draft)).toMatchObject({ ok: false });
    expect(await view(payer, draft.address)).toMatchObject({ holds: money(0n), fresh: true });

    chain.refuse = null;
    payer.allowBroadcast = true;
    expect(await fund(draft)).toMatchObject({ ok: true });
    chain.mine();
    clockTo((await view(payer, draft.address)).takeBackFrom!);
    const quoted = await quoteTakeBack(draft.address);
    if (!quoted.ok) throw new Error(quoted.message);
    payer.allowBroadcast = true;
    await takeBack(quoted.draft);
    expect(await view(payer, draft.address)).toMatchObject({ holds: money(0n), fresh: true });
  });

  it('what a take-back brings, its fee taken off, or what the fee costs the wallet where the channel holds no coin', async () => {
    const address = await opened();
    clockTo((await view(payer, address)).takeBackFrom!);
    const quoted = await quoteTakeBack(address);
    if (!quoted.ok) throw new Error(quoted.message);
    const { arrives, needsCoin, fee } = quoted.draft;
    expect(needsCoin).toBe(0n);
    const before = sumOf(chain.unspent(lockOf(payer)));
    payer.allowBroadcast = true;
    await takeBack(quoted.draft);
    expect(sumOf(chain.unspent(lockOf(payer))) - before).toBe(arrives.coin);
    expect(arrives).toEqual(money(10n * COIN - fee));

    chain.divisions.WHOLE = 0;
    chain.give(whole(payer, 4n * COIN), 0n);
    const assetOnly = await opened(20, money(0n, { WHOLE: 4n * COIN }));
    clockTo((await view(payer, assetOnly)).takeBackFrom!);
    const second = await quoteTakeBack(assetOnly);
    if (!second.ok) throw new Error(second.message);
    expect(second.draft).toMatchObject({ arrives: money(0n, { WHOLE: 4n * COIN }), needsCoin: second.draft.fee });
  });
});

describe('what a person is told of a refusal', () => {
  it('is the reason of the node alone, never the bytes of the transaction, whichever act was refused', async () => {
    const said = (answer: object, rawHex: string) => {
      const { message } = answer as { message: string };
      expect(answer).toMatchObject({ ok: false, changed: true });
      expect(message).toBe('The network did not take it, so nothing was sent. Look at the channel again. The reason it gave: min relay fee not met');
      expect(message).not.toContain(rawHex.slice(0, 16));
    };
    const first = await drawn();
    chain.refuse = 'min relay fee not met';
    payer.allowBroadcast = true;
    said(await fund(first), first.rawHex);
    chain.refuse = null;

    const address = await opened(20);
    await paid(address, COIN);
    await channelsOf(receiver);
    const claimed = await claimDrawn(address);
    chain.refuse = 'min relay fee not met';
    receiver.allowBroadcast = true;
    said(await claim(claimed), claimed.rawHex);
    chain.refuse = null;
    clockTo((await view(payer, address)).takeBackFrom!);
    const back = await quoteTakeBack(address);
    if (!back.ok) throw new Error(back.message);
    chain.refuse = 'min relay fee not met';
    payer.allowBroadcast = true;
    said(await takeBack(back.draft), back.draft.rawHex);
  });

  it('is what to do and no more on a channel that takes no further payment', async () => {
    const address = await opened();
    const rows = await kept(payer);
    rows[0].noMore = true;
    await storage.set(nameOf(payer), rows);
    const words = 'No more can be paid on this channel. When its lock ends, take back what is left, and open a new one to go on paying.';
    expect((await view(payer, address)).noMore).toBe(words);
    expect(await quotePay(address, money(COIN))).toMatchObject({ ok: false, message: words });
  });

  it('names no server and no relay: says what did not reach whom', async () => {
    const address = await opened();
    fakeRelays.down = true;
    const silent = await paid(address, COIN);
    fakeRelays.down = false;
    fakeRelays.refusing = true;
    const again = await publishAgain(address);
    fakeRelays.refusing = false;
    fakeRelays.down = true;
    as(receiver);
    const loaded = await loadChannels();
    const words = [silent.ok && silent.note, !again.ok && again.message, loaded.ok && loaded.relayNote];
    expect(words).toEqual([
      'The payment is signed and kept on this phone, but sending it got no answer. Send it again so the other side sees it.',
      'The payment is signed and kept on this phone, but it was turned down on the way. Send it again so the other side sees it.',
      'The phone could not check for new payments, so one made to you since the last look may not show yet. It checks again the next time you open your payment channels.',
    ]);
  });
});

describe('claiming', () => {
  it('brings the receiver the best payment kept, and leaves the rest in the channel', async () => {
    const address = await opened();
    await paid(address, COIN);
    await paid(address, 2n * COIN);
    await channelsOf(receiver);
    const draft = await claimDrawn(address);
    expect(draft).toMatchObject({ paid: money(3n * COIN), needsCoin: 0n });
    expect((await view(receiver, address)).needsCoin).toBe(0n);
    expect(chain.sent).toHaveLength(1);
    receiver.allowBroadcast = true;
    expect(await claim(draft)).toEqual({ ok: true, txid: draft.txid });
    expect(sumOf(chain.unspent(lockOf(receiver)))).toBe(3n * COIN);
    expect(await view(receiver, address)).toMatchObject({ paid: money(0n), holds: money(7n * COIN - draft.fee) });
    // What was claimed is no longer on offer: the payer's next payment starts again from nothing.
    expect((await payment(address, COIN)).total).toEqual(money(COIN));
  });

  describe('asks the relays first', () => {
    const NOT_ALL =
      'Not everything could be checked, so a larger payment to you may not show here. A claim takes this one, and anything more would have to be paid to you again. If there is time, look again later.';
    /** 1 paid, and seen by the one who is paid; then 4 more, which the phone has not looked for. */
    async function paidSince() {
      const address = await opened();
      await paid(address, COIN);
      const older = held();
      await channelsOf(receiver);
      await paid(address, 4n * COIN);
      return { address, older };
    }
    async function claimed(draft: ClaimDraft) {
      receiver.allowBroadcast = true;
      expect(await claim(draft)).toEqual({ ok: true, txid: draft.txid });
      return sumOf(chain.unspent(lockOf(receiver)));
    }

    it('so that a payment made since the last look is the one claimed, with nothing to say when all of them answered', async () => {
      const { address } = await paidSince();
      const draft = await claimDrawn(address);
      expect(draft).toMatchObject({ paid: money(5n * COIN), note: null });
      expect(await claimed(draft)).toBe(5n * COIN);
    });

    it.each(['the first', 'the second'])('all answering, and only %s with the payment made since: that one is claimed, with nothing to say', async (which) => {
      const { address, older } = await paidSince();
      const newer = held();
      if (which === 'the first') fakeRelays.behind = [older];
      else {
        fakeRelays.lose(newer);
        fakeRelays.given([older]);
        fakeRelays.behind = [newer];
      }
      const draft = await claimDrawn(address);
      expect(draft).toMatchObject({ paid: money(5n * COIN), note: null });
      expect(await claimed(draft)).toBe(5n * COIN);
    });

    it('one silent, and the other a payment behind: says that a larger one may not show, and the claim can still be sent', async () => {
      const { address, older } = await paidSince();
      fakeRelays.behind = [older];
      fakeRelays.silent = true;
      const draft = await claimDrawn(address);
      expect(draft).toMatchObject({ paid: money(COIN), note: NOT_ALL });
      expect(await claimed(draft)).toBe(COIN);
    });

    it('one silent, and the other with the larger: draws that, and says it all the same', async () => {
      const { address } = await paidSince();
      fakeRelays.behind = [held()];
      fakeRelays.silent = true;
      expect(await claimDrawn(address)).toMatchObject({ paid: money(5n * COIN), note: NOT_ALL });
    });

    it('none answering: draws what the phone has, says so, and it can still be sent', async () => {
      const { address } = await paidSince();
      fakeRelays.down = true;
      const draft = await claimDrawn(address);
      expect(draft).toMatchObject({ paid: money(COIN), note: NOT_ALL });
      expect(await claimed(draft)).toBe(COIN);
    });

    it('another wallet opened meanwhile: nothing is drawn', async () => {
      const { address } = await paidSince();
      as(receiver);
      fakeRelays.onCall = () => as(payer);
      expect(await quoteClaim(address)).toEqual({ ok: false, changed: true, message: 'This was drawn for another wallet or network. Draw it again.' });
    });

    it('a payment it brings shows a hidden channel again, as one a look brings does', async () => {
      const { address } = await paidSince();
      as(receiver);
      expect(await hideChannel(address, true)).toEqual({ ok: true });
      await claimDrawn(address);
      expect((await channelsOf(receiver, false))[0]).toMatchObject({ hidden: false, paid: money(5n * COIN) });
    });

    it('and takes in nothing of another channel between the same two, whichever of them asks', async () => {
      const address = await opened();
      await paid(address, COIN);
      await paid(await opened(60), 4n * COIN);
      await channelsOf(receiver);
      expect(await claimDrawn(address)).toMatchObject({ paid: money(COIN) });
      as(payer);
      expect(await quoteClaim(address)).toEqual({ ok: false, message: 'Only the one who is paid from this channel can do that.' });
      expect(await signedHere()).toHaveLength(1);
    });

    it('and says of the payment it drew, not of the one last seen, whether its money is in a block', async () => {
      const { address } = await paidSince();
      expect(await claimDrawn(address)).toMatchObject({ paidConfirmed: true });
      as(payer);
      const more = await quoteFund(address, money(10n * COIN));
      if (!more.ok) throw new Error(more.message);
      payer.allowBroadcast = true;
      expect(await fund(more.draft)).toMatchObject({ ok: true });
      await paid(address, 10n * COIN);
      expect(await claimDrawn(address)).toMatchObject({ paid: money(15n * COIN), paidConfirmed: false });
      chain.mine();
      expect(await claimDrawn(address)).toMatchObject({ paid: money(15n * COIN), paidConfirmed: true });
    });
  });

  describe('MONEY: asks once more before it is sent', () => {
    const MORE = { ok: false, changed: true, message: 'More was paid to you since this was drawn, so nothing was claimed yet. Look at it again.' };
    const LESS = { ok: false, changed: true, message: 'The channel has changed since this was drawn. Look at it again.' };
    /** A channel of 10 with 1 paid on it, and the claim of that 1 drawn. */
    async function oneDrawn() {
      const address = await opened();
      await paid(address, COIN);
      await channelsOf(receiver);
      const draft = await claimDrawn(address);
      expect(draft).toMatchObject({ paid: money(COIN), note: null });
      return { address, draft };
    }
    /** The one who is paid confirms it. */
    async function confirmed(draft: ClaimDraft) {
      as(receiver);
      receiver.allowBroadcast = true;
      const done = await claim(draft);
      expect(receiver.allowBroadcast).toBe(false);
      return done;
    }
    async function funded(address: string) {
      as(payer);
      const more = await quoteFund(address, money(10n * COIN));
      if (!more.ok) throw new Error(more.message);
      payer.allowBroadcast = true;
      expect(await fund(more.draft)).toMatchObject({ ok: true });
      return more.draft.txid;
    }
    const arrived = () => sumOf(chain.unspent(lockOf(receiver)));
    /** A channel of so much coin and 6 of an asset. */
    async function openedWithAsset(coin: bigint) {
      chain.divisions.WHOLE = 0;
      chain.give(whole(payer, 10n * COIN), 0n);
      return opened(30, money(coin, { WHOLE: 6n * COIN }));
    }
    const onChannel = async () => chain.unspent(bytesToHex(p2shOutputScript(hexToBytes((await kept(receiver))[0].script as string))));

    it('a payment made since it was drawn: nothing is sent, it is told why, and drawn anew it is of both and goes through', async () => {
      const { address, draft } = await oneDrawn();
      expect(await paid(address, 4n * COIN)).toMatchObject({ ok: true, published: true });
      const sent = chain.sent.length;
      expect(await confirmed(draft)).toEqual(MORE);
      expect(chain.sent).toHaveLength(sent);
      // What came is on the phone, with nothing asked again.
      expect((await channelsOf(receiver, false))[0]).toMatchObject({ paid: money(5n * COIN), canClaim: true });
      const anew = await claimDrawn(address);
      expect(anew.paid).toEqual(money(5n * COIN));
      expect(await confirmed(anew)).toEqual({ ok: true, txid: anew.txid });
      expect(arrived()).toBe(5n * COIN);
    });

    it('the same where it was made on money added since, a coin this phone has not seen', async () => {
      const { address, draft } = await oneDrawn();
      await funded(address);
      await paid(address, 14n * COIN);
      const sent = chain.sent.length;
      expect(await confirmed(draft)).toEqual(MORE);
      expect(chain.sent).toHaveLength(sent);
      const anew = await claimDrawn(address);
      expect(anew.paid).toEqual(money(15n * COIN));
      expect(await confirmed(anew)).toEqual({ ok: true, txid: anew.txid });
      expect(arrived()).toBe(15n * COIN);
    });

    it('the same where the payment since is of an asset; and with more of the coin but less of the asset, only that it has changed', async () => {
      const address = await openedWithAsset(10n * COIN);
      await paid(address, COIN);
      await channelsOf(receiver);
      const draft = await claimDrawn(address);
      await paid(address, 0n, { WHOLE: 2n * COIN });
      const sent = chain.sent.length;
      expect(await confirmed(draft)).toEqual(MORE);
      const anew = await claimDrawn(address);
      expect(anew.paid).toEqual(money(COIN, { WHOLE: 2n * COIN }));
      (await onChannel()).find((coin) => coin.value === 0n)!.spent = true;
      await paid(address, 3n * COIN);
      expect(await confirmed(anew)).toEqual(LESS);
      expect((await claimDrawn(address)).paid.coin).toBeGreaterThan(COIN);
      expect(chain.sent).toHaveLength(sent);
    });

    it('one relay silent, and the other with the larger: not sent', async () => {
      const { address, draft } = await oneDrawn();
      await paid(address, 4n * COIN);
      fakeRelays.behind = [held()];
      fakeRelays.silent = true;
      const sent = chain.sent.length;
      expect(await confirmed(draft)).toEqual(MORE);
      expect(chain.sent).toHaveLength(sent);
    });

    /** Of the two relays the one that has the payment falls silent, or both do. */
    const fallsSilent = (which: string) => Object.assign(fakeRelays, which === 'one relay' ? { behind: [held()], silent: true } : { down: true });

    it.each(['one relay', 'both'])('%s silent at the confirm alone: not sent, the next review says it, and its confirm sends', async (which) => {
      const { address, draft } = await oneDrawn();
      const sent = chain.sent.length;
      fallsSilent(which);
      expect(await confirmed(draft)).toEqual({ ok: false, changed: true, message: 'Not everything could be checked for a larger payment this time, so nothing was claimed yet. Look at it again.' });
      expect(chain.sent).toHaveLength(sent);
      const anew = await claimDrawn(address);
      expect(anew).toMatchObject({ paid: money(COIN), note: expect.stringMatching(/^Not everything could be checked, so a larger payment to you may not show here/) });
      expect(await confirmed(anew)).toEqual({ ok: true, txid: anew.txid });
      expect(arrived()).toBe(COIN);
    });

    it.each(['one relay', 'both'])('%s silent from the review on, which said so: sent at the first confirm, as a dead relay must not stop a claim', async (which) => {
      const address = await opened();
      await paid(address, COIN);
      await channelsOf(receiver);
      fallsSilent(which);
      const draft = await claimDrawn(address);
      expect(draft.note).toMatch(/^Not everything could be checked, so a larger payment/);
      expect(await confirmed(draft)).toEqual({ ok: true, txid: draft.txid });
      expect(arrived()).toBe(COIN);
    });

    it('nothing new: both are asked, and it is sent, once', async () => {
      const { draft } = await oneDrawn();
      const sent = chain.sent.length;
      fakeRelays.calls = [];
      chain.asked = [];
      expect(await confirmed(draft)).toEqual({ ok: true, txid: draft.txid });
      expect(chain.sent.slice(sent)).toEqual([draft.rawHex]);
      expect(fakeRelays.calls.some((call) => 'read' in call)).toBe(true);
      expect(chain.asked).toContain(ELECTRUM_METHODS.listUnspent);
      expect(given()).toEqual([]);
      // The next one has to be confirmed by itself.
      expect(await claim(draft)).toEqual({ ok: false, message: 'Confirm it first.' });
    });

    it('what is sent is what was reviewed, where one drawn now would take another coin of the wallet for its fee', async () => {
      const address = await openedWithAsset(0n);
      await paid(address, 0n, { WHOLE: 2n * COIN });
      await channelsOf(receiver);
      chain.give(lockOf(receiver), COIN);
      const draft = await claimDrawn(address);
      // Kept apart: a draft written over on its way would be compared with itself.
      const { rawHex, txid } = draft;
      expect(draft.needsCoin).toBeGreaterThan(0n);
      chain.give(lockOf(receiver), 5n * COIN);
      expect((await claimDrawn(address)).txid).not.toBe(txid);
      expect(await confirmed(draft)).toEqual({ ok: true, txid });
      expect(chain.sent.slice(-1)).toEqual([rawHex]);
    });

    it('the chain does not answer: nothing is sent, and the same claim goes once it does', async () => {
      const { draft } = await oneDrawn();
      const sent = chain.sent.length;
      chain.down = true;
      chain.asked = [];
      expect(await confirmed(draft)).toEqual({ ok: false, message: 'The network did not answer. Try again.' });
      expect(chain.asked).not.toContain(ELECTRUM_METHODS.txBroadcast);
      expect(chain.sent).toHaveLength(sent);
      chain.down = false;
      expect(await confirmed(draft)).toEqual({ ok: true, txid: draft.txid });
      expect(arrived()).toBe(COIN);
    });

    it('less is left than was drawn, then nothing: not sent, and it is not said that more was paid', async () => {
      const { address } = await oneDrawn();
      const added = await funded(address);
      await paid(address, 14n * COIN);
      const draft = await claimDrawn(address);
      expect(draft.paid).toEqual(money(15n * COIN));
      const sent = chain.sent.length;
      const coins = await onChannel();
      coins.find((coin) => coin.txid === added)!.spent = true;
      expect(await confirmed(draft)).toEqual(LESS);
      const anew = await claimDrawn(address);
      expect(anew.paid).toEqual(money(COIN));
      for (const coin of coins) coin.spent = true;
      expect(await confirmed(anew)).toEqual({ ok: false, changed: true, message: 'There is no payment to claim on this channel.' });
      expect(chain.sent).toHaveLength(sent);
    });

    it('not armed, or from another wallet: nobody is asked at all', async () => {
      const { draft } = await oneDrawn();
      const sent = chain.sent.length;
      fakeRelays.calls = [];
      chain.asked = [];
      expect(await claim(draft)).toEqual({ ok: false, message: 'Confirm it first.' });
      as(payer);
      payer.allowBroadcast = true;
      expect(await claim(draft)).toMatchObject({ ok: false, changed: true, message: expect.stringMatching(/another wallet/) });
      expect(payer.allowBroadcast).toBe(false);
      expect(fakeRelays.calls).toEqual([]);
      expect(chain.asked).toEqual([]);
      expect(chain.sent).toHaveLength(sent);
    });

    it('another wallet opened while it asks: nothing is sent', async () => {
      const { draft } = await oneDrawn();
      const sent = chain.sent.length;
      fakeRelays.onCall = () => as(payer);
      expect(await confirmed(draft)).toEqual({ ok: false, changed: true, message: 'This was drawn for another wallet or network. Draw it again.' });
      expect(chain.sent).toHaveLength(sent);
    });

    it.each(['and nothing since', 'and more paid on the rest since'])('it went and its answer was lost, %s: pressed again it is told that it went', async (since) => {
      const { address, draft } = await oneDrawn();
      const sent = chain.sent.length;
      chain.onBroadcast = async (rawHex) => {
        chain.onBroadcast = null;
        await chain.client.request(ELECTRUM_METHODS.txBroadcast, [rawHex]);
        throw new Error('timeout');
      };
      expect(await confirmed(draft)).toMatchObject({ ok: false, message: expect.stringMatching(/not known yet whether this was sent\. Press again to check\./) });
      if (since !== 'and nothing since') await paid(address, 4n * COIN);
      expect(await confirmed(draft)).toEqual({ ok: true, txid: draft.txid });
      expect(chain.sent.slice(sent)).toEqual([draft.rawHex]);
      expect(arrived()).toBe(COIN);
    });

    it('the same with a relay fallen silent since, on a server that still lists the coins as they were: never that nothing was claimed', async () => {
      const { draft } = await oneDrawn();
      const sent = chain.sent.length;
      const request = chain.client.request;
      const listed = new Map<string, unknown>();
      let went = false;
      chain.client.request = (async (method: string, params?: unknown[]) => {
        const asked = JSON.stringify([method, params]);
        if (went && listed.has(asked)) return listed.get(asked);
        const answer = await request(method, params);
        if (method === ELECTRUM_METHODS.listUnspent) listed.set(asked, answer);
        if (method !== ELECTRUM_METHODS.txBroadcast) return answer;
        went = true;
        throw new Error('timeout');
      }) as typeof request;
      expect(await confirmed(draft)).toMatchObject({ ok: false, message: expect.stringMatching(/Press again to check\./) });
      fakeRelays.down = true;
      expect(await confirmed(draft)).toEqual({ ok: true, txid: draft.txid });
      expect(chain.sent.slice(sent)).toEqual([draft.rawHex]);
    });
  });

  describe('MONEY: a claim that was handed over, its answer lost, and never arrived', () => {
    const LOST = { ok: false, message: expect.stringMatching(/not known yet whether this was sent\. Press again to check\. It cannot be sent twice\./) };
    /** Every transaction handed to the server from now on, taken or not; the first is lost on the way. */
    function firstLost(): string[] {
      const handed: string[] = [];
      chain.onBroadcast = (rawHex) => {
        handed.push(rawHex);
        if (handed.length === 1) throw new Error('timeout');
      };
      return handed;
    }
    async function confirmed<D>(who: LiveWalletService, act: (draft: D) => Promise<unknown>, draft: D) {
      as(who);
      who.allowBroadcast = true;
      const done = await act(draft);
      expect(who.allowBroadcast).toBe(false);
      return done;
    }
    /** 1 paid, and its claim lost on the way. */
    async function oneLost() {
      const address = await opened();
      await paid(address, COIN);
      await channelsOf(receiver);
      const draft = await claimDrawn(address);
      const handed = firstLost();
      expect(await confirmed(receiver, claim, draft)).toEqual(LOST);
      return { address, draft, handed };
    }
    /** The one who is paid opens a channel of its own: a payment like any other of the wallet's. */
    async function sendDrawn() {
      chain.give(lockOf(receiver), 5n * COIN);
      as(receiver);
      const quoted = await quoteOpen(keyOf(payer), 30, money(COIN));
      if (!quoted.ok) throw new Error(quoted.message);
      return quoted.draft;
    }
    const arrived = () => sumOf(chain.unspent(lockOf(receiver)));

    it('and more paid since: the claim of all of it is what goes, never the lost one in its place', async () => {
      const { address, draft, handed } = await oneLost();
      expect(await paid(address, 4n * COIN)).toMatchObject({ ok: true, published: true });
      expect(await confirmed(receiver, claim, draft)).toMatchObject({ ok: false, changed: true, message: expect.stringMatching(/^More was paid to you/) });
      const anew = await claimDrawn(address);
      expect(anew.paid).toEqual(money(5n * COIN));
      expect(await confirmed(receiver, claim, anew)).toEqual({ ok: true, txid: anew.txid });
      expect(handed).toEqual([draft.rawHex, anew.rawHex]);
      expect(arrived()).toBe(5n * COIN);
    });

    it('and nothing since: pressed again the same goes, once', async () => {
      const { draft, handed } = await oneLost();
      expect(await confirmed(receiver, claim, draft)).toEqual({ ok: true, txid: draft.txid });
      expect(handed).toEqual([draft.rawHex, draft.rawHex]);
      expect(arrived()).toBe(COIN);
    });

    it('is not handed over again by the next payment of the wallet, which goes at once', async () => {
      const { draft, handed } = await oneLost();
      const other = await sendDrawn();
      expect(await confirmed(receiver, fund, other)).toEqual({ ok: true, txid: other.txid });
      expect(handed).toEqual([draft.rawHex, other.rawHex]);
    });

    it('while a payment of the wallet whose answer was lost is still handed over before a claim, which waits for it', async () => {
      const address = await opened();
      await paid(address, COIN);
      await channelsOf(receiver);
      const other = await sendDrawn();
      const handed = firstLost();
      expect(await confirmed(receiver, fund, other)).toEqual(LOST);
      const draft = await claimDrawn(address);
      expect(await confirmed(receiver, claim, draft)).toMatchObject({ ok: false, message: expect.stringMatching(/^Your last transaction on Evrmore was sent\./) });
      expect(handed).toEqual([other.rawHex, other.rawHex]);
      expect(await confirmed(receiver, claim, draft)).toEqual({ ok: true, txid: draft.txid });
      expect(handed.slice(2)).toEqual([draft.rawHex]);
    });
  });

  describe('MONEY: a payment kept in an asset the network says nothing of', () => {
    const unreadOf = (names: string) =>
      `The network did not say how far ${names} can be split, so a payment to you could not be read. This claim may take less than you were paid, and the rest would have to be paid to you again.`;
    const NOT_ALL = expect.stringMatching(/^Not everything could be checked, so a larger payment/);
    const NOW_UNREAD = { ok: false, changed: true, message: 'A payment to you could not be read this time, so nothing was claimed yet. Look at it again.' };
    const amountOf = (who: LiveWalletService, name: string) =>
      bytesToHex(buildTransferAssetScriptFromHash160(addressToHash160(who.deriveKey(0).address).hash, name, 10n * COIN));
    async function put(address: string, more: ReturnType<typeof money>) {
      as(payer);
      const quoted = await quoteFund(address, more);
      if (!quoted.ok) throw new Error(quoted.message);
      payer.allowBroadcast = true;
      expect(await fund(quoted.draft)).toMatchObject({ ok: true });
      chain.mine();
      return quoted.draft.txid;
    }
    /** The payer puts an asset in and pays 2 of it. Their own phone knows how it divides, and no server says it from then on. */
    async function paidIn(name: string, address: string) {
      chain.divisions[name] = 0;
      chain.give(amountOf(payer, name), 0n);
      await put(address, money(0n, { [name]: 6n * COIN }));
      expect(await paid(address, 0n, { [name]: 2n * COIN })).toMatchObject({ ok: true, published: true });
      chain.divisions[name] = 99;
    }
    /** 1 paid, and known to the one who is paid. */
    async function onePaid() {
      const address = await opened();
      await paid(address, COIN);
      await channelsOf(receiver);
      return address;
    }
    async function newerUnread() {
      const address = await onePaid();
      await paidIn('WHOLE', address);
      await channelsOf(receiver);
      return address;
    }
    async function confirmed(draft: ClaimDraft) {
      as(receiver);
      receiver.allowBroadcast = true;
      const done = await claim(draft);
      expect(receiver.allowBroadcast).toBe(false);
      return done;
    }
    const arrived = () => sumOf(chain.unspent(lockOf(receiver)));
    const onChannel = async () => chain.unspent(bytesToHex(p2shOutputScript(hexToBytes((await kept(receiver))[0].script as string))));

    it('the claim of an older one, which leaves that one worth nothing, says so before it is confirmed, and goes', async () => {
      const address = await newerUnread();
      const draft = await claimDrawn(address);
      expect(draft).toMatchObject({ paid: money(COIN), note: null, unread: unreadOf('WHOLE') });
      expect(await confirmed(draft)).toEqual({ ok: true, txid: draft.txid });
      expect(arrived()).toBe(COIN);
      // What the note is for: of the 2 paid in the asset nothing is left to claim.
      chain.divisions.WHOLE = 0;
      expect((await view(receiver, address)).paid).toEqual(money(0n));
    });

    it('read as soon as the network says it: the claim is of both, with nothing to say', async () => {
      const address = await newerUnread();
      chain.divisions.WHOLE = 0;
      expect(await claimDrawn(address)).toMatchObject({ paid: money(COIN, { WHOLE: 2n * COIN }), note: null, unread: null });
    });

    it('made while the review is open: nothing is sent, the next review says it, and its confirm sends', async () => {
      const address = await onePaid();
      const draft = await claimDrawn(address);
      expect(draft).toMatchObject({ note: null, unread: null });
      await paidIn('WHOLE', address);
      const sent = chain.sent.length;
      expect(await confirmed(draft)).toEqual(NOW_UNREAD);
      expect(chain.sent).toHaveLength(sent);
      const anew = await claimDrawn(address);
      expect(anew).toMatchObject({ paid: money(COIN), note: null, unread: unreadOf('WHOLE') });
      expect(await confirmed(anew)).toEqual({ ok: true, txid: anew.txid });
      expect(arrived()).toBe(COIN);
    });

    it('another one, in another asset, made while the review of the first is open: that is new too', async () => {
      const address = await newerUnread();
      const draft = await claimDrawn(address);
      await paidIn('ANOTHER', address);
      const sent = chain.sent.length;
      expect(await confirmed(draft)).toEqual(NOW_UNREAD);
      expect(chain.sent).toHaveLength(sent);
      const anew = await claimDrawn(address);
      expect(anew).toMatchObject({ paid: money(COIN), unread: unreadOf('ANOTHER and WHOLE') });
      expect(await confirmed(anew)).toEqual({ ok: true, txid: anew.txid });
    });

    it('beside relays that do not answer both are said; one of them read before does not stand for the other; and with both read it goes', async () => {
      const address = await onePaid();
      fakeRelays.down = true;
      const silent = await claimDrawn(address);
      expect(silent).toMatchObject({ note: NOT_ALL, unread: null });
      fakeRelays.down = false;
      await paidIn('WHOLE', address);
      const sent = chain.sent.length;
      expect(await confirmed(silent)).toEqual(NOW_UNREAD);
      const unread = await claimDrawn(address);
      expect(unread).toMatchObject({ note: null, unread: unreadOf('WHOLE') });
      fakeRelays.down = true;
      expect(await confirmed(unread)).toMatchObject({ ok: false, changed: true, message: expect.stringMatching(/^Not everything could be checked for a larger payment this time/) });
      expect(chain.sent).toHaveLength(sent);
      const both = await claimDrawn(address);
      expect(both).toMatchObject({ paid: money(COIN), note: NOT_ALL, unread: unreadOf('WHOLE') });
      expect(await confirmed(both)).toEqual({ ok: true, txid: both.txid });
    });

    it('what was said and is so no longer does not hold the claim back', async () => {
      const address = await newerUnread();
      fakeRelays.down = true;
      const draft = await claimDrawn(address);
      expect(draft).toMatchObject({ note: NOT_ALL, unread: unreadOf('WHOLE') });
      fakeRelays.down = false;
      // The asset has left the channel, and the payment made from it is worth nothing.
      (await onChannel()).find((coin) => coin.value === 0n)!.spent = true;
      expect(await claimDrawn(address)).toMatchObject({ paid: money(COIN), note: null, unread: null });
      expect(await confirmed(draft)).toEqual({ ok: true, txid: draft.txid });
    });

    it('nothing is said of such an asset that no payment spends, which anyone can send there', async () => {
      const address = await onePaid();
      chain.divisions.WHOLE = 99;
      const script = hexToBytes((await kept(receiver))[0].script as string);
      chain.give(bytesToHex(p2shAssetScript(script, 'WHOLE', 5n * COIN, EVRMORE_MAINNET)), 0n);
      chain.mine();
      const draft = await claimDrawn(address);
      expect((await kept(receiver))[0].coins).toHaveLength(2);
      expect(draft).toMatchObject({ paid: money(COIN), note: null, unread: null });
      expect(await confirmed(draft)).toEqual({ ok: true, txid: draft.txid });
    });

    it('nor of a payment that another of its coins has left: it is worth nothing, however the asset divides', async () => {
      const address = await onePaid();
      const added = await put(address, money(3n * COIN));
      await paidIn('WHOLE', address);
      expect(await claimDrawn(address)).toMatchObject({ paid: money(COIN), unread: unreadOf('WHOLE') });
      (await onChannel()).find((coin) => coin.txid === added)!.spent = true;
      expect(await claimDrawn(address)).toMatchObject({ paid: money(COIN), note: null, unread: null });
    });

    it('the payer, whose phone does not know how it divides either, pays nothing more until the network says it: not even of the coin', async () => {
      const address = await newerUnread();
      const rows = await kept(payer);
      delete rows[0].steps;
      await storage.set(nameOf(payer), rows);
      as(payer);
      expect(await quotePay(address, money(5n * COIN))).toEqual({ ok: false, message: 'The network did not answer. Try again.' });
      chain.divisions.WHOLE = 0;
      expect(await payment(address, 5n * COIN)).toMatchObject({ total: money(6n * COIN, { WHOLE: 2n * COIN }) });
    });
  });

  it('a claimed payment is still on the relays, and brings nothing back to claim', async () => {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    const draft = await claimDrawn(address);
    const told = given().length;
    receiver.allowBroadcast = true;
    expect(await claim(draft)).toEqual({ ok: true, txid: draft.txid });
    // Only the payer could take it off, so the relays are not asked to.
    expect(given()).toHaveLength(told);
    for (const restore of [false, true]) {
      if (restore) await wipe(receiver);
      expect(says(held()).partialTxHex).toBe((await signedHere())[0]);
      expect(await view(receiver, address)).toMatchObject({ canClaim: false, claimSoon: false, paid: money(0n) });
      expect(await quoteClaim(address)).toMatchObject({ ok: false, message: 'There is no payment to claim on this channel.' });
      chain.mine();
    }
  });

  it('says there is nothing to claim when there is not, and only the receiver claims', async () => {
    const address = await opened();
    expect(await quoteClaim(address)).toMatchObject({ ok: false, message: expect.stringMatching(/paid from/) });
    await paid(address, COIN);
    await channelsOf(receiver);
    receiver.allowBroadcast = true;
    await claim(await claimDrawn(address));
    as(receiver);
    expect(await quoteClaim(address)).toMatchObject({ ok: false, message: expect.stringMatching(/no payment/) });
  });

  it('rule 8: not unless armed, and not from another wallet', async () => {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    const draft = await claimDrawn(address);
    expect(await claim(draft)).toMatchObject({ ok: false });
    as(payer);
    payer.allowBroadcast = true;
    expect(await claim(draft)).toMatchObject({ ok: false, changed: true });
    expect(payer.allowBroadcast).toBe(false);
    expect(chain.sent).toHaveLength(1);
    expect(chain.sent).toHaveLength(1);
  });
});

describe('rule 7: the day the payer can take the money back', () => {
  it("comes from the oldest coin's own confirmation, by the chain's clock", async () => {
    const address = await opened();
    const confirmedAt = chain.height;
    const from = chain.medianTime(confirmedAt - 1) + lockOfDays(30);
    expect((await view(payer, address)).takeBackFrom).toBe(from);

    // More money ten days later does not move the day.
    clockTo(chain.clock + 10 * DAY);
    const more = await quoteFund(address, money(5n * COIN));
    if (!more.ok) throw new Error(more.message);
    payer.allowBroadcast = true;
    await fund(more.draft);
    chain.mine();
    expect(await view(payer, address)).toMatchObject({ takeBackFrom: from, holds: money(15n * COIN) });
    // The receiver is given the same day.
    await paid(address, COIN);
    expect((await view(receiver, address)).takeBackFrom).toBe(from);
  });

  it('the payer is not offered it before, whatever the phone thinks the time is', async () => {
    const address = await opened();
    const from = (await view(payer, address)).takeBackFrom!;
    clockTo(from - 60);
    const phone = vi.spyOn(Date, 'now').mockReturnValue((from + 365 * DAY) * 1000);
    expect((await view(payer, address)).canTakeBack).toBe(false);
    expect(await quoteTakeBack(address)).toEqual({ ok: false, changed: true, message: 'The lock has not ended yet.' });
    phone.mockRestore();

    clockTo(from);
    expect((await view(payer, address)).canTakeBack).toBe(true);
    const quoted = await quoteTakeBack(address);
    if (!quoted.ok) throw new Error(quoted.message);
    expect(quoted.draft.back).toEqual(money(10n * COIN));
    const before = sumOf(chain.unspent(lockOf(payer)));
    payer.allowBroadcast = true;
    expect(await takeBack(quoted.draft)).toMatchObject({ ok: true, txid: quoted.draft.txid });
    expect(sumOf(chain.unspent(lockOf(payer)))).toBe(before + 10n * COIN - quoted.draft.fee);
    expect(await view(payer, address)).toMatchObject({ holds: money(0n), canTakeBack: false });
  });

  it('is the payer\'s alone, the lock ended or not: the one who is paid claims, and takes nothing back', async () => {
    const address = await opened();
    await paid(address, COIN);
    await channelsOf(receiver);
    const notTheirs = { ok: false, message: 'Only the one who pays into this channel can do that.' };
    expect(await quoteTakeBack(address)).toEqual(notTheirs);
    clockTo((await view(payer, address)).takeBackFrom!);
    as(receiver);
    expect(await quoteTakeBack(address)).toEqual(notTheirs);
    // While the payer is offered it by then.
    as(payer);
    expect(await quoteTakeBack(address)).toMatchObject({ ok: true });
  });

  it('only the money whose own lock has ended goes back', async () => {
    const address = await opened();
    const from = (await view(payer, address)).takeBackFrom!;
    clockTo(from - 5 * DAY);
    const more = await quoteFund(address, money(5n * COIN));
    if (!more.ok) throw new Error(more.message);
    payer.allowBroadcast = true;
    await fund(more.draft);
    chain.mine();
    clockTo(from);
    const quoted = await quoteTakeBack(address);
    if (!quoted.ok) throw new Error(quoted.message);
    expect(quoted.draft.back).toEqual(money(10n * COIN));
    payer.allowBroadcast = true;
    await takeBack(quoted.draft);
    const left = await view(payer, address);
    expect(left).toMatchObject({ holds: money(5n * COIN), canTakeBack: false });
    expect(left.takeBackFrom).toBeGreaterThan(from + 20 * DAY);
  });

  it('the receiver is told in good time: from a quarter of the lock before', async () => {
    const address = await opened();
    await paid(address, COIN);
    const from = (await view(receiver, address)).takeBackFrom!;
    expect((await view(receiver, address)).claimSoon).toBe(false);
    clockTo(from - 8 * DAY);
    expect((await view(receiver, address)).claimSoon).toBe(false);
    clockTo(from - 7 * DAY);
    expect(await view(receiver, address)).toMatchObject({ claimSoon: true, takeBackFrom: from, paid: money(COIN) });
    // It is the receiver who is told, and only with something to claim.
    expect((await view(payer, address)).claimSoon).toBe(false);
    receiver.allowBroadcast = true;
    await claim(await claimDrawn(address));
    expect((await view(receiver, address)).claimSoon).toBe(false);
  });

  it('or from three days before when the lock is short: at once for a lock of a day', async () => {
    const address = await opened(1);
    await paid(address, COIN);
    expect(await view(receiver, address)).toMatchObject({ claimSoon: true, lock: { seconds: lockOfDays(1) } });
    const week = await opened(8);
    await paid(week, COIN);
    const from = (await view(receiver, week)).takeBackFrom!;
    expect((await view(receiver, week)).claimSoon).toBe(false);
    clockTo(from - 3 * DAY + 60);
    expect((await view(receiver, week)).claimSoon).toBe(true);
  });

  it.each([['days', timeoutOfDays(30)], ['blocks', 200]])('MONEY: that it has ended is told to both by the chain, from the first moment for the first of the money: a lock in %s', async (_, timeout) => {
    const script = channelScript({ senderPubkey: payer.deriveKey(0).publicKey, receiverPubkey: receiver.deriveKey(0).publicKey, timeout });
    const address = p2shAddress(script, EVRMORE_MAINNET);
    const row = { script: bytesToHex(script), hidden: false, createdAt: new Date(0).toISOString(), commitments: [], coins: [] };
    for (const who of [payer, receiver]) await storage.set(nameOf(who), [row]);
    chain.give(bytesToHex(p2shOutputScript(script)), 10n * COIN);
    chain.mine(5);
    chain.give(bytesToHex(p2shOutputScript(script)), 2n * COIN);
    await paid(address, COIN);

    const from = (await view(receiver, address)).takeBackFrom!;
    if (timeout === 200) chain.mine(from - chain.height - 1);
    else clockTo(from - 6);
    expect(timeout === 200 ? chain.height : chain.medianTime(chain.height)).toBe(from - 1);
    const phone = vi.spyOn(Date, 'now').mockReturnValue((chain.clock + 365 * DAY) * 1000);
    for (const who of [payer, receiver]) expect(await view(who, address)).toMatchObject({ lockEnded: false, canTakeBack: false });
    phone.mockRestore();
    chain.mine(1, 1);
    expect(await view(payer, address)).toMatchObject({ lockEnded: true, canTakeBack: true });
    expect(await view(receiver, address)).toMatchObject({ lockEnded: true, canTakeBack: false, canClaim: true, claimSoon: true });
  });

  it('rule 8: the take-back is not sent unless armed, nor from another wallet', async () => {
    const address = await opened();
    clockTo((await view(payer, address)).takeBackFrom!);
    as(payer);
    const quoted = await quoteTakeBack(address);
    if (!quoted.ok) throw new Error(quoted.message);
    expect(await takeBack(quoted.draft)).toMatchObject({ ok: false });
    as(receiver);
    receiver.allowBroadcast = true;
    expect(await takeBack(quoted.draft)).toMatchObject({ ok: false, changed: true });
    expect(chain.sent).toHaveLength(1);
    await channelsOf(receiver);
    expect(await quoteTakeBack(address)).toMatchObject({ ok: false });
  });
});

const whole = (who: LiveWalletService, amount: bigint) =>
  bytesToHex(buildTransferAssetScriptFromHash160(addressToHash160(who.deriveKey(0).address).hash, 'WHOLE', amount));

describe('MONEY: what a stranger sends to the address does not hold back what the payer put in', () => {
  /** A channel of 10, and these sent to its address a block later; its locks have ended. */
  async function sentTo(values: readonly bigint[], assets: readonly bigint[] = [], pay = money(10n * COIN)) {
    const address = await opened(30, pay);
    const script = hexToBytes((await kept(payer))[0].script as string);
    const lock = bytesToHex(p2shOutputScript(script));
    const [put] = chain.unspent(lock);
    for (const value of values) chain.give(lock, value);
    for (const amount of assets) chain.give(bytesToHex(p2shAssetScript(script, 'SATORI', amount, EVRMORE_MAINNET)), 0n);
    clockTo((await view(payer, address)).takeBackFrom! + DAY);
    as(payer);
    return { address, lock, put };
  }
  async function takeBackDrawn(address: string) {
    const quoted = await quoteTakeBack(address);
    if (!quoted.ok) throw new Error(quoted.message);
    return quoted.draft;
  }
  async function takenBack(draft: Awaited<ReturnType<typeof takeBackDrawn>>) {
    payer.allowBroadcast = true;
    const before = sumOf(chain.unspent(lockOf(payer)));
    expect(await takeBack(draft)).toMatchObject({ ok: true });
    expect(sumOf(chain.unspent(lockOf(payer))) - before).toBe(draft.arrives.coin);
  }

  it('coins worth less than the fee of taking them stay, are not counted, and are offered no take-back of their own', async () => {
    const { address, lock } = await sentTo([1000n, 1000n, 1000n]);
    expect((await view(payer, address)).canTakeBack).toBe(true);
    const draft = await takeBackDrawn(address);
    expect(draft).toMatchObject({ back: money(10n * COIN), arrives: money(10n * COIN - draft.fee), needsCoin: 0n, more: false });
    await takenBack(draft);
    expect(sumOf(chain.unspent(lock))).toBe(3000n);
    expect(await view(payer, address)).toMatchObject({ holds: money(3000n), lockEnded: true, canTakeBack: false });
    expect(await quoteTakeBack(address)).toEqual({ ok: false, changed: true, message: expect.stringMatching(/worth less than the fee/) });
  });

  it('an asset among them is taken, however little', async () => {
    const { address, lock } = await sentTo([1000n], [1n]);
    const draft = await takeBackDrawn(address);
    expect(draft.back).toEqual(money(10n * COIN, { SATORI: 1n }));
    await takenBack(draft);
    expect(chain.unspent(lock).map((coin) => coin.value)).toEqual([1000n]);
  });

  describe('when the money can come back, with a coin that has come free and is worth less than its fee', () => {
    const DUST_SENT = 100_000n;
    async function added(address: string) {
      as(payer);
      const quoted = await quoteFund(address, money(10n * COIN));
      if (!quoted.ok) throw new Error(quoted.message);
      payer.allowBroadcast = true;
      expect(await fund(quoted.draft)).toMatchObject({ ok: true });
    }
    /** That coin alone in the channel: what was put in before it is taken back. */
    async function dustAlone() {
      const { address, lock } = await sentTo([DUST_SENT]);
      await takenBack(await takeBackDrawn(address));
      chain.mine();
      const [dust] = chain.unspent(lock);
      return { address, itsDay: chain.medianTime(dust.height - 1) + lockOfDays(30) };
    }
    /** The line that no more can be paid, as the page draws it of such a channel. */
    async function noMoreLine(address: string) {
      const rows = await kept(payer);
      rows[0].noMore = true;
      await storage.set(nameOf(payer), rows);
      return noMoreWords(await view(payer, address));
    }

    it('and money still locked: the day is that of the money, for the payer', async () => {
      const { address } = await dustAlone();
      await added(address);
      chain.mine();
      const from = chain.medianTime(chain.height - 1) + lockOfDays(30);
      const seen = await view(payer, address);
      expect(seen).toMatchObject({ holds: money(10n * COIN + DUST_SENT), takeBackFrom: from, lockEnded: false, canTakeBack: false });
      expect(backWords(seen)).toBe(`From ${backDay(seen)}`);
      expect(await noMoreLine(address)).toMatch(new RegExp(`You can take the money back from ${backDay(seen)}\\.$`));
      // And on that day it can.
      clockTo(from);
      expect(await view(payer, address)).toMatchObject({ lockEnded: true, canTakeBack: true });
    });

    it('and money in no block: it counts from the block of the money', async () => {
      const { address } = await dustAlone();
      await added(address);
      const seen = await view(payer, address);
      expect(seen).toMatchObject({ holds: money(10n * COIN + DUST_SENT), takeBackFrom: null, lockEnded: false, canTakeBack: false });
      expect(backWords(seen)).toBe('30 days after the money is in a block');
    });

    it('and nothing else: nothing now', async () => {
      const { address } = await dustAlone();
      const seen = await view(payer, address);
      expect(seen).toMatchObject({ holds: money(DUST_SENT), lockEnded: true, canTakeBack: false });
      expect(backWords(seen)).toBe('Nothing now: less than the fee');
      expect(await noMoreLine(address)).not.toMatch(/take the money back/);
    });

    it('and money that has come free, with more still locked: now', async () => {
      const { address } = await sentTo([DUST_SENT]);
      await added(address);
      chain.mine();
      const seen = await view(payer, address);
      expect(seen).toMatchObject({ holds: money(20n * COIN + DUST_SENT), lockEnded: true, canTakeBack: true });
      expect(backWords(seen)).toBe('Now: the lock has ended');
      expect(await noMoreLine(address)).toMatch(/you can take the money back now\.$/);
    });

    it('and money still locked: to the one who is paid it is the day of the oldest coin of all, and to claim it soon', async () => {
      const { address, itsDay } = await dustAlone();
      await added(address);
      chain.mine();
      expect(await paid(address, COIN)).toMatchObject({ ok: true, published: true });
      const seen = await view(receiver, address);
      expect(seen).toMatchObject({ paid: money(COIN), takeBackFrom: itsDay, lockEnded: true, canClaim: true, claimSoon: true });
      expect(backWords(seen)).toBe('Now: the lock has ended');
    });
  });

  it('450 of them make two take-backs: the money put in is in the first, and the rest is offered after it', async () => {
    const { address, lock, put } = await sentTo(Array.from({ length: 450 }, () => 1_000_000n));
    const first = await takeBackDrawn(address);
    expect(first.more).toBe(true);
    expect(first.rawHex.length / 2).toBeLessThan(100_000);
    expect(parseTx(first.rawHex).inputs.map((input) => input.txid)).toContain(put.txid);
    await takenBack(first);
    expect(put.spent).toBe(true);
    expect((await view(payer, address)).canTakeBack).toBe(true);
    const second = await takeBackDrawn(address);
    expect(second.more).toBe(false);
    expect(first.back.coin + second.back.coin).toBe(10n * COIN + 450n * 1_000_000n);
    await takenBack(second);
    expect(chain.unspent(lock)).toEqual([]);
    expect(await view(payer, address)).toMatchObject({ holds: money(0n), canTakeBack: false });
  }, 120_000);

  it('450 amounts of an asset, where the channel has no coin: the wallet brings the whole fee, of several coins', async () => {
    chain.give(bytesToHex(buildTransferAssetScriptFromHash160(addressToHash160(payer.deriveKey(0).address).hash, 'SATORI', 5n * COIN)), 0n);
    const { address, put } = await sentTo([], Array.from({ length: 450 }, () => 1n), money(0n, { SATORI: 5n * COIN }));
    for (const coin of chain.unspent(lockOf(payer))) if (coin.value > 0n) coin.spent = true;
    for (let i = 0; i < 12; i++) chain.give(lockOf(payer), COIN / 5n);
    const draft = await takeBackDrawn(address);
    expect(draft).toMatchObject({ more: true, arrives: { coin: 0n }, needsCoin: draft.fee });
    expect(draft.rawHex.length / 2).toBeLessThan(100_000);
    expect(parseTx(draft.rawHex).inputs.map((input) => input.txid)).toContain(put.txid);
    payer.allowBroadcast = true;
    expect(await takeBack(draft)).toMatchObject({ ok: true });
  }, 120_000);
});

describe('a channel that holds an asset and no coin', () => {
  it("is claimed with the receiver's own coin for the fee, and taken back with the payer's", async () => {
    chain.divisions.WHOLE = 0;
    chain.give(whole(payer, 10n * COIN), 0n);
    const address = await opened(30, money(0n, { WHOLE: 6n * COIN }));
    await paid(address, 0n, { WHOLE: 2n * COIN });
    const theirs = await view(receiver, address);
    expect(theirs.paid).toEqual(money(0n, { WHOLE: 2n * COIN }));
    expect(theirs.needsCoin).toBeGreaterThan(0n);
    expect((await view(payer, address)).needsCoin).toBe(0n);
    as(receiver);

    expect(await quoteClaim(address)).toMatchObject({ ok: false, message: expect.stringMatching(/coin of its own/), short: { needs: 0n, fee: theirs.needsCoin, have: 0n } });
    // What was said is enough.
    const enough = chain.give(lockOf(receiver), theirs.needsCoin);
    expect(await quoteClaim(address)).toMatchObject({ ok: true, draft: { needsCoin: theirs.needsCoin } });
    enough.spent = true;
    chain.give(lockOf(receiver), COIN);
    // A coin the server calls smaller than it is would leave the rest to the miners: it is not spent.
    const honest = chain.client.request;
    chain.client.request = (async (method: string, params?: unknown[]) => {
      const answer = await honest(method, params);
      const plain = method === 'blockchain.scripthash.listunspent' && params?.length === 1;
      return plain ? (answer as { value: number }[]).map((row) => ({ ...row, value: row.value / 2 })) : answer;
    }) as typeof honest;
    expect(await quoteClaim(address)).toMatchObject({ ok: false, message: expect.stringMatching(/does not match/) });
    chain.client.request = honest;
    const draft = await claimDrawn(address);
    expect(draft.paid).toEqual(money(0n, { WHOLE: 2n * COIN }));
    expect(draft.needsCoin).toBe(draft.fee);
    receiver.allowBroadcast = true;
    expect(await claim(draft)).toMatchObject({ ok: true });
    const got = chain.unspent(lockOf(receiver));
    expect(got.map((coin) => coin.scriptHex)).toContain(whole(receiver, 2n * COIN));
    expect(sumOf(got)).toBe(COIN - draft.fee);

    // What the claim left in the channel is a coin of its own, and its lock starts with it.
    expect((await view(payer, address)).takeBackFrom).toBeNull();
    chain.mine();
    const left = await view(payer, address);
    expect(left.holds).toEqual(money(0n, { WHOLE: 4n * COIN }));
    expect(left.takeBackFrom).toBe(chain.medianTime(chain.height - 1) + lockOfDays(30));
    clockTo(left.takeBackFrom!);
    as(payer);
    const own = chain.unspent(lockOf(payer)).filter((coin) => coin.value > 0n);
    own.forEach((coin) => (coin.spent = true));
    const refused = await quoteTakeBack(address);
    expect(refused).toMatchObject({ ok: false, message: expect.stringMatching(/coin of its own/), short: { needs: 0n, have: 0n } });
    const theirFee = chain.give(lockOf(payer), (!refused.ok && refused.short?.fee) || 0n);
    expect((await quoteTakeBack(address)).ok).toBe(true);
    theirFee.spent = true;
    own.forEach((coin) => (coin.spent = false));
    const quoted = await quoteTakeBack(address);
    if (!quoted.ok) throw new Error(quoted.message);
    expect(quoted.draft.back).toEqual(money(0n, { WHOLE: 4n * COIN }));
    payer.allowBroadcast = true;
    expect(await takeBack(quoted.draft)).toMatchObject({ ok: true });
    expect(chain.unspent(lockOf(payer)).map((coin) => coin.scriptHex)).toContain(whole(payer, 4n * COIN));
  });

  describe('where the first address of who is paid is one the node passes no coin of after an asset', () => {
    let usual: LiveWalletService;
    beforeAll(async () => {
      usual = receiver;
      receiver = await walletOf('scheme spot photo card baby mountain device kick cradle pact join borrow');
      await receiver.addReceiveAddress();
      const passes = [0, 1].map((index) => passesAfterAsset(receiver.deriveKey(index).publicKey));
      expect(passes).toEqual([false, true]);
    }, 60_000);
    afterAll(() => {
      receiver = usual;
    });
    async function paidAsset() {
      chain.divisions.WHOLE = 0;
      chain.give(whole(payer, 10n * COIN), 0n);
      const address = await opened(30, money(0n, { WHOLE: 6n * COIN }));
      await paid(address, 0n, { WHOLE: 2n * COIN });
      expect((await view(receiver, address)).canClaim).toBe(true);
      return address;
    }

    it('the fee is paid from another, though the first holds more', async () => {
      const address = await paidAsset();
      chain.give(lockOf(receiver), 5n * COIN);
      const { txid } = chain.give(lockOf(receiver, 1), COIN);
      const draft = await claimDrawn(address);
      expect(parseTx(draft.rawHex).inputs.slice(1).map((input) => input.txid)).toEqual([txid]);
      receiver.allowBroadcast = true;
      expect(await claim(draft)).toMatchObject({ ok: true });
    });

    it('and with nothing at another, no claim is drawn, and what to do is said', async () => {
      const address = await paidAsset();
      chain.give(lockOf(receiver), 5n * COIN);
      expect(await quoteClaim(address)).toEqual({
        ok: false,
        message: 'The EVR of this wallet cannot pay for this claim from the address it is on. Send a little EVR to another address of this wallet, then claim again.',
      });
    });
  });
});

describe('an output on the channel address that the wallet cannot read', () => {
  /** Anyone can send one: what says asset, on the channel's own lock, where the wallet reads none. */
  async function strange(): Promise<void> {
    const script = hexToBytes((await kept(payer))[0].script as string);
    chain.give(bytesToHex(p2shOutputScript(script)) + 'c004deadbeef75', 0n);
  }
  async function takenBack(address: string) {
    clockTo((await view(payer, address)).takeBackFrom!);
    as(payer);
    const quoted = await quoteTakeBack(address);
    if (!quoted.ok) throw new Error(quoted.message);
    payer.allowBroadcast = true;
    expect(await takeBack(quoted.draft)).toMatchObject({ ok: true });
    return quoted.draft;
  }

  it('is counted, is in no amount, and a claim and a take back go on past it', async () => {
    const address = await opened();
    await paid(address, COIN);
    expect((await view(receiver, address)).leftOut).toBe(0);
    await strange();
    expect(await view(receiver, address)).toMatchObject({ leftOut: 1, holds: money(10n * COIN), paid: money(COIN) });
    const draft = await claimDrawn(address);
    receiver.allowBroadcast = true;
    expect(await claim(draft)).toMatchObject({ ok: true });
    chain.mine();
    const left = money(9n * COIN - draft.fee);
    expect(await view(payer, address)).toMatchObject({ leftOut: 1, holds: left });
    // Said from what the phone keeps too, with nothing asked.
    expect((await channelsOf(payer, false))[0].leftOut).toBe(1);
    expect((await takenBack(address)).back).toEqual(left);
    expect(await view(payer, address)).toMatchObject({ leftOut: 1, holds: money(0n) });
  });

  it("does not stop the check of the wallet's own coins: more money in, a claim and a take back that bring their own fee", async () => {
    chain.divisions.WHOLE = 0;
    chain.give(whole(payer, 10n * COIN), 0n);
    const address = await opened(30, money(0n, { WHOLE: 6n * COIN }));
    await strange();
    as(payer);
    const more = await quoteFund(address, money(0n, { WHOLE: COIN }));
    if (!more.ok) throw new Error(more.message);
    payer.allowBroadcast = true;
    expect(await fund(more.draft)).toMatchObject({ ok: true });
    chain.mine();
    await paid(address, 0n, { WHOLE: 2n * COIN });
    chain.give(lockOf(receiver), COIN);
    await channelsOf(receiver);
    const draft = await claimDrawn(address);
    expect(draft.needsCoin).toBeGreaterThan(0n);
    receiver.allowBroadcast = true;
    expect(await claim(draft)).toMatchObject({ ok: true });
    chain.mine();
    expect((await takenBack(address)).back).toEqual(money(0n, { WHOLE: 5n * COIN }));
    expect((await view(payer, address)).leftOut).toBe(1);
  });
});
