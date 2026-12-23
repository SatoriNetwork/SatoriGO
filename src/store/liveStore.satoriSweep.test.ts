// The sweep through the real store, wallet service and EVM modules: what it finds, what it says before
// anything is signed, and what it brings where. Against a fake Base (test/satoriChain.ts), no network.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
}));

import { ONE, fakeTime, openSweepWallet, quickly, type SweepWallet } from '../test/satoriSweepWallet';
import type { SatoriChain } from '../test/satoriChain';
import { parseAmount } from '../services/chain/amounts';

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

  it.each([
    [2, 'ahead of'],
    [-2, 'behind'],
  ])('a permit lets the open account alone take exactly what is moved, for minutes, by the token\'s own count, domain and clock: the phone %i hours %s the chain', async (hours) => {
    vi.setSystemTime((Number(chain.time) + hours * 3_600) * 1000);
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
    // The first permit reverts, which ends the run there: the test is about the claims.
    chain.onMined = (_tx, n) => {
      if (n === 2) chain.revertNext = true;
    };
    await t.useAddresses(101);
    await expect(t.press().finally(() => t.useAddresses(4))).rejects.toThrow(/^2 of 204 transactions are through/);
    expect(chain.of('claim').map((tx) => tx.users.length)).toEqual([100, 1]);
    expect(keys.map((key) => chain.owed(key))).toEqual(keys.map(() => 0n));
    expect(keys.map((key) => chain.held(key))).toEqual(keys.map(() => ONE));
  });
});

describe('what the run says it brought: only what its own receipts show', () => {
  async function reviewed() {
    await quickly(t.state().planSatoriSweep());
    t.state().arm(true);
  }
  const confirm = () => quickly(t.state().confirmSatoriSweep());

  it('all of it, where each move went through', async () => {
    chain.owe(t.key('0/0'), 5n * ONE);
    chain.owe(t.key('0/2'), 7n * ONE);
    chain.hold(t.key('0/2'), 2n * ONE);
    await reviewed();
    expect(await confirm()).toBe(14n * ONE);
    expect(chain.held(me)).toBe(14n * ONE);
  });

  it.each([
    ['one of two keys emptied after the review', ['0/2'], 5n * ONE],
    ['both emptied after the review', ['0/0', '0/2'], 0n],
  ])('%s: nothing for what was gone', async (_name, gone, sum) => {
    chain.hold(t.key('0/0'), 5n * ONE);
    chain.hold(t.key('0/2'), 7n * ONE);
    await reviewed();
    for (const key of gone) chain.hold(t.key(key), 0n);
    expect(await confirm()).toBe(sum);
    expect(chain.held(me)).toBe(sum);
  });

  it.each([
    ['emptied', 0n],
    ['left with less', 3n * ONE],
  ])('a key %s between its permit and its move: the step ends, and adds nothing', async (_name, left) => {
    const key = t.key('0/0');
    chain.hold(key, 5n * ONE);
    chain.onMined = (tx) => {
      if (tx.kind === 'permit') chain.hold(key, left);
    };
    await reviewed();
    expect(await confirm()).toBe(0n);
    expect(chain.of('move')).toEqual([]);
    expect(chain.held(me)).toBe(0n);
  });

  it('nothing for a move that was sent and reverted, the key emptied under it', async () => {
    const key = t.key('0/0');
    chain.hold(key, 5n * ONE);
    let simulated: ReturnType<typeof t.w.node.holdNext> | null = null;
    chain.onMined = (tx) => {
      if (tx.kind === 'permit') simulated = t.w.node.holdNext('eth_estimateGas');
    };
    await reviewed();
    const run = confirm();
    await quickly(vi.waitFor(() => expect(simulated).not.toBeNull()));
    await quickly(simulated!.asked);
    chain.hold(key, 0n);
    simulated!.release();
    expect(await run).toBe(0n);
    expect(chain.mined.map((tx) => tx.kind)).toEqual(['permit', 'other']);
  });

  it('nothing for a move that went through with no receipt to go by, though it is here', async () => {
    chain.hold(t.key('0/0'), 5n * ONE);
    chain.onMined = (tx) => {
      if (tx.kind === 'move') chain.refuseAfterMining = 'nonce too low';
    };
    await reviewed();
    expect(await confirm()).toBe(0n);
    expect(chain.held(me)).toBe(5n * ONE);
  });
});

describe('the plan, before anything is signed', () => {
  it('says how many transactions, what lands, where, and the fee in all, and the run keeps to it', async () => {
    chain.owe(t.key('0/0'), 5n * ONE);
    chain.owe(t.key('1/0'), 6n * ONE);
    const signs = [vi.spyOn(t.svc, 'signSatoriPermit'), vi.spyOn(t.svc, 'signEvmTransaction')];
    const plan = (await quickly(t.state().planSatoriSweep()))!;
    expect(plan).toMatchObject({ to: t.me, amountBase: 11n * ONE, transactions: 5, shortfall: null, missingBase: 0n, unread: [] });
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
    // Short enough to type, and never less than is missing.
    const add = plan.shortfall!.match(/^Not enough ETH .* Add (0\.\d{1,8}) ETH\.$/)![1];
    expect(parseAmount(add, 18)).toBeGreaterThanOrEqual(plan.missingBase);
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
