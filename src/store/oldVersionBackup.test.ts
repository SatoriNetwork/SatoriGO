// What the old version kept of shared wallets travels in a backup file, whether or not its list was ever made here:
// from the phone's copies, through the file, to a phone that has none. Over the real wallet service, backup and
// engine, with the relays in memory and a stand-in for the Electrum server and for the old version's copies. The
// phrases are BIP39's own vectors and the other keys are made here.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const old = vi.hoisted(() => ({ values: {} as Record<string, string>, unreadable: [] as string[], fail: false }));
vi.mock('../services/nostr/relays', async () => await import('../test/fakeRelays'));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativeMagicRecords: {
    read: async () => {
      if (old.fail) throw new Error('the phone cannot be asked');
      return { values: old.values, unreadable: old.unreadable };
    },
  },
}));

import { bytesToHex } from '@noble/hashes/utils';
import { useGroupList, type GroupAccess } from './groupList';
import { useGroupPayments } from './groupPayments';
import { liveService, useLiveStore } from './liveStore';
import { createBackup, readBackup } from '../services/chain/backup';
import { EVRMORE_MAINNET } from '../services/chain/chainParams';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { pubkeyToP2pkhAddress } from '../services/chain/keys';
import { LiveWalletService } from '../services/chain/liveWallet';
import { makeGroup, proposeSpend, reviewProposal, signProposal, type GroupRecord, type ProposalRecord } from '../services/chain/multisig';
import { readP2shUtxos } from '../services/chain/p2sh';
import { readMagicRecords } from '../services/magicRecords';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { fakeKey, recordOf } from '../test/fakeGroups';
import { fakeProposalRelay, fakeSpendingChain, type FakeProposalRelay, type FakeSpendingChain } from '../test/fakeGroupPayments';

// Real scrypt, several times a test: see recovery.test.ts.
vi.setConfig({ testTimeout: 180_000 });

// BIP39's own test vectors.
const PHRASE_A = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PHRASE_B = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const WALLET_PW = 'wallet-password-one';
const FILE_PW = 'the backup file password';
const NET = EVRMORE_MAINNET;
const EVR = 100_000_000n;
const ANN = fakeKey('ann');
const BOB = fakeKey('bob');
const STRANGER = fakeKey('stranger');
const PAYEE = pubkeyToP2pkhAddress(STRANGER.publicKey, NET);
/** The key, in a file and on a phone, of the copies a restore brought. */
const BROUGHT = 'oldVersionCopies';

const offlineClient = {
  connect: async () => {},
  isConnected: () => false,
  endpoint: () => 'wss://fake',
  close: () => {},
  request: async () => {
    throw new Error('no network in unit tests');
  },
  setPoolChain: () => {},
} as unknown as ElectrumClient;

const list = () => useGroupList.getState();
const payments = () => useGroupPayments.getState();
let chain: FakeSpendingChain;
let relay: FakeProposalRelay;

/** A phone with nothing on it, and no copy of the old version's. */
function emptyPhone(): LiveWalletService {
  setStorageForTests(new MemoryStorageAdapter());
  Object.assign(old, { values: {}, unreadable: [], fail: false });
  return new LiveWalletService(offlineClient);
}

async function openWallet(svc: LiveWalletService, name: string): Promise<void> {
  const store = (await getStorage().get<{ wallets: { id: string; name: string }[] }>('liveWallets'))!;
  await svc.switchWallet(store.wallets.find((w) => w.name === name)!.id);
  expect(await svc.unlock(WALLET_PW)).toBe(true);
}

const accessOf = (svc: LiveWalletService) => async (): Promise<GroupAccess> => ({
  ...(await svc.channelAccess()),
  client: chain.client,
  net: NET,
});

/** The open wallet's list, opened anew. */
async function openList(svc: LiveWalletService) {
  list().close();
  await list().open(accessOf(svc));
  return list();
}

async function openPayments(svc: LiveWalletService, keys: readonly string[]) {
  payments().close();
  await payments().open({ group: makeGroup(2, keys, NET), neverPayInto: [] }, accessOf(svc));
  return payments();
}

/** The old version's copy of its shared wallets, one a record given, with what it kept beside the record. */
const multisigs = (...kept: [GroupRecord, object?][]) =>
  JSON.stringify(
    Object.fromEntries(
      kept.map(([r, more]) => [
        r.p2shAddress,
        { blockchain: r.blockchain, participantPubkeys: r.participantPubkeys, threshold: r.threshold, utxos: [], createdAt: '2026-01-02T03:04:05.000', ...more },
      ]),
    ),
  );

/**
 * A phone updated from the old version: two wallets, a shared wallet of the old version on each, and a payment of
 * another member's waiting on the first. No list was opened here.
 */
async function updatedPhone() {
  const svc = emptyPhone();
  await svc.import(PHRASE_A, WALLET_PW, 'mainnet', 'Wallet A');
  const mine = (await svc.channelAccess()).keys[0];
  const a = bytesToHex(mine.publicKey);
  await svc.import(PHRASE_B, WALLET_PW, 'mainnet', 'Wallet B');
  const b = bytesToHex((await svc.channelAccess()).keys[0].publicKey);
  const family = recordOf(2, [a, ANN.hex]);
  const rent = recordOf(2, [b, BOB.hex]);

  const group = makeGroup(2, [a, ANN.hex], NET);
  chain.pay(group.script, 5n * EVR);
  const coins = await readP2shUtxos(chain.client, group.script, NET);
  const proposed = proposeSpend({ group, coins, to: PAYEE, amount: EVR, satPerByte: 1100n, proposerPubkey: ANN.hex, createdAt: new Date('2026-05-06T07:08:09Z'), net: NET });
  const review = reviewProposal(group, proposed, new Map(coins.map((c) => [c.txid, chain.raws.get(c.txid)!])), NET);
  const payment: ProposalRecord = signProposal(review, review.record, ANN.privateKey).record;

  const copies = {
    'multisigs:evrmore_mainnet': multisigs([family, { label: 'Family' }], [rent, { label: 'Rent', hidden: true }]),
    'multisigTransactions:evrmore_mainnet': JSON.stringify({ [payment.id]: payment }),
  };
  old.values = copies;
  return { svc, a, b, mine, family, rent, payment, copies };
}

const save = async (svc: LiveWalletService) => (await svc.exportBackup(FILE_PW)).text;
const inFile = async (text: string) => ((await readBackup(text, FILE_PW)).records ?? {}) as Record<string, unknown[]>;

async function restore(svc: LiveWalletService, text: string, mode: 'replace' | 'merge' = 'replace') {
  const read = await svc.readBackupFile(text, FILE_PW);
  if (!read.ok) throw new Error('expected the file to open');
  expect((await svc.applyRestore(mode)).ok).toBe(true);
  return read.preview;
}

/** Both of the updated phone's shared wallets, each found by the wallet that is in it. */
async function bothFound(svc: LiveWalletService, was: Awaited<ReturnType<typeof updatedPhone>>) {
  await openWallet(svc, 'Wallet A');
  expect((await openList(svc)).rows).toMatchObject([{ address: was.family.p2shAddress, name: 'Family', mine: true }]);
  expect(list().hidden).toEqual([]);
  await openWallet(svc, 'Wallet B');
  expect((await openList(svc)).hidden).toMatchObject([{ address: was.rent.p2shAddress, name: 'Rent', mine: true }]);
  expect(list().rows).toEqual([]);
}

beforeEach(() => {
  chain = fakeSpendingChain();
  relay = fakeProposalRelay();
  vi.stubGlobal('fetch', relay.fetch);
});

afterEach(() => {
  list().close();
  payments().close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the old version's shared wallets in a backup", () => {
  it('are found on a new phone, never listed before: names and "hidden" as they were, and the payment waits', async () => {
    const was = await updatedPhone();
    const text = await save(was.svc);
    expect((await inFile(text))[BROUGHT]).toEqual([was.copies]);

    const phone = emptyPhone();
    expect(await restore(phone, text)).toMatchObject({ records: 'some', oldVersion: true });
    await openWallet(phone, 'Wallet A');
    expect((await openList(phone)).rows).toMatchObject([{ address: was.family.p2shAddress, name: 'Family', mine: true }]);
    const { payments: shown } = await openPayments(phone, [was.a, ANN.hex]);
    expect(shown).toMatchObject([{ id: was.payment.id, state: 'waiting', shared: false }]);
    expect(shown[0].review!.signers).toEqual([ANN.hex]);
    // Ann proposed it: Ann's phone alone tells it.
    expect(relay.posts()).toEqual([]);
    // Of the old version's copy alone: the new phone has made no row of its own for it.
    expect((await getStorage().keys()).filter((key) => key.startsWith('groupPayments:'))).toEqual([]);
    await bothFound(phone, was);
  });

  it('stay in the file saved again from the new phone, for a third', async () => {
    const was = await updatedPhone();
    const first = await save(was.svc);
    const second = emptyPhone();
    await restore(second, first);
    const again = await save(second);
    expect((await inFile(again))[BROUGHT]).toEqual([was.copies]);

    const third = emptyPhone();
    await restore(third, again);
    await bothFound(third, was);
  });

  it('are not taken in twice on the phone the file came from', async () => {
    const was = await updatedPhone();
    await restore(was.svc, await save(was.svc));
    const records = await readMagicRecords();
    expect(records.multisigs.map((m) => m.address)).toEqual([was.family.p2shAddress, was.rent.p2shAddress]);
    expect(records.transactions.map((t) => t.id)).toEqual([was.payment.id]);
    expect((await inFile(await save(was.svc)))[BROUGHT]).toEqual([was.copies]);
  });

  it('are nothing more to add on the phone they are of, though no list there keeps them', async () => {
    const { svc } = await updatedPhone();
    // Under an app password the file is the person's own, and Add takes them.
    expect(await svc.setAppPassword('one password for the whole wallet')).toBe(true);
    const text = await save(svc);
    const brings = async () => {
      const read = await svc.readBackupFile(text, FILE_PW);
      if (!read.ok) throw new Error('expected the file to open');
      expect(read.preview.canMerge).toBe(true);
      return read.preview.bringsMore;
    };
    expect(await brings()).toBe(false);
    // The phone's copies gone, the file has what it has not.
    old.values = {};
    expect(await brings()).toBe(true);
  });

  it('come beside a list that was opened and renamed before the backup, and that name stands', async () => {
    const was = await updatedPhone();
    await openWallet(was.svc, 'Wallet A');
    await openList(was.svc);
    await list().rename(was.family.p2shAddress, 'Home');

    const text = await save(was.svc);
    const phone = emptyPhone();
    await restore(phone, text);
    await openWallet(phone, 'Wallet A');
    expect((await openList(phone)).rows).toMatchObject([{ address: was.family.p2shAddress, name: 'Home' }]);
    await openWallet(phone, 'Wallet B');
    expect((await openList(phone)).hidden).toMatchObject([{ address: was.rent.p2shAddress, name: 'Rent' }]);
  });

  it('change nothing the phone already has of them: a name, a hidden one, a payment signed here', async () => {
    const was = await updatedPhone();
    const text = await save(was.svc);
    // Since the file was saved: listed, renamed, shown again, and the payment signed with this wallet's key.
    await openWallet(was.svc, 'Wallet B');
    await openList(was.svc);
    await list().show(was.rent.p2shAddress);
    await list().rename(was.rent.p2shAddress, 'Flat');
    await openWallet(was.svc, 'Wallet A');
    await openList(was.svc);
    await list().rename(was.family.p2shAddress, 'Home');
    await list().hide(was.family.p2shAddress);
    const group = makeGroup(2, [was.a, ANN.hex], NET);
    const coins = await readP2shUtxos(chain.client, group.script, NET);
    const review = reviewProposal(group, was.payment, new Map(coins.map((c) => [c.txid, chain.raws.get(c.txid)!])), NET);
    const signed = signProposal(review, review.record, was.mine.privateKey).record;
    await getStorage().set(`groupPayments:evrmore-mainnet:${was.a}:${group.address}`, [{ record: signed }]);

    await restore(was.svc, text);
    await openWallet(was.svc, 'Wallet A');
    expect((await openList(was.svc)).hidden).toMatchObject([{ address: was.family.p2shAddress, name: 'Home' }]);
    expect(list().rows).toEqual([]);
    const [payment] = (await openPayments(was.svc, [was.a, ANN.hex])).payments;
    expect(payment.review!.signers.sort()).toEqual([was.a, ANN.hex].sort());
    await openWallet(was.svc, 'Wallet B');
    expect((await openList(was.svc)).rows).toMatchObject([{ address: was.rent.p2shAddress, name: 'Flat' }]);
  });

  it("of another phone are read beside this phone's own", async () => {
    const was = await updatedPhone();
    const text = await save(was.svc);
    const phone = emptyPhone();
    const own = recordOf(2, [ANN.hex, STRANGER.hex]);
    old.values = { 'multisigs:evrmore_mainnet': multisigs([own, { label: 'Own' }]) };
    await restore(phone, text);
    expect((await readMagicRecords()).multisigs.map((m) => m.address)).toEqual([own.p2shAddress, was.family.p2shAddress, was.rent.p2shAddress]);
    const both = await save(phone);
    expect((await inFile(both))[BROUGHT]).toEqual([old.values, was.copies]);

    const third = emptyPhone();
    await restore(third, both);
    expect((await readMagicRecords()).multisigs.map((m) => m.address)).toEqual([own.p2shAddress, was.family.p2shAddress, was.rent.p2shAddress]);
  });

  it('are not taken from a file with no app password added to wallets here', async () => {
    const was = await updatedPhone();
    const text = await save(was.svc);
    const phone = emptyPhone();
    await phone.import(PHRASE_B, WALLET_PW, 'mainnet', 'Here already');
    expect(await restore(phone, text, 'merge')).toMatchObject({ canMerge: true, hasAppPassword: false, oldVersion: true });
    expect(await getStorage().get(BROUGHT)).toBeUndefined();
    expect((await readMagicRecords()).multisigs).toEqual([]);
  });

  it('of no list are not in the file, and an empty list is not carried', async () => {
    const was = await updatedPhone();
    old.values = { 'multisigs:evrmore_mainnet': was.copies['multisigs:evrmore_mainnet'], 'multisigTransactions:evrmore_mainnet': '{}', 'channels:evrmore_mainnet': '' };
    expect((await inFile(await save(was.svc)))[BROUGHT]).toEqual([{ 'multisigs:evrmore_mainnet': was.copies['multisigs:evrmore_mainnet'] }]);

    old.values = { 'multisigs:evrmore_mainnet': '{}' };
    const without = await save(was.svc);
    expect(await inFile(without)).not.toHaveProperty(BROUGHT);
    expect(await restore(emptyPhone(), without)).not.toHaveProperty('oldVersion');
  });

  it('that the phone cannot give or open are said to be missing, and the file is saved all the same', async () => {
    const was = await updatedPhone();
    expect((await was.svc.exportBackup(FILE_PW)).oldVersionMissed).toBe(false);

    old.fail = true;
    const without = await was.svc.exportBackup(FILE_PW);
    expect(without.oldVersionMissed).toBe(true);
    expect((await inFile(without.text))[BROUGHT]).toBeUndefined();

    Object.assign(old, { fail: false, values: { 'multisigTransactions:evrmore_mainnet': was.copies['multisigTransactions:evrmore_mainnet'] }, unreadable: ['multisigs:evrmore_mainnet'] });
    const partly = await was.svc.exportBackup(FILE_PW);
    expect(partly.oldVersionMissed).toBe(true);
    expect((await inFile(partly.text))[BROUGHT]).toEqual([old.values]);
  });

  it('that the phone can name only by their kind are said to be missing', async () => {
    emptyPhone();
    await liveService().import(PHRASE_A, WALLET_PW, 'mainnet', 'Wallet A');
    old.unreadable = ['multisigs'];
    expect(await useLiveStore.getState().exportBackup(FILE_PW)).toMatchObject({ ok: true, oldVersionMissed: true });
  });

  it('that a restore brought are still saved when the phone cannot be asked', async () => {
    const was = await updatedPhone();
    const text = await save(was.svc);
    const phone = emptyPhone();
    await restore(phone, text);
    old.fail = true;
    const file = await phone.exportBackup(FILE_PW);
    expect(file.oldVersionMissed).toBe(true);
    expect((await inFile(file.text))[BROUGHT]).toEqual([was.copies]);
  });

  it('that are missing are told to the screen that saves', async () => {
    emptyPhone();
    await liveService().import(PHRASE_A, WALLET_PW, 'mainnet', 'Wallet A');
    old.unreadable = ['multisigs:evrmore_mainnet'];
    expect(await useLiveStore.getState().exportBackup(FILE_PW)).toMatchObject({ ok: true, oldVersionMissed: true });
  });

  it('that are damaged in a file never stop a restore, and a list that cannot be read is told', async () => {
    const was = await updatedPhone();
    const store = await getStorage().get('liveWallets');
    const text = await createBackup(store, FILE_PW, new Date('2026-12-20T10:00:00Z'), {
      [BROUGHT]: [
        5,
        'text',
        null,
        [],
        { 'multisigs:evrmore_mainnet': 7, 'other:evrmore_mainnet': '{}' },
        { 'multisigTransactions:evrmore_mainnet': '{{' },
        { 'multisigs:evrmore_mainnet': multisigs([was.family, { label: 'Family' }]) },
      ],
    });
    const phone = emptyPhone();
    await restore(phone, text);
    await openWallet(phone, 'Wallet A');
    expect((await openList(phone)).rows).toMatchObject([{ address: was.family.p2shAddress, name: 'Family' }]);
    expect(list()).toMatchObject({ magicFailed: false, magicUnread: [{ name: null, why: 'damaged' }] });
    // A whole list, so no number of payments is known.
    expect(await openPayments(phone, [was.a, ANN.hex])).toMatchObject({ magicUnread: 0, magicFailed: true });
  });
});
