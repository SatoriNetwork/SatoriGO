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

let dir, on, kv, list, asked, wake, platform, keys, databases, app, held, twice, relays;

/** A phone: the files stay from one app to the next, as they stay over a restart. */
const make = () => createApp({ db: databases, keys, platform, defaults: { ...DEFAULTS, relays }, store: {
  appGet: async (k) => structuredClone(kv.get(k)), // as the phone's store: a copy written, a copy read
  appPut: async (k, v) => void kv.set(k, structuredClone(v)),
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
  relays = [];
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
  held = []; // the files open now
  twice = []; // a file opened while open
  databases = {
    open: async (path) => {
      if (held.includes(path)) twice.push(path);
      held.push(path);
      const db = await openDb(openNodeDb(file(path)));
      return { ...db, close: async () => {
        await db.close();
        held.splice(held.indexOf(path), 1);
      } };
    },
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

/**
 * The Satori Service and a relay, stood in for, for a run that goes through: one stream, predictions taken. `hold(n)`:
 * the n-th poll waits until released, → { asked, release }. `sockets`: the relay connections made.
 */
function service() {
  const sockets = [];
  const registered = [];
  const holds = new Map();
  let polls = 0;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal('fetch', vi.fn(async (url, { body } = {}) => {
    const path = new URL(String(url)).pathname;
    if (path === '/api/v1/auth/challenge') return json({ challenge: 'c' });
    if (path === '/api/v1/auth/login') return json({ access_token: 't' });
    if (path === '/api/v1/peer/register') {
      registered.push(path);
      return json({});
    }
    if (path === '/api/v1/observations/batch') {
      await holds.get(++polls)?.();
      return json([{ stream_uuid: 'u-btc', stream: { uuid: 'u-btc', name: 'bitcoin' }, value: '100', observed_at: String(Math.floor(Date.now() / 1000) - 100) }]);
    }
    if (path === '/api/v1/predictions/batch') {
      const n = JSON.parse(body).predictions?.length ?? 1;
      return json({ total_submitted: n, successful: n });
    }
    return json({ detail: 'Not Found' }, 404);
  }));
  vi.stubGlobal('WebSocket', class {
    constructor() {
      this.readyState = 0;
      sockets.push(this);
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.();
      });
    }
    send(text) {
      const [type, a] = JSON.parse(text);
      const answer = type === 'EVENT' ? ['OK', a.id, true, ''] : type === 'REQ' ? ['EOSE', a] : null;
      if (answer) queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(answer) }));
    }
    close() {
      this.readyState = 3;
    }
  });
  const hold = (n) => {
    let asked = false;
    let release;
    const held_ = new Promise((r) => { release = r; });
    holds.set(n, () => {
      asked = true;
      return held_;
    });
    return { asked: () => until(() => expect(asked).toBe(true)), release };
  };
  relays = ['wss://relay.test'];
  app = make();
  return { sockets, registered, hold };
}

describe('the day\'s run', () => {
  const run = () => app.runDaily();
  const due = () => kv.set('daily', { on: true, minute: 0 });
  const told = (r) => r.wallets.map((w) => [w.address, !!w.done, w.offchain?.state]);
  beforeEach(() => {
    on = [TWO, ONE];
    due();
  });

  it('runs every account Satori is on for, one never opened too', async () => {
    const r = await run();
    expect(r.ran).toBe(true);
    expect(r.wallets.map((w) => [w.address, w.done])).toEqual([[ONE, true], [TWO, true]]);
    const other = list.wallets.find((w) => w.address === ONE);
    const stored = await recordIn(`opfs://${other.file}`);
    expect(stored.wallet.address).toBe(ONE);
    expect(stored).not.toHaveProperty('alias'); // the keys stay in the wallet's vault
  }, 30_000);

  it('starts no section for it, and leaves nothing open or running', async () => {
    const { sockets } = service();
    const intervals = new Set();
    const { setInterval: every, clearInterval: end } = globalThis;
    vi.stubGlobal('setInterval', (fn, ms) => {
      const t = every(fn, ms);
      intervals.add(t);
      return t;
    });
    vi.stubGlobal('clearInterval', (t) => {
      intervals.delete(t);
      end(t);
    });
    platform.onWake = vi.fn(() => () => {});
    const r = await run();
    expect(told(r)).toEqual([[ONE, true, 'sent'], [TWO, true, 'sent']]);
    expect(sockets.length).toBeGreaterThan(0);
    expect(sockets.filter((s) => s.readyState !== 3)).toEqual([]);
    expect(held).toEqual([]);
    expect([...intervals]).toEqual([]);
    expect(platform.onWake).not.toHaveBeenCalled();
    expect(state.screen).toBe('loading');
  }, 30_000);

  it('with the section open, runs its account by what is running: no file opened twice', async () => {
    const { registered } = service();
    await app.start();
    const r = await run();
    expect(told(r)).toEqual([[ONE, true, 'sent'], [TWO, true, 'sent']]);
    expect(twice).toEqual([]);
    expect(registered).toHaveLength(2); // the account in use registered once, by the section
  }, 30_000);

  it('is one run however many ask for it, the section among them', async () => {
    const { registered, hold } = service();
    const first = hold(1);
    const calls = [run(), run()];
    await first.asked();
    calls.push(run());
    first.release();
    const [a, b, c] = await Promise.all(calls);
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(registered).toHaveLength(2);
  }, 30_000);

  it('gives the section opening its account\'s file from a run that holds it, and tries that account again', async () => {
    const { hold } = service();
    on = [ONE];
    const first = hold(1);
    const ran = run();
    await first.asked();
    await app.start();
    expect(state.screen).toBe('home');
    expect(twice).toEqual([]);
    first.release();
    const r = await ran;
    expect(r.wallets).toEqual([expect.objectContaining({ address: ONE, why: 'the wallet is being switched to or removed' })]);
    expect(r.wallets[0]).not.toHaveProperty('done');
    expect((await app.dailyStatus()).next).toBeGreaterThan(Date.now() / 1000 + 60);
  }, 30_000);

  it('runs an account the section opened meanwhile by its running parts, once they are up', async () => {
    const { hold } = service();
    const first = hold(1); // the run is at ONE; TWO, the newest, is the one the section opens
    const ran = run();
    await first.asked();
    const open = databases.open; // the section's own open is slow: the run reaches TWO while it is still opening
    let opened;
    const slow = new Promise((r) => { opened = r; });
    databases.open = async (path, o) => {
      if (o?.onStep) await slow;
      return open(path, o);
    };
    const opening = app.start();
    first.release();
    await until(() => expect(Object.values(kv.get('daily').run.wallets).some((w) => w.done)).toBe(true));
    await new Promise((r) => setTimeout(r, 100));
    opened();
    const r = await ran;
    await opening;
    expect(told(r)).toEqual([[ONE, true, 'sent'], [TWO, true, 'sent']]);
    expect(twice).toEqual([]);
  }, 30_000);

  it('goes on after the app was killed part way, what was sent not made again', async () => {
    const { registered, hold } = service();
    const second = hold(2); // never released: the process ends here
    void run();
    await second.asked();
    expect(registered).toHaveLength(2);
    app = make(); // a new process on the same files
    const r = await run();
    expect(told(r)).toEqual([[ONE, true, 'sent'], [TWO, true, 'sent']]);
    expect(registered).toHaveLength(3); // TWO alone predicts again: ONE's part is answered
  }, 30_000);

  it('offline, answers that both are left, to try again in two minutes, with nothing open', async () => {
    const r = await run();
    expect(told(r)).toEqual([[ONE, true, 'not'], [TWO, true, 'not']]);
    expect(r.left).toBe(2);
    expect((await app.dailyStatus()).next - Date.now() / 1000).toBeLessThanOrEqual(121);
    expect(held).toEqual([]);
  }, 30_000);

  it('fails when the keys cannot be read, with nothing open, and runs the next time', async () => {
    const accounts = keys.accounts;
    keys.accounts = async () => { throw new Error('the key store is locked'); };
    await expect(run()).rejects.toThrow('the key store is locked');
    expect(held).toEqual([]);
    keys.accounts = accounts;
    expect((await run()).ran).toBe(true);
  }, 30_000);
});
