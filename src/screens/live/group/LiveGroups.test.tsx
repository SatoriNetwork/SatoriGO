/**
 * @vitest-environment jsdom
 *
 * The screens of the shared wallets on Evrmore (the list, one, making one) over the real store and engine, with the
 * relays, the Electrum server and what Magic kept stood in for (test/fakeGroups.ts, fakeGroupPayments.ts).
 * The keys are made for this test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const magic = vi.hoisted(() => ({ values: {} as Record<string, string>, unreadable: [] as string[], fail: false }));
// Where the screens run: shared wallets are offered in the Android app alone.
const app = vi.hoisted(() => ({ isAndroid: true }));
vi.mock('../../../services/nostr/relays', async () => await import('../../../test/fakeRelays'));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get isAndroid() {
    return app.isAndroid;
  },
  nativeMagicRecords: {
    read: async () => {
      if (magic.fail) throw new Error('the phone cannot be asked');
      return { values: magic.values, unreadable: magic.unreadable };
    },
  },
}));
vi.mock('../LiveNav', () => ({ LiveNav: () => null }));

import { hexToBytes } from '@noble/hashes/utils';
import { LiveGroups } from './LiveGroups';
import { liveService, useLiveStore } from '../../../store/liveStore';
import { pubkeyToAddress } from '../../../services/chain/keys';
import { useGroupList } from '../../../store/groupList';
import { useGroupPayments } from '../../../store/groupPayments';
import { MemoryStorageAdapter, setStorageForTests } from '../../../services/storage';
import { EVRMORE_MAINNET, EVRMORE_TESTNET, RAVENCOIN_MAINNET, type ChainNetwork } from '../../../services/chain/chainParams';
import { makeGroup, type GroupRecord } from '../../../services/chain/multisig';
import { fakeSpendingChain, type FakeSpendingChain } from '../../../test/fakeGroupPayments';
import { fakeKey, fakeKeys, fakeRelay, flood, recordOf, recordOfSixteen, type FakeKey, type FakeRelay } from '../../../test/fakeGroups';
import { pressPhoneBack } from '../../../test/pressBack';
import { fakeRelays } from '../../../test/fakeRelays';

const EVR = 100_000_000n;
const ME = fakeKeys('me');
const OTHER = fakeKeys('another wallet of mine');
const ANN = fakeKey('ann').hex;
const BOB = fakeKey('bob').hex;
const NETWORK_ID = { 'evrmore-mainnet': 'mainnet', 'evrmore-testnet': 'testnet', 'ravencoin-mainnet': 'ravencoin-mainnet' } as Record<string, string>;

let relay: FakeRelay;
let chain: FakeSpendingChain;
/** The wallet on screen. */
const wallet = { keys: ME as readonly FakeKey[], net: EVRMORE_MAINNET as ChainNetwork, family: 'utxo' };
let asked: ReturnType<typeof vi.spyOn>;

/** Another wallet, or another network of the same one, is on screen now. */
function as(keys: readonly FakeKey[], net: ChainNetwork = EVRMORE_MAINNET, family = 'utxo', id = 'w1') {
  Object.assign(wallet, { keys, net, family });
  useLiveStore.setState({
    activeWalletId: id,
    address: `address of ${keys[0].hex.slice(0, 8)}`,
    wallets: [{ id, name: 'Wallet', address: 'a', network: NETWORK_ID[net.chainId], family }] as never,
  });
}

const magicOf = (record: GroupRecord, more: object = {}) => ({
  [record.p2shAddress]: {
    blockchain: record.blockchain,
    participantPubkeys: record.participantPubkeys,
    threshold: record.threshold,
    utxos: [],
    createdAt: '2026-01-02T03:04:05.000',
    ...more,
  },
});
function magicKept(records: object) {
  magic.values = { ...magic.values, 'multisigs:evrmore_mainnet': JSON.stringify(records) };
}

const t = (id: string) => screen.getByTestId(id);
const q = (id: string) => screen.queryByTestId(id);
const words = () => document.body.textContent ?? '';
const loaded = () => waitFor(() => expect(useGroupList.getState()).toMatchObject({ loading: false, myKey: expect.any(String) }));
const type = (id: string, value: string) => fireEvent.change(t(id), { target: { value } });

async function show() {
  const onBack = vi.fn();
  render(<LiveGroups onBack={onBack} />);
  await loaded();
  return onBack;
}
/** One of mine, made on this phone. */
async function made(threshold: number, keys: string[], name: string) {
  let address = '';
  await act(async () => {
    const done = await useGroupList.getState().make(threshold, keys, name);
    if (done.ok) address = done.address;
  });
  return address;
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  relay = fakeRelay();
  chain = fakeSpendingChain();
  vi.stubGlobal('fetch', relay.fetch);
  Object.assign(magic, { values: {}, unreadable: [], fail: false });
  app.isAndroid = true;
  asked = vi.spyOn(liveService(), 'channelAccess').mockImplementation((async () => {
    if (wallet.family !== 'utxo') throw new Error('not a wallet of this kind');
    return { client: chain.client, net: wallet.net, keys: wallet.keys, coins: async () => [], reach: async () => null, next: async () => null };
  }) as never);
  vi.spyOn(liveService(), 'activeWalletFamily').mockImplementation(() => wallet.family as never);
  vi.spyOn(liveService(), 'network').mockImplementation(() => NETWORK_ID[wallet.net.chainId] as never);
  as(ME);
});

afterEach(() => {
  cleanup();
  useGroupList.getState().close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('nothing is asked before the screen is opened, and a changed wallet is asked afresh', () => {
  it('no question of anyone until the screen is on, then one for all my keys', async () => {
    relay.register(recordOf(2, [ANN, ME[0].hex], ANN));
    await new Promise((r) => setTimeout(r, 20));
    expect(relay.calls).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
    await show();
    expect(relay.calls).toHaveLength(1);
    expect([...relay.asked()[0]].sort()).toEqual(ME.map((k) => k.hex).sort());
  });

  it('bringing the screens into the app opens no list and asks nobody', async () => {
    relay.register(recordOf(2, [ANN, ME[0].hex], ANN));
    vi.resetModules();
    const fresh = await import('../../../store/liveStore');
    const access = vi.spyOn(fresh.liveService(), 'channelAccess').mockImplementation((async () => ({
      client: chain.client,
      net: EVRMORE_MAINNET,
      keys: ME,
      coins: async () => [],
      reach: async () => null, next: async () => null,
    })) as never);
    vi.spyOn(fresh.liveService(), 'activeWalletFamily').mockImplementation(() => 'utxo' as never);
    vi.spyOn(fresh.liveService(), 'network').mockImplementation(() => 'mainnet' as never);
    const screens = await import('./LiveGroups');
    await import('./LiveGroup');
    await import('./LiveNewGroup');
    await import('./groups');
    await new Promise((r) => setTimeout(r, 30));
    expect(screens.LiveGroups).toBeTypeOf('function');
    expect(access).not.toHaveBeenCalled();
    expect(relay.calls).toEqual([]);
  });

  it("another wallet: the first one's shared wallets are gone at once, its open page too, and the new wallet's are asked for", async () => {
    await show();
    await made(2, [ANN, ME[0].hex], 'Family');
    fireEvent.click(await screen.findByTestId('live-groups-open'));
    expect(t('live-group')).toBeTruthy();
    expect(words()).toContain('Family');

    relay.register(recordOf(2, [BOB, OTHER[0].hex], BOB));
    let release = () => {};
    relay.hold = new Promise<void>((r) => (release = r));
    act(() => as(OTHER, EVRMORE_MAINNET, 'utxo', 'w2'));
    // Before the relay has said a word of the new wallet.
    expect(q('live-group')).toBeNull();
    expect(words()).not.toContain('Family');
    release();
    await loaded();
    expect([...relay.asked().at(-1)!].sort()).toEqual(OTHER.map((k) => k.hex).sort());
    expect(words()).not.toContain('Family');
    expect(screen.getAllByTestId('live-groups-added-row')).toHaveLength(1);
  });

  it('the same wallet on another network: asked again, and the first network\'s are gone', async () => {
    // One somebody added me to on the other network.
    const there = recordOf(2, [ANN, ME[1].hex], ANN, EVRMORE_TESTNET);
    relay.register(there);
    await show();
    await made(2, [ANN, ME[0].hex], 'Family');
    expect(words()).toContain('Family');
    const before = asked.mock.calls.length;
    // Only the wallet's network is other than it was.
    act(() => {
      wallet.net = EVRMORE_TESTNET;
      useLiveStore.setState({ wallets: [{ id: 'w1', name: 'Wallet', address: 'a', network: 'testnet', family: 'utxo' }] as never });
    });
    expect(words()).not.toContain('Family');
    await loaded();
    expect(asked.mock.calls.length).toBeGreaterThan(before);
    expect(useGroupList.getState().added.map((r) => r.address)).toEqual([there.p2shAddress]);
    expect(words()).not.toContain('Family');
  });

  it('another wallet while making one: back to the list, and nothing of the form is kept', async () => {
    await show();
    fireEvent.click(t('live-groups-new'));
    type('live-newgroup-name', 'Family');
    type('live-newgroup-key', ANN);
    fireEvent.click(t('live-newgroup-key-add'));
    type('live-newgroup-key', BOB.slice(0, 10));
    expect(screen.getAllByTestId('live-newgroup-member')).toHaveLength(2);
    act(() => as(OTHER, EVRMORE_MAINNET, 'utxo', 'w2'));
    await loaded();
    expect(q('live-newgroup-name')).toBeNull();
    fireEvent.click(t('live-groups-new'));
    expect((t('live-newgroup-name') as HTMLInputElement).value).toBe('');
    expect((t('live-newgroup-key') as HTMLInputElement).value).toBe('');
    expect(screen.getAllByTestId('live-newgroup-member')).toHaveLength(1);
  });

  it('leaving the screen closes the list', async () => {
    await show();
    await made(2, [ANN, ME[0].hex], 'Family');
    cleanup();
    expect(useGroupList.getState()).toMatchObject({ rows: [], myKey: null });
  });
});

describe('an address to receive is shown only where the list gives one', () => {
  it('none for one somebody added me to, in the list or on its page; once kept, its page shows it', async () => {
    const theirs = recordOf(2, [ANN, ME[0].hex], ANN);
    relay.register(theirs);
    await show();
    expect(screen.getAllByTestId('live-groups-added-row')).toHaveLength(1);
    expect(words()).not.toContain(theirs.p2shAddress);
    fireEvent.click(t('live-groups-look'));
    expect(t('live-group-not-kept')).toBeTruthy();
    expect(q('live-group-address')).toBeNull();
    expect(words()).not.toContain(theirs.p2shAddress);

    fireEvent.click(t('live-group-keep'));
    await waitFor(() => expect(t('live-group-address').textContent).toBe(theirs.p2shAddress));
    expect(useGroupList.getState().rows[0].receiveAt).toBe(theirs.p2shAddress);
  });

  it('none for one of 16 keys, which says never to pay into it', async () => {
    const sixteen = recordOfSixteen([ME[0].hex, ...Array.from({ length: 15 }, (_, i) => fakeKey(`member ${i}`).hex)]);
    magicKept(magicOf(sixteen, { label: 'Too big' }));
    await show();
    expect(useGroupList.getState().rows).toMatchObject([{ address: sixteen.p2shAddress, mine: true, unpayable: true, receiveAt: null }]);
    expect(within(t('live-groups-mine')).getByTestId('live-groups-never-pay').textContent).toContain('Never pay into it');
    expect(words()).not.toContain(sixteen.p2shAddress);

    fireEvent.click(t('live-groups-open'));
    expect(t('live-group-never-pay').textContent).toContain('Never pay into this shared wallet');
    expect(t('live-group-never-pay').textContent).toContain('stuck for good');
    expect(q('live-group-address')).toBeNull();
    expect(q('live-group-payments')).toBeNull();
    expect(words()).not.toContain(sixteen.p2shAddress);
  });

  it('a new one shows the address the list gives for it, and none when the list gives none', async () => {
    await show();
    fireEvent.click(t('live-groups-new'));
    type('live-newgroup-key', ANN);
    fireEvent.click(t('live-newgroup-key-add'));
    const real = useGroupList.getState().make;
    // Made, says the store, and the list has no such row to receive at.
    const nowhere = recordOf(2, [BOB, ME[0].hex]).p2shAddress;
    act(() => useGroupList.setState({ make: async () => ({ ok: true, address: nowhere, published: true }) }));
    try {
      fireEvent.click(t('live-newgroup-make'));
      await screen.findByTestId('live-newgroup-made');
      expect(q('live-newgroup-address')).toBeNull();
      expect(words()).not.toContain(nowhere);
    } finally {
      useGroupList.setState({ make: real });
    }
  });

  it('a hidden one shows none either', async () => {
    await show();
    const address = await made(2, [ANN, ME[0].hex], 'Family');
    await act(() => useGroupList.getState().hide(address));
    fireEvent.click(t('live-groups-hidden-toggle'));
    expect(screen.getAllByTestId('live-groups-hidden-row')).toHaveLength(1);
    expect(words()).not.toContain(address);
  });
});

describe('one I did not keep never looks like mine', () => {
  it('listed apart with no name and nothing it holds; on its page no name to change and no payments; kept, it is mine', async () => {
    const theirs = recordOf(2, [ANN, ME[0].hex], ANN);
    relay.register(theirs);
    chain.pay(makeGroup(2, [ANN, ME[0].hex], EVRMORE_MAINNET).script, 5n * EVR);
    await show();

    expect(q('live-groups-mine')).toBeNull();
    expect(q('live-groups-row')).toBeNull();
    const apart = within(t('live-groups-added'));
    expect(apart.getAllByTestId('live-groups-added-row')).toHaveLength(1);
    expect(t('live-groups-added').textContent).toContain('Somebody added you (1)');
    expect(t('live-groups-added').textContent).toContain('That does not make it yours');
    expect(apart.queryByTestId('live-groups-holds')).toBeNull();
    expect(words()).not.toContain('5 EVR');

    fireEvent.click(t('live-groups-look'));
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Not on your list');
    expect(t('live-group-not-kept').textContent).toContain('not on your list');
    expect(q('live-group-rename')).toBeNull();
    expect(q('live-group-holds')).toBeNull();
    expect(q('live-group-payments')).toBeNull();
    expect(useGroupPayments.getState().ref).toBeNull();
    fireEvent.click(screen.getByTestId('live-safe-back'));

    fireEvent.click(t('live-groups-keep'));
    await waitFor(() => expect(within(t('live-groups-mine')).getAllByTestId('live-groups-row')).toHaveLength(1));
    expect(q('live-groups-added')).toBeNull();
    await waitFor(() => expect(t('live-groups-holds').textContent).toBe('5 EVR'));
  });

  it('beside one of mine it is not among mine', async () => {
    relay.register(recordOf(2, [BOB, ME[0].hex], BOB));
    await show();
    await made(2, [ANN, ME[0].hex], 'Family');
    const mine = within(t('live-groups-mine'));
    expect(mine.getAllByTestId('live-groups-row')).toHaveLength(1);
    expect(mine.queryByTestId('live-groups-added-row')).toBeNull();
    expect(t('live-groups-mine').textContent).toContain('Family');
    expect(within(t('live-groups-added')).getAllByTestId('live-groups-added-row')).toHaveLength(1);
    expect(within(t('live-groups-added')).queryByTestId('live-groups-row')).toBeNull();
  });

  it('hidden unkept, it is still not called mine', async () => {
    const theirs = recordOf(2, [ANN, ME[0].hex], ANN);
    relay.register(theirs);
    await show();
    fireEvent.click(t('live-groups-look'));
    fireEvent.click(t('live-group-hide'));
    fireEvent.click(t('live-group-hide-yes'));
    await waitFor(() => expect(q('live-groups-added')).toBeNull());
    fireEvent.click(t('live-groups-hidden-toggle'));
    expect(t('live-groups-hidden-row').textContent).toContain('Not on your list');
    fireEvent.click(t('live-groups-show'));
    await waitFor(() => expect(screen.getAllByTestId('live-groups-added-row')).toHaveLength(1));
    expect(q('live-groups-mine')).toBeNull();
  });
});

describe('only on an Evrmore wallet in the Android app', () => {
  it.each([
    ['a Ravencoin wallet', () => as(ME, RAVENCOIN_MAINNET)],
    ['an Ethereum-type account', () => as(ME, EVRMORE_MAINNET, 'evm')],
    ['the extension, or the iPhone app', () => (app.isAndroid = false)],
  ])('%s: nothing of them is shown and nobody is asked', async (_what, set) => {
    relay.register(recordOf(2, [ANN, ME[0].hex], ANN));
    set();
    render(<LiveGroups onBack={() => {}} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(t('live-groups-unavailable')).toBeTruthy();
    expect(q('live-groups')).toBeNull();
    expect(q('live-groups-new')).toBeNull();
    expect(q('live-groups-added-row')).toBeNull();
    expect(relay.calls).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
  });

  it.each([
    ['Evrmore', EVRMORE_MAINNET],
    ["Evrmore's test network", EVRMORE_TESTNET],
  ])('%s on Android: the list', async (_what, net) => {
    as(ME, net);
    await show();
    expect(q('live-groups-unavailable')).toBeNull();
    expect(t('live-groups-empty').textContent).toContain('No shared wallets yet');
    expect(t('live-groups-new')).toBeTruthy();
    expect(relay.asked()).toHaveLength(1);
  });

  it('shows my key on the list itself, to copy and said to be no secret, so nobody makes one to find it', async () => {
    await show();
    const card = t('live-groups-key');
    expect(t('live-groups-my-key').textContent).toBe(ME[0].hex);
    expect(card.textContent).toContain('Your key');
    expect(card.textContent).toContain('It is not a secret: it lets them add you, and cannot spend anything.');
    expect(card.contains(t('live-groups-copy-key'))).toBe(true);
    expect(t('live-groups-empty').textContent).toContain('Make a new one, or give your key to whoever makes one with you.');
    expect(words()).not.toContain('next screen');
    // It stays there once there are some.
    await made(2, [ANN, ME[0].hex], 'Family');
    expect(t('live-groups-my-key').textContent).toBe(ME[0].hex);
  });

  it('says it is also called a multisig, to a person with an old version or none', async () => {
    await show();
    expect(t('live-groups-about').textContent).toBe(
      'A shared wallet is one that several people must sign to spend from. It is also called a multisig. These are on Evrmore.',
    );
  });
});

describe('more sent to this wallet than the relays give at once', () => {
  const LINE =
    'More messages were sent to this wallet than can be read at once, so a new shared wallet may be missing. ' +
    'Make it here with the same keys and the same number that must sign, and it is the same one if your key in it is the one ' +
    'shown as "Your key".';

  it('is one dim line under the wallets, which are there as before; a list read whole has none', async () => {
    await show();
    await made(2, [ANN, ME[0].hex], 'Family');
    expect(q('live-groups-cut')).toBeNull();
    fakeRelays.given(flood(ME[0].hex));
    await act(() => useGroupList.getState().refresh());
    expect([t('live-groups-cut').textContent, t('live-groups-cut').className]).toEqual([LINE, 'text-dim']);
    expect(t('live-groups-row').textContent).toContain('Family');
    expect(q('live-groups-relay')).toBeNull();
  });

  it('never stands beside the word that the relays could not be asked', async () => {
    fakeRelays.given(flood(ME[0].hex));
    await show();
    expect(q('live-groups-cut')).not.toBeNull();
    relay.fault = 'down';
    await act(() => useGroupList.getState().refresh());
    expect(q('live-groups-relay')).not.toBeNull();
    expect(q('live-groups-cut')).toBeNull();
  });

  it('with none on the list it does not say there are none yet', async () => {
    fakeRelays.given(flood(ME[0].hex));
    await show();
    expect(t('live-groups-cut').textContent).toBe(LINE);
    expect(t('live-groups-empty').textContent).toContain('None on your list');
    expect(words()).not.toContain('No shared wallets yet');
  });
});

describe('the list', () => {
  it('one of mine: its name, how many must sign, the coin and each asset it holds, and how many amounts were left out', async () => {
    const group = makeGroup(2, [ANN, BOB, ME[0].hex], EVRMORE_MAINNET);
    chain.pay(group.script, 5n * EVR, { SATORI: 250_000_000n, ABC: 1n * EVR }, 2);
    await show();
    await made(2, [ANN, BOB, ME[0].hex], 'Family');
    const row = within(t('live-groups-row'));
    await waitFor(() => expect(row.getByTestId('live-groups-holds').textContent).toBe('5 EVR, 1 ABC, 2.5 SATORI'));
    expect(t('live-groups-row').textContent).toContain('Family');
    expect(t('live-groups-row').textContent).toContain('2 of 3 must sign');
    expect(row.getByTestId('live-groups-left-out').textContent).toContain('2 amounts paid into it cannot be read by this app');
    expect(q('live-groups-not-told')).toBeNull();
  });

  it('two without a name are told apart by the ends of their addresses, and neither address is whole in the list', async () => {
    await show();
    const first = await made(2, [ANN, ME[0].hex], '');
    const second = await made(2, [BOB, ME[0].hex], '');
    const ends = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
    const titles = screen.getAllByTestId('live-groups-open').map((b) => b.querySelector('.token-name')?.textContent);
    expect(titles).toEqual([`Shared wallet ${ends(first)}`, `Shared wallet ${ends(second)}`]);
    expect(new Set(titles).size).toBe(2);
    expect(words()).not.toContain(first);
    expect(words()).not.toContain(second);
    // Hidden, they are still two.
    await act(() => useGroupList.getState().hide(first));
    await act(() => useGroupList.getState().hide(second));
    fireEvent.click(t('live-groups-hidden-toggle'));
    expect(screen.getAllByTestId('live-groups-hidden-row').map((r) => r.querySelector('.token-name')?.textContent)).toEqual(titles);
    expect(words()).not.toContain(first);
  });

  it('what it holds could not be read: said, never shown as nothing', async () => {
    await show();
    await made(2, [ANN, ME[0].hex], 'Family');
    chain.down = true;
    await act(() => useGroupList.getState().refresh());
    expect(t('live-groups-holds').textContent).toBe('What it holds could not be read just now.');
    expect(words()).not.toContain('0 EVR');
  });

  it('the relays could not be asked: said, and what the phone keeps is still there', async () => {
    await show();
    await made(2, [ANN, ME[0].hex], 'Family');
    expect(q('live-groups-relay')).toBeNull();
    relay.fault = 'down';
    await act(() => useGroupList.getState().refresh());
    expect(t('live-groups-relay').textContent).toContain(
      'News from others could not be checked just now, so this is only what this phone keeps. ' +
        'A shared wallet somebody made with you may be missing if you have not kept it.',
    );
    expect(t('live-groups-row').textContent).toContain('Family');
    relay.fault = null;
    fireEvent.click(t('live-groups-relay-again'));
    await waitFor(() => expect(q('live-groups-relay')).toBeNull());
  });

  it('what Magic kept and could not be read is said, each in its own words', async () => {
    const notMine = recordOf(2, [ANN, BOB]);
    const wrong = { ...recordOf(2, [BOB, ME[0].hex]), p2shAddress: recordOf(2, [BOB, fakeKey('carol').hex]).p2shAddress };
    const noCount = recordOf(2, [ANN, ME[1].hex]);
    magicKept({ ...magicOf(notMine), ...magicOf(wrong), ...magicOf(noCount, { threshold: undefined }) });
    await show();
    expect(screen.getAllByTestId('live-groups-magic-unread')).toHaveLength(2);
    // What is another wallet's is news, apart from what is wrong.
    const said = [...screen.getAllByTestId('live-groups-magic-unread'), t('live-groups-magic-elsewhere')].map((b) => b.textContent ?? '');
    // Each is named by the ends of its address: enough to know it by, never an address to pay into.
    const ends = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
    expect(said.find((s) => s.includes(ends(notMine.p2shAddress)))).toContain('was made with a key of another wallet');
    expect(said.find((s) => s.includes(ends(wrong.p2shAddress)))).toContain('not safe to pay into');
    expect(said.find((s) => s.includes(ends(noCount.p2shAddress)))).toContain('could not be read');
    for (const record of [notMine, wrong, noCount]) expect(words()).not.toContain(record.p2shAddress);
    // Said, and not an empty list with no word of it.
    expect(t('live-groups-empty')).toBeTruthy();
  });

  /** Two wallets of this phone beside each other: the one on screen, and Household money. */
  const elsewhere = (...more: [threshold: number, member: string, label?: string][]) => {
    const records = more.map(([threshold, member, label]) => ({ record: recordOf(threshold, [ANN, member]), label }));
    magicKept(Object.assign({}, ...records.map(({ record, label }) => magicOf(record, label ? { label } : {}))));
    return records.map(({ record }) => record);
  };
  async function showBeside() {
    const household = { id: 'w2', name: 'Household money', address: pubkeyToAddress(hexToBytes(OTHER[0].hex), EVRMORE_MAINNET), network: 'mainnet', family: 'utxo' };
    useLiveStore.setState({ wallets: [...useLiveStore.getState().wallets, household] as never });
    await show();
  }

  it("one of another wallet's is told by its name and that wallet, as news and not as a warning", async () => {
    elsewhere([2, OTHER[0].hex, 'Shop till']);
    await showBeside();
    const card = t('live-groups-magic-elsewhere');
    expect(card.textContent).toBe('Shop till, a shared wallet of the old version, is in your wallet Household money. Switch to that wallet to see it.');
    expect(card.className).toContain('info');
    expect(q('live-groups-magic-unread')).toBeNull();
  });

  it('with no name it is told by the ends of its address, and with no wallet of the phone, what to switch to', async () => {
    const [named] = elsewhere([2, OTHER[0].hex]);
    await showBeside();
    const ends = `${named.p2shAddress.slice(0, 6)}…${named.p2shAddress.slice(-4)}`;
    expect(t('live-groups-magic-elsewhere').textContent).toBe(
      `A shared wallet of the old version (${ends}) is in your wallet Household money. Switch to that wallet to see it.`,
    );
    cleanup();
    magic.values = {};
    elsewhere([2, BOB, 'Flat rent']);
    await showBeside();
    expect(t('live-groups-magic-elsewhere').textContent).toBe(
      'Flat rent, a shared wallet of the old version, was made with a key of another wallet. Switch to the wallet you made it with to see it.',
    );
  });

  it('several are one card, a line each', async () => {
    elsewhere([2, OTHER[0].hex, 'Shop till'], [1, OTHER[0].hex, 'Allotment club'], [2, BOB, 'Flat rent']);
    await showBeside();
    const card = screen.getByTestId('live-groups-magic-elsewhere');
    expect([...card.querySelectorAll('[data-testid="live-groups-magic-line"]')].map((l) => l.textContent)).toEqual([
      'Shop till, a shared wallet of the old version, is in your wallet Household money.',
      'Allotment club, a shared wallet of the old version, is in your wallet Household money.',
      'Flat rent, a shared wallet of the old version, was made with a key of another wallet.',
    ]);
    expect(card.textContent).toContain('To see one, switch to its wallet.');
  });

  it('under a card that says the old version kept some, the empty list does not say there are none', async () => {
    elsewhere([2, OTHER[0].hex, 'Shop till']);
    await showBeside();
    expect(t('live-groups-empty').textContent).toContain('None on your list');
    expect(words()).not.toContain('No shared wallets yet');
  });

  it("Magic's whole list that the phone cannot open, and a phone that cannot be asked, are said", async () => {
    magic.unreadable = ['multisigs:evrmore_mainnet'];
    await show();
    expect(t('live-groups-magic-unread').textContent).toContain('could not bring over');
    cleanup();
    magic.unreadable = [];
    magic.fail = true;
    await show();
    expect(t('live-groups-magic-failed').textContent).toContain('may be missing here');
  });

  it("the old version's whole list, locked or unreadable, says how to have a shared wallet back", async () => {
    const rest =
      'What a shared wallet holds is untouched by this. To have one here again, ask a member who has it in this app to open Shared wallets: it then shows here under "Somebody added you". One made new with the same keys and number has the same address only if your key in it is the one shown as "Your key".';
    magic.unreadable = ['multisigs:evrmore_mainnet'];
    await show();
    expect(t('live-groups-magic-unread').textContent).toBe(`The phone could not bring over what the old version kept, so its shared wallets may be missing here. ${rest}`);
    // A list the phone has no copy of, and cannot say the chain of.
    cleanup();
    magic.unreadable = ['multisigs'];
    await show();
    expect(t('live-groups-magic-unread').textContent).toBe(`The phone could not bring over what the old version kept, so its shared wallets may be missing here. ${rest}`);
    cleanup();
    magic.unreadable = [];
    magic.values = { 'multisigs:evrmore_mainnet': 'not JSON' };
    await show();
    expect(t('live-groups-magic-unread').textContent).toBe(`The old version kept shared wallets on this phone, and that list could not be read. ${rest}`);
  });

  it('no words of it name the version before by a name nobody saw', async () => {
    const before = () => {
      expect(words()).toMatch(/the old version/i);
      expect(words()).not.toMatch(/magic/i);
    };
    magicKept({ ...magicOf(recordOf(2, [ANN, BOB])), ...magicOf(recordOf(2, [ANN, ME[1].hex]), { threshold: undefined }) });
    magicKept(magicOf({ ...recordOf(2, [BOB, ME[0].hex]), p2shAddress: recordOf(2, [BOB, ANN]).p2shAddress }));
    await show();
    before();
    for (const unreadable of [{ 'multisigs:evrmore_mainnet': 'not JSON' }, {}]) {
      cleanup();
      magic.values = unreadable as Record<string, string>;
      magic.unreadable = 'multisigs:evrmore_mainnet' in unreadable ? [] : ['multisigs:evrmore_mainnet'];
      await show();
      before();
    }
    cleanup();
    magic.unreadable = [];
    magic.fail = true;
    await show();
    before();
  });

  it('a hidden one is off the list, counted under Hidden, and comes back at a tap', async () => {
    await show();
    await made(2, [ANN, ME[0].hex], 'Family');
    expect(q('live-groups-hidden')).toBeNull();
    fireEvent.click(t('live-groups-open'));
    fireEvent.click(t('live-group-hide'));
    expect(t('live-group-hide-ask').textContent).toContain('what it holds are untouched');
    fireEvent.click(t('live-group-hide-yes'));
    await waitFor(() => expect(q('live-groups-row')).toBeNull());
    expect(t('live-groups-hidden-toggle').textContent).toContain('Hidden (1)');
    expect(q('live-groups-hidden-row')).toBeNull();
    fireEvent.click(t('live-groups-hidden-toggle'));
    expect(t('live-groups-hidden-row').textContent).toContain('Family');
    fireEvent.click(t('live-groups-show'));
    await waitFor(() => expect(t('live-groups-row').textContent).toContain('Family'));
    expect(q('live-groups-hidden')).toBeNull();
  });

  it('many that somebody added me to: a page of them with their count, and the rest at a tap', async () => {
    for (let i = 0; i < 60; i++) relay.register(recordOf(1, [fakeKey(`stranger ${i}`).hex, ME[0].hex]));
    await show();
    expect(screen.getAllByTestId('live-groups-added-row')).toHaveLength(50);
    expect(t('live-groups-added').textContent).toContain('Somebody added you (60)');
    expect(t('live-groups-more').textContent).toContain('10 more');
    fireEvent.click(t('live-groups-more'));
    await waitFor(() => expect(screen.getAllByTestId('live-groups-added-row')).toHaveLength(60));
    expect(q('live-groups-more')).toBeNull();
  });

  it('no Evrmore wallet to ask: the store says why, and there is no list', async () => {
    asked.mockImplementation((async () => {
      throw new Error('Live wallet is locked');
    }) as never);
    render(<LiveGroups onBack={() => {}} />);
    await waitFor(() => expect(t('live-groups-problem').textContent).toContain('Evrmore'));
    expect(q('live-groups-new')).toBeNull();
    expect(q('live-groups-empty')).toBeNull();
  });
});

describe('one shared wallet', () => {
  it('its address to receive at, who must sign, what it holds, its members with mine marked', async () => {
    const group = makeGroup(2, [ANN, BOB, ME[0].hex], EVRMORE_MAINNET);
    chain.pay(group.script, 5n * EVR, {}, 1);
    await show();
    const address = await made(2, [ANN, BOB, ME[0].hex], 'Family');
    fireEvent.click(t('live-groups-open'));
    expect(t('live-group-address').textContent).toBe(address);
    expect(t('live-group').textContent).toContain('2 of 3 members, for every payment');
    await waitFor(() => expect(t('live-group-holds').textContent).toBe('5 EVR'));
    expect(t('live-group-left-out').textContent).toContain('1 amount paid into it cannot be read by this app');
    const members = screen.getAllByTestId('live-group-member').map((m) => m.textContent ?? '');
    expect(members).toHaveLength(3);
    expect(members.filter((m) => m.startsWith('You'))).toEqual([`You${ME[0].hex}`]);
    expect(members.map((m) => m.replace(/^(You|Another member)/, ''))).toEqual(group.pubkeys);
  });

  it('what it holds is what its payments read last, on its page and then in the list', async () => {
    const group = makeGroup(2, [ANN, BOB, ME[0].hex], EVRMORE_MAINNET);
    await show();
    await made(2, [ANN, BOB, ME[0].hex], 'Family');
    fireEvent.click(t('live-groups-open'));
    await waitFor(() => expect(t('live-group-holds').textContent).toBe('0 EVR'));
    await waitFor(() => expect((t('live-grouppay-refresh') as HTMLButtonElement).disabled).toBe(false));

    // Paid into while its page is open.
    chain.pay(group.script, 5n * EVR);
    fireEvent.click(t('live-grouppay-refresh'));
    await waitFor(() => expect(t('live-group-holds').textContent).toBe('5 EVR'));
    fireEvent.click(t('live-safe-back'));
    expect(t('live-groups-holds').textContent).toBe('5 EVR');
  });

  it('Back while a name is typed or a hiding asked takes that away, one step, and stays on its page', async () => {
    await show();
    await made(2, [ANN, ME[0].hex], 'Family');
    fireEvent.click(t('live-groups-open'));
    for (const [opens, asks] of [['live-group-rename', 'live-group-name-input'], ['live-group-hide', 'live-group-hide-yes']]) {
      fireEvent.click(t(opens));
      fireEvent.click(t('live-safe-back'));
      expect(q(asks)).toBeNull();
      expect(q('live-group')).not.toBeNull();
    }
    fireEvent.click(t('live-safe-back'));
    expect(q('live-group')).toBeNull();
  });

  // The arrow takes a name box away too, so what the phone's Back does is seen only in whether the arrow was pressed.
  it('the phone’s Back while a name is typed closes the box and presses no arrow; the next one leaves the page', async () => {
    await show();
    await made(2, [ANN, ME[0].hex], 'Family');
    fireEvent.click(t('live-groups-open'));
    fireEvent.click(t('live-group-rename'));
    const arrow = vi.spyOn(t('live-safe-back') as HTMLButtonElement, 'click');
    pressPhoneBack();
    expect(q('live-group-name-input')).toBeNull();
    expect(q('live-group')).not.toBeNull();
    expect(arrow).not.toHaveBeenCalled();
    pressPhoneBack();
    expect(q('live-group')).toBeNull();
  });

  it('a new name is kept and shown', async () => {
    await show();
    await made(2, [ANN, ME[0].hex], '');
    fireEvent.click(t('live-groups-open'));
    expect(screen.getByRole('heading', { level: 2 }).textContent).toMatch(/^Shared wallet \w{6}…\w{4}$/);
    fireEvent.click(t('live-group-rename'));
    type('live-group-name-input', '  Holiday fund ');
    fireEvent.click(t('live-group-name-save'));
    await waitFor(() => expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Holiday fund'));
    fireEvent.click(screen.getByTestId('live-safe-back'));
    expect(t('live-groups-row').textContent).toContain('Holiday fund');
  });

  // One of 16 keys can be on any of the three lists: one I keep, one I hid, one somebody added me to.
  const sixteenOf = (...first: string[]) =>
    recordOfSixteen([...first, ...Array.from({ length: 16 - first.length }, (_, i) => fakeKey(`member ${i}`).hex)]);
  const ofMine = sixteenOf(ME[0].hex);
  const byAnn = sixteenOf(ANN, ME[0].hex);
  it.each([
    ['one I keep', 'rows' as const, ofMine, () => magicKept(magicOf(ofMine))],
    ['one I hid', 'hidden' as const, ofMine, () => magicKept(magicOf(ofMine, { hidden: true }))],
    ['one somebody added me to', 'added' as const, byAnn, () => relay.register(byAnn)],
  ])('its payments are on its page, opened for this shared wallet and told never to pay into %s', async (_what, list, sixteen, there) => {
    there();
    await show();
    expect(useGroupList.getState()[list]).toMatchObject([{ address: sixteen.p2shAddress, unpayable: true }]);
    const address = await made(2, [ANN, ME[0].hex], 'Family');
    fireEvent.click(screen.getAllByTestId('live-groups-open').find((b) => b.textContent?.includes('Family'))!);
    expect(within(t('live-group-payments')).getByTestId('live-grouppay')).toBeTruthy();
    expect(useGroupPayments.getState().ref).toMatchObject({ group: { address, threshold: 2 }, neverPayInto: [sixteen.p2shAddress] });
  });

  it('one the relay does not have yet says that the others do not see it, in the list and on its page', async () => {
    await show();
    relay.fault = 'down';
    await made(2, [ANN, ME[0].hex], 'Family');
    expect(t('live-groups-not-told').textContent).toContain('The other members do not see it yet');
    fireEvent.click(t('live-groups-open'));
    expect(t('live-group-not-told').textContent).toContain(
      'The other members do not see it yet: it could not be sent to them. It is kept on this phone, and sent again the next time you open your shared wallets.',
    );
    // Usable all the same.
    expect(t('live-group-address').textContent).toBe(useGroupList.getState().rows[0].receiveAt);
  });
});

describe('making one', () => {
  const NOT_A_KEY = 'This is not a key';
  async function form() {
    await show();
    fireEvent.click(t('live-groups-new'));
  }
  const add = (text: string) => {
    type('live-newgroup-key', text);
    fireEvent.click(t('live-newgroup-key-add'));
  };
  const members = () => screen.queryAllByTestId('live-newgroup-member').map((m) => (m.textContent ?? '').replace(/^(You|Another member)/, ''));
  const problem = () => q('live-newgroup-problem')?.textContent ?? '';
  const keyError = () => t('live-newgroup-key').closest('.field')?.textContent ?? '';
  const makeButton = () => t('live-newgroup-make') as HTMLButtonElement;

  it('shows my key to give to the others, and starts with it as the one member', async () => {
    await form();
    expect(t('live-newgroup-my-key').textContent).toBe(ME[0].hex);
    expect(t('live-newgroup-copy-key')).toBeTruthy();
    expect(members()).toEqual([ME[0].hex]);
    expect(problem()).toContain('Add the key of at least one other member');
    expect(makeButton().disabled).toBe(true);
    expect(relay.told()).toEqual([]);
  });

  it.each([
    ['an address', 'EXfq7dv5eyFxhiVWZ9kMXHdsZ8G9Ws1Hsm'],
    ['a key cut short', ANN.slice(0, 60)],
    ['an uncompressed key', `04${'11'.repeat(64)}`],
    ['66 characters that are no point on the curve', `02${'ff'.repeat(32)}`],
  ])('a wrong key (%s) is said and not added', async (_what, text) => {
    await form();
    add(text);
    expect(keyError()).toContain(NOT_A_KEY);
    expect(members()).toEqual([ME[0].hex]);
  });

  it('the same key twice is said, mine too, whatever its letters\' case', async () => {
    await form();
    add(ANN);
    expect(members()).toEqual([ME[0].hex, ANN]);
    add(ANN.toUpperCase());
    expect(keyError()).toContain('already one of them');
    add(ME[0].hex);
    expect(keyError()).toContain('already one of them');
    expect(members()).toEqual([ME[0].hex, ANN]);
  });

  it('my key is always a member: the others can be taken off, mine has no way off', async () => {
    await form();
    add(`${ANN} ${BOB}`);
    expect(members()).toEqual([ME[0].hex, ANN, BOB]);
    const you = screen.getAllByTestId('live-newgroup-member')[0];
    expect(you.textContent).toBe(`You${ME[0].hex}`);
    expect(within(you).queryByRole('button')).toBeNull();
    expect(screen.getAllByTestId('live-newgroup-member-remove')).toHaveLength(2);
    fireEvent.click(screen.getAllByTestId('live-newgroup-member-remove')[0]);
    expect(members()).toEqual([ME[0].hex, BOB]);
  });

  it('more to sign than there are keys is said, and nothing can be made until it is put right', async () => {
    await form();
    add(`${ANN}\n${BOB}`);
    fireEvent.click(t('live-newgroup-sign-3'));
    expect(t('live-newgroup-must-sign').textContent).toContain('3 of 3 must sign');
    fireEvent.click(screen.getAllByTestId('live-newgroup-member-remove')[1]);
    expect(problem()).toContain('3 must sign, but there are only 2 keys');
    expect(makeButton().disabled).toBe(true);
    fireEvent.click(makeButton());
    expect(relay.told()).toEqual([]);
    fireEvent.click(t('live-newgroup-sign-2'));
    expect(q('live-newgroup-problem')).toBeNull();
    expect(t('live-newgroup-must-sign').textContent).toContain('2 of 2 must sign');
  });

  it('15 members at most: a paste that would make 16 adds none and says why, and at 15 no more can be typed', async () => {
    const others = Array.from({ length: 15 }, (_, i) => fakeKey(`member ${i}`).hex);
    await form();
    add(others.join(', '));
    expect(keyError()).toContain('These 15 keys would make 16 members. A shared wallet has at most 15 members.');
    expect(keyError()).toContain('stuck for good');
    expect(keyError()).toContain('None was added.');
    // No one key of them is the fault.
    expect(keyError()).not.toMatch(/Key \d+ of/);
    expect(members()).toEqual([ME[0].hex]);
    add(others.slice(0, 14).join(' '));
    expect(members()).toHaveLength(15);
    expect(q('live-newgroup-key')).toBeNull();
    expect(t('live-newgroup-full').textContent).toContain('15 members is the most');
  });

  it('several keys pasted at once are each added, parted by spaces, commas, or lines the field has dropped', async () => {
    const carol = fakeKey('carol').hex;
    await form();
    add(`${ANN}, ${BOB.toUpperCase()}`);
    // The line end between two keys is gone by the time a one-line field holds them.
    add(`${carol}${fakeKey('dan').hex}`);
    expect(members()).toEqual([ME[0].hex, ANN, BOB, carol, fakeKey('dan').hex]);
  });

  it('several keys pasted at once with one wrong among them: none is added, and it says which', async () => {
    await form();
    add(`${ANN}, nonsense, ${BOB}`);
    expect(keyError()).toContain('Key 2 of 3');
    expect(keyError()).toContain(NOT_A_KEY);
    expect(keyError()).toContain('None was added.');
    expect(members()).toEqual([ME[0].hex]);
  });

  it('made and told to the relay: its name, who must sign, its address from the list, and it is on the list', async () => {
    await form();
    type('live-newgroup-name', 'Family');
    add(`${ANN} ${BOB}`);
    expect(t('live-newgroup-must-sign').textContent).toContain('2 of 3 must sign');
    fireEvent.click(makeButton());
    await screen.findByTestId('live-newgroup-made');
    const group = makeGroup(2, [ANN, BOB, ME[0].hex], EVRMORE_MAINNET);
    expect(t('live-newgroup-made').textContent).toContain('Family is made');
    expect(t('live-newgroup-made').textContent).toContain('2 of 3 must sign');
    expect(t('live-newgroup-told')).toBeTruthy();
    expect(q('live-newgroup-not-told')).toBeNull();
    expect(t('live-newgroup-address').textContent).toBe(group.address);
    expect(relay.told()).toMatchObject([{ p2shAddress: group.address, threshold: 2, proposerPubkey: ME[0].hex }]);
    fireEvent.click(t('live-newgroup-done'));
    expect(t('live-groups-row').textContent).toContain('Family');
  });

  // The button that makes it is at the foot of the form: what it answers with is another page, read from its top.
  it('says it is made at the top of a page of its own, however far down the form was', async () => {
    await form();
    add(ANN);
    document.querySelector('.app-content')!.scrollTop = 400;
    fireEvent.click(makeButton());
    await screen.findByTestId('live-newgroup-made');
    expect(document.querySelector('.app-content')!.scrollTop).toBe(0);
  });

  it('made but not yet told to the relay: said, and it can be received at all the same', async () => {
    await form();
    add(ANN);
    relay.fault = 'down';
    fireEvent.click(makeButton());
    await screen.findByTestId('live-newgroup-made');
    expect(t('live-newgroup-not-told').textContent).toContain('The other members do not see it yet');
    expect(t('live-newgroup-not-told').textContent).toContain('sent again the next time');
    expect(q('live-newgroup-told')).toBeNull();
    expect(t('live-newgroup-address').textContent).toBe(makeGroup(2, [ANN, ME[0].hex], EVRMORE_MAINNET).address);
    fireEvent.click(t('live-newgroup-done'));
    expect(t('live-groups-not-told')).toBeTruthy();
  });

  it('what the store refuses is said in its words, and nothing is made', async () => {
    await form();
    add(ANN);
    const real = useGroupList.getState().make;
    act(() => useGroupList.setState({ make: async () => ({ ok: false, message: 'It could not be kept on this phone, so it was not made.' }) }));
    try {
      fireEvent.click(makeButton());
      await waitFor(() => expect(t('live-newgroup-error').textContent).toContain('It could not be kept on this phone'));
      expect(q('live-newgroup-made')).toBeNull();
    } finally {
      useGroupList.setState({ make: real });
    }
  });

  it('one of all, or all of all, to sign carries a word of what that means', async () => {
    await form();
    add(`${ANN} ${BOB}`);
    expect(q('live-newgroup-advice')).toBeNull();
    fireEvent.click(t('live-newgroup-sign-1'));
    expect(t('live-newgroup-advice').textContent).toContain('any one of them can take it all');
    fireEvent.click(t('live-newgroup-sign-3'));
    expect(t('live-newgroup-advice').textContent).toContain('one lost key and the money is stuck for good');
  });
});
