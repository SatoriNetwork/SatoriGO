// The section's wiring, as a person would see it in `state`: the wallet's keys, the database and the phone stood in for.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, NO_SIGNER } from './app.js';
import { openNodeDb } from './db/driver-node.js';
import { openDb } from './db/index.js';
import { evmAddress, publicKey } from './keys/keys.js';
import { state } from './parts/state.js';

const hex = (byte) => byte.repeat(32);
const address = (byte) => evmAddress(publicKey(Uint8Array.from(Buffer.from(hex(byte), 'hex'))));
const ONE = address('11');
const TWO = address('22');
const DEFAULTS = { central: 'https://central.test', rpc: 'https://rpc.test', relays: [], centralWrite: false, wss: {} };
const entryOf = (a) => {
  const n = a === ONE ? '3' : '4';
  return { address: a, alias: hex(`${n}a`), nostr: hex(`${n}b`), link: { message: `link ${a}`, signature: `0x${'ab'.repeat(65)}` } };
};

let dir, on, kv, list, asked, wake, platform, keys, databases, app;

/** A phone: the files stay from one app to the next, as they stay over a restart. */
const make = () => createApp({ db: databases, keys, platform, defaults: DEFAULTS, store: {
  appGet: async (k) => kv.get(k),
  appPut: async (k, v) => void kv.set(k, v),
  readWallets: async () => list,
  writeWallets: async (next) => void (list = next),
} });
const until = (check) => vi.waitFor(check, { timeout: 4000, interval: 10 });
const file = (path) => join(dir, path.replace('opfs://', ''));
const recordIn = async (path) => {
  const db = await databases.open(path);
  try {
    return await db.get('keys');
  } finally {
    await db.close();
  }
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'satori-app-'));
  on = [ONE];
  kv = new Map();
  list = null;
  asked = [];
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    asked.push(String(url?.url ?? url));
    throw new TypeError('no network in this test');
  }));
  for (const level of ['info', 'warn', 'error']) vi.spyOn(console, level).mockImplementation(() => {});
  platform = { copy: vi.fn(async () => {}), share: vi.fn(async () => {}), reload: vi.fn(), onWake: (fn) => { wake = fn; return () => {}; }, version: 'android-1+abc' };
  keys = {
    accounts: async () => on.map((a) => ({ address: a, name: a === ONE ? 'Savings' : '' })),
    read: async (a) => (on.includes(a) ? entryOf(a) : null),
    record: ({ address: a, alias, nostr, link }) => ({ v: 1, created: 1_700_000_000, alias, nostr, from: 'wallet',
      wallet: { kind: 'connected', address: a, rdns: 'io.satorinet.go', name: 'Satori GO' }, link }),
    restKey: async () => ({ read: (a) => keys.read(a) }), // as keys/atrest.js: the wallet's vault
  };
  databases = {
    open: async (path) => openDb(openNodeDb(file(path))),
  };
  state.tab = 'home';
  state.screen = 'loading';
  app = make();
});

afterEach(async () => {
  await app.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('opening the section', () => {
  it('says to turn Satori on when no account has it, and runs once one does', async () => {
    on = [];
    await app.start();
    expect(state.screen).toBe('setup');
    on = [ONE];
    wake();
    await until(() => expect(state.screen).toBe('home'));
    expect(state.wallet).toBe(ONE);
  });

  it('runs the neuron on the keys the wallet gave, and registers with the Satori Service', async () => {
    await app.start();
    expect(state).toMatchObject({ screen: 'home', wallet: ONE, keysFrom: 'wallet', version: 'android-1+abc' });
    expect(state.alias).toBe(evmAddress(publicKey(Uint8Array.from(Buffer.from(entryOf(ONE).alias, 'hex')))));
    expect(state.nostr.pubkey).toHaveLength(64);
    expect(state.wallets.wallets).toEqual([expect.objectContaining({ address: ONE, active: true, name: 'Savings' })]);
    await until(() => expect(state.central.registration?.ok).toBe(false)); // no network here: said, not thrown
    expect(asked.some((u) => u.startsWith(DEFAULTS.central))).toBe(true);
    await until(() => expect(state.health).toBeTruthy());
  });

  it('gives an invite link to the website', async () => {
    await app.start();
    expect(state.base.inviteLink).toContain('https://app.satorinet.io');
    expect(state.base.inviteLink).toContain(ONE);
  });

  it('lists the accounts Satori is on for, the newest in use, each with its own database', async () => {
    on = [TWO, ONE];
    await app.start();
    expect(state.wallet).toBe(TWO);
    expect(state.wallets.wallets.map((w) => w.address)).toEqual([ONE, TWO]);
    expect(new Set(list.wallets.map((w) => w.file)).size).toBe(2);
  });

  it('keeps the account in use over a restart, when another is turned on', async () => {
    await app.start();
    await app.stop();
    on = [TWO, ONE];
    app = make();
    await app.start();
    expect(state.wallet).toBe(ONE);
    expect(state.wallets.wallets.map((w) => w.address)).toEqual([ONE, TWO]);
  });

  it('switches account: the other is the one in use and the section starts again', async () => {
    on = [TWO, ONE];
    await app.start();
    await app.actions.switchWallet(state.wallets.wallets.find((w) => w.address === ONE).id);
    expect(state.walletsError).toBe('');
    expect(platform.reload).toHaveBeenCalled();
    await app.stop();
    app = make();
    await app.start();
    expect(state.wallet).toBe(ONE);
  });

  it('starts again when Satori is turned off for the account in use', async () => {
    on = [TWO, ONE];
    await app.start();
    on = [ONE];
    wake();
    await until(() => expect(platform.reload).toHaveBeenCalled());
  });

  it('says why when the keys cannot be read, and starts at the next try', async () => {
    const read = keys.read;
    keys.read = async () => { throw new Error('the key store is locked'); };
    await app.start();
    expect(state).toMatchObject({ screen: 'fatal', fatal: 'The app did not start: the key store is locked' });
    keys.read = read;
    await app.start();
    expect(state.screen).toBe('home');
  });

  it('offers to set a damaged database aside, and runs on a fresh one', async () => {
    const open = databases.open;
    let damaged = true;
    databases.open = async (path, o) => {
      if (damaged) throw Object.assign(new Error('file is not a database'), { dbFile: true });
      return open(path, o);
    };
    await app.start();
    expect(state.screen).toBe('damaged');
    damaged = false;
    await app.actions.setAside();
    expect(state).toMatchObject({ screen: 'home', setAside: 'satori-mvp.duckdb', wallet: ONE });
    expect(list.wallets[0].file).not.toBe('satori-mvp.duckdb');
  });
});

describe('what a person does', () => {
  beforeEach(async () => {
    await app.start();
  });

  it('refuses what only the wallet can sign, in that action\'s own place', async () => {
    await app.actions.baseRelink();
    expect(state.baseError).toBe(NO_SIGNER);
    state.baseError = '';
    await app.actions.walletAction('card', 'baseRelink');
    expect(state.baseError).toBe(NO_SIGNER);
  });

  it('reviews no send it cannot sign: confirming one says it needs the wallet', async () => {
    state.sendReview = { asset: 'ETH', to: TWO, amount: '0.1' };
    await app.actions.confirmSend({});
    expect(state.baseError).toBe(NO_SIGNER);
  });

  it('goes where it is told, and refuses a page this wallet does not have', () => {
    app.actions.go('models');
    expect(state.tab).toBe('models');
    app.actions.openModel('central:abc');
    expect(state.modelOpen).toBe('central:abc');
    app.actions.closeModel();
    expect(state.modelOpen).toBe('');
    state.admin.address = ONE;
    expect(() => app.actions.go('admin')).toThrow(/only for the Satori contract's admin/);
    expect(() => app.actions.go('nowhere')).toThrow(/No such tab/);
  });

  it('keeps the section it is sent to, for the frame to scroll to', () => {
    app.actions.act({ do: 'receive' });
    expect(state).toMatchObject({ tab: 'wallet', section: 'receive' });
    app.actions.go('settings', 'keys');
    expect(state).toMatchObject({ tab: 'settings', section: 'keys' });
    app.actions.go('home');
    expect(state.section).toBe('');
  });

  it('pauses the Satori Service, and keeps it paused', async () => {
    await app.actions.setServicePaused(true);
    expect(state.central.paused).toBe(true);
    await app.stop();
    app = make();
    await app.start();
    expect(state.central.paused).toBe(true);
  });

  it('refuses a Satori Service address that is not https, and takes one that is', async () => {
    await app.actions.saveCentral({ url: 'http://elsewhere.test' });
    expect(state.settingsError).toBe('The Satori Service address must be an https:// address.');
    await app.actions.saveCentral({ url: 'https://elsewhere.test/' });
    expect(state.settingsError).toBe('');
    expect(state.central.url).toBe('https://elsewhere.test');
  });

  it('copies with the phone\'s clipboard', async () => {
    await app.actions.copy('alias', state.alias);
    expect(platform.copy).toHaveBeenCalledWith(state.alias);
    expect(state.copied).toBe('alias');
  });
});

describe('the day\'s run', () => {
  it('runs every account Satori is on for, one never opened too', async () => {
    on = [TWO, ONE];
    kv.set('daily', { on: true, minute: 0 });
    const r = await app.runDaily();
    expect(r.ran).toBe(true);
    expect(r.wallets.map((w) => [w.address, w.done])).toEqual([[ONE, true], [TWO, true]]);
    const other = list.wallets.find((w) => w.address === ONE);
    const stored = await recordIn(`opfs://${other.file}`);
    expect(stored.wallet.address).toBe(ONE);
    expect(stored).not.toHaveProperty('alias'); // the keys stay in the wallet's vault
  }, 30_000);
});
