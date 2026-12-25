/**
 * @vitest-environment jsdom
 *
 * The screen of a shared wallet's payments over the real store and engine, with the relays stood in for
 * and an Electrum server whose coins can be spent (test/fakeGroupPayments.ts). What the store reports is also put in
 * it directly, to see that the screen says it. The keys are made for this test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const wallet = vi.hoisted(() => ({
  access: null as null | (() => Promise<unknown>),
  client: null as null | { request(method: string, params: unknown[]): Promise<unknown> },
  held: null as string | null,
}));
const magic = vi.hoisted(() => ({ unreadable: [] as string[] }));
/** The phone's side of the alerts; none but in their own tests. */
const phone = vi.hoisted(() => ({ alerts: null as unknown }));

vi.mock('../../../services/nostr/relays', async () => await import('../../../test/fakeRelays'));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativeMagicRecords: { read: async () => ({ values: {}, unreadable: magic.unreadable }) },
  get nativeAlerts() {
    return phone.alerts;
  },
}));
vi.mock('../../../services/chain/liveWallet', async () => (await import('../../../test/fakeGroupPayments')).fakeLiveWallet(wallet));

import { LiveGroupPayments } from './LiveGroupPayments';
import { NavProvider } from '../LiveNav';
import { liveServers, runCheck, type CheckState } from '../../../services/alerts/run';
import type { Watch } from '../../../services/alerts/watch';
import { EVRMORE_MAINNET, EVRMORE_TESTNET, type ChainNetwork } from '../../../services/chain/chainParams';
import { pubkeyToP2pkhAddress } from '../../../services/chain/keys';
import {
  finalTransaction,
  makeGroup,
  type Group,
  type Review,
  type SpendRequest,
} from '../../../services/chain/multisig';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../../../services/storage';
import { BROUGHT_COPIES } from '../../../services/magicRecords';
import { useGroupPayments, type GroupPayment } from '../../../store/groupPayments';
import { useLiveStore } from '../../../store/liveStore';
import { fakeKeys, type FakeKey } from '../../../test/fakeGroups';
import { asMember, fakeProposalRelay, fakeSpendingChain, memberProposal, type FakeProposalRelay, type FakeSpendingChain } from '../../../test/fakeGroupPayments';
import { fakeRelays, readNotes } from '../../../test/fakeRelays';

const NET = EVRMORE_MAINNET;
const EVR = 100_000_000n;
const A = fakeKeys('pay screens alice', 2);
const B = fakeKeys('pay screens bob', 2);
const C = fakeKeys('pay screens carol', 2);
const X = fakeKeys('pay screens stranger', 3);
const group = makeGroup(2, [A[0].hex, B[0].hex, C[0].hex], NET);
const second = makeGroup(2, [A[0].hex, B[0].hex, X[0].hex], NET);
const payee = pubkeyToP2pkhAddress(X[1].publicKey, NET);
const another = pubkeyToP2pkhAddress(X[2].publicKey, NET);
const ends = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

let chain: FakeSpendingChain;
let relay: FakeProposalRelay;
let net: ChainNetwork;

const as = (keys: readonly FakeKey[]) => asMember(wallet, chain, keys, () => net);

const proposal = (signers: FakeKey[] = [], over: Partial<SpendRequest> = {}, of: Group = group) =>
  memberProposal(chain, { group: of, to: payee, proposerPubkey: B[0].hex, ...over }, signers);
/** Another member's phone gave the relay this one. */
const onRelay = async (signers: FakeKey[] = [B[0]], over: Partial<SpendRequest> = {}, of: Group = group) => {
  const p = await proposal(signers, over, of);
  relay.post(p.record);
  return p;
};

const t = (id: string) => screen.getByTestId(id);
const q = (id: string) => screen.queryByTestId(id);
const rows = () => screen.queryAllByTestId('live-grouppay-row');
const said = () => t('live-grouppay').textContent ?? '';
const loaded = () => waitFor(() => expect(useGroupPayments.getState().loading).toBe(false));
/** The store reports this; the screen is asked to say it. */
const reports = (what: Partial<ReturnType<typeof useGroupPayments.getState>>) => act(() => useGroupPayments.setState(what));
const ONE_UNREAD = 'One payment the old version kept on this phone could not be read, and is not shown. It may be of this shared wallet.';
const TWO_UNREAD = '2 payments the old version kept on this phone could not be read, and are not shown. They may be of this shared wallet.';
const NOT_ALL_READ = 'What the old version kept on this phone could not all be read. A payment of this shared wallet may be missing.';

async function show(neverPayInto: string[] = []) {
  const made = render(<LiveGroupPayments group={group} neverPayInto={neverPayInto} />);
  await loaded();
  return made;
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  chain = fakeSpendingChain();
  relay = fakeProposalRelay();
  net = NET;
  magic.unreadable = [];
  vi.stubGlobal('fetch', relay.fetch);
  chain.pay(group.script, 5n * EVR);
  chain.pay(second.script, 5n * EVR);
  useLiveStore.setState({
    activeWalletId: 'w1',
    address: 'mine',
    wallets: [{ id: 'w1', name: 'Mine', address: 'mine', network: 'mainnet', family: 'utxo' }] as never,
  });
  as(A);
});

afterEach(() => {
  cleanup();
  useGroupPayments.getState().close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('what is opened, and for which wallet', () => {
  /** The store's open(), watched. */
  function watched() {
    const real = useGroupPayments.getState().open;
    const open = vi.fn(real);
    useGroupPayments.setState({ open });
    return { open, unwatch: () => useGroupPayments.setState({ open: real }) };
  }

  it('the shared wallets that can never pay out reach open() as the page gives them', async () => {
    const { open, unwatch } = watched();
    await show(['never one', 'never two']);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]).toEqual([{ group, neverPayInto: ['never one', 'never two'] }]);
    unwatch();
  });

  const to = (other: Partial<Parameters<typeof useLiveStore.setState>[0] & object>) => () => useLiveStore.setState(other);
  it.each([
    ['another wallet', to({ activeWalletId: 'w2', wallets: [{ id: 'w2', network: 'mainnet', family: 'utxo' }] as never }), group],
    ['another network', () => {
      net = EVRMORE_TESTNET;
      useLiveStore.setState({ wallets: [{ id: 'w1', network: 'testnet', family: 'utxo' }] as never });
    }, group],
    ['another shared wallet', () => {}, second],
  ] as const)('%s opens it again, and nothing of the old one stays', async (_, change, next) => {
    await onRelay([B[0]], { amount: 3n * EVR });
    const paid = await proposal([A[0], B[0]], { to: another });
    relay.post(paid.record);
    chain.accept(finalTransaction(paid).rawHex);
    const { open, unwatch } = watched();
    const { rerender } = await show();
    fireEvent.click(t('live-grouppay-done-toggle'));
    expect(said()).toContain('3 EVR');

    act(() => change());
    rerender(<LiveGroupPayments group={next} neverPayInto={[]} />);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[1][0].group.address).toBe(next.address);
    // At once, before anything is read again.
    expect(rows()).toHaveLength(0);
    expect(said()).not.toContain('3 EVR');
    await loaded();
    expect(q('live-grouppay-txid')).toBeNull();
    unwatch();
  });
});

describe('the payments', () => {
  it('a waiting one says to whom, how much of what, how many have signed and that it waits for me', async () => {
    await onRelay([B[0]]);
    await show();
    const row = within(t('live-grouppay-waiting')).getByTestId('live-grouppay-row');
    expect(row.textContent).toContain(`1 EVR to ${ends(payee)}`);
    expect(row.textContent).toContain('Needs 2 signatures, has 1 · waits for you');
    expect(said()).not.toContain('No payment is waiting');
  });

  it('one I signed does not wait for me', async () => {
    await onRelay([A[0]]);
    await show();
    expect(rows()[0].textContent).toContain('Needs 2 signatures, has 1');
    expect(rows()[0].textContent).not.toContain('waits for you');
  });

  it('one I said no to does not wait for me', async () => {
    const p = await proposal([B[0]]);
    relay.post({ ...p.record, rejectorPubkeys: [A[0].hex] });
    await show();
    expect(rows()[0].textContent).toContain('Needs 2 signatures, has 1');
    expect(rows()[0].textContent).not.toContain('waits for you');
  });

  it('one with enough signatures can be sent and does not wait for me', async () => {
    await onRelay([B[0], C[0]]);
    await show();
    expect(rows()[0].textContent).toContain('Needs 2 signatures, has 2 · can be sent');
    expect(rows()[0].textContent).not.toContain('waits for you');
  });

  it('what was sent and what can no longer happen are closed until opened; the sent one has its transaction ID', async () => {
    const paid = await proposal([A[0], B[0]]);
    const lost = await proposal([B[0]], { to: another, amount: 2n * EVR });
    relay.post(paid.record);
    relay.post(lost.record);
    const { txid, rawHex } = finalTransaction(paid);
    chain.accept(rawHex);
    await show();
    expect(rows()).toHaveLength(0);
    expect(t('live-grouppay-done-toggle').textContent).toContain('(2)');
    fireEvent.click(t('live-grouppay-done-toggle'));
    expect(rows().map((r) => r.textContent)).toEqual([expect.stringContaining('Sent'), expect.stringContaining('Can no longer happen')]);
    expect(within(rows()[0]).getByTestId('live-grouppay-txid').textContent).toBe(txid);
    expect(within(rows()[1]).queryByTestId('live-grouppay-txid')).toBeNull();
  });

  it('one that is maybe sent says the network has not answered, never "sent" and never "nothing was sent"', async () => {
    const p = await proposal([A[0], B[0]]);
    await getStorage().set(`groupPayments:evrmore-mainnet:${A[0].hex}:${group.address}`, [
      { record: p.record, sent: { txid: finalTransaction(p).txid, unsure: true, at: Date.now() } },
    ]);
    await show();
    const row = within(t('live-grouppay-unsure')).getByTestId('live-grouppay-row');
    expect(row.textContent).toContain('The network has not answered yet. It may have gone through.');
    // The heading says that it is not known; the row under it does not say the same again.
    expect(row.textContent).not.toContain('Not known yet');
    expect(t('live-grouppay-unsure').textContent).toContain('Not known yet (1)');
    expect(said()).not.toMatch(/\bsent\b/i);
    expect(said()).not.toMatch(/nothing was/i);
    expect(q('live-grouppay-done')).toBeNull();
  });

  it("one that cannot be read shows the store's words for it and no amount", async () => {
    // One that spends another shared wallet's coins.
    const p = await proposal([B[0]], {}, second);
    relay.post({ ...p.record, p2shAddress: group.address, participantPubkeys: group.pubkeys });
    await show();
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toBe('A payment that cannot be readIt spends coins this shared wallet does not have.');
    expect(said()).not.toContain('EVR');
  });

  it("every amount and every count of signatures is the store's", async () => {
    await show();
    const odd: GroupPayment = {
      ...({} as GroupPayment),
      id: 'odd',
      state: 'waiting',
      signer: null,
      review: {
        // Numbers no count of anything else on the screen gives.
        group: { ...group, threshold: 7 },
        signers: ['a', 'b', 'c'],
        enough: false,
        feeSats: 1n,
        outputs: [
          { address: payee, valueSats: 12_345_678n, change: false },
          { address: another, valueSats: 1_234n * EVR, assetName: 'GOLD', change: false },
          { address: group.address, valueSats: 99n * EVR, change: true },
        ],
      } as unknown as Review,
    };
    reports({ payments: [odd] });
    expect([...rows()[0].querySelectorAll('.row-title')].map((e) => e.textContent)).toEqual([
      `0.12345678 EVR to ${ends(payee)}`,
      `1,234 GOLD to ${ends(another)}`,
    ]);
    expect(rows()[0].textContent).toContain('Needs 7 signatures, has 3');
    expect(rows()[0].textContent).not.toContain('99');
  });
});

describe('what cannot be shown whole is said', () => {
  it.each([
    ['unreachable', 'News from the other members could not be checked,'],
    [null, 'News from the other members has not been checked,'],
  ] as const)('the relay: %s', async (relayed, words) => {
    await show();
    reports({ relay: relayed });
    expect(t('live-grouppay-relay').textContent).toContain(words);
    expect(t('live-grouppay-relay').textContent).toContain('only what this phone keeps');
    expect(t('live-grouppay-none').textContent).toContain('among those that could be read');
  });

  it.each([
    [1, '1 older payment that was sent or can no longer happen is not shown.'],
    [3, '3 older payments that were sent or can no longer happen are not shown.'],
  ])('%i left unread, of what was sent or can no longer happen: said under that list, once opened', async (relayLeftOut, words) => {
    const paid = await onRelay([A[0], B[0]]);
    chain.accept(finalTransaction(paid).rawHex);
    await show();
    reports({ relayLeftOut });
    // None of those left out can be waiting.
    expect(t('live-grouppay-none').textContent).toBe('No payment is waiting.');
    expect(q('live-grouppay-more')).toBeNull();
    fireEvent.click(t('live-grouppay-done-toggle'));
    expect(t('live-grouppay-more').textContent).toBe(words);
    expect(t('live-grouppay-done').contains(t('live-grouppay-more'))).toBe(true);
    expect(rows()[0].compareDocumentPosition(t('live-grouppay-more'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('what Magic kept and could not be read', async () => {
    await show();
    reports({ magicUnread: 1 });
    expect(t('live-grouppay-magic-unread').textContent).toBe(ONE_UNREAD);
    expect(t('live-grouppay-none').textContent).toContain('among those that could be read');
    reports({ magicUnread: 2 });
    expect(t('live-grouppay-magic-unread').textContent).toBe(TWO_UNREAD);
    expect(t('live-grouppay-none').textContent).toContain('among those that could be read');
    reports({ magicUnread: 0, magicFailed: true });
    expect(t('live-grouppay-magic-failed').textContent).toBe(NOT_ALL_READ);
    expect(q('live-grouppay-magic-unread')).toBeNull();
    expect(t('live-grouppay-none').textContent).toContain('among those that could be read');
  });

  it('a whole list of it that could not be read is not told as a payment', async () => {
    magic.unreadable = ['multisigTransactions:evrmore_mainnet'];
    await show();
    expect(t('live-grouppay-magic-failed').textContent).toBe(NOT_ALL_READ);
    expect(q('live-grouppay-magic-unread')).toBeNull();
    expect(said()).not.toMatch(/one payment/i);
    expect(t('live-grouppay-none').textContent).toContain('among those that could be read');
  });

  it('a whole list unread and payments unread beside it: both are said', async () => {
    magic.unreadable = ['multisigTransactions:evrmore_mainnet'];
    await getStorage().set(BROUGHT_COPIES, [{ 'multisigTransactions:evrmore_mainnet': JSON.stringify({ one: { id: 1 }, two: { id: 2 } }) }]);
    await show();
    expect(t('live-grouppay-magic-unread').textContent).toBe(TWO_UNREAD);
    expect(t('live-grouppay-magic-failed').textContent).toBe(NOT_ALL_READ);
  });

  it('no words of it name the version before by a name nobody saw', async () => {
    await show();
    for (const state of [{ magicUnread: 1 }, { magicUnread: 2 }, { magicUnread: 0, magicFailed: true }]) {
      reports(state);
      expect(said()).toContain('old version kept on this phone');
      expect(said()).not.toMatch(/magic/i);
    }
  });

  it('the chain not read: the rows stay as they last were', async () => {
    await onRelay();
    await show();
    chain.down = true;
    fireEvent.click(t('live-grouppay-refresh'));
    await waitFor(() => expect(q('live-grouppay-problem')).not.toBeNull());
    await loaded();
    expect(t('live-grouppay-problem').textContent).toContain('could not be read from the network');
    expect(t('live-grouppay-problem').textContent).toContain('What is shown is as it last was.');
    expect(rows()).toHaveLength(1);
  });

  it('a chain never read is not an empty list', async () => {
    await onRelay();
    chain.down = true;
    await show();
    expect(t('live-grouppay-problem')).toBeTruthy();
    expect(q('live-grouppay-none')).toBeNull();
  });
});

describe('a read of the relays that stopped short is said', () => {
  const PARTIAL = 'Not everything the other members sent could be read, so an older payment, or a signature on one, may be missing.';

  it('with none waiting, in the place of "No payment is waiting.", and with no banner', async () => {
    await onRelay();
    fakeRelays.silent = true;
    await show();
    expect(t('live-grouppay-partial').textContent).toBe(PARTIAL);
    expect(said()).not.toContain('No payment is waiting');
    expect(q('live-grouppay-relay')).toBeNull();
  });

  it('under the payments that wait', async () => {
    await onRelay();
    fakeRelays.behind = [...fakeRelays.notes()];
    fakeRelays.silent = true;
    await show();
    expect(rows()).toHaveLength(1);
    expect(t('live-grouppay-waiting').compareDocumentPosition(t('live-grouppay-partial'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(t('live-grouppay-partial').textContent).toBe(PARTIAL);
  });

  it('not while it is still looking, nor of a whole read', async () => {
    await onRelay();
    await show();
    expect(q('live-grouppay-partial')).toBeNull();
    reports({ relay: 'partial', loading: true });
    expect(q('live-grouppay-partial')).toBeNull();
    expect(t('live-grouppay-looking')).toBeTruthy();
  });
});

describe('the empty state', () => {
  it('says that no payment waits, once it has looked', async () => {
    let answer = () => {};
    relay.hold = new Promise<void>((r) => (answer = r));
    render(<LiveGroupPayments group={group} neverPayInto={[]} />);
    await waitFor(() => expect(useGroupPayments.getState().holds).not.toBeNull());
    expect(t('live-grouppay-looking')).toBeTruthy();
    expect(q('live-grouppay-none')).toBeNull();
    await act(async () => answer());
    await loaded();
    expect(t('live-grouppay-none').textContent).toBe('No payment is waiting.');
  });
});

describe('what was read here is not told again (the alerts)', () => {
  const SIGNED = 'A member signed a payment';
  /** This wallet's account as the check watches it, and the one record the phone keeps of what was shown. */
  const watch: Watch = {
    v: 1,
    hideBalances: false,
    accounts: [{ key: 'w1:mainnet:group', walletId: 'w1', walletName: 'Mine', kind: 'group', chain: 'mainnet', addresses: [], group: { myKeys: A.map((k) => k.hex), members: [B[0].hex, C[0].hex, X[0].hex] } }],
  };
  let shown: Record<string, string>;
  let checked: CheckState;

  beforeEach(() => {
    shown = {};
    checked = {};
    phone.alerts = { watching: async () => JSON.stringify(watch), shown: async (key: string, json: string) => void (shown[key] = json) };
    useLiveStore.setState({ phase: 'ready', syncing: 'idle' });
  });
  afterEach(() => void (phone.alerts = null));

  async function check(): Promise<string[]> {
    const told: string[] = [];
    await runCheck(
      watch,
      checked,
      async (key, alerts, next) => {
        told.push(...alerts.map((a) => a.title));
        checked[key] = next;
      },
      { shown: Object.fromEntries(Object.entries(shown).map(([k, v]) => [k, JSON.parse(v)])), servers: { ...liveServers, notes: readNotes } },
    );
    return told;
  }
  const arrived = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));
  /** As `show`, where a payment's own page is opened: that one has the tabs. */
  async function shownWithTabs() {
    render(
      <NavProvider value={{ tab: 'assets', section: 'other', openTab: () => {}, openSettings: () => {} }}>
        <LiveGroupPayments group={group} neverPayInto={[]} />
      </NavProvider>,
    );
    await loaded();
  }
  const refreshed = async () => {
    await act(() => useGroupPayments.getState().refresh());
    await loaded();
    await arrived();
  };

  it('told while the shared wallet is not opened', async () => {
    expect(await check()).toEqual([]);
    await onRelay([B[0]]);
    expect(await check()).toEqual([SIGNED]);
  });

  it('a signature counted on a waiting row is not told, and a later one of another payment is', async () => {
    expect(await check()).toEqual([]);
    await onRelay([B[0]]);
    await show();
    await arrived();
    expect(rows()).toHaveLength(1);
    expect(await check()).toEqual([]);
    cleanup();
    await onRelay([B[0]], { to: another });
    expect(await check()).toEqual([SIGNED]);
  });

  it('a payment behind a page opened over the list is not read', async () => {
    expect(await check()).toEqual([]);
    await onRelay([], { amount: 2n * EVR });
    await shownWithTabs();
    fireEvent.click(screen.getByTestId('live-grouppay-open'));
    await onRelay([B[0]], { to: another });
    await refreshed();
    expect(await check()).toEqual([SIGNED]);
  });

  it('the payment opened on its own page is read, with a signature that came meanwhile', async () => {
    expect(await check()).toEqual([]);
    const unsigned = await onRelay([], { amount: 2n * EVR });
    await shownWithTabs();
    fireEvent.click(screen.getByTestId('live-grouppay-open'));
    await onRelay([C[0]], { amount: 2n * EVR });
    expect(unsigned.record.id).toBe((await proposal([], { amount: 2n * EVR })).record.id);
    await refreshed();
    expect(await check()).toEqual([]);
  });

  it('a signature heard and not in the count drawn is still told', async () => {
    expect(await check()).toEqual([]);
    await onRelay([B[0]], { amount: 3n * EVR });
    await show();
    await arrived();
    await onRelay([B[0], C[0]], { amount: 3n * EVR });
    // The relays answer and the chain does not: the signature is heard, and the row stays as it last was.
    chain.down = true;
    await refreshed();
    expect(rows()[0].textContent).toContain('Needs 2 signatures, has 1');
    expect(await check()).toEqual([SIGNED]);
  });

  it('the page of a payment that was sent draws who signed, so that is not told', async () => {
    expect(await check()).toEqual([]);
    await onRelay([B[0]], { amount: 4n * EVR });
    await shownWithTabs();
    fireEvent.click(screen.getByTestId('live-grouppay-open'));
    // Another member signs it and sends it while its page is open.
    chain.accept(finalTransaction(await onRelay([B[0], C[0]], { amount: 4n * EVR })).rawHex);
    await refreshed();
    expect(t('live-grouppay-one-stands').textContent).toBe('Sent');
    expect(t('live-grouppay-one-rows').textContent).toContain('Signed');
    expect(await check()).toEqual([]);
  });

  it('a payment that was sent shows no count, so its signature is not taken for read', async () => {
    expect(await check()).toEqual([]);
    const paid = await onRelay([B[0], C[0]]);
    chain.accept(finalTransaction(paid).rawHex);
    await show();
    await arrived();
    expect(q('live-grouppay-waiting')).toBeNull();
    expect(await check()).toEqual([SIGNED, SIGNED]);
  });
});
