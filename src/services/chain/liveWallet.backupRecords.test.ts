// A backup carries what a person's money needs and their words do not bring
// back (backupRecords.ts): through the wallet service, from the file that is
// saved to the phone it is restored on.
//
// The records here are rows shaped as the stores write them, put under keys of
// the forms the stores use. What they are is the stores' own business and is
// tested there; what is tested here is that they travel sealed, come back
// whole under the same wallets, and never push back what the phone has.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scryptAsync } from '@noble/hashes/scrypt';
import * as secp256k1 from '@noble/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../storage';
import { base64ToBytes } from './base64';
import { createBackup } from './backup';
import { channelScript, signCommitment, timeoutOfDays } from './channel';
import { EVRMORE_MAINNET } from './chainParams';
import type { ElectrumClient } from './electrumTypes';
import { LiveWalletService } from './liveWallet';

// Real scrypt, several times a test: see recovery.test.ts.
vi.setConfig({ testTimeout: 120_000 });

// BIP39's own test vectors.
const VECTOR_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_MNEMONIC = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const WALLET_PW = 'wallet-password-one';
const FILE_PW = 'the backup file password';
const APP_PW = 'one password for the whole wallet';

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

const FIRST_KEY = `03${'cd'.repeat(32)}`;
const GROUP = 'eHNUGzw8ZG9PGC8gKtnneyMaQXQTtAUm98';
const SAFE = '0x00000000000000000000000000000000000000aa';
const SCRIPT = `63${'5a'.repeat(40)}`;

const commitment = (n: number) => ({ partialTxHex: `0200000${n}${'7e'.repeat(20)}`, senderSigs: [`30440${n}`] });

/** A shared wallet, a payment on it under way, a channel with a payment not yet
 *  claimed, a Safe, one being made and a payment on it: one list of each. */
function recordsFor(): Record<string, unknown[]> {
  return {
    [`groupList:evrmore-mainnet:${FIRST_KEY}`]: [
      { record: { p2shAddress: GROUP, threshold: 2, participantPubkeys: [FIRST_KEY, 'b', 'c'] }, from: 'here', name: 'Family' },
    ],
    [`groupPayments:evrmore-mainnet:${FIRST_KEY}:${GROUP}`]: [
      { record: { id: 'p-1', partialTxHex: '0100', signatures: [{ [FIRST_KEY]: '3045aa' }] }, no: ['b'] },
    ],
    [`channels:evrmore-mainnet:${FIRST_KEY}`]: [
      {
        script: SCRIPT,
        from: 'relay',
        hidden: false,
        createdAt: '2026-12-01T00:00:00.000Z',
        commitments: [commitment(1)],
        coins: [{ txid: 'c1', vout: 0, value: '5000', height: 10, since: 10 }],
      },
    ],
    'safeList:base': [{ address: SAFE, name: 'Team', added: true, owners: ['0x01', '0x02'], threshold: 2 }],
    safeNew: [{ chainKey: 'base', txid: '0xnew', address: SAFE, owners: ['0x01'], threshold: 1, at: 7 }],
    [`safePayments:base:${SAFE}`]: [{ share: 'satori-safe:1:AAECAwQ', sending: { txid: '0xs', unsure: true, from: '0x01', at: 9 } }],
  };
}

interface Stored {
  wallets: { id: string; name: string }[];
  activeId: string;
  restoring?: unknown;
}

const readStore = async () => (await getStorage().get<Stored>('liveWallets')) ?? { wallets: [], activeId: '' };

async function write(records: Record<string, unknown[]>) {
  for (const [key, rows] of Object.entries(records)) await getStorage().set(key, rows);
}

/** Everything on the phone but the wallets themselves. */
async function onPhone(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const key of await getStorage().keys()) if (key !== 'liveWallets') out[key] = await getStorage().get(key);
  return out;
}

/** A phone with one wallet and its records, and the backup saved from it. */
async function backedUp(records = recordsFor, appPassword?: string) {
  setStorageForTests(new MemoryStorageAdapter());
  const svc = new LiveWalletService(offlineClient);
  await svc.import(VECTOR_MNEMONIC, WALLET_PW, 'mainnet', 'Wallet A');
  if (appPassword) expect(await svc.setAppPassword(appPassword)).toBe(true);
  const walletId = (await readStore()).wallets[0].id;
  await write(records());
  const { text } = await svc.exportBackup(FILE_PW);
  return { text, walletId, svc };
}

/** A storage that refuses the writes `refuse` names, as a phone that is killed or full would. */
class Refusing extends MemoryStorageAdapter {
  refuse: (key: string) => boolean = () => false;
  async set(key: string, value: unknown): Promise<void> {
    if (this.refuse(key)) throw new Error('could not write');
    await super.set(key, value);
  }
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
});

describe('backup records: the file', () => {
  it('brings every record back whole, under the same wallet, on an app that has none', async () => {
    const { text, walletId } = await backedUp();

    setStorageForTests(new MemoryStorageAdapter());
    const fresh = new LiveWalletService(offlineClient);
    const read = await fresh.readBackupFile(text, FILE_PW);
    if (!read.ok) throw new Error('expected the file to open');
    expect(read.preview.records).toBe('some');
    // Nothing is written until it is applied.
    expect(await onPhone()).toEqual({});

    expect(await fresh.applyRestore('replace')).toEqual({ ok: true, wallets: 1 });
    const store = await readStore();
    expect(store.wallets.map((w) => w.id)).toEqual([walletId]);
    expect(await onPhone()).toEqual(recordsFor());
    // Put back, and no longer waiting in the store.
    expect(store.restoring).toBeUndefined();
  });

  it('shows nothing new in the clear, not even that there is a channel', async () => {
    const { text } = await backedUp();
    const envelope = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(envelope).sort()).toEqual(['ciphertext', 'createdAt', 'format', 'iv', 'kdf', 'version']);
    expect(Object.keys(envelope.kdf as object).sort()).toEqual(['N', 'name', 'p', 'r', 'salt']);
    for (const word of ['channel', 'groupList', 'groupPayments', 'safeList', 'safeNew', 'safePayments', 'record', SCRIPT, GROUP, SAFE, FIRST_KEY, commitment(1).partialTxHex]) {
      expect(text.toLowerCase()).not.toContain(word.toLowerCase());
    }
  });

  it('is still what a build from before reads: the same envelope version, the store where it was, in a payload of the same kind', async () => {
    const { text } = await backedUp();
    const envelope = JSON.parse(text) as { version: number; iv: string; ciphertext: string; kdf: { N: number; r: number; p: number; salt: string } };
    expect(envelope.version).toBe(1);
    // Opened as that build opens it.
    const { N, r, p, salt } = envelope.kdf;
    const raw = await scryptAsync(new TextEncoder().encode(FILE_PW), base64ToBytes(salt), { N, r, p, dkLen: 32 });
    const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(envelope.iv) }, key, base64ToBytes(envelope.ciphertext));
    const payload = JSON.parse(new TextDecoder().decode(plain)) as { v: number; store: Stored };
    // It refuses a payload whose `v` is not 1, and takes `store` for the wallets.
    expect(payload.v).toBe(1);
    expect(payload.store).toEqual(await readStore());
  });

  it('restores a file from before, which has no records, and says that it has none', async () => {
    const svc = new LiveWalletService(offlineClient);
    await svc.import(VECTOR_MNEMONIC, WALLET_PW, 'mainnet', 'Wallet A');
    const old = await createBackup(await readStore(), FILE_PW, new Date('2026-12-20T10:00:00Z'));

    setStorageForTests(new MemoryStorageAdapter());
    const fresh = new LiveWalletService(offlineClient);
    const read = await fresh.readBackupFile(old, FILE_PW);
    if (!read.ok) throw new Error('expected the file to open');
    expect(read.preview.records).toBe('before');
    expect(await fresh.applyRestore('replace')).toEqual({ ok: true, wallets: 1 });
    expect((await readStore()).wallets.map((w) => w.name)).toEqual(['Wallet A']);
    expect(await onPhone()).toEqual({});
  });

  it('says of a file saved with no shared wallet and no channel on the phone that it holds none', async () => {
    const { text, svc } = await backedUp(() => ({}));
    const read = await svc.readBackupFile(text, FILE_PW);
    if (!read.ok) throw new Error('expected the file to open');
    expect(read.preview.records).toBe('none');
  });

  it('never carries what a restore has not put back yet as part of the wallets', async () => {
    const svc = new LiveWalletService(offlineClient);
    await svc.import(VECTOR_MNEMONIC, WALLET_PW, 'mainnet', 'Wallet A');
    const store = await readStore();
    // A restore cut short on this phone: its records still wait in the store.
    await getStorage().set('liveWallets', { ...store, restoring: recordsFor() });

    const { text } = await svc.exportBackup(FILE_PW);
    // They were put back first, so the file has them as records.
    expect(await onPhone()).toEqual(recordsFor());
    expect((await readStore()).restoring).toBeUndefined();

    setStorageForTests(new MemoryStorageAdapter());
    const fresh = new LiveWalletService(offlineClient);
    expect((await fresh.readBackupFile(text, FILE_PW)).ok).toBe(true);
    await fresh.applyRestore('replace');
    expect(await onPhone()).toEqual(recordsFor());
    expect((await readStore()).restoring).toBeUndefined();
  });
});

describe('backup records: all or nothing', () => {
  it('has none of it when the wallets could not be written', async () => {
    const { text } = await backedUp();
    const phone = new Refusing();
    setStorageForTests(phone);
    const fresh = new LiveWalletService(offlineClient);
    expect((await fresh.readBackupFile(text, FILE_PW)).ok).toBe(true);
    phone.refuse = (key) => key === 'liveWallets';
    expect(await fresh.applyRestore('replace')).toEqual({ ok: false, reason: 'write-failed' });
    expect(await phone.keys()).toEqual([]);
  });

  it('finishes at the next start when it was cut short after the wallets', async () => {
    const { text } = await backedUp();
    const phone = new Refusing();
    setStorageForTests(phone);
    const fresh = new LiveWalletService(offlineClient);
    expect((await fresh.readBackupFile(text, FILE_PW)).ok).toBe(true);
    // The wallets go in, one list goes in, and then the phone writes no more.
    let lists = 0;
    phone.refuse = (key) => key !== 'liveWallets' && ++lists > 1;
    expect(await fresh.applyRestore('replace')).toEqual({ ok: true, wallets: 1 });
    expect((await readStore()).wallets).toHaveLength(1);
    expect(Object.keys(await onPhone())).toHaveLength(1);
    // What is missing still waits with the wallets, in the one write they share.
    expect((await readStore()).restoring).toEqual(recordsFor());

    // A start on a phone that still cannot write answers all the same, and they go on waiting.
    expect(await new LiveWalletService(offlineClient).exists()).toBe(true);
    expect((await readStore()).restoring).toEqual(recordsFor());

    // The next start, on a phone that writes again.
    phone.refuse = () => false;
    const next = new LiveWalletService(offlineClient);
    expect(await next.exists()).toBe(true);
    expect(await onPhone()).toEqual(recordsFor());
    expect((await readStore()).restoring).toBeUndefined();
  });

  it('leaves to another page the restore that page has written since', async () => {
    const earlier = { safeNew: [{ chainKey: 'base', txid: '0xearlier', address: SAFE, owners: ['0x02'], threshold: 1 }] };
    const theirs = { safeNew: [{ chainKey: 'base', txid: '0xtheirs', address: SAFE, owners: ['0x03'], threshold: 1 }] };
    const phone = new MemoryStorageAdapter();
    setStorageForTests(phone);
    await phone.set('liveWallets', { version: 1, wallets: [], activeId: '', rev: 1, restoring: earlier });
    // While this page puts its records back, another page restores a file of its own.
    const set = phone.set.bind(phone);
    vi.spyOn(phone, 'set').mockImplementation(async (key, value) => {
      await set(key, value);
      if (key === 'safeNew') await set('liveWallets', { version: 1, wallets: [], activeId: '', rev: 2, restoring: theirs });
    });
    await new LiveWalletService(offlineClient).exists();
    expect((await readStore()).restoring).toEqual(theirs);
  });

  it('puts back what an earlier restore left before another restore takes its place', async () => {
    const { text } = await backedUp();
    const fresh = new LiveWalletService(offlineClient);
    setStorageForTests(new MemoryStorageAdapter());
    // An earlier restore was cut short here: one record of it still waits.
    const earlier = { safeNew: [{ chainKey: 'base', txid: '0xearlier', address: SAFE, owners: ['0x02'], threshold: 1 }] };
    await getStorage().set('liveWallets', { version: 1, wallets: [], activeId: '', restoring: earlier });

    expect((await fresh.readBackupFile(text, FILE_PW)).ok).toBe(true);
    expect(await fresh.applyRestore('replace')).toEqual({ ok: true, wallets: 1 });
    const want = recordsFor();
    expect(await onPhone()).toEqual({ ...want, safeNew: [...earlier.safeNew, ...want.safeNew] });
    expect((await readStore()).restoring).toBeUndefined();
  });
});

describe('backup records: onto a device that has wallets', () => {
  it('an OLD file pushes nothing back on a channel that has moved on, and loses no row of a wallet that stays', async () => {
    const { text, svc } = await backedUp();
    const channels = `channels:evrmore-mainnet:${FIRST_KEY}`;
    const groups = `groupList:evrmore-mainnet:${FIRST_KEY}`;
    // Since the backup: a newer payment on the channel, a second channel, a shared wallet renamed and one added.
    const now = recordsFor();
    now[channels] = [
      { ...(now[channels][0] as object), commitments: [commitment(3), commitment(2), commitment(1)], coins: [{ txid: 'c1', vout: 0, value: '5000', height: 10, since: 10, spent: true }] },
      { script: `63${'6b'.repeat(40)}`, from: 'here', hidden: false, createdAt: '2026-12-22T00:00:00.000Z', commitments: [commitment(5)], coins: [] },
    ];
    now[groups] = [{ ...(now[groups][0] as object), name: 'Renamed since' }, { record: { p2shAddress: 'eLater' }, from: 'here' }];
    await write(now);

    const read = await svc.readBackupFile(text, FILE_PW);
    if (!read.ok) throw new Error('expected the file to open');
    expect(read.preview.losing).toEqual([]);
    expect(await svc.applyRestore('replace')).toEqual({ ok: true, wallets: 1 });
    expect(await onPhone()).toEqual(now);
  });

  it('adding what is missing under the same app password puts the records back too, and with no wallet to add still does', async () => {
    const { text, svc } = await backedUp(recordsFor, APP_PW);
    // The same phone, its records gone and a wallet of its own added since.
    for (const key of Object.keys(recordsFor())) await getStorage().remove(key);
    await svc.import(OTHER_MNEMONIC, WALLET_PW, 'mainnet', 'Added later');
    const read = await svc.readBackupFile(text, FILE_PW);
    if (!read.ok) throw new Error('expected the file to open');
    expect(read.preview.canMerge).toBe(true);
    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 0 });
    expect((await readStore()).wallets.map((w) => w.name)).toEqual(['Wallet A', 'Added later']);
    expect(await onPhone()).toEqual(recordsFor());
    expect((await readStore()).restoring).toBeUndefined();
  });

  it('writes and keeps nothing of a file\'s records that no store keeps', async () => {
    const { walletId, svc } = await backedUp(() => ({}));
    const before = await getStorage().get('liveWallets');
    const text = await createBackup(await readStore(), FILE_PW, new Date('2026-12-20T10:00:00Z'), {
      requirePasswordToSend: [false],
      liveWallets: [{ wallets: [{ id: walletId }] }],
    });
    expect((await svc.readBackupFile(text, FILE_PW)).ok).toBe(true);
    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 0 });
    expect(await getStorage().get('liveWallets')).toEqual(before);
    expect(await onPhone()).toEqual({});
  });

  it('with no record and no wallet to add, adding writes nothing', async () => {
    const { text, svc } = await backedUp(() => ({}));
    const before = await getStorage().get('liveWallets');
    expect((await svc.readBackupFile(text, FILE_PW)).ok).toBe(true);
    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 0 });
    expect(await getStorage().get('liveWallets')).toEqual(before);
  });
});

// With every wallet of the file already here, Add was not offered, and Replace,
// which removes what else is on the phone, was the only way to the rest.
describe('backup records: whether adding brings more than wallets', () => {
  const channels = `channels:evrmore-mainnet:${FIRST_KEY}`;
  const groups = `groupList:evrmore-mainnet:${FIRST_KEY}`;
  /** The records, the channel on a later key of the wallet. */
  function withKey() {
    const records = recordsFor();
    records[channels] = [{ ...(records[channels][0] as object), key: `02${'ab'.repeat(32)}` }];
    return records;
  }

  /** What reading `text` says of it, its wallets all here already. */
  async function brings(svc: LiveWalletService, text: string) {
    const read = await svc.readBackupFile(text, FILE_PW);
    if (!read.ok) throw new Error('expected the file to open');
    expect(read.preview.canMerge).toBe(true);
    expect(read.preview.gaining).toEqual([]);
    return read.preview.bringsMore;
  }

  it('says so where a record of the file, or a payment on one, is not here, and adding brings it', async () => {
    const { text, svc } = await backedUp(withKey, APP_PW);
    await getStorage().set(channels, [{ ...(withKey()[channels][0] as object), commitments: [] }]);
    expect(await brings(svc, text)).toBe(true);
    await write(withKey());
    await getStorage().remove('safeList:base');
    expect(await brings(svc, text)).toBe(true);

    expect(await svc.applyRestore('merge')).toEqual({ ok: true, wallets: 0 });
    expect(await onPhone()).toEqual(withKey());
    expect((await readStore()).wallets.map((w) => w.name)).toEqual(['Wallet A']);
    expect(await brings(svc, text)).toBe(false);
  });

  it('does not where the phone has all of it and has moved on since, however a row orders its keys', async () => {
    const { text, svc } = await backedUp(withKey, APP_PW);
    expect(await brings(svc, text)).toBe(false);
    const now = withKey();
    now[channels] = [{ ...(now[channels][0] as object), commitments: [commitment(2), commitment(1)] }];
    now[groups] = [{ ...(now[groups][0] as object), name: 'Renamed since' }, { record: { p2shAddress: 'eLater' }, from: 'here' }];
    await write(now);
    expect(await brings(svc, text)).toBe(false);
  });

  it('counts only what adding would take from a file nothing shows to be their own', async () => {
    const { text, svc } = await backedUp();
    // Such a file gives no payment under way and no shared wallet being made.
    for (const key of [`groupPayments:evrmore-mainnet:${FIRST_KEY}:${GROUP}`, 'safeNew', `safePayments:base:${SAFE}`]) {
      await getStorage().remove(key);
    }
    expect(await brings(svc, text)).toBe(false);
    await getStorage().remove(groups);
    expect(await brings(svc, text)).toBe(true);
  });
});

// With no app password on either side any file may be added to the wallets
// here, a stranger's too: nothing shows whose it is.
describe('backup records: added from a file nothing shows to be their own', () => {
  async function add(records: () => Record<string, unknown[]>) {
    const { text, svc } = await backedUp(records);
    for (const key of Object.keys(records())) await getStorage().remove(key);
    await svc.import(OTHER_MNEMONIC, WALLET_PW, 'mainnet', 'Added later');
    const read = await svc.readBackupFile(text, FILE_PW);
    if (!read.ok) throw new Error('expected the file to open');
    expect(read.preview.canMerge).toBe(true);
    expect((await svc.applyRestore('merge')).ok).toBe(true);
    expect((await readStore()).restoring).toBeUndefined();
    return onPhone();
  }

  const groups = `groupList:evrmore-mainnet:${FIRST_KEY}`;

  it('puts no Safe on the list and names none', async () => {
    const after = await add(recordsFor);
    // Shown only to an account among its owners, as one the person has not kept.
    expect(after['safeList:base']).toEqual([{ address: SAFE, owners: ['0x01', '0x02'], threshold: 2 }]);
    // One being made goes on the list by itself once it is found made.
    expect(after).not.toHaveProperty('safeNew');
  });

  it('takes no row of a Safe list that cannot be shown', async () => {
    const good = { address: SAFE, owners: ['0x01'], threshold: 1 };
    const at = (n: number) => `0x${String(n).padStart(40, '0')}`;
    const rows = [
      { ...good, address: at(1), owners: 'none' },
      { ...good, address: at(2), owners: ['0x01', 5] },
      { ...good, address: at(3), threshold: { of: 2 } },
      good,
    ];
    expect((await add(() => ({ 'safeList:base': rows })))['safeList:base']).toEqual([good]);
  });

  it('hides no Safe: one the file says is taken off the list is not taken off it here', async () => {
    const off = { address: SAFE, hidden: true, owners: ['0x01'], threshold: 1 };
    expect((await add(() => ({ 'safeList:base': [off] })))['safeList:base']).toEqual([{ address: SAFE, owners: ['0x01'], threshold: 1 }]);
  });

  it('brings a shared wallet as one somebody added the person to', async () => {
    const records = () => ({
      [groups]: [{ ...(recordsFor()[groups][0] as object), kept: true, unpublished: true }],
    });
    const { record } = recordsFor()[groups][0] as { record: unknown };
    expect((await add(records))[groups]).toEqual([{ record, from: 'relay' }]);
  });

  it('brings no payment under way: not one to sign, to tell the others of, or to follow', async () => {
    const after = await add(recordsFor);
    expect(Object.keys(after).filter((key) => /^(groupPayments|safePayments):/.test(key))).toEqual([]);
  });

  const newKey = () => {
    const key = secp256k1.utils.randomPrivateKey();
    return { key, pub: secp256k1.getPublicKey(key, true) };
  };
  type Key = ReturnType<typeof newKey>;
  const me = newKey();
  const channels = `channels:evrmore-mainnet:${bytesToHex(me.pub)}`;
  const script = (sender: Key = me, receiver: Key = newKey()) =>
    channelScript({ senderPubkey: sender.pub, receiverPubkey: receiver.pub, timeout: timeoutOfDays(90) });
  const coin = { txid: 'ab'.repeat(32), vout: 0, valueSats: 500_000_000n, height: 10 };
  const paidFrom = (of: Uint8Array, payer: Key = me) =>
    signCommitment(
      { script: of, net: EVRMORE_MAINNET },
      { coins: [coin], known: [], pay: { coin: 100_000_000n, assets: {} }, senderKey: payer.key },
    ).commitment;
  const row = (of: Uint8Array, commitments: unknown[] = []) => ({
    script: bytesToHex(of), from: 'here', hidden: false, createdAt: '2026-12-01T00:00:00.000Z', commitments, coins: [],
  });
  /** A row as it is taken: its script and its payments, and nothing else of the file's. */
  const taken = (of: { script: string; commitments: unknown[] }) => ({
    script: of.script, from: 'file', hidden: false, createdAt: expect.any(String), commitments: of.commitments, coins: [],
  });

  it('brings a channel they pay into only where a payment on it carries their own signature', async () => {
    const paid = script();
    const toMe = row(script(newKey(), me));
    const mine = row(paid, [paidFrom(paid)]);
    const unpaid = row(script());
    // A signature of theirs, but on another channel.
    const borrowed = row(script(), [paidFrom(paid)]);
    // From a key that is not the wallet's first: it may be another of theirs, and nothing shows that they opened it.
    const later = newKey();
    const unpaidLater = { ...row(script(later)), key: bytesToHex(later.pub) };
    const paidLater = script(later);
    const fromLater = row(paidLater, [paidFrom(paidLater, later)]);
    const rows = [unpaid, mine, borrowed, toMe, unpaidLater, fromLater];
    expect((await add(() => ({ [channels]: rows })))[channels]).toEqual([taken(mine), taken(toMe), taken(fromLater)]);
  });

  it('brings a channel as its script and its signed payments, not with what the file says it holds', async () => {
    const payer = newKey();
    const of = script(payer, me);
    const signed = paidFrom(of, payer);
    const unsigned = { partialTxHex: signed.partialTxHex, senderSigs: ['3044'] };
    const claimed = {
      ...row(of, [signed, unsigned]),
      key: bytesToHex(newKey().pub),
      from: 'relay',
      hidden: true,
      coins: [{ txid: coin.txid, vout: 0, value: '900000000', since: 10 }],
      steps: { SATORI: '1' },
      leftOut: 3,
    };
    expect((await add(() => ({ [channels]: [claimed] })))[channels]).toEqual([taken(row(of, [signed]))]);
  });

  it('takes no row of a channel list that cannot be read', async () => {
    const good = row(script(newKey(), me));
    const noScript = { ...row(script()), script: 'not a script' };
    const noList = { ...row(script(newKey(), me)), commitments: 'none' };
    expect((await add(() => ({ [channels]: [noScript, noList, good] })))[channels]).toEqual([taken(good)]);
  });
});
