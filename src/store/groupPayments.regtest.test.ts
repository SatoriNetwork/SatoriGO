// Two members of one shared wallet, each a phone of its own (its own store, its own storage), on a real Evrmore
// node and the Satori app's own relay server: propose, the other signs, send, with the coin and with an asset;
// the relay dead when a signature is made and the app restarted before it is back; a junk signature posted first
// under a member's key.
//
// Skipped unless both are given. The node as chain/channel.regtest.test.ts asks (test/regtestNode.ts); the relay
// as the command that starts its server, which is given PORT and STATE_FILE here:
//   EVR_CLI="/path/to/evrmore-cli -regtest -datadir=... -rpcport=..." RELAY_SERVER="node /path/to/slim-server.ts" \
//     npx vitest run groupPayments.regtest
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const wallet = vi.hoisted(() => ({
  access: null as null | (() => Promise<unknown>),
  client: null as null | { request(method: string, params: unknown[]): Promise<unknown> },
}));

vi.mock('../services/chain/liveWallet', async () => (await import('../test/fakeGroupPayments')).fakeLiveWallet(wallet));

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as secp256k1 from '@noble/secp256k1';
import { EVRMORE_TESTNET as NET } from '../services/chain/chainParams';
import { makeGroup, type ProposalRecord } from '../services/chain/multisig';
import { p2shOutputScript, txFromHex, verifyP2shSignature } from '../services/chain/p2sh';
import { SATORI_RELAY_URL } from '../services/chain/satoriRelay';
import { MemoryStorageAdapter } from '../services/storage';
import { nodeElectrum } from '../test/nodeElectrum';
import { CLI, mine, node } from '../test/regtestNode';
import type { GroupDraft, GroupPayment, GroupRef } from './groupPayments';

const RELAY = (process.env.RELAY_SERVER ?? '').split(' ').filter(Boolean);
const PORT = Number(process.env.RELAY_PORT ?? 18861);
const EVR = 100_000_000n;
const HERE = `http://127.0.0.1:${PORT}/v1`;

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

let relay: ChildProcess | null = null;
let stateFile = '';

async function relayUp() {
  stateFile ||= join(mkdtempSync(join(tmpdir(), 'group-payments-relay-')), 'state.json');
  relay = spawn(RELAY[0], RELAY.slice(1), { env: { ...process.env, PORT: String(PORT), STATE_FILE: stateFile }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/health`).then((r) => r.ok, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('the relay did not start');
}

async function relayDown() {
  const gone = new Promise((resolve) => relay!.once('exit', resolve));
  relay!.kill('SIGKILL');
  await gone;
  relay = null;
}

/** What the relay holds for this shared wallet, asked as any member would. */
async function onRelay(id: string): Promise<ProposalRecord> {
  const res = await fetch(`${HERE}/multisig/transactions/batch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pubkeys: [c.hex] }) });
  return ((await res.json()) as ProposalRecord[]).find((r) => r.id === id)!;
}
const signedBy = (record: ProposalRecord, who: Person) =>
  record.signatures.every((of, i) => verifyP2shSignature(txFromHex(record.partialTxHex), i, group.script, hexToBytes(of[who.hex] ?? ''), who.keys[0].publicKey));

function fund(coins: number) {
  node('sendtoaddress', group.address, coins);
  mine();
}
const received = (address: string) => node<number>('getreceivedbyaddress', address, 0);

describe.skipIf(CLI.length === 0 || RELAY.length === 0)('a shared wallet of two phones, a real node and the relay server', { timeout: 300_000 }, () => {
  beforeAll(async () => {
    server.watch(p2shOutputScript(group.script));
    wallet.client = server.client;
    const real = fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => real(String(input).replace(SATORI_RELAY_URL, HERE), init));
    await relayUp();
  });

  afterAll(async () => {
    if (relay) await relayDown();
    vi.unstubAllGlobals();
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

  it('keeps a signature made while the relay was dead, across a restart of the app, gives it once the relay is back, and the payment is sent', async () => {
    fund(1);
    const payee = node('getnewaddress');
    const A = await start(a);
    const id = await A.pay({ to: payee, amount: EVR / 2n });
    let B = await start(b);
    const draft = B.state().draft(id)!;

    await relayDown();
    expect(await B.sign(draft)).toMatchObject({ ok: true, id, note: expect.stringMatching(/could not be reached/) });
    expect(B.row(id)).toMatchObject({ shared: false, onPhone: true });

    B = await start(b);
    expect(B.state().relay).toBe('unreachable');
    expect(B.row(id)).toMatchObject({ shared: false, onPhone: true, state: 'waiting' });
    expect(B.row(id).review).toMatchObject({ signers: group.pubkeys.filter((k) => k === a.hex || k === b.hex), enough: true });
    await A.refresh();
    expect(A.state().relay).toBe('unreachable');
    expect(A.row(id).review).toMatchObject({ signers: [a.hex], enough: false });

    await relayUp();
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

  it('gets its signature onto the relay though a junk one was posted first under its key, and the payment is sent', async () => {
    fund(1);
    const payee = node('getnewaddress');
    const A = await start(a);
    const id = await A.pay({ to: payee, amount: EVR / 4n });
    const held = await onRelay(id);
    const junk = '3006020101020101' + '01';
    const spoiled = { ...held, signatures: held.signatures.map(() => ({ [b.hex]: junk })) };
    await fetch(`${HERE}/multisig/transaction`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(spoiled) });
    // The relay took it: it holds the junk under the member's key.
    expect((await onRelay(id)).signatures.map((of) => of[b.hex])).toEqual(held.signatures.map(() => junk));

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
