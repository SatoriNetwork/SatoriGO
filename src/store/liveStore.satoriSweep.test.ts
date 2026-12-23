// The sweep through the real store, wallet service and EVM modules: what it finds, what it says before
// anything is signed, and what it brings where. Against a fake Base (test/satoriChain.ts), no network.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
}));

import { ONE, fakeTime, openSweepWallet, quickly, type SweepWallet } from '../test/satoriSweepWallet';
import type { SatoriChain } from '../test/satoriChain';

let t: SweepWallet;
let chain: SatoriChain;
let me: string;

beforeAll(async () => {
  t = await openSweepWallet();
  me = t.me.toLowerCase();
});
beforeEach(() => {
  t.newChain();
  ({ chain } = t.w);
  fakeTime();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The phone's clock, so many hours from the chain's. */
const phoneIs = (hours: number) => vi.setSystemTime((Number(chain.time) + hours * 3_600) * 1000);
const PHONES = [
  [2, 'ahead of'],
  [-2, 'behind'],
] as const;

describe('what the sweep brings', () => {
  it('everything on every key, owed or lying there, the first key among them, lands on the open account; it sends and pays all of it', async () => {
    chain.owe(t.key('0/0'), 5n * ONE);
    chain.owe(t.key('0/2'), 7n * ONE);
    chain.hold(t.key('0/2'), 2n * ONE);
    chain.hold(t.key('1/1'), 11n * ONE);
    chain.hold(me, 100n * ONE);
    const plan = await t.press();

    expect(chain.held(me)).toBe(125n * ONE);
    for (const key of ['0/0', '0/1', '0/2', '0/3', '1/0', '1/1']) {
      expect(chain.held(t.key(key)) + chain.owed(t.key(key))).toBe(0n);
      expect(chain.allowance(t.key(key), me)).toBe(0n);
    }
    expect(chain.mined.map((tx) => tx.kind)).toEqual(['claim', 'permit', 'move', 'permit', 'move', 'permit', 'move']);
    expect(chain.of('claim')[0].users).toEqual([t.key('0/0'), t.key('0/2')]);
    expect(new Set(chain.mined.map((tx) => tx.from))).toEqual(new Set([me]));
    expect(new Set(chain.of('move').map((tx) => tx.to))).toEqual(new Set([me]));
    expect(plan.transactions).toBe(chain.mined.length);
    expect(t.sweep()).toMatchObject({ plan: null, sending: false, done: 7, error: null });
  });

  it('what someone else had claimed to a key is found with nothing owed there, and moved with no claim', async () => {
    chain.hold(t.key('0/3'), 9n * ONE);
    await t.press();
    expect(chain.mined.map((tx) => tx.kind)).toEqual(['permit', 'move']);
    expect(chain.held(me)).toBe(9n * ONE);
  });

  it.each(PHONES)('a permit lets the open account alone take exactly what is moved, for minutes, by the token\'s own count, domain and clock: the phone %i hours %s the chain', async (hours) => {
    phoneIs(hours);
    chain.owe(t.key('0/1'), 3n * ONE);
    chain.hold(t.key('0/1'), 1n);
    chain.now.nonces.set(t.key('0/1'), 4n);
    const from = chain.time;
    await t.press();
    const [permit] = chain.of('permit');
    expect(permit).toMatchObject({ owner: t.key('0/1'), spender: me, value: 3n * ONE + 1n, nonce: 4n });
    expect(chain.of('move')[0].value).toBe(permit.value);
    expect(permit.deadline).toBeGreaterThan(from);
    expect(permit.deadline - from).toBeLessThanOrEqual(660n);
    // DOMAIN_SEPARATOR() and eip712Domain(): never asked for.
    expect(chain.asked.has('0x3644e515') || chain.asked.has('0x84b0196e')).toBe(false);
  });

  it.each([
    ['holding', false, false, false],
    ['holding, the open account too', false, false, true],
    ['owed', true, false, false],
    ['owed, the open account too', true, false, true],
    ['holding, and the token does not say it has', false, true, false],
    ['owed, and the token says it of neither', true, true, true],
  ])('a key that has predicted itself, alone, is brought in with one press: %s', async (_name, owes, unsaid, both) => {
    const key = t.key('0/0');
    chain.told.add(key);
    if (both) chain.told.add(me);
    chain.toldUnsaid = unsaid;
    (owes ? chain.owe : chain.hold)(key, 3n * ONE);
    const plan = await t.press();
    expect(chain.held(me)).toBe(3n * ONE);
    expect(chain.mined).toHaveLength(plan.transactions);
    expect(chain.spent).toBeLessThanOrEqual(plan.maxFeeBase);
    // The likely fee has it too, where the token says so.
    if (!unsaid) expect(chain.spent).toBeLessThanOrEqual(plan.feeBase);
  });

  it('101 addresses owed are two claims: all of them are minted, and the plan counts both', async () => {
    const keys = Array.from({ length: 101 }, (_, i) => t.key(`0/${i}`));
    for (const key of keys) chain.owe(key, ONE);
    // A locked key is claimed for all the same, and not moved: the test is about the claims.
    for (const key of keys.slice(1)) chain.lock(key, 3n);
    await t.useAddresses(101);
    const plan = await t.press().finally(() => t.useAddresses(4));
    expect(chain.mined.map((tx) => tx.kind)).toEqual(['claim', 'claim', 'permit', 'move']);
    expect(chain.of('claim').map((tx) => tx.users.length)).toEqual([100, 1]);
    expect(keys.map((key) => chain.owed(key))).toEqual(keys.map(() => 0n));
    expect([me, ...keys.slice(1)].map((who) => chain.held(who))).toEqual(keys.map(() => ONE));
    expect(plan).toMatchObject({ transactions: 4, amountBase: ONE });
    expect([plan.owed.length, plan.locked.length]).toEqual([101, 100]);
    expect(chain.spent).toBeLessThanOrEqual(plan.feeBase);
  });
});

describe('the plan, before anything is signed', () => {
  it('says how many transactions, what lands, where, and the fee in all, and the run keeps to it', async () => {
    chain.owe(t.key('0/0'), 5n * ONE);
    chain.owe(t.key('1/0'), 6n * ONE);
    const signs = [vi.spyOn(t.svc, 'signSatoriPermit'), vi.spyOn(t.svc, 'signEvmTransaction')];
    const plan = (await quickly(t.state().planSatoriSweep()))!;
    expect(plan).toMatchObject({ to: t.me, amountBase: 11n * ONE, transactions: 5, shortfall: null, missingBase: 0n, locked: [], unread: [], toLock: { kind: 'free' } });
    expect(plan.feeBase).toBeGreaterThan(0n);
    expect(plan.maxFeeBase).toBeGreaterThan(plan.feeBase);
    for (const sign of signs) expect(sign).not.toHaveBeenCalled();
    expect(chain.mined).toEqual([]);

    t.state().arm(true);
    await quickly(t.state().confirmSatoriSweep());
    expect(chain.mined).toHaveLength(5);
    expect(chain.spent).toBeLessThanOrEqual(plan.feeBase);
  });

  it('a move into an account that has staked costs more, and the plan has it', async () => {
    chain.hold(t.key('0/0'), ONE);
    const plain = (await quickly(t.state().planSatoriSweep()))!;
    chain.told.add(me);
    const told = await t.press();
    expect(told.feeBase).toBeGreaterThan(plain.feeBase);
    expect(chain.spent).toBeLessThanOrEqual(told.feeBase);
    expect(chain.held(me)).toBe(ONE);
  });

  it('SATORI locked on a key is said with its amount, and not tried', async () => {
    chain.hold(t.key('0/1'), 4n * ONE);
    chain.lock(t.key('0/1'), 3n);
    chain.hold(t.key('0/2'), 1n * ONE);
    const plan = await t.press();
    expect(plan.locked).toEqual([expect.objectContaining({ amountBase: 4n * ONE, lock: expect.objectContaining({ kind: 'until' }) })]);
    expect(plan.amountBase).toBe(1n * ONE);
    expect(chain.of('permit').map((tx) => tx.owner)).toEqual([t.key('0/2')]);
    expect(chain.held(t.key('0/1'))).toBe(4n * ONE);

    // With nothing else there is no plan, and the lock is the reason.
    expect(await quickly(t.state().planSatoriSweep())).toBeNull();
    expect(t.sweep().error).toMatch(/locked until/);
  });

  it('a lock on the open account itself is said: what lands there is held by it too. It stops nothing', async () => {
    chain.hold(t.key('0/0'), ONE);
    chain.lock(me, 3n);
    const freeAtMs = Number(chain.time / 86_400n + 4n) * 86_400_000;
    const plan = await t.press();
    expect(plan.toLock).toEqual({ kind: 'until', freeAtMs });
    expect(chain.held(me)).toBe(ONE);
  });

  it('a lock on the open account that was not read is not known, never free', async () => {
    chain.hold(t.key('0/0'), ONE);
    chain.spoil = (address, selector) => address === me && selector === '0x481d7b10';
    const plan = await t.press();
    expect(plan.toLock).toBeNull();
    expect(chain.held(me)).toBe(ONE);
  });

  it.each(PHONES)('a lock is judged by the chain\'s clock, near the end of a round: the phone %i hours %s the chain', async (hours) => {
    // The phone is in the next round already, or in the last one still. The chain's word: locked, or free again.
    const locked = hours > 0;
    const round = chain.time / 86_400n + 1n;
    chain.time = locked ? (round + 1n) * 86_400n - 3_600n : round * 86_400n + 3_600n;
    phoneIs(hours);
    chain.hold(t.key('0/0'), 4n * ONE);
    chain.hold(t.key('0/2'), ONE);
    for (const who of [t.key('0/0'), me]) chain.lock(who, locked ? 0n : -1n);
    const plan = await t.press();
    expect(plan.locked.map((key) => key.amountBase)).toEqual(locked ? [4n * ONE] : []);
    expect(plan.toLock!.kind).toBe(locked ? 'until' : 'free');
    expect(chain.held(me)).toBe(locked ? ONE : 5n * ONE);

    // With the locked one alone left, the lock is still the reason said.
    expect(await quickly(t.state().planSatoriSweep())).toBeNull();
    expect(t.sweep().error).toMatch(locked ? /locked until/ : /There is no SATORI/);
  });

  it.each([
    ['names other contracts', 'others', /^Satori has moved its reward contracts\. Update Satori GO before claiming\.$/],
    ['does not answer', 'silent', /^The rewards could not be read right now\. Try again\.$/],
  ] as const)('the server %s and something is owed: that is said, and nothing is signed', async (_name, server, words) => {
    chain.owe(t.key('0/0'), 5n * ONE);
    chain.hold(t.key('0/2'), ONE);
    chain.server = server;
    const signs = [vi.spyOn(t.svc, 'signSatoriPermit'), vi.spyOn(t.svc, 'signEvmTransaction')];
    await expect(t.press()).rejects.toThrow(words);
    expect(t.sweep()).toMatchObject({ plan: null, planning: false });
    expect(t.sweep().error).toMatch(words);
    for (const sign of signs) expect(sign).not.toHaveBeenCalled();
    expect(chain.mined).toEqual([]);
  });

  it.each([
    ['no ETH', 0n],
    ['too little ETH', 1_000_000n],
  ])('%s: what is missing is said, and nothing is signed', async (_name, eth) => {
    chain.hold(t.key('0/0'), ONE);
    chain.eth = eth;
    const signs = [vi.spyOn(t.svc, 'signSatoriPermit'), vi.spyOn(t.svc, 'signEvmTransaction')];
    const plan = (await quickly(t.state().planSatoriSweep()))!;
    expect(plan.missingBase).toBe(plan.maxFeeBase - eth);
    expect(plan.shortfall).toMatch(/Not enough ETH .* Add 0\.\d+ ETH\./);
    t.state().arm(true);
    await expect(quickly(t.state().confirmSatoriSweep())).rejects.toThrow(/Not enough ETH/);
    for (const sign of signs) expect(sign).not.toHaveBeenCalled();
  });

  it('ETH spent between the review and Confirm is seen before anything is signed', async () => {
    chain.hold(t.key('0/0'), ONE);
    await quickly(t.state().planSatoriSweep());
    chain.eth = 0n;
    const sign = vi.spyOn(t.svc, 'signSatoriPermit');
    t.state().arm(true);
    await expect(quickly(t.state().confirmSatoriSweep())).rejects.toThrow(/Not enough ETH/);
    expect(sign).not.toHaveBeenCalled();
  });

  it('not armed, it signs nothing', async () => {
    chain.hold(t.key('0/0'), ONE);
    await quickly(t.state().planSatoriSweep());
    const sign = vi.spyOn(t.svc, 'signSatoriPermit');
    await expect(quickly(t.state().confirmSatoriSweep())).rejects.toThrow(/armed/);
    expect(sign).not.toHaveBeenCalled();
  });

  it('an address that was not read is said to be unread, not empty, and is in no sum', async () => {
    chain.hold(t.key('0/0'), ONE);
    chain.owe(t.key('0/3'), 8n * ONE);
    chain.hold(t.key('0/3'), 2n * ONE);
    chain.spoil = (address, selector) => address === t.key('0/3') && selector === '0x77d58e32';
    const plan = (await quickly(t.state().planSatoriSweep()))!;
    expect(plan.unread.map((k) => k.address.toLowerCase())).toEqual([t.key('0/3')]);
    expect(plan.amountBase).toBe(ONE);
    expect(plan.owed).toEqual([]);

    chain.spoil = () => true;
    expect(await quickly(t.state().planSatoriSweep())).toBeNull();
    expect(t.sweep().error).toMatch(/6 of your 6 Evrmore addresses could not be read/);
  });
});
