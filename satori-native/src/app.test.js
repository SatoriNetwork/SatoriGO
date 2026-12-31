// The section's wiring, as a person would see it in `state`: the wallet's keys, the database and the phone stood in for.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { privateKeyToAccount } from 'viem/accounts';
import { E18, fakeSatori } from '../test/fake-satori.js';
import { DECLINED } from './chain/index.js';
import { openNodeDb } from './db/driver-node.js';
import { openDb } from './db/index.js';
import { NEED_ALIAS_GAS, NEED_GAS } from './neuron/base.js';
import { evmAddress, publicKey } from './keys/keys.js';
import { nostrPubkey, signEvent } from './nostr/event.js';
import { observationEvent, relayUuid } from './nostr/satori.js';
import { dropSnapshot, readSnapshot } from './parts/prefs.js';
import { state } from './parts/state.js';
import { FIRST_FILE } from './wallets.js';

// each neuron's way to its wallet, as it is handed to the Base flow
const signers = vi.hoisted(() => []);
vi.mock('./neuron/base.js', async (load) => {
  const real = await load();
  return { ...real, createBase: (o) => (signers.push(o.wallet), real.createBase(o)) };
});

const hex = (byte) => byte.repeat(32);
const address = (byte) => evmAddress(publicKey(Uint8Array.from(Buffer.from(hex(byte), 'hex'))));
const ONE = address('11');
const TWO = address('22');
const THREE = address('44');
const DEFAULTS = { central: 'https://central.test', rpc: 'https://rpc.test', relays: [], centralWrite: false, wss: {} };
const entryOf = (a) => {
  const n = a === ONE ? '3' : a === TWO ? '4' : '5';
  return { address: a, alias: hex(`${n}a`), nostr: hex(`${n}b`), link: { message: `link ${a}`, signature: `0x${'ab'.repeat(65)}` } };
};

let dir, on, kv, list, asked, wake, platform, keys, databases, app, held, twice, relays;

// The wallet stamps an account's entry at each yes (`created`). An account a test only lists in `on` is stamped as its
// entry is first read, the later in the list the earlier.
let made, clock;
const stamp = () => {
  for (const a of [...on].reverse()) if (!made.has(a)) made.set(a, ++clock);
};
/** A yes in the wallet: Satori is on for `a`, turned on last. */
const turnOn = (a) => {
  stamp();
  made.set(a, ++clock);
  on = [a, ...on.filter((x) => x !== a)];
};

/** A phone: the files stay from one app to the next, as they stay over a restart. */
const make = (more) => createApp({ db: databases, keys, platform, ...more, defaults: { ...DEFAULTS, relays }, store: {
  appGet: async (k) => structuredClone(kv.get(k)), // as the phone's store: a copy written, a copy read
  appPut: async (k, v) => void kv.set(k, structuredClone(v)),
  readWallets: async () => list,
  writeWallets: async (next) => void (list = next),
} });
const until = (check) => vi.waitFor(check, { timeout: 4000, interval: 10 });
const file = (path) => join(dir, path.replace('opfs://', ''));
const restart = async () => {
  await app.stop();
  app = make();
  await app.start();
};
const card = (a) => state.wallets.wallets.find((w) => w.address === a);
const switchTo = async (a) => {
  await app.actions.switchWallet(card(a).id);
  await restart();
};
const inUse = () => list.wallets.find((w) => w.id === list.active).address;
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
  made = new Map();
  clock = 0;
  kv = new Map();
  list = null;
  asked = [];
  signers.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    asked.push(String(url?.url ?? url));
    throw new TypeError('no network in this test');
  }));
  for (const level of ['info', 'warn', 'error']) vi.spyOn(console, level).mockImplementation(() => {});
  platform = { copy: vi.fn(async () => {}), share: vi.fn(async () => {}), reload: vi.fn(), onWake: (fn) => { wake = fn; return () => {}; },
    nextStart: vi.fn(async () => {}), version: 'android-1+abc' };
  keys = {
    accounts: async () => on.map((a) => ({ address: a, name: a === ONE ? 'Savings' : '' })),
    read: async (a) => {
      stamp();
      return on.includes(a) ? { ...entryOf(a), created: made.get(a) } : null;
    },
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
    // the database is a file in the app's own folder, never a cache: Settings says it is kept
    expect(state.storage).toEqual({ persisted: true, usage: null, quota: null });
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

  it('opens on the account Satori was just turned on for, the newest of several', async () => {
    await app.start();
    await app.stop();
    turnOn(TWO);
    turnOn(THREE);
    app = make();
    await app.start();
    expect(state.wallet).toBe(THREE);
    expect(state.wallets.wallets.map((w) => w.address)).toEqual([ONE, TWO, THREE]);
    expect(card(THREE).active).toBe(true);
  });

  it('opens on an account turned off and on again, whether or not the off was ever seen', async () => {
    on = [TWO, ONE];
    await app.start();
    on = [ONE]; // TWO turned off, its entry and file kept
    await restart();
    expect(state.wallet).toBe(ONE);
    turnOn(TWO);
    await restart();
    expect(state.wallet).toBe(TWO);
    await switchTo(ONE);
    turnOn(TWO); // off and on again with no look between: TWO was the newest, and is
    await restart();
    expect(state.wallet).toBe(TWO);
  });

  it('keeps a switch made by hand until another account is turned on', async () => {
    on = [TWO, ONE];
    await app.start();
    await switchTo(ONE);
    platform.reload.mockClear();
    state.wallets = { active: 0, wallets: [] };
    wake();
    await until(() => expect(state.wallets.wallets).toHaveLength(2)); // the look is through
    expect(platform.reload).not.toHaveBeenCalled();
    await restart();
    expect(state.wallet).toBe(ONE);
    turnOn(THREE);
    await restart();
    expect(state.wallet).toBe(THREE);
  });

  it('starts again on an account turned on while the section is open, its saved Home dropped', async () => {
    dropSnapshot();
    await app.start();
    await until(() => expect(readSnapshot()).toBeTruthy());
    turnOn(TWO);
    wake(); // back from the wallet's question
    await until(() => expect(platform.reload).toHaveBeenCalled());
    expect(readSnapshot()).toBeNull();
    await restart();
    expect(state.wallet).toBe(TWO);
  });

  it('switches account: the other is the one in use and the section starts again', async () => {
    on = [TWO, ONE];
    await app.start();
    await app.actions.switchWallet(card(ONE).id);
    expect(state.walletsError).toBe('');
    expect(platform.reload).toHaveBeenCalled();
    await app.stop();
    app = make();
    await app.start();
    expect(state.wallet).toBe(ONE);
  });

  let ms = 0; // ever later, from one case to the next, as a real clock is
  it.each([
    ['another account is switched to', [TWO, ONE], () => app.actions.switchWallet(state.wallets.wallets.find((w) => w.address === ONE).id)],
    ['Satori is turned on for another account', [ONE], () => { turnOn(TWO); wake(); }],
  ])('starts again when %s only once the streams being signed are out, as a reload drops the rest', async (_, accounts, act) => {
    on = accounts;
    const { relay } = service();
    vi.spyOn(performance, 'now').mockImplementation(() => (ms += 1000)); // so that every signature takes a turn first
    const out = () => relay.published.filter((e) => e.tags.some((t) => t[0] === 'd' && t[1] === 'bitcoin_pred')).map((e) => e.kind).sort();
    let atReload;
    platform.reload.mockImplementation(() => { atReload = out(); }); // on the phone it ends the engine
    // the announcements' times are read as the first one is about to be signed: turns are held from there
    let signing = false;
    let waiting = false;
    let release;
    const turn = new Promise((r) => { release = r; });
    vi.stubGlobal('scheduler', { yield: () => { waiting ||= signing; return signing ? turn : Promise.resolve(); } });
    const open = databases.open;
    databases.open = async (path) => {
      const db = await open(path);
      return { ...db, get: (key) => { signing ||= key === 'nostr_announced'; return db.get(key); } };
    };
    try {
      await app.start();
      await until(() => expect(waiting).toBe(true)); // in the middle of signing
      const acted = act();
      await new Promise((r) => setTimeout(r, 100));
      release();
      await acted;
      await until(() => expect(platform.reload).toHaveBeenCalled());
    } finally {
      release();
    }
    expect(atReload).toEqual([34600, 34601]);
  });

  it("opens each account's own file after the stored list is lost and built again in another order", async () => {
    const own = (a) => ({ wallet: a, alias: evmAddress(publicKey(Uint8Array.from(Buffer.from(entryOf(a).alias, 'hex')))) });
    on = [TWO, ONE]; // ONE turned on first
    await app.start();
    await switchTo(ONE); // both files now hold their account's record
    on = [ONE, TWO]; // ONE off and on again: the vault now says it is the later one
    list = null;
    await restart();
    for (const a of [ONE, TWO]) {
      await switchTo(a);
      expect(state).toMatchObject({ screen: 'home', ...own(a) });
    }
    expect(list.wallets.map((w) => w.file).sort()).toEqual([ONE, TWO].map((a) => `satori-${a.toLowerCase()}.db`).sort());
  });

  it('starts again when Satori is turned off for the account in use', async () => {
    on = [TWO, ONE];
    await app.start();
    on = [ONE];
    wake();
    await until(() => expect(platform.reload).toHaveBeenCalled());
  });

  it("drops the saved Home when the account in use goes, so that it is never shown under another", async () => {
    let painted; // the saved Home a start paints, as it opens its account's database
    const open = databases.open;
    databases.open = async (path, o) => {
      painted = state.cached;
      return open(path, o);
    };
    dropSnapshot();
    on = [TWO, ONE];
    await app.start();
    await until(() => expect(readSnapshot()).toBeTruthy());
    await restart();
    expect(painted).toBeTruthy(); // the same account: painted at once

    on = [ONE]; // turned off with the section open
    wake();
    await until(() => expect(platform.reload).toHaveBeenCalled());
    expect(readSnapshot()).toBeNull();

    await restart();
    await until(() => expect(readSnapshot()).toBeTruthy());
    await app.stop();
    on = [TWO]; // turned off with the app closed
    app = make();
    await app.start();
    expect(state.wallet).toBe(TWO);
    expect(painted).toBeNull();
  });

  it('starts again when Satori was turned off and on again between two looks, so that the new link is read', async () => {
    await app.start();
    on = [ONE, TWO]; // a look that finds the account in use as it was
    wake();
    await until(() => expect(state.wallets.wallets).toHaveLength(2));
    expect(platform.reload).not.toHaveBeenCalled();
    const read = keys.read;
    keys.read = async (a) => ({ ...(await read(a)), link: { message: `link ${a} anew`, signature: `0x${'cd'.repeat(65)}` } });
    wake();
    await until(() => expect(platform.reload).toHaveBeenCalled());
  });

  it('sends the Satori Service the link signed anew, once Satori was turned off and on again', async () => {
    const registered = []; // the headers of each register; the Satori Service answers that and nothing else
    vi.stubGlobal('fetch', vi.fn(async (url, { headers } = {}) => {
      const path = new URL(String(url)).pathname;
      if (path === '/api/v1/peer/register') registered.push(headers);
      else if (path !== '/api/v1/auth/challenge') throw new TypeError('no network in this test');
      return new Response(JSON.stringify({ challenge: 'c' }));
    }));
    const sent = (h) => [Buffer.from(h['wallet-link'], 'base64').toString(), h['wallet-signature']];
    await app.start();
    await until(() => expect(registered).toHaveLength(1));
    expect(sent(registered[0])).toEqual([`link ${ONE}`, entryOf(ONE).link.signature]);
    const anew = { message: `link ${ONE} anew`, signature: `0x${'cd'.repeat(65)}` };
    keys.read = async (a) => ({ ...entryOf(a), link: anew }); // what the wallet's switch leaves in its vault
    wake();
    await until(() => expect(platform.reload).toHaveBeenCalled());
    await app.stop();
    app = make(); // the start the reload makes
    await app.start();
    await until(() => expect(registered).toHaveLength(2));
    expect(sent(registered[1])).toEqual([anew.message, anew.signature]);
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

  it('opens a database that would not open, at the next try', async () => {
    const open = databases.open;
    databases.open = async () => {
      throw Object.assign(new Error('unable to open database file'), { dbFile: true });
    };
    await app.start();
    expect(state.screen).toBe('damaged');
    databases.open = open;
    await app.start(); // the screen's "Try again"
    expect(state).toMatchObject({ screen: 'home', wallet: ONE, setAside: null });
  });

  it('opens an account once, however many look for it at once', async () => {
    on = [];
    await app.start();
    on = [ONE];
    wake(); // back in the app: the wake and the heartbeat that was due come together
    wake();
    await until(() => expect(state.screen).toBe('home'));
    await until(() => expect(state.central.registration).toBeTruthy());
    expect(twice).toEqual([]);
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
    const file = `satori-${ONE.toLowerCase()}`;
    expect(state).toMatchObject({ screen: 'home', setAside: `${file}.db`, wallet: ONE });
    expect(list.wallets[0].file).toMatch(new RegExp(`^${file}-\\d+\\.db$`)); // the fresh one: the address and the time
  });
});

describe('what a person does', () => {
  beforeEach(async () => {
    await app.start();
  });

  it('says why a request to a keyed Base RPC failed, without the key or the address it was sent to', async () => {
    await app.actions.saveBase({ rpc: 'https://base.test/v2/MADEUPKEY123', maxFee: '' });
    await app.actions.walletAction('card', 'baseClaim');
    expect(asked).toContain('https://base.test/v2/MADEUPKEY123'); // the request that failed was to it
    expect(state.baseError).not.toMatch(/MADEUPKEY|base\.test|\/v2\//);
    expect(state.baseError).toBe('HTTP request failed.');
  });

  it('goes where it is told', () => {
    app.actions.go('models');
    expect(state.tab).toBe('models');
    app.actions.openModel('central:abc');
    expect(state.modelOpen).toBe('central:abc');
    app.actions.closeModel();
    expect(state.modelOpen).toBe('');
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
 * the n-th poll waits until released, → { asked, release }. `sockets`: the relay connections made. The relay holds
 * `stored`, opens a connection `opens` ms after it is made, answers a REQ with what it asks of them `slow` ms later,
 * and keeps what is `published`. `asked`: the filters of every REQ.
 */
function service() {
  const sockets = [];
  const registered = [];
  const submitted = [];
  const phoned = [];
  const holds = new Map();
  const relay = { stored: [], published: [], asked: [], opens: 0, slow: 0 };
  const route = { phone: 200 }; // POST /peer/phone's answer
  let polls = 0;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal('fetch', vi.fn(async (url, { body, headers } = {}) => {
    const path = new URL(String(url)).pathname;
    if (path === '/api/v1/peer/phone') {
      phoned.push({ authorization: headers.authorization, body: JSON.parse(body) });
      return json({}, route.phone);
    }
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
      submitted.push(n);
      return json({ total_submitted: n, successful: n });
    }
    return json({ detail: 'Not Found' }, 404);
  }));
  const asks = (f, e) => f.kinds?.includes(e.kind) && (!f.authors || f.authors.includes(e.pubkey))
    && (!f['#d'] || f['#d'].includes(e.tags.find((t) => t[0] === 'd')?.[1])) && !f['#p'];
  vi.stubGlobal('WebSocket', class {
    constructor() {
      this.readyState = 0;
      sockets.push(this);
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.();
      }, relay.opens);
    }
    send(text) {
      const [type, a, ...filters] = JSON.parse(text);
      const say = (m) => { if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(m) }); };
      if (type === 'EVENT') {
        relay.published.push(a);
        queueMicrotask(() => say(['OK', a.id, true, '']));
      }
      if (type === 'REQ') {
        relay.asked.push(...filters);
        setTimeout(() => {
          for (const e of relay.stored) if (filters.some((f) => asks(f, e))) say(['EVENT', a, e]);
          say(['EOSE', a]);
        }, relay.slow);
      }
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
  return { phoned, route, sockets, registered, submitted, relay, hold, open: () => sockets.filter((x) => x.readyState !== 3) };
}

/** The intervals and the long timers that are set and not ended. */
function timers() {
  const left = new Set();
  const { setInterval: every, clearInterval: end, setTimeout: once, clearTimeout: drop } = globalThis;
  const kept = (t) => {
    left.add(t);
    return t;
  };
  vi.stubGlobal('setInterval', (fn, ms) => kept(every(fn, ms)));
  vi.stubGlobal('setTimeout', (fn, ms, ...args) => {
    if (!(ms >= 30_000)) return once(fn, ms, ...args);
    return kept(once(fn, ms, ...args));
  });
  vi.stubGlobal('clearInterval', (t) => {
    left.delete(t);
    end(t);
  });
  vi.stubGlobal('clearTimeout', (t) => {
    left.delete(t);
    drop(t);
  });
  return left;
}

/** The account at ONE follows `weather`, of another's, and the relay holds its latest observation. → { uuid, predicted } */
async function follows(relay) {
  const secret = hex('55');
  const provider = nostrPubkey(secret);
  const uuid = relayUuid(provider, 'weather');
  const at = Math.floor(Date.now() / 1000) - 60;
  const { created } = await keys.read(on[0]); // the list as the section leaves it, having read what is on
  list = { v: 1, active: 1, turnedOn: created, wallets: [{ id: 1, file: FIRST_FILE, address: ONE }] };
  const db = await databases.open(`opfs://${FIRST_FILE}`);
  await db.subscribeRelay({ uuid, stream_name: 'weather', provider_pubkey: provider, name: 'weather', cadence_seconds: 3600, now: at, predict: true });
  await db.close();
  relay.stored.push(signEvent(observationEvent({ stream: 'weather', value: '21', seq: 1, timestamp: at }), secret));
  const predicted = async () => {
    const own = await databases.open(`opfs://${FIRST_FILE}`);
    try {
      return await own.relayPredictions(uuid);
    } finally {
      await own.close();
    }
  };
  return { uuid, predicted };
}

describe('a fresh link, signed in the wallet', () => {
  it('registers with it, stays on the page and does not start again, however the look at the entry falls', async () => {
    let linked; // the link the wallet keeps in the entry, once signed
    const read = keys.read;
    keys.read = async (a) => {
      const entry = await read(a);
      return entry && linked ? { ...entry, link: linked } : entry;
    };
    const sent = []; // the link's signature in each register
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (String(url).endsWith('/api/v1/auth/challenge')) return new Response(JSON.stringify({ challenge: 'c' }));
      if (String(url).endsWith('/api/v1/peer/register')) {
        sent.push(init.headers['wallet-signature']);
        return new Response('{}');
      }
      throw new TypeError('no network in this test');
    }));
    const signature = `0x${'cd'.repeat(65)}`;
    const provider = (address) => ({
      async request({ method, params }) {
        if (method === 'eth_requestAccounts') return [address];
        expect(method).toBe('personal_sign');
        linked = { message: Buffer.from(params[0].slice(2), 'hex').toString(), signature };
        wake(); // the section is shown again as the Sign screen goes, before the answer is taken in
        await new Promise((r) => setTimeout(r, 200));
        return signature;
      },
    });
    await app.stop();
    app = make({ provider });
    await app.start();
    state.tab = 'contract';
    await app.actions.baseRelink();
    wake();
    await new Promise((r) => setTimeout(r, 200));
    expect(state).toMatchObject({ baseError: '', baseResult: 'Linked: the Satori Service pays this wallet.', tab: 'contract' });
    expect(linked.message).toMatch(new RegExp(`^Satori: link this alias to my wallet\\nalias: ${state.alias}\\nwallet: ${ONE}\\nissued: \\d+$`));
    expect(sent.at(-1)).toBe(signature);
    expect(platform.reload).not.toHaveBeenCalled();
  });

  /** A wallet that answers a request for a signature with `answer`. */
  const signing = (answer) => (address) => ({
    async request({ method }) {
      return method === 'eth_requestAccounts' ? [address] : answer();
    },
  });

  it('says that the Satori Service did not take it, and why', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (String(url).endsWith('/api/v1/auth/challenge')) return new Response(JSON.stringify({ challenge: 'c' }));
      if (String(url).endsWith('/api/v1/peer/register')) {
        return new Response(JSON.stringify({ wallet_address: null, wallet_link_error: 'not signed by it' }));
      }
      throw new TypeError('no network in this test');
    }));
    await app.stop();
    app = make({ provider: signing(() => `0x${'cd'.repeat(65)}`) });
    await app.start();
    await app.actions.baseRelink();
    expect(state.baseError).toBe('The Satori Service did not take the link: not signed by it.');
  });

  it('refused in the wallet, leaves a link changed meanwhile to be noticed', async () => {
    await app.stop();
    app = make({ provider: signing(() => { throw Object.assign(new Error('No.'), { code: 4001 }); }) });
    await app.start();
    await app.actions.baseRelink();
    expect(state.baseError).toBe(DECLINED);
    // Satori off and on again in the wallet: the entry has a new link, which only a start reads
    const read = keys.read;
    keys.read = async (a) => {
      const entry = await read(a);
      return entry && { ...entry, link: { ...entry.link, signature: `0x${'ee'.repeat(65)}` } };
    };
    wake();
    await until(() => expect(platform.reload).toHaveBeenCalled());
  });
});

describe('the day\'s run', () => {
  const run = () => app.runDaily();
  const due = () => kv.set('daily', { on: true, minute: 0 });
  const told = (r) => r.wallets.map((w) => [w.address, !!w.done, w.offchain?.state]);
  beforeEach(() => {
    on = [TWO, ONE];
    due();
  });

  // The Service rings a phone whose run has not come: told as the run answers, under the alias that predicts.
  it('tells the Service of this phone before the day\u2019s job ends, signed in as its predictions are', async () => {
    const { phoned } = service();
    const handed = [];
    platform.ring = {
      phone: vi.fn(async (answered) => JSON.stringify({ fid: 'this-phone', tz: 'Europe/Paris', starts: [{ set: 1, answered }] })),
      told: vi.fn(async (text) => void handed.push(text)),
    };
    app = make();
    await run();
    expect(platform.ring.phone).toHaveBeenLastCalledWith(true);
    const { minute, next } = await app.dailyStatus();
    expect(phoned.at(-1)).toEqual({ authorization: 'Bearer t',
      body: { fid: 'this-phone', tz: 'Europe/Paris', minute, next, starts: [{ set: 1, answered: true }] } });
    expect(handed).toHaveLength(1);
  }, 30_000);

  // Android ends the run, and closes what ran it, at the job's answer: the telling is over by then.
  it('answers only once the Service has been told and the times taken', async () => {
    service();
    let taken;
    platform.ring = { phone: vi.fn(async () => JSON.stringify({ fid: 'this-phone', tz: 'Europe/Paris', starts: [] })),
      told: vi.fn(() => new Promise((r) => { taken = r; })) };
    app = make();
    let answered = false;
    const going = run().then(() => { answered = true; });
    await until(() => expect(taken).toBeDefined());
    await new Promise((r) => setTimeout(r, 500)); // all else the job does is over by now
    expect(answered).toBe(false);
    taken();
    await going;
  }, 30_000);

  // With the app open no job tells it: the run switched off there would still be rung for.
  it('tells the Service from the open app too, as the run is switched off', async () => {
    const { phoned } = service();
    platform.ring = { phone: vi.fn(async () => JSON.stringify({ fid: 'this-phone', tz: 'Europe/Paris', starts: [] })), told: vi.fn(async () => {}) };
    app = make();
    kv.set('daily', { on: true, minute: 0, day: '2999-01-01' });
    await app.start();
    await until(() => expect(phoned.at(-1)?.body.minute).toBe(0));
    await app.actions.setDaily(false);
    await until(() => expect(phoned.at(-1).body.minute).toBe(null));
  }, 30_000);

  // A route that is down, or not yet on the Service, must not be asked by every phone at each heartbeat.
  it('a report the Service did not take goes again when something happens, not at each heartbeat', async () => {
    const intervals = vi.spyOn(globalThis, 'setInterval');
    const { phoned, route, submitted } = service();
    route.phone = 404;
    platform.ring = { phone: vi.fn(async () => JSON.stringify({ fid: 'this-phone', tz: 'Europe/Paris', starts: [] })), told: vi.fn(async () => {}) };
    app = make();
    kv.set('daily', { on: true, minute: 0, day: '2999-01-01' });
    await run(); // the day's job, the app closed
    expect(phoned).toHaveLength(1);
    await app.start(); // opened
    await until(() => expect(phoned).toHaveLength(2));
    await until(() => expect(submitted).toHaveLength(1));
    const beat = intervals.mock.calls.find(([, ms]) => ms === 30_000)[0];
    for (let i = 0; i < 2; i++) {
      const reads = platform.nextStart.mock.calls.length;
      beat();
      await until(() => expect(platform.nextStart.mock.calls.length).toBeGreaterThan(reads));
      await new Promise((r) => setTimeout(r, 300)); // a sign-in and a send would be over by now
    }
    expect(phoned).toHaveLength(2);
    wake(); // brought back
    await until(() => expect(phoned).toHaveLength(3));
    await run(); // the day's job
    expect(phoned).toHaveLength(4);
    await app.actions.setDaily(false); // what it would say changed
    await until(() => expect(phoned).toHaveLength(5));
  }, 30_000);

  it('with predictions to the Service paused, tells it to ring this phone no more', async () => {
    const { phoned } = service();
    platform.ring = { phone: vi.fn(async () => JSON.stringify({ fid: 'this-phone', tz: 'Europe/Paris', starts: [] })), told: vi.fn(async () => {}) };
    app = make();
    await app.start();
    await until(() => expect(state.screen).toBe('home'));
    await app.actions.setServicePaused(true);
    await run();
    expect(phoned.at(-1).body.minute).toBe(null);
  }, 30_000);

  // The Service rings no phone while the `next` it last told is ahead: a job with nothing due has to tell it too.
  it('tells the Service the next start from a day\u2019s job with nothing due', async () => {
    const { phoned } = service();
    platform.ring = { phone: vi.fn(async () => JSON.stringify({ fid: 'this-phone', tz: 'Europe/Paris', starts: [] })), told: vi.fn(async () => {}) };
    app = make();
    kv.set('daily', { on: true, minute: 0, day: '2999-01-01' });
    expect((await run()).ran).toBe(false);
    const { next } = await app.dailyStatus();
    expect(next).toBeGreaterThan(Date.now() / 1000);
    expect(phoned.map((p) => p.body.next)).toEqual([next]);
  }, 30_000);

  // Without it Android shows nothing for a ring from outside, and Google lowers an app's pushes that show nothing.
  it('asks to notify where the section is on a screen and a run is booked, never from the day\u2019s job', async () => {
    service();
    platform.askNotices = vi.fn(async () => {});
    await run();
    expect(platform.askNotices).not.toHaveBeenCalled();
    await app.start();
    await until(() => expect(platform.askNotices).toHaveBeenCalled());
  }, 30_000);

  it('asks nothing of the person with the run off', async () => {
    service();
    kv.set('daily', { on: false, minute: 0 });
    platform.askNotices = vi.fn(async () => {});
    await app.start();
    await until(() => expect(platform.nextStart).toHaveBeenLastCalledWith(null, 0));
    expect(platform.askNotices).not.toHaveBeenCalled();
  }, 30_000);

  // There is no alias to sign in by: the Service rings no phone it has not heard from in 7 days.
  it('with the last account turned off or removed, has nothing to sign in by and tells the Service no more', async () => {
    const { phoned } = service();
    platform.ring = { phone: vi.fn(async () => JSON.stringify({ fid: 'this-phone', tz: 'Europe/Paris', starts: [] })), told: vi.fn(async () => {}) };
    app = make();
    await run();
    expect(phoned.at(-1).body.minute).toBe(0);
    on = [];
    await run();
    expect(platform.nextStart).toHaveBeenLastCalledWith(null, 0);
    expect(phoned).toHaveLength(1);
  }, 30_000);

  it('opens on the account turned on since the last look, the app closed', async () => {
    on = [ONE];
    await app.start();
    await app.stop();
    app = make();
    turnOn(TWO);
    await run();
    expect(inUse()).toBe(TWO);
    await app.start();
    expect(state.wallet).toBe(TWO);
  }, 30_000);

  /** The section up on ONE with nothing due; then TWO is turned on and the job runs, before the screen looks again. */
  const jobSeesFirst = async () => {
    kv.set('daily', { on: true, minute: 0, day: '2999-01-01' }); // nothing due as the section opens
    on = [ONE];
    await app.start();
    turnOn(TWO);
    due();
    await run();
    expect([inUse(), state.wallet]).toEqual([TWO, ONE]);
  };

  it('a screen up on the other account follows at its next look, when the job read the new one first', async () => {
    await jobSeesFirst();
    expect(platform.reload).not.toHaveBeenCalled();
    wake();
    await until(() => expect(platform.reload).toHaveBeenCalled());
  }, 30_000);

  it('keeps a switch made by hand after the job read a new account, before the screen looked', async () => {
    await jobSeesFirst();
    await switchTo(ONE); // the card still shows ONE alone
    expect(state.wallet).toBe(ONE);
  }, 30_000);

  it('runs every account Satori is on for, one never opened too', async () => {
    const r = await run();
    expect(r.ran).toBe(true);
    expect(r.wallets.map((w) => [w.address, w.done])).toEqual([[ONE, true], [TWO, true]]);
    const other = list.wallets.find((w) => w.address === ONE);
    const stored = await recordIn(`opfs://${other.file}`);
    expect(stored.wallet.address).toBe(ONE);
    expect(stored).not.toHaveProperty('alias'); // the keys stay in the wallet's vault
  }, 30_000);

  it('predicts the latest of a stream the account in use follows, and stops all it started', async () => {
    const left = timers();
    const { relay, open } = service();
    on = [ONE];
    const stream = await follows(relay);
    relay.slow = 1500; // the relay answers after the run's own work is over
    platform.onWake = vi.fn(() => () => {});
    await run();
    expect(await stream.predicted()).toHaveLength(1);
    expect(relay.published.filter((e) => e.kind === 34601 && e.tags[0][1] === 'weather_pred')).toHaveLength(1);
    expect(open()).toEqual([]);
    expect(held).toEqual([]);
    expect([...left]).toEqual([]);
    expect(platform.onWake).not.toHaveBeenCalled(); // no screen's parts
    expect(state).toMatchObject({ screen: 'loading', cached: null }); // a screen opening next takes nothing for running
  }, 30_000);

  it('sends its prediction before it stops, when what the account follows cannot be read', async () => {
    const { relay, submitted, sockets } = service();
    on = [ONE];
    relay.opens = 12_000; // after the last look for what is followed has given up (10 s), within the send's wait (15 s)
    const sent = () => relay.published.some((e) => e.tags[0]?.[1] === 'bitcoin_pred');
    // That look fails to read, whenever it comes: with no relay open, or once the prediction is out
    const fails = () => submitted.length > 0 && (sent() || !sockets.some((x) => x.readyState === 1));
    const { open } = databases;
    databases.open = async (path) => {
      const db = await open(path);
      return { ...db, relayStreams: (q) => {
        if (fails()) throw new Error('disk I/O error');
        return db.relayStreams(q);
      } };
    };
    await run();
    expect(console.warn).toHaveBeenCalledWith('[satori] daily run: what the account follows', expect.any(Error));
    expect(sent()).toBe(true);
  }, 30_000);

  it('sends its prediction before it stops, when the run itself fails', async () => {
    const { relay, submitted } = service();
    on = [ONE];
    relay.opens = 1500; // the prediction is made, its send still waiting for the relay
    const { accounts } = keys;
    keys.accounts = async () => {
      if (submitted.length) throw new Error('the key store is locked');
      return accounts();
    };
    await expect(run()).rejects.toThrow('the key store is locked');
    expect(relay.published.map((e) => e.tags[0]?.[1])).toContain('bitcoin_pred');
  }, 30_000);

  // The scan for prediction streams reads the whole network, for the pages a screen shows. Each event of it is a
  // signature to check: on a phone that is many minutes, and the run's answer would wait behind it.
  it('reads no catalog of prediction streams with the app closed; a screen that opens after does', async () => {
    const { relay } = service();
    const catalog = () => relay.asked.filter((f) => f.limit); // only the scan reads in pages
    on = [ONE];
    await run();
    expect(relay.asked.length).toBeGreaterThan(0);
    expect(catalog()).toEqual([]);
    await app.start();
    await until(() => expect(catalog().length).toBeGreaterThan(0));
  }, 30_000);

  // The job's section passed the scan over as its relay opened: a screen that comes while it is still up would otherwise
  // wait for the hourly pass, with its pages empty.
  it('reads the catalog as soon as a screen opens on a section the day\'s job still has up', async () => {
    const { relay, hold } = service();
    const catalog = () => relay.asked.filter((f) => f.limit);
    on = [ONE];
    const first = hold(1);
    const ran = run();
    await first.asked();
    await until(() => expect(relay.asked.length).toBeGreaterThan(0)); // its relay is open
    expect(catalog()).toEqual([]);
    await app.start();
    await until(() => expect(catalog().length).toBeGreaterThan(0));
    first.release();
    await ran;
  }, 30_000);

  it('predicts it when nothing else is due, and again only once there is a new one', async () => {
    const { relay, open } = service();
    on = [ONE];
    const stream = await follows(relay);
    kv.set('daily', { on: true, minute: 0, day: '2999-01-01' });
    relay.slow = 500;
    expect((await run()).ran).toBe(false);
    expect(await stream.predicted()).toHaveLength(1);
    await run();
    expect(await stream.predicted()).toHaveLength(1);
    expect(open()).toEqual([]);
    expect(held).toEqual([]);
  }, 30_000);

  it('leaves a section a screen had open running', async () => {
    const left = timers();
    const { registered, open } = service();
    await app.start();
    const r = await run();
    expect(told(r)).toEqual([[ONE, true, 'sent'], [TWO, true, 'sent']]);
    expect(registered).toHaveLength(2); // the account in use registered once, by the section
    expect(state.screen).toBe('home');
    expect(held).toHaveLength(1);
    expect(open().length).toBeGreaterThan(0);
    expect(left.size).toBeGreaterThan(0);
    await app.actions.setServicePaused(true);
    expect(state.central.paused).toBe(true);
    expect(twice).toEqual([]);
  }, 30_000);

  /** What a screen needs of the section: up, on the account in use, its own parts there and its actions working. */
  const works = async (open) => {
    expect(state).toMatchObject({ screen: 'home', wallet: TWO });
    expect(held).toHaveLength(1);
    expect(twice).toEqual([]);
    expect(platform.onWake).toHaveBeenCalledTimes(1);
    await until(() => expect(open().length).toBeGreaterThan(0));
    await until(() => expect(state.health).toBeTruthy());
    await app.actions.setServicePaused(true);
    expect(state.central.paused).toBe(true);
  };

  it('keeps the section of a screen that opens while it runs', async () => {
    const { hold, open } = service();
    platform.onWake = vi.fn(() => () => {});
    state.health = null;
    const first = hold(1);
    const ran = run();
    await first.asked();
    const opening = app.start();
    first.release();
    await opening;
    expect(told(await ran)).toEqual([[ONE, true, 'sent'], [TWO, true, 'sent']]);
    await works(open);
  }, 30_000);

  it('gives a screen that opens while it is stopping a section that works', async () => {
    const { open } = service();
    platform.onWake = vi.fn(() => () => {});
    state.health = null;
    on = [TWO];
    let stopping = false;
    let release;
    const slow = new Promise((r) => { release = r; });
    const plain = databases.open;
    databases.open = async (path, o) => {
      const db = await plain(path, o);
      if (!o?.onStep || stopping) return db;
      return { ...db, close: async () => { // the section's own database: its close is the stop's last step
        stopping = true;
        await slow;
        await db.close();
      } };
    };
    const ran = run();
    await until(() => expect(stopping).toBe(true));
    const opening = app.start();
    release();
    await ran;
    await opening;
    await works(open);
  }, 30_000);

  it('gives a screen that opens after it a section that works', async () => {
    const { open } = service();
    platform.onWake = vi.fn(() => () => {});
    await run();
    state.health = null;
    await app.start();
    await works(open);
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

  it('goes on after the app was killed part way, what was sent not made again', async () => {
    const { submitted, hold } = service();
    const second = hold(2); // never answered: the process ends here
    void run();
    await second.asked();
    await until(() => expect(submitted).toHaveLength(1));
    held = [];
    app = make(); // a new process on the same files
    const r = await run();
    expect(told(r)).toEqual([[ONE, true, 'sent'], [TWO, true, 'sent']]);
    expect(submitted).toHaveLength(2);
  }, 30_000);

  it('offline, answers that both are left, to try again in two minutes, with nothing open', async () => {
    const r = await run();
    expect(told(r)).toEqual([[ONE, true, 'not'], [TWO, true, 'not']]);
    expect(r.left).toBe(2);
    expect((await app.dailyStatus()).next - Date.now() / 1000).toBeLessThanOrEqual(121);
    expect(held).toEqual([]);
  }, 30_000);

  it('predicts nothing for an account turned off since the section was last looked at', async () => {
    const { relay } = service();
    on = [TWO, ONE];
    const stream = await follows(relay); // ONE's, and in use
    await app.start();
    await until(async () => expect(await stream.predicted()).toHaveLength(1));
    const sent = () => relay.published.filter((e) => e.kind === 34601).length;
    await until(() => expect(sent()).toBeGreaterThan(0));
    const before = sent();
    on = [TWO]; // ONE turned off, and the app left before the heartbeat came
    relay.stored.push(signEvent(observationEvent({ stream: 'weather', value: '22', seq: 2, timestamp: Math.floor(Date.now() / 1000) - 30 }),
      hex('55')));
    kv.set('daily', { on: true, minute: 0, day: '2999-01-01' }); // nothing due: what the job does beside the run
    await run();
    expect(sent()).toBe(before);
    expect(state.wallet).toBe(TWO);
    expect(held).toEqual([`opfs://satori-${TWO.toLowerCase()}.db`]);
    expect(platform.reload).not.toHaveBeenCalled();
  }, 30_000);

  it('lets go of the file the run holds, when that account becomes the one in use', async () => {
    const { hold, submitted } = service();
    kv.set('daily', { on: true, minute: 0, day: '2999-01-01' }); // nothing due as the section opens
    await app.start(); // TWO in use
    await until(() => expect(submitted).toHaveLength(1));
    const theirs = hold(2); // ONE's poll, in the run below
    due();
    wake(); // the heartbeat's run, ONE's file held for it
    await theirs.asked();
    on = [ONE]; // TWO turned off, and the app left
    const ran = run();
    // the section's end may first wait out a send its stop cut (nostr/relay.js TIMEOUT_MS)
    await vi.waitFor(() => expect(state).toMatchObject({ screen: 'home', wallet: ONE }), { timeout: 15_000 });
    theirs.release();
    await ran;
    expect(twice).toEqual([]);
  }, 30_000);

  it('opens an account once when it was just turned on and the heartbeat comes during the job', async () => {
    const { hold } = service();
    on = [];
    await app.start();
    await until(() => expect(kv.get('daily').day).toBeTruthy()); // the start's own run, of no account, is over
    due(); // the next day's time has come
    on = [ONE]; // turned on, and the app left before the heartbeat came
    const first = hold(1);
    const ran = run();
    await first.asked();
    wake(); // the heartbeat that was due, as the run goes
    await until(() => expect(state.screen).toBe('home'));
    first.release();
    await ran;
    expect(twice).toEqual([]);
  }, 30_000);

  it('lets go of an account being given its keys record, when it becomes the one in use', async () => {
    kv.set('daily', { on: true, minute: 0, day: '2999-01-01' }); // nothing due as the section opens
    await app.start(); // TWO in use, ONE never opened
    const { read } = keys;
    let release;
    const asked = vi.fn();
    keys.read = async (a) => {
      if (a === ONE && !release) {
        asked();
        await new Promise((r) => { release = r; });
      }
      return read(a);
    };
    due();
    wake(); // the heartbeat's run: ONE's file opened, its entry asked of the vault
    await until(() => expect(asked).toHaveBeenCalled());
    on = [ONE]; // TWO turned off, and the app left
    const ran = run();
    await vi.waitFor(() => expect(state).toMatchObject({ screen: 'home', wallet: ONE }), { timeout: 15_000 });
    release();
    await ran;
    expect(twice).toEqual([]);
  }, 30_000);

  it('forgets the failure of a database set aside once the fresh one has run', async () => {
    service();
    on = [ONE];
    const open = databases.open;
    databases.open = async (path, o) => {
      if (!/-\d+\.db$/.test(path)) throw Object.assign(new Error('file is not a database'), { dbFile: true });
      return open(path, o);
    };
    await app.start();
    await until(async () => expect((await app.dailyStatus()).last?.left).toBe(1)); // the start's own run of it
    await app.actions.setAside();
    kv.set('daily', { ...kv.get('daily'), retryAt: 0 }); // its wait is over
    await run();
    const [row] = (await app.dailyStatus()).last.wallets; // what Settings' row says
    expect(row).toMatchObject({ address: ONE, done: true, offchain: { state: 'sent' } });
    expect(row).not.toHaveProperty('why');
  }, 30_000);

  /** A phone: each read of the database takes its time, in order, the close behind them. */
  const slowPhone = () => {
    const { open } = databases;
    databases.open = async (path, o) => {
      const db = await open(path, o);
      return Object.fromEntries(Object.entries(db).map(([name, f]) => [name, typeof f !== 'function' ? f
        : async (...a) => {
          await new Promise((r) => setTimeout(r, 20));
          return f(...a);
        }]));
    };
  };
  const noError = async () => {
    await new Promise((r) => setTimeout(r, 500)); // what was left behind has had its time
    expect(console.error.mock.calls).toEqual([]);
  };

  it('logs no error for a status still to be read when the job stops', async () => {
    service();
    relays = ['wss://relay.test', 'wss://other.test']; // each says so as it is closed: the second asks while the first is read
    app = make();
    on = [ONE];
    slowPhone();
    await run();
    await noError();
  }, 30_000);

  it('logs no error for a Base status being read when the section stops', async () => {
    service();
    on = [ONE];
    slowPhone();
    await app.start();
    await app.actions.baseRefresh(); // asks for the card's status, and waits for none
    await app.stop();
    await noError();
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

// The app sets the day's run's alarm by what it is told here: at every change, so that no way of leaving it matters.
describe('the next start, told to the app as it changes', () => {
  const told = () => platform.nextStart.mock.calls.map(([next]) => next);
  const last = () => told().at(-1);
  const owed = () => platform.nextStart.mock.calls.at(-1)?.[1];
  const now = () => Date.now() / 1000;
  const done = () => kv.set('daily', { on: true, minute: 0, day: '2999-01-01' });

  it('as the section opens: what the record says then', async () => {
    kv.set('daily', { on: true, minute: 0 });
    await app.start(); // due: now, or the wait of a try that has failed by then
    await until(() => expect(last()).toBeGreaterThan(now() - 5));
  }, 30_000);

  it('the first prediction of all saves the time of day, and the day\'s run is due from it', async () => {
    const { submitted } = service();
    await app.start();
    await until(() => expect(submitted).toHaveLength(1));
    await until(() => expect(last()).toEqual(expect.any(Number)));
    expect(kv.get('daily').minute).toEqual(expect.any(Number));
  }, 30_000);

  it('as a run ends: what stands then, here the next try of a part that failed', async () => {
    service(); // the Service answers, the chain does not
    kv.set('daily', { on: true, minute: 0 });
    expect((await app.runDaily()).left).toBe(1);
    const { next } = await app.dailyStatus();
    expect(next).toBeGreaterThan(now() + 60);
    await until(() => expect(last()).toBe(next));
    await until(() => expect(owed()).toBe(1));
  }, 30_000);

  // A ring says by it whether all was sent (daily/Daily.kt): what the open app sends later is told too.
  it('and how many wallets are left to be tried again, none once all are sent', async () => {
    done();
    kv.set('daily', { ...kv.get('daily'), last: { at: 1, day: '2999-01-01', wallets: [{ id: 'gone', done: false }], left: 1 } });
    await app.start();
    await until(() => expect(owed()).toBe(0));
  }, 30_000);

  it('Satori\'s day switched off: none, and on again: a time', async () => {
    done();
    await app.start();
    await until(() => expect(last()).toEqual(expect.any(Number)));
    await app.actions.setDaily(false);
    await until(() => expect(last()).toBe(null));
    await app.actions.setDaily(true);
    await until(() => expect(last()).toEqual(expect.any(Number)));
  }, 30_000);

  it('no account with Satori on: none, and one turned on again: a time', async () => {
    done();
    on = [];
    await app.start();
    await until(() => expect(last()).toBe(null));
    on = [ONE];
    wake();
    await until(() => expect(last()).toEqual(expect.any(Number)));
  }, 30_000);
});

// The wallet of each account, as shell/walletProvider.js gives it: `asked` is what was put on its Sign screen, `answer`
// what the person did there (at first, Reject).
function wallets() {
  const put = [];
  const w = { asked: put, answer: () => { throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); } };
  w.provider = vi.fn((address) => ({
    async request({ method, params }) {
      if (method === 'eth_requestAccounts') return [address];
      if (method === 'eth_chainId') return '0x14a34'; // the fake chain's: Base Sepolia
      put.push({ address, method, params });
      return w.answer(method, params);
    },
  }));
  return w;
}

describe('what only the wallet signs', () => {
  const me = ONE.toLowerCase();
  const alias = address('3a');
  let w, chain;
  /** The section on ONE, with its wallet, over a chain where the wallet and the alias hold `eth`. */
  const section = async ({ eth = { [me]: 10n ** 17n, [alias]: 10n ** 16n }, arrange = () => {} } = {}) => {
    w = wallets();
    chain = fakeSatori({ eth });
    arrange(chain.s);
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      if (new URL(url.url ?? url).origin !== DEFAULTS.rpc) throw new TypeError('no network in this test');
      return new Response(JSON.stringify(await chain.rpc.http(JSON.parse(init.body))), { headers: { 'content-type': 'application/json' } });
    }));
    app = make({ provider: w.provider });
    await app.start();
    await app.actions.baseRefresh();
    await until(() => expect(state.base.wallet.staked).toBe('none'));
  };
  const what = () => w.asked.map((x) => [x.address, x.method]);

  it('asks the account the section is open on, and says a no in that action\'s own place, usable again', async () => {
    await section();
    for (const time of [1, 2]) {
      await app.actions.walletAction('card', 'baseDelegate');
      expect([state.baseError, state.baseBusy]).toEqual([DECLINED, '']);
      expect(what()).toEqual(Array(time).fill([ONE, 'eth_sendTransaction']));
    }
    await app.actions.baseRelink();
    expect([state.baseError, state.baseBusy]).toEqual([DECLINED, '']);
    expect(what().at(-1)).toEqual([ONE, 'personal_sign']);
  });

  // the wallet's check is run on this request too, with the others the logic makes (asks.test.js)
  it('asks for a fresh link as test/fixtures/sectionAsks.json has it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 });
    await section();
    await app.actions.baseRelink();
    vi.useRealTimers();
    const { address: account, method, params } = w.asked.at(-1);
    expect([{ account, method, params }]).toEqual(JSON.parse(readFileSync(new URL('../test/fixtures/sectionAsks.json', import.meta.url), 'utf8')).asks.link);
  });

  it('says there is no gas before anything is asked of the wallet', async () => {
    await section({ eth: {}, arrange: (s) => { s.rewards[me] = E18; } });
    for (const [name, said] of [['baseDelegate', NEED_ALIAS_GAS], ['baseClaim', NEED_GAS]]) {
      state.baseError = '';
      await app.actions.walletAction('card', name);
      expect([name, state.baseError]).toEqual([name, said]);
    }
    expect(w.asked).toEqual([]);
  });

  it('asks a claim\'s parts one by one, each no said by its part', async () => {
    await section({ eth: { [me]: 10n ** 17n }, arrange: (s) => { s.rewards[me] = E18; s.airdrop[me] = E18; } });
    await app.actions.walletAction('card', 'baseClaim');
    expect(what()).toEqual([[ONE, 'eth_sendTransaction'], [ONE, 'eth_sendTransaction']]);
    expect(state.baseResult).toContain(`Rewards: failed: ${DECLINED}`);
    expect(state.baseResult).toContain(`Airdrop: failed: ${DECLINED}`);
    expect(state.baseBusy).toBe('');
  });

  it('a no to a vote\'s permit asks nothing more; a no to its transaction, after the permit is signed, is said too', async () => {
    await section({ arrange: (s) => {
      s.balance[me] = 10n * E18;
      s.streams[2] = { game: 2, named: false, cadence: 1440, history: [], name: 'gold' };
      s.approved[2] = true;
    } });
    await app.actions.voteNow(2, '1');
    expect(what()).toEqual([[ONE, 'eth_signTypedData_v4']]);
    expect([state.voteError, state.baseBusy]).toEqual([DECLINED, '']);
    const no = w.answer;
    const key = privateKeyToAccount(`0x${hex('11')}`); // ONE's
    w.answer = (method, params) => (method === 'eth_signTypedData_v4' ? key.signTypedData(JSON.parse(params[1])) : no());
    await app.actions.voteNow(2, '1');
    expect(what().slice(1)).toEqual([[ONE, 'eth_signTypedData_v4'], [ONE, 'eth_sendTransaction']]);
    expect([state.voteError, state.baseBusy]).toEqual([DECLINED, '']);
  });

  it('a request that waits for the person is the only one: a wake and the day\'s job ask nothing and leave it', async () => {
    await section();
    let no;
    w.answer = () => new Promise((_, reject) => { no = reject; });
    const staking = app.actions.walletAction('card', 'baseDelegate');
    await vi.waitFor(() => expect(what()).toHaveLength(1), { timeout: 20_000 }); // the alias's own steps go first
    kv.set('daily', { on: true, minute: 0 });
    wake();
    expect((await app.runDaily()).ran).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(what()).toEqual([[ONE, 'eth_sendTransaction']]);
    expect(platform.reload).not.toHaveBeenCalled();
    expect(state.baseBusy).toBe('stake');
    no(Object.assign(new Error('User rejected the request.'), { code: 4001 }));
    await staking;
    expect([state.baseError, state.baseBusy]).toEqual([DECLINED, '']);
  }, 30_000);

  it('signs with the account it is on now, and an earlier account\'s signer signs nothing', async () => {
    await section();
    const earlier = signers.at(-1);
    expect(earlier().evmAddress).toBe(ONE);
    turnOn(TWO);
    on = [TWO]; // ONE turned off in the wallet: the day's job ends the section and opens it on TWO
    await app.runDaily();
    expect(state.wallet).toBe(TWO);
    expect(earlier()).toBeNull();
    expect(signers.at(-1)().evmAddress).toBe(TWO);
    await app.actions.baseRelink();
    expect(what().at(-1)).toEqual([TWO, 'personal_sign']);
  }, 30_000);

  it('gives the day\'s job alone no signer; a screen that opens the section has one', async () => {
    kv.set('daily', { on: true, minute: 0 });
    w = wallets();
    const during = [];
    vi.stubGlobal('fetch', vi.fn(async () => {
      during.push(signers.at(-1)?.() ?? null);
      throw new TypeError('no network in this test');
    }));
    app = make({ provider: w.provider });
    await app.runDaily();
    expect(during.length).toBeGreaterThan(0);
    expect(during.filter(Boolean)).toEqual([]);
    expect(w.provider).not.toHaveBeenCalled();
    await app.start();
    expect(signers.at(-1)().evmAddress).toBe(ONE);
  }, 30_000);
});
