// Members of a shared wallet, each a phone of its own (its own store, its own storage), on a real Evrmore node and
// two real Nostr relays: propose, sign, send, with the coin and with an asset; no relay answering when a signature
// is made and the app restarted before one does; junk signed by the third member; two signing at once; one relay
// down or hung, and one that is behind; and the shared wallet itself, made on one phone, or kept by the old
// version on one, and found on another.
//
// Skipped unless a node is given, as chain/channel.regtest.test.ts asks (test/regtestNode.ts), and two relays
// (test/realRelays.ts):
//   EVR_CLI="/path/to/evrmore-cli -regtest -datadir=... -rpcport=..." \
//     NOSTR_RELAYS="ws://<host>:<port>,ws://<host>:<port>" npx vitest run groupPayments.regtest
//
// The app's own relays are live ones: test/closedNetwork.ts leads their names to the two given, and the last test
// holds the record of what the process connected to.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const wallet = vi.hoisted(() => ({
  access: null as null | (() => Promise<unknown>),
  client: null as null | { request(method: string, params: unknown[]): Promise<unknown> },
}));
/** What the old version left on the phone that is opened next. */
const magic = vi.hoisted(() => ({ values: {} as Record<string, string> }));

vi.mock('../services/chain/liveWallet', async () => (await import('../test/fakeGroupPayments')).fakeLiveWallet(wallet));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativeMagicRecords: { read: async () => ({ values: magic.values, unreadable: [] }) },
}));

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as secp256k1 from '@noble/secp256k1';
import { EVRMORE_TESTNET as NET } from '../services/chain/chainParams';
import { makeGroup, proposeSpend, reviewFromChain, signProposal, type ProposalRecord } from '../services/chain/multisig';
import { addressToScript, pubkeyToAddress } from '../services/chain/keys';
import type { ElectrumWalletDataProvider } from '../services/chain/electrumProvider';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { p2shOutputScript, readP2shUtxos, txFromHex, verifyP2shSignature } from '../services/chain/p2sh';
import { signatureLetters } from '../services/nostr/groupNotes';
import { proposalsFor } from '../services/nostr/groupRelay';
import { KIND } from '../services/nostr/kinds';
import { nameOnRelays, sealNote } from '../services/nostr/note';
import { publish, readNotes } from '../services/nostr/relays';
import { MemoryStorageAdapter } from '../services/storage';
import { closeTheNetwork } from '../test/closedNetwork';
import { nodeElectrum, remembering } from '../test/nodeElectrum';
import { openNote } from '../test/openNote';
import { RELAYS } from '../test/realRelays';
import { CLI, mine, node, send } from '../test/regtestNode';
import type { Door } from '../test/relayDoors';
import { timed } from '../test/timed';
import type { GroupDraft, GroupPayment, GroupRef, Kept } from './groupPayments';

const EVR = 100_000_000n;

const server = nodeElectrum();

/** A member: a key made now, and what the phone keeps across restarts. */
function person() {
  const privateKey = secp256k1.utils.randomPrivateKey();
  const publicKey = secp256k1.getPublicKey(privateKey, true);
  return { keys: [{ privateKey, publicKey }], hex: bytesToHex(publicKey), storage: new MemoryStorageAdapter() };
}
type Person = ReturnType<typeof person>;

const [a, b, c, d, e, f, g, h] = Array.from({ length: 8 }, person);
const group = makeGroup(2, [a.hex, b.hex, c.hex], NET);
const ref: GroupRef = { group, neverPayInto: [] };

/** The app started on a member's phone: every module anew, over what the phone kept. */
async function launch(who: Person, client = server.client) {
  vi.resetModules();
  (await import('../services/storage')).setStorageForTests(who.storage);
  const { useGroupList } = await import('./groupList');
  const { useGroupPayments } = await import('./groupPayments');
  const { liveService } = await import('./liveStore');
  const state = () => useGroupPayments.getState();
  const access = async () => ({ client, net: NET, keys: who.keys, reach: async () => null, next: async () => null });
  const armed = <T>(act: () => Promise<T>) => {
    liveService().allowBroadcast = true;
    return act();
  };
  return {
    /** The list of shared wallets. */
    list: () => useGroupList.getState(),
    openList: () => useGroupList.getState().open(access),
    /** One shared wallet's payments. */
    open: (of: GroupRef = ref) => state().open(of, access),
    state,
    row: (id: string): GroupPayment => state().payments.find((p) => p.id === id)!,
    refresh: () => state().refresh(),
    sign: (draft: GroupDraft) => armed(() => state().sign(draft)),
    send: (id: string) => armed(() => state().send(id)),
    /** A new payment, signed by its maker. */
    async pay(spend: { to: string; amount: bigint; asset?: string }) {
      const made = await state().propose(spend);
      if (!made.ok) throw new Error(made.message);
      expect(await armed(() => state().sign(made.draft))).toMatchObject({ ok: true, note: null });
      return made.draft.review.record.id;
    },
  };
}

/** A phone with a shared wallet's page open. */
async function start(who: Person, of: GroupRef = ref) {
  const phone = await launch(who);
  await phone.open(of);
  return phone;
}

/** The doors before the first relay and the second, and the record of what the process asked for. */
let one: Door;
let two: Door;
let net: Awaited<ReturnType<typeof closeTheNetwork>>;

/** What the shared wallet's relays hold, asked as any member would. */
async function onRelays(id: string, of = group): Promise<ProposalRecord> {
  return (await proposalsFor({ p2shAddress: of.address, participantPubkeys: of.pubkeys }, c.keys)).payments.find((r) => r.id === id)!;
}
const signedBy = (held: ProposalRecord, who: Person) =>
  held.signatures.every((of, i) => verifyP2shSignature(txFromHex(held.partialTxHex), i, group.script, hexToBytes(of[who.hex] ?? ''), who.keys[0].publicKey));

/** What one relay by itself holds of a payment for the third member: each note's kind and writer. */
async function heldBy(relay: string, id: string): Promise<string[]> {
  const { notes } = await readNotes(
    { kinds: [KIND.SHARED_PAYMENT, KIND.SHARED_SIGNATURE], to: [c.hex], from: group.pubkeys },
    { relays: [relay] },
  );
  const writers = new Map([a, b, c].map((who, i) => [nameOnRelays(who.hex), 'abc'[i]]));
  return notes
    .filter((note) => (JSON.parse(openNote(note, c.keys[0].privateKey)!) as { id: string }).id === id)
    .map((note) => `${note.kind === KIND.SHARED_PAYMENT ? 'payment' : 'signature'} by ${writers.get(note.pubkey)}`)
    .sort();
}

function fund(coins: number, address = group.address) {
  node('sendtoaddress', address, coins);
  mine();
}
const received = (address: string) => node<number>('getreceivedbyaddress', address, 0);

describe.skipIf(CLI.length === 0 || RELAYS.length < 2)('a shared wallet of phones, a real node and two real relays', { timeout: 300_000 }, () => {
  beforeAll(async () => {
    server.watch(p2shOutputScript(group.script));
    wallet.client = server.client;
    net = await closeTheNetwork(RELAYS);
    ({ one, two } = net);
  });

  afterEach(async () => {
    await Promise.all([one.up(), two.up()]);
  });

  afterAll(() => net?.end());

  it('pays coin, 2 of 3: one proposes, the other signs, the first sends; a second payment over the same coin is dead', async () => {
    fund(3);
    const payee = node('getnewaddress');
    const A = await start(a);
    expect(A.state().holds).toEqual({ coin: 3n * EVR, assets: {}, leftOut: [] });
    const first = await A.pay({ to: payee, amount: EVR });
    const second = await A.pay({ to: payee, amount: 2n * EVR });

    const B = await start(b);
    expect(B.state().relay).toBe('ok');
    expect(B.state().payments.map((p) => [p.id, p.state, p.review!.outputs[0].valueSats, p.review!.signers])).toEqual([
      [first, 'waiting', EVR, [a.hex]],
      [second, 'waiting', 2n * EVR, [a.hex]],
    ]);
    expect([(await onRelays(first)).proposerPubkey, (await onRelays(second)).proposerPubkey]).toEqual([a.hex, a.hex]);
    expect(await B.sign(B.state().draft(first)!)).toEqual({ ok: true, id: first, note: null });

    await A.refresh();
    expect(A.row(first).review).toMatchObject({ enough: true });
    expect(A.row(second).review).toMatchObject({ enough: false });
    expect(await A.send(second)).toMatchObject({ ok: false });
    expect(await A.send(first)).toEqual({ ok: true, id: first, note: null });
    const { txid } = A.row(first);
    expect(node<string>('getrawtransaction', txid!)).toMatch(/^[0-9a-f]+$/);
    expect(received(payee)).toBe(1);

    // Before it is in a block and after: sent on both phones, and the other payment dead by the same transaction.
    for (const block of [false, true]) {
      if (block) mine();
      for (const phone of [A, B]) {
        await phone.refresh();
        expect(phone.state().problem).toBeNull();
        expect(phone.row(first)).toMatchObject({ state: 'sent', txid });
        expect(phone.row(second)).toMatchObject({ state: 'dead', txid });
      }
    }
    expect(await A.send(second)).toMatchObject({ ok: false });
    expect(received(payee)).toBe(1);
  });

  it('pays an asset, 2 of 3, in the steps the asset moves in (whole ones here, a half refused): the member who signs last sends', async () => {
    const asset = `GROUPPAY${Date.now() % 1_000_000_000}`;
    node('issue', asset, 10);
    mine();
    node('transfer', asset, 5, group.address);
    fund(1);
    const payee = node('getnewaddress');
    const A = await start(a);
    expect(A.state().holds!.assets).toEqual({ [asset]: 5n * EVR });
    expect(await A.state().propose({ to: payee, asset, amount: (3n * EVR) / 2n })).toMatchObject({ ok: false, message: `${asset} moves in whole numbers only.` });
    const id = await A.pay({ to: payee, asset, amount: 2n * EVR });

    const B = await start(b);
    expect(B.row(id).review!.outputs[0]).toEqual({ address: payee, valueSats: 2n * EVR, assetName: asset, change: false });
    expect(await B.sign(B.state().draft(id)!)).toEqual({ ok: true, id, note: null });
    expect(await B.send(id)).toEqual({ ok: true, id, note: null });
    mine();
    expect(node<Record<string, number>>('listassetbalancesbyaddress', payee)).toEqual({ [asset]: 2 });
    await A.refresh();
    expect(A.row(id)).toMatchObject({ state: 'sent', txid: B.row(id).txid });
    expect(A.state().holds!.assets).toEqual({ [asset]: 3n * EVR });
  });

  it('keeps a signature made while no relay answered, across a restart of the app, gives it once one does, and the payment is sent', async () => {
    fund(1);
    const payee = node('getnewaddress');
    const A = await start(a);
    const id = await A.pay({ to: payee, amount: EVR / 2n });
    let B = await start(b);
    const draft = B.state().draft(id)!;

    await Promise.all([one.down(), two.down()]);
    expect(await B.sign(draft)).toMatchObject({ ok: true, id, note: expect.stringMatching(/could not be sent to the others/) });
    expect(B.row(id)).toMatchObject({ shared: false });
    const onBsPhone = `groupPayments:${NET.chainId}:${b.hex}:${group.address}`;
    // The phone keeps the payments of the tests before too. Of this one it keeps one row, with B's signature on it.
    const bsOfThis = async () => (await b.storage.get<Kept[]>(onBsPhone))!.filter((r) => r.record.id === id).map((r) => signedBy(r.record, b));
    expect(await bsOfThis()).toEqual([true]);

    B = await start(b);
    expect(B.state().relay).toBe('unreachable');
    expect(B.row(id)).toMatchObject({ shared: false, state: 'waiting' });
    expect(await bsOfThis()).toEqual([true]);
    expect(B.row(id).review).toMatchObject({ signers: group.pubkeys.filter((k) => k === a.hex || k === b.hex), enough: true });
    await A.refresh();
    expect(A.state().relay).toBe('unreachable');
    expect(A.row(id).review).toMatchObject({ signers: [a.hex], enough: false });

    await Promise.all([one.up(), two.up()]);
    B = await start(b);
    expect(B.state().relay).toBe('ok');
    expect(B.row(id)).toMatchObject({ shared: true });
    expect(signedBy(await onRelays(id), b)).toBe(true);
    await A.refresh();
    expect(A.row(id).review).toMatchObject({ enough: true });
    expect(await A.send(id)).toEqual({ ok: true, id, note: null });
    mine();
    expect(received(payee)).toBe(0.5);
  });

  it('counts nothing of junk the third member signed, and the payment is sent', async () => {
    fund(1);
    const payee = node('getnewaddress');
    const A = await start(a);
    const id = await A.pay({ to: payee, amount: EVR / 4n });
    const held = await onRelays(id);
    const junk = '3006020101020101' + '01';
    const spoiled = { ...held, signatures: held.signatures.map(() => ({ [c.hex]: junk })) };
    const notes = signatureLetters(spoiled, c.hex).map((letter) => sealNote(letter, c.keys[0].privateKey));
    await Promise.all([one.url, two.url].map((url) => publish(notes, { relays: [url] })));
    // The relays took it: they hold the junk as the third member's.
    expect((await onRelays(id)).signatures.map((of) => of[c.hex])).toEqual(held.signatures.map(() => junk));

    const B = await start(b);
    expect(B.row(id).review!.signers).toEqual([a.hex]);
    expect(await B.sign(B.state().draft(id)!)).toEqual({ ok: true, id, note: null });
    const there = await onRelays(id);
    expect(signedBy(there, b)).toBe(true);
    expect(signedBy(there, a)).toBe(true);
    await A.refresh();
    expect(await A.send(id)).toEqual({ ok: true, id, note: null });
    mine();
    expect(received(payee)).toBe(0.25);
  });

  it('keeps both signatures of two members who sign at the same moment, neither having seen the other (3 of 3), and sends', async () => {
    const all = makeGroup(3, [a.hex, b.hex, c.hex], NET);
    const of: GroupRef = { group: all, neverPayInto: [] };
    server.watch(p2shOutputScript(all.script));
    fund(1, all.address);
    const payee = node('getnewaddress');
    const A = await start(a, of);
    const id = await A.pay({ to: payee, amount: EVR / 2n });
    const B = await start(b, of);
    const C = await start(c, of);
    for (const phone of [B, C]) expect(phone.row(id).review!.signers).toEqual([a.hex]);
    const drafts = [B.state().draft(id)!, C.state().draft(id)!];

    expect(await Promise.all([B.sign(drafts[0]), C.sign(drafts[1])])).toEqual([
      { ok: true, id, note: null },
      { ok: true, id, note: null },
    ]);

    for (const phone of [B, C, A]) {
      await phone.refresh();
      expect(phone.row(id).review).toMatchObject({ signers: all.pubkeys, enough: true });
    }
    expect(await C.send(id)).toEqual({ ok: true, id, note: null });
    mine();
    expect(received(payee)).toBe(0.5);
    await B.refresh();
    expect(B.row(id)).toMatchObject({ state: 'sent', txid: C.row(id).txid });
  });

  const second = [
    ['both relays answering, to compare with', () => two.up(), 'ok'],
    ['one relay down, refusing connections', () => two.down(), 'partial'],
    ['one relay hung, taking connections and never answering', () => two.hang(), 'partial'],
  ] as const;
  // The list asks only who a note is for and says `ok`; the page reads all there is and says when it could not.
  for (const [how, set, read] of second) {
    it(`makes, signs and sends a payment with ${how}`, async ({ task }) => {
      await set();
      fund(1);
      const payee = node('getnewaddress');
      const A = await start(a);
      const id = await A.pay({ to: payee, amount: EVR / 8n });

      // A first look, so that the seconds are the app's and the relays' alone.
      const chain = remembering(server.client);
      await (await launch(b, chain)).open();
      const B = await launch(b, chain);
      const [, listOpen] = await timed(() => B.openList());
      const [, open] = await timed(() => B.open());
      expect(B.list().relay).toBe('ok');
      expect(B.state().relay).toBe(read);
      expect(B.row(id).review!.signers).toEqual([a.hex]);
      const draft = B.state().draft(id)!;
      const [, sign] = await timed(async () => expect(await B.sign(draft)).toEqual({ ok: true, id, note: null }));
      Object.assign(task.meta, { seconds: { 'the list opens': listOpen, 'a shared wallet opens': open, 'a signature takes': sign } });

      await A.refresh();
      expect(A.row(id).review).toMatchObject({ enough: true });
      expect(await A.send(id)).toEqual({ ok: true, id, note: null });
      mine();
      expect(received(payee)).toBe(0.125);
    });
  }

  it('says nothing wrong to a phone that reads only a relay that is behind, and has it all once both answer again', async () => {
    fund(1);
    const payee = node('getnewaddress');
    const A = await start(a);
    const id = await A.pay({ to: payee, amount: EVR / 16n });
    // The payment is on both before the second is shut: a telling returns when the first relay has it.
    await vi.waitFor(async () => expect(await heldBy(RELAYS[1], id)).toEqual(['payment by a', 'signature by a']), 10_000);

    await two.down();
    const B = await start(b);
    expect(await B.sign(B.state().draft(id)!)).toEqual({ ok: true, id, note: null });
    expect(await heldBy(RELAYS[0], id)).toEqual(['payment by a', 'payment by b', 'signature by a', 'signature by b']);
    expect(await heldBy(RELAYS[1], id)).toEqual(['payment by a', 'signature by a']);

    await two.up();
    await one.down();
    // The maker's phone, and the third member's, which never had it.
    const [late, third] = [await start(a), await start(c)];
    for (const phone of [late, third]) {
      expect(phone.state()).toMatchObject({ relay: 'partial', problem: null });
      expect(phone.row(id)).toMatchObject({ state: 'waiting', unreadable: null, saidNo: [], shared: true, txid: null });
      expect(phone.row(id).review).toMatchObject({ signers: [a.hex], enough: false });
    }

    await one.up();
    for (const phone of [late, third]) {
      await phone.refresh();
      expect(phone.row(id).review).toMatchObject({ signers: group.pubkeys.filter((k) => k === a.hex || k === b.hex), enough: true });
    }
    expect(await third.send(id)).toEqual({ ok: true, id, note: null });
    mine();
    expect(received(payee)).toBe(0.0625);
    await late.refresh();
    expect(late.row(id)).toMatchObject({ state: 'sent', txid: third.row(id).txid });
  });

  it('a shared wallet made on one phone is listed apart on a member\'s, kept there, and paid from', async () => {
    const rent = makeGroup(2, [d.hex, e.hex, f.hex], NET);
    server.watch(p2shOutputScript(rent.script));
    const D = await launch(d);
    await D.openList();
    expect(D.list()).toMatchObject({ relay: 'ok', rows: [], added: [], addedCount: 0 });
    expect(await D.list().make(2, [d.hex, e.hex, f.hex], 'Rent')).toEqual({ ok: true, address: rent.address, published: true });
    expect(D.list().rows).toMatchObject([{ address: rent.address, name: 'Rent', mine: true, unpublished: false, receiveAt: rent.address }]);

    let E = await launch(e);
    await E.openList();
    expect(E.list()).toMatchObject({ relay: 'ok', rows: [], addedCount: 1 });
    expect(E.list().added).toMatchObject([
      { address: rent.address, name: null, threshold: 2, pubkeys: rent.pubkeys, myKeys: [e.hex], mine: false, receiveAt: null },
    ]);
    await E.list().keep(rent.address);
    expect(E.list()).toMatchObject({ added: [], addedCount: 0 });

    fund(2, rent.address);
    E = await launch(e);
    await E.openList();
    expect(E.list().rows).toMatchObject([{ address: rent.address, mine: true, receiveAt: rent.address, balance: { coin: 2n * EVR } }]);
    const of: GroupRef = { group: E.list().rows[0].group!, neverPayInto: [] };
    const payee = node('getnewaddress');
    await E.open(of);
    const id = await E.pay({ to: payee, amount: EVR });
    const other = await start(d, of);
    expect(await other.sign(other.state().draft(id)!)).toEqual({ ok: true, id, note: null });
    await E.refresh();
    expect(await E.send(id)).toEqual({ ok: true, id, note: null });
    mine();
    expect(received(payee)).toBe(1);
  });

  it('a shared wallet only the old version\'s records of one phone hold is told at its open and found by the other member', async () => {
    const old = makeGroup(2, [g.hex, h.hex], NET);
    server.watch(p2shOutputScript(old.script));
    const before = await launch(h);
    await before.openList();
    expect(before.list()).toMatchObject({ relay: 'ok', rows: [], addedCount: 0 });

    magic.values = {
      'multisigs:evrmore_testnet': JSON.stringify({
        [old.address]: {
          blockchain: 'evrmore_testnet',
          participantPubkeys: old.pubkeys,
          threshold: 2,
          label: 'Old wallet',
          utxos: [],
          createdAt: '2026-01-02T03:04:05.000',
        },
      }),
    };
    const G = await launch(g);
    await G.openList();
    expect(G.list()).toMatchObject({ relay: 'ok', magicFailed: false, magicUnread: [] });
    expect(G.list().rows).toMatchObject([{ address: old.address, name: 'Old wallet', mine: true, receiveAt: old.address }]);
    expect(await g.storage.get(`groupList:${NET.chainId}:${g.hex}`)).toMatchObject([{ from: 'magic' }]);
    magic.values = {};

    const H = await launch(h);
    await H.openList();
    expect(H.list()).toMatchObject({ relay: 'ok', rows: [], addedCount: 1 });
    expect(H.list().added).toMatchObject([{ address: old.address, name: null, mine: false, receiveAt: null, pubkeys: old.pubkeys }]);
  });

  it("passes on a payment the old version held: proposed and signed there, opened here, then signed and sent by another member", async () => {
    fund(1);
    const payee = node('getnewaddress');
    // As the old version left it on A's phone: over the shared wallet's coins, signed with A's key, told to nobody.
    const coins = await readP2shUtxos(server.client, group.script, NET);
    const record = proposeSpend({ group, coins, to: payee, amount: EVR / 2n, satPerByte: 1100n, proposerPubkey: a.hex, createdAt: new Date(), net: NET });
    const review = await reviewFromChain(group, record, (txid) => server.client.request<string>(ELECTRUM_METHODS.txGet, [txid]), NET);
    const signed = signProposal(review, review.record, a.keys[0].privateKey).record;
    magic.values = { 'multisigTransactions:evrmore_testnet': JSON.stringify({ [signed.id]: signed }) };
    // Both phones hold it. B's, opened first, tells nobody: only A's knows whether A took it back there.
    expect((await start(b)).row(signed.id)).toMatchObject({ shared: false, proposerTells: true, state: 'waiting' });
    expect((await proposalsFor({ p2shAddress: group.address, participantPubkeys: group.pubkeys }, c.keys)).payments.map((p) => p.id)).not.toContain(signed.id);
    const A = await start(a);
    expect(A.row(signed.id)).toMatchObject({ shared: true, state: 'waiting' });
    magic.values = {};

    const B = await start(b);
    expect(B.row(signed.id).review).toMatchObject({ signers: [a.hex], enough: false });
    expect(await B.sign(B.state().draft(signed.id)!)).toEqual({ ok: true, id: signed.id, note: null });
    expect(await B.send(signed.id)).toEqual({ ok: true, id: signed.id, note: null });
    mine();
    expect(received(payee)).toBe(0.5);
    expect(node<string>('getrawtransaction', B.row(signed.id).txid!)).toMatch(/^[0-9a-f]+$/);
  });

  it("takes coin and an asset from a wallet's own Send, lists what was paid, and two members spend both", async () => {
    const [i, j, k] = Array.from({ length: 3 }, person);
    const saved = makeGroup(2, [i.hex, j.hex, k.hex], NET);
    const of: GroupRef = { group: saved, neverPayInto: [] };
    server.watch(p2shOutputScript(saved.script));

    // A wallet of one key, holding coin and an asset: the app's own wallet, not the stand-in the phones above are given.
    const privateKey = secp256k1.utils.randomPrivateKey();
    const holder = pubkeyToAddress(secp256k1.getPublicKey(privateKey, true), NET);
    server.watch(addressToScript(holder));
    const asset = `SENDTOSHARED${Date.now() % 1_000_000_000}`;
    node('issue', asset, 10);
    mine();
    node('transfer', asset, 10, holder);
    node('sendtoaddress', holder, 3);
    mine();
    vi.resetModules();
    (await import('../services/storage')).setStorageForTests(new MemoryStorageAdapter());
    const { LiveWalletService } = await vi.importActual<typeof import('../services/chain/liveWallet')>('../services/chain/liveWallet');
    const wallet = new LiveWalletService({
      ...server.client,
      async request<T>(method: string, params: unknown[] = []) {
        if (method === ELECTRUM_METHODS.estimateFee) return node<number>('estimatefee', params[0]) as T;
        // The history reads a transaction decoded, as a server gives the node's own decoding.
        if (method === ELECTRUM_METHODS.txGet && params[1]) return node('getrawtransaction', params[0], 1) as T;
        return server.client.request<T>(method, params);
      },
    });
    await wallet.importPrivateKey(bytesToHex(privateKey), 'pw', 'testnet');

    const coin = await wallet.buildEvrSend(saved.address, EVR);
    expect(send(coin.built.rawHex)).toBe('accepted');
    const moved = await wallet.buildAssetSend(saved.address, asset, 4n * EVR);
    expect(send(moved.built.rawHex)).toBe('accepted');

    // What Activity says of the two: the shared wallet's address is the one paid.
    const history = await (wallet.getProvider() as ElectrumWalletDataProvider).getLiveTransactions(holder);
    expect([coin, moved].map((plan) => history.find((t) => t.txid === plan.built.txid))).toMatchObject([
      { direction: 'out', asset: 'EVR', counterparty: saved.address },
      { direction: 'out', asset, amount: 4, counterparty: saved.address },
    ]);

    const A = await start(i, of);
    expect(A.state().holds).toEqual({ coin: EVR, assets: { [asset]: 4n * EVR }, leftOut: [] });
    const spend = async (payment: { to: string; amount: bigint; asset?: string }) => {
      const id = await A.pay(payment);
      const B = await start(j, of);
      expect(await B.sign(B.state().draft(id)!)).toEqual({ ok: true, id, note: null });
      await A.refresh();
      expect(await A.send(id)).toEqual({ ok: true, id, note: null });
      mine();
      await A.refresh();
    };
    const payee = node('getnewaddress');
    await spend({ to: payee, asset, amount: 4n * EVR });
    expect(node<Record<string, number>>('listassetbalancesbyaddress', payee)).toEqual({ [asset]: 4 });
    await spend({ to: payee, amount: EVR / 2n });
    expect(received(payee)).toBe(0.5);
  });

  it('connected to nothing but the two relays it was given: no live relay, and nothing else', () => {
    expect(net.strays).toEqual([]);
    expect(net.dialled()).toEqual(net.allowed);
  });
});
