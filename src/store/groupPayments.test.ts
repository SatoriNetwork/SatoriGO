// One shared wallet's payments on Evrmore (store/groupPayments.ts) over the real engine, with stand-ins for the
// Electrum server, the relay behind fetch, Magic's records and the wallet's own broadcast. The keys are made here.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const wallet = vi.hoisted(() => ({
  access: null as null | (() => Promise<unknown>),
  client: null as null | { request(method: string, params: unknown[]): Promise<unknown> },
  held: null as string | null,
}));
const magic = vi.hoisted(() => ({ values: {} as Record<string, string>, unreadable: [] as string[], fail: false }));

vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativeMagicRecords: {
    read: async () => {
      if (magic.fail) throw new Error('the phone did not answer');
      return { values: magic.values, unreadable: magic.unreadable };
    },
  },
}));

vi.mock('../services/chain/liveWallet', async () => (await import('../test/fakeGroupPayments')).fakeLiveWallet(wallet));

import { hexToBytes } from '@noble/hashes/utils';
import { EVRMORE_MAINNET, EVRMORE_TESTNET, type ChainNetwork } from '../services/chain/chainParams';
import { pubkeyToP2pkhAddress, scriptToElectrumScripthash } from '../services/chain/keys';
import {
  finalTransaction,
  makeGroup,
  proposeSpend,
  reviewProposal,
  signProposal,
  type Group,
  type ProposalRecord,
  type Review,
  type SpendRequest,
} from '../services/chain/multisig';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { p2shOutputScript, readP2shUtxos, txFromHex, verifyP2shSignature } from '../services/chain/p2sh';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { fakeKeys, recordOfSixteen, type FakeKey } from '../test/fakeGroups';
import { fakeProposalRelay, fakeSpendingChain, type FakeProposalRelay, type FakeSpendingChain } from '../test/fakeGroupPayments';
import { RELAY_PAYMENTS_READ, useGroupPayments, type GroupRef } from './groupPayments';
import { liveService } from './liveStore';

const NET = EVRMORE_MAINNET;
const EVR = 100_000_000n;
const A = fakeKeys('payments alice', 2);
const B = fakeKeys('payments bob', 2);
const C = fakeKeys('payments carol', 2);
const X = fakeKeys('payments stranger', 16);
const group = makeGroup(2, [A[0].hex, B[0].hex, C[0].hex], NET);
const other = makeGroup(2, [A[0].hex, B[0].hex, X[0].hex], NET);
const payee = pubkeyToP2pkhAddress(X[1].publicKey, NET);
const ref: GroupRef = { group, neverPayInto: [] };
const state = () => useGroupPayments.getState();
const only = () => {
  expect(state().payments).toHaveLength(1);
  return state().payments[0];
};
const row = (id: string) => state().payments.find((p) => p.id === id)!;
let chain: FakeSpendingChain;
let relay: FakeProposalRelay;
let storage: MemoryStorageAdapter;
let net: ChainNetwork;

function as(keys: FakeKey[]) {
  wallet.access = async () => ({ client: chain.client, net, keys });
  wallet.client = chain.client;
}
const arm = () => {
  liveService().allowBroadcast = true;
};
const keptKey = (keys: FakeKey[], of: Group = group) => `groupPayments:evrmore-mainnet:${keys[0].hex}:${of.address}`;
const kept = async (keys: FakeKey[] = A, of: Group = group) =>
  (await getStorage().get<{ record: ProposalRecord; no?: string[]; sent?: { txid: string; unsure: boolean; at: number } }[]>(keptKey(keys, of))) ?? [];

/** What a member's phone makes: a payment from `of`, signed by `signers`. */
async function proposal(signers: FakeKey[] = [], over: Partial<SpendRequest> = {}, of: Group = group): Promise<Review> {
  const coins = await readP2shUtxos(chain.client, of.script, NET);
  const record = proposeSpend({
    group: of,
    coins,
    to: payee,
    amount: EVR,
    satPerByte: 1100n,
    proposerPubkey: B[0].hex,
    createdAt: new Date('2026-05-06T07:08:09Z'),
    net: NET,
    ...over,
  });
  let review = reviewProposal(of, record, new Map(coins.map((c) => [c.txid, chain.raws.get(c.txid)!])), NET);
  for (const s of signers) review = signProposal(review, review.record, s.privateKey);
  chain.calls.length = 0;
  return review;
}
const good = (record: ProposalRecord, by: FakeKey, input = 0) =>
  verifyP2shSignature(txFromHex(record.partialTxHex), input, group.script, hexToBytes(record.signatures[input][by.hex] ?? ''), by.publicKey);
/** The transaction as these members alone would send it. */
function sentBy(p: Review, signers: FakeKey[]) {
  const bare = { ...p.record, signatures: p.record.signatures.map(() => ({})) };
  let review: Review = { ...p, record: bare, signers: [], enough: false };
  for (const s of signers) review = signProposal(review, bare, s.privateKey);
  return finalTransaction(review);
}
const broadcasts = () => chain.calls.filter((c) => c.method === ELECTRUM_METHODS.txBroadcast);
const deletes = () => relay.calls.filter((c) => c.method === 'DELETE');
/** Close the app and open it again: what the phone kept is all that is left. */
async function restart(keys: FakeKey[] = A, to: GroupRef = ref) {
  state().close();
  as(keys);
  await state().open(to);
}

beforeEach(() => {
  storage = new MemoryStorageAdapter();
  setStorageForTests(storage);
  chain = fakeSpendingChain();
  relay = fakeProposalRelay();
  net = NET;
  vi.stubGlobal('fetch', relay.fetch);
  Object.assign(magic, { values: {}, unreadable: [], fail: false });
  chain.pay(group.script, 5n * EVR);
  liveService().allowBroadcast = false;
  wallet.held = null;
  as(A);
});

afterEach(() => {
  state().close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('what is shown is what the engine read (rule 1)', () => {
  it('reads amounts and fee from the payment itself and the coins it spends, read from the chain', async () => {
    const p = await proposal([B[0]]);
    relay.post({ ...p.record, threshold: 1, amount: '999', fee: 0, to: 'someone else' } as ProposalRecord);
    await state().open(ref);
    const shown = only();
    expect(shown.review!.outputs[0]).toEqual({ address: payee, valueSats: EVR, change: false });
    expect(shown.review!.feeSats).toBe(5n * EVR - EVR - shown.review!.outputs[1].valueSats);
    expect(shown.review!.feeSats).toBe(p.feeSats);
    expect(shown.review!.signers).toEqual([B[0].hex]);
    expect(shown).toMatchObject({ onRelay: true, onPhone: false, inMagic: false, state: 'waiting', unreadable: null });
    expect(chain.calls.some((c) => c.method === ELECTRUM_METHODS.txGet && c.params[0] === p.inputs[0].txid)).toBe(true);
    expect(state().holds).toEqual({ coin: 5n * EVR, assets: {}, leftOut: [] });
  });

  it('lists one the engine refuses with the reason, with no amount, never to be signed or sent', async () => {
    const p = await proposal([B[0], C[0]]);
    const elsewhere = await proposal([], { amount: 2n * EVR });
    // Another body under the id; coins that are not this shared wallet's; a record that is nothing.
    relay.post({ ...p.record, partialTxHex: elsewhere.record.partialTxHex });
    chain.pay(other.script, 3n * EVR);
    const foreign = await proposal([], {}, other);
    relay.post({ ...foreign.record, p2shAddress: group.address, participantPubkeys: group.pubkeys });
    await state().open(ref);
    expect(state().payments.map((x) => [x.review, x.unreadable])).toEqual([
      [null, 'id-mismatch'],
      [null, 'input-verify-failed'],
    ]);
    expect(state().draft(p.record.id)).toBeNull();
    arm();
    expect(await state().send(p.record.id)).toMatchObject({ ok: false });
    expect(broadcasts()).toEqual([]);
    expect(await kept()).toEqual([]);
  });

  it('looks up no more of a payment once one coin it spends is not this shared wallet own', async () => {
    for (let i = 0; i < 6; i++) chain.pay(other.script, EVR);
    const foreign = await proposal([], { amount: 5n * EVR + EVR / 2n }, other);
    const theirs = new Set(txFromHex(foreign.record.partialTxHex).inputs.map((input) => input.txid));
    expect(theirs.size).toBe(6);
    relay.post({ ...foreign.record, p2shAddress: group.address, participantPubkeys: group.pubkeys });
    await state().open(ref);
    expect(only()).toMatchObject({ review: null, unreadable: 'input-verify-failed' });
    expect(chain.calls.filter((c) => c.method === ELECTRUM_METHODS.txGet && theirs.has(c.params[0] as string))).toHaveLength(1);
  });

  it('says the chain could not be read, never that a payment cannot be, when a lookup fails', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    chain.before = (method) => {
      if (method === ELECTRUM_METHODS.txGet) throw new Error('request timeout');
    };
    await state().open(ref);
    expect(state().problem).toMatch(/could not be read/);
    expect(state().payments).toEqual([]);
    chain.before = () => undefined;
    await state().refresh();
    expect(only()).toMatchObject({ unreadable: null });
  });

  it('says so too when the lookup that fails is of a coin already spent, which only a payment still names', async () => {
    const one = await proposal([B[0], C[0]]);
    const two = await proposal([B[0], C[0]], { amount: 2n * EVR });
    relay.post(one.record);
    relay.post(two.record);
    await state().open(ref);
    arm();
    expect(await state().send(two.record.id)).toMatchObject({ ok: true });
    // The coin both spent is gone: no list of coins names its transaction now, the two payments alone do.
    const [spent] = txFromHex(one.record.partialTxHex).inputs;
    const asked: string[] = [];
    chain.before = (method, params) => {
      if (method !== ELECTRUM_METHODS.txGet) return;
      asked.push(params[0] as string);
      if (params[0] === spent.txid) throw new Error('request timeout');
    };
    await restart();
    expect(asked).toContain(spent.txid);
    expect(asked.filter((txid) => txid !== spent.txid)).not.toEqual([]);
    expect(state().problem).toMatch(/could not be read/);
    expect(state().payments).toEqual([]);
    chain.before = () => undefined;
    await state().refresh();
    expect(state().problem).toBeNull();
    expect(state().payments).toHaveLength(2);
    expect(row(one.record.id)).toMatchObject({ unreadable: null, state: 'dead' });
    expect(row(two.record.id)).toMatchObject({ unreadable: null, state: 'sent' });
  });

  it('lists none of what Magic kept for another shared wallet, which is listed under its own', async () => {
    chain.pay(other.script, 3n * EVR);
    const theirs = await proposal([B[0]], {}, other);
    magic.values = { 'multisigTransactions:evrmore_mainnet': JSON.stringify({ [theirs.record.id]: theirs.record }) };
    relay.fault = 'down';
    await state().open(ref);
    expect(state().payments).toEqual([]);
    await restart(A, { group: other, neverPayInto: [] });
    expect(only()).toMatchObject({ id: theirs.record.id, inMagic: true, unreadable: null });
  });

  it('reads what Magic kept as waiting, and what the phone keeps, the same way', async () => {
    const p = await proposal([B[0]]);
    const ended = await proposal([B[0]], { amount: 2n * EVR });
    const dismissed = await proposal([B[0]], { amount: 3n * EVR });
    const asMagic: Partial<ProposalRecord> = { ...p.record };
    delete asMagic.participantPubkeys;
    magic.values = {
      'multisigTransactions:evrmore_mainnet': JSON.stringify({
        [p.record.id]: { ...asMagic, signatures: [{ [B[0].hex.toUpperCase()]: p.record.signatures[0][B[0].hex] }] },
        [ended.record.id]: { ...ended.record, terminalAt: '2026-05-07T00:00:00.000' },
        [dismissed.record.id]: { ...dismissed.record, dismissed: true },
        broken: { id: 7 },
      }),
    };
    await storage.set(keptKey(A), [{ record: { ...p.record, signatures: [{}] } }, { record: { ...ended.record, partialTxHex: p.record.partialTxHex } }]);
    relay.fault = 'down';
    await state().open(ref);
    expect(state().payments.map((x) => [x.id, x.unreadable, x.inMagic, x.onPhone])).toEqual([
      [p.record.id, null, true, true],
      [ended.record.id, 'id-mismatch', false, true],
    ]);
    expect(row(p.record.id).review!.signers).toEqual([B[0].hex]);
    expect(state().magicUnread).toBe(1);
    magic.fail = true;
    await state().refresh();
    expect(state().magicFailed).toBe(true);
  });
});

describe('what is signed is what was shown (rule 2)', () => {
  it('signs the reviewed bytes with this wallet own member key', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    const draft = state().draft(p.record.id)!;
    expect(draft).toMatchObject({ member: A[0].hex, wallet: A[0].hex, chainId: 'evrmore-mainnet' });
    expect(draft.review.record.partialTxHex).toBe(p.record.partialTxHex);
    arm();
    expect(await state().sign(draft)).toEqual({ ok: true, id: p.record.id, note: null });
    const [mine] = await kept();
    expect(mine.record.partialTxHex).toBe(p.record.partialTxHex);
    expect(good(mine.record, A[0])).toBe(true);
    expect(good(relay.held.get(p.record.id)! as ProposalRecord, A[0])).toBe(true);
    expect(only()).toMatchObject({ signer: null, shared: true, onPhone: true });
    expect(only().review).toMatchObject({ signers: [A[0].hex, B[0].hex].sort((a, b) => group.pubkeys.indexOf(a) - group.pubkeys.indexOf(b)), enough: true });
  });

  it('refuses unless armed, and disarms after', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    const draft = state().draft(p.record.id)!;
    expect(await state().sign(draft)).toMatchObject({ ok: false });
    expect(await kept()).toEqual([]);
    expect(relay.posts()).toEqual([]);
    arm();
    await state().sign(draft);
    expect(liveService().allowBroadcast).toBe(false);
    expect(await state().sign(draft)).toMatchObject({ ok: false });
  });

  it('a record that changed since says so and signs nothing', async () => {
    const p = await proposal([B[0]]);
    const elsewhere = await proposal([], { amount: 4n * EVR });
    relay.post(p.record);
    await state().open(ref);
    const draft = state().draft(p.record.id)!;
    relay.held.get(p.record.id)!.partialTxHex = elsewhere.record.partialTxHex;
    await state().refresh();
    arm();
    expect(await state().sign(draft)).toMatchObject({ ok: false, changed: true });
    expect(await kept()).toEqual([]);
    expect(relay.posts()).toEqual([]);
    expect(liveService().allowBroadcast).toBe(false);
  });

  it('signs nothing for another wallet, chain or shared wallet than the one it was reviewed on', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    const draft = state().draft(p.record.id)!;
    const refusedAs = async (change: () => unknown) => {
      await change();
      arm();
      expect(await state().sign(draft)).toMatchObject({ ok: false, changed: true });
      as(A);
      net = NET;
    };
    // Another wallet that holds the same member key further down; another chain; another shared wallet open.
    await refusedAs(() => as([C[1], A[0]]));
    await refusedAs(() => (net = EVRMORE_TESTNET));
    await refusedAs(() => as(C));
    await refusedAs(async () => {
      chain.pay(other.script, EVR);
      await state().open({ group: other, neverPayInto: [] });
    });
    for (const keys of [A, C, [C[1], A[0]]]) for (const of of [group, other]) expect(await kept(keys, of)).toEqual([]);
    expect(relay.posts()).toEqual([]);
  });

  it('signs nothing for a payment that is no longer waiting, though it was drawn while it was', async () => {
    const one = await proposal([B[0]]);
    const two = await proposal([B[0], C[0]], { amount: 2n * EVR });
    relay.post(one.record);
    relay.post(two.record);
    await state().open(ref);
    const draft = state().draft(one.record.id)!;
    chain.accept(finalTransaction(two).rawHex);
    await state().refresh();
    expect(row(one.record.id)).toMatchObject({ state: 'dead' });
    arm();
    expect(await state().sign(draft)).toEqual({ ok: false, message: expect.stringMatching(/Something changed/), changed: true });
    expect(await kept()).toEqual([]);
  });

  it('gives a wallet that is no member nothing to sign', async () => {
    const p = await proposal([B[0]]);
    relay.post({ ...p.record, participantPubkeys: [...group.pubkeys, X[0].hex] });
    as([X[0]]);
    await state().open(ref);
    expect(only()).toMatchObject({ signer: null });
    expect(state().draft(p.record.id)).toBeNull();
    arm();
    expect(await state().sign({ review: only().review!, member: X[0].hex, wallet: X[0].hex, chainId: 'evrmore-mainnet' })).toMatchObject({ ok: false });
    expect(await kept([X[0]])).toEqual([]);
  });
});

describe('a signature and the relay (rule 3)', () => {
  it('has the signature on the phone before the relay is told', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    const draft = state().draft(p.record.id)!;
    const onPhoneThen: boolean[] = [];
    relay.onCall = async (call) => {
      if (call.method === 'POST' && call.path === '/multisig/transaction') onPhoneThen.push((await kept()).some((k) => good(k.record, A[0])));
    };
    arm();
    await state().sign(draft);
    expect(onPhoneThen).toEqual([true]);
  });

  it('takes the proposal off and gives it whole when a junk signature was posted first under our key', async () => {
    const p = await proposal([B[0]]);
    relay.post({ ...p.record, signatures: [{ ...p.record.signatures[0], [A[0].hex]: '3006020101020101' + '01' }] });
    await state().open(ref);
    expect(only().review!.signers).toEqual([B[0].hex]);
    arm();
    expect(await state().sign(state().draft(p.record.id)!)).toEqual({ ok: true, id: p.record.id, note: null });
    const there = relay.held.get(p.record.id)! as ProposalRecord;
    expect(good(there, A[0])).toBe(true);
    expect(good(there, B[0])).toBe(true);
    expect(deletes()).toHaveLength(1);
    expect(only()).toMatchObject({ shared: true });
  });

  it('says it did not land when the relay still does not show it', async () => {
    const p = await proposal([B[0]]);
    const junk = { ...p.record, signatures: [{ [A[0].hex]: '3006020101020101' + '01' }] };
    relay.post(junk);
    // Someone posts the junk again each time the proposal is taken off.
    relay.onCall = (call) => {
      if (call.method === 'POST' && call.path === '/multisig/transaction' && !relay.held.has(p.record.id)) relay.post(junk);
    };
    await state().open(ref);
    arm();
    const done = await state().sign(state().draft(p.record.id)!);
    expect(done).toMatchObject({ ok: true, note: expect.stringMatching(/did not keep your signature/) });
    expect(only()).toMatchObject({ shared: false, onPhone: true });
    expect(good((await kept())[0].record, A[0])).toBe(true);
  });

  it.each([
    ['down' as const, /could not be reached/, 'unreachable'],
    [400, /did not take it/, 'refused'],
  ])('keeps it when the relay is %s, never tells it as shared, and gives it again at the next open', async (fault, words, kind) => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    const draft = state().draft(p.record.id)!;
    relay.fault = fault;
    arm();
    expect(await state().sign(draft)).toMatchObject({ ok: true, note: expect.stringMatching(words) });
    expect(only()).toMatchObject({ shared: false, onPhone: true });
    expect(only().review!.signers).toContain(A[0].hex);
    await restart();
    expect(state().relay).toBe(kind);
    expect(only()).toMatchObject({ shared: false });
    expect(only().review!.signers).toContain(A[0].hex);
    expect(good(relay.held.get(p.record.id)! as ProposalRecord, A[0])).toBe(false);
    relay.fault = null;
    await restart();
    expect(good(relay.held.get(p.record.id)! as ProposalRecord, A[0])).toBe(true);
    expect(only()).toMatchObject({ shared: true });
  });
});

describe('sending (rule 4)', () => {
  /** A payment of B's that A has signed too: enough. */
  async function ready() {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    arm();
    await state().sign(state().draft(p.record.id)!);
    chain.calls.length = 0;
    return p.record.id;
  }

  it('sends the final transaction through the wallet own broadcast once enough have signed, and keeps it', async () => {
    const id = await ready();
    expect(await state().send(id)).toMatchObject({ ok: false, message: 'Confirm first.' });
    expect(broadcasts()).toEqual([]);
    arm();
    expect(await state().send(id)).toEqual({ ok: true, id, note: null });
    expect(liveService().allowBroadcast).toBe(false);
    const { txid } = finalTransaction(only().review!);
    expect(chain.raws.has(txid)).toBe(true);
    expect(only()).toMatchObject({ state: 'sent', txid, signer: null });
    expect((await kept())[0].sent).toMatchObject({ txid, unsure: false });
    arm();
    expect(await state().send(id)).toMatchObject({ ok: false });
    expect(broadcasts()).toHaveLength(1);
    await restart();
    expect(only()).toMatchObject({ state: 'sent', txid });
  });

  it('sends nothing while too few have signed', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    arm();
    expect(await state().send(p.record.id)).toMatchObject({ ok: false, message: expect.stringMatching(/^1 of 2 members/) });
    expect(broadcasts()).toEqual([]);
    expect(liveService().allowBroadcast).toBe(false);
  });

  it('says sent, never failed, when the answer was lost after it left', async () => {
    const id = await ready();
    chain.after = (method) => {
      if (method === ELECTRUM_METHODS.txBroadcast) throw new Error('request timeout');
    };
    arm();
    expect(await state().send(id)).toEqual({ ok: true, id, note: null });
    expect(only()).toMatchObject({ state: 'sent' });
  });

  /** A send no server answers: the bytes never reach the chain. */
  async function unanswered() {
    vi.useFakeTimers();
    const id = await ready();
    const final = finalTransaction(only().review!);
    chain.before = (method) => {
      if (method === ELECTRUM_METHODS.txBroadcast) throw new Error('request timeout');
    };
    arm();
    expect(await state().send(id)).toMatchObject({ ok: true, note: expect.stringMatching(/not known yet whether this was sent/) });
    chain.before = () => undefined;
    return { id, ...final };
  }
  const lookups = (txid: string) => chain.calls.filter((c) => c.method === ELECTRUM_METHODS.txGet && c.params[0] === txid).length;

  it('keeps one the network never answered as maybe sent, looks for it by its txid, and does not offer it again', async () => {
    const { id, txid, rawHex } = await unanswered();
    expect(only()).toMatchObject({ state: 'maybe-sent', txid, signer: null });
    expect((await kept())[0].sent).toMatchObject({ txid, unsure: true });
    arm();
    expect(await state().send(id)).toMatchObject({ ok: false, message: expect.stringMatching(/not known yet/) });
    expect(broadcasts()).toHaveLength(1);
    // Across a restart too: still maybe sent, still not offered, still looked for.
    await restart();
    expect(only()).toMatchObject({ state: 'maybe-sent', txid });
    arm();
    expect(await state().send(id)).toMatchObject({ ok: false });
    expect(broadcasts()).toHaveLength(1);
    chain.calls.length = 0;
    await vi.advanceTimersByTimeAsync(7_000);
    expect(lookups(txid)).toBeGreaterThanOrEqual(2);
    expect(only()).toMatchObject({ state: 'maybe-sent' });
    // It had left after all.
    chain.accept(rawHex);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(only()).toMatchObject({ state: 'sent', txid });
    expect((await kept())[0].sent).toMatchObject({ txid, unsure: false });
  });

  it('leaves one that is maybe sent as it is when a no is said to it', async () => {
    const { id, txid } = await unanswered();
    expect(await state().sayNo(id)).toMatchObject({ ok: true });
    expect((await kept())[0]).toMatchObject({ no: [A[0].hex], sent: { txid, unsure: true } });
    expect(only()).toMatchObject({ state: 'maybe-sent', txid });
    await restart();
    expect(only()).toMatchObject({ state: 'maybe-sent', txid });
  });

  it('lets one the network has no trace of five minutes on wait again, and never because a lookup failed', async () => {
    const { id, txid } = await unanswered();
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(only()).toMatchObject({ state: 'maybe-sent', txid });
    // The server cannot be asked as the five minutes pass: that settles nothing, and the looking stops.
    chain.down = true;
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    chain.down = false;
    chain.calls.length = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lookups(txid)).toBe(0);
    expect(only()).toMatchObject({ state: 'maybe-sent', txid });
    expect((await kept())[0].sent).toMatchObject({ txid, unsure: true });
    // Looked at again on a refresh: the server answers that it knows no such transaction.
    await state().refresh();
    await vi.advanceTimersByTimeAsync(100);
    expect(only()).toMatchObject({ state: 'waiting', txid: null, signer: null });
    expect((await kept())[0].sent).toBeUndefined();
    arm();
    expect(await state().send(id)).toEqual({ ok: true, id, note: null });
    expect(only()).toMatchObject({ state: 'sent', txid });
  });

  it('passes on the wallet own words for a send it holds back, never as not sent', async () => {
    const id = await ready();
    wallet.held = 'Your last transaction on Evrmore was sent. Check Activity before you send another.';
    arm();
    expect(await state().send(id)).toEqual({ ok: false, message: wallet.held });
    expect(only()).toMatchObject({ state: 'waiting' });
    expect((await kept())[0].sent).toBeUndefined();
  });

  it('says in words, never as a code, why nothing was signed, refused or sent', async () => {
    const p = await proposal([B[0], C[0]]);
    relay.post(p.record);
    await state().open(ref);
    const { id } = p.record;
    const draft = state().draft(id)!;
    const sign = () => {
      arm();
      return state().sign(draft);
    };
    const send = () => {
      arm();
      return state().send(id);
    };
    // The wallet locked, or switched to one that is not Evrmore's.
    wallet.access = async () => {
      throw new Error('wallet-locked');
    };
    for (const done of [await state().sayNo(id), await sign(), await send()]) {
      expect(done).toEqual({ ok: false, message: 'Switch to an Evrmore wallet of yours first.' });
    }
    // The phone cannot keep it.
    as(A);
    vi.spyOn(storage, 'set').mockRejectedValue(new Error('storage-quota-exceeded'));
    for (const done of [await state().sayNo(id), await sign()]) {
      expect(done).toEqual({ ok: false, message: expect.stringMatching(/could not be read/) });
    }
    expect(broadcasts()).toEqual([]);
    expect(await kept()).toEqual([]);
  });

  it('tells a payment another member sent first as sent', async () => {
    const id = await ready();
    const theirs = sentBy(only().review!, [B[0], C[0]]);
    expect(theirs.txid).not.toBe(finalTransaction(only().review!).txid);
    chain.accept(theirs.rawHex);
    arm();
    expect(await state().send(id)).toEqual({ ok: true, id, note: null });
    expect(only()).toMatchObject({ state: 'sent', txid: theirs.txid });
  });

  it('tells one the network refuses as not sent, with the reason', async () => {
    const rival = await proposal([B[0], C[0]], { amount: 2n * EVR });
    const id = await ready();
    const { rawHex, txid } = finalTransaction(rival);
    chain.accept(rawHex);
    arm();
    // The server's words for a refusal end with the whole transaction: the person is given the reason alone.
    const refusal = await state().send(id);
    expect(refusal).toEqual({ ok: false, message: 'The network did not take it, so nothing was sent. bad-txns-inputs-missingorspent' });
    expect(JSON.stringify(refusal)).not.toMatch(/[0-9a-f]{16}|code 1/);
    expect(only()).toMatchObject({ state: 'dead', txid });
    expect((await kept())[0].sent).toBeUndefined();
  });
});

describe('sent or dead (rules 5 and 8)', () => {
  it('shows two payments over one coin, and once one is sent the other is dead, nothing deleted', async () => {
    const one = await proposal([B[0], C[0]]);
    const two = await proposal([B[0], C[0]], { amount: 2n * EVR });
    relay.post(one.record);
    relay.post(two.record);
    await state().open(ref);
    expect(state().payments.map((p) => p.state)).toEqual(['waiting', 'waiting']);
    for (const id of [one.record.id, two.record.id]) {
      arm();
      await state().sign(state().draft(id)!);
    }
    arm();
    expect(await state().send(two.record.id)).toMatchObject({ ok: true });
    await state().refresh();
    const sentTxid = row(two.record.id).txid;
    expect(row(two.record.id)).toMatchObject({ state: 'sent', signer: null });
    expect(row(one.record.id)).toMatchObject({ state: 'dead', txid: sentTxid, signer: null });
    expect(row(one.record.id).review!.outputs[0].valueSats).toBe(EVR);
    arm();
    expect(await state().send(one.record.id)).toMatchObject({ ok: false, message: expect.stringMatching(/Another payment used its coins/) });
    expect((await kept()).map((k) => k.record.id)).toEqual([one.record.id, two.record.id]);
    expect(deletes()).toEqual([]);
    chain.mine();
    await restart();
    expect(state().payments.map((p) => p.state)).toEqual(['dead', 'sent']);
  });

  it('knows a payment sent by other members by its own bytes on the chain, whoever signed it', async () => {
    const p = await proposal([B[0], C[0]]);
    // The relay shows it with one signature only; the two who sent it are not the two this phone would take.
    relay.post({ ...p.record, signatures: [{ [B[0].hex]: p.record.signatures[0][B[0].hex] }] });
    await state().open(ref);
    arm();
    await state().sign(state().draft(p.record.id)!);
    const sent = sentBy(p, [B[0], C[0]]);
    chain.accept(sent.rawHex);
    await state().refresh();
    expect(only()).toMatchObject({ state: 'sent', txid: sent.txid });
    expect(finalTransaction(only().review!).txid).not.toBe(sent.txid);
  });

  it('says the chain could not be read when a transaction of the history is not the bytes of its id', async () => {
    const one = await proposal([B[0], C[0]]);
    const all = await proposal([B[0], C[0]], { amount: 'all' });
    relay.post(one.record);
    relay.post(all.record);
    await state().open(ref);
    const [coin] = txFromHex(one.record.partialTxHex).inputs;
    // Sent by the others, all of it: no coin of the shared wallet is in it, so its history alone names it.
    const txid = chain.accept(finalTransaction(all).rawHex);
    chain.raws.set(txid, chain.raws.get(coin.txid)!);
    await state().refresh();
    expect(state().problem).toMatch(/could not be read/);
    expect(state().payments.map((p) => p.state)).toEqual(['waiting', 'waiting']);
  });

  it('says nothing when the chain could not be read', async () => {
    const one = await proposal([B[0], C[0]]);
    const two = await proposal([B[0], C[0]], { amount: 2n * EVR });
    relay.post(one.record);
    relay.post(two.record);
    await state().open(ref);
    chain.accept(finalTransaction(two).rawHex);
    chain.before = (method) => {
      if (method === ELECTRUM_METHODS.getHistory) throw new Error('request timeout');
    };
    await state().refresh();
    expect(state().problem).toMatch(/could not be read/);
    expect(state().payments.map((p) => p.state)).toEqual(['waiting', 'waiting']);
    chain.before = () => undefined;
    await state().refresh();
    expect(state().problem).toBeNull();
    expect(state().payments.map((p) => p.state)).toEqual(['dead', 'sent']);
  });
});

describe('a no and a proposer name are unproved (rule 6)', () => {
  it('shows only a member no, and neither changes what can be signed or sent', async () => {
    const p = await proposal([B[0]]);
    relay.post({ ...p.record, proposerPubkey: X[0].hex, rejectorPubkeys: [X[0].hex, C[0].hex, A[0].hex, B[0].hex] });
    await state().open(ref);
    expect(only()).toMatchObject({ proposer: null, saidNo: group.pubkeys, signer: A[0].hex });
    relay.held.get(p.record.id)!.rejectorPubkeys = [X[0].hex];
    await state().refresh();
    expect(only()).toMatchObject({ saidNo: [] });
    relay.held.get(p.record.id)!.rejectorPubkeys = [X[0].hex, C[0].hex, A[0].hex, B[0].hex];
    await state().refresh();
    arm();
    expect(await state().sign(state().draft(p.record.id)!)).toMatchObject({ ok: true });
    arm();
    expect(await state().send(p.record.id)).toMatchObject({ ok: true });
    expect(only()).toMatchObject({ state: 'sent' });
  });

  it('keeps a no said earlier when the same payment is signed after', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    expect(await state().sayNo(p.record.id)).toMatchObject({ ok: true });
    arm();
    expect(await state().sign(state().draft(p.record.id)!)).toMatchObject({ ok: true });
    expect((await kept())[0].no).toEqual([A[0].hex]);
    // The phone alone says it.
    relay.fault = 'down';
    await restart();
    expect(only().saidNo).toEqual([A[0].hex]);
  });

  it('says no on the phone first and to the relay, again when the relay was down, and can still sign', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    relay.fault = 'down';
    expect(await state().sayNo(p.record.id)).toMatchObject({ ok: true, note: expect.stringMatching(/could not be reached/) });
    expect((await kept())[0].no).toEqual([A[0].hex]);
    expect(only()).toMatchObject({ saidNo: [A[0].hex], shared: false, signer: A[0].hex });
    relay.fault = null;
    await restart();
    expect(relay.held.get(p.record.id)!.rejectorPubkeys).toEqual([A[0].hex]);
    expect(only()).toMatchObject({ saidNo: [A[0].hex], shared: true, signer: A[0].hex });
    expect(state().draft(p.record.id)).not.toBeNull();
  });
});

describe('a new payment (rule 7)', () => {
  it('is read back by the engine, and is on the phone before it is published', async () => {
    await state().open(ref);
    const made = await state().propose({ to: payee, amount: EVR, description: ' rent ' });
    if (!made.ok) throw new Error(made.message);
    expect(made.draft.review.outputs[0]).toEqual({ address: payee, valueSats: EVR, change: false });
    expect(made.draft.review.record).toMatchObject({ proposerPubkey: A[0].hex, description: 'rent' });
    expect(await kept()).toEqual([]);
    expect(relay.posts()).toEqual([]);
    const onPhoneThen: boolean[] = [];
    relay.onCall = async (call) => {
      if (call.method === 'POST' && call.path === '/multisig/transaction') onPhoneThen.push((await kept()).some((k) => k.record.id === made.draft.review.record.id));
    };
    arm();
    expect(await state().sign(made.draft)).toMatchObject({ ok: true, note: null });
    expect(onPhoneThen).toEqual([true]);
    expect(only()).toMatchObject({ proposer: A[0].hex, onPhone: true, onRelay: true, shared: true, signer: null });
    expect(only().review!.signers).toEqual([A[0].hex]);
  });

  it('is kept when the relay is down, and published at the next open', async () => {
    await state().open(ref);
    relay.fault = 'down';
    const made = await state().propose({ to: payee, amount: EVR });
    if (!made.ok) throw new Error(made.message);
    arm();
    expect(await state().sign(made.draft)).toMatchObject({ ok: true, note: expect.stringMatching(/could not be reached/) });
    await restart();
    expect(only()).toMatchObject({ shared: false, onRelay: false });
    relay.fault = null;
    await restart();
    expect(only()).toMatchObject({ shared: true, onRelay: true });
    expect(good(relay.held.get(made.draft.review.record.id)! as ProposalRecord, A[0])).toBe(true);
  });

  it('refuses to pay into a shared wallet of mine that can never pay out', async () => {
    const sixteen = recordOfSixteen([A[0].hex, ...X.slice(0, 15).map((k) => k.hex)]).p2shAddress;
    await state().open({ group, neverPayInto: [sixteen] });
    expect(await state().propose({ to: ` ${sixteen} `, amount: EVR })).toMatchObject({ ok: false, message: expect.stringMatching(/can never pay out/) });
    expect(await state().propose({ to: other.address, amount: EVR })).toMatchObject({ ok: true });
  });

  it('holds an asset amount to the asset own step', async () => {
    chain.pay(group.script, EVR, { WHOLE: 5n * EVR, CENTS: 5n * EVR });
    chain.divisions = { WHOLE: 0, CENTS: 2 };
    await state().open(ref);
    expect(await state().propose({ to: payee, asset: 'WHOLE', amount: (3n * EVR) / 2n })).toMatchObject({ ok: false, message: 'WHOLE moves in whole numbers only.' });
    expect(await state().propose({ to: payee, asset: 'CENTS', amount: 1_500_000n })).toMatchObject({ ok: false, message: 'CENTS has 2 decimal places at most.' });
    const made = await state().propose({ to: payee, asset: 'CENTS', amount: 2_000_000n });
    if (!made.ok) throw new Error(made.message);
    expect(made.draft.review.outputs[0]).toEqual({ address: payee, valueSats: 2_000_000n, assetName: 'CENTS', change: false });
    expect(await state().propose({ to: payee, asset: 'WHOLE', amount: 2n * EVR })).toMatchObject({ ok: true });
    // The step could not be asked: nothing is made.
    delete chain.divisions.WHOLE;
    expect(await state().propose({ to: payee, asset: 'WHOLE', amount: 2n * EVR })).toMatchObject({ ok: false });
    expect(await state().propose({ to: payee, amount: 50n * EVR })).toMatchObject({ ok: false, message: expect.stringMatching(/does not hold enough/) });
  });
});

describe('the relay down, or lying (rule 9)', () => {
  /** A payment this phone signed while the relay was up. */
  async function signed() {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    arm();
    await state().sign(state().draft(p.record.id)!);
    return p;
  }

  it.each([
    ['down' as const, 'unreachable'],
    [500, 'unreachable'],
    [403, 'refused'],
  ])('lists what the phone holds when the relay is %s, and says it could not be asked', async (fault, kind) => {
    const p = await signed();
    relay.fault = fault;
    await restart();
    expect(state().relay).toBe(kind);
    expect(only()).toMatchObject({ id: p.record.id, onPhone: true, onRelay: false, shared: false, state: 'waiting' });
    expect(only().review!.outputs[0].valueSats).toBe(EVR);
    expect(only().review!.signers).toHaveLength(2);
  });

  it('keeps what the phone holds when the relay answers another body, junk or nothing under its id', async () => {
    const p = await signed();
    const before = JSON.stringify(await kept());
    const elsewhere = await proposal([], { amount: 4n * EVR });
    const lie = relay.held.get(p.record.id)!;
    lie.partialTxHex = elsewhere.record.partialTxHex;
    lie.signatures = [{ [A[0].hex]: '00', [B[0].hex]: '00' }];
    // The lie is taken off when this phone gives its own again: what counts is what is drawn from it.
    relay.onCall = (call) => {
      if (call.method !== 'POST' || call.path !== '/multisig/transactions/batch') relay.fault = 'down';
    };
    await restart();
    expect(only()).toMatchObject({ id: p.record.id, unreadable: null, shared: false });
    expect(only().review!.outputs[0].valueSats).toBe(EVR);
    // The same bytes with other words beside them: what the phone kept is what is shown.
    relay.onCall = () => undefined;
    relay.fault = null;
    relay.held.set(p.record.id, { ...p.record, description: 'not what was agreed', proposerPubkey: C[0].hex });
    relay.onCall = (call) => {
      if (call.method !== 'POST' || call.path !== '/multisig/transactions/batch') relay.fault = 'down';
    };
    await restart();
    expect(only()).toMatchObject({ description: null, proposer: B[0].hex, onRelay: true });
    expect(only().review!.signers).toHaveLength(2);
    expect(JSON.stringify(await kept())).toBe(before);
    relay.onCall = () => undefined;
    relay.fault = null;
    relay.held.clear();
    await restart();
    expect(only().review!.signers).toHaveLength(2);
    expect(only()).toMatchObject({ shared: true });
    expect(good(relay.held.get(p.record.id)! as ProposalRecord, A[0])).toBe(true);
  });

  it('reads no more than a page of what only the relay names, the phone own never among those left out', async () => {
    const p = await signed();
    const junk = Array.from({ length: RELAY_PAYMENTS_READ + 3 }, (_, i) => ({ ...p.record, id: i.toString(16).padStart(64, '0') }));
    relay.held.clear();
    for (const j of junk) relay.post(j);
    relay.post(p.record);
    await restart();
    expect(state().payments).toHaveLength(RELAY_PAYMENTS_READ + 1);
    expect(state().relayLeftOut).toBe(3);
    expect(state().payments[0]).toMatchObject({ id: p.record.id, unreadable: null, shared: true });
    expect(state().payments[1]).toMatchObject({ review: null, unreadable: 'id-mismatch' });
  });

  it('shows nothing it could not read from the chain', async () => {
    await signed();
    chain.down = true;
    await restart();
    expect(state().problem).toMatch(/could not be read/);
    expect(state().payments).toEqual([]);
    expect(state().holds).toBeNull();
  });
});

describe('rows belong to one wallet, chain and shared wallet (rule 10)', () => {
  it('keeps them under all three', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    arm();
    await state().sign(state().draft(p.record.id)!);
    expect(await storage.get(`groupPayments:evrmore-mainnet:${A[0].hex}:${group.address}`)).toHaveLength(1);
    relay.fault = 'down';
    chain.pay(other.script, EVR);
    await restart(A, { group: other, neverPayInto: [] });
    expect(state().payments).toEqual([]);
    await restart(C);
    expect(state().payments).toEqual([]);
    await restart(A);
    expect(only()).toMatchObject({ id: p.record.id });
  });

  /** Requests `held` picks out wait until the returned function is called. */
  function hold(held: (method: string, params: unknown[]) => boolean) {
    let go = () => {};
    const gate = new Promise<void>((resolve) => (go = resolve));
    chain.before = async (method, params) => {
      if (held(method, params)) await gate;
    };
    return go;
  }
  const soon = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('sends nothing once the wallet is another, though the row is still drawn', async () => {
    const p = await proposal([B[0], C[0]]);
    relay.post(p.record);
    await state().open(ref);
    as(B);
    arm();
    expect(await state().send(p.record.id)).toEqual({ ok: false, message: expect.stringMatching(/Something changed/), changed: true });
    expect(broadcasts()).toEqual([]);
  });

  it('keeps no no once the wallet is another, though the row is still drawn', async () => {
    const p = await proposal([C[0]]);
    relay.post(p.record);
    await state().open(ref);
    as(B);
    expect(await state().sayNo(p.record.id)).toEqual({ ok: false, message: expect.stringMatching(/Something changed/), changed: true });
    expect(await kept(B)).toEqual([]);
    expect(await kept(A)).toEqual([]);
  });

  it('puts nothing of one on the screen of another when the chain answers late', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    chain.pay(other.script, EVR);
    const first = scriptToElectrumScripthash(p2shOutputScript(group.script));
    const go = hold((method, params) => method === ELECTRUM_METHODS.listUnspent && params[0] === first);
    const opening = state().open(ref);
    await soon();
    await state().open({ group: other, neverPayInto: [] });
    go();
    await opening;
    expect(state().ref!.group.address).toBe(other.address);
    expect(state().payments).toEqual([]);
    expect(state().holds).toEqual({ coin: EVR, assets: {}, leftOut: [] });
  });

  it('nor when the relay answers a signing late: the signature stays with its own shared wallet', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    chain.pay(other.script, EVR);
    await state().open(ref);
    const draft = state().draft(p.record.id)!;
    let go = () => {};
    relay.onCall = (call) => (call.method === 'POST' && call.path === '/multisig/transaction' ? new Promise<void>((resolve) => (go = resolve)) : undefined);
    arm();
    const signing = state().sign(draft);
    await soon();
    relay.onCall = () => undefined;
    await state().open({ group: other, neverPayInto: [] });
    go();
    expect(await signing).toMatchObject({ ok: true });
    expect(state().ref!.group.address).toBe(other.address);
    expect(state().payments).toEqual([]);
    expect(await kept(A, other)).toEqual([]);
    expect(await kept(A, group)).toHaveLength(1);
  });
});
