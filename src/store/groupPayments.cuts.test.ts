// A shared wallet cut off halfway: the app killed between two steps of a sending (store/groupPayments.ts), or while
// the relays are being told of a payment or of a new shared wallet (store/groupList.ts). The call it waits at never
// comes back, and the page is opened again over what the phone kept. The stand-ins are those of
// groupPayments.test.ts, which holds the kills between keeping a signature or a no and telling the relays.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const wallet = vi.hoisted(() => ({
  access: null as null | (() => Promise<unknown>),
  client: null as null | { request(method: string, params: unknown[]): Promise<unknown> },
}));

vi.mock('../services/nostr/relays', async () => await import('../test/fakeRelays'));
vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativeMagicRecords: { read: async () => ({ values: {}, unreadable: [] }) },
}));
vi.mock('../services/chain/liveWallet', async () => (await import('../test/fakeGroupPayments')).fakeLiveWallet(wallet));

import { EVRMORE_MAINNET as NET } from '../services/chain/chainParams';
import { pubkeyToP2pkhAddress, scriptToElectrumScripthash } from '../services/chain/keys';
import { finalTransaction, makeGroup, proposeSpend, reviewProposal, signProposal } from '../services/chain/multisig';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { p2shOutputScript, readP2shUtxos } from '../services/chain/p2sh';
import { groupsFor } from '../services/nostr/groupRelay';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { fakeKeys, type FakeKey } from '../test/fakeGroups';
import { fakeProposalRelay, fakeSpendingChain, type FakeProposalRelay, type FakeSpendingChain } from '../test/fakeGroupPayments';
import { fakeRelays } from '../test/fakeRelays';
import { useGroupList } from './groupList';
import { useGroupPayments, type GroupRef } from './groupPayments';
import { liveService } from './liveStore';

const EVR = 100_000_000n;
const A = fakeKeys('cuts alice', 2);
const B = fakeKeys('cuts bob', 2);
const C = fakeKeys('cuts carol', 2);
const X = fakeKeys('cuts stranger', 2);
const group = makeGroup(2, [A[0].hex, B[0].hex, C[0].hex], NET);
/** The members by where their key stands in the shared wallet: what each is told is written in this order. */
const [FIRST, SECOND, THIRD] = group.pubkeys.map((hex) => [A, B, C].find((m) => m[0].hex === hex)!);
const ref: GroupRef = { group, neverPayInto: [] };
const payee = pubkeyToP2pkhAddress(X[0].publicKey, NET);
const state = () => useGroupPayments.getState();
const list = () => useGroupList.getState();
const only = () => {
  expect(state().payments).toHaveLength(1);
  return state().payments[0];
};
let chain: FakeSpendingChain;
let relay: FakeProposalRelay;

function as(keys: FakeKey[]) {
  wallet.access = async () => ({ client: chain.client, net: NET, keys });
  wallet.client = chain.client;
}
const access = (keys: FakeKey[]) => async () => ({ client: chain.client, net: NET, keys, reach: async () => null });
const arm = () => {
  liveService().allowBroadcast = true;
};
const keptSent = async () =>
  (await getStorage().get<{ sent?: { txid: string; unsure: boolean } }[]>(`groupPayments:evrmore-mainnet:${A[0].hex}:${group.address}`))?.[0]?.sent;
const broadcasts = () => chain.calls.filter((c) => c.method === ELECTRUM_METHODS.txBroadcast).map((c) => c.params[0]);

/** The app again, as a new process has it: nothing armed, and only what the phone kept. */
async function restart() {
  state().close();
  liveService().allowBroadcast = false;
  await state().open(ref);
}

/** Nothing on the phone, the relays or the chain but one coin paid to the shared wallet. */
function fresh(me: FakeKey[]) {
  state().close();
  list().close();
  setStorageForTests(new MemoryStorageAdapter());
  chain = fakeSpendingChain();
  relay = fakeProposalRelay();
  vi.stubGlobal('fetch', relay.fetch);
  chain.pay(group.script, 5n * EVR);
  liveService().allowBroadcast = false;
  as(me);
}

/** A kill: `here` is a call the app never comes back from, `reached` once it is made. */
function killed() {
  let there = () => {};
  const reached = new Promise<void>((resolve) => (there = resolve));
  return {
    reached,
    here: () => {
      there();
      return new Promise<never>(() => {});
    },
  };
}

/** A payment from the shared wallet with the signature of each of `signers`, as their phones make it. */
async function signedBy(signers: FakeKey[][]) {
  const coins = await readP2shUtxos(chain.client, group.script, NET);
  const record = proposeSpend({
    group,
    coins,
    to: payee,
    amount: EVR,
    satPerByte: 1100n,
    proposerPubkey: signers[0][0].hex,
    createdAt: new Date('2026-05-06T07:08:09Z'),
    net: NET,
  });
  let review = reviewProposal(group, record, new Map(coins.map((c) => [c.txid, chain.raws.get(c.txid)!])), NET);
  for (const s of signers) review = signProposal(review, review.record, s[0].privateKey);
  return review;
}

/** A payment of two of three, signed by Bob and then here, so that this phone can send it. */
async function ready() {
  const { record } = await signedBy([B]);
  relay.post(record);
  await state().open(ref);
  arm();
  expect(await state().sign(state().draft(record.id)!)).toMatchObject({ ok: true, note: null });
  return { id: record.id, ...finalTransaction(only().review!) };
}

/** Press Send and kill the app as the bytes are handed over: `before` the network has them, or `after` it took
 *  them and before it has answered. */
async function sendAndDie(id: string, when: 'before' | 'after') {
  const at = killed();
  chain[when] = (method: string) => (method === ELECTRUM_METHODS.txBroadcast ? at.here() : undefined);
  arm();
  void state().send(id);
  await at.reached;
  chain[when] = () => undefined;
}

/** Of the next telling the relays get the first `n` notes. Then `then`: the app is killed, or the network goes. */
function onlyTheFirst(n: number, then: () => unknown) {
  relay.onCall = (call) => {
    if (!('publish' in call)) return undefined;
    relay.onCall = () => undefined;
    fakeRelays.given(call.publish.slice(0, n));
    return then();
  };
}

/** What `member`'s own phone, with nothing kept, shows of the payment. */
async function seenBy(member: FakeKey[]) {
  state().close();
  setStorageForTests(new MemoryStorageAdapter());
  as(member);
  await state().open(ref);
  return state().payments[0];
}

beforeEach(() => fresh(A));

afterEach(() => {
  state().close();
  list().close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the app killed while a payment is being sent', () => {
  it('after the network took it, before the phone kept that: sent by what the chain says, and not offered again', async () => {
    const { id, txid } = await ready();
    await sendAndDie(id, 'after');
    expect(chain.raws.has(txid)).toBe(true);
    expect(await keptSent()).toBeUndefined();

    await restart();
    expect(only()).toMatchObject({ state: 'sent', txid, signer: null, waits: false });
    arm();
    expect(await state().send(id)).toMatchObject({ ok: false });
    expect(broadcasts()).toHaveLength(1);
    chain.mine();
    await restart();
    expect(only()).toMatchObject({ state: 'sent', txid });

    // Another member's phone, which has kept nothing of it.
    setStorageForTests(new MemoryStorageAdapter());
    as(B);
    await restart();
    expect(only()).toMatchObject({ state: 'sent', txid });
  });

  it('the same with a server that still lists the coins at the next open: offered, and the same bytes again are taken as sent', async () => {
    const { id, txid, rawHex } = await ready();
    const at = scriptToElectrumScripthash(p2shOutputScript(group.script));
    const request = chain.client.request.bind(chain.client);
    const coins = await request(ELECTRUM_METHODS.listUnspent, [at]);
    let behind = false;
    chain.client.request = (async (method: string, params: unknown[] = []) =>
      behind && method === ELECTRUM_METHODS.listUnspent && params[0] === at ? structuredClone(coins) : request(method, params)) as never;
    await sendAndDie(id, 'after');
    behind = true;

    await restart();
    expect(only()).toMatchObject({ state: 'waiting', txid: null });
    arm();
    expect(await state().send(id)).toEqual({ ok: true, id, note: null });
    expect(broadcasts()).toEqual([rawHex, rawHex]);
    expect(await keptSent()).toMatchObject({ txid, unsure: false });
    behind = false;
    await restart();
    expect(only()).toMatchObject({ state: 'sent', txid });
  });

  it('before the network has the bytes: it still waits, nothing says it was sent, and it is sent once', async () => {
    const { id, txid } = await ready();
    await sendAndDie(id, 'before');
    expect(chain.raws.has(txid)).toBe(false);

    await restart();
    expect(only()).toMatchObject({ state: 'waiting', txid: null });
    expect(only().review).toMatchObject({ enough: true });
    expect(await keptSent()).toBeUndefined();
    arm();
    expect(await state().send(id)).toEqual({ ok: true, id, note: null });
    expect(chain.raws.has(txid)).toBe(true);
    expect(only()).toMatchObject({ state: 'sent', txid });
  });

  it('while it is maybe sent, and opened an hour later with no trace of it: it waits again and can be sent', async () => {
    vi.useFakeTimers();
    const { id, txid } = await ready();
    chain.before = (method) => {
      if (method === ELECTRUM_METHODS.txBroadcast) throw new Error('request timeout');
    };
    arm();
    expect(await state().send(id)).toMatchObject({ ok: true });
    expect(await keptSent()).toMatchObject({ txid, unsure: true });
    chain.before = () => undefined;
    state().close();
    vi.setSystemTime(Date.now() + 60 * 60_000);

    await restart();
    await vi.advanceTimersByTimeAsync(100);
    expect(only()).toMatchObject({ state: 'waiting', txid: null });
    expect(await keptSent()).toBeUndefined();
    arm();
    expect(await state().send(id)).toEqual({ ok: true, id, note: null });
    expect(only()).toMatchObject({ state: 'sent', txid });
  });
});

describe('cut off while the relays are being told', () => {
  beforeEach(() => fresh(FIRST));

  it('a signature: whatever the phone had told when it was killed, the others have it after its next open', async () => {
    const lost: string[] = [];
    // Three notes of the payment, then three of the signature.
    for (let n = 1; n < 6; n++) {
      fresh(FIRST);
      const p = await signedBy([SECOND]);
      relay.post(p.record);
      await state().open(ref);
      const at = killed();
      onlyTheFirst(n, at.here);
      arm();
      void state().sign(state().draft(p.record.id)!);
      await at.reached;
      state().close();
      liveService().allowBroadcast = false;
      await state().open(ref);
      await state().refresh();
      const unshared = !state().payments[0].shared;
      for (const other of [SECOND, THIRD]) {
        const row = await seenBy(other);
        if (!row?.review?.signers.includes(FIRST[0].hex)) {
          lost.push(`killed after ${n} notes: ${other === SECOND ? 'second' : 'third'} never has it, sender warned: ${unshared}`);
        }
      }
    }
    expect(lost).toEqual([]);
  });

  it('a no: the same', async () => {
    const lost: string[] = [];
    for (let n = 1; n < 6; n++) {
      fresh(FIRST);
      const p = await signedBy([SECOND]);
      relay.post(p.record);
      await state().open(ref);
      const at = killed();
      onlyTheFirst(n, at.here);
      void state().sayNo(p.record.id);
      await at.reached;
      state().close();
      await state().open(ref);
      await state().refresh();
      for (const other of [SECOND, THIRD]) {
        const row = await seenBy(other);
        if (!row?.saidNo.includes(FIRST[0].hex)) lost.push(`killed after ${n} notes: ${other === SECOND ? 'second' : 'third'} never has it`);
      }
    }
    expect(lost).toEqual([]);
  });

  it('no kill, the network goes while the signature is told: it is given again, as the page promises', async () => {
    const p = await signedBy([SECOND]);
    relay.post(p.record);
    await state().open(ref);
    onlyTheFirst(4, () => (relay.fault = 'down'));
    arm();
    expect(await state().sign(state().draft(p.record.id)!)).toMatchObject({ ok: true, note: expect.stringMatching(/could not be reached/) });
    // The page as it is now says it will be given again.
    expect(state().payments[0]).toMatchObject({ onPhone: true, shared: false });
    relay.fault = null;
    await state().refresh();
    expect((await seenBy(THIRD)).review!.signers).toContain(FIRST[0].hex);
  });

  it('a new shared wallet: whatever the phone had told when it was killed, the others find it after its next open', async () => {
    const lost: string[] = [];
    // One note for each member.
    for (let n = 1; n < 3; n++) {
      fresh(FIRST);
      await list().open(access(FIRST));
      const at = killed();
      onlyTheFirst(n, at.here);
      void list().make(2, group.pubkeys, 'Rent');
      await at.reached;
      list().close();
      await list().open(access(FIRST));
      await list().refresh();
      const marked = list().rows[0].unpublished;
      for (const [who, other] of [['second', SECOND], ['third', THIRD]] as const) {
        const found = (await groupsFor(other)).groups.some((w) => w.p2shAddress === group.address);
        if (!found) lost.push(`killed after ${n} notes: ${who} never finds it, maker warned: ${marked}`);
      }
    }
    expect(lost).toEqual([]);
  });
});
