// The list of a person's shared wallets on Evrmore (store/groupList.ts) over the real engine and the real relay
// client, with the relays in memory, a stand-in for the Electrum server and for what Magic kept. The
// keys are made for this test.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const magic = vi.hoisted(() => ({
  values: {} as Record<string, string>,
  unreadable: [] as string[],
  fail: false,
  /** What happens while the phone is asked for them. */
  meanwhile: null as null | (() => Promise<unknown>),
}));
vi.mock('../services/nostr/relays', async () => await import('../test/fakeRelays'));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativeMagicRecords: {
    read: async () => {
      await magic.meanwhile?.();
      if (magic.fail) throw new Error('the phone cannot be asked');
      return { values: magic.values, unreadable: magic.unreadable };
    },
  },
}));

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { GROUP_PAGE, useGroupList, type GroupAccess } from './groupList';
import { liveService, useLiveStore } from './liveStore';
import { addressToElectrumScripthash, deriveAddress, mnemonicToSeed, pubkeyToAddress } from '../services/chain/keys';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../services/storage';
import { EVRMORE_MAINNET, EVRMORE_TESTNET, RAVENCOIN_MAINNET, type ChainNetwork } from '../services/chain/chainParams';
import { LiveWalletService } from '../services/chain/liveWallet';
import { makeGroup, proposeSpend, type GroupRecord } from '../services/chain/multisig';
import { readP2shUtxos, txFromHex, verifyP2shSignature } from '../services/chain/p2sh';
import { fakeSpendingChain, type FakeSpendingChain } from '../test/fakeGroupPayments';
import { useGroupPayments } from './groupPayments';
import { fakeKey, fakeKeys, fakeRelay, flood, openedNote, recordOf, recordOfSixteen, type FakeKey, type FakeRelay } from '../test/fakeGroups';
import { fakeRelays } from '../test/fakeRelays';
import { publishProposal } from '../services/nostr/groupRelay';

const EVR = 100_000_000n;
const ME = fakeKeys('me');
const OTHER = fakeKeys('another wallet of mine');
const ANN = fakeKey('ann').hex;
const BOB = fakeKey('bob').hex;

const state = () => useGroupList.getState();
let relay: FakeRelay;
let chain: FakeSpendingChain;

const access =
  (keys: readonly FakeKey[] = ME, net: ChainNetwork = EVRMORE_MAINNET) =>
  async (): Promise<GroupAccess> => ({ client: chain.client, net, keys, reach: async () => null, next: async () => null });
const open = (keys: readonly FakeKey[] = ME, net: ChainNetwork = EVRMORE_MAINNET) => state().open(access(keys, net));

const listKey = (keys: readonly FakeKey[] = ME, net: ChainNetwork = EVRMORE_MAINNET) => `groupList:${net.chainId}:${keys[0].hex}`;
const onPhone = async (keys: readonly FakeKey[] = ME, net: ChainNetwork = EVRMORE_MAINNET) =>
  (await getStorage().get<{ record: GroupRecord; [more: string]: unknown }[]>(listKey(keys, net))) ?? [];
const addresses = (rows: readonly { address: string }[]) => rows.map((r) => r.address);
/** The keys of the last question, sorted. */
const lastAsked = () => [...relay.asked().at(-1)!].sort();

/** What Magic kept of a group, under its address. */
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
function magicKept(records: object, chainName = 'evrmore_mainnet') {
  magic.values = { ...magic.values, [`multisigs:${chainName}`]: JSON.stringify(records) };
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  relay = fakeRelay();
  chain = fakeSpendingChain();
  vi.stubGlobal('fetch', relay.fetch);
  Object.assign(magic, { values: {}, unreadable: [], fail: false, meanwhile: null });
});

afterEach(() => {
  state().close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('1. only what the engine accepts is a group', () => {
  const good = recordOf(2, [ANN, ME[1].hex]);
  const other = recordOf(2, [BOB, ME[0].hex]);

  it('from the relay: a record whose keys do not give its address, or that is of another chain, is none', async () => {
    relay.register(good);
    // Another group's address under these keys: money sent there would be someone else's.
    relay.register({ ...recordOf(2, [BOB, ME[1].hex]), p2shAddress: recordOf(2, [BOB, ANN]).p2shAddress });
    relay.register({ ...recordOf(2, [BOB, ME[2].hex]), threshold: 1 });
    relay.register(recordOf(2, [ANN, ME[0].hex], ANN, EVRMORE_TESTNET));
    await open();
    expect(state().relay).toBe('ok');
    expect(addresses(state().added)).toEqual([good.p2shAddress]);
    expect(state().addedCount).toBe(1);
  });

  it('the row is what the engine read: its keys in lowercase, the script of those keys, which of them are mine', async () => {
    // A key may come in capitals, as Magic's records have some.
    relay.register({ ...good, participantPubkeys: good.participantPubkeys.map((key) => (key === ANN ? key.toUpperCase() : key)) });
    await open();
    const [row] = state().added;
    const group = makeGroup(2, [ANN, ME[1].hex], EVRMORE_MAINNET);
    expect(row).toMatchObject({ address: group.address, threshold: 2, pubkeys: group.pubkeys, myKeys: [ME[1].hex] });
    expect(row.group).toEqual(group);
  });

  it('from the phone: a row whose record no longer gives its address is not shown, and stays where it is', async () => {
    const changed = { record: { ...other, threshold: 1 }, from: 'here' };
    await getStorage().set(listKey(), [{ record: good, from: 'here' }, changed]);
    await open();
    expect(addresses(state().rows)).toEqual([good.p2shAddress]);
    expect(addresses([...state().added, ...state().hidden])).toEqual([]);
    await state().rename(good.p2shAddress, 'Rent');
    expect(await onPhone()).toEqual([{ record: good, from: 'here', name: 'Rent' }, changed]);
  });

  it("from Magic's records: one whose keys do not give its address is none, and is named as not read", async () => {
    const wrong = { ...other, p2shAddress: recordOf(2, [BOB, ANN]).p2shAddress };
    magicKept({ ...magicOf(good), ...magicOf(wrong) });
    await open();
    expect(addresses(state().rows)).toEqual([good.p2shAddress]);
    expect(state().magicUnread).toEqual([{ name: wrong.p2shAddress, why: 'wrong' }]);
    expect((await onPhone()).map((r) => r.record.p2shAddress)).toEqual([good.p2shAddress]);
  });
});

describe('2. whose it is', () => {
  const theirs = recordOf(2, [ANN, ME[0].hex], ANN);

  it('one the relay alone names is listed apart with no address to receive at, and nothing of it is on the phone', async () => {
    relay.register(theirs);
    await open();
    expect(state().rows).toEqual([]);
    expect(state().added).toMatchObject([{ address: theirs.p2shAddress, mine: false, receiveAt: null, balance: null }]);
    expect(await onPhone()).toEqual([]);
    expect(chain.asked).toEqual([]);
  });

  it('kept, it is mine and can be received at, and the choice is remembered without the relay', async () => {
    relay.register(theirs);
    await open();
    await state().keep(theirs.p2shAddress);
    expect(state().added).toEqual([]);
    expect(state().addedCount).toBe(0);
    expect(state().rows).toMatchObject([{ address: theirs.p2shAddress, mine: true, receiveAt: theirs.p2shAddress }]);

    state().close();
    relay.fault = 'down';
    await open();
    expect(state().rows).toMatchObject([{ address: theirs.p2shAddress, mine: true, receiveAt: theirs.p2shAddress }]);
  });

  it('a name alone does not make it mine', async () => {
    relay.register(theirs);
    await open();
    await state().rename(theirs.p2shAddress, 'Who is this');
    expect(state().rows).toEqual([]);
    expect(state().added).toMatchObject([{ address: theirs.p2shAddress, name: 'Who is this', mine: false, receiveAt: null }]);
    expect(chain.asked).toEqual([]);
  });

  it("one made here, or found in Magic's records, is mine", async () => {
    const magics = recordOf(2, [BOB, ME[2].hex]);
    magicKept(magicOf(magics));
    await open();
    const made = await state().make(2, [ANN, ME[0].hex], '');
    expect(made).toMatchObject({ ok: true, address: theirs.p2shAddress });
    expect(state().rows).toMatchObject([
      { address: magics.p2shAddress, mine: true, receiveAt: magics.p2shAddress },
      { address: theirs.p2shAddress, mine: true, receiveAt: theirs.p2shAddress },
    ]);
    expect(state().added).toEqual([]);
  });

  it("one the relay named and Magic's records also hold is mine", async () => {
    relay.register(theirs);
    await open();
    await state().rename(theirs.p2shAddress, 'Ann and me');
    expect(state().rows).toEqual([]);
    magicKept(magicOf(theirs, { label: 'Old name' }));
    await state().refresh();
    expect(state().rows).toMatchObject([{ address: theirs.p2shAddress, mine: true, name: 'Ann and me' }]);
  });

  it('one of 16 keys is shown and marked never to pay into, wherever it came from', async () => {
    const many = (name: string) => [ME[0].hex, ...Array.from({ length: 15 }, (_, i) => fakeKey(`${name} ${i}`).hex)];
    const fromRelay = recordOfSixteen(many('relay'));
    const fromMagic = recordOfSixteen(many('magic'));
    relay.register(fromRelay);
    magicKept(magicOf(fromMagic));
    await open();
    const never = { unpayable: true, receiveAt: null, group: null, balance: null };
    expect(state().rows).toMatchObject([{ address: fromMagic.p2shAddress, mine: true, ...never }]);
    expect(state().added).toMatchObject([{ address: fromRelay.p2shAddress, mine: false, ...never }]);
    await state().keep(fromRelay.p2shAddress);
    expect(state().rows[1]).toMatchObject({ address: fromRelay.p2shAddress, mine: true, ...never });
    expect(state().rows[1].pubkeys).toHaveLength(16);
    // And none is made here.
    expect(await state().make(2, many('here'), '')).toMatchObject({ ok: false });
    expect(state().rows).toHaveLength(2);
  });

  it('making one somebody added me to, from the same keys, makes it mine', async () => {
    const theirs = recordOf(2, [ANN, ME[0].hex], ANN);
    relay.register(theirs);
    await open();
    // On the phone, and still not mine: a name alone keeps nothing.
    await state().rename(theirs.p2shAddress, 'Theirs');
    expect(state().added).toMatchObject([{ address: theirs.p2shAddress, mine: false, receiveAt: null }]);
    expect(state().rows).toEqual([]);

    expect(await state().make(2, [ME[0].hex, ANN], '')).toMatchObject({ ok: true, address: theirs.p2shAddress });
    expect(state().added).toEqual([]);
    expect(state().rows).toMatchObject([{ address: theirs.p2shAddress, mine: true, name: 'Theirs', receiveAt: theirs.p2shAddress }]);
    expect(await onPhone()).toMatchObject([{ from: 'here' }]);
  });
});

describe('3. nothing is lost', () => {
  it('a row is hidden, never deleted, and can be shown again', async () => {
    await open();
    const made = await state().make(2, [ANN, ME[0].hex], 'Rent');
    if (!made.ok) throw new Error(made.message);
    await state().hide(made.address);
    expect(state().rows).toEqual([]);
    expect(state().hidden).toMatchObject([{ address: made.address, name: 'Rent', hidden: true, mine: true }]);
    expect(await onPhone()).toHaveLength(1);

    state().close();
    await open();
    expect(state().rows).toEqual([]);
    expect(addresses(state().hidden)).toEqual([made.address]);
    await state().show(made.address);
    expect(state().rows).toMatchObject([{ address: made.address, name: 'Rent', hidden: false, receiveAt: made.address }]);
    expect(state().hidden).toEqual([]);
  });

  it('one somebody added me to, hidden, stays hidden though the relay names it again, and comes back as theirs', async () => {
    const theirs = recordOf(2, [ANN, ME[0].hex], ANN);
    relay.register(theirs);
    await open();
    await state().hide(theirs.p2shAddress);
    state().close();
    await open();
    expect(state().added).toEqual([]);
    expect(state().addedCount).toBe(0);
    expect(state().hidden).toMatchObject([{ address: theirs.p2shAddress, mine: false, receiveAt: null }]);
    await state().show(theirs.p2shAddress);
    expect(state().added).toMatchObject([{ address: theirs.p2shAddress, mine: false, receiveAt: null }]);
    expect(state().rows).toEqual([]);
  });

  it('a new group is on the phone before the relay is told', async () => {
    await open();
    let seen: unknown;
    relay.onCall = async (call) => {
      if ('publish' in call) seen = await onPhone();
    };
    const made = await state().make(2, [ANN, ME[0].hex], '');
    expect(made).toMatchObject({ ok: true, published: true });
    expect(seen).toMatchObject([{ record: { p2shAddress: made.ok && made.address }, from: 'here', unpublished: true }]);
    expect(relay.records()).toMatchObject([{ p2shAddress: made.ok && made.address, proposerPubkey: ME[0].hex }]);
    expect(state().rows).toMatchObject([{ unpublished: false }]);
  });

  it.each([['down'], ['refusing']] as const)(
    'the relays not taking it (%s) leaves it usable, marked as not yet seen by the others, and it is told at the next open',
    async (fault) => {
      await open();
      relay.fault = fault;
      const made = await state().make(2, [ANN, ME[0].hex], '');
      if (!made.ok) throw new Error(made.message);
      expect(made.published).toBe(false);
      expect(state().rows).toMatchObject([{ address: made.address, receiveAt: made.address, unpublished: true }]);

      // Still not there: nothing is told to relays that did not answer, and the mark stays.
      state().close();
      relay.calls.length = 0;
      await open();
      expect(relay.told()).toHaveLength(fault === 'down' ? 0 : 1);
      expect(state().rows).toMatchObject([{ address: made.address, receiveAt: made.address, unpublished: true }]);

      state().close();
      relay.fault = null;
      await open();
      expect(relay.records()).toMatchObject([{ p2shAddress: made.address }]);
      expect(state().rows).toMatchObject([{ address: made.address, unpublished: false }]);
      expect((await onPhone())[0].unpublished).toBeUndefined();
    },
  );

  it('one the relay turns out to have already is not sent again', async () => {
    await open();
    relay.fault = 'down';
    const made = await state().make(2, [ANN, ME[0].hex], '');
    relay.fault = null;
    // The answer was lost, or Ann made the same one.
    relay.register(recordOf(2, [ANN, ME[0].hex], ANN));
    relay.calls.length = 0;
    await state().refresh();
    expect(relay.told()).toEqual([]);
    expect(state().rows).toMatchObject([{ address: made.ok && made.address, unpublished: false }]);
    expect(state().added).toEqual([]);
  });

  it('one that could not be kept on the phone is not made, and the relay is not told', async () => {
    await open();
    class Full extends MemoryStorageAdapter {
      async set(): Promise<void> {
        throw new Error('full');
      }
    }
    setStorageForTests(new Full());
    relay.calls.length = 0;
    expect(await state().make(2, [ANN, ME[0].hex], '')).toMatchObject({ ok: false });
    expect(relay.calls).toEqual([]);
    expect(state().rows).toEqual([]);
  });
});

describe('more sent to my keys than a relay gives at once', () => {
  const toMe = (count?: number, mark?: string) => flood(ME[0].hex, count, mark);

  it.each<[string, () => void]>([
    ['one of the two relays', () => fakeRelays.given(toMe())],
    ['both', () => {
      fakeRelays.given(toMe());
      fakeRelays.behind = toMe(500, 'b');
    }],
    ['one of them, the other silent', () => {
      fakeRelays.silent = true;
      fakeRelays.behind = toMe();
    }],
  ])('the list says it was cut: from %s', async (_, sent) => {
    sent();
    await open();
    expect(state()).toMatchObject({ relay: 'ok', cut: true });
  });

  it.each<[string, () => void]>([
    ['nothing was sent', () => undefined],
    ['one short of what a relay gives at once', () => fakeRelays.given(toMe(499))],
    ['a relay is silent and the other is not full', () => {
      fakeRelays.silent = true;
      fakeRelays.behind = toMe(3);
    }],
  ])('a list read whole says nothing of it: %s', async (_, sent) => {
    sent();
    await open();
    expect(state()).toMatchObject({ relay: 'ok', cut: false });
  });

  it('a wallet just made with me can be behind a stranger’s notes: the list says so, and keeps what the phone has', async () => {
    await open();
    const made = await state().make(2, [ANN, ME[0].hex], 'Rent');
    relay.register(recordOf(2, [BOB, ME[0].hex], BOB));
    fakeRelays.given(toMe());
    await state().refresh();
    expect(state()).toMatchObject({ cut: true, addedCount: 0 });
    expect(state().rows).toMatchObject([{ address: made.ok && made.address, name: 'Rent' }]);
  });

  it('what one read said is not left for the next: a whole one says nothing, and none answering says only that', async () => {
    const sent = toMe();
    fakeRelays.given(sent);
    await open();
    expect(state().cut).toBe(true);
    sent.forEach(fakeRelays.lose);
    await state().refresh();
    expect(state()).toMatchObject({ relay: 'ok', cut: false });
    fakeRelays.given(sent);
    await state().refresh();
    expect(state().cut).toBe(true);
    relay.fault = 'down';
    await state().refresh();
    expect(state()).toMatchObject({ relay: 'unreachable', cut: false });
  });
});

describe('4. gaps are said', () => {
  it.each([
    ['down', 'unreachable'],
  ] as const)('the relays %s: the list of the phone stays, and says they could not be asked (%s)', async (fault, said) => {
    await open();
    const made = await state().make(2, [ANN, ME[0].hex], 'Rent');
    relay.register(recordOf(2, [BOB, ME[1].hex], BOB));
    state().close();

    relay.fault = fault;
    await open();
    expect(state().relay).toBe(said);
    expect(state().rows).toMatchObject([{ address: made.ok && made.address, name: 'Rent' }]);
    expect(state().loading).toBe(false);

    relay.fault = null;
    await state().refresh();
    expect(state().relay).toBe('ok');
    expect(state().addedCount).toBe(1);
  });

  it('until the relay answered, it is not said to have', async () => {
    let release = () => {};
    relay.hold = new Promise<void>((done) => (release = done));
    const opening = open();
    await vi.waitFor(() => expect(relay.asked()).toHaveLength(1));
    expect(state()).toMatchObject({ relay: null, loading: true });
    release();
    await opening;
    expect(state()).toMatchObject({ relay: 'ok', loading: false });
  });

  it("what Magic's records could not read: how many, and which, of this chain", async () => {
    const good = recordOf(2, [ANN, ME[0].hex]);
    const noCount = recordOf(2, [BOB, ME[0].hex]);
    const notMine = recordOf(2, [ANN, BOB]);
    const broken = magicOf(noCount);
    delete (broken[noCount.p2shAddress] as { threshold?: number }).threshold;
    magicKept({ ...magicOf(good), ...broken, ...magicOf(notMine) });
    // Another chain's are another list's.
    magicKept({ Eunread: { blockchain: 'evrmore_testnet' } }, 'evrmore_testnet');
    await open();
    expect(addresses(state().rows)).toEqual([good.p2shAddress]);
    expect(state().magicUnread).toEqual([
      { name: noCount.p2shAddress, why: 'field' },
      { name: notMine.p2shAddress, why: 'not-mine' },
    ]);
    expect(state().magicFailed).toBe(false);

    // The whole list, when the phone cannot open its copy.
    magic.values = {};
    magic.unreadable = ['multisigs:evrmore_mainnet'];
    await state().refresh();
    expect(state().magicUnread).toEqual([{ name: null, why: 'locked' }]);
    // What came over before is still there.
    expect(addresses(state().rows)).toEqual([good.p2shAddress]);
  });

  it("one of Magic's that is not listed here is said with the name the old app showed it by", async () => {
    const notMine = recordOf(2, [ANN, BOB]);
    const wrong = { ...recordOf(2, [BOB, ME[0].hex]), p2shAddress: recordOf(2, [ANN, ME[0].hex]).p2shAddress };
    magicKept({ ...magicOf(notMine, { label: 'Shop till' }), ...magicOf(wrong, { label: ' Flat rent ' }) });
    await open();
    expect(state().magicUnread).toEqual([
      { name: notMine.p2shAddress, why: 'not-mine', label: 'Shop till' },
      { name: wrong.p2shAddress, why: 'wrong', label: 'Flat rent' },
    ]);
  });

  it("the phone not answering for Magic's records is said, and the rest goes on", async () => {
    relay.register(recordOf(2, [ANN, ME[0].hex], ANN));
    magic.fail = true;
    await open();
    expect(state()).toMatchObject({ magicFailed: true, relay: 'ok', addedCount: 1, loading: false });
  });

  it("one Magic kept on another chain is not called unreadable here: it is on its own chain's list", async () => {
    const onTestnet = recordOf(2, [ANN, ME[0].hex], ANN, EVRMORE_TESTNET);
    magicKept(magicOf(onTestnet), 'evrmore_testnet');
    await open();
    expect(state()).toMatchObject({ magicUnread: [], rows: [], added: [], hidden: [] });
    await open(ME, EVRMORE_TESTNET);
    expect(addresses(state().rows)).toEqual([onTestnet.p2shAddress]);
    expect(state().magicUnread).toEqual([]);
  });

  it('a balance that could not be read is unknown, never zero', async () => {
    await open();
    const made = await state().make(2, [ANN, ME[0].hex], '');
    expect(state().rows[0].balance).toEqual({ coin: 0n, assets: {}, leftOut: [] });
    chain.down = true;
    await state().refresh();
    expect(state().rows).toMatchObject([{ address: made.ok && made.address, balance: null }]);
    expect(state().loading).toBe(false);
  });

  it('an output on its address that cannot be read does not hide the rest: the balance is known and names what it left out', async () => {
    const group = makeGroup(2, [ANN, ME[0].hex], EVRMORE_MAINNET);
    chain.pay(group.script, 5n * EVR, { SATORI: 2n * EVR }, 1);
    await open();
    await state().make(2, [ANN, ME[0].hex], '');
    expect(state().rows[0].balance).toEqual({
      coin: 5n * EVR,
      assets: { SATORI: 2n * EVR },
      leftOut: [{ txid: expect.stringMatching(/^[0-9a-f]{64}$/), vout: 2 }],
    });
  });

  it('with no wallet of this kind open there is no list, and it says why', async () => {
    await state().open(async () => {
      throw new Error('Live wallet is locked');
    });
    expect(state()).toMatchObject({ problem: expect.stringContaining('Evrmore'), rows: [], relay: null, loading: false });
    await open(ME, RAVENCOIN_MAINNET);
    expect(state()).toMatchObject({ problem: expect.stringContaining('Evrmore'), rows: [], relay: null, loading: false });
    expect(relay.calls).toEqual([]);
  });
});

describe('5. hundreds of groups I never joined', () => {
  // Each is a note to verify and open: two hundred are four pages.
  it('are read with one question, drawn a page at a time with their count, written nowhere and never looked up on the chain', async () => {
    for (let i = 0; i < 200; i++) relay.register(recordOf(1, [fakeKey(`stranger ${i}`).hex, ME[i % 3].hex]));
    // A real one, registered after them all.
    const real = recordOf(2, [ANN, BOB, ME[2].hex], ANN);
    relay.register(real);
    await open();

    expect(relay.calls).toHaveLength(1);
    expect(lastAsked()).toEqual(ME.map((k) => k.hex).sort());

    expect(state().added).toHaveLength(GROUP_PAGE);
    expect(state().addedCount).toBe(201);
    expect(state().rows).toEqual([]);
    expect(await onPhone()).toEqual([]);
    expect(chain.asked).toEqual([]);

    await state().more();
    expect(state().added).toHaveLength(2 * GROUP_PAGE);
    expect(state().addedCount).toBe(201);

    // The real one is among them however many came first: kept by its address, it alone is read from the chain.
    await state().keep(real.p2shAddress);
    expect(addresses(state().rows)).toEqual([real.p2shAddress]);
    expect(state().addedCount).toBe(200);
    expect(await onPhone()).toHaveLength(1);
    expect(chain.asked).toEqual([chain.scripthash(makeGroup(2, [ANN, BOB, ME[2].hex], EVRMORE_MAINNET).script)]);
    expect(relay.calls).toHaveLength(1);
  }, 60_000);

  it('the chain is read for what is mine and shown, and for nothing else', async () => {
    const mine = makeGroup(2, [ANN, ME[0].hex], EVRMORE_MAINNET);
    const hidden = makeGroup(2, [BOB, ME[0].hex], EVRMORE_MAINNET);
    relay.register(recordOf(2, [ANN, BOB, ME[1].hex], ANN));
    chain.pay(mine.script, 5n * EVR, { SATORI: 2n * EVR });
    chain.pay(mine.script, 1n * EVR, { SATORI: 3n * EVR, LOLLIPOP: EVR });
    await open();
    await state().make(2, [ANN, ME[0].hex], '');
    await state().make(2, [BOB, ME[0].hex], '');
    await state().hide(hidden.address);
    state().close();
    chain.calls.length = 0;

    await open();
    expect(chain.asked).toEqual([chain.scripthash(mine.script)]);
    expect(state().rows).toMatchObject([{ address: mine.address, balance: { coin: 6n * EVR, assets: { SATORI: 5n * EVR, LOLLIPOP: EVR } } }]);
    expect(state().hidden[0].balance).toBeNull();
    expect(state().added[0].balance).toBeNull();

    // Shown again, it is read then.
    await state().show(hidden.address);
    expect(chain.asked).toEqual([chain.scripthash(mine.script), chain.scripthash(hidden.script)]);
    expect(state().rows[1]).toMatchObject({ address: hidden.address, balance: { coin: 0n, assets: {} } });
  });
});

describe('6. rows belong to one wallet and one chain', () => {
  it("another wallet's groups, and another chain's, are never shown", async () => {
    // One somebody added me to on the other chain.
    const there = recordOf(2, [ANN, ME[1].hex], ANN, EVRMORE_TESTNET);
    relay.register(there);
    await open();
    const made = await state().make(2, [ANN, ME[0].hex], 'Rent');
    expect(addresses(state().rows)).toEqual([made.ok && made.address]);

    await open(OTHER);
    expect(state()).toMatchObject({ rows: [], added: [], hidden: [], addedCount: 0, myKey: OTHER[0].hex });
    await open(ME, EVRMORE_TESTNET);
    expect(state()).toMatchObject({ rows: [], added: [{ address: there.p2shAddress }], hidden: [], addedCount: 1 });

    await open();
    expect(state().rows).toMatchObject([{ address: made.ok && made.address, name: 'Rent' }]);
    expect(await onPhone(OTHER)).toEqual([]);
    expect(await onPhone(ME, EVRMORE_TESTNET)).toEqual([]);
  });

  it("an answer that arrives after the wallet was switched changes nothing of the other's", async () => {
    // Mine: one made while the relay was away, and one somebody added me to.
    await open();
    relay.fault = 'down';
    const made = await state().make(2, [ANN, ME[0].hex], '');
    relay.fault = null;
    relay.register(recordOf(2, [BOB, ME[1].hex], BOB));
    magicKept(magicOf(recordOf(2, [ANN, BOB, ME[2].hex])));
    state().close();
    relay.calls.length = 0;

    let release = () => {};
    relay.hold = new Promise<void>((done) => (release = done));
    const first = open();
    await vi.waitFor(() => expect(relay.asked()).toHaveLength(1));
    relay.hold = Promise.resolve();
    await open(OTHER);
    release();
    await first;
    await new Promise((done) => setTimeout(done, 20));
    // Whatever was held back is drawn now.
    await state().more();

    expect(state()).toMatchObject({ myKey: OTHER[0].hex, rows: [], added: [], hidden: [], addedCount: 0, loading: false });
    expect(await onPhone(OTHER)).toEqual([]);
    // Nothing of the first was lost either.
    expect((await onPhone()).map((r) => r.record.p2shAddress)).toContain(made.ok && made.address);
  });

  it('a look that is over asks the server about no further shared wallet', async () => {
    // More of mine than are asked about at once.
    const many = Array.from({ length: 6 }, (_, i) => recordOf(2, [fakeKey(`member ${i}`).hex, ME[0].hex]));
    await getStorage().set(listKey(), many.map((record) => ({ record, from: 'here' })));
    const theirs = makeGroup(2, [ANN, OTHER[0].hex], EVRMORE_MAINNET);
    await getStorage().set(listKey(OTHER), [{ record: recordOf(2, [ANN, OTHER[0].hex]), from: 'here' }]);
    chain.pay(theirs.script, 3n * EVR);

    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    chain.before = () => held;
    const first = open();
    await vi.waitFor(() => expect(chain.asked).toHaveLength(4));
    chain.before = () => undefined;
    await open(OTHER);
    release();
    await first;

    expect(chain.asked).toHaveLength(5);
    expect(chain.asked.at(-1)).toBe(chain.scripthash(theirs.script));
    expect(state()).toMatchObject({ myKey: OTHER[0].hex, rows: [{ address: theirs.address, balance: { coin: 3n * EVR } }], loading: false });
  });

  it.each(['ends', 'fails'] as const)('a balance asked by a look that is over, and that %s late, leaves what a newer look read', async (how) => {
    const group = makeGroup(2, [ANN, ME[0].hex], EVRMORE_MAINNET);
    await getStorage().set(listKey(), [{ record: recordOf(2, [ANN, ME[0].hex]), from: 'here' }]);
    chain.pay(group.script, 3n * EVR);

    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    // The server has its answer of 3 and is slow to hand it over.
    chain.after = () =>
      held.then(() => {
        if (how === 'fails') throw new Error('no answer');
      });
    const first = open();
    await vi.waitFor(() => expect(chain.asked).toHaveLength(1));
    chain.after = () => undefined;
    chain.pay(group.script, 2n * EVR);
    await state().refresh();
    const newer = [{ address: group.address, balance: { coin: 5n * EVR } }];
    expect(state().rows).toMatchObject(newer);
    release();
    await first;
    // The old look draws nothing: what it left behind would show at the next draw.
    await state().more();

    expect(state().rows).toMatchObject(newer);
  });

  it('what a person does with a row is written to the list it was drawn from', async () => {
    const theirs = recordOf(2, [ANN, ME[0].hex], ANN);
    relay.register(theirs);
    await open();
    await state().keep(theirs.p2shAddress);
    await open(OTHER);
    await state().keep(theirs.p2shAddress);
    await state().hide(theirs.p2shAddress);
    expect(await onPhone(OTHER)).toEqual([]);
    expect(await onPhone()).toMatchObject([{ kept: true }]);
    expect((await onPhone())[0].hidden).toBeUndefined();
  });

  it("the wallet changed and the relay cannot be asked: refresh() shows nothing of the first wallet's", async () => {
    relay.register(recordOf(2, [ANN, ME[0].hex], ANN));
    let keys: readonly FakeKey[] = ME;
    await state().open(async () => ({ client: chain.client, net: EVRMORE_MAINNET, keys, reach: async () => null, next: async () => null }));
    await state().make(2, [BOB, ME[0].hex], 'Mine');
    expect(state()).toMatchObject({ myKey: ME[0].hex, addedCount: 1 });
    expect(state().rows).toHaveLength(1);

    keys = OTHER;
    relay.fault = 'down';
    await state().refresh();
    expect(state()).toMatchObject({ myKey: OTHER[0].hex, rows: [], added: [], addedCount: 0, hidden: [], relay: 'unreachable', loading: false });
  });

  /** ME's list, open, its wallet slow to answer from then on: until the function given back is called. */
  async function openSlow() {
    let held: Promise<void> | null = null;
    let answer = () => {};
    await state().open(async () => {
      await held;
      return access()();
    });
    held = new Promise((resolve) => (answer = resolve));
    return answer;
  }

  it.each(['left closed', 'opened again'])('kept, and the screen closed at once, then %s, before the wallet answered: it is mine', async (then) => {
    const theirs = recordOf(2, [ANN, ME[0].hex], ANN);
    relay.register(theirs);
    const answer = await openSlow();
    const kept = state().keep(theirs.p2shAddress);
    state().close();
    if (then === 'opened again') await open();
    answer();
    await kept;
    if (then === 'left closed') await open();
    expect(addresses(state().rows)).toEqual([theirs.p2shAddress]);
    expect(await onPhone()).toMatchObject([{ kept: true }]);
  });

  it("kept, and another wallet's list opened before the wallet answered, which names it too: kept in the first alone", async () => {
    const both = recordOf(2, [ANN, ME[0].hex, OTHER[0].hex], ANN);
    relay.register(both);
    const answer = await openSlow();
    const kept = state().keep(both.p2shAddress);
    await open(OTHER);
    answer();
    await kept;
    expect(await onPhone(OTHER)).toEqual([]);
    expect(addresses(state().added)).toEqual([both.p2shAddress]);
    expect(await onPhone()).toMatchObject([{ record: { p2shAddress: both.p2shAddress }, from: 'relay', kept: true }]);
  });
});

describe('7. nothing is asked until the person opens this', () => {
  // BIP39's own test vector.
  const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

  it('a wallet brought in by its words asks the relay nothing; the first call, at open, tells it the public keys', async () => {
    const service = new LiveWalletService(chain.client);
    await service.import(PHRASE, 'pw');
    const { keys } = await service.channelAccess();
    const theirs = recordOf(2, [ANN, bytesToHex(keys[0].publicKey)], ANN);
    relay.register(theirs);
    expect(relay.calls).toEqual([]);

    await state().open(() => service.channelAccess());
    expect(relay.calls).toHaveLength(1);
    const next = bytesToHex(deriveAddress(await mnemonicToSeed(PHRASE), EVRMORE_MAINNET, 0, 0, keys.length).publicKey);
    expect(lastAsked()).toEqual([...keys.map((k) => bytesToHex(k.publicKey)), next].sort());
    // Found with nothing but the words.
    expect(addresses(state().added)).toEqual([theirs.p2shAddress]);
    expect(state().myKey).toBe(bytesToHex(service.deriveKey(0).publicKey));
  }, 60_000);

  it("left to itself, open() takes the open wallet's own server, chain and keys", async () => {
    const theirs = recordOf(2, [ANN, ME[0].hex], ANN);
    relay.register(theirs);
    const given = vi.spyOn(liveService(), 'channelAccess').mockResolvedValue({ client: chain.client, net: EVRMORE_MAINNET, keys: ME as never, coins: async () => [], reach: async () => null, next: async () => null });
    await state().open();
    expect(given).toHaveBeenCalledTimes(1);
    expect(addresses(state().added)).toEqual([theirs.p2shAddress]);
  });
});

describe('8. a name and "hidden" stay on the phone', () => {
  it("neither is sent: a note holds the record's own fields, and a question my keys, nothing else", async () => {
    const theirs = recordOf(2, [BOB, ME[1].hex], BOB);
    relay.register(theirs);
    await open();
    const made = await state().make(2, [ANN, ME[0].hex], 'Rent with Ann');
    if (!made.ok) throw new Error(made.message);
    await state().rename(made.address, 'Our flat');
    await state().hide(made.address);
    await state().show(made.address);
    await state().rename(theirs.p2shAddress, 'From Bob');
    await state().keep(theirs.p2shAddress);
    await state().hide(theirs.p2shAddress);
    await state().refresh();

    expect(state().rows).toMatchObject([{ address: made.address, name: 'Our flat' }]);
    expect(state().hidden).toMatchObject([{ address: theirs.p2shAddress, name: 'From Bob', mine: true }]);
    // Every word written, opened as a member reads it.
    const sent = relay.calls.flatMap((call) => ('publish' in call ? call.publish.flatMap(openedNote) : []));
    for (const word of ['Rent', 'flat', 'Bob', 'name', 'hidden', 'kept', 'label']) expect(JSON.stringify(sent)).not.toContain(word);
    for (const { content } of sent) {
      expect(Object.keys(JSON.parse(content) as object).sort()).toEqual(['blockchain', 'createdAt', 'p2shAddress', 'participantPubkeys', 'threshold', 'v']);
    }
    for (const call of relay.calls) if ('read' in call) expect(Object.keys(call.read).sort()).toEqual(['kinds', 'to']);
  });

  it("those Magic kept come over with its records, and after that the phone's own stand", async () => {
    const family = recordOf(2, [ANN, ME[0].hex]);
    const old = recordOf(2, [BOB, ME[0].hex]);
    magicKept({ ...magicOf(family, { label: 'Family' }), ...magicOf(old, { label: 'Old one', hidden: true }) });
    await open();
    expect(state().rows).toMatchObject([{ address: family.p2shAddress, name: 'Family', mine: true, unpublished: false }]);
    expect(state().hidden).toMatchObject([{ address: old.p2shAddress, name: 'Old one', mine: true }]);

    await state().show(old.p2shAddress);
    await state().rename(family.p2shAddress, 'Home');
    state().close();
    await open();
    expect(state().rows).toMatchObject([
      { address: family.p2shAddress, name: 'Home' },
      { address: old.p2shAddress, name: 'Old one', hidden: false },
    ]);
    expect(state().hidden).toEqual([]);
    // Magic's server kept them and the relays do not have them: told from here.
    expect(relay.told().map((w) => w.p2shAddress).sort()).toEqual([family.p2shAddress, old.p2shAddress].sort());
  });

  it('a name is cut at its 40 characters, given when it is made or after', async () => {
    await open();
    const made = await state().make(2, [ANN, ME[0].hex], `  ${'n'.repeat(55)}  `);
    expect(state().rows).toMatchObject([{ name: 'n'.repeat(40) }]);
    await state().rename(made.ok ? made.address : '', 'r'.repeat(41));
    expect(state().rows).toMatchObject([{ name: 'r'.repeat(40) }]);
    expect(await onPhone()).toMatchObject([{ name: 'r'.repeat(40) }]);
  });
});

describe('making one', () => {
  it('gives every member the same address whatever order the keys came in, and names me as the one who made it', async () => {
    await open();
    const made = await state().make(2, [` ${BOB} `, ME[1].hex.toUpperCase(), ANN], '  Flat  ');
    const group = makeGroup(2, [ANN, BOB, ME[1].hex], EVRMORE_MAINNET);
    expect(made).toEqual({ ok: true, address: group.address, published: true });
    expect(state().rows).toMatchObject([{ address: group.address, name: 'Flat', threshold: 2, pubkeys: group.pubkeys, myKeys: [ME[1].hex] }]);
    expect(relay.records()).toMatchObject([{ p2shAddress: group.address, participantPubkeys: group.pubkeys, proposerPubkey: ME[1].hex, threshold: 2 }]);
  });

  it('refuses keys that cannot make one, and one with no key of mine, and writes and sends nothing', async () => {
    await open();
    relay.calls.length = 0;
    for (const [threshold, keys] of [
      [2, [ANN, BOB]],
      [3, [ANN, ME[0].hex]],
      [1, [ME[0].hex]],
      [2, [ME[0].hex, ME[0].hex]],
      [2, [ME[0].hex, 'not a key']],
    ] as const) {
      const made = await state().make(threshold, keys, '');
      expect(made.ok).toBe(false);
      expect(!made.ok && made.message).toBeTruthy();
    }
    expect(relay.calls).toEqual([]);
    expect(await onPhone()).toEqual([]);
  });

  it('made again, one already here stays as it is', async () => {
    await open();
    const made = await state().make(2, [ANN, ME[0].hex], 'Rent');
    if (!made.ok) throw new Error(made.message);
    await state().hide(made.address);
    relay.calls.length = 0;
    expect(await state().make(2, [ME[0].hex, ANN], '')).toEqual({ ok: true, address: made.address, published: true });
    expect(relay.told()).toEqual([]);
    expect(state().rows).toMatchObject([{ address: made.address, name: 'Rent', hidden: false }]);
    expect(await onPhone()).toHaveLength(1);
  });
});

describe('9. the relays are told what is mine and they do not have', () => {
  const told = () => relay.told().map((w) => w.p2shAddress);

  it("one from Magic is told once an open to every member; one they name is not told again; one I have not kept, and a hidden one, never", async () => {
    const family = recordOf(2, [ANN, ME[0].hex]);
    const old = recordOf(2, [BOB, ME[0].hex]);
    const theirs = recordOf(2, [ANN, BOB, ME[1].hex], ANN);
    magicKept({ ...magicOf(family), ...magicOf(old, { hidden: true }) });
    relay.register(theirs);
    await open();
    expect(told()).toEqual([family.p2shAddress]);
    const notes = relay.calls.flatMap((call) => ('publish' in call ? call.publish : []));
    expect(notes).toHaveLength(family.participantPubkeys.length);

    relay.calls.length = 0;
    await state().refresh();
    expect(told()).toEqual([]);

    // A name of mine puts theirs on the phone's list without keeping it: still not mine to tell, once lost.
    await state().rename(theirs.p2shAddress, 'Ann and Bob');
    fakeRelays.notes().forEach(fakeRelays.lose);
    relay.calls.length = 0;
    await state().refresh();
    expect(told()).toEqual([family.p2shAddress]);
  });

  it('relays down at the open: the phone own are all there and nothing is told; at the next open with relays they are', async () => {
    const family = recordOf(2, [ANN, ME[0].hex]);
    magicKept(magicOf(family));
    relay.fault = 'down';
    await open();
    expect(state()).toMatchObject({ relay: 'unreachable', rows: [{ address: family.p2shAddress }] });
    expect(told()).toEqual([]);

    state().close();
    relay.fault = null;
    await open();
    expect(told()).toEqual([family.p2shAddress]);
    expect(relay.records()).toMatchObject([{ p2shAddress: family.p2shAddress }]);
  });

  it('a relay that answers the read and never the write holds back nothing: what is mine is told it last', async () => {
    const family = recordOf(2, [ANN, ME[0].hex]);
    const old = recordOf(2, [BOB, ME[0].hex]);
    await getStorage().set(listKey(), [family, old].map((record) => ({ record, from: 'here', unpublished: true })));
    chain.pay(makeGroup(2, family.participantPubkeys, EVRMORE_MAINNET).script, 3n * EVR);
    let answer = () => {};
    fakeRelays.holdWrites = new Promise<void>((resolve) => (answer = resolve));
    const opening = open();
    await vi.waitFor(() => expect(state().loading).toBe(false));
    expect(state().relay).toBe('ok');
    expect(state().rows).toMatchObject([
      { address: family.p2shAddress, balance: { coin: 3n * EVR }, unpublished: true },
      { address: old.p2shAddress, unpublished: true },
    ]);
    await vi.waitFor(() => expect(told()).toEqual([family.p2shAddress]));
    answer();
    await opening;
    expect(state().rows).toMatchObject([{ unpublished: false }, { unpublished: false }]);
  });

  it('a wallet switched to while the telling waits stops it', async () => {
    magicKept({ ...magicOf(recordOf(2, [ANN, ME[0].hex])), ...magicOf(recordOf(2, [BOB, ME[0].hex])) });
    let answer = () => {};
    fakeRelays.holdWrites = new Promise<void>((resolve) => (answer = resolve));
    const first = open();
    await vi.waitFor(() => expect(told()).toHaveLength(1));
    const second = open(OTHER);
    answer();
    await Promise.all([first, second]);
    expect(told()).toHaveLength(1);
    expect(state().myKey).toBe(OTHER[0].hex);
  });

  it('no relay is asked and no key is read before open()', async () => {
    const given = vi.fn(access());
    const fromWallet = vi.spyOn(liveService(), 'channelAccess');
    magicKept(magicOf(recordOf(2, [ANN, ME[0].hex])));
    await state().refresh();
    await state().more();
    expect(given).not.toHaveBeenCalled();
    expect(fromWallet).not.toHaveBeenCalled();
    expect(relay.calls).toEqual([]);
    await state().open(given);
    expect(given).toHaveBeenCalled();
    expect(relay.asked()).toHaveLength(1);
  });
});

describe("10. one the old version kept for another wallet of this phone", () => {
  /** A wallet as the phone lists it without opening it: its name, its first address, its network. */
  const listed = (name: string, key: string, net: ChainNetwork = EVRMORE_MAINNET) => ({
    id: name,
    name,
    address: pubkeyToAddress(hexToBytes(key), net),
    network: net === EVRMORE_MAINNET ? 'mainnet' : 'ravencoin-mainnet',
    family: 'utxo',
  });
  const onThePhone = (...wallets: ReturnType<typeof listed>[]) => useLiveStore.setState({ wallets: wallets as never });
  const daily = () => listed('Daily', ME[0].hex);
  const household = () => listed('Household money', OTHER[0].hex);
  const shop = () => recordOf(2, [ANN, OTHER[0].hex]);
  afterEach(() => onThePhone());

  it('is said with its name and the wallet that has a key of it, with nothing but the one question asked', async () => {
    const group = shop();
    onThePhone(daily(), household());
    magicKept(magicOf(group, { label: 'Shop till' }));
    await open();
    expect(state().magicUnread).toEqual([{ name: group.p2shAddress, why: 'not-mine', label: 'Shop till', wallet: 'Household money' }]);
    // From what the phone lists in the open: the relays are asked of the open wallet's keys alone, and told nothing.
    expect(relay.calls).toHaveLength(1);
    expect(lastAsked()).toEqual(ME.map((k) => k.hex).sort());
  });

  it('a Ravencoin wallet with the same key is not the one', async () => {
    onThePhone(daily(), listed('Household money (Ravencoin)', OTHER[0].hex, RAVENCOIN_MAINNET));
    magicKept(magicOf(shop(), { label: 'Shop till' }));
    await open();
    expect(state().magicUnread).toMatchObject([{ why: 'not-mine', label: 'Shop till' }]);
    expect(state().magicUnread[0].wallet).toBeUndefined();
  });

  it('is said with no wallet where none of the phone has a key of it', async () => {
    onThePhone(daily());
    magicKept(magicOf(shop()));
    await open();
    expect(state().magicUnread).toEqual([{ name: shop().p2shAddress, why: 'not-mine' }]);
  });

  it('is not said again once the wallet it is in has opened its list', async () => {
    onThePhone(daily(), household());
    magicKept(magicOf(shop(), { label: 'Shop till' }));
    await open();
    expect(state().magicUnread).toHaveLength(1);
    await open(OTHER);
    expect(addresses(state().rows)).toEqual([shop().p2shAddress]);
    await open();
    expect(state().magicUnread).toEqual([]);
    expect(state().rows).toEqual([]);
  });

  it('is said again where the only list that kept it is of a wallet no longer on the phone', async () => {
    onThePhone(daily(), household());
    magicKept(magicOf(shop(), { label: 'Shop till' }));
    await open(OTHER);
    onThePhone(daily());
    await open();
    expect(state().magicUnread).toEqual([{ name: shop().p2shAddress, why: 'not-mine', label: 'Shop till' }]);
  });

  it("this wallet's own list does not count: one it kept and no longer has the key of is said", async () => {
    const group = recordOf(2, [ANN, ME[2].hex]);
    onThePhone(daily());
    magicKept(magicOf(group));
    await open();
    expect(addresses(state().rows)).toEqual([group.p2shAddress]);
    // The same wallet, its third key not reached yet.
    await open(ME.slice(0, 1));
    expect(state().magicUnread).toEqual([{ name: group.p2shAddress, why: 'not-mine' }]);
  });

  it('one the old version had hidden is not said in another wallet, and stands under Hidden in its own', async () => {
    onThePhone(daily(), household());
    magicKept(magicOf(shop(), { label: 'Shop till', hidden: true }));
    await open();
    expect(state()).toMatchObject({ magicUnread: [], rows: [], hidden: [] });
    await open(OTHER);
    expect(state().hidden).toMatchObject([{ address: shop().p2shAddress, name: 'Shop till' }]);
  });
});

describe('11. a key the old version gave out, of an address nothing was ever paid to', () => {
  // BIP39's own test vectors.
  const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
  const OTHERS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
  const keyAt = async (index: number, change: 0 | 1 = 0, phrase = PHRASE) =>
    bytesToHex(deriveAddress(await mnemonicToSeed(phrase), EVRMORE_MAINNET, 0, change, index).publicKey);
  /** One with a key at that place of these words. */
  const withKey = async (index: number, change: 0 | 1 = 0, phrase = PHRASE) => recordOf(2, [ANN, await keyAt(index, change, phrase)]);
  let service: LiveWalletService;
  const openIt = () => state().open(() => service.channelAccess());
  const counts = async () => {
    const { wallets } = (await getStorage().get<{ wallets: { name: string; addressCount?: number; changeCount?: number }[] }>('liveWallets'))!;
    return wallets.map((w) => [w.addressCount ?? 1, w.changeCount ?? 0]);
  };
  const notMine = (record: GroupRecord) => ({ name: record.p2shAddress, why: 'not-mine' });
  /** Where each row this wallet's list keeps on the phone came from. */
  const onPhoneOf = async (first: string) => (await getStorage().get<{ from: string }[]>(`groupList:evrmore-mainnet:${first}`))!.map((r) => r.from);

  beforeEach(async () => {
    service = new LiveWalletService(chain.client);
    await service.import(PHRASE, 'pw');
  });

  it('the key right after the last used: the shared wallet is on the list, asked for and told with that key at once, and stays', async () => {
    const group = await withKey(1);
    magicKept(magicOf(group, { label: 'Rent' }));
    await openIt();
    expect(state()).toMatchObject({ magicUnread: [], magicFailed: false });
    expect(state().rows).toMatchObject([{ address: group.p2shAddress, name: 'Rent', mine: true, myKeys: [await keyAt(1)] }]);
    expect(await counts()).toEqual([[2, 0]]);
    // Past the count as the old records raised it.
    expect(lastAsked()).toEqual([await keyAt(0), await keyAt(1), await keyAt(2)].sort());
    await vi.waitFor(() => expect(relay.records().map((r) => r.p2shAddress)).toEqual([group.p2shAddress]));

    // The app opened again.
    state().close();
    service = new LiveWalletService(chain.client);
    expect(await service.unlock('pw')).toBe(true);
    await openIt();
    expect(addresses(state().rows)).toEqual([group.p2shAddress]);
    expect(await counts()).toEqual([[2, 0]]);
  }, 60_000);

  it('one 20 addresses on is found, one 21 on is told as another wallet\'s, and one of the change chain is found', async () => {
    const past = await withKey(21);
    magicKept(magicOf(past));
    await openIt();
    expect(state()).toMatchObject({ rows: [], magicUnread: [notMine(past)] });
    expect(await counts()).toEqual([[1, 0]]);

    const last = await withKey(20);
    magicKept(magicOf(last));
    await state().refresh();
    expect(addresses(state().rows)).toEqual([last.p2shAddress]);
    expect(await counts()).toEqual([[21, 0]]);

    // In capitals, as Magic's records have some.
    const change = await withKey(2, 1);
    magicKept({ ...magicOf(last), ...magicOf({ ...change, participantPubkeys: change.participantPubkeys.map((key) => key.toUpperCase()) }) });
    await state().refresh();
    expect(addresses(state().rows)).toEqual([last.p2shAddress, change.p2shAddress]);
    expect(await counts()).toEqual([[21, 3]]);
  });

  it("another wallet's, one with a key I have already, and one whose keys do not give its address raise nothing", async () => {
    const theirs = await withKey(1, 0, OTHERS);
    const have = recordOf(2, [await keyAt(0), await keyAt(1)]);
    const wrong = { ...(await withKey(2)), p2shAddress: recordOf(2, [BOB, ANN]).p2shAddress };
    magicKept({ ...magicOf(theirs), ...magicOf(have), ...magicOf(wrong) });
    await openIt();
    expect(addresses(state().rows)).toEqual([have.p2shAddress]);
    expect(state().magicUnread).toEqual([notMine(theirs), { name: wrong.p2shAddress, why: 'wrong' }]);
    expect(await counts()).toEqual([[1, 0]]);
  });

  it("a stranger's note that names it raises nothing, nor does what a file not shown to be the person's own brought", async () => {
    const named = await withKey(1);
    relay.register(named);
    const mine = await keyAt(0);
    await getStorage().set(`groupList:evrmore-mainnet:${mine}`, [{ record: await withKey(2), from: 'relay' }]);
    await openIt();
    // The one on the next key is shown as what somebody made with the person, and no more than that.
    expect(state()).toMatchObject({ relay: 'ok', rows: [], hidden: [] });
    expect(addresses(state().added)).toEqual([named.p2shAddress]);
    expect(await counts()).toEqual([[1, 0]]);
  });

  it("a row of the old version that the person's own backup brought is on the list, with no copy of its record on this phone", async () => {
    const group = await withKey(3);
    await getStorage().set(`groupList:evrmore-mainnet:${await keyAt(0)}`, [{ record: group, from: 'magic', name: 'Rent' }]);
    magic.fail = true;
    await openIt();
    expect(state().rows).toMatchObject([{ address: group.p2shAddress, name: 'Rent' }]);
    expect(state().magicFailed).toBe(true);
    expect(await counts()).toEqual([[4, 0]]);
  });

  for (const how of ['made', 'kept'] as const) {
    it(`one ${how} here under a later key, added by a backup whose wallet has not come to that key, is on the list; one only found raises nothing`, async () => {
      expect(await service.setAppPassword('the app password')).toBe(true);
      const fewer = await getStorage().get('liveWallets');
      for (let i = 0; i < 4; i++) await service.addReceiveAddress();
      const [mine, found] = [await withKey(3), await withKey(4)];
      relay.register(found);
      if (how === 'kept') relay.register(mine);
      await openIt();
      if (how === 'kept') await state().keep(mine.p2shAddress);
      else expect(await state().make(2, mine.participantPubkeys, '')).toMatchObject({ ok: true, address: mine.p2shAddress });
      // Written on the phone, and still somebody else's.
      await state().rename(found.p2shAddress, 'Who is this');
      expect(await onPhoneOf(await keyAt(0))).toEqual([how === 'kept' ? 'relay' : 'here', 'relay']);
      // The file has the rows and not the addresses: its wallet is as it was before them.
      await getStorage().set('liveWallets', fewer);
      const { text } = await service.exportBackup('the file password');
      state().close();

      // Another phone under the same app password, with the wallet as it was.
      setStorageForTests(new MemoryStorageAdapter());
      await getStorage().set('liveWallets', fewer);
      relay.fault = 'down';
      service = new LiveWalletService(chain.client);
      expect(await service.unlock('pw')).toBe(true);
      expect(await service.readBackupFile(text, 'the file password')).toMatchObject({ ok: true, preview: { canMerge: true } });
      expect(await service.applyRestore('merge')).toMatchObject({ ok: true });
      expect(await counts()).toEqual([[1, 0]]);
      await openIt();
      expect(addresses(state().rows)).toEqual([mine.p2shAddress]);
      // The one only found names the key past the count now: it is shown as it was, somebody else's.
      expect(addresses(state().added)).toEqual([found.p2shAddress]);
      expect(state()).toMatchObject({ hidden: [], magicFailed: false });
      expect(await counts()).toEqual([[4, 0]]);
    }, 60_000);
  }

  it("a wallet locked, or left for another, meanwhile: no count is raised, and nothing is called another wallet's", async () => {
    await new LiveWalletService(chain.client).import(OTHERS, 'pw');
    const other = (await service.listWallets())[1].id;
    // The key is the next of both: nothing but whose list it is keeps the count from the other.
    magicKept(magicOf(recordOf(2, [await keyAt(1), await keyAt(1, 0, OTHERS)])));
    const left = async () => {
      await service.switchWallet(other);
      await service.unlock('pw');
    };
    for (const meanwhile of [async () => service.lock(), left]) {
      if (!service.isUnlocked()) expect(await service.unlock('pw')).toBe(true);
      magic.meanwhile = meanwhile;
      await openIt();
      expect(state()).toMatchObject({ rows: [], magicUnread: [], magicFailed: true });
      expect(await counts()).toEqual([[1, 0], [1, 0]]);
      state().close();
    }
  }, 60_000);

  it('a payment from it is signed with that key', async () => {
    const mine = await keyAt(1);
    magicKept(magicOf(await withKey(1)));
    await openIt();
    const group = state().rows[0].group!;
    chain.pay(group.script, 5n * EVR);
    const coins = await readP2shUtxos(chain.client, group.script, EVRMORE_MAINNET);
    const to = pubkeyToAddress(hexToBytes(BOB), EVRMORE_MAINNET);
    const record = proposeSpend({ group, coins, to, amount: EVR, satPerByte: 1100n, proposerPubkey: ANN, createdAt: new Date('2026-05-06T07:08:09Z'), net: EVRMORE_MAINNET });
    magic.values = { ...magic.values, 'multisigTransactions:evrmore_mainnet': JSON.stringify({ [record.id]: record }) };

    const payments = useGroupPayments.getState();
    await payments.open({ group, neverPayInto: [] }, async () => ({ ...(await service.channelAccess()), client: chain.client }));
    const draft = payments.draft(record.id)!;
    expect(draft.member).toBe(mine);
    liveService().allowBroadcast = true;
    expect(await payments.sign(draft)).toMatchObject({ ok: true });
    const [kept] = (await getStorage().get<{ record: typeof record }[]>(`groupPayments:evrmore-mainnet:${await keyAt(0)}:${group.address}`))!;
    expect(verifyP2shSignature(txFromHex(kept.record.partialTxHex), 0, group.script, hexToBytes(kept.record.signatures[0][mine]), hexToBytes(mine))).toBe(true);
    payments.close();
  });
});

describe('12. found by the words alone', () => {
  // BIP39's own test vectors.
  const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
  const OTHERS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
  const at = async (index: number, phrase = PHRASE) => deriveAddress(await mnemonicToSeed(phrase), EVRMORE_MAINNET, 0, 0, index);
  const keyAt = async (index: number, phrase = PHRASE) => bytesToHex((await at(index, phrase)).publicKey);
  const ann = fakeKey('ann');
  let service: LiveWalletService;
  const openIt = () => state().open(() => service.channelAccess());
  const counts = async () => {
    const { wallets } = (await getStorage().get<{ wallets: { addressCount?: number; changeCount?: number }[] }>('liveWallets'))!;
    return wallets.map((w) => [w.addressCount ?? 1, w.changeCount ?? 0]);
  };
  /** Whether a server was asked anything about the address at `index`. */
  const askedAbout = async (index: number) => {
    const of = addressToElectrumScripthash((await at(index)).address);
    return chain.calls.some((c) => c.params.includes(of));
  };
  /** A wallet brought in by its words, three of whose addresses have been used. */
  async function restored() {
    service = new LiveWalletService(chain.client);
    await service.import(PHRASE, 'pw');
    await service.addReceiveAddress();
    await service.addReceiveAddress();
  }
  /** What Ann made with the key the old version's Receive page gave out, and told the relays. */
  async function annMade(index = 3) {
    const record = recordOf(2, [ann.hex, await keyAt(index)], ann.hex);
    relay.register(record);
    return record;
  }

  beforeEach(restored);

  it('a shared wallet on the fourth key, told by another member, is found, and nothing of this wallet changes', async () => {
    const theirs = await annMade();
    await openIt();
    expect(state()).toMatchObject({ rows: [], hidden: [], addedCount: 1 });
    expect(state().added).toMatchObject([{ address: theirs.p2shAddress, mine: false, receiveAt: null, myKeys: [await keyAt(3)] }]);
    expect(lastAsked()).toEqual([await keyAt(0), await keyAt(1), await keyAt(2), await keyAt(3)].sort());
    expect(await counts()).toEqual([[3, 0]]);
    expect(await askedAbout(3)).toBe(false);
  });

  it('kept, the count covers its key: its page, opened at once, shows a payment waiting there and signs it', async () => {
    const theirs = await annMade();
    const group = makeGroup(2, theirs.participantPubkeys, EVRMORE_MAINNET);
    chain.pay(group.script, 5n * EVR);
    const coins = await readP2shUtxos(chain.client, group.script, EVRMORE_MAINNET);
    const to = pubkeyToAddress(hexToBytes(BOB), EVRMORE_MAINNET);
    const record = proposeSpend({ group, coins, to, amount: EVR, satPerByte: 1100n, proposerPubkey: ann.hex, createdAt: new Date('2026-05-06T07:08:09Z'), net: EVRMORE_MAINNET });
    await publishProposal(record, [ann], []);
    await openIt();

    // The page is drawn the moment the row is the person's, and takes the wallet's keys then.
    let keysThen: Promise<{ keys: readonly unknown[] }> | undefined;
    const stop = useGroupList.subscribe((s) => {
      if (s.rows.length) keysThen ??= service.channelAccess();
    });
    await state().keep(theirs.p2shAddress);
    stop();
    expect((await keysThen!).keys).toHaveLength(4);
    expect(state()).toMatchObject({ added: [], rows: [{ address: theirs.p2shAddress, mine: true, receiveAt: theirs.p2shAddress }] });
    expect(await counts()).toEqual([[4, 0]]);

    const payments = useGroupPayments.getState();
    await payments.open({ group, neverPayInto: [] }, async () => ({ ...(await service.channelAccess()), client: chain.client }));
    const draft = payments.draft(record.id)!;
    expect(draft.member).toBe(await keyAt(3));
    liveService().allowBroadcast = true;
    expect(await payments.sign(draft)).toMatchObject({ ok: true });
    payments.close();
  }, 60_000);

  it('a hundred that strangers made with that key raise nothing', async () => {
    const next = await keyAt(3);
    for (let i = 0; i < 100; i++) {
      const stranger = fakeKey(`stranger ${i}`).hex;
      relay.register(recordOf(2, [stranger, next], stranger));
    }
    await openIt();
    await state().refresh();
    expect(state()).toMatchObject({ rows: [], addedCount: 100 });
    expect(await counts()).toEqual([[3, 0]]);
    expect(await askedAbout(3)).toBe(false);
  }, 60_000);

  it('one hidden without being kept stays under Hidden while the list is asked for again, and raises nothing', async () => {
    const theirs = await annMade();
    await openIt();
    await state().hide(theirs.p2shAddress);
    const drawnAsAdded: string[] = [];
    const stop = useGroupList.subscribe((s) => drawnAsAdded.push(...addresses(s.added)));
    await state().refresh();
    stop();
    expect(drawnAsAdded).toEqual([]);
    expect(addresses(state().hidden)).toEqual([theirs.p2shAddress]);
    await openIt();
    expect(addresses(state().hidden)).toEqual([theirs.p2shAddress]);
    expect(await counts()).toEqual([[3, 0]]);
  });

  it('a wallet of one key asks about that key alone', async () => {
    const wif = service.deriveKey(0).wif;
    setStorageForTests(new MemoryStorageAdapter());
    service = new LiveWalletService(chain.client);
    await service.importPrivateKey(wif, 'pw');
    await annMade(1);
    await openIt();
    expect(lastAsked()).toEqual([await keyAt(0)]);
    expect(state()).toMatchObject({ added: [] });
  });

  it('another wallet opened while the list is read: its next key is not asked about beside these', async () => {
    await service.import(OTHERS, 'pw');
    const [first, other] = (await service.listWallets()).map((w) => w.id);
    await service.switchWallet(first);
    await service.unlock('pw');
    magic.meanwhile = async () => {
      await service.switchWallet(other);
      await service.unlock('pw');
    };
    await openIt();
    expect(lastAsked()).toEqual([await keyAt(0), await keyAt(1), await keyAt(2)].sort());
  }, 60_000);

  it.each(['left for another', 'locked'] as const)('kept after the wallet was %s: no count is raised, the other one\'s neither', async (how) => {
    await service.import(OTHERS, 'pw');
    const [first, other] = (await service.listWallets()).map((w) => w.id);
    const back = async (id: string) => {
      await service.switchWallet(id);
      await service.unlock('pw');
    };
    await back(first);
    // The key is the next of both.
    const both = recordOf(2, [ann.hex, await keyAt(3), await keyAt(1, OTHERS)], ann.hex);
    relay.register(both);
    await openIt();
    if (how === 'locked') service.lock();
    else await back(other);
    await state().keep(both.p2shAddress);
    expect(await counts()).toEqual([[3, 0], [1, 0]]);
    state().close();
    // Kept all the same: covered when its own wallet is opened again.
    await back(first);
    await openIt();
    expect(await counts()).toEqual([[4, 0], [1, 0]]);
  }, 60_000);
});
