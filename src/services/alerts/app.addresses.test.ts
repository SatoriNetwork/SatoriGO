/**
 * @vitest-environment jsdom
 *
 * Every address of a words wallet reaches the watch, opened or not: the real
 * store, wallet service, watch and check, a stand-in phone and Electrum server,
 * published BIP-39 phrases and keys made up here.
 */

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { HDKey } from '@scure/bip32';
import { entropyToMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { NativeAlerts } from '../../platform/types';
import { fakeKey, recordOf } from '../../test/fakeGroups';
import { EVRMORE_MAINNET } from '../chain/chainParams';
import { channelScript } from '../chain/channel';
import { deriveAddress, mnemonicToSeed } from '../chain/keys';
import { electrumServersStorageKey, type ElectrumEndpoint } from '../chain/network';
import { passPhoneLock } from '../phoneLock';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../storage';
import { liveServers, runCheck, type CheckState, type Servers } from './run';
import { makeTx, Server } from './testing/electrum';
import type { Watch } from './watch';

const h = vi.hoisted(() => ({
  alerts: null as unknown,
  /** The stand-in every connection of the app goes to, and the servers each was made with. */
  server: null as unknown,
  connections: [] as { chainId?: string; hosts: string[] }[],
}));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get nativeAlerts() {
    return h.alerts as NativeAlerts | null;
  },
  // The Android app: a wallet with no password opens after the phone's lock.
  nativePhoneLock: async () => 'passed' as const,
}));
vi.mock('../chain/electrumClient', async (original) => ({
  ...(await original<typeof import('../chain/electrumClient')>()),
  createElectrumClient: (servers?: ElectrumEndpoint[], opts?: { chainId?: string }) => {
    h.connections.push({ chainId: opts?.chainId, hosts: (servers ?? []).map((s) => s.host) });
    return (h.server as Server).client();
  },
}));
vi.mock('../prices', () => ({ fetchPrices: async () => ({}) }));

const phrase = (byte: number) => entropyToMnemonic(new Uint8Array(16).fill(byte), wordlist);
const PW = 'password-one';

type Store = typeof import('../../store/liveStore');
let store: Store;
let app: typeof import('./app');
let server: Server;
/** The wallet service's own walk, for a test that stands in for it. */
let real: ReturnType<Store['liveService']>['watchedAddresses'];
/** The wallet service's answer, or what a test makes of it. */
let walked: MockInstance<ReturnType<Store['liveService']>['watchedAddresses']>;
const svc = () => store.liveService();

/** A phone: keeps the watch as the shell does, and nothing while the switch is off. */
function phone(on = true) {
  const kept = { watch: null as string | null, writes: [] as string[] };
  const at = { on, allowed: true };
  const alerts = {
    status: vi.fn(async () => ({ ...at, lastRun: null, answered: false, watched: null })),
    watching: vi.fn(async () => kept.watch),
    watch: vi.fn(async (json: string) => {
      if (!at.on) return;
      kept.watch = json;
      kept.writes.push(json);
    }),
    shown: vi.fn(async () => {}),
  };
  h.alerts = alerts;
  const watch = () => JSON.parse(kept.watch!) as Watch;
  return {
    kept,
    at,
    alerts,
    watch,
    addresses: (id: string) => watch().accounts.find((a) => a.walletId === id && a.kind === 'utxo')?.addresses ?? [],
  };
}

const at = async (words: string, index: number, change: 0 | 1 = 0) => deriveAddress(await mnemonicToSeed(words), EVRMORE_MAINNET, 0, change, index).address;
const first = async (words: string, count: number) => {
  const seed = await mnemonicToSeed(words);
  return Array.from({ length: count }, (_, i) => deriveAddress(seed, EVRMORE_MAINNET, 0, 0, i).address);
};
let paid = 0;
/** Someone pays `to`, from coins that are not the wallet's. */
const pay = (to: string, value = 100n, height = 900) =>
  server.add(makeTx([{ txid: (++paid).toString(16).padStart(64, 'e'), vout: 0 }], [{ to, value }]), height);

/** Imports each phrase with its password, the last one the open wallet, and has the app list them. */
async function wallets(...of: [words: string, password?: string][]) {
  const ids: string[] = [];
  for (const [words, password = ''] of of) {
    await svc().import(words, password, 'mainnet');
    ids.push((await svc().listWallets()).at(-1)!.id);
  }
  await open(ids.at(-1)!, of.at(-1)![1] ?? '');
  return ids;
}
/** The app at `id`, unlocked. */
async function open(id: string, password = '') {
  await svc().switchWallet(id);
  expect(await svc().unlock(password)).toBe(true);
  const list = await svc().listWallets();
  const address = list.find((w) => w.id === id)!.address;
  store.useLiveStore.setState({ phase: 'ready', wallets: list, activeWalletId: id, address, addresses: [{ index: 0, address }], hideBalances: false });
}

/** Long enough for a walk that was going to start to have started. */
const settle = () => new Promise((r) => setTimeout(r, 300));
const asksFor = (id: string) => walked.mock.calls.filter(([asked]) => asked === id).length;
const eventually = (check: () => void) => vi.waitFor(check, { timeout: 90_000, interval: 50 });

beforeAll(async () => {
  h.server = new Server();
  setStorageForTests(new MemoryStorageAdapter());
  store = await import('../../store/liveStore');
  app = await import('./app');
});

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  svc().lockApp();
  // As the store does before it opens a wallet with no password.
  await passPhoneLock();
  server = new Server();
  h.server = server;
  h.connections.length = 0;
  real = svc().watchedAddresses.bind(svc());
  walked = vi.spyOn(svc(), 'watchedAddresses');
});

afterEach(async () => {
  await settle();
  h.alerts = null;
  walked.mockRestore();
  vi.restoreAllMocks();
});

// Each wallet with no password is opened by scrypt: on a busy machine a test takes long.
describe('every address of a words wallet', { timeout: 180_000 }, () => {
  it('rule 6: the watch is written with what is known, then with the rest, asked of the own servers', async () => {
    await getStorage().set(electrumServersStorageKey('mainnet'), ['wss://own.example:50004']);
    const [closed] = await wallets([phrase(1)], [phrase(2)]);
    pay(await at(phrase(1), 1));
    const p = phone();
    let answer = () => {};
    const held = new Promise<void>((r) => (answer = r));
    walked.mockImplementation(async (id, connect) => (await held, real(id, connect)));
    // The first write is not held up by a walk that has not answered.
    await app.writeWatch();
    expect(p.addresses(closed)).toEqual(await first(phrase(1), 1));
    answer();
    await eventually(() => expect(p.addresses(closed)).toHaveLength(22));
    expect(p.addresses(closed)).toEqual(await first(phrase(1), 22));
    expect(h.connections.length).toBeGreaterThan(0);
    for (const c of h.connections) expect(c.hosts).toContain('own.example');
  });

  it('rule 1: a wallet never opened, paid on its second address and past its 20th, is told once each', async () => {
    const [closed] = await wallets([phrase(3)], [phrase(4)]);
    for (const i of [0, 19]) pay(await at(phrase(3), i), 100n, 10);
    const p = phone();
    await app.writeWatch();
    await eventually(() => expect(p.addresses(closed).length).toBeGreaterThanOrEqual(40));

    const kept: CheckState = {};
    const told: string[] = [];
    const servers = { ...liveServers, electrum: () => server.client() } as Servers;
    const look = () =>
      runCheck(
        p.watch(),
        kept,
        async (key, alerts, next) => {
          kept[key] = next;
          if (key.startsWith(closed)) told.push(...alerts.map((a) => a.id));
        },
        { servers },
      );
    await look();
    expect(told).toEqual([]);
    server.tip = 1010;
    const second = pay(await at(phrase(3), 1), 500n, 1005);
    const later = pay(await at(phrase(3), 30), 700n, 1005);
    await look();
    await look();
    expect(told).toHaveLength(2);
    expect(told.filter((id) => id.includes(second.id))).toHaveLength(1);
    expect(told.filter((id) => id.includes(later.id))).toHaveLength(1);
  });

  it('rule 2: with the switch off nothing is derived and no server asked; turned on, it is done with no restart', async () => {
    const [closed] = await wallets([phrase(5)], [phrase(6)]);
    const p = phone(false);
    await app.writeWatch();
    await app.writeWatch();
    await settle();
    expect(walked).not.toHaveBeenCalled();
    expect(h.connections).toEqual([]);
    // As LiveAlerts turns it on: the switch, then the watch.
    p.at.on = true;
    await app.writeWatch();
    await eventually(() => expect(p.addresses(closed)).toHaveLength(20));
  });

  it('rule 2: on but not allowed to show a notice, as the screen reads it: off', async () => {
    await wallets([phrase(7)]);
    const p = phone();
    p.at.allowed = false;
    await app.writeWatch();
    await settle();
    expect(walked).not.toHaveBeenCalled();
  });

  it('rule 2: turned off in the middle, no further wallet is asked about', async () => {
    const ids = await wallets([phrase(8)], [phrase(9)]);
    const p = phone();
    walked.mockImplementation(async () => {
      p.at.on = false;
      return null;
    });
    await app.writeWatch();
    await settle();
    await app.writeWatch();
    await settle();
    expect(walked.mock.calls.map(([id]) => id)).toEqual([ids[0]]);
  });

  it('rule 6: each wallet is worked out once a run of the app, not on every change', async () => {
    const [closed, opened] = await wallets([phrase(10)], [phrase(11)]);
    const p = phone();
    await app.writeWatch();
    await eventually(() => expect(p.addresses(closed)).toHaveLength(20));
    await eventually(() => expect(p.addresses(opened)).toHaveLength(20));
    for (const hideBalances of [true, false, true]) {
      store.useLiveStore.setState({ hideBalances });
      await app.writeWatch();
    }
    await open(closed);
    await app.writeWatch();
    await settle();
    expect([asksFor(closed), asksFor(opened)]).toEqual([1, 1]);
  });

  it('rule 5: a wallet not worked out whole is asked again later, never on every write, and nothing is dropped', async () => {
    const [closed] = await wallets([phrase(12)], [phrase(13)]);
    pay(await at(phrase(12), 1));
    const p = phone();
    // Kept from an earlier run of the app, which worked the wallet out. Now the server does not answer.
    const whole = await first(phrase(12), 22);
    const account = { key: `${closed}:mainnet`, walletId: closed, walletName: 'Old', kind: 'utxo', chain: 'mainnet', addresses: whole };
    p.kept.watch = JSON.stringify({ v: 1, hideBalances: false, accounts: [account] });
    server.onAsk = (method) => {
      if (method.endsWith('get_history')) throw new Error('timeout');
    };
    await app.writeWatch();
    await eventually(() => expect(asksFor(closed)).toBe(1));
    await settle();
    for (const hideBalances of [true, false, true]) {
      store.useLiveStore.setState({ hideBalances });
      await app.writeWatch();
      expect(p.addresses(closed)).toEqual(expect.arrayContaining(whole));
    }
    await settle();
    expect(asksFor(closed)).toBe(1);

    // Later it is asked again.
    server.onAsk = undefined;
    const later = Date.now() + 10 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await app.writeWatch();
    await eventually(() => expect(asksFor(closed)).toBe(2));
    await settle();
    expect(p.addresses(closed)).toEqual(expect.arrayContaining(whole));
  });

  it('rule 5: one wallet that fails costs its extra addresses only', async () => {
    const [thrown, none, fine] = await wallets([phrase(14)], [phrase(15)], [phrase(16)]);
    walked.mockImplementation(async (id, connect) => {
      if (id === thrown) throw new Error('broken');
      return id === none ? null : real(id, connect);
    });
    const p = phone();
    await app.writeWatch();
    await eventually(() => expect(p.addresses(fine)).toHaveLength(20));
    expect(p.addresses(thrown)).toEqual(await first(phrase(14), 1));
    expect(p.addresses(none)).toEqual(await first(phrase(15), 1));
  });

  it('rule 4: a wallet with its own password is worked out when it is opened', async () => {
    const [own, other] = await wallets([phrase(17), PW], [phrase(18)]);
    svc().lockApp();
    await open(other);
    const p = phone();
    await app.writeWatch();
    await eventually(() => expect(asksFor(own)).toBe(1));
    await settle();
    expect(p.addresses(own)).toEqual(await first(phrase(17), 1));
    await open(own, PW);
    await app.writeWatch();
    await eventually(() => expect(p.addresses(own)).toHaveLength(20));
  });

  it('rule 3: the watch as written has no phrase, seed, private key or extended key', async () => {
    const words = [phrase(19), phrase(20)];
    const [closed, opened] = await wallets([words[0]], [words[1]]);
    pay(await at(words[0], 1));
    const p = phone();
    await app.writeWatch();
    await eventually(() => expect(p.addresses(closed)).toHaveLength(22));
    await eventually(() => expect(p.addresses(opened)).toHaveLength(20));
    const written = p.kept.writes.join('\n').toLowerCase();
    const secrets: string[] = [];
    for (const word of words) {
      const seed = await mnemonicToSeed(word);
      secrets.push(word, bytesToHex(seed), bytesToHex(hexToBytes(bytesToHex(seed)).slice(0, 32)));
      const master = HDKey.fromMasterSeed(seed, EVRMORE_MAINNET.bip32);
      for (const node of [master, master.derive("m/44'/175'/0'"), master.derive("m/84'/175'/0'"), master.derive("m/84'/175'/0'/0")]) {
        secrets.push(node.privateExtendedKey, node.publicExtendedKey, bytesToHex(node.privateKey!), bytesToHex(node.chainCode!));
      }
      for (const change of [0, 1] as const) {
        for (let i = 0; i < 22; i++) {
          const key = deriveAddress(seed, EVRMORE_MAINNET, 0, change, i);
          secrets.push(key.wif, bytesToHex(key.privateKey));
        }
      }
    }
    for (const secret of secrets) expect(written).not.toContain(secret.toLowerCase());
    for (const word of ['xprv', 'xpub', 'mnemonic', 'vault', 'ciphertext']) expect(written).not.toContain(word);
  });

  it('a shared wallet joined by a later key is watched', async () => {
    const [closed] = await wallets([phrase(21)], [phrase(22)]);
    pay(await at(phrase(21), 0));
    const mine = bytesToHex(deriveAddress(await mnemonicToSeed(phrase(21)), EVRMORE_MAINNET, 0, 0, 7).publicKey);
    const other = fakeKey('addresses other').hex;
    const firstKey = bytesToHex(deriveAddress(await mnemonicToSeed(phrase(21)), EVRMORE_MAINNET, 0, 0, 0).publicKey);
    await getStorage().set(`groupList:${EVRMORE_MAINNET.chainId}:${firstKey}`, [{ record: recordOf(2, [mine, other]), from: 'here' }]);
    const p = phone();
    // Only the closed wallet brings anything: the one write that follows has to find the group.
    walked.mockImplementation(async (id, connect) => (id === closed ? real(id, connect) : null));
    await app.writeWatch();
    await eventually(() => expect(p.watch().accounts.find((a) => a.kind === 'group' && a.walletId === closed)?.group).toEqual({ myKeys: [mine], members: [other] }));
  });

  it("a channel paid by the person's own later key is told apart: no channel of a stranger's", async () => {
    const [paidWallet, payer] = await wallets([phrase(23)], [phrase(24)]);
    pay(await at(phrase(24), 0));
    const keyAt = async (words: string, i: number) => deriveAddress(await mnemonicToSeed(words), EVRMORE_MAINNET, 0, 0, i).publicKey;
    const me = await keyAt(phrase(23), 0);
    const later = await keyAt(phrase(24), 5);
    const stranger = hexToBytes(fakeKey('addresses payer').hex);
    const row = (sender: Uint8Array) => ({
      script: bytesToHex(channelScript({ senderPubkey: sender, receiverPubkey: me, timeout: 100 })),
      from: 'relay',
      hidden: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      commitments: [],
      coins: [],
    });
    await getStorage().set(`channels:${EVRMORE_MAINNET.chainId}:${bytesToHex(me)}`, [row(later), row(stranger)]);
    const p = phone();
    await app.writeWatch();
    await eventually(() => expect(p.addresses(payer)).toHaveLength(21));
    await eventually(() =>
      expect(p.watch().accounts.find((a) => a.kind === 'channel' && a.walletId === paidWallet)?.channel?.payers).toEqual([bytesToHex(stranger)]),
    );
  });
});
