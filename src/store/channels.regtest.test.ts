// Payment channels as the wallet keeps them (store/channels.ts), on a real Evrmore node and two real Nostr relays:
// phones, each the wallet's own service and store over what that phone keeps. Every "taken" here is the node having
// the transaction in a block, every "refused" its refusal.
//
// Skipped unless a node is given, as chain/channel.regtest.test.ts asks (test/regtestNode.ts), one of its own, as the
// clock is moved forward here, and two relays (test/realRelays.ts):
//   EVR_CLI="/path/to/evrmore-cli -regtest -datadir=... -rpcport=..." \
//     NOSTR_RELAYS="ws://<host>:<port>,ws://<host>:<port>" npx vitest run channels.regtest
// The app's own relays are live ones: test/closedNetwork.ts leads their names to the two given, and the last test
// holds the record of what the process connected to.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// The wallet's one Electrum client asks the node.
const chain = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('../services/chain/electrumClient', async (original) => ({
  ...(await original<typeof import('../services/chain/electrumClient')>()),
  createElectrumClient: () => chain.client,
}));

import { hexToBytes } from '@noble/hashes/utils';
import { buildReclaim, passesAfterAsset, type Amounts } from '../services/chain/channel';
import { EVRMORE_TESTNET as NET } from '../services/chain/chainParams';
import { deriveAddress, generateMnemonic, hash160, mnemonicToSeed, p2pkhScript } from '../services/chain/keys';
import { p2shOutputScript } from '../services/chain/p2sh';
import { serializeSignedTx, unsignedTx } from '../services/chain/txBuilder';
import { KIND } from '../services/nostr/kinds';
import { readNotes } from '../services/nostr/relays';
import { BROUGHT_COPIES } from '../services/magicRecords';
import { MemoryStorageAdapter } from '../services/storage';
import { closeTheNetwork } from '../test/closedNetwork';
import { nodeElectrum, remembering } from '../test/nodeElectrum';
import { oldChannelRecord } from '../test/oldChannelRecord';
import { openNote } from '../test/openNote';
import { RELAYS } from '../test/realRelays';
import { CLI, mine, node, rows, send, tip } from '../test/regtestNode';
import { timed } from '../test/timed';
import type { ChannelView, Done, FundDraft, Quoted, Row } from './channels';

const EVR = 100_000_000n;
const PASSWORD = 'a password of the test';
const money = (coin: bigint, assets: Record<string, bigint> = {}): Amounts => ({ coin, assets });
/** What a payment that a relay took answers. */
const SENT = { ok: true, published: true, note: null };

const server = nodeElectrum();
chain.client = server.client;

/** A phone with a person's words: those made now, or the ones of another of their phones. */
const phoneOf = (words = generateMnemonic()) => ({ words, storage: new MemoryStorageAdapter(), made: false });
type Phone = ReturnType<typeof phoneOf>;

/** One whose first address, which is its channel key, is of a key the node passes no coin of after an asset: 3 in 100. */
async function refusedPhone(): Promise<Phone> {
  for (;;) {
    const phone = phoneOf();
    const { publicKey } = deriveAddress(await mnemonicToSeed(phone.words), NET, 0, 0, 0);
    if (!passesAfterAsset(publicKey)) return phone;
  }
}

/** The app started on a phone: every module anew, over what the phone kept, and the wallet unlocked. */
async function start(phone: Phone) {
  vi.resetModules();
  (await import('../services/storage')).setStorageForTests(phone.storage);
  const store = await import('./channels');
  const svc = (await import('./liveStore')).liveService();
  if (phone.made) expect(await svc.unlock(PASSWORD)).toBe(true);
  else await svc.import(phone.words, PASSWORD, 'testnet');
  phone.made = true;
  const own = svc.deriveKey(0);
  const watched = (key: { publicKey: Uint8Array }) => server.watch(p2pkhScript(hash160(key.publicKey)));
  watched(own);
  /** An act of the store, confirmed first as the screen does. */
  const armed = <T>(act: () => Promise<T>) => {
    svc.allowBroadcast = true;
    return act();
  };
  const drawn = async <T>(asked: Promise<Quoted<T>>) => {
    const quoted = await asked;
    if (!quoted.ok) throw new Error(quoted.message);
    return quoted.draft;
  };
  const funded = async (asked: Promise<Quoted<FundDraft>>) => {
    const draft = await drawn(asked);
    server.watch(p2shOutputScript(hexToBytes(draft.script)));
    expect(await armed(() => store.fund(draft))).toEqual({ ok: true, txid: draft.txid });
    expect(taken(draft.txid)).toBe(true);
    return draft;
  };
  /** The list as its screen opens it, asked of the node and the relays: the person's own channels, and only then those
   *  others opened to them that they have not kept. */
  const look = async () => {
    const own = await store.loadChannels();
    if (!own.ok) throw new Error(own.message);
    const others = await store.loadStrangers(true, { tip: own.tip });
    if (!others.ok) throw new Error(others.message);
    return { ...own, others: others.channels };
  };
  return {
    store,
    armed,
    /** The wallet's channel key, which the other side pays to. */
    key: Buffer.from(own.publicKey).toString('hex'),
    secret: own.privateKey,
    address: own.address,
    /** Another address of the wallet, whose key the node passes on after an asset. */
    async another(): Promise<string> {
      for (;;) {
        const { index, address } = await svc.addReceiveAddress();
        watched(svc.deriveKey(index));
        if (passesAfterAsset(svc.deriveKey(index).publicKey)) return address;
      }
    },
    look,
    /** A channel, on whichever of the two lists it is. */
    async channel(address: string): Promise<ChannelView> {
      const { channels, others } = await look();
      return [...channels, ...others].find((c) => c.address === address)!;
    },
    /** What is on each of the two lists. */
    async lists() {
      const { channels, others } = await look();
      return { own: channels.map((c) => c.address), others: others.map((c) => c.address) };
    },
    /** A channel opened, its funding in a block. */
    open: (receiverKey: string, days: number, pay: Amounts) => funded(store.quoteOpen(receiverKey, days, pay)),
    /** More money in one, the same. */
    add: (address: string, pay: Amounts) => funded(store.quoteFund(address, pay)),
    async pay(address: string, add: Amounts) {
      const quoted = await store.quotePay(address, add);
      if (!quoted.ok) throw new Error(quoted.message);
      return armed(() => store.pay(quoted.draft));
    },
    /** What the best payment brings, reviewed and sent. */
    async claim(address: string) {
      const draft = await drawn(store.quoteClaim(address));
      return { draft, done: await armed<Done>(() => store.claim(draft)) };
    },
    async takeBack(address: string) {
      const draft = await drawn(store.quoteTakeBack(address));
      return { draft, done: await armed<Done>(() => store.takeBack(draft)) };
    },
  };
}
type App = Awaited<ReturnType<typeof start>>;

function give(address: string, coins: number) {
  node('sendtoaddress', address, coins);
  mine();
}
/** What the node's blocks hold unspent on an address, of the coin or of one asset. */
const held = (address: string, asset?: string) => rows(address, asset).reduce((sum, r) => sum + BigInt(r.satoshis), 0n);
/** Mines a block and says whether the node put the transaction into one. */
function taken(txid: string): boolean {
  mine();
  return (node<{ confirmations?: number }>('getrawtransaction', txid, 1).confirmations ?? 0) > 0;
}
/** Moves the node's clock until its median time is `time`: six blocks at one time make it the median. */
function clockTo(time: number) {
  node('setmocktime', time);
  mine(6);
  expect(tip().mediantime).toBe(time);
}

/** The last payment a payer's phone signed, and how many it knows of. */
async function signedOn(phone: Phone, { key }: App) {
  const [{ commitments }] = (await phone.storage.get<Row[]>(`channels:evrmore-testnet:${key}`))!;
  return { last: commitments[0].partialTxHex, count: commitments.length };
}
/** What one relay by itself holds for a receiver: the payment of each note, null for a script alone. */
async function heldBy(relay: string, receiver: App) {
  const { notes } = await readNotes({ kinds: [KIND.CHANNEL_PAYMENT], to: [receiver.key] }, { relays: [relay] });
  return notes.map((note) => (JSON.parse(openNote(note, receiver.secret)!) as { partialTxHex?: string }).partialTxHex ?? null);
}

/** Waits till each of these relays holds that and no other: a telling returns when the first relay has it. */
async function hold(relays: readonly string[], receiver: App, said: string | null) {
  for (const relay of relays) await vi.waitFor(async () => expect(await heldBy(relay, receiver)).toEqual([said]), 10_000);
}

describe.skipIf(CLI.length === 0 || RELAYS.length < 2)('payment channels of phones, a real node and two real relays', { timeout: 120_000 }, () => {
  let net: Awaited<ReturnType<typeof closeTheNetwork>>;

  beforeAll(async () => {
    // The clock is moved below to pass a lock in time; never let it go backwards between runs.
    const last = node<{ time: number }>('getblock', node('getbestblockhash')).time;
    node('setmocktime', Math.max(last, Math.floor(Date.now() / 1000)) + 1);
    mine();
    net = await closeTheNetwork(RELAYS);
  });

  afterEach(async () => {
    await Promise.all([net.one.up(), net.two.up()]);
  });

  afterAll(() => net?.end());

  /** A payer with 50 coins and a receiver with none, each with the app open. */
  async function phones(payer = phoneOf(), receiver = phoneOf()) {
    const B = await start(receiver);
    const A = await start(payer);
    give(A.address, 50);
    return { payer, receiver, A, B };
  }
  /** And a channel of 10 between them. */
  async function opened(days = 30) {
    const two = await phones();
    const channel = await two.A.open(two.B.key, days, money(10n * EVR));
    return { ...two, channel, address: channel.address };
  }

  it('opens, pays twice with the app started anew between, each payment seen and never less, by one who keeps the channel; the claim of the last is taken, and the payer has the rest', async () => {
    const { payer, receiver, channel, address, ...apps } = await opened();
    let { A, B } = apps;
    expect(held(address)).toBe(10n * EVR);
    expect(held(A.address)).toBe(40n * EVR - channel.fee);
    const open = { holds: money(10n * EVR), paid: money(0n), left: money(10n * EVR), fresh: true };
    expect(await A.channel(address)).toMatchObject({ role: 'payer', otherKey: B.key, ...open });
    expect(await B.channel(address)).toMatchObject({ role: 'receiver', otherKey: A.key, canClaim: false, unkept: true, ...open });
    // The payer's is the payer's own from the start, and that of who is paid once it is kept.
    const [ofOthers, ofOwn] = [{ own: [], others: [address] }, { own: [address], others: [] }];
    expect(await A.lists()).toEqual(ofOwn);
    expect(await B.lists()).toEqual(ofOthers);
    expect(await B.store.keepChannel(address)).toEqual({ ok: true });
    expect(await B.lists()).toEqual(ofOwn);

    expect(await A.pay(address, money(EVR))).toEqual(SENT);
    expect(await B.channel(address)).toMatchObject({ paid: money(EVR), canClaim: true, paidConfirmed: true });

    A = await start(payer);
    expect(await A.channel(address)).toMatchObject({ paid: money(EVR), unpublished: false });
    expect((await B.channel(address)).paid).toEqual(money(EVR));
    expect(await A.pay(address, money((5n * EVR) / 2n))).toEqual(SENT);
    const paid = (7n * EVR) / 2n;
    expect((await B.channel(address)).paid).toEqual(money(paid));
    B = await start(receiver);
    expect((await B.channel(address)).paid).toEqual(money(paid));
    expect(await B.lists()).toEqual(ofOwn);

    const { draft, done } = await B.claim(address);
    expect(draft.paid).toEqual(money(paid));
    expect(done).toEqual({ ok: true, txid: draft.txid });
    expect(taken(draft.txid)).toBe(true);
    expect(held(B.address)).toBe(paid);
    const rest = 10n * EVR - paid - draft.fee;
    expect(held(address)).toBe(rest);
    expect(await B.channel(address)).toMatchObject({ paid: money(0n), canClaim: false });
    expect(await B.lists()).toEqual(ofOwn);
    const left = await A.channel(address);
    expect(left).toMatchObject({ holds: money(rest), paid: money(0n), left: money(rest), canTakeBack: false });

    // The lock runs from the claim that put the rest there, and then the rest is in the payer's wallet.
    clockTo(left.takeBackFrom!);
    const back = await A.takeBack(address);
    expect(back.done).toEqual({ ok: true, txid: back.draft.txid });
    expect(taken(back.draft.txid)).toBe(true);
    expect(held(address)).toBe(0n);
    expect(held(A.address)).toBe(50n * EVR - channel.fee - paid - draft.fee - back.draft.fee);
  });

  it('one relay down while a payment is made and the other while the next is: the larger is claimed, whichever the receiver reads', async () => {
    const { payer, receiver, A, B, address } = await opened();
    await hold(RELAYS, B, null);

    await net.two.down();
    expect(await A.pay(address, money(EVR))).toEqual(SENT);
    const first = (await signedOn(payer, A)).last;
    await net.two.up();
    await net.one.down();
    expect(await A.pay(address, money(4n * EVR))).toEqual(SENT);
    const second = (await signedOn(payer, A)).last;
    await net.one.up();
    expect([await heldBy(RELAYS[0], B), await heldBy(RELAYS[1], B)]).toEqual([[first], [second]]);

    // Both read, the one that is behind among them.
    expect(await B.channel(address)).toMatchObject({ paid: money(5n * EVR), canClaim: true });
    // The payer's next look: the relay that is behind is told the larger one too.
    expect(await A.channel(address)).toMatchObject({ paid: money(5n * EVR), unpublished: false });
    await hold(RELAYS, B, second);
    // Either alone, on a phone that never saw the other.
    for (const [shut, other] of [[net.one, net.two], [net.two, net.one]]) {
      await other.up();
      await shut.down();
      const alone = await start(phoneOf(receiver.words));
      expect(await alone.channel(address)).toMatchObject({ paid: money(5n * EVR), canClaim: true });
      if (shut === net.one) continue;
      // The one whose relay was behind claims.
      const { draft, done } = await alone.claim(address);
      expect(done).toEqual({ ok: true, txid: draft.txid });
      expect(taken(draft.txid)).toBe(true);
      expect(held(B.address)).toBe(5n * EVR);
    }
  });

  it('both relays down: the payer is not told it was sent, it goes at the next look, and nothing is paid twice; one who never kept the channel claims it', async () => {
    const { payer, B, ...apps } = await opened();
    const { address, channel } = apps;
    let { A } = apps;
    expect(await A.pay(address, money(EVR))).toEqual(SENT);
    expect((await B.channel(address)).paid).toEqual(money(EVR));

    await Promise.all([net.one.down(), net.two.down()]);
    expect(await A.pay(address, money(2n * EVR))).toEqual({ ok: true, published: false, note: expect.stringMatching(/kept on this phone, but sending it got no answer/) });
    const waits = await signedOn(payer, A);
    A = await start(payer);
    expect(await A.channel(address)).toMatchObject({ paid: money(3n * EVR), unpublished: true });
    expect((await B.look()).relayNote).toMatch(/could not check for new payments/);
    expect((await B.channel(address)).paid).toEqual(money(EVR));

    await Promise.all([net.one.up(), net.two.up()]);
    // One look tells them both. It waits for that no longer than a moment, so whether anything waits is asked of the next.
    expect((await A.channel(address)).paid).toEqual(money(3n * EVR));
    await hold(RELAYS, B, waits.last);
    expect(await A.channel(address)).toMatchObject({ paid: money(3n * EVR), unpublished: false });
    // None was signed: beside it is the first alone, which the phone had let go of and the relays still held.
    expect(await signedOn(payer, A)).toEqual({ last: waits.last, count: waits.count + 1 });
    expect((await B.channel(address)).paid).toEqual(money(3n * EVR));

    expect(await B.lists()).toEqual({ own: [], others: [address] });
    const { draft, done } = await B.claim(address);
    expect(done).toEqual({ ok: true, txid: draft.txid });
    expect(taken(draft.txid)).toBe(true);
    expect(held(B.address)).toBe(3n * EVR);
    expect(held(address)).toBe(7n * EVR - draft.fee);
    expect(held(A.address)).toBe(40n * EVR - channel.fee);
  });

  /** A channel with 1 paid, known to two phones with the payer's words; the second has paid 5 in all since, on the
   *  second relay alone. Both relays are down. */
  async function secondPaidMore() {
    const { payer, ...rest } = await opened();
    const { A, B, address } = rest;
    expect(await A.pay(address, money(EVR))).toEqual(SENT);
    await hold(RELAYS, B, (await signedOn(payer, A)).last);
    const other = phoneOf(payer.words);
    const A2 = await start(other);
    expect(await A2.channel(address)).toMatchObject({ role: 'payer', paid: money(EVR), unpublished: false });
    await net.one.down();
    expect(await A2.pay(address, money(4n * EVR))).toEqual(SENT);
    await net.two.down();
    return { payer, ...rest, five: (await signedOn(other, A2)).last };
  }
  const paidMore = { ok: false, changed: true, message: expect.stringMatching(/^More was already paid on this channel than this phone knew/) };

  it("two phones with the payer's words, the second pays more on a relay the first cannot reach: the first looks, sends again and pays, the larger stands, and the first is told more was paid", async () => {
    const { payer, A, B, address, five } = await secondPaidMore();
    await net.one.up();
    expect(await A.channel(address)).toMatchObject({ paid: money(EVR), unpublished: false });
    expect(await A.store.publishAgain(address)).toEqual({ ok: true });
    expect(await A.pay(address, money(2n * EVR))).toEqual(SENT);
    const three = await signedOn(payer, A);
    const drawn = await A.store.quotePay(address, money(EVR));
    if (!drawn.ok) throw new Error(drawn.message);
    expect(drawn.draft.total).toEqual(money(4n * EVR));

    await net.two.up();
    expect([await heldBy(RELAYS[0], B), await heldBy(RELAYS[1], B)]).toEqual([[three.last], [five]]);
    expect(await A.armed(() => A.store.pay(drawn.draft))).toEqual(paidMore);
    // The larger is known now, and none was signed.
    expect(await signedOn(payer, A)).toEqual({ last: three.last, count: three.count + 1 });
    expect(await heldBy(RELAYS[1], B)).toEqual([five]);
    expect(await A.channel(address)).toMatchObject({ paid: money(5n * EVR), unpublished: false });
    await hold(RELAYS, B, five);

    // What it pays now is on top of that.
    expect(await A.pay(address, money(EVR))).toEqual(SENT);
    expect((await B.channel(address)).paid).toEqual(money(6n * EVR));
    const { draft, done } = await B.claim(address);
    expect(draft).toMatchObject({ paid: money(6n * EVR), note: null });
    expect(done).toEqual({ ok: true, txid: draft.txid });
    expect(taken(draft.txid)).toBe(true);
    expect(held(B.address)).toBe(6n * EVR);
  });

  it('the first pays less, later, with no relay to reach, and sends that again: the larger stands on the relay that has it, and is what is claimed', async () => {
    const { A, B, address, five } = await secondPaidMore();
    expect(await A.pay(address, money(2n * EVR))).toMatchObject({ ok: true, published: false });
    await Promise.all([net.one.up(), net.two.up()]);
    const again = await A.store.publishAgain(address);
    expect(await heldBy(RELAYS[1], B)).toEqual([five]);
    expect(again).toEqual(paidMore);
    expect(await A.channel(address)).toMatchObject({ paid: money(5n * EVR), unpublished: false });
    await hold(RELAYS, B, five);
    expect((await B.channel(address)).paid).toEqual(money(5n * EVR));
    const { draft, done } = await B.claim(address);
    expect(done).toEqual({ ok: true, txid: draft.txid });
    expect(taken(draft.txid)).toBe(true);
    expect(held(B.address)).toBe(5n * EVR);
  });

  it('opened and never paid: a phone with the words alone finds it by its note and takes the money back; the node refuses that before the lock has ended, and takes it after', async () => {
    const { payer, A, B, channel, address } = await opened(1);
    await hold(RELAYS, B, null);
    const late = await start(phoneOf(payer.words));
    const found = await late.channel(address);
    expect(found).toMatchObject({ role: 'payer', otherKey: B.key, holds: money(10n * EVR), paid: money(0n), left: money(10n * EVR), canTakeBack: false });

    // The take-back as the app will draw it, made by hand while the app draws none.
    const [coin] = rows(address);
    const early = buildReclaim(
      { script: hexToBytes(channel.script), net: NET },
      { coins: [{ txid: coin.txid, vout: coin.outputIndex, valueSats: BigInt(coin.satoshis), height: coin.height }], senderKey: late.secret },
    );
    const back = money(10n * EVR);
    const byHand = { chainId: NET.chainId, key: late.key, address, back, arrives: back, needsCoin: 0n, more: false, ...early };
    const locked = { ok: false, message: 'The lock has not ended yet.' };
    const from = found.takeBackFrom!;
    for (const wait of [() => {}, () => clockTo(from - 1)]) {
      wait();
      expect(await late.store.quoteTakeBack(address)).toEqual({ ...locked, changed: true });
      expect(send(early.rawHex)).toMatch(/non-BIP68-final/);
      expect(await late.armed(() => late.store.takeBack(byHand))).toEqual(locked);
    }
    expect(held(address)).toBe(10n * EVR);

    clockTo(from);
    expect((await late.channel(address)).canTakeBack).toBe(true);
    const { draft, done } = await late.takeBack(address);
    // The very bytes it refused a second before.
    expect(draft.rawHex).toBe(early.rawHex);
    expect(done).toEqual({ ok: true, txid: draft.txid });
    expect(taken(draft.txid)).toBe(true);
    expect(held(address)).toBe(0n);
    expect(held(A.address)).toBe(50n * EVR - channel.fee - draft.fee);
  });

  it('a stranger sends 450 small coins to it: after the lock the node takes a first take-back with the money that was put in, then a second with the rest, and what is worth less than its fee stays', async () => {
    const { A, channel, address } = await opened(1);
    const lock = p2shOutputScript(hexToBytes(channel.script));
    const small = [...Array.from({ length: 450 }, () => 1_000_000n), 100_000n, 100_000n];
    const { rawHex } = serializeSignedTx(unsignedTx([], small.map((valueSats) => ({ valueSats, scriptPubKey: lock }))));
    const paid = node<{ hex: string }>('fundrawtransaction', rawHex);
    expect(send(node<{ hex: string }>('signrawtransaction', paid.hex).hex)).toBe('accepted');
    expect(rows(address)).toHaveLength(453);

    clockTo((await A.channel(address)).takeBackFrom! + 3600);
    const before = held(A.address);
    const first = await A.takeBack(address);
    expect(first.done).toEqual({ ok: true, txid: first.draft.txid });
    expect(first.draft.more).toBe(true);
    expect(taken(first.draft.txid)).toBe(true);
    const { vin } = node<{ vin: { txid: string }[] }>('getrawtransaction', first.draft.txid, 1);
    expect(vin.map((input) => input.txid)).toContain(channel.txid);

    expect((await A.channel(address)).canTakeBack).toBe(true);
    const second = await A.takeBack(address);
    expect(second.done).toEqual({ ok: true, txid: second.draft.txid });
    expect(second.draft.more).toBe(false);
    expect(taken(second.draft.txid)).toBe(true);
    expect(first.draft.back.coin + second.draft.back.coin).toBe(10n * EVR + 450n * 1_000_000n);
    expect(held(A.address) - before).toBe(first.draft.arrives.coin + second.draft.arrives.coin);
    expect(held(address)).toBe(200_000n);
    expect(await A.channel(address)).toMatchObject({ lockEnded: true, canTakeBack: false });
  });

  it('opened while one relay is closed, which is up again for the first payment: both end with the payment', async () => {
    const { payer, A, B } = await phones();
    await net.two.down();
    const { address } = await A.open(B.key, 30, money(10n * EVR));
    await hold(RELAYS.slice(0, 1), B, null);
    await net.two.up();
    expect(await heldBy(RELAYS[1], B)).toEqual([]);
    expect(await A.pay(address, money(EVR))).toEqual(SENT);
    const { last } = await signedOn(payer, A);
    await hold(RELAYS, B, last);
    // Nor does a later look, or one of a phone with the words alone, tell the script over it.
    for (const phone of [A, await start(phoneOf(payer.words))]) {
      expect(await phone.channel(address)).toMatchObject({ paid: money(EVR), unpublished: false });
    }
    await hold(RELAYS, B, last);
    expect((await B.channel(address)).paid).toEqual(money(EVR));
  });

  it('the script told again, to a relay that holds a payment and did not answer when it was asked: the payment stands', async () => {
    const { payer, A, B } = await phones();
    await net.two.down();
    const { address } = await A.open(B.key, 30, money(10n * EVR));
    expect(await A.pay(address, money(EVR))).toEqual(SENT);
    const { last } = await signedOn(payer, A);
    await net.two.up();
    expect([await heldBy(RELAYS[0], B), await heldBy(RELAYS[1], B)]).toEqual([[last], []]);

    // A phone that never looked opens the same channel again. The first relay hangs while it is asked, and hears
    // what is written after.
    const late = await start(phoneOf(payer.words));
    await net.one.hang();
    const opening = late.open(B.key, 30, money(EVR));
    await vi.waitFor(() => expect(net.one.waits()).toBe(true), 60_000);
    await net.one.up();
    expect((await opening).address).toBe(address);
    // It was told: the second relay has it.
    await hold(RELAYS.slice(1), B, null);
    expect(await heldBy(RELAYS[0], B)).toEqual([last]);
    expect(await B.channel(address)).toMatchObject({ holds: money(11n * EVR), paid: money(EVR) });
    // The payer's next look gives the payment to the relay without it.
    expect(await A.channel(address)).toMatchObject({ paid: money(EVR), unpublished: false });
    await hold(RELAYS, B, last);
  });

  it('one relay down for the larger payment, then the other: who is paid draws a claim of the smaller and is told not every relay answered; with both up the same tap draws the larger, and it is taken', async ({ task }) => {
    const { payer, A, B, address } = await opened();
    expect(await A.pay(address, money(EVR))).toEqual(SENT);
    const smaller = (await signedOn(payer, A)).last;
    await hold(RELAYS, B, smaller);
    expect((await B.channel(address)).paid).toEqual(money(EVR));
    await net.one.down();
    expect(await A.pay(address, money(4n * EVR))).toEqual(SENT);
    const larger = (await signedOn(payer, A)).last;
    await net.two.down();
    await net.one.up();

    const drawn = () => timed(() => B.store.quoteClaim(address));
    const [alone, aloneIn] = await drawn();
    expect(alone).toMatchObject({ ok: true, draft: { paid: money(EVR), note: expect.stringMatching(/^Not everything could be checked, so a larger payment to you may not show here/) } });
    await net.two.up();
    expect([await heldBy(RELAYS[0], B), await heldBy(RELAYS[1], B)]).toEqual([[smaller], [larger]]);
    const [both, bothIn] = await drawn();
    expect(both).toMatchObject({ ok: true, draft: { paid: money(5n * EVR), note: null } });
    Object.assign(task.meta, { seconds: { 'a claim is drawn with one relay down': aloneIn, 'with both up': bothIn } });

    if (!both.ok) throw new Error(both.message);
    expect(await B.armed(() => B.store.claim(both.draft))).toEqual({ ok: true, txid: both.draft.txid });
    expect(taken(both.draft.txid)).toBe(true);
    expect(held(B.address)).toBe(5n * EVR);
  });

  it('an asset: opened with it and a little coin, paid in the steps it moves in, claimed by one who never kept the channel, and the rest of both taken back', async () => {
    const { A, B } = await phones();
    const asset = `CHANNELS${Date.now() % 1_000_000_000}`;
    // It moves in tenths.
    node('issue', asset, 100, '', '', 1);
    mine();
    node('transfer', asset, 20, A.address);
    mine();
    const of = (amount: bigint) => ({ [asset]: amount });
    const { address, fee } = await A.open(B.key, 30, money(EVR, of(10n * EVR)));
    expect([held(address), held(address, asset)]).toEqual([EVR, 10n * EVR]);
    expect(await B.channel(address)).toMatchObject({ holds: money(EVR, of(10n * EVR)), paid: money(0n), canClaim: false });

    expect(await A.store.quotePay(address, money(0n, of(EVR / 4n)))).toEqual({ ok: false, message: 'That asset cannot be split that small.' });
    expect(await A.pay(address, money(0n, of(EVR / 2n)))).toEqual(SENT);
    expect(await B.channel(address)).toMatchObject({ paid: money(0n, of(EVR / 2n)), canClaim: true });
    expect(await A.pay(address, money(0n, of(2n * EVR)))).toEqual(SENT);
    const paid = (5n * EVR) / 2n;
    expect(await B.channel(address)).toMatchObject({ paid: money(0n, of(paid)), canClaim: true });

    expect(await B.lists()).toEqual({ own: [], others: [address] });
    const { draft, done } = await B.claim(address);
    expect(draft).toMatchObject({ paid: money(0n, of(paid)), needsCoin: 0n, note: null });
    expect(done).toEqual({ ok: true, txid: draft.txid });
    expect(taken(draft.txid)).toBe(true);
    expect(held(B.address, asset)).toBe(paid);
    const left = await A.channel(address);
    expect(left).toMatchObject({ holds: money(EVR - draft.fee, of(10n * EVR - paid)), paid: money(0n) });

    clockTo(left.takeBackFrom!);
    const back = await A.takeBack(address);
    expect(back.done).toEqual({ ok: true, txid: back.draft.txid });
    expect(taken(back.draft.txid)).toBe(true);
    expect([held(address), held(address, asset)]).toEqual([0n, 0n]);
    expect(held(A.address, asset)).toBe(20n * EVR - paid);
    expect(held(A.address)).toBe(50n * EVR - fee - draft.fee - back.draft.fee);
  });

  it('an asset just made and never moved, with its owner token: both go into a channel as they lie, it is paid from and claimed, and the payer has the rest of both back', async () => {
    const { A, B } = await phones();
    const asset = `MADE${Date.now() % 1_000_000_000}`;
    const owner = `${asset}!`;
    // Made to the payer: it and its owner token lie in the scripts that made them.
    node('issue', asset, 100, A.address, '', 1);
    mine();
    const of = (amount: bigint, token = 0n) => ({ [asset]: amount, ...(token > 0n ? { [owner]: token } : {}) });
    const all = () => [held(A.address, asset), held(A.address, owner)];
    expect(all()).toEqual([100n * EVR, EVR]);
    const { address, fee } = await A.open(B.key, 30, money(EVR, of(10n * EVR, EVR)));
    expect([held(address), held(address, asset), held(address, owner)]).toEqual([EVR, 10n * EVR, EVR]);
    expect(all()).toEqual([90n * EVR, 0n]);

    const paid = (5n * EVR) / 2n;
    expect(await A.pay(address, money(0n, of(paid)))).toEqual(SENT);
    expect(await B.channel(address)).toMatchObject({ paid: money(0n, of(paid)), canClaim: true });
    const { draft, done } = await B.claim(address);
    expect(draft).toMatchObject({ paid: money(0n, of(paid)), note: null });
    expect(done).toEqual({ ok: true, txid: draft.txid });
    expect(taken(draft.txid)).toBe(true);
    expect(held(B.address, asset)).toBe(paid);
    expect(await A.channel(address)).toMatchObject({ holds: money(EVR - draft.fee, of(10n * EVR - paid, EVR)) });

    clockTo((await A.channel(address)).takeBackFrom!);
    const back = await A.takeBack(address);
    expect(back.done).toEqual({ ok: true, txid: back.draft.txid });
    expect(taken(back.draft.txid)).toBe(true);
    expect(all()).toEqual([100n * EVR - paid, EVR]);
    expect(held(A.address)).toBe(50n * EVR - fee - draft.fee - back.draft.fee);
  });

  it('an asset alone, for one whose first address is of a key the node passes no coin of after an asset: told so, and claimed with a coin at another; the payer, of such a key too, takes the rest back', async () => {
    const { A, B } = await phones(await refusedPhone(), await refusedPhone());
    const asset = `ALONE${Date.now() % 1_000_000_000}`;
    node('issue', asset, 10);
    mine();
    node('transfer', asset, 10, A.address);
    mine();
    const of = (amount: bigint) => ({ [asset]: amount });
    const { address } = await A.open(B.key, 30, money(0n, of(6n * EVR)));
    expect(await A.pay(address, money(0n, of(2n * EVR)))).toEqual(SENT);
    expect(await B.channel(address)).toMatchObject({ paid: money(0n, of(2n * EVR)), canClaim: true });
    expect(await B.store.quoteClaim(address)).toEqual({ ok: false, message: 'This wallet needs a little coin of its own for the fee.', short: { needs: 0n, fee: (await B.channel(address)).needsCoin, have: 0n } });
    give(B.address, 5);
    expect(await B.store.quoteClaim(address)).toEqual({ ok: false, message: expect.stringMatching(/^The EVR of this wallet cannot pay for this claim from the address it is on/) });

    give(await B.another(), 1);
    const { draft, done } = await B.claim(address);
    expect(draft).toMatchObject({ paid: money(0n, of(2n * EVR)), needsCoin: draft.fee, note: null });
    expect(done).toEqual({ ok: true, txid: draft.txid });
    expect(taken(draft.txid)).toBe(true);
    expect(held(B.address, asset)).toBe(2n * EVR);
    // The five it had there, and what the fee left of the one.
    expect(held(B.address)).toBe(6n * EVR - draft.fee);

    clockTo((await A.channel(address)).takeBackFrom!);
    const back = await A.takeBack(address);
    expect(back.done).toEqual({ ok: true, txid: back.draft.txid });
    expect(taken(back.draft.txid)).toBe(true);
    expect(held(A.address, asset)).toBe(8n * EVR);
  });

  it('several coins, money added after a payment and again after the next: each payment stands, and the last is claimed across all of them', async () => {
    const { A, B, address } = await opened();
    expect(await A.pay(address, money(3n * EVR))).toEqual(SENT);
    await A.add(address, money(6n * EVR));
    for (const side of [A, B]) expect(await side.channel(address)).toMatchObject({ holds: money(16n * EVR), paid: money(3n * EVR) });
    // More than the first coin holds.
    expect(await A.pay(address, money(9n * EVR))).toEqual(SENT);
    expect((await B.channel(address)).paid).toEqual(money(12n * EVR));
    await A.add(address, money(4n * EVR));
    expect(await B.channel(address)).toMatchObject({ holds: money(20n * EVR), paid: money(12n * EVR), paidConfirmed: true });
    expect(await A.pay(address, money(7n * EVR))).toEqual(SENT);
    expect(await B.channel(address)).toMatchObject({ paid: money(19n * EVR), paidConfirmed: true });

    const { draft, done } = await B.claim(address);
    expect(draft).toMatchObject({ paid: money(19n * EVR), note: null });
    expect(done).toEqual({ ok: true, txid: draft.txid });
    expect(taken(draft.txid)).toBe(true);
    expect(node<{ vin: unknown[] }>('getrawtransaction', draft.txid, 1).vin).toHaveLength(3);
    expect(held(B.address)).toBe(19n * EVR);
    expect(held(address)).toBe(EVR - draft.fee);
    expect(await A.channel(address)).toMatchObject({ holds: money(EVR - draft.fee), paid: money(0n) });
  });

  /** A phone of `words` with nothing but the old version's record of the channel a payer's phone has. */
  async function withRecordOf(payer: Phone, { key }: App, words: string): Promise<Phone> {
    const [{ script, coins, commitments }] = (await payer.storage.get<Row[]>(`channels:evrmore-testnet:${key}`))!;
    const phone = phoneOf(words);
    const record = oldChannelRecord(NET, { script: hexToBytes(script), days: 30, coins, payment: commitments[0] });
    await phone.storage.set(BROUGHT_COPIES, [{ 'channels:evrmore_testnet': JSON.stringify(record) }]);
    return phone;
  }

  it("the old version's record is all a phone has, and no relay answers: who is paid claims, and the node takes it", async () => {
    const { payer, receiver, A, B, address } = await opened();
    expect(await A.pay(address, money(4n * EVR))).toEqual(SENT);
    const phone = await withRecordOf(payer, A, receiver.words);
    await Promise.all([net.one.down(), net.two.down()]);
    const again = await start(phone);
    expect(await again.look()).toMatchObject({ unread: [], phoneNote: null, chainNote: null, relayNote: expect.stringMatching(/could not check for new payments/) });
    expect(await again.channel(address)).toMatchObject({ role: 'receiver', holds: money(10n * EVR), paid: money(4n * EVR), canClaim: true });
    const { draft, done } = await again.claim(address);
    expect(draft.paid).toEqual(money(4n * EVR));
    expect(done).toEqual({ ok: true, txid: draft.txid });
    expect(taken(draft.txid)).toBe(true);
    expect(held(B.address)).toBe(4n * EVR);
    expect(held(address)).toBe(6n * EVR - draft.fee);
  });

  it("the old version's record of a channel of two coins, a payment given on it, is all its payer's phone has: no more is paid, and after the lock the node lets all of it be taken back", async () => {
    const { payer, A, address } = await opened();
    await A.add(address, money(5n * EVR));
    expect(await A.pay(address, money(2n * EVR))).toEqual(SENT);
    const phone = await withRecordOf(payer, A, payer.words);
    await Promise.all([net.one.down(), net.two.down()]);
    const again = await start(phone);
    const view = await again.channel(address);
    expect(view).toMatchObject({ role: 'payer', holds: money(15n * EVR), paid: money(2n * EVR), canTakeBack: false, noMore: expect.stringMatching(/^No more can be paid/) });
    expect(await again.store.quotePay(address, money(EVR))).toEqual({ ok: false, message: view.noMore });
    const byHand = { chainId: NET.chainId, key: again.key, address, add: money(EVR), total: money(3n * EVR), gives: money(3n * EVR), fee: 0n };
    const before = await signedOn(phone, again);
    expect(await again.armed(() => again.store.pay(byHand))).toEqual({ ok: false, message: view.noMore });
    expect(await signedOn(phone, again)).toEqual(before);
    expect(await again.store.quoteTakeBack(address)).toEqual({ ok: false, changed: true, message: 'The lock has not ended yet.' });

    // Each coin's lock runs from its own block: past the later one's.
    clockTo(view.takeBackFrom! + 3600);
    const had = held(A.address);
    const { draft, done } = await again.takeBack(address);
    expect(draft.back).toEqual(money(15n * EVR));
    expect(done).toEqual({ ok: true, txid: draft.txid });
    expect(taken(draft.txid)).toBe(true);
    expect(held(address)).toBe(0n);
    expect(held(A.address)).toBe(had + 15n * EVR - draft.fee);
  });

  const second = [
    ['both relays up', () => net.two.up()],
    ['one relay down, refusing connections', () => net.two.down()],
    ['one relay hung, taking connections and never answering', () => net.two.hang()],
  ] as const;
  for (const [how, set] of second) {
    it(`how long the list and a payment take with ${how}`, async ({ task }) => {
      const { payer, A, B, address } = await opened();
      expect(await A.pay(address, money(EVR))).toEqual(SENT);
      await hold(RELAYS, B, (await signedOn(payer, A)).last);
      await set();
      // A first look, so that the seconds are the app's and the relays' alone.
      chain.client = remembering(server.client);
      try {
        await (await start(phoneOf(payer.words))).look();
        const phone = await start(phoneOf(payer.words));
        const [list, listIn] = await timed(phone.look);
        expect(list).toMatchObject({ chainNote: null, relayNote: null, channels: [{ address, paid: money(EVR), unpublished: false }] });
        const quoted = await phone.store.quotePay(address, money(EVR));
        if (!quoted.ok) throw new Error(quoted.message);
        const [paid, paidIn] = await timed(() => phone.armed(() => phone.store.pay(quoted.draft)));
        expect(paid).toEqual(SENT);
        Object.assign(task.meta, { seconds: { 'the list opens': listIn, 'a payment is made': paidIn } });
      } finally {
        chain.client = server.client;
      }
      expect((await B.channel(address)).paid).toEqual(money(2n * EVR));
    });
  }

  it('connected to nothing but the two relays it was given: no live relay, and nothing else', () => {
    expect(net.strays).toEqual([]);
    expect(net.dialled()).toEqual(net.allowed);
  });
});
