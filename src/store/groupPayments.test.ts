// One shared wallet's payments on Evrmore (store/groupPayments.ts) over the real engine, with stand-ins for the
// Electrum server, the relays in memory, Magic's records and the wallet's own broadcast. The keys are made here.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const wallet = vi.hoisted(() => ({
  access: null as null | (() => Promise<unknown>),
  client: null as null | { request(method: string, params: unknown[]): Promise<unknown> },
  held: null as string | null,
  forgot: [] as string[],
}));
const magic = vi.hoisted(() => ({ values: {} as Record<string, string>, unreadable: [] as string[], fail: false }));

vi.mock('../services/nostr/relays', async () => await import('../test/fakeRelays'));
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
import { base58 } from '@scure/base';
import { ipfsBytes, type Issue, type ReissueIssue } from '../services/chain/assetIssue';
import type { IssueRequest } from '../services/chain/assetIssuePlan';
import { EVRMORE_MAINNET, EVRMORE_TESTNET, type ChainNetwork } from '../services/chain/chainParams';
import { pubkeyToP2pkhAddress, scriptToElectrumScripthash } from '../services/chain/keys';
import * as addresses from '../services/chain/keys';
import * as engine from '../services/chain/multisig';
import {
  finalTransaction,
  makeGroup,
  proposeIssue,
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
import { BROUGHT_COPIES } from '../services/magicRecords';
import { fakeKeys, recordOfSixteen, writtenBy, type FakeKey } from '../test/fakeGroups';
import { listingTwice } from '../test/listingTwice';
import { asMember, fakeProposalRelay, fakeSpendingChain, memberProposal, type FakeProposalRelay, type FakeSpendingChain } from '../test/fakeGroupPayments';
import { RELAY_PAYMENTS_READ, useGroupPayments, type GroupRef } from './groupPayments';
import { publishProposal } from '../services/nostr/groupRelay';
import { noLetters, paymentLetters, signatureLetters } from '../services/nostr/groupNotes';
import { KIND } from '../services/nostr/kinds';
import { fakeRelays } from '../test/fakeRelays';
import { liveService } from './liveStore';
import { useGroupList } from './groupList';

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

const as = (keys: FakeKey[]) => asMember(wallet, chain, keys, () => net);
const arm = () => {
  liveService().allowBroadcast = true;
};
const keptKey = (keys: FakeKey[], of: Group = group) => `groupPayments:evrmore-mainnet:${keys[0].hex}:${of.address}`;
const kept = async (keys: FakeKey[] = A, of: Group = group) =>
  (await getStorage().get<{ record: ProposalRecord; no?: string[]; sent?: { txid: string; unsure: boolean; at: number } }[]>(keptKey(keys, of))) ?? [];
/** The payments the phone has rows of its own for. */
const keptIds = async (keys: FakeKey[] = A, of: Group = group) => (await kept(keys, of)).map((k) => k.record.id);

/** What a member's phone makes: a payment from `of`, signed by `signers`. What it asked of the chain is forgotten. */
async function proposal(signers: FakeKey[] = [], over: Partial<SpendRequest> = {}, of: Group = group): Promise<Review> {
  const review = await memberProposal(chain, { group: of, to: payee, proposerPubkey: B[0].hex, ...over }, signers);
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
  wallet.forgot.length = 0;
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
    relay.post({ ...p.record, amount: '999', fee: 0, to: 'someone else' } as ProposalRecord);
    await state().open(ref);
    const shown = only();
    expect(shown.review!.outputs[0]).toEqual({ address: payee, valueSats: EVR, change: false });
    expect(shown.review!.feeSats).toBe(5n * EVR - EVR - shown.review!.outputs[1].valueSats);
    expect(shown.review!.feeSats).toBe(p.feeSats);
    expect(shown.review!.signers).toEqual([B[0].hex]);
    expect(shown).toMatchObject({ shared: true, state: 'waiting', unreadable: null });
    expect(await keptIds()).toEqual([]);
    expect(chain.calls.some((c) => c.method === ELECTRUM_METHODS.txGet && c.params[0] === p.inputs[0].txid)).toBe(true);
    expect(state().holds).toEqual({ coin: 5n * EVR, assets: {}, leftOut: [] });
  });

  it('counts a coin listed twice once in what the shared wallet holds, and a payment of all of it names it once', async () => {
    chain.pay(group.script, 2n * EVR);
    chain.client = listingTwice(chain.client);
    as(A);
    await state().open(ref);
    expect(state().holds?.coin).toBe(7n * EVR);
    const made = await state().propose({ to: payee, amount: 'all' });
    if (!made.ok) throw new Error(made.message);
    const inputs = txFromHex(made.draft.review.record.partialTxHex).inputs.map((input) => `${input.txid}:${input.vout}`);
    expect(inputs).toHaveLength(2);
    expect(new Set(inputs).size).toBe(2);
  });

  it('lists one the engine refuses with the reason, with no amount, never to be signed or sent', async () => {
    const p = await proposal([B[0], C[0]]);
    const elsewhere = await proposal([], { amount: 2n * EVR });
    // Another body under the id, which is no payment at all; coins that are not this shared wallet's.
    relay.post({ ...p.record, partialTxHex: elsewhere.record.partialTxHex });
    chain.pay(other.script, 3n * EVR);
    const foreign = await proposal([], {}, other);
    relay.post({ ...foreign.record, p2shAddress: group.address, participantPubkeys: group.pubkeys });
    await state().open(ref);
    expect(state().payments.map((x) => [x.id, x.review, x.unreadable])).toEqual([[foreign.record.id, null, 'input-verify-failed']]);
    expect(state().draft(foreign.record.id)).toBeNull();
    arm();
    expect(await state().send(foreign.record.id)).toMatchObject({ ok: false });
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
    expect(only()).toMatchObject({ id: theirs.record.id, unreadable: null });
    expect(await keptIds(A, other)).toEqual([]);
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
    expect(state().payments.map((x) => [x.id, x.unreadable])).toEqual([
      [p.record.id, null],
      // Ended in Magic: nothing of its copy there is taken, or the payment would be read by it.
      [ended.record.id, 'id-mismatch'],
    ]);
    expect(await keptIds()).toEqual([p.record.id, ended.record.id]);
    // Only Magic's copy has it.
    expect(row(p.record.id).review!.signers).toEqual([B[0].hex]);
    expect(state().magicUnread).toBe(1);
    magic.fail = true;
    await state().refresh();
    expect(state().magicFailed).toBe(true);
  });

  it('MONEY: signs and sends a payment Magic had waiting, with the signature Magic had gathered', async () => {
    const p = await proposal([B[0]]);
    const theirs = p.record.signatures[0][B[0].hex];
    magic.values = { 'multisigTransactions:evrmore_mainnet': JSON.stringify({ [p.record.id]: p.record }) };
    // Magic told no relay: its copy alone has the payment and the other member's signature.
    await state().open(ref);
    expect(only()).toMatchObject({ signer: A[0].hex, review: { signers: [B[0].hex], enough: false } });
    expect(await keptIds()).toEqual([]);
    arm();
    expect(await state().sign(state().draft(p.record.id)!)).toMatchObject({ ok: true, id: p.record.id });
    // From here on Magic's list is not there to read: what was gathered is kept with this wallet's own.
    magic.values = {};
    await restart();
    const [mine] = await kept();
    expect([good(mine.record, A[0]), good(mine.record, B[0])]).toEqual([true, true]);
    expect(only()).toMatchObject({ state: 'waiting', review: { enough: true } });
    arm();
    expect(await state().send(p.record.id)).toEqual({ ok: true, id: p.record.id, note: null });
    expect(broadcasts()).toHaveLength(1);
    const raw = broadcasts()[0].params[0] as string;
    expect(raw).toContain(theirs);
    expect(raw).toContain(mine.record.signatures[0][A[0].hex]);
    expect(only()).toMatchObject({ state: 'sent', txid: finalTransaction(only().review!).txid });
  });

  it.each([
    ['a list the phone cannot open', { unreadable: ['multisigTransactions:evrmore_mainnet'] }],
    ['a list that is not what the old version writes', { values: { 'multisigTransactions:evrmore_mainnet': '{{' } }],
  ])('counts no payment for %s, and says that not all was read', async (_what, kept) => {
    Object.assign(magic, kept);
    await state().open(ref);
    expect(state()).toMatchObject({ magicUnread: 0, magicFailed: true });
  });

  it('counts the payments it can tell apart beside a list it cannot read', async () => {
    magic.unreadable = ['multisigTransactions:evrmore_mainnet'];
    // A backup restored here brought a list with two records that cannot be read.
    await storage.set(BROUGHT_COPIES, [{ 'multisigTransactions:evrmore_mainnet': JSON.stringify({ one: { id: 1 }, two: { id: 2 } }) }]);
    await state().open(ref);
    expect(state()).toMatchObject({ magicUnread: 2, magicFailed: true });
  });

  it('says nothing here of a list of another chain', async () => {
    magic.unreadable = ['multisigTransactions:ravencoin_mainnet', 'multisigTransactions:evrmore_testnet'];
    await state().open(ref);
    expect(state()).toMatchObject({ magicUnread: 0, magicFailed: false });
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
    expect(good(relay.held().get(p.record.id)! as ProposalRecord, A[0])).toBe(true);
    expect(only()).toMatchObject({ signer: null, shared: true });
    expect(await keptIds()).toEqual([p.record.id]);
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

  it('signs nothing when what was reviewed is not the bytes listed under its id', async () => {
    const p = await proposal([B[0]]);
    const elsewhere = await proposal([], { amount: 4n * EVR });
    relay.post(p.record);
    await state().open(ref);
    const draft = state().draft(p.record.id)!;
    const other = { ...draft, review: { ...draft.review, record: { ...draft.review.record, partialTxHex: elsewhere.record.partialTxHex } } };
    arm();
    expect(await state().sign(other)).toMatchObject({ ok: false, changed: true });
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
    relay.post(p.record);
    await state().open(ref);
    const { review } = only();
    await restart([X[0]]);
    expect(state().payments).toEqual([]);
    expect(state().draft(p.record.id)).toBeNull();
    arm();
    expect(await state().sign({ review: review!, asset: null, member: X[0].hex, wallet: X[0].hex, chainId: 'evrmore-mainnet' })).toMatchObject({ ok: false });
    expect(await kept([X[0]])).toEqual([]);
  });
});

describe('a signature and the relays (rule 3)', () => {
  it('has the signature on the phone before the relay is told', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    const draft = state().draft(p.record.id)!;
    const onPhoneThen: boolean[] = [];
    relay.onCall = async (call) => {
      if ('publish' in call) onPhoneThen.push((await kept()).some((k) => good(k.record, A[0])));
    };
    arm();
    await state().sign(draft);
    expect(onPhoneThen).toEqual([true]);
  });

  it('has a no on the phone before the relay is told', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    const onPhoneThen: (string[] | undefined)[] = [];
    relay.onCall = async (call) => {
      if ('publish' in call) onPhoneThen.push((await kept())[0]?.no);
    };
    await state().sayNo(p.record.id);
    expect(onPhoneThen).toEqual([[A[0].hex]]);
  });

  it("still shows another member's no after I sign, without asking the relays again", async () => {
    const p = await proposal([B[0]]);
    relay.post({ ...p.record, rejectorPubkeys: [C[0].hex] });
    await state().open(ref);
    expect(only().saidNo).toEqual([C[0].hex]);
    arm();
    await state().sign(state().draft(p.record.id)!);
    expect(only().saidNo).toEqual([C[0].hex]);
    expect(relay.calls.filter((c) => 'read' in c)).toHaveLength(1);
  });

  it("gives mine to the others, and another member's that the relays lost is not mine to give", async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    arm();
    expect(await state().sign(state().draft(p.record.id)!)).toEqual({ ok: true, id: p.record.id, note: null });
    expect(good(relay.held().get(p.record.id)! as ProposalRecord, A[0])).toBe(true);
    expect(only()).toMatchObject({ shared: true });

    relay.lose(KIND.SHARED_SIGNATURE, B[0].hex);
    await restart();
    expect(only()).toMatchObject({ shared: true });
    expect(only().review!.signers).toHaveLength(2);
    expect(relay.posts()).toHaveLength(1);
    expect(good(relay.held().get(p.record.id)! as ProposalRecord, B[0])).toBe(false);
  });

  it('two phones that sign at the same moment both stand, on both, and it can be sent', async () => {
    const p = await proposal([]);
    relay.post(p.record);
    await state().open(ref);
    const draft = state().draft(p.record.id)!;
    // Bob's phone, telling what it signed while this one signs.
    const theirs = signProposal(draft.review, draft.review.record, B[0].privateKey).record;
    arm();
    await Promise.all([state().sign(draft), publishProposal(theirs, B, [])]);
    await state().refresh();
    expect(only().review!.signers).toHaveLength(2);

    setStorageForTests(new MemoryStorageAdapter());
    await restart(B);
    expect(only().review!.signers).toHaveLength(2);
    arm();
    expect(await state().send(p.record.id)).toMatchObject({ ok: true });
  });

  it.each([
    ['down' as const, /could not be sent to the others/, 'unreachable'],
    ['refusing' as const, /turned down on the way to the others/, 'ok'],
  ])('keeps it when the relays are %s, never tells it as shared, and gives it again at the next open', async (fault, words, kind) => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    const draft = state().draft(p.record.id)!;
    relay.fault = fault;
    arm();
    expect(await state().sign(draft)).toMatchObject({ ok: true, note: expect.stringMatching(words) });
    expect(only()).toMatchObject({ shared: false });
    expect(await keptIds()).toEqual([p.record.id]);
    expect(only().review!.signers).toContain(A[0].hex);
    await restart();
    expect(state().relay).toBe(kind);
    expect(only()).toMatchObject({ shared: false });
    expect(only().review!.signers).toContain(A[0].hex);
    expect(good(relay.held().get(p.record.id)! as ProposalRecord, A[0])).toBe(false);
    relay.fault = null;
    await restart();
    expect(good(relay.held().get(p.record.id)! as ProposalRecord, A[0])).toBe(true);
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
    expect(await state().send(p.record.id)).toMatchObject({ ok: false, message: expect.stringMatching(/^Needs 2 signatures, has 1\. /) });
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

  /** A server reads its mempool only every few seconds: the next list of coins it is asked for is the one of now,
   *  whatever has been spent meanwhile. */
  async function lagsOnce() {
    const request = chain.client.request.bind(chain.client);
    const at = scriptToElectrumScripthash(p2shOutputScript(group.script));
    let old: unknown = await request(ELECTRUM_METHODS.listUnspent, [at]);
    chain.client.request = (async (method: string, params: unknown[] = []) => {
      if (!old || method !== ELECTRUM_METHODS.listUnspent || params[0] !== at) return request(method, params);
      const was = old;
      old = null;
      return was;
    }) as never;
  }
  /** What goes back to the shared wallet: all it holds once the payment has left. */
  const changeOf = () => only().review!.outputs.find((o) => o.change)!.valueSats;

  it('reads again what it holds after a payment left, and ends right where the server was behind at first', async () => {
    vi.useFakeTimers();
    const id = await ready();
    const left = changeOf();
    await lagsOnce();
    arm();
    expect(await state().send(id)).toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state().holds?.coin).toBe(5n * EVR);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(state().holds?.coin).toBe(left);
  });

  it('does the same once one that was maybe sent is found', async () => {
    const { rawHex } = await unanswered();
    const left = changeOf();
    await lagsOnce();
    chain.accept(rawHex);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(only()).toMatchObject({ state: 'sent' });
    expect(state().holds?.coin).toBe(left);
  });

  it('reads no more for a page that was closed after a send', async () => {
    vi.useFakeTimers();
    const id = await ready();
    arm();
    await state().send(id);
    await vi.advanceTimersByTimeAsync(1_000);
    state().close();
    chain.calls.length = 0;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(chain.calls).toEqual([]);
  });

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
    expect(refusal).toEqual({ ok: false, message: 'The network did not take it, so nothing was sent. The reason it gave: bad-txns-inputs-missingorspent' });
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
    expect(await state().send(one.record.id)).toMatchObject({ ok: false, message: expect.stringMatching(/Another one used its coins/) });
    expect((await kept()).map((k) => k.record.id)).toEqual([one.record.id, two.record.id]);
    chain.mine();
    await restart();
    expect(state().payments.map((p) => p.state)).toEqual(['dead', 'sent']);
  });

  it('tells the relays neither a sent payment nor a dead one again, though they show neither', async () => {
    const one = await proposal([B[0]]);
    const two = await proposal([B[0]], { amount: 2n * EVR });
    relay.post(one.record);
    relay.post(two.record);
    await state().open(ref);
    for (const id of [one.record.id, two.record.id]) {
      arm();
      await state().sign(state().draft(id)!);
    }
    arm();
    expect(await state().send(two.record.id)).toMatchObject({ ok: true });
    relay.clear();
    relay.calls.length = 0;
    await restart();
    expect(row(one.record.id)).toMatchObject({ state: 'dead', shared: false });
    expect(row(two.record.id)).toMatchObject({ state: 'sent', shared: false });
    expect(await keptIds()).toEqual([one.record.id, two.record.id]);
    expect(relay.posts()).toEqual([]);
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
    expect(only()).toMatchObject({ saidNo: group.pubkeys, signer: A[0].hex });
    for (const member of [C[0], A[0], B[0]]) relay.lose(KIND.SHARED_NO, member.hex);
    await state().refresh();
    expect(only()).toMatchObject({ saidNo: [] });
    relay.post({ ...p.record, rejectorPubkeys: [C[0].hex, A[0].hex, B[0].hex] });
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
    expect(await state().sayNo(p.record.id)).toMatchObject({ ok: true, note: expect.stringMatching(/could not be sent to the others/) });
    expect((await kept())[0].no).toEqual([A[0].hex]);
    expect(only()).toMatchObject({ saidNo: [A[0].hex], shared: false, signer: A[0].hex });
    relay.fault = null;
    await restart();
    expect(relay.held().get(p.record.id)!.rejectorPubkeys).toEqual([A[0].hex]);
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
      if ('publish' in call) onPhoneThen.push((await kept()).some((k) => k.record.id === made.draft.review.record.id));
    };
    arm();
    expect(await state().sign(made.draft)).toMatchObject({ ok: true, note: null });
    expect(onPhoneThen).toEqual([true]);
    expect(only()).toMatchObject({ shared: true, signer: null });
    expect(await keptIds()).toEqual([made.draft.review.record.id]);
    expect((await kept())[0].record.proposerPubkey).toBe(A[0].hex);
    expect(relay.held().get(made.draft.review.record.id)!.proposerPubkey).toBe(A[0].hex);
    expect(only().review!.signers).toEqual([A[0].hex]);
  });

  it('is kept when the relay is down, and published at the next open', async () => {
    await state().open(ref);
    relay.fault = 'down';
    const made = await state().propose({ to: payee, amount: EVR });
    if (!made.ok) throw new Error(made.message);
    arm();
    expect(await state().sign(made.draft)).toMatchObject({ ok: true, note: expect.stringMatching(/could not be sent to the others/) });
    await restart();
    expect(only()).toMatchObject({ shared: false });
    expect(relay.held().size).toBe(0);
    relay.fault = null;
    await restart();
    expect(only()).toMatchObject({ shared: true });
    expect(good(relay.held().get(made.draft.review.record.id)! as ProposalRecord, A[0])).toBe(true);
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

  it('makes no payment of an asset where the server does not say its decimal places', async () => {
    chain.pay(group.script, EVR, { CENTS: 5n * EVR });
    chain.divisions = { CENTS: 2 };
    await state().open(ref);
    // A whole amount: any step taken for the asset would let it through.
    const ask = () => state().propose({ to: payee, asset: 'CENTS', amount: 2n * EVR });
    const unread = { ok: false, message: expect.stringMatching(/could not be read/) };
    const rest = { sats_in_circulation: 1, reissuable: 0, has_ipfs: 0 };
    for (const answer of [{}, null, [], { ...rest, divisions: 9 }, { ...rest, divisions: '2' }]) {
      chain.assets.CENTS = answer;
      expect(await ask(), JSON.stringify(answer)).toEqual(unread);
    }
    delete chain.assets.CENTS;
    chain.before = (method) => {
      if (method === ELECTRUM_METHODS.assetGetMeta) throw new Error('request timeout');
    };
    expect(await ask(), 'no answer').toEqual(unread);
    expect(await kept()).toEqual([]);
    expect(relay.posts()).toEqual([]);
    chain.before = () => undefined;
    expect(await ask()).toMatchObject({ ok: true });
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
  ])('lists what the phone holds when the relays are %s, and says it could not be asked', async (fault, kind) => {
    const p = await signed();
    relay.fault = fault;
    await restart();
    expect(state().relay).toBe(kind);
    expect(only()).toMatchObject({ id: p.record.id, shared: false, state: 'waiting' });
    expect(await keptIds()).toEqual([p.record.id]);
    expect(only().review!.outputs[0].valueSats).toBe(EVR);
    expect(only().review!.signers).toHaveLength(2);
  });

  it("keeps what the phone holds when another member tells it in other words, or the relays lose it", async () => {
    const p = await signed();
    const before = JSON.stringify(await kept());
    relay.post({ ...p.record, description: 'not what was agreed', proposerPubkey: C[0].hex });
    await restart();
    expect(only()).toMatchObject({ description: null, shared: true });
    expect((await kept())[0].record.proposerPubkey).toBe(B[0].hex);
    expect(only().review!.signers).toHaveLength(2);
    expect(JSON.stringify(await kept())).toBe(before);

    relay.clear();
    await restart();
    expect(only().review!.signers).toHaveLength(2);
    expect(only()).toMatchObject({ shared: true });
    expect(good(relay.held().get(p.record.id)! as ProposalRecord, A[0])).toBe(true);
  });

  const unspentNow = () => readP2shUtxos(chain.client, group.script, NET);
  /** A second coin beside the one there is: what is over the first can be made to never happen, and not the other. */
  async function twoCoins() {
    const [first] = await unspentNow();
    chain.pay(group.script, 3n * EVR);
    const both = await unspentNow();
    return { first, second: both.filter((c) => c.txid !== first.txid), both };
  }
  /** Another transaction takes `coin`: every payment over it can no longer happen. */
  async function spend(coins: Awaited<ReturnType<typeof unspentNow>>) {
    chain.accept(finalTransaction(await proposal([B[0], C[0]], { coins, amount: EVR / 2n })).rawHex);
  }
  const at = (second: number) => new Date(Date.parse('2026-05-07T00:00:00Z') + second * 1000);

  it('reads no more than a page of what only the relay names and can no longer happen, the phone own never among those left out', async () => {
    const p = await signed();
    const { second } = await twoCoins();
    const more: ProposalRecord[] = [];
    for (let i = 0; i < RELAY_PAYMENTS_READ + 3; i++) more.push((await proposal([], { coins: second, amount: EVR + BigInt(i + 1) })).record);
    await spend(second);
    relay.clear();
    for (const record of more) relay.post(record);
    relay.post(p.record);
    await restart();
    expect(state().payments).toHaveLength(RELAY_PAYMENTS_READ + 1);
    expect(state().relayLeftOut).toBe(3);
    expect(state().payments[0]).toMatchObject({ id: p.record.id, unreadable: null, shared: true });
  }, 30_000);

  // The three oldest spend both coins, one of them still unspent: one spent coin is enough for never.
  it('of what can no longer happen, reads the newest only the relays name, and lists them oldest first', async () => {
    const { first, both } = await twoCoins();
    const made: ProposalRecord[] = [];
    for (let i = 0; i < RELAY_PAYMENTS_READ + 3; i++) {
      const over = i < 3 ? { coins: both, amount: 6n * EVR + BigInt(i) } : { coins: [first], amount: EVR + BigInt(i) };
      made.push((await proposal([], { ...over, createdAt: at(i) })).record);
    }
    await spend([first]);
    for (const record of [...made].reverse()) relay.post(record);
    await state().open(ref);
    expect(state().payments.map((p) => p.id)).toEqual(made.slice(3).map((r) => r.id));
    expect(state().relayLeftOut).toBe(3);
  }, 30_000);

  it('a payment whose coins are all unspent is read however old it is', async () => {
    const { first, second } = await twoCoins();
    const old = (await proposal([B[0]], { coins: second, createdAt: at(0) })).record;
    relay.post(old);
    for (let i = 1; i <= RELAY_PAYMENTS_READ; i++) relay.post((await proposal([], { coins: [first], createdAt: at(i), amount: EVR + BigInt(i) })).record);
    await spend([first]);
    await state().open(ref);
    expect(row(old.id)).toMatchObject({ state: 'waiting', signer: A[0].hex });
    expect(state().payments).toHaveLength(RELAY_PAYMENTS_READ + 1);
    expect(state().relayLeftOut).toBe(0);
  }, 30_000);

  it('a coin the server lists and this wallet cannot read is not taken for spent: its payment is read, however old', async () => {
    const [first] = await unspentNow();
    // The server names one more output of that transaction, which the transaction does not show to be this one's.
    const request = chain.client.request.bind(chain.client);
    const at_ = scriptToElectrumScripthash(p2shOutputScript(group.script));
    chain.client.request = (async (method: string, params: unknown[] = []) => {
      const answer = await request<object[]>(method, params);
      return method === ELECTRUM_METHODS.listUnspent && params[0] === at_ ? [...answer, { tx_hash: first.txid, tx_pos: 9, height: 1, value: 1 }] : answer;
    }) as never;
    const { group: of } = ref;
    const old = proposeSpend({ group: of, coins: [{ ...first, vout: 9 }], to: payee, amount: EVR, satPerByte: 1100n, proposerPubkey: B[0].hex, createdAt: at(0), net: NET });
    relay.post(old);
    for (let i = 1; i <= RELAY_PAYMENTS_READ + 1; i++) relay.post({ ...(await proposal([], { coins: [first], createdAt: at(i), amount: EVR + BigInt(i) })).record });
    await spend([first]);
    await state().open(ref);
    expect(state().holds!.leftOut).toHaveLength(1);
    expect(row(old.id)).toMatchObject({ review: null, unreadable: 'input-verify-failed' });
    expect(state().relayLeftOut).toBe(1);
  }, 30_000);

  it('says whether the relays gave all they hold', async () => {
    await state().open(ref);
    expect(state().relay).toBe('ok');
    fakeRelays.silent = true;
    await restart();
    expect(state().relay).toBe('partial');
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

describe('what is told again after a read that is not whole', () => {
  /** Every note this phone has given to be written. */
  const written = () => relay.calls.flatMap((call) => ('publish' in call ? call.publish : [])).length;
  const minute = (n: number) => vi.setSystemTime(Date.parse('2026-05-07T00:00:00Z') + n * 60_000);

  it('a signature the relays never got is given though every read is cut short, and once: it is then the newest', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    minute(0);
    const mine = await proposal([B[0]]);
    relay.post(mine.record);
    await state().open(ref);
    relay.fault = 'down';
    arm();
    await state().sign(state().draft(mine.record.id)!);
    relay.fault = null;
    // Newer notes of another payment, and room in a read for two: mine is not named.
    minute(1);
    relay.post((await proposal([B[0]], { amount: 2n * EVR })).record);
    fakeRelays.stopsAfter = 2;
    const openedAt = async (n: number) => {
      minute(n);
      const before = written();
      await restart();
      return written() - before;
    };
    // The payment and my signature, each to the three members.
    expect(await openedAt(2)).toBe(6);
    expect(await openedAt(3)).toBe(0);
    // Still cut short: the other payment is out of it, and mine is what it names.
    expect(only()).toMatchObject({ id: mine.record.id, shared: true });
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
    const theirs = await proposal([], { amount: EVR / 2n }, other);
    relay.post(theirs.record);
    await state().open(ref);
    const draft = state().draft(p.record.id)!;
    let go = () => {};
    relay.onCall = (call) => ('publish' in call ? new Promise<void>((resolve) => (go = resolve)) : undefined);
    arm();
    const signing = state().sign(draft);
    await soon();
    relay.onCall = () => undefined;
    await state().open({ group: other, neverPayInto: [] });
    go();
    expect(await signing).toMatchObject({ ok: true });
    expect(state().ref!.group.address).toBe(other.address);
    expect(state().payments.map((x) => x.id)).toEqual([theirs.record.id]);
    expect(await kept(A, other)).toEqual([]);
    expect(await kept(A, group)).toHaveLength(1);
    // Nor does the next draw of that one find it among what the relays hold.
    await state().sayNo(theirs.record.id);
    expect(state().payments.map((x) => x.id)).toEqual([theirs.record.id]);
  });
});

describe('what the relays are told and what reaches the screen', () => {
  it('no relay is asked and no key is read before open()', async () => {
    const given = vi.fn(async () => ({ client: chain.client, net: NET, keys: A, reach: async () => null, next: async () => null }));
    await state().refresh();
    expect(state().draft('0'.repeat(64))).toBeNull();
    expect(given).not.toHaveBeenCalled();
    expect(relay.calls).toEqual([]);
    await state().open(ref, given);
    expect(given).toHaveBeenCalled();
    expect(relay.calls.filter((c) => 'read' in c)).toHaveLength(1);
  });

  it('refuses a payment too large to be told to the others before anything is signed or kept', async () => {
    // Of one signer, whose inputs are small: with two, the fee's own limit stops a payment first.
    const pair = makeGroup(1, [A[0].hex, B[0].hex], NET);
    for (let i = 0; i < 300; i++) chain.pay(pair.script, EVR / 1000n);
    chain.pay(pair.script, 5n * EVR);
    await state().open({ group: pair, neverPayInto: [] });
    expect(await state().propose({ to: payee, amount: 'all' })).toEqual({
      ok: false,
      message: 'This payment would gather too many small amounts to be told to the other members. Pay a smaller amount first.',
    });
    expect(await kept()).toEqual([]);
    expect(relay.posts()).toEqual([]);
    expect(await state().propose({ to: payee, amount: EVR })).toMatchObject({ ok: true });
  });

  it('says why, in words, where its network fee would be past what the chain allows one transaction', async () => {
    const many = makeGroup(8, [A[0].hex, ...X.slice(0, 14).map((k) => k.hex)], NET);
    for (let i = 0; i < 120; i++) chain.pay(many.script, EVR);
    await state().open({ group: many, neverPayInto: [] });
    expect(await state().propose({ to: payee, amount: 'all' })).toEqual({
      ok: false,
      message: 'This would gather so many small amounts that its network fee would be too high. Pay a smaller amount first.',
    });
    expect(await kept([A[0]], many)).toEqual([]);
    expect(await state().propose({ to: payee, amount: EVR })).toMatchObject({ ok: true });
  });

  it("a stranger's notes to my key about this shared wallet change nothing", async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    const before = state().payments;
    const theirs = (await proposal([], { amount: 4n * EVR })).record;
    const members = [X[0].hex, ...group.pubkeys];
    fakeRelays.given([
      ...writtenBy(X[0].hex, paymentLetters({ ...theirs, proposerPubkey: X[0].hex, participantPubkeys: members })),
      ...writtenBy(X[0].hex, paymentLetters(theirs)),
      ...writtenBy(X[0].hex, signatureLetters({ ...p.record, signatures: [{ [X[0].hex]: 'aa' }] }, X[0].hex)),
      ...writtenBy(X[0].hex, noLetters(p.record.id, group.pubkeys, X[0].hex)),
    ]);
    await state().refresh();
    expect(state().payments).toEqual(before);
    expect(state().relayLeftOut).toBe(0);
  });
});

describe('an asset made or changed by the shared wallet', () => {
  const IPFS = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
  const NEW: Issue = { type: 'new', name: 'NEW', amountSats: 1000n * EVR, units: 0, reissuable: true };
  const MORE: ReissueIssue = { type: 'reissue', name: 'ABC', addSats: 5n * EVR, units: 2, oldUnits: 2, supplySats: 1000n * EVR, reissuable: true };
  const MAKE: IssueRequest = { type: 'new', name: 'NEW', amountSats: 1000n * EVR, units: 0, reissuable: true, ipfsText: '' };
  const CHANGE: IssueRequest = { type: 'reissue', name: 'ABC', amountSats: 5n * EVR, units: 2, reissuable: true, ipfsText: '' };
  /** What the server says of an asset. */
  const said = (over: Record<string, unknown> = {}) => ({ divisions: 2, sats_in_circulation: 1000e8, reissuable: 1, has_ipfs: 0, ...over });
  const lookups = () => chain.calls.filter((c) => c.method === ELECTRUM_METHODS.assetGetMeta).map((c) => c.params[0]);

  /** Coin for a burn, and the owner token of ABC, which is as `over` has it. */
  function holdsAbc(over: Record<string, unknown> = {}) {
    chain.pay(group.script, 600n * EVR, { 'ABC!': EVR });
    chain.assets.ABC = said(over);
  }

  /** What another member's phone makes: `issue` proposed, signed by `signers`, and told to the relays. */
  async function told(issue: Issue, signers: FakeKey[] = [B[0]]): Promise<Review> {
    const coins = await readP2shUtxos(chain.client, group.script, NET);
    const record = proposeIssue({ group, coins, issue, satPerByte: 1100n, proposerPubkey: B[0].hex, createdAt: new Date('2026-05-06T07:08:09Z'), net: NET });
    let review = reviewProposal(group, record, new Map(coins.map((c) => [c.txid, chain.raws.get(c.txid)!])), NET);
    for (const s of signers) review = signProposal(review, review.record, s.privateKey);
    relay.post(review.record);
    chain.calls.length = 0;
    return review;
  }

  /** The row `id` can be neither signed nor sent, for the reason `why`; enough have signed it, so it would leave. */
  async function cannotBeDone(id: string, why: unknown) {
    expect(row(id)).toMatchObject({ state: 'waiting', unreadable: null, signer: null, waits: false, asset: { whyNot: why } });
    expect(row(id).review!.enough).toBe(true);
    expect(state().draft(id)).toBeNull();
    arm();
    expect(await state().send(id)).toEqual({ ok: false, message: row(id).asset!.whyNot });
    expect(broadcasts()).toEqual([]);
    expect(liveService().allowBroadcast).toBe(false);
  }

  it('shows one that makes an asset: what is made and burned, the fee, and that its name is free', async () => {
    chain.pay(group.script, 600n * EVR);
    const p = await told(NEW);
    await state().open(ref);
    expect(only()).toMatchObject({ unreadable: null, state: 'waiting', signer: A[0].hex, waits: true, asset: { onChain: null, whyNot: null } });
    expect(only().review!.issue).toEqual(NEW);
    expect(only().review!.burn!.sats).toBe(500n * EVR);
    expect(only().review!.feeSats).toBe(p.feeSats);
    expect(state().draft(p.record.id)!.asset).toEqual({ onChain: null, whyNot: null });
  });

  it('shows one that changes an asset with what the chain says of it today', async () => {
    holdsAbc({ sats_in_circulation: 700e8 });
    const p = await told(MORE);
    await state().open(ref);
    const today = { units: 2, reissuable: true, supplySats: 700n * EVR };
    expect(only()).toMatchObject({ signer: A[0].hex, waits: true });
    expect(only().asset).toEqual({ onChain: today, whyNot: null });
    expect(state().draft(p.record.id)!.asset).toEqual({ onChain: today, whyNot: null });
  });

  it('will not sign or send one whose new name is taken, and still takes a no', async () => {
    chain.pay(group.script, 600n * EVR);
    const p = await told(NEW);
    chain.assets.NEW = said();
    await state().open(ref);
    expect(only()).toMatchObject({ signer: null, waits: false });
    expect(only().asset!.whyNot).toBe('The name NEW is already taken.');
    expect(state().draft(p.record.id)).toBeNull();
    // Carol's signature arrives: two of three, and it would leave.
    relay.post(signProposal(p, p.record, C[0].privateKey).record);
    await state().refresh();
    await cannotBeDone(p.record.id, 'The name NEW is already taken.');
    expect(await state().sayNo(p.record.id)).toMatchObject({ ok: true });
    expect((await kept())[0].no).toEqual([A[0].hex]);
    expect(row(p.record.id).saidNo).toEqual([A[0].hex]);
  });

  it('signs nothing with a confirm step taken before the name was', async () => {
    chain.pay(group.script, 600n * EVR);
    const p = await told(NEW);
    await state().open(ref);
    const draft = state().draft(p.record.id)!;
    chain.assets.NEW = said();
    await state().refresh();
    arm();
    expect(await state().sign(draft)).toEqual({ ok: false, message: 'The name NEW is already taken.', changed: true });
    expect(await kept()).toEqual([]);
    expect(liveService().allowBroadcast).toBe(false);
  });

  const HALF = { addSats: EVR / 2n, units: 8, oldUnits: 8 };
  const SAME = { addSats: 0n };
  it.each<[string, Partial<ReissueIssue>, Record<string, unknown> | null, string]>([
    ['it is fixed for good', {}, { reissuable: 0 }, 'ABC is fixed for good, so it cannot be changed.'],
    ['a change of it is in no block yet', {}, { source: { height: -1 } }, 'A change to ABC is not in a block yet. Try again in about a minute.'],
    ['the chain gives no asset of that name', {}, null, 'ABC could not be looked up. Check your connection and try again.'],
    ['its decimal places would go down', { units: 2, oldUnits: 0 }, { divisions: 4 }, 'Decimal places can only be added.'],
    ['the amount has more places than the asset has today', HALF, { divisions: 0 }, 'The amount has more decimal places than the asset.'],
    ['the supply would pass the most there can be', {}, { sats_in_circulation_digits: '2099999999999999999' }, 'The most there can be is 21,000,000,000.'],
    ['it changes nothing', SAME, {}, 'ABC is already like that, so there is nothing to change.'],
    ['the IPFS text is the one it has', { ...SAME, ipfs: ipfsBytes(IPFS)! }, { has_ipfs: 1, ipfs: IPFS }, 'ABC is already like that, so there is nothing to change.'],
  ])('will not sign or send a change where %s', async (_, change, today, why) => {
    holdsAbc();
    const p = await told({ ...MORE, ...change }, [B[0], C[0]]);
    if (today) chain.assets.ABC = said(today);
    else delete chain.assets.ABC;
    await state().open(ref);
    await cannotBeDone(p.record.id, why);
  });

  it('lets a change be signed that only swaps the IPFS text', async () => {
    holdsAbc({ has_ipfs: 1, ipfs: base58.encode(ipfsBytes('ab'.repeat(32))!) });
    await told({ ...MORE, ...SAME, ipfs: ipfsBytes(IPFS)! });
    await state().open(ref);
    expect(only()).toMatchObject({ waits: true, asset: { whyNot: null } });
  });

  it.each<[string, () => void]>([
    ['fails', () => {
      chain.before = (method) => {
        if (method === ELECTRUM_METHODS.assetGetMeta) throw new Error('request timeout');
      };
    }],
    ['makes no sense', () => {
      chain.assets.ABC = said({ divisions: 'two' });
    }],
    ['gives decimal places no asset has', () => {
      chain.assets.ABC = said({ divisions: 1.5 });
    }],
  ])('stops that one row and nothing else when the lookup of an asset %s', async (_, break_) => {
    holdsAbc();
    const change = await told(MORE, [B[0], C[0]]);
    const payment = await proposal([B[0]]);
    relay.post(payment.record);
    break_();
    await state().open(ref);
    expect(state().problem).toBeNull();
    expect(state().holds).toEqual({ coin: 605n * EVR, assets: { 'ABC!': EVR }, leftOut: [] });
    expect(row(payment.record.id)).toMatchObject({ signer: A[0].hex, waits: true, asset: null });
    expect(row(change.record.id).asset!.onChain).toBeNull();
    await cannotBeDone(change.record.id, 'ABC could not be looked up. Check your connection and try again.');
    // Asked again, and answered this time.
    chain.before = () => undefined;
    chain.assets.ABC = said();
    await state().refresh();
    expect(row(change.record.id).asset!.whyNot).toBeNull();
    expect(state().draft(change.record.id)).not.toBeNull();
  });

  it.each<[string, () => void]>([
    ['fails', () => {
      chain.before = (method) => {
        if (method === ELECTRUM_METHODS.assetGetMeta) throw new Error('request timeout');
      };
    }],
    ['makes no sense', () => {
      chain.assets.NEW = said({ divisions: 'two' });
    }],
    ['gives decimal places no asset has', () => {
      chain.assets.NEW = said({ divisions: 1.5 });
    }],
  ])('takes no new name for a free one when the lookup of it %s', async (_, break_) => {
    chain.pay(group.script, 600n * EVR);
    const p = await told(NEW, [B[0], C[0]]);
    break_();
    await state().open(ref);
    const unread = 'NEW could not be looked up. Check your connection and try again.';
    await cannotBeDone(p.record.id, unread);
    expect(await state().proposeAsset(MAKE)).toEqual({ ok: false, message: unread, ofName: true });
  });

  it('goes by no earlier answer about an asset once the shared wallet cannot be read: no signature and no sending till it can', async () => {
    holdsAbc();
    const change = await told(MORE, [B[0], C[0]]);
    const payment = await proposal([B[0]]);
    relay.post(payment.record);
    await state().open(ref);
    expect(row(change.record.id).asset!.whyNot).toBeNull();
    chain.before = () => {
      throw new Error('connection lost');
    };
    await state().refresh();
    expect(state().problem).not.toBeNull();
    await cannotBeDone(change.record.id, 'ABC could not be looked up. Check your connection and try again.');
    // An ordinary payment is as it was: its signature asks nothing of the network.
    expect(row(payment.record.id)).toMatchObject({ signer: A[0].hex, waits: true, asset: null });
    chain.before = () => undefined;
    await state().refresh();
    expect(state().problem).toBeNull();
    expect(row(change.record.id).asset!.whyNot).toBeNull();
  });

  it('leaves the network\'s own words out of a refused sending where the chain says why the asset cannot be done', async () => {
    chain.pay(group.script, 600n * EVR);
    const p = await told(NEW, [B[0], C[0]]);
    await state().open(ref);
    chain.before = (method) => {
      if (method !== ELECTRUM_METHODS.txBroadcast) return;
      chain.assets.NEW = said();
      throw new Error("Electrum error: the transaction was rejected by network rules.\n\n16: Invalid parameter: asset_name 'NEW' has already been used\n[00] (code 16)");
    };
    arm();
    expect(await state().send(p.record.id)).toEqual({ ok: false, message: 'The network did not take it, so nothing was sent.' });
    expect(only().asset!.whyNot).toBe('The name NEW is already taken.');
  });

  it('asks the chain of no asset for one already sent, whose name is taken by what it made', async () => {
    chain.pay(group.script, 600n * EVR);
    const p = await told(NEW, [B[0], C[0]]);
    await state().open(ref);
    arm();
    expect(await state().send(p.record.id)).toMatchObject({ ok: true });
    expect(only()).toMatchObject({ state: 'sent', asset: null });
    chain.assets.NEW = said();
    chain.calls.length = 0;
    await restart();
    expect(only()).toMatchObject({ state: 'sent', asset: null });
    // Nor on another member's phone, which knows it from the chain alone.
    setStorageForTests(new MemoryStorageAdapter());
    await restart(B);
    expect(only()).toMatchObject({ state: 'sent', asset: null });
    expect(lookups()).toEqual([]);
  });

  it('asks nothing of an asset for an ordinary payment', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    expect(only().asset).toBeNull();
    expect(state().draft(p.record.id)!.asset).toBeNull();
    const made = await state().propose({ to: payee, amount: EVR });
    expect(made).toMatchObject({ ok: true, draft: { asset: null } });
    expect(lookups()).toEqual([]);
  });

  it('drops what was read of the asset once one of it is sent, taken or not', async () => {
    holdsAbc();
    const change = await told(MORE, [B[0], C[0]]);
    await state().open(ref);
    chain.before = (method) => {
      if (method === ELECTRUM_METHODS.txBroadcast) throw new Error('Electrum error: the transaction was rejected by network rules.\n\nbad-txns-reissue (code 16)');
    };
    arm();
    expect(await state().send(change.record.id)).toMatchObject({ ok: false, message: expect.stringMatching(/did not take it/) });
    expect(wallet.forgot).toEqual(['ABC']);
    chain.before = () => undefined;
    arm();
    expect(await state().send(change.record.id)).toMatchObject({ ok: true });
    expect(wallet.forgot).toEqual(['ABC', 'ABC']);
  });

  it('drops nothing that was read for an ordinary payment', async () => {
    const p = await proposal([B[0], C[0]]);
    relay.post(p.record);
    await state().open(ref);
    arm();
    expect(await state().send(p.record.id)).toMatchObject({ ok: true });
    expect(wallet.forgot).toEqual([]);
  });

  it('proposes a new asset for a confirm step, keeping and telling nothing until it is signed', async () => {
    chain.pay(group.script, 600n * EVR);
    await state().open(ref);
    const made = await state().proposeAsset(MAKE);
    if (!made.ok) throw new Error(made.message);
    expect(made.draft).toMatchObject({ member: A[0].hex, wallet: A[0].hex, chainId: 'evrmore-mainnet', asset: { onChain: null, whyNot: null } });
    expect(made.draft.review.issue).toEqual(NEW);
    expect(made.draft.review.burn!.sats).toBe(500n * EVR);
    expect(made.draft.review.signers).toEqual([]);
    expect(await kept()).toEqual([]);
    expect(relay.posts()).toEqual([]);
    arm();
    expect(await state().sign(made.draft)).toMatchObject({ ok: true, note: null });
    expect((await kept())[0].record.id).toBe(made.draft.review.record.id);
    expect(relay.posts()).toHaveLength(1);
  });

  it('proposes more of an asset, with what the chain says of it, asked once', async () => {
    holdsAbc();
    await state().open(ref);
    chain.calls.length = 0;
    const made = await state().proposeAsset(CHANGE);
    if (!made.ok) throw new Error(made.message);
    expect(made.draft.asset).toEqual({ onChain: { units: 2, reissuable: true, supplySats: 1000n * EVR }, whyNot: null });
    expect(made.draft.review.issue).toMatchObject({ type: 'reissue', name: 'ABC', addSats: 5n * EVR, units: null });
    expect(lookups()).toEqual(['ABC']);
  });

  const NO_ABC = "ABC is not this shared wallet's to change: it does not hold ABC!, the token for that.";
  it.each<[string, IssueRequest, Record<string, unknown>, string]>([
    ['the name is taken, said before the coin is looked at', MAKE, { NEW: said() }, 'The name NEW is already taken.'],
    ['there is not the EVR for the burn and the fee', MAKE, {}, 'The shared wallet does not hold enough EVR. This destroys 500 EVR for good and pays a network fee on top.'],
    ['the owner token to change it is not held', CHANGE, { ABC: said() }, NO_ABC],
    ['the owner token to make one under it is not held', { ...MAKE, name: 'ABC/SUB' }, {}, NO_ABC],
    ['it is fixed for good', CHANGE, { ABC: said({ reissuable: 0 }) }, 'ABC is fixed for good, so it cannot be changed.'],
    ['a change of it is in no block yet', CHANGE, { ABC: said({ source: { height: -1 } }) }, 'A change to ABC is not in a block yet. Try again in about a minute.'],
    ['nothing would change', { ...CHANGE, amountSats: 0n }, { ABC: said() }, 'ABC is already like that, so there is nothing to change.'],
    ['the chain gives no asset of that name', CHANGE, {}, 'ABC could not be looked up. Check your connection and try again.'],
    ['the text cannot be stored', { ...MAKE, ipfsText: 'hello' }, {}, 'The IPFS text cannot be stored. Correct it or clear it.'],
    ['the name is not one the chain takes', { ...MAKE, name: 'new' }, {}, 'Use only capital letters, numbers, dots and underscores.'],
    ['decimal places would be taken away', { ...CHANGE, units: 1 }, { ABC: said() }, 'Decimal places can only be added.'],
  ])('gives no draft, in words, where %s', async (_, request, assets, message) => {
    Object.assign(chain.assets, assets);
    await state().open(ref);
    // Only a taken name is marked as the name's: the form asks that one once more.
    const ofName = message.endsWith('is already taken.') ? true : undefined;
    expect(await state().proposeAsset(request)).toEqual({ ok: false, message, ofName });
    expect(await kept()).toEqual([]);
    expect(relay.posts()).toEqual([]);
  });

  it.each([MAKE, CHANGE])('gives no draft of a $type asset while the server does not answer', async (request) => {
    holdsAbc();
    await state().open(ref);
    chain.before = (method) => {
      if (method === ELECTRUM_METHODS.assetGetMeta) throw new Error('request timeout');
    };
    expect(await state().proposeAsset(request)).toMatchObject({ ok: false, message: expect.stringMatching(/could not be/) });
  });

  it('gives a wallet that is no member no draft of an asset', async () => {
    await state().open(ref);
    as(X);
    expect(await state().proposeAsset(MAKE)).toEqual({ ok: false, message: 'This wallet is not a member of this shared wallet.' });
  });

  it('refuses one that would gather too many small amounts to be told to the others', async () => {
    // Of one signer, whose inputs are small: with two, the fee's own limit stops it first.
    const pair = makeGroup(1, [A[0].hex, B[0].hex], NET);
    chain.pay(pair.script, 0n, { 'ABC!': EVR });
    for (let i = 0; i < 400; i++) chain.pay(pair.script, EVR / 50n);
    await state().open({ group: pair, neverPayInto: [] });
    expect(await state().proposeAsset({ ...MAKE, name: 'ABC#1', amountSats: EVR, reissuable: false })).toEqual({
      ok: false,
      message: 'This would gather too many small amounts of EVR to be told to the other members. Send larger amounts of EVR to the shared wallet first.',
    });
    expect(await kept()).toEqual([]);
    expect(relay.posts()).toEqual([]);
  });

  it('refuses one whose network fee would be past what the chain allows one transaction, in words', async () => {
    const many = makeGroup(8, [A[0].hex, ...X.slice(0, 14).map((k) => k.hex)], NET);
    for (let i = 0; i < 120; i++) chain.pay(many.script, 5n * EVR);
    await state().open({ group: many, neverPayInto: [] });
    expect(await state().proposeAsset(MAKE)).toEqual({
      ok: false,
      message: 'This would gather so many small amounts that its network fee would be too high. Send larger amounts of EVR to the shared wallet first.',
    });
    expect(await kept()).toEqual([]);
  });

  it('two phones: one proposes and signs a new asset, the other sees the same, signs and sends it', async () => {
    chain.pay(group.script, 600n * EVR);
    await state().open(ref);
    const made = await state().proposeAsset(MAKE);
    if (!made.ok) throw new Error(made.message);
    const { review } = made.draft;
    arm();
    expect(await state().sign(made.draft)).toMatchObject({ ok: true, note: null });

    setStorageForTests(new MemoryStorageAdapter());
    await restart(B);
    const id = review.record.id;
    expect(only()).toMatchObject({ id, shared: true, state: 'waiting', signer: B[0].hex, asset: { onChain: null, whyNot: null } });
    expect(await keptIds(B)).toEqual([]);
    expect(only().review).toMatchObject({ issue: review.issue, burn: review.burn, feeSats: review.feeSats, signers: [A[0].hex] });
    arm();
    expect(await state().sign(state().draft(id)!)).toMatchObject({ ok: true });
    arm();
    expect(await state().send(id)).toMatchObject({ ok: true, note: null });
    chain.mine();
    chain.assets.NEW = said({ divisions: 0 });
    await restart(B);
    expect(only()).toMatchObject({ state: 'sent', asset: null });
    expect(state().holds!.assets).toEqual({ NEW: 1000n * EVR, 'NEW!': EVR });

    setStorageForTests(new MemoryStorageAdapter());
    await restart(A);
    expect(only()).toMatchObject({ id, state: 'sent' });
    expect(state().holds!.assets).toEqual({ NEW: 1000n * EVR, 'NEW!': EVR });
  });
});

describe('an old read is never drawn over a newer truth (rule 11)', () => {
  const soon = () => new Promise((resolve) => setTimeout(resolve, 20));
  const coinsOf = (of: Group) => scriptToElectrumScripthash(p2shOutputScript(of.script));
  const holdsNow = useGroupList.getState().holdsNow;
  /** What the list is told the shared wallet holds. */
  const told = vi.fn();
  const toldCoin = () => told.mock.calls.map((call) => call[1].coin);
  /** Opens each gate a test made, however the test ended: one left shut would hold up every test after it. */
  const gates: (() => void)[] = [];
  beforeEach(() => {
    told.mockReset();
    useGroupList.setState({ holdsNow: told });
  });
  afterEach(async () => {
    gates.splice(0).forEach((go) => go());
    vi.useRealTimers();
    await soon();
    useGroupList.setState({ holdsNow });
    vi.restoreAllMocks();
  });

  function gate() {
    let go = () => {};
    let fail = () => {};
    const wait = new Promise<void>((resolve, reject) => {
      go = resolve;
      fail = () => reject(new Error('no answer'));
    });
    gates.push(go);
    return { wait, go, fail };
  }
  /** The next list of a shared wallet's coins that is asked for arrives only once let go, and as it was when it was
   *  asked. */
  function lateCoins(of: Group = group) {
    const late = gate();
    let taken = false;
    chain.after = async (method, params) => {
      if (taken || method !== ELECTRUM_METHODS.listUnspent || params[0] !== coinsOf(of)) return;
      taken = true;
      await late.wait;
    };
    return late;
  }
  /** Reads of the relays wait until let go. */
  function lateRelays() {
    const late = gate();
    relay.onCall = (call) => ('read' in call ? late.wait : undefined);
    return late.go;
  }
  /** What the phone keeps, as read the `nth` time from now, arrives only once let go. */
  function lateRows(nth: number) {
    const late = gate();
    const get = storage.get.bind(storage);
    let seen = 0;
    vi.spyOn(storage, 'get').mockImplementation((async (key: string) => {
      const value = await get(key);
      if (key === keptKey(A) && ++seen === nth) await late.wait;
      return value;
    }) as never);
    return late.go;
  }
  async function ready() {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    arm();
    await state().sign(state().draft(p.record.id)!);
    return p.record.id;
  }
  async function waiting() {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    return p.record.id;
  }
  async function unansweredSend(id: string) {
    chain.before = (method) => {
      if (method === ELECTRUM_METHODS.txBroadcast) throw new Error('request timeout');
    };
    arm();
    const done = await state().send(id);
    chain.before = () => undefined;
    return done;
  }

  it.each<[string, () => Promise<string>, (id: string) => Promise<unknown>, Record<string, unknown>]>([
    ['a signature', waiting, (id) => (arm(), state().sign(state().draft(id)!)), { state: 'waiting', signer: null }],
    ['a no', waiting, (id) => state().sayNo(id), { state: 'waiting', saidNo: [A[0].hex] }],
    ['a sending', ready, (id) => (arm(), state().send(id)), { state: 'sent', signer: null, waits: false }],
    ['a sending not answered', ready, unansweredSend, { state: 'maybe-sent', signer: null, waits: false }],
  ])('a read under way through %s does not draw over it, and the act is followed by a read of its own', async (_, before, act, after) => {
    const id = await before();
    // The page's own read: it has the phone's rows and the coins as they are now, and the relays do not answer yet.
    const relaysAnswer = lateRelays();
    const coins = lateCoins();
    const reading = state().refresh();
    await soon();
    // Somebody pays the shared wallet: what that read was told is old.
    chain.pay(group.script, 3n * EVR);
    expect(await act(id)).toMatchObject({ ok: true });
    await soon();
    const left = state().holds!;
    expect(left.coin).not.toBe(5n * EVR);
    told.mockClear();
    coins.go();
    await soon();
    expect(row(id)).toMatchObject(after);
    expect(state().holds).toEqual(left);
    expect(told).not.toHaveBeenCalled();
    // And the read goes on to the relays' answer.
    relaysAnswer();
    await reading;
    expect(row(id)).toMatchObject(after);
    expect(state().holds).toEqual(left);
    expect(toldCoin()).not.toContain(5n * EVR);
  });

  /** The next write of what the phone keeps waits until let go. */
  function lateWrite() {
    const late = gate();
    const set = storage.set.bind(storage);
    vi.spyOn(storage, 'set').mockImplementationOnce((async (key: string, value: unknown) => {
      await late.wait;
      await set(key, value);
    }) as never);
    return late.go;
  }

  it('a read under way does not draw a sending as waiting while it is still being written down', async () => {
    const id = await ready();
    const relaysAnswer = lateRelays();
    const coins = lateCoins();
    const reading = state().refresh();
    await soon();
    const written = lateWrite();
    arm();
    const sending = state().send(id);
    await soon();
    coins.go();
    await soon();
    expect(row(id)).toMatchObject({ state: 'sent', signer: null });
    written();
    await sending;
    relaysAnswer();
    await reading;
  });

  it('nor does one begun while it is written down, on a server that still lists the spent coins', async () => {
    const id = await ready();
    const at = coinsOf(group);
    const unspent = await chain.client.request(ELECTRUM_METHODS.listUnspent, [at]);
    const written = lateWrite();
    arm();
    const sending = state().send(id);
    await soon();
    // Begun now: the mark is not on the phone yet, and the server is behind.
    const coins = gate();
    const request = chain.client.request.bind(chain.client);
    let lagged = false;
    chain.client.request = (async (method: string, params: unknown[] = []) => {
      if (lagged || method !== ELECTRUM_METHODS.listUnspent || params[0] !== at) return request(method, params);
      lagged = true;
      await coins.wait;
      return unspent;
    }) as never;
    const relaysAnswer = lateRelays();
    const reading = state().refresh();
    await soon();
    // The read the sending asks for cannot begin yet.
    const access = wallet.access!;
    const later = gate();
    wallet.access = async () => {
      await later.wait;
      return access();
    };
    written();
    await sending;
    coins.go();
    await soon();
    expect(row(id)).toMatchObject({ state: 'sent', signer: null });
    wallet.access = access;
    later.go();
    relaysAnswer();
    await reading;
  });

  it('a read under way is not drawn once a sending was refused, though the read that asks again has not begun', async () => {
    const id = await ready();
    const rival = await proposal([B[0], C[0]], { amount: 2n * EVR });
    const relaysAnswer = lateRelays();
    const coins = lateCoins();
    const reading = state().refresh();
    await soon();
    chain.accept(finalTransaction(rival).rawHex);
    // Once it is refused, the wallet is slow to answer the read that asks again.
    const access = wallet.access!;
    const later = gate();
    chain.before = (method) => {
      if (method !== ELECTRUM_METHODS.txBroadcast) return;
      wallet.access = async () => {
        await later.wait;
        return access();
      };
    };
    arm();
    const sending = state().send(id);
    await soon();
    const drawn = state().payments;
    coins.go();
    await soon();
    expect(state().payments).toBe(drawn);
    wallet.access = access;
    later.go();
    expect(await sending).toMatchObject({ ok: false });
    expect(row(id)).toMatchObject({ state: 'dead' });
    relaysAnswer();
    await reading;
  });

  it.each<[string, (id: string) => Promise<unknown>]>([
    ['a signature', (id) => (arm(), state().sign(state().draft(id)!))],
    ['a no', (id) => state().sayNo(id)],
  ])('a read under way is not drawn once %s is kept, though the relays are still being told', async (_, act) => {
    const id = await waiting();
    const answered = gate();
    const taken = gate();
    relay.onCall = (call) => ('read' in call ? answered.wait : taken.wait);
    const coins = lateCoins();
    const reading = state().refresh();
    await soon();
    const done = act(id);
    await soon();
    // Kept on the phone, and no read has begun since: the relays have not answered the writing.
    const drawn = state().payments;
    told.mockClear();
    coins.go();
    await soon();
    expect(state().payments).toBe(drawn);
    expect(told).not.toHaveBeenCalled();
    taken.go();
    expect(await done).toMatchObject({ ok: true });
    answered.go();
    await reading;
  });

  it.each(['answering', 'failing'] as const)('of two reads the older one, %s last, draws nothing and tells the list nothing', async (how) => {
    const id = await ready();
    vi.useFakeTimers();
    arm();
    expect(await state().send(id)).toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(1_000);
    // The read 4 s after the sending.
    const older = lateCoins();
    await vi.advanceTimersByTimeAsync(3_000);
    chain.pay(group.script, 3n * EVR);
    // The one 12 s after it.
    await vi.advanceTimersByTimeAsync(8_000);
    const left = state().holds!;
    told.mockClear();
    if (how === 'answering') older.go();
    else older.fail();
    await vi.advanceTimersByTimeAsync(100);
    expect(state().holds).toEqual(left);
    expect(state().problem).toBeNull();
    expect(told).not.toHaveBeenCalled();
  });

  it('a read that is not drawn follows nothing: one given up on as not sent is not looked for again', async () => {
    vi.useFakeTimers();
    const id = await ready();
    const { txid } = finalTransaction(only().review!);
    expect(await unansweredSend(id)).toMatchObject({ ok: true });
    const lookups = () => chain.calls.filter((c) => c.method === ELECTRUM_METHODS.txGet && c.params[0] === txid).length;
    // A read under way while the looks come to their end.
    const relaysAnswer = lateRelays();
    const coins = lateCoins();
    const reading = state().refresh();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(only()).toMatchObject({ state: 'waiting' });
    const looked = lookups();
    coins.go();
    relaysAnswer();
    await reading;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(only()).toMatchObject({ state: 'waiting' });
    expect(lookups()).toBe(looked);
  });

  it('a sending refused because another member sent first is told as sent, though a newer read began before its own ended', async () => {
    const id = await ready();
    const theirs = sentBy(only().review!, [B[0], C[0]]);
    chain.accept(theirs.rawHex);
    // The read the refusal asks for.
    const first = lateCoins();
    arm();
    const sending = state().send(id);
    await soon();
    const second = lateCoins();
    const reading = state().refresh();
    await soon();
    first.go();
    expect(await sending).toEqual({ ok: true, id, note: null });
    expect(only()).toMatchObject({ state: 'sent', txid: theirs.txid, signer: null });
    second.go();
    await reading;
    expect(only()).toMatchObject({ state: 'sent', txid: theirs.txid });
  });

  it('a payment refused while the page is still being read is not put back to waiting by what was asked before', async () => {
    const id = await ready();
    const theirs = sentBy(only().review!, [B[0], C[0]]);
    const relaysAnswer = lateRelays();
    const reading = state().refresh();
    await soon();
    // Another member sends it after that read asked for the coins.
    chain.accept(theirs.rawHex);
    arm();
    expect(await state().send(id)).toEqual({ ok: true, id, note: null });
    relaysAnswer();
    await reading;
    expect(only()).toMatchObject({ state: 'sent', txid: theirs.txid });
  });

  it('tells the relays what they lack though a newer read took over the one that found it, and keeps what they have', async () => {
    const id = await waiting();
    // A no that no relay heard.
    relay.fault = 'down';
    await state().sayNo(id);
    relay.fault = null;
    // The read that finds the relays lack it is still under way while A signs after all.
    const rows = lateRows(2);
    const reading = state().refresh();
    await soon();
    arm();
    expect(await state().sign(state().draft(id)!)).toMatchObject({ ok: true, note: null });
    // A relay may refuse a note written again within the second it was written (services/nostr/relays.ts).
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    rows();
    await reading;
    expect(relay.held().get(id)!.rejectorPubkeys).toContain(A[0].hex);
    expect(row(id)).toMatchObject({ shared: true, signer: null });
  });

  /** Holds the broadcast, then throws `lost` if it is given. */
  function lateBroadcast(lost?: string) {
    const late = gate();
    chain.before = async (method) => {
      if (method !== ELECTRUM_METHODS.txBroadcast) return;
      await late.wait;
      if (lost) throw new Error(lost);
    };
    return late.go;
  }
  /** Another never-pay wallet is learnt of: the page closes and opens again on the same shared wallet. */
  const openAgain = () => {
    state().close();
    return state().open({ group, neverPayInto: [other.address] });
  };

  it.each<[string, () => Promise<string>, () => () => void, (id: string) => Promise<unknown>, Record<string, unknown>]>([
    ['a signature', waiting, lateWrite, (id) => (arm(), state().sign(state().draft(id)!)), { state: 'waiting', signer: null, shared: true }],
    ['a no', waiting, lateWrite, (id) => state().sayNo(id), { state: 'waiting', saidNo: [A[0].hex], shared: true }],
    ['a sending', ready, () => lateBroadcast(), (id) => (arm(), state().send(id)), { state: 'sent', signer: null }],
    ['a sending not answered', ready, () => lateBroadcast('request timeout'), (id) => (arm(), state().send(id)), { state: 'maybe-sent', signer: null }],
    [
      'a sending that will be refused',
      async () => {
        const rival = await proposal([B[0], C[0]], { amount: 2n * EVR });
        const id = await ready();
        chain.accept(finalTransaction(rival).rawHex);
        return id;
      },
      () => lateBroadcast(),
      (id) => (arm(), state().send(id)),
      { state: 'dead' },
    ],
  ])('the same shared wallet opened again while %s is under way is read once more after it', async (_, before, holdIt, act, after) => {
    const id = await before();
    // One the relays alone have.
    const theirs = await proposal([C[0]], { amount: EVR / 2n });
    relay.post(theirs.record);
    const go = holdIt();
    const done = act(id);
    await soon();
    // The page opened again: its second read, the one with what the relays hold, is under way.
    const second = lateRows(2);
    const opening = openAgain();
    await soon();
    go();
    await done;
    await soon();
    second();
    await opening;
    await soon();
    expect(row(id)).toMatchObject(after);
    expect(state().payments.map((p) => p.id)).toContain(theirs.record.id);
  });

  it('a payment another member sent first is told as sent though the page opened again meanwhile', async () => {
    const id = await ready();
    const go = lateBroadcast();
    arm();
    const sending = state().send(id);
    await soon();
    chain.accept(sentBy(only().review!, [B[0], C[0]]).rawHex);
    await openAgain();
    go();
    expect(await sending).toEqual({ ok: true, id, note: null });
    expect(only()).toMatchObject({ state: 'sent' });
  });

  it('a sending of a page that has gone does not stop another shared wallet\'s read from being drawn', async () => {
    const id = await ready();
    chain.pay(other.script, EVR);
    const go = lateBroadcast();
    arm();
    const sending = state().send(id);
    await soon();
    const relaysAnswer = lateRelays();
    const coins = lateCoins(other);
    state().close();
    const opening = state().open({ group: other, neverPayInto: [] });
    await soon();
    go();
    expect(await sending).toMatchObject({ ok: true });
    await soon();
    coins.go();
    await soon();
    expect(state().holds).toEqual({ coin: EVR, assets: {}, leftOut: [] });
    relaysAnswer();
    await opening;
  });

  it('a late read for a page that has gone does not keep the open one from being drawn', async () => {
    const id = await ready();
    chain.pay(other.script, EVR);
    // The read a sending asks for begins only once the wallet answers.
    const access = wallet.access!;
    const late = gate();
    let asked = 0;
    wallet.access = async () => {
      if (++asked === 2) await late.wait;
      return access();
    };
    arm();
    await state().send(id);
    wallet.access = access;
    const relaysAnswer = lateRelays();
    const coins = lateCoins(other);
    const opening = state().open({ group: other, neverPayInto: [] });
    await soon();
    late.go();
    await soon();
    coins.go();
    await soon();
    expect(state().holds).toEqual({ coin: EVR, assets: {}, leftOut: [] });
    relaysAnswer();
    await opening;
  });
});

describe('how a draw reads the chain (rule 12)', () => {
  /** The shared wallet's coin that came in the transaction `txid`. */
  const coinOf = async (txid: string) => (await readP2shUtxos(chain.client, group.script, NET)).filter((c) => c.txid === txid);

  /** `n` payments on the relays, each of all of a coin of its own, sent by the other two and in blocks: what spent
   *  each is in the shared wallet's history and nowhere else. */
  async function sentOnes(n: number) {
    const paid = Array.from({ length: n }, (_, i) => chain.pay(group.script, BigInt(i + 2) * EVR));
    const made: { record: ProposalRecord; spentBy: string }[] = [];
    for (const txid of paid) {
      const p = await proposal([B[0], C[0]], { coins: await coinOf(txid), amount: 'all' });
      relay.post(p.record);
      made.push({ record: p.record, spentBy: chain.accept(finalTransaction(p).rawHex) });
      chain.mine();
    }
    return made;
  }
  /** How often each of these transactions was asked of the server. */
  const askedFor = (txids: string[]) =>
    txids.map((id) => chain.calls.filter((c) => c.method === ELECTRUM_METHODS.txGet && c.params[0] === id).length);
  const states = () => state().payments.map((p) => p.state);

  it('asks for the history a few transactions at a time, and for each once while the page is open', async () => {
    const made = await sentOnes(6);
    let walking = false;
    let [out, most] = [0, 0];
    chain.before = async (method) => {
      walking ||= method === ELECTRUM_METHODS.getHistory;
      if (!walking || method !== ELECTRUM_METHODS.txGet) return;
      most = Math.max(most, ++out);
      await new Promise((resolve) => setTimeout(resolve, 5));
      out--;
    };
    await state().open(ref);
    await state().refresh();
    expect(states()).toEqual(Array(6).fill('sent'));
    for (const m of made) expect(row(m.record.id).txid).toBe(m.spentBy);
    expect(most).toBe(4);
    expect(askedFor(made.map((m) => m.spentBy))).toEqual(Array(6).fill(1));
  });

  it('reads the history no further back than the last payment it looks for', async () => {
    // Its coin is older than all the others, so only its own spending says where to stop.
    const first = chain.pay(group.script, 20n * EVR);
    const old = await sentOnes(8);
    relay.clear();
    const p = await proposal([B[0], C[0]], { coins: await coinOf(first), amount: 'all' });
    relay.post(p.record);
    const last = chain.accept(finalTransaction(p).rawHex);
    chain.calls.length = 0;
    await state().open(ref);
    expect(states()).toEqual(['sent']);
    expect(askedFor([last])).toEqual([1]);
    // Those asked beside it, at once, are all.
    expect(askedFor(old.map((m) => m.spentBy)).filter(Boolean).length).toBeLessThan(4);
  });

  it('finds what spent an older coin in a block before a newer coin came', async () => {
    const made = [...(await sentOnes(1)), ...(await sentOnes(1))];
    await state().open(ref);
    for (const m of made) expect(row(m.record.id)).toMatchObject({ state: 'sent', txid: m.spentBy });
  });

  it('finds what spent a coin in the very block it came in', async () => {
    // The change of one payment is spent before any block: both go into the same one.
    chain.accept(finalTransaction(await proposal([B[0], C[0]])).rawHex);
    const p = await proposal([B[0], C[0]], { amount: 'all' });
    relay.post(p.record);
    const spentBy = chain.accept(finalTransaction(p).rawHex);
    chain.mine();
    await state().open(ref);
    expect(only()).toMatchObject({ state: 'sent', txid: spentBy });
  });

  it('reads the coins and walks the history once for a draw, however many payments there are to judge', async () => {
    await sentOnes(1);
    // Each reading of the address's coins, and each walk of its history, asks what the address is called there.
    const looks = vi.spyOn(addresses, 'scriptToElectrumScripthash');
    await state().open(ref);
    const forOne = looks.mock.calls.length;
    await sentOnes(2);
    looks.mockClear();
    await state().open(ref);
    expect(states()).toEqual(['sent', 'sent', 'sent']);
    expect(looks.mock.calls.length).toBe(forOne);
    looks.mockRestore();
  });

  /** Each payment judged, and each turn the screen got after one. `at`: done at the first. */
  function watched(at: () => void = () => {}) {
    const seen: string[] = [];
    const real = engine.reviewFromChain;
    const spy = vi.spyOn(engine, 'reviewFromChain').mockImplementation((...args) => {
      seen.push('payment');
      setTimeout(() => seen.push('turn'), 0);
      if (seen.length === 1) at();
      return real(...args);
    });
    return { seen, restore: () => spy.mockRestore() };
  }
  const threeWaiting = async () => {
    for (let i = 1n; i <= 3n; i++) relay.post((await proposal([B[0]], { amount: i * EVR })).record);
  };

  it('gives the screen a turn between two payments', async () => {
    await threeWaiting();
    const { seen, restore } = watched();
    await state().open(ref);
    restore();
    expect(seen.slice(0, 5)).toEqual(['payment', 'turn', 'payment', 'turn', 'payment']);
  });

  it('judges no more payments for a page that has been closed', async () => {
    await threeWaiting();
    const { seen, restore } = watched(() => state().close());
    await state().open(ref);
    restore();
    expect(seen.filter((s) => s === 'payment')).toHaveLength(1);
  });

  it("reads a payment at the next Refresh after the server answered with another transaction's bytes", async () => {
    const paid = chain.pay(group.script, 7n * EVR + 1n);
    const another = chain.pay(group.script, 8n * EVR + 1n);
    const p = await proposal([B[0]], { coins: await coinOf(paid), amount: EVR });
    relay.post(p.record);
    const right = chain.raws.get(paid)!;
    chain.raws.set(paid, chain.raws.get(another)!);
    await state().open(ref);
    expect(only().review).toBeNull();
    chain.raws.set(paid, right);
    await state().refresh();
    expect(only()).toMatchObject({ state: 'waiting', signer: A[0].hex });
    expect(only().review).not.toBeNull();
  });

  it("reads the history at the next Refresh after the server answered with another transaction's bytes", async () => {
    const [{ spentBy }] = await sentOnes(1);
    const right = chain.raws.get(spentBy)!;
    chain.raws.set(spentBy, chain.raws.get(chain.pay(group.script, 9n * EVR + 1n))!);
    await state().open(ref);
    expect(state().problem).toMatch(/could not be read/);
    chain.raws.set(spentBy, right);
    await state().refresh();
    expect(state().problem).toBeNull();
    expect(states()).toEqual(['sent']);
  });
});

describe("what waited in the old version is passed on (rule 13)", () => {
  /** The old version's copy of its waiting payments, as this phone holds it. */
  const oldHeld = (...records: object[]) => {
    magic.values = { 'multisigTransactions:evrmore_mainnet': JSON.stringify(Object.fromEntries(records.map((r) => [(r as ProposalRecord).id, r]))) };
  };
  const told = (id: string) => relay.held().get(id);
  const signersTold = (id: string) => Object.keys(told(id)!.signatures[0]).sort();
  /** A payment `A` proposed and signed. */
  const mine = (over: Partial<SpendRequest> = {}, signers = [A[0]]) => proposal(signers, { proposerPubkey: A[0].hex, ...over });
  /** As the old version leaves its record of a payment once `by` has said no to it there. */
  const ended = (record: ProposalRecord, by: string) => ({ ...record, rejectorPubkeys: [by], dismissed: true, terminalAt: '2026-05-07T00:00:00.000' });
  /** As it leaves it on that member's other phone, or on one installed anew: their no, and nothing that marks it
   *  ended. Its server goes on giving one that was taken back to its proposer alone, like this. */
  const noAlone = (record: ProposalRecord, by: string) => ({ ...record, rejectorPubkeys: [by], dismissed: false, terminalAt: null });

  it('one the relays lack is told when its shared wallet is opened, with no row made for it, and once', async () => {
    const p = await mine();
    oldHeld(p.record);
    await state().open(ref);
    expect(signersTold(p.record.id)).toEqual([A[0].hex]);
    expect(only()).toMatchObject({ id: p.record.id, shared: true, state: 'waiting' });
    expect(await keptIds()).toEqual([]);
    expect(relay.posts()).toHaveLength(1);
    await restart();
    expect(relay.posts()).toHaveLength(1);

    // Another member's phone, which holds nothing of the old version's: it is there to sign.
    magic.values = {};
    setStorageForTests(new MemoryStorageAdapter());
    await restart(B);
    expect(only()).toMatchObject({ id: p.record.id, signer: B[0].hex });
  });

  it('while the relays cannot take it, it shows as not shared, and the next opening tells it', async () => {
    const p = await mine();
    oldHeld(p.record);
    relay.fault = 'down';
    await state().open(ref);
    expect(only()).toMatchObject({ shared: false, state: 'waiting' });
    relay.fault = null;
    await restart();
    expect(signersTold(p.record.id)).toEqual([A[0].hex]);
    expect(only()).toMatchObject({ shared: true });
  });

  it('a signature of mine that the relays lack is given where they have the payment', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    oldHeld(signProposal(p, p.record, A[0].privateKey).record);
    await state().open(ref);
    expect(signersTold(p.record.id)).toEqual([A[0].hex, B[0].hex].sort());
    expect(only()).toMatchObject({ shared: true });
    await restart();
    expect(relay.posts()).toHaveLength(1);
  });

  it('so is it where this app has a row of its own for the payment, with a no and no signature', async () => {
    const p = await proposal([B[0]]);
    relay.post(p.record);
    await state().open(ref);
    await state().sayNo(p.record.id);
    oldHeld(signProposal(p, p.record, A[0].privateKey).record);
    await restart();
    expect(signersTold(p.record.id)).toEqual([A[0].hex, B[0].hex].sort());
  });

  it.each([
    ['that ended it there, on what another proposed', B[0], ended],
    ['that ended it there, on what I proposed', A[0], ended],
    ['on what I proposed, which nothing else there marks', A[0], noAlone],
  ])('a no of mine %s, is given where the relays have it waiting, and nothing else of that record', async (_, proposer, left) => {
    const p = await proposal([B[0]], { proposerPubkey: proposer.hex });
    relay.post(p.record);
    oldHeld(left(signProposal(p, p.record, A[0].privateKey).record, A[0].hex.toUpperCase()));
    await state().open(ref);
    expect(only()).toMatchObject({ state: 'waiting', shared: true, saidNo: [A[0].hex] });
    expect(only().review!.signers).toEqual([B[0].hex]);
    expect(told(p.record.id)!.rejectorPubkeys).toEqual([A[0].hex]);
    expect(signersTold(p.record.id)).toEqual([B[0].hex]);
    await restart();
    expect(relay.posts()).toHaveLength(1);
  });

  it('one another member proposed is theirs to tell: their phone alone knows whether they took it back', async () => {
    const p = await mine({}, [A[0], B[0]]);
    oldHeld(p.record);
    await restart(B);
    expect(only()).toMatchObject({ id: p.record.id, state: 'waiting', shared: false, proposerTells: true });
    await state().refresh();
    expect(relay.posts()).toEqual([]);

    await restart(A);
    expect(only()).toMatchObject({ shared: true, proposerTells: false });
    await restart(A);
    expect(relay.posts()).toHaveLength(1);
  });

  it('one its proposer took back there is told by nobody, though it still waits on another phone', async () => {
    const p = await mine({}, [A[0], B[0]]);
    oldHeld(ended(p.record, A[0].hex));
    await state().open(ref);
    expect(state().payments).toEqual([]);
    oldHeld(p.record);
    await restart(B);
    expect(only()).toMatchObject({ proposerTells: true });
    expect(relay.posts()).toEqual([]);
  });

  it('one its proposer said no to there is taken back, though nothing marks it ended: no row, and nothing told', async () => {
    const p = await mine({}, [A[0], B[0]]);
    oldHeld(noAlone(p.record, A[0].hex.toUpperCase()));
    await state().open(ref);
    expect(state().relay).toBe('ok');
    expect(relay.posts()).toEqual([]);
    expect(state().payments).toEqual([]);
    // Nor on another member's phone that holds it so, the proposer's key written there in capitals.
    oldHeld({ ...noAlone(p.record, A[0].hex), proposerPubkey: A[0].hex.toUpperCase() });
    await restart(B);
    expect(state().payments).toEqual([]);
    // A co-signer's own copy from before knows of no no: it waits there, with nothing at the relays to add to.
    oldHeld(p.record);
    await restart(B);
    expect(only()).toMatchObject({ shared: false, proposerTells: true });
    expect(relay.posts()).toEqual([]);
  });

  it('one that another member alone said no to there still waits, and its proposer tells it, that no not given', async () => {
    const p = await mine();
    oldHeld(noAlone(p.record, B[0].hex));
    await state().open(ref);
    expect(signersTold(p.record.id)).toEqual([A[0].hex]);
    expect(told(p.record.id)!.rejectorPubkeys).toEqual([]);
    expect(only()).toMatchObject({ state: 'waiting', shared: true, saidNo: [B[0].hex] });
  });

  it("another member's signature and no are not this phone's to give: nothing is written where the relays have the payment", async () => {
    const p = await mine({}, []);
    relay.post(p.record);
    const theirs = signProposal(p, p.record, B[0].privateKey).record;
    oldHeld({ ...theirs, rejectorPubkeys: [C[0].hex] });
    await state().open(ref);
    expect(relay.posts()).toEqual([]);
    expect(only()).toMatchObject({ shared: true, saidNo: [C[0].hex] });
    expect(only().review!.signers).toEqual([B[0].hex]);

    // Nor where they lack it and it is told: each member's own phone gives theirs.
    relay.clear();
    await restart();
    expect(signersTold(p.record.id)).toEqual([]);
    expect(told(p.record.id)!.rejectorPubkeys).toEqual([]);
  });

  it('one that is sent, dead, dismissed, ended or cannot be read is not told', async () => {
    const sent = await mine({}, [A[0], B[0]]);
    // Over the same coin: it can no longer happen once that one is sent.
    const dead = await mine({ amount: 2n * EVR });
    await chain.client.request(ELECTRUM_METHODS.txBroadcast, [finalTransaction(sent).rawHex]);
    chain.pay(group.script, 9n * EVR);
    const waiting = (amount: bigint) => mine({ amount });
    // These three would be told but for what the old version, or their own bytes, say of them.
    const [put, over, unread] = [await waiting(3n * EVR), await waiting(EVR / 2n), await waiting(EVR / 4n)];
    oldHeld(
      sent.record,
      dead.record,
      { ...put.record, dismissed: true },
      { ...over.record, terminalAt: '2026-05-07T00:00:00.000' },
      { ...unread.record, partialTxHex: sent.record.partialTxHex },
    );
    await state().open(ref);
    expect(state().relay).toBe('ok');
    expect(state().payments.map((p) => [p.state, !!p.review])).toEqual([
      ['sent', true],
      ['dead', true],
      ['waiting', false],
    ]);
    expect(relay.posts()).toEqual([]);
  });

  it('one that cannot be read beside a good copy of the relays writes nothing', async () => {
    const p = await proposal([B[0]]);
    const another = await proposal([B[0]], { amount: 2n * EVR });
    relay.post(p.record);
    oldHeld({ ...p.record, partialTxHex: another.record.partialTxHex });
    await state().open(ref);
    expect(only()).toMatchObject({ shared: true, state: 'waiting' });
    expect(relay.posts()).toEqual([]);
  });
});
