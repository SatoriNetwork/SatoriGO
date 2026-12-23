// Two members of one shared wallet, each a phone of its own (its own store, its own storage), on a real Evrmore
// node, the relays in memory (test/fakeRelays.ts): propose, the other signs, send, with the coin and with an
// asset; no relay answering when a signature is made and the app restarted before one does; junk signed by the
// third member.
//
// Skipped unless a node is given, as chain/channel.regtest.test.ts asks (test/regtestNode.ts):
//   EVR_CLI="/path/to/evrmore-cli -regtest -datadir=... -rpcport=..." npx vitest run groupPayments.regtest
import { beforeAll, describe, expect, it, vi } from 'vitest';

const wallet = vi.hoisted(() => ({
  access: null as null | (() => Promise<unknown>),
  client: null as null | { request(method: string, params: unknown[]): Promise<unknown> },
}));

vi.mock('../services/chain/liveWallet', async () => (await import('../test/fakeGroupPayments')).fakeLiveWallet(wallet));
// A mocked module is made once and outlives a phone's restart: so do the notes, and the one class of the errors.
vi.mock('../services/nostr/relays', async () => await import('../test/fakeRelays'));
vi.mock('../services/nostr/errors', async () => await vi.importActual('../services/nostr/errors'));

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as secp256k1 from '@noble/secp256k1';
import { EVRMORE_TESTNET as NET } from '../services/chain/chainParams';
import { makeGroup, type ProposalRecord } from '../services/chain/multisig';
import { p2shOutputScript, txFromHex, verifyP2shSignature } from '../services/chain/p2sh';
import { signatureLetters } from '../services/nostr/groupNotes';
import { proposalsFor } from '../services/nostr/groupRelay';
import { sealNote } from '../services/nostr/note';
import { MemoryStorageAdapter } from '../services/storage';
import type { fakeRelays } from '../test/fakeRelays';
import { nodeElectrum } from '../test/nodeElectrum';
import { CLI, mine, node } from '../test/regtestNode';
import type { GroupDraft, GroupPayment, GroupRef } from './groupPayments';

const EVR = 100_000_000n;

const server = nodeElectrum();

/** A member: a key made now, and what the phone keeps across restarts. */
function person() {
  const privateKey = secp256k1.utils.randomPrivateKey();
  const publicKey = secp256k1.getPublicKey(privateKey, true);
  return { keys: [{ privateKey, publicKey }], hex: bytesToHex(publicKey), storage: new MemoryStorageAdapter() };
}
type Person = ReturnType<typeof person>;

const [a, b, c] = [person(), person(), person()];
const group = makeGroup(2, [a.hex, b.hex, c.hex], NET);
const ref: GroupRef = { group, neverPayInto: [] };

/** The app started on a member's phone: every module anew, over what the phone kept. */
async function start(who: Person) {
  vi.resetModules();
  (await import('../services/storage')).setStorageForTests(who.storage);
  const { useGroupPayments } = await import('./groupPayments');
  const { liveService } = await import('./liveStore');
  const state = () => useGroupPayments.getState();
  await state().open(ref, async () => ({ client: server.client, net: NET, keys: who.keys }));
  const armed = <T>(act: () => Promise<T>) => {
    liveService().allowBroadcast = true;
    return act();
  };
  return {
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

let relays: typeof fakeRelays;

/** What the relays hold for this shared wallet, asked as any member would. */
async function onRelay(id: string): Promise<ProposalRecord> {
  return (await proposalsFor({ p2shAddress: group.address, participantPubkeys: group.pubkeys }, c.keys)).find((r) => r.id === id)!;
}
const signedBy = (record: ProposalRecord, who: Person) =>
  record.signatures.every((of, i) => verifyP2shSignature(txFromHex(record.partialTxHex), i, group.script, hexToBytes(of[who.hex] ?? ''), who.keys[0].publicKey));

function fund(coins: number) {
  node('sendtoaddress', group.address, coins);
  mine();
}
const received = (address: string) => node<number>('getreceivedbyaddress', address, 0);

describe.skipIf(CLI.length === 0)('a shared wallet of two phones and a real node', { timeout: 300_000 }, () => {
  beforeAll(async () => {
    server.watch(p2shOutputScript(group.script));
    wallet.client = server.client;
    relays = ((await import('../services/nostr/relays')) as unknown as { fakeRelays: typeof fakeRelays }).fakeRelays;
  });

  it('pays coin, 2 of 3: one proposes, the other signs, the first sends; a second payment over the same coin is dead', async () => {
    fund(3);
    const payee = node('getnewaddress');
    const A = await start(a);
    expect(A.state().holds).toEqual({ coin: 3n * EVR, assets: {}, leftOut: [] });
    const first = await A.pay({ to: payee, amount: EVR });
    const second = await A.pay({ to: payee, amount: 2n * EVR });

    const B = await start(b);
    expect(B.state().relay).toBe('ok');
    expect(B.state().payments.map((p) => [p.id, p.state, p.review!.outputs[0].valueSats, p.review!.signers, p.proposer])).toEqual([
      [first, 'waiting', EVR, [a.hex], a.hex],
      [second, 'waiting', 2n * EVR, [a.hex], a.hex],
    ]);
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

    relays.down = true;
    expect(await B.sign(draft)).toMatchObject({ ok: true, id, note: expect.stringMatching(/could not be reached/) });
    expect(B.row(id)).toMatchObject({ shared: false, onPhone: true });

    B = await start(b);
    expect(B.state().relay).toBe('unreachable');
    expect(B.row(id)).toMatchObject({ shared: false, onPhone: true, state: 'waiting' });
    expect(B.row(id).review).toMatchObject({ signers: group.pubkeys.filter((k) => k === a.hex || k === b.hex), enough: true });
    await A.refresh();
    expect(A.state().relay).toBe('unreachable');
    expect(A.row(id).review).toMatchObject({ signers: [a.hex], enough: false });

    relays.down = false;
    B = await start(b);
    expect(B.state().relay).toBe('ok');
    expect(B.row(id)).toMatchObject({ shared: true });
    expect(signedBy(await onRelay(id), b)).toBe(true);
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
    const held = await onRelay(id);
    const junk = '3006020101020101' + '01';
    const spoiled = { ...held, signatures: held.signatures.map(() => ({ [c.hex]: junk })) };
    relays.given(signatureLetters(spoiled, c.hex).map((letter) => sealNote(letter, c.keys[0].privateKey)));
    // The relays took it: they hold the junk as the third member's.
    expect((await onRelay(id)).signatures.map((of) => of[c.hex])).toEqual(held.signatures.map(() => junk));

    const B = await start(b);
    expect(B.row(id).review!.signers).toEqual([a.hex]);
    expect(await B.sign(B.state().draft(id)!)).toEqual({ ok: true, id, note: null });
    const there = await onRelay(id);
    expect(signedBy(there, b)).toBe(true);
    expect(signedBy(there, a)).toBe(true);
    await A.refresh();
    expect(await A.send(id)).toEqual({ ok: true, id, note: null });
    mine();
    expect(received(payee)).toBe(0.25);
  });
});
