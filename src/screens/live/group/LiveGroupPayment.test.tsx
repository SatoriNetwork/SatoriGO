/**
 * @vitest-environment jsdom
 *
 * One payment of a shared wallet, opened from its row: read, signed, said no to and sent, over the real store and
 * engine (test/fakeGroupPayments.ts). The keys are made for this test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const wallet = vi.hoisted(() => ({
  access: null as null | (() => Promise<unknown>),
  client: null as null | { request(method: string, params: unknown[]): Promise<unknown> },
  held: null as string | null,
}));
/** What the old version kept, as the phone gives it. */
const old = vi.hoisted(() => ({ values: {} as Record<string, string> }));

vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativeMagicRecords: { read: async () => ({ values: old.values, unreadable: [] }) },
}));
vi.mock('../../../services/chain/liveWallet', async () => (await import('../../../test/fakeGroupPayments')).fakeLiveWallet(wallet));
vi.mock('../../../services/nostr/relays', async () => await import('../../../test/fakeRelays'));

import { LiveGroupPayments } from './LiveGroupPayments';
import { NavProvider } from '../LiveNav';
import type { Issue } from '../../../services/chain/assetIssue';
import { EVRMORE_MAINNET, type ChainNetwork } from '../../../services/chain/chainParams';
import { addressToScript, pubkeyToP2pkhAddress } from '../../../services/chain/keys';
import {
  finalTransaction,
  makeGroup,
  proposalIdOf,
  proposeIssue,
  reviewProposal,
  signProposal,
  type Group,
  type Review,
  type SpendRequest,
} from '../../../services/chain/multisig';
import { readP2shUtxos, txFromHex } from '../../../services/chain/p2sh';
import { serializeSignedTx, unsignedTx } from '../../../services/chain/txBuilder';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../../../services/storage';
import { useGroupList } from '../../../store/groupList';
import { useGroupPayments, type GroupDraft } from '../../../store/groupPayments';
import { liveService, useLiveStore } from '../../../store/liveStore';
import { fakeKeys, type FakeKey } from '../../../test/fakeGroups';
import { pressEveryBack, pressEveryTab, pressPhoneBack, unanswered } from '../../../test/pressBack';
import { asMember, fakeProposalRelay, fakeSpendingChain, memberProposal, type FakeProposalRelay, type FakeSpendingChain } from '../../../test/fakeGroupPayments';

const NET = EVRMORE_MAINNET;
const EVR = 100_000_000n;
const A = fakeKeys('one payment alice', 2);
const B = fakeKeys('one payment bob', 2);
const C = fakeKeys('one payment carol', 2);
const X = fakeKeys('one payment stranger', 4);
const group = makeGroup(2, [A[0].hex, B[0].hex, C[0].hex], NET);
const second = makeGroup(2, [A[0].hex, B[0].hex, X[0].hex], NET);
const payee = pubkeyToP2pkhAddress(X[1].publicKey, NET);
const another = pubkeyToP2pkhAddress(X[2].publicKey, NET);
const third = pubkeyToP2pkhAddress(X[3].publicKey, NET);
const PASSWORD = 'right password';
const short = (key: string) => `${key.slice(0, 6)}…${key.slice(-4)}`;
const REFUSAL = 'Electrum error: the transaction was rejected by network rules.\n\nmin relay fee not met\n[00] (code 1)';

let chain: FakeSpendingChain;
let relay: FakeProposalRelay;
let net: ChainNetwork;
const real = {
  draft: useGroupPayments.getState().draft,
  sign: useGroupPayments.getState().sign,
  send: useGroupPayments.getState().send,
  sayNo: useGroupPayments.getState().sayNo,
  arm: useLiveStore.getState().arm,
};

const as = (keys: readonly FakeKey[]) => asMember(wallet, chain, keys, () => net);

const proposal = (signers: FakeKey[] = [], over: Partial<SpendRequest> = {}, of: Group = group) =>
  memberProposal(chain, { group: of, to: payee, proposerPubkey: B[0].hex, ...over }, signers);

/** A payment that pays three, which this app's form never makes and any member can. */
async function paysThree(signers: FakeKey[] = [B[0]]): Promise<Review> {
  const coins = await readP2shUtxos(chain.client, group.script, NET);
  const one = await proposal();
  const tx = txFromHex(one.record.partialTxHex);
  const [pay, change] = tx.outputs;
  const hex = serializeSignedTx(
    unsignedTx(tx.inputs, [
      pay,
      { valueSats: EVR / 2n, scriptPubKey: addressToScript(another) },
      { valueSats: EVR / 4n, scriptPubKey: addressToScript(third) },
      { valueSats: change.valueSats - EVR / 2n - EVR / 4n, scriptPubKey: change.scriptPubKey },
    ]),
  ).rawHex;
  const record = { ...one.record, id: proposalIdOf(hex), partialTxHex: hex };
  let review = reviewProposal(group, record, new Map(coins.map((c) => [c.txid, chain.raws.get(c.txid)!])), NET);
  for (const s of signers) review = signProposal(review, review.record, s.privateKey);
  return review;
}

/** Another member's phone gave the relay this one. */
async function onRelay(signers: FakeKey[] = [B[0]], over: Partial<SpendRequest> = {}) {
  const p = await proposal(signers, over);
  relay.post(p.record);
  return p;
}

/** One that spends another shared wallet's coins, told as this one's: it cannot be read. */
async function unreadable(over: Partial<SpendRequest> = {}) {
  const p = await proposal([B[0]], over, second);
  relay.post({ ...p.record, p2shAddress: group.address, participantPubkeys: group.pubkeys });
}

const NAV = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };
const screenOf = (of: Group) => (
  <NavProvider value={NAV}>
    <div>
      <div className="app-frame">
        <LiveGroupPayments group={of} neverPayInto={[]} />
      </div>
    </div>
  </NavProvider>
);

const t = (id: string) => screen.getByTestId(id);
const q = (id: string) => screen.queryByTestId(id);
const loaded = () => waitFor(() => expect(useGroupPayments.getState().loading).toBe(false));
const here = (id: string) => waitFor(() => expect(q(id)).not.toBeNull());
const said = () => t('live-grouppay-one').textContent ?? '';
const rows = () => [...t('live-grouppay-one-rows').querySelectorAll('.sum-row')].map((e) => e.textContent);
const reviewSaid = () => [...t('live-channel-review').querySelectorAll('.summary-table .sum-row')].map((e) => e.textContent);
/** The buttons of the page that are there. */
const buttons = () => ['sign', 'send', 'no'].filter((name) => q(`live-grouppay-${name}`) !== null);
/** Over the page. */
const title = () => screen.getByRole('dialog').querySelector('h2')!.textContent;
const refresh = () => act(() => useGroupPayments.getState().refresh());

async function show() {
  const made = render(screenOf(group));
  await loaded();
  return made;
}
/** Back to the list, and into the first payment on it. */
function openRow() {
  if (!q('live-grouppay-open')) fireEvent.click(t('live-grouppay-done-toggle'));
  fireEvent.click(screen.getAllByTestId('live-grouppay-open')[0]);
  // The page is there: "no button" is then said of it, never of a tap that opened nothing.
  t('live-grouppay-one');
}
/** The page of the one payment the relay has, signed by `signers`. */
async function open(signers: FakeKey[] = [B[0]], over: Partial<SpendRequest> = {}) {
  const p = await onRelay(signers, over);
  const made = await show();
  openRow();
  return { p, made };
}
function tickAndType(password = PASSWORD) {
  if (t('live-channel-tick').getAttribute('aria-checked') !== 'true') fireEvent.click(t('live-channel-tick'));
  fireEvent.change(t('live-channel-password'), { target: { value: password } });
}
/** Sign or Send, from the page to the press on the review. */
function press(which: 'sign' | 'send') {
  fireEvent.click(t(`live-grouppay-${which}`));
  tickAndType();
  fireEvent.click(t('live-channel-send'));
}
function sayNo() {
  fireEvent.click(t('live-grouppay-no'));
  fireEvent.click(t('live-grouppay-no-yes'));
}
function watch<K extends 'sign' | 'send' | 'sayNo' | 'draft'>(name: K) {
  const watched = vi.fn(real[name] as (...args: never[]) => unknown);
  useGroupPayments.setState({ [name]: watched });
  return watched;
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  old.values = {};
  chain = fakeSpendingChain();
  relay = fakeProposalRelay();
  net = NET;
  vi.stubGlobal('fetch', relay.fetch);
  chain.pay(group.script, 5n * EVR);
  chain.pay(second.script, 5n * EVR);
  useLiveStore.setState({
    activeWalletId: 'w1',
    address: 'mine',
    wallets: [
      { id: 'w1', name: 'Mine', address: 'mine', network: 'mainnet', family: 'utxo' },
      { id: 'w2', name: 'Other', address: 'other', network: 'mainnet', family: 'utxo' },
      { id: 'w3', name: 'Test', address: 'test', network: 'testnet', family: 'utxo' },
    ] as never,
    requirePasswordToSend: true,
    verifyPassword: async (password: string) => password === PASSWORD,
    arm: real.arm,
  });
  useGroupList.setState({ rows: [{ address: group.address, myKeys: [A[0].hex] }] as never, added: [], hidden: [] });
  as(A);
});

afterEach(() => {
  cleanup();
  useGroupPayments.getState().close();
  useGroupPayments.setState({ draft: real.draft, sign: real.sign, send: real.send, sayNo: real.sayNo });
  useLiveStore.setState({ arm: real.arm });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the page', () => {
  it('is opened by its row, with how it stands on top in the words of the list', async () => {
    await onRelay([B[0]]);
    await show();
    const row = t('live-grouppay-open');
    expect(row.tagName).toBe('BUTTON');
    expect(row.textContent).toContain('Needs 2 signatures, has 1 · waits for you');
    fireEvent.click(row);
    expect(t('live-grouppay-one-stands').textContent).toBe('Needs 2 signatures, has 1 · waits for you');
  });

  it.each([
    ['nobody has signed', [], 'Needs 1 signature, has 0 · waits for you', 'Needs 1 signature, has 0'],
    ['the other member has', [B[0]], 'Needs 1 signature, has 1 · can be sent', 'Needs 1 signature, has 1: not you'],
  ])('where one of two members must sign and %s, says so on the row and on the page', async (_, signers, stands, value) => {
    const one = makeGroup(1, [A[0].hex, B[0].hex], NET);
    chain.pay(one.script, 5n * EVR);
    relay.post((await proposal(signers, {}, one)).record);
    render(screenOf(one));
    await loaded();
    expect(t('live-grouppay-open').textContent).toContain(stands);
    openRow();
    expect(t('live-grouppay-one-stands').textContent).toBe(stands);
    expect(rows().slice(-2)).toEqual(['Must sign1 of 2 members', `Signed${value}`]);
  });

  it('shows every line of the payment, and who has signed', async () => {
    const { p } = await open([B[0]]);
    expect(rows()).toEqual([
      'Pays1 EVR',
      `To${payee}`,
      expect.stringMatching(/^Back to the shared wallet[\d.]+ EVR$/),
      expect.stringMatching(/^Network fee0\.\d+ EVR$/),
      'Must sign2 of 3 members',
      'SignedNeeds 2 signatures, has 1: not you',
    ]);
    expect(rows()[3]).toContain(`${Number(p.feeSats) / 1e8}`);
  });

  it('says so when the others may not see all of it yet', async () => {
    const p = await proposal([B[0]]);
    await getStorage().set(`groupPayments:evrmore-mainnet:${A[0].hex}:${group.address}`, [{ record: p.record }]);
    relay.fault = 'down';
    await show();
    openRow();
    expect(t('live-grouppay-one-unshared').textContent).toBe(
      'The other members may not see all of it yet. It is kept on this phone and given again when you open this.',
    );
    relay.fault = null;
    await refresh();
    expect(q('live-grouppay-one-unshared')).toBeNull();
  });

  /** A payment `by` proposed, B's signature on it, and what the old version kept of it on this phone: A's on it too. */
  async function oldKept(by: FakeKey) {
    const p = await proposal([B[0]], { proposerPubkey: by.hex });
    const signed = signProposal(p, p.record, A[0].privateKey).record;
    old.values = { 'multisigTransactions:evrmore_mainnet': JSON.stringify({ [signed.id]: signed }) };
    return p;
  }

  it.each([
    ['one of mine that the relays lack and only the old version kept', A[0], 'down' as const, false],
    ['one the relays have, without the signature only the old version holds', B[0], 'refusing' as const, true],
  ])('says so of %s, until they have it', async (_, by, fault, theyHaveIt) => {
    const p = await oldKept(by);
    if (theyHaveIt) relay.post(p.record);
    relay.fault = fault;
    await show();
    openRow();
    expect(t('live-grouppay-one-unshared').textContent).toContain('given again when you open this.');
    relay.fault = null;
    await refresh();
    expect(q('live-grouppay-one-unshared')).toBeNull();
  });

  it('of one another member proposed, which only the old version kept here, says that they pass it on', async () => {
    await oldKept(B[0]);
    await show();
    openRow();
    const line = 'The other members may not see it yet. It is passed on when the member who proposed it opens this shared wallet in this app, unless they took it back.';
    expect(t('live-grouppay-one-unshared').textContent).toBe(line);
    await refresh();
    expect(t('live-grouppay-one-unshared').textContent).toBe(line);
    expect(relay.posts()).toEqual([]);
  });
});

describe('MONEY: what is shown is what is signed', () => {
  it('1. the review is of the bytes, whatever the words beside them say', async () => {
    const lie = `Pays 9 EVR to ${another}`;
    await open([B[0]], { description: lie });
    expect(rows().slice(0, 2)).toEqual(['Pays1 EVR', `To${payee}`]);
    expect(rows().join()).not.toContain(another);
    fireEvent.click(t('live-grouppay-sign'));
    expect(reviewSaid().slice(0, 2)).toEqual(['Pays1 EVR', `To${payee}`]);
    expect(t('live-channel-review').textContent).not.toContain(another);
  });

  it('the review before Send has every line of the bytes, and none of the words', async () => {
    await open([B[0], C[0]], { description: `Pays 9 EVR to ${another}` });
    fireEvent.click(t('live-grouppay-send'));
    expect(reviewSaid()).toEqual([
      'Pays1 EVR',
      `To${payee}`,
      expect.stringMatching(/^Back to the shared wallet[\d.]+ EVR$/),
      expect.stringMatching(/^Network fee0\.\d+ EVR$/),
      'Must sign2 of 3 members',
      'SignedNeeds 2 signatures, has 2: not you',
    ]);
    expect(t('live-channel-review').textContent).not.toContain(another);
  });

  it('a row opens its own payment, and Sign signs that one', async () => {
    const sign = watch('sign');
    await onRelay([B[0]]);
    const other = await onRelay([B[0]], { to: another, amount: 2n * EVR });
    await show();
    fireEvent.click(screen.getAllByTestId('live-grouppay-open')[1]);
    expect(rows().slice(0, 2)).toEqual(['Pays2 EVR', `To${another}`]);
    press('sign');
    await here('live-grouppay-signed');
    expect((sign.mock.calls[0] as unknown as [GroupDraft])[0].review.record.id).toBe(other.record.id);
  });

  it('2. sign() gets the very draft taken when Sign was tapped, and a refresh changes neither it nor the rows', async () => {
    const draft = watch('draft');
    const sign = watch('sign');
    const { p } = await open([B[0]]);
    fireEvent.click(t('live-grouppay-sign'));
    expect(draft).toHaveBeenCalledTimes(1);
    const taken = draft.mock.results[0].value as GroupDraft;
    const before = reviewSaid();
    // Carol signs while this review is open.
    relay.post(signProposal(p, p.record, C[0].privateKey).record);
    await refresh();
    expect(useGroupPayments.getState().payments[0].review!.signers).toHaveLength(2);
    expect(reviewSaid()).toEqual(before);
    tickAndType();
    fireEvent.click(t('live-channel-send'));
    await here('live-grouppay-signed');
    expect((sign.mock.calls[0] as unknown[])[0]).toBe(taken);
    expect(draft).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['one that waits for me', ['sign', 'no'], async () => { await onRelay([B[0]]); }],
    ['one I have signed, with no signer left', [], async () => { await onRelay([A[0]]); }],
    ['one with enough signatures', ['send'], async () => { await onRelay([B[0], C[0]]); }],
    ['one I said no to', ['sign'], async () => { relay.post({ ...(await proposal([B[0]])).record, rejectorPubkeys: [A[0].hex] }); }],
    [
      'one that was sent',
      [],
      async () => {
        const p = await onRelay([B[0], C[0]]);
        chain.accept(finalTransaction(p).rawHex);
      },
    ],
    [
      'one that is dead',
      [],
      async () => {
        await onRelay([B[0], C[0]]);
        chain.accept(finalTransaction(await proposal([B[0], C[0]], { to: another })).rawHex);
      },
    ],
    [
      'one not known yet',
      [],
      async () => {
        const p = await proposal([B[0], C[0]]);
        await getStorage().set(`groupPayments:evrmore-mainnet:${A[0].hex}:${group.address}`, [
          { record: p.record, sent: { txid: finalTransaction(p).txid, unsure: true, at: Date.now() } },
        ]);
      },
    ],
    ['one that cannot be read', [], () => unreadable()],
  ] as const)('3. %s has the buttons %j', async (_, offered, make) => {
    await make();
    await show();
    openRow();
    expect(buttons()).toEqual(offered);
  });

  it('4. a sending the network did not answer reads "Not known yet", with its ID, and no Send anywhere', async () => {
    const { p } = await open([B[0], C[0]]);
    const { txid } = finalTransaction(p);
    chain.before = (method) => {
      if (method === 'blockchain.transaction.broadcast') throw new Error('no answer');
    };
    press('send');
    await here('live-grouppay-sent');
    const last = t('live-grouppay-sent');
    expect(last.querySelector('h3')!.textContent).toBe('Not known yet');
    expect(last.textContent).toContain('The network did not answer, so it is not known yet whether this was sent.');
    expect(last.textContent).toContain('Transaction ID to look for');
    expect(t('live-grouppay-txid').textContent).toBe(txid);
    expect(screen.getByLabelText('Copy the transaction ID')).toBeTruthy();
    expect(last.textContent).not.toMatch(/nothing was/i);
    expect(q('live-grouppay-send')).toBeNull();
    expect(q('live-channel-send')).toBeNull();

    fireEvent.click(t('live-channel-done'));
    expect(t('live-grouppay-one-stands').textContent).toBe('The network has not answered yet. It may have gone through.');
    expect(t('live-grouppay-txid').textContent).toBe(txid);
    expect(buttons()).toEqual([]);

    fireEvent.click(screen.getByLabelText('Back'));
    expect(q('live-grouppay-one')).toBeNull();
    openRow();
    expect(buttons()).toEqual([]);
  });

  it('a sending the network took reads "Sent", with its ID to copy', async () => {
    const { p } = await open([B[0], C[0]]);
    press('send');
    await here('live-grouppay-sent');
    expect(t('live-grouppay-sent').querySelector('h3')!.textContent).toBe('Sent');
    expect(t('live-grouppay-txid').textContent).toBe(finalTransaction(p).txid);
    expect(screen.getByLabelText('Copy the transaction ID')).toBeTruthy();
    fireEvent.click(t('live-channel-done'));
    expect(t('live-grouppay-one-stands').textContent).toBe('Sent');
    expect(buttons()).toEqual([]);
  });

  it('5. sent by another member while my Send review is open: the review gives way, and send() cannot be reached', async () => {
    const send = watch('send');
    const { p } = await open([B[0], C[0]]);
    fireEvent.click(t('live-grouppay-send'));
    tickAndType();
    chain.accept(finalTransaction(p).rawHex);
    await refresh();
    await waitFor(() => expect(q('live-channel-review')).toBeNull());
    expect(t('live-grouppay-one-stands').textContent).toBe('Sent');
    expect(buttons()).toEqual([]);
    expect(q('live-channel-send')).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('the press', () => {
  it('5. my own sending keeps its review until the store has answered', async () => {
    await open([B[0], C[0]]);
    // The phone is slow to write down that it was sent: the store shows it sent before send() answers.
    let written = () => {};
    vi.spyOn(getStorage(), 'set').mockImplementationOnce(() => new Promise<void>((r) => (written = r)));
    press('send');
    await waitFor(() => expect(useGroupPayments.getState().payments[0].state).toBe('sent'));
    await act(async () => undefined);
    pressEveryBack();
    expect(t('live-channel-sending').textContent).toContain('Sending.');
    await act(async () => written());
    await here('live-grouppay-sent');
  });

  it('6. two taps on Send call send() once', async () => {
    const send = watch('send');
    await open([B[0], C[0]]);
    fireEvent.click(t('live-grouppay-send'));
    tickAndType();
    await act(async () => {
      fireEvent.click(t('live-channel-send'));
      fireEvent.click(t('live-channel-send'));
    });
    await here('live-grouppay-sent');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('6. two taps on the yes of Say no call sayNo() once', async () => {
    const no = watch('sayNo');
    await open([B[0]]);
    fireEvent.click(t('live-grouppay-no'));
    await act(async () => {
      fireEvent.click(t('live-grouppay-no-yes'));
      fireEvent.click(t('live-grouppay-no-yes'));
    });
    await here('live-grouppay-one-said-no');
    expect(no).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['sign', 'done', [B[0]], 'live-grouppay-signed'],
    ['sign', 'refused', [B[0]], 'live-channel-send-error'],
    ['sign', 'told that the password is wrong', [B[0]], null],
    ['send', 'done', [B[0], C[0]], 'live-grouppay-sent'],
    ['send', 'refused', [B[0], C[0]], 'live-channel-send-error'],
    ['send', 'told that the password is wrong', [B[0], C[0]], null],
  ] as const)('MONEY: %s: Back is held from the press, while the password is still being checked, and works again once it is %s', async (which, end, signers, after) => {
    const called = watch(which);
    const check = unanswered<boolean>();
    useLiveStore.setState({ verifyPassword: () => check.answer });
    await open([...signers]);
    press(which);

    pressEveryBack();
    expect(q('live-channel-review')).not.toBeNull();
    expect(screen.getByLabelText('Back')).toBeDisabled();

    if (end === 'refused') {
      wallet.access = async () => {
        throw new Error('locked');
      };
    }
    await act(async () => check.sent(end !== 'told that the password is wrong'));
    if (after) await here(after);
    else await screen.findByText('Incorrect password');
    await waitFor(() => expect(screen.getByLabelText('Back')).not.toBeDisabled());
    pressPhoneBack();
    await waitFor(() => expect(q('live-channel-review')).toBeNull());
    expect(q('live-grouppay-sent')).toBeNull();
    expect(called).toHaveBeenCalledTimes(after ? 1 : 0);
  });

  it.each(['said', 'refused'] as const)(
    'say no: the arrow, the phone\'s Back and the bottom tabs are held till it is %s',
    async (end) => {
      const openTab = vi.spyOn(NAV, 'openTab');
      const openSettings = vi.spyOn(NAV, 'openSettings');
      await open([B[0]]);
      const access = wallet.access!;
      const node = unanswered<void>();
      wallet.access = async () => {
        await node.answer;
        return access();
      };
      sayNo();

      pressEveryBack();
      pressEveryTab();
      expect(q('live-grouppay-no-ask')).not.toBeNull();
      expect(openTab).not.toHaveBeenCalled();
      expect(openSettings).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Back')).toBeDisabled();

      await act(async () => (end === 'said' ? node.sent() : node.refused(new Error('locked'))));
      await here(end === 'said' ? 'live-grouppay-one-said-no' : 'live-grouppay-no-error');
      await waitFor(() => expect(screen.getByLabelText('Back')).not.toBeDisabled());
      pressEveryTab();
      expect(openTab.mock.calls).toEqual([['assets'], ['activity'], ['network']]);
      expect(openSettings).toHaveBeenCalledTimes(1);
      // One step: the question first, where it is still asked, and then the payment's page.
      pressPhoneBack();
      expect(q('live-grouppay-no-ask')).toBeNull();
      if (end === 'refused') expect(q('live-grouppay-one')).not.toBeNull();
      else await waitFor(() => expect(q('live-grouppay-one')).toBeNull());
    },
  );

  it.each([
    ['sign', [B[0]], 'live-grouppay-signed'],
    ['send', [B[0], C[0]], 'live-grouppay-sent'],
  ] as const)('7. no %s() without the tick and the password, armed for that one try only', async (which, signers, after) => {
    const called = watch(which);
    const arm = vi.fn(real.arm);
    useLiveStore.setState({ arm });
    await open([...signers]);
    fireEvent.click(t(`live-grouppay-${which}`));
    // The right password and no tick: neither the button nor Return.
    fireEvent.change(t('live-channel-password'), { target: { value: PASSWORD } });
    await act(async () => {
      fireEvent.click(t('live-channel-send'));
      fireEvent.keyDown(t('live-channel-password'), { key: 'Enter' });
    });
    expect(called).not.toHaveBeenCalled();
    // A wrong password arms nothing.
    tickAndType('wrong');
    await act(async () => {
      fireEvent.click(t('live-channel-send'));
    });
    expect(called).not.toHaveBeenCalled();
    expect(arm).not.toHaveBeenCalledWith(true);
    expect(liveService().allowBroadcast).toBe(false);
    tickAndType();
    fireEvent.click(t('live-channel-send'));
    await here(after);
    expect(called).toHaveBeenCalledTimes(1);
    expect(arm.mock.calls).toEqual([[true], [false]]);
    expect(liveService().allowBroadcast).toBe(false);
  });

  it("8. a signature refused stays on the review with the store's words, and a second try works", async () => {
    await open([B[0]]);
    fireEvent.click(t('live-grouppay-sign'));
    wallet.access = async () => {
      throw new Error('locked');
    };
    tickAndType();
    fireEvent.click(t('live-channel-send'));
    await here('live-channel-send-error');
    expect(t('live-channel-send-error').textContent).toBe('Switch to an Evrmore wallet of yours first.');
    as(A);
    fireEvent.click(t('live-channel-send'));
    await here('live-grouppay-signed');
  });

  it("8. a sending refused stays on the review with the store's words, and a second try works", async () => {
    await open([B[0], C[0]]);
    chain.before = (method) => {
      if (method === 'blockchain.transaction.broadcast') throw new Error(REFUSAL);
    };
    press('send');
    await here('live-channel-send-error');
    expect(t('live-channel-send-error').textContent).toBe('The network did not take it, so nothing was sent. The reason it gave: min relay fee not met');
    chain.before = () => undefined;
    fireEvent.click(t('live-channel-send'));
    await here('live-grouppay-sent');
  });

  it('a sending refused because another payment used its coins: the page shows, with why on top', async () => {
    await open([B[0], C[0]]);
    const other = finalTransaction(await proposal([B[0], C[0]], { to: another }));
    fireEvent.click(t('live-grouppay-send'));
    tickAndType();
    // This phone has not seen it yet.
    chain.accept(other.rawHex);
    fireEvent.click(t('live-channel-send'));
    await here('live-grouppay-one-message');
    expect(t('live-grouppay-one-message').textContent).toMatch(/^The network did not take it, so nothing was sent\./);
    expect(q('live-channel-review')).toBeNull();
    expect(t('live-grouppay-one-stands').textContent).toBe('Can no longer happen: another one used its coins');
    expect(buttons()).toEqual([]);
  });

  it('sent by another member while the password was checked: the page shows, with that on top', async () => {
    const { p } = await open([B[0], C[0]]);
    let checked: (right: boolean) => void = () => {};
    useLiveStore.setState({ verifyPassword: () => new Promise<boolean>((r) => (checked = r)) });
    press('send');
    chain.accept(finalTransaction(p).rawHex);
    await refresh();
    await act(async () => checked(true));
    await here('live-grouppay-one-message');
    expect(t('live-grouppay-one-message').textContent).toBe('This was already sent.');
    expect(t('live-grouppay-one-stands').textContent).toBe('Sent');
    expect(q('live-channel-review')).toBeNull();
  });

  it('after a refused try, a sending by another member still closes the review', async () => {
    const { p } = await open([B[0], C[0]]);
    chain.before = (method) => {
      if (method === 'blockchain.transaction.broadcast') throw new Error(REFUSAL);
    };
    press('send');
    await here('live-channel-send-error');
    chain.accept(finalTransaction(p).rawHex);
    await refresh();
    expect(q('live-channel-review')).toBeNull();
    expect(t('live-grouppay-one-stands').textContent).toBe('Sent');
  });

  it('says it when the chain could not be read', async () => {
    await open([B[0]]);
    chain.down = true;
    await refresh();
    expect(t('live-grouppay-one-problem').textContent).toBe(
      'The shared wallet could not be read from the network. Check your connection and try again.',
    );
  });

  it.each([
    ['sign', [B[0]]],
    ['send', [B[0], C[0]]],
  ] as const)('8. %s: something changed goes back to the page with the message', async (which, signers) => {
    await open([...signers]);
    fireEvent.click(t(`live-grouppay-${which}`));
    // The store is asked of another wallet's keys than the payment was drawn with.
    as(B);
    tickAndType();
    fireEvent.click(t('live-channel-send'));
    await here('live-grouppay-one-message');
    expect(t('live-grouppay-one-message').textContent).toBe('Something changed since this was drawn. Check it again.');
    expect(q('live-channel-review')).toBeNull();
  });

  it('9. one that cannot be read: the reason, no amount, no button', async () => {
    await unreadable({ description: 'Rent, 5 EVR' });
    await show();
    openRow();
    expect(t('live-grouppay-one-stands').textContent).toBe('A payment that cannot be read');
    expect(said()).toContain('It spends coins this shared wallet does not have.');
    expect(said()).not.toContain('EVR');
    expect(q('live-grouppay-one-rows')).toBeNull();
    expect(buttons()).toEqual([]);
  });

  const CHANGES = [
    ['the wallet', () => useLiveStore.setState({ activeWalletId: 'w2', address: 'other' })],
    ['the network', () => useLiveStore.setState({ activeWalletId: 'w3' })],
    ['the shared wallet', null],
  ] as const;
  const PLACES = [
    ['the page', [B[0]], () => {}],
    ['the review to sign', [B[0]], () => fireEvent.click(t('live-grouppay-sign'))],
    ['the review to send', [B[0], C[0]], () => fireEvent.click(t('live-grouppay-send'))],
    ['the no being asked', [B[0]], () => fireEvent.click(t('live-grouppay-no'))],
  ] as const;

  describe.each(PLACES)('10. on %s', (_, signers, go) => {
    it.each(CHANGES)('%s changed: it is gone, and nothing can be signed or sent', async (__, change) => {
      const calls = [watch('sign'), watch('send'), watch('sayNo')];
      const { made } = await open([...signers]);
      go();
      await act(async () => {
        if (change) change();
        else made.rerender(screenOf(second));
      });
      for (const id of ['live-grouppay-one', 'live-channel-review', 'live-channel-send', 'live-grouppay-no-yes']) {
        expect(q(id)).toBeNull();
      }
      for (const call of calls) expect(call).not.toHaveBeenCalled();
      await loaded();
    });
  });
});

describe('what came of it', () => {
  it('signed: the last screen of a new payment, and Done leads to the list', async () => {
    await open([B[0]]);
    press('sign');
    await here('live-grouppay-signed');
    expect(t('live-grouppay-signed').querySelector('h3')!.textContent).toBe('Signed');
    expect(t('live-grouppay-signed-next').textContent).toBe('It can now be sent, on this shared wallet\'s page.');
    fireEvent.click(t('live-channel-done'));
    expect(q('live-grouppay-one')).toBeNull();
    expect(t('live-grouppay-waiting').textContent).toContain('Needs 2 signatures, has 2 · can be sent');
  });

  it('while it signs it says it is signing', async () => {
    useGroupPayments.setState({ sign: () => new Promise(() => undefined) });
    await open([B[0]]);
    press('sign');
    await here('live-channel-sending');
    expect(t('live-channel-sending').textContent).toBe('Signing, and telling the other members. Keep this open.');
  });

  it('a no is asked once, with no password, and can be taken back before it is said', async () => {
    const no = watch('sayNo');
    await open([B[0]]);
    fireEvent.click(t('live-grouppay-no'));
    expect(t('live-grouppay-no-ask').textContent).toContain(
      'Say no to this? The other members see that you did. It does not stop it: if enough of them sign, it can still be sent.',
    );
    expect(q('live-channel-password')).toBeNull();
    fireEvent.click(t('live-grouppay-no-back'));
    expect(q('live-grouppay-no-ask')).toBeNull();
    expect(no).not.toHaveBeenCalled();
    sayNo();
    await here('live-grouppay-one-said-no');
    expect(t('live-grouppay-one-said-no').textContent).toBe('Said no: you. A no does not stop it.');
    expect(q('live-grouppay-one-message')).toBeNull();
    expect(buttons()).toEqual(['sign']);
  });

  // "A no does not stop it." is true of one that still waits, and of no other.
  it.each([
    ['one that waits', 'Said no: you. A no does not stop it.', 'Needs 2 signatures, has 1', () => {}],
    ['one that was sent', 'Said no: you.', 'Sent', (p: Review) => void chain.accept(finalTransaction(signProposal(p, p.record, C[0].privateKey)).rawHex)],
    [
      'one that can no longer happen',
      'Said no: you.',
      'Can no longer happen: another one used its coins',
      async () => void chain.accept(finalTransaction(await proposal([B[0], C[0]], { to: another })).rawHex),
    ],
  ])('my no, on %s', async (_what, line, stands, becomes: (p: Review) => unknown) => {
    const { p } = await open([B[0]]);
    sayNo();
    await here('live-grouppay-one-said-no');
    await becomes(p);
    await refresh();
    expect(t('live-grouppay-one-stands').textContent).toBe(stands);
    expect(t('live-grouppay-one-said-no').textContent).toBe(line);
  });

  it('Back while a no is being asked takes the question away, one step, and leaves the payment open', async () => {
    await open([B[0]]);
    fireEvent.click(t('live-grouppay-no'));
    fireEvent.click(t('live-safe-back'));
    expect(q('live-grouppay-no-ask')).toBeNull();
    expect(q('live-grouppay-one')).not.toBeNull();
    fireEvent.click(t('live-safe-back'));
    await waitFor(() => expect(q('live-grouppay-one')).toBeNull());
  });

  it('11. the note that comes with a signature is shown', async () => {
    await open([B[0]]);
    relay.fault = 'down';
    press('sign');
    await here('live-grouppay-signed');
    expect(t('live-grouppay-signed').querySelector('h3')!.textContent).toBe('Signed, waiting to reach the others');
    expect(t('live-grouppay-signed-note').textContent).toContain('It could not be sent to the others, so they do not see it yet.');
  });

  it('11. the note that comes with a no is shown, where the question stood: under the payment', async () => {
    await open([B[0]]);
    relay.fault = 'down';
    sayNo();
    await here('live-grouppay-no-answer');
    expect(t('live-grouppay-no-answer').textContent).toContain('It could not be sent to the others, so they do not see it yet.');
    expect(q('live-grouppay-no-ask')).toBeNull();
    // At the foot, where the button that was pressed is: on a long page what is drawn over the lines is out of sight.
    expect(t('live-grouppay-one-rows').compareDocumentPosition(t('live-grouppay-no-answer')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a no refused is said where it was asked, to try again', async () => {
    await open([B[0]]);
    wallet.access = async () => {
      throw new Error('locked');
    };
    sayNo();
    await here('live-grouppay-no-error');
    expect(t('live-grouppay-no-error').textContent).toContain('Switch to an Evrmore wallet of yours first.');
    as(A);
    fireEvent.click(t('live-grouppay-no-yes'));
    await here('live-grouppay-one-said-no');
  });

  it('12. the words sent with it and the no are named as what they are, never among the lines of the review', async () => {
    const { p } = await open([B[0]]);
    relay.post({ ...p.record, description: 'the words with it', rejectorPubkeys: [C[0].hex] });
    await refresh();
    expect(t('live-grouppay-one-words').textContent).toBe(
      'Words sent with itthe words with itAny member can write these. What it does is above.',
    );
    expect(t('live-grouppay-one-said-no').textContent).toBe(`Said no: another member (${short(C[0].hex)}). A no does not stop it.`);
    expect(rows().join()).not.toMatch(/words|Said no/);
    fireEvent.click(t('live-grouppay-sign'));
    expect(t('live-channel-review').textContent).not.toMatch(/words with it|Said no/);
  });

  it('13. MONEY: with more than one paid, the tick says how many, for a signature', async () => {
    relay.post((await paysThree([B[0]])).record);
    await show();
    openRow();
    expect(rows().filter((line) => line!.startsWith('Pays'))).toHaveLength(3);
    fireEvent.click(t('live-grouppay-sign'));
    expect(t('live-channel-tick').textContent).toBe(
      'This makes 3 payments. I have checked each one and its amount. Once you sign, your signature cannot be taken back.',
    );
  });

  it('13. MONEY: and for a sending', async () => {
    relay.post((await paysThree([B[0], C[0]])).record);
    await show();
    openRow();
    fireEvent.click(t('live-grouppay-send'));
    expect(t('live-channel-tick').textContent).toBe(
      'This makes 3 payments. I have checked each one and its amount. What is sent cannot be taken back.',
    );
  });

  it('with one paid, the tick to send is in the words for one', async () => {
    await open([B[0], C[0]]);
    fireEvent.click(t('live-grouppay-send'));
    expect(t('live-channel-tick').textContent).toBe(
      'I have checked what is paid and to whom. What is sent cannot be taken back.',
    );
  });
});

describe('one that makes or changes an asset', () => {
  const NEW: Issue = { type: 'new', name: 'NEWCOIN', amountSats: 1000n * EVR, units: 0, reissuable: true };
  const MORE: Issue = { type: 'reissue', name: 'ABC', addSats: 5n * EVR, units: 0, oldUnits: 0, supplySats: 1000n * EVR, reissuable: true };
  const LOCK: Issue = { ...MORE, addSats: 0n, reissuable: false };
  const TAKEN = 'The name NEWCOIN is already taken.';
  /** What the chain says of ABC, with `there` of it. */
  const abc = (there: bigint) => {
    chain.assets.ABC = { divisions: 0, sats_in_circulation: Number(there * EVR), reissuable: 1, has_ipfs: 0 };
  };
  /** Somebody else makes an asset of the name NEWCOIN. */
  const take = () => {
    chain.assets.NEWCOIN = { divisions: 0, sats_in_circulation: 1e8, reissuable: 0, has_ipfs: 0 };
  };

  /** The page of what another member's phone asks of the shared wallet, which holds ABC! and enough EVR for any burn. */
  async function openAsked(issue: Issue, signers: FakeKey[] = [B[0]], meanwhile = () => {}) {
    chain.pay(group.script, 600n * EVR, { 'ABC!': EVR });
    abc(1000n);
    const coins = await readP2shUtxos(chain.client, group.script, NET);
    const record = proposeIssue({ group, coins, issue, satPerByte: 1100n, proposerPubkey: B[0].hex, createdAt: new Date('2026-05-06T07:08:09Z'), net: NET });
    let p = reviewProposal(group, record, new Map(coins.map((c) => [c.txid, chain.raws.get(c.txid)!])), NET);
    for (const s of signers) p = signProposal(p, p.record, s.privateKey);
    relay.post(p.record);
    await show();
    // Between the list's reading and the tap on the row.
    meanwhile();
    openRow();
    // The page asks again.
    await loaded();
    return p;
  }

  const ofMore = (now: string, after: string) => [
    'ChangesABC',
    `There are now${now}`,
    'How many more5',
    `After this${after}`,
    'Decimal placesNone',
    'Can be changed laterYes',
    'Destroyed for good100 EVR',
    expect.stringMatching(/^Network fee0\.\d+ EVR$/),
    'Arrives inThe shared wallet',
    expect.stringMatching(/^Back to the shared wallet[\d.]+ EVR$/),
    'Must sign2 of 3 members',
    'SignedNeeds 2 signatures, has 1: not you',
  ];

  it('is titled by it on its row, its page and the page\'s name for a screen reader, and says nothing of whom it pays', async () => {
    await openAsked(NEW);
    expect(title()).toBe('Makes NEWCOIN');
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Makes NEWCOIN');
    expect(t('live-grouppay-open').textContent).toBe('Makes NEWCOINNeeds 2 signatures, has 1 · waits for you');
  });

  it('one that only pays is as it was: titled "Payment", with no warning', async () => {
    await open([B[0], C[0]]);
    expect(title()).toBe('Payment');
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Payment');
    expect(q('live-grouppay-one-why')).toBeNull();
    fireEvent.click(t('live-grouppay-send'));
    expect(q('live-channel-review-warning')).toBeNull();
  });

  it('has the lines of the asset, by what the chain says of it now', async () => {
    await openAsked(MORE);
    expect(rows()).toEqual(ofMore('1,000', '1,005'));
    abc(2000n);
    await refresh();
    expect(rows()).toEqual(ofMore('2,000', '2,005'));
  });

  it.each([
    ['sign', [B[0]], 'Once you sign, your signature cannot be taken back.', 'Needs 2 signatures, has 1: not you'],
    ['send', [B[0], C[0]], 'What is sent cannot be taken back.', 'Needs 2 signatures, has 2: not you'],
  ] as const)('MONEY: the review to %s has those lines and that tick, and what the chain says now', async (which, signers, final, signed) => {
    await openAsked(MORE, [...signers]);
    const of = (now: string, after: string) => [...ofMore(now, after).slice(0, -1), `Signed${signed}`];
    fireEvent.click(t(`live-grouppay-${which}`));
    expect(reviewSaid()).toEqual(of('1,000', '1,005'));
    expect(t('live-channel-tick').textContent).toBe(`I understand that 100 EVR is destroyed for good and cannot be returned. ${final}`);
    expect(q('live-channel-review-warning')).toBeNull();
    abc(2000n);
    await refresh();
    expect(reviewSaid()).toEqual(of('2,000', '2,005'));
  });

  it.each([
    ['sign', [B[0]]],
    ['send', [B[0], C[0]]],
  ] as const)('MONEY: a lock says so above the lines of the review to %s', async (which, signers) => {
    await openAsked(LOCK, [...signers]);
    fireEvent.click(t(`live-grouppay-${which}`));
    expect(t('live-channel-review-warning').textContent).toBe('After this nobody can ever make more of ABC, or change it.');
  });

  it('keeps every line on the review while its own sending is written down', async () => {
    await openAsked(MORE, [B[0], C[0]]);
    let written = () => {};
    vi.spyOn(getStorage(), 'set').mockImplementationOnce(() => new Promise<void>((r) => (written = r)));
    press('send');
    await waitFor(() => expect(useGroupPayments.getState().payments[0].state).toBe('sent'));
    await act(async () => undefined);
    expect(reviewSaid()).toContain('After this1,005');
    await act(async () => written());
    await here('live-grouppay-sent');
    expect(title()).toBe('Changes ABC');
  });

  it.each([
    [1, [B[0]], ['sign', 'no']],
    [2, [B[0], C[0]], ['send']],
  ] as const)('MONEY: one that cannot be done now says why over its lines, has no Sign and no Send, and is asked about again (%i signed)', async (signed, signers, after) => {
    take();
    await openAsked(NEW, [...signers]);
    expect(t('live-grouppay-one-stands').textContent).toBe(`Needs 2 signatures, has ${signed} · cannot be done now`);
    expect(t('live-grouppay-one-why').textContent).toBe(`${TAKEN}Check again`);
    expect(t('live-grouppay-one-why').compareDocumentPosition(t('live-grouppay-one-rows')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(buttons()).toEqual([]);
    delete chain.assets.NEWCOIN;
    fireEvent.click(t('live-grouppay-one-why-again'));
    await waitFor(() => expect(q('live-grouppay-one-why')).toBeNull());
    expect(buttons()).toEqual(after);
  });

  it.each([
    ['sign', [B[0]]],
    ['send', [B[0], C[0]]],
  ] as const)('MONEY: a review to %s that is open when it can no longer be done gives way to the page', async (which, signers) => {
    const called = watch(which);
    await openAsked(NEW, [...signers]);
    fireEvent.click(t(`live-grouppay-${which}`));
    tickAndType();
    take();
    await refresh();
    expect(q('live-channel-review')).toBeNull();
    expect(q('live-channel-send')).toBeNull();
    expect(t('live-grouppay-one-why').textContent).toContain(TAKEN);
    expect(buttons()).toEqual([]);
    expect(called).not.toHaveBeenCalled();
  });

  it('MONEY: found while the password is checked, nothing leaves and the page says why once', async () => {
    await openAsked(NEW, [B[0], C[0]]);
    const check = unanswered<boolean>();
    useLiveStore.setState({ verifyPassword: () => check.answer });
    press('send');
    take();
    await refresh();
    await act(async () => check.sent(true));
    await act(async () => undefined);
    expect(chain.calls.some((c) => c.method === 'blockchain.transaction.broadcast')).toBe(false);
    expect(q('live-channel-review')).toBeNull();
    expect(q('live-grouppay-one-message')).toBeNull();
    expect(said().split(TAKEN)).toHaveLength(2);
    expect(liveService().allowBroadcast).toBe(false);
  });

  it('a sending the network refuses because the name was taken meanwhile leaves the review, with both said', async () => {
    await openAsked(NEW, [B[0], C[0]]);
    chain.before = (method) => {
      if (method !== 'blockchain.transaction.broadcast') return;
      take();
      throw new Error(REFUSAL);
    };
    press('send');
    await here('live-grouppay-one-message');
    // Why stands below in plain words: the network's own are left out.
    expect(t('live-grouppay-one-message').textContent).toBe('The network did not take it, so nothing was sent.');
    expect(t('live-grouppay-one-why').textContent).toContain(TAKEN);
    expect(q('live-channel-review')).toBeNull();
    expect(buttons()).toEqual([]);
  });

  it.each([
    ['sign', [B[0]], 'live-grouppay-signed'],
    ['send', [B[0], C[0]], 'live-grouppay-sent'],
  ] as const)('what came of it to %s is titled the same', async (which, signers, after) => {
    await openAsked(NEW, [...signers]);
    press(which);
    await here(after);
    expect(title()).toBe('Makes NEWCOIN');
  });

  it.each([
    ['sign', [B[0]]],
    ['send', [B[0], C[0]]],
  ] as const)('one opened once the server has gone has no %s and says why, and has it back by "Check again"', async (which, signers) => {
    await openAsked(NEW, [...signers], () => {
      chain.before = () => {
        throw new Error('connection lost');
      };
    });
    await here('live-grouppay-one-why');
    expect(t('live-grouppay-one-why').textContent).toContain('NEWCOIN could not be looked up. Check your connection and try again.');
    expect(buttons()).toEqual([]);
    chain.before = () => undefined;
    fireEvent.click(t('live-grouppay-one-why-again'));
    await here(`live-grouppay-${which}`);
    expect(q('live-grouppay-one-why')).toBeNull();
  });

  it('one signed while the read its page began is under way stays signed when that read ends', async () => {
    const p = await openAsked(MORE);
    fireEvent.click(screen.getByLabelText('Back'));
    // The page's own read, as it opens: the relays do not answer yet, and the coins it asked for come late.
    let relaysAnswer = () => {};
    const relaysWait = new Promise<void>((resolve) => (relaysAnswer = resolve));
    relay.onCall = (call) => ('read' in call ? relaysWait : undefined);
    let coinsCome = () => {};
    const coinsWait = new Promise<void>((resolve) => (coinsCome = resolve));
    let taken = false;
    chain.after = async (method) => {
      if (taken || method !== 'blockchain.scripthash.listunspent') return;
      taken = true;
      await coinsWait;
    };
    openRow();
    await waitFor(() => expect(taken).toBe(true));
    press('sign');
    await here('live-grouppay-signed');
    await act(async () => {
      coinsCome();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    fireEvent.click(t('live-channel-done'));
    const signed = useGroupPayments.getState().payments.find((x) => x.id === p.record.id)!;
    expect(signed.signer).toBeNull();
    expect(q('live-grouppay-sign')).toBeNull();
    await act(async () => {
      relaysAnswer();
    });
    await loaded();
    expect(q('live-grouppay-sign')).toBeNull();
  });

  it('one that is sent keeps its title, with the lines of its bytes and nothing to do', async () => {
    const p = await openAsked(MORE, [B[0], C[0]]);
    chain.accept(finalTransaction(p).rawHex);
    await refresh();
    expect(title()).toBe('Changes ABC');
    expect(rows()).toContain('Decimal placesAs they are');
    expect(rows().join()).not.toContain('There are now');
    expect(q('live-grouppay-one-why')).toBeNull();
    expect(buttons()).toEqual([]);
  });
});

describe('two that wait and spend a same coin', () => {
  const ONE_OF_TWO = 'Another one that is waiting uses the same coins: only one of the two can happen.';
  const NEW: Issue = { type: 'new', name: 'NEWCOIN', amountSats: 1000n * EVR, units: 0, reissuable: true };
  const MORE: Issue = { type: 'reissue', name: 'ABC', addSats: 5n * EVR, units: 0, oldUnits: 0, supplySats: 1000n * EVR, reissuable: true };
  const coinsOfGroup = () => readP2shUtxos(chain.client, group.script, NET);

  /** Told to the relays: what another member's phone makes of an asset, on `coins`. */
  async function asks(issue: Issue, coins: Awaited<ReturnType<typeof coinsOfGroup>>) {
    const record = proposeIssue({ group, coins, issue, satPerByte: 1100n, proposerPubkey: B[0].hex, createdAt: new Date('2026-05-06T07:08:09Z'), net: NET });
    relay.post(reviewProposal(group, record, new Map(coins.map((c) => [c.txid, chain.raws.get(c.txid)!])), NET).record);
  }
  /** What the page of each row says of another, row by row. */
  async function onEachPage() {
    const seen: (string | null)[] = [];
    for (let i = 0; i < screen.getAllByTestId('live-grouppay-open').length; i++) {
      fireEvent.click(screen.getAllByTestId('live-grouppay-open')[i]);
      t('live-grouppay-one');
      seen.push(q('live-grouppay-one-rival')?.textContent ?? null);
      fireEvent.click(t('live-safe-back'));
      await waitFor(() => expect(q('live-grouppay-one')).toBeNull());
    }
    return seen;
  }

  it('MONEY: the page of each says only one of them can happen', async () => {
    await onRelay([B[0]]);
    await onRelay([B[0]], { to: another });
    await show();
    expect(await onEachPage()).toEqual([ONE_OF_TWO, ONE_OF_TWO]);
  });

  it('says nothing where no coin is shared', async () => {
    chain.pay(group.script, 5n * EVR);
    const [first, next] = await coinsOfGroup();
    await onRelay([B[0]], { coins: [first] });
    await onRelay([B[0]], { coins: [next], to: another });
    await show();
    expect(await onEachPage()).toEqual([null, null]);
  });

  it('goes by the coins their bytes spend, not by names: two that make an asset of one name on coins of their own say nothing', async () => {
    chain.pay(group.script, 600n * EVR);
    chain.pay(group.script, 600n * EVR);
    const [, one, two] = await coinsOfGroup();
    await asks(NEW, [one]);
    await asks({ ...NEW, amountSats: 2000n * EVR }, [two]);
    await show();
    expect(await onEachPage()).toEqual([null, null]);
  });

  it('says it where the owner token alone is shared', async () => {
    chain.pay(group.script, 600n * EVR, { 'ABC!': EVR });
    chain.pay(group.script, 600n * EVR);
    chain.assets.ABC = { divisions: 0, sats_in_circulation: 1000e8, reissuable: 1, has_ipfs: 0 };
    const coins = await coinsOfGroup();
    const token = coins.find((c) => c.assetName === 'ABC!')!;
    const [, one, two] = coins.filter((c) => !c.assetName);
    await asks(MORE, [token, one]);
    await asks({ type: 'new', name: 'ABC/SUB', amountSats: 10n * EVR, units: 0, reissuable: true }, [token, two]);
    await show();
    expect(await onEachPage()).toEqual([ONE_OF_TWO, ONE_OF_TWO]);
  });

  it('counts only what still waits: once one is sent, neither it nor the one it ended says it', async () => {
    const paid = await onRelay([B[0], C[0]]);
    await onRelay([B[0], C[0]], { to: another });
    chain.accept(finalTransaction(paid).rawHex);
    await show();
    fireEvent.click(t('live-grouppay-done-toggle'));
    expect(await onEachPage()).toEqual([null, null]);
  });
});
