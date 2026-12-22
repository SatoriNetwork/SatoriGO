// The list of shared wallets (store/groupList.ts) against the Satori app's own relay server, started here on a
// local port. Skipped unless RELAY_SERVER names that server's source file:
//   RELAY_SERVER=/path/to/slim-server.ts npx vitest run src/store/groupList.relay.test.ts
// Every request for the relay is sent to the local port, and nothing is sent anywhere else. The other member's key
// is made fresh each run; the wallet has only the words of BIP39's own test vector.

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import * as secp256k1 from '@noble/secp256k1';
import { EVRMORE_MAINNET } from '../services/chain/chainParams';
import { makeGroup } from '../services/chain/multisig';
import { groupsFor, publishGroup, SATORI_RELAY_URL } from '../services/chain/satoriRelay';
import { MemoryStorageAdapter } from '../services/storage';
import { fakeChain, recordOf } from '../test/fakeGroups';

const SERVER = process.env.RELAY_SERVER ?? '';
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const EVR = 100_000_000n;

const realFetch = globalThis.fetch;
const chain = fakeChain();
/** What the app keeps, through every restart. */
const disk = new MemoryStorageAdapter();
let port = 0;
let stateFile = '';
let server: ChildProcess | null = null;
/** The paths asked of the relay. */
let asked: string[] = [];

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address() as AddressInfo;
      probe.close(() => resolve(free));
    });
  });

async function startServer() {
  server = spawn(process.execPath, [SERVER], { env: { ...process.env, PORT: String(port), STATE_FILE: stateFile }, stdio: 'ignore' });
  await vi.waitFor(async () => expect((await realFetch(`http://127.0.0.1:${port}/health`)).ok).toBe(true), { timeout: 30_000, interval: 250 });
}

async function killServer() {
  const child = server;
  server = null;
  if (!child) return;
  const gone = new Promise((done) => child.once('exit', done));
  child.kill('SIGKILL');
  await gone;
}

/** The app started again: nothing of it in memory, what it kept still there. */
async function startApp() {
  vi.resetModules();
  (await import('../services/storage')).setStorageForTests(disk);
  const { LiveWalletService } = await import('../services/chain/liveWallet');
  const { useGroupList } = await import('./groupList');
  const service = new LiveWalletService(chain.client);
  const list = () => useGroupList.getState();
  return { service, list, open: () => list().open(() => service.channelAccess()) };
}

describe.skipIf(!SERVER)("the list of shared wallets on the relay's own server", () => {
  beforeAll(async () => {
    port = await freePort();
    stateFile = join(mkdtempSync(join(tmpdir(), 'relay-')), 'state.json');
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith(SATORI_RELAY_URL)) throw new Error(`not for the relay: ${url}`);
      asked.push(url.slice(SATORI_RELAY_URL.length));
      return realFetch(`http://127.0.0.1:${port}/v1${url.slice(SATORI_RELAY_URL.length)}`, init);
    });
    await startServer();
  }, 60_000);

  afterAll(async () => {
    await killServer();
    vi.unstubAllGlobals();
  });

  it('found with only the words, kept, named, hidden and shown again through restarts; made here and seen by the other; and it stands when the server is gone', async () => {
    // A wallet brought in by its words. Nothing is asked of the relay by that.
    let app = await startApp();
    await app.service.import(PHRASE, 'pw');
    const mine = bytesToHex(app.service.deriveKey(0).publicKey);
    expect(asked).toEqual([]);

    // Another member's phone, with a key made now, registers a group of the two of us.
    const other = bytesToHex(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey(), true));
    const theirs = recordOf(2, [other, mine], other);
    await publishGroup(theirs);
    asked = [];

    // Found: as one somebody added me to, with nowhere to receive, nothing kept, nothing read from the chain.
    chain.pay(makeGroup(2, [other, mine], EVRMORE_MAINNET).script, 3n * EVR, { SATORI: 7n * EVR });
    await app.open();
    expect(asked).toEqual(['/multisig/addresses/batch']);
    expect(app.list()).toMatchObject({ relay: 'ok', rows: [], addedCount: 1, myKey: mine });
    expect(app.list().added).toMatchObject([{ address: theirs.p2shAddress, mine: false, receiveAt: null, balance: null, threshold: 2 }]);
    expect(chain.asked).toEqual([]);

    // Kept and named: mine, with its address and what it holds.
    await app.list().keep(theirs.p2shAddress);
    await app.list().rename(theirs.p2shAddress, 'With the other');
    expect(app.list().rows).toMatchObject([
      { address: theirs.p2shAddress, name: 'With the other', mine: true, receiveAt: theirs.p2shAddress, balance: { coin: 3n * EVR, assets: { SATORI: 7n * EVR } } },
    ]);
    expect(app.list().addedCount).toBe(0);

    // Restart: unlocked with the password, the list is as it was left.
    app = await startApp();
    expect(await app.service.unlock('pw')).toBe(true);
    await app.open();
    expect(app.list().rows).toMatchObject([{ address: theirs.p2shAddress, name: 'With the other', mine: true, receiveAt: theirs.p2shAddress }]);
    expect(app.list().added).toEqual([]);

    // Hidden, restart, still hidden though the relay names it; shown again, restart, still shown.
    await app.list().hide(theirs.p2shAddress);
    app = await startApp();
    await app.service.unlock('pw');
    await app.open();
    expect(app.list()).toMatchObject({ relay: 'ok', rows: [], added: [], addedCount: 0 });
    expect(app.list().hidden).toMatchObject([{ address: theirs.p2shAddress, name: 'With the other', mine: true }]);
    await app.list().show(theirs.p2shAddress);
    app = await startApp();
    await app.service.unlock('pw');
    await app.open();
    expect(app.list().rows).toMatchObject([{ address: theirs.p2shAddress, name: 'With the other', hidden: false }]);
    expect(app.list().hidden).toEqual([]);

    // One made here is on the server for the other member, with none of the phone's own words about it.
    const third = bytesToHex(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey(), true));
    const made = await app.list().make(2, [third, other, mine], 'Three of us');
    if (!made.ok) throw new Error(made.message);
    expect(made.published).toBe(true);
    const seen = await groupsFor([third]);
    expect(seen).toMatchObject([{ p2shAddress: made.address, threshold: 2, proposerPubkey: mine }]);
    expect(Object.keys(seen[0]).sort()).toEqual(['blockchain', 'createdAt', 'p2shAddress', 'participantPubkeys', 'proposerPubkey', 'threshold']);

    // The server killed: the list stays, and says the relay could not be asked.
    await killServer();
    app = await startApp();
    await app.service.unlock('pw');
    await app.open();
    expect(app.list()).toMatchObject({ relay: 'unreachable', loading: false });
    expect(app.list().rows).toMatchObject([
      { address: theirs.p2shAddress, name: 'With the other', receiveAt: theirs.p2shAddress },
      { address: made.address, name: 'Three of us', receiveAt: made.address, unpublished: false },
    ]);

    // One made meanwhile is kept and usable, the others not seeing it yet.
    const fourth = bytesToHex(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey(), true));
    const later = await app.list().make(1, [fourth, mine], 'Made offline');
    if (!later.ok) throw new Error(later.message);
    expect(later.published).toBe(false);
    expect(app.list().rows[2]).toMatchObject({ address: later.address, receiveAt: later.address, unpublished: true });

    // The server back, the app started again: it is told at that open, and the other member finds it.
    await startServer();
    app = await startApp();
    await app.service.unlock('pw');
    await app.open();
    expect(app.list().relay).toBe('ok');
    expect(app.list().rows[2]).toMatchObject({ address: later.address, name: 'Made offline', unpublished: false });
    expect(await groupsFor([fourth])).toMatchObject([{ p2shAddress: later.address, proposerPubkey: mine }]);
  }, 120_000);
});
