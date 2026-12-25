// The check for a shared wallet's payment (Safe, on Base) that waits for this wallet's signature, over the real
// engine, with a stand-in for the node and for Safe's service behind fetch (test/fakeSafe.ts). Each test names
// the rule it holds.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The test config leaves this engine out; a Safe needs it.
vi.mock('../chain/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../chain/engine')>()),
  loadEvmModules: async () => import('../chain/evm'),
}));

import { EVRMORE_MAINNET } from '../chain/chainParams';
import { privateKeyToDerived } from '../chain/keys';
import { fakeSafe, K1, K2, K3, O1, O2, O3, PAYEE, SAFE, STRANGER_KEY, USDC, type FakeSafe } from '../../test/fakeSafe';
import { SAFE_NEW, ZERO_ADDRESS, safePayment, safeTokenPayment, safeTxHash, type SafeTx } from '../chain/evm/safe';
import { liveServers, runCheck, type CheckState, type Kept, type Servers } from './run';
import { Server } from './testing/electrum';
import type { WatchAccount, WatchSafe } from './watch';
import type { Alert } from './words';

const HOUR = 3_600_000;
let fake: FakeSafe;

beforeEach(() => {
  fake = fakeSafe();
  vi.stubGlobal('fetch', fake.fetch);
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const later = (ms = 3 * HOUR) => vi.setSystemTime(Date.now() + ms);
const pay = (nonce: bigint, amount = 1n) => safePayment(PAYEE, amount, nonce);
const hashOf = (tx: SafeTx) => safeTxHash(8453, SAFE, tx);
const asks = () => fake.service.length;

const shared = (owner = O1, walletId = 'w1', extra: Partial<WatchSafe> = {}, address = SAFE): WatchAccount => ({
  key: `safe:${walletId}:base:${address.toLowerCase()}`,
  walletId,
  walletName: 'Main',
  kind: 'safe',
  chain: 'base',
  addresses: [address],
  safe: { owner, ...extra },
});

/** A phone: keeps the state as strings, as the shell does. */
function phone(accounts: WatchAccount[], servers: Servers = liveServers) {
  const kept: Record<string, string> = {};
  const state = () => Object.fromEntries(Object.entries(kept).map(([k, v]) => [k, JSON.parse(v)])) as CheckState;
  const keep = (key: string, value: Kept) => {
    kept[key] = JSON.stringify(value);
  };
  const run = async (opts: { accountMs?: number; runMs?: number } = {}) => {
    const told: Alert[] = [];
    const reported: string[] = [];
    const report = async (key: string, alerts: Alert[], next: Kept, failed?: boolean) => {
      keep(key, next);
      if (failed) return;
      told.push(...alerts);
      reported.push(key);
    };
    await runCheck({ v: 1, hideBalances: false, accounts }, state(), report, { servers, ...opts });
    return { told, reported, ids: told.map((a) => a.id.split('|')[1]) };
  };
  return { run, state, keep };
}

/** A phone that has had its first look, with nothing waiting then, and may ask again. */
async function looked(account = shared()) {
  const p = phone([account]);
  expect((await p.run()).reported).toEqual([account.key]);
  later();
  return p;
}

describe('a shared wallet payment that waits for a signature, on Base', () => {
  it('1: is told when another owner has signed it, this wallet has not, and the screen would offer Sign', async () => {
    const p = await looked();
    const coin = pay(0n);
    const token = safeTokenPayment(USDC, PAYEE, 5n, 1n);
    const cancel = safePayment(SAFE, 0n, 2n);
    for (const tx of [coin, token, cancel]) fake.wait(tx, [K2]);
    expect((await p.run()).ids).toEqual([coin, token, cancel].map(hashOf));
  });

  it('1: not one the screen would not offer to sign: not understood, or to the zero address', async () => {
    const p = await looked();
    const good = pay(0n);
    const call: SafeTx = { ...pay(1n), data: '0x12345678' };
    const borrowed: SafeTx = { ...pay(2n), operation: 1 };
    const zero = safePayment(ZERO_ADDRESS, 1n, 3n);
    const zeroToken: SafeTx = { ...safeTokenPayment(USDC, PAYEE, 1n, 4n), data: `0xa9059cbb${'0'.repeat(64)}${'1'.padStart(64, '0')}` };
    for (const tx of [good, call, borrowed, zero, zeroToken]) fake.wait(tx, [K2]);
    expect((await p.run()).ids).toEqual([hashOf(good)]);
  });

  it('1: not on a Safe of a version this wallet does not sign for', async () => {
    const p = await looked();
    const tx = pay(0n);
    fake.wait(tx, [K2]);
    fake.singleton = USDC;
    expect((await p.run()).told).toEqual([]);
    fake.singleton = SAFE_NEW.singletonL2;
    later();
    expect((await p.run()).ids).toEqual([hashOf(tx)]);
  });

  it('1: not when the wallet is no owner the chain names now', async () => {
    const p = await looked();
    const tx = pay(0n);
    fake.wait(tx, [K2]);
    fake.owners = [O2, O3];
    expect((await p.run()).told).toEqual([]);
    fake.owners = [O1, O2, O3];
    later();
    expect((await p.run()).ids).toEqual([hashOf(tx)]);
  });

  it('1: not one it has signed: by signature, by approval on the chain, or on this phone', async () => {
    fake.threshold = 3;
    const account = shared();
    const p = await looked(account);
    const signed = pay(0n);
    const here = pay(1n);
    const good = pay(2n);
    fake.wait(signed, [K1, K2]);
    fake.wait(here, [K2]);
    fake.wait(good, [K2]);
    account.safe!.answered = [hashOf(here)];
    expect((await p.run()).ids).toEqual([hashOf(good)]);

    const approved = pay(3n);
    fake.wait(approved, [K2]);
    fake.approved = [O1];
    later();
    expect((await p.run()).told).toEqual([]);
    fake.approved = [];
    later();
    expect((await p.run()).ids).toEqual([hashOf(approved)]);
  });

  it('1: not one whose number is used', async () => {
    const p = await looked();
    fake.nonce = 5n;
    const [used, next, after] = [pay(4n), pay(5n), pay(7n)];
    for (const tx of [used, next, after]) fake.wait(tx, [K2]);
    expect((await p.run()).ids).toEqual([next, after].map(hashOf));
  });

  it('1: not one that has as many signatures as it needs', async () => {
    const p = await looked();
    const full = pay(0n);
    const good = pay(1n);
    fake.wait(full, [K2, K3]);
    fake.wait(good, [K2]);
    expect((await p.run()).ids).toEqual([hashOf(good)]);
  });

  it('1: not one no other owner has signed: nobody, or a stranger; an approval on the chain counts as signing', async () => {
    const p = await looked();
    const nobody = pay(0n);
    const stranger = pay(1n);
    const good = pay(2n);
    fake.wait(nobody, []);
    fake.wait(stranger, [STRANGER_KEY]);
    fake.wait(good, [K2]);
    expect((await p.run()).ids).toEqual([hashOf(good)]);
    fake.approved = [O2];
    later();
    expect((await p.run()).ids).toEqual([nobody, stranger].map(hashOf));
  });

  it('2: the first look records what waits and tells nothing, and each later one is told once, by its hash', async () => {
    fake.threshold = 3;
    const before = pay(0n);
    fake.wait(before, [K2]);
    const p = phone([shared()]);
    expect((await p.run()).told).toEqual([]);
    later();
    expect((await p.run()).told).toEqual([]);

    const tx = pay(1n);
    fake.wait(tx, [K3]);
    later();
    expect((await p.run()).ids).toEqual([hashOf(tx)]);
    // Signed by one more meanwhile: the same payment.
    fake.rows = [];
    fake.wait(tx, [K2, K3]);
    later();
    expect((await p.run()).told).toEqual([]);
    // Another payment under the same number is another.
    const other = pay(1n, 2n);
    fake.wait(other, [K2]);
    later();
    expect((await p.run()).ids).toEqual([hashOf(other)]);
  });

  it("3: Safe's service is asked at most once in 3 hours of a shared wallet", async () => {
    const p = phone([shared()]);
    await p.run();
    expect(asks()).toBe(1);
    later(3 * HOUR - 1000);
    await p.run();
    expect(asks()).toBe(1);
    later(1000);
    await p.run();
    expect(asks()).toBe(2);
    // A clock set back must not leave it unasked until the old time comes round.
    later(-48 * HOUR);
    await p.run();
    expect(asks()).toBe(3);
  });

  it('3: two wallets here that own one shared wallet are one ask, and each is told', async () => {
    const accounts = [shared(O1, 'w1')];
    const p = phone(accounts);
    await p.run();
    later(HOUR);
    accounts.push(shared(O2, 'w2'));
    expect((await p.run()).reported).toEqual([]);
    expect(asks()).toBe(1);
    later(2 * HOUR);
    expect((await p.run()).reported).toHaveLength(2);
    expect(asks()).toBe(2);
    fake.wait(pay(0n), [K3]);
    later();
    expect((await p.run()).told.map((a) => a.walletId).sort()).toEqual(['w1', 'w2']);
    expect(asks()).toBe(3);
  });

  it('3: a failed ask after the first look counts as an ask', async () => {
    const p = await looked();
    const tx = pay(0n);
    fake.wait(tx, [K2]);
    fake.down = 429;
    await p.run();
    expect(asks()).toBe(2);
    fake.down = null;
    later(HOUR);
    expect((await p.run()).told).toEqual([]);
    expect(asks()).toBe(2);
    later(2 * HOUR);

    // Asked and answered, but the chain gave out before the signatures were read: asked all the same.
    const through = fake.fetch;
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
      const answer = await through(input, init);
      if (String(input).includes('api.safe.global')) fake.nodeDown = true;
      return answer;
    }) as typeof fetch);
    expect((await p.run()).told).toEqual([]);
    expect(asks()).toBe(3);
    vi.stubGlobal('fetch', through);
    fake.nodeDown = false;
    later(HOUR);
    await p.run();
    expect(asks()).toBe(3);
    later(2 * HOUR);
    expect((await p.run()).ids).toEqual([hashOf(tx)]);
  });

  it('3: a failed first ask counts as an ask, and the next good read is still the first look', async () => {
    const p = phone([shared()]);
    fake.wait(pay(0n), [K2]);
    fake.down = 503;
    await p.run();
    expect(asks()).toBe(1);
    fake.down = null;
    later(HOUR);
    await p.run();
    expect(asks()).toBe(1);
    later(2 * HOUR);
    expect((await p.run()).told).toEqual([]);
    expect(asks()).toBe(2);
    later();
    const tx = pay(1n);
    fake.wait(tx, [K2]);
    expect((await p.run()).ids).toEqual([hashOf(tx)]);
  });

  it('3: a shared wallet left for later holds no other one of the chain up', async () => {
    const second = `0x${'5afe'.repeat(10)}`;
    fake.others[second] = {};
    const [one, two] = [shared(), shared(O1, 'w1', {}, second)];
    const p = phone([one, two]);
    const now = Date.now();
    // The first is taken first (read longest ago) and was asked of just now.
    p.keep(one.key, { kind: 'waiting', seen: [], at: now - 10 * HOUR, asked: now });
    p.keep(two.key, { kind: 'waiting', seen: [], at: now - 4 * HOUR, asked: now - 4 * HOUR });
    expect((await p.run()).reported).toEqual([two.key]);
    expect(asks()).toBe(1);
  });

  it('3: cut short by the end of the run: that Safe was asked is kept, and not that the account was tried', async () => {
    const p = phone([shared()]);
    fake.down = 503;
    await p.run({ runMs: 60_000 });
    expect(p.state()[shared().key]).toEqual({ asked: Date.now() });
  });

  it('3: one given up on as too slow asks nothing afterwards', async () => {
    const through = fake.fetch;
    let held = () => {};
    const node = new Promise<void>((resolve) => (held = resolve));
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
      if (!String(input).includes('api.safe.global')) await node;
      return through(input, init);
    }) as typeof fetch);
    const p = phone([shared()]);
    expect((await p.run({ accountMs: 50 })).reported).toEqual([]);
    expect(p.state()[shared().key]).not.toHaveProperty('asked');
    held();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(asks()).toBe(0);
  });

  /** A shared wallet on each of three networks, all read from the one stand-in node. */
  const onThree = () => ['base', 'ethereum', 'bsc'].map((chain): WatchAccount => ({ ...shared(), key: `safe:w1:${chain}:${SAFE.toLowerCase()}`, chain }));
  const oneNode: Servers = { ...liveServers, node: () => liveServers.node('base') };
  /** The waits faked too, not the date alone as above: vitest takes no second set while the first is in force. */
  const fakeTime = async () => {
    // Loaded before: a first load takes real time, in which a faked clock runs on to the account's limit.
    await import('../chain/evm');
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  };
  /** A run on fake time, till nothing is left to wait for. */
  const through = async (p: ReturnType<typeof phone>) => {
    const going = p.run();
    await vi.runAllTimersAsync();
    return going;
  };

  it('3: two shared wallets of one network are read over one node, made once in a run', async () => {
    const other = `0x${'5'.repeat(40)}`;
    fake.others[other] = {};
    const accounts = [shared(), shared(O1, 'w2', {}, other)];
    let made = 0;
    const p = phone(accounts, { ...liveServers, node: (chain) => (made++, liveServers.node(chain)) });
    expect((await p.run()).reported).toEqual(accounts.map((a) => a.key));
    expect(made).toBe(1);
  });

  it("3: the networks are read at once and Safe's service is asked one question at a time, 500 ms apart or more", async () => {
    await fakeTime();
    const answer = fake.fetch;
    const sent: number[] = [];
    let flying = 0;
    let most = 0;
    // The first answer takes longer than the 500 ms, the others come at once.
    const takes = [800, 0, 0];
    vi.stubGlobal('fetch', (async (input: string, init?: RequestInit) => {
      if (!String(input).includes('api.safe.global')) return answer(input, init);
      const ms = takes[sent.push(Date.now()) - 1];
      most = Math.max(most, ++flying);
      await new Promise((resolve) => setTimeout(resolve, ms));
      flying--;
      return answer(input, init);
    }) as typeof fetch);
    expect((await through(phone(onThree(), oneNode))).reported).toHaveLength(3);
    expect(most).toBe(1);
    expect(sent.slice(1).map((at, i) => at - sent[i] >= 500)).toEqual([true, true]);
  });

  it('3: one given up on while it waits its turn asks nothing and is not counted as asked', async () => {
    await fakeTime();
    const [one, two] = onThree();
    const p = phone([one, two], oneNode);
    const held = fake.hold('api.safe.global');
    const going = p.run({ accountMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    await going;
    const counted = [one.key, two.key].filter((key) => p.state()[key]?.asked);
    expect(counted).toHaveLength(1);
    held.letGo();
    await vi.runAllTimersAsync();
    expect(asks()).toBe(1);
    // Never asked, so the next run asks for it, while the other waits its 3 hours.
    expect((await through(p)).reported).toEqual([one.key, two.key].filter((key) => key !== counted[0]));
    expect(asks()).toBe(2);
  });

  it('3: a question that is refused or fails does not stop the next one', async () => {
    const asked = vi
      .spyOn(await import('../chain/evm'), 'waitingOnSafe')
      .mockRejectedValueOnce(new Error('broke'))
      .mockResolvedValueOnce({ ok: false, why: 'limit', message: '' });
    await fakeTime();
    const p = phone(onThree(), oneNode);
    await through(p);
    expect(asked).toHaveBeenCalledTimes(3);
    // The third is answered and has its first look. The two before it are counted as asked, no more.
    expect(Object.values(p.state()).map((s) => s.kind ?? 'asked').sort()).toEqual(['asked', 'asked', 'waiting']);
    asked.mockRestore();
  });

  it("4: Safe's service not answering: nothing told, nothing marked seen, and the money check goes on", async () => {
    const money: WatchAccount = { key: 'w1:base', walletId: 'w1', walletName: 'Main', kind: 'evm', chain: 'base', addresses: [O1] };
    const p = phone([shared(), money]);
    // Down at the very first look: that was no look, so the first that answers tells nothing.
    const before = pay(0n);
    fake.wait(before, [K2]);
    fake.down = 503;
    expect((await p.run()).reported).toEqual([money.key]);
    expect(p.state()[shared().key]).toEqual({ asked: Date.now(), tried: Date.now() });
    fake.down = null;
    later();
    expect((await p.run()).told).toEqual([]);
    expect(asks()).toBe(2);

    later();
    const tx = pay(1n);
    fake.wait(tx, [K2]);
    fake.down = 503;
    const out = await p.run();
    expect(out.told).toEqual([]);
    expect(out.reported).toContain(money.key);
    expect(p.state()[shared().key]).toMatchObject({ kind: 'waiting', seen: [hashOf(before).slice(0, 20)] });
    fake.down = null;
    later();
    expect((await p.run()).ids).toEqual([hashOf(tx)]);
  });

  it('4: the chain not answering: nothing told, nothing asked, and the money check goes on', async () => {
    const coins: WatchAccount = { key: 'w1:mainnet', walletId: 'w1', walletName: 'Main', kind: 'utxo', chain: 'mainnet', addresses: [privateKeyToDerived(new Uint8Array(32).fill(1), EVRMORE_MAINNET).address] };
    const server = new Server();
    const p = phone([shared(), coins], { ...liveServers, electrum: () => server.client() });
    await p.run();
    later();
    const tx = pay(0n);
    fake.wait(tx, [K2]);
    fake.nodeDown = true;
    const out = await p.run();
    expect(out.told).toEqual([]);
    expect(out.reported).toEqual([coins.key]);
    expect(asks()).toBe(1);
    fake.nodeDown = false;
    expect((await p.run()).ids).toEqual([hashOf(tx)]);
  });

  it("5: the words: a payment waits for your signature, in the shared wallet's name, else the wallet's", async () => {
    const named = await looked(shared(O1, 'w1', { name: 'Family' }));
    fake.wait(pay(0n), [K2]);
    expect((await named.run()).told).toEqual([
      { id: `${shared().key}|${hashOf(pay(0n))}`, walletId: 'w1', title: 'Payment needs your signature', text: 'In Family on Base. Open Shared wallets to see it.' },
    ]);
    later();
    const unnamed = await looked();
    fake.wait(pay(1n), [K2]);
    expect((await unnamed.run()).told.map((a) => [a.title, a.text])).toEqual([['Payment needs your signature', 'In Main on Base. Open Shared wallets to see it.']]);
  });
});
