// The sweep when things go wrong: an answer lost, a run cut off and pressed again, a node that is behind
// or wrong, a wallet left in between. Whatever happens, each thing is done once. Same fake Base.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
}));

import { privateKeyToEvmKey, signTx } from '../services/chain/evm';
import { ONE, fakeTime, openSweepWallet, quickly, type SweepWallet } from '../test/satoriSweepWallet';
import type { SatoriClaimPlan } from './satoriRewards';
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
  // Two keys: a claim, and a permit and a move for each. Five transactions.
  chain.owe(t.key('0/0'), 5n * ONE);
  chain.owe(t.key('0/2'), 7n * ONE);
  chain.hold(t.key('0/2'), 2n * ONE);
  fakeTime();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ALL = ['claim', 'permit', 'move', 'permit', 'move'];
const kinds = () => chain.mined.map((tx) => tx.kind);
/** Everything arrived, each thing done once. */
function allOnce() {
  expect(kinds()).toEqual(ALL);
  expect(chain.held(me)).toBe(14n * ONE);
}

describe('cut off, then pressed again', () => {
  // The node takes the transaction and the network is gone before its receipt is read, so it is not
  // counted as through; the chain knows better, and the next press asks the chain.
  it.each([
    [1, 'the claim', /^Base has not confirmed the transaction yet\.$/],
    [2, 'a permit', /^1 of 5 transactions are through and stay so\. Base has not confirmed/],
    [3, 'a move', /^2 of 5 transactions/],
    [4, 'the last permit', /^3 of 5 transactions/],
  ])('right after transaction %i, %s: says what is through, and goes on with the rest', async (count, _name, words) => {
    chain.onMined = (_tx, n) => {
      if (n === count) t.w.node.offline = true;
    };
    await expect(t.press()).rejects.toThrow(words);
    expect(t.sweep()).toMatchObject({ plan: null, sending: false, done: count - 1 });
    expect(t.sweep().error).toMatch(words);
    expect(chain.mined).toHaveLength(count);

    t.w.node.offline = false;
    const plan = await t.press();
    expect(plan.transactions).toBe(5 - count);
    allOnce();
  });

  it('a transaction that reverts stops it there', async () => {
    chain.onMined = (_tx, n) => {
      if (n === 2) chain.revertNext = true;
    };
    await expect(t.press()).rejects.toThrow(/^2 of 5 transactions .* refused the transaction/);
    expect(chain.mined).toHaveLength(3);
    await t.press();
    expect(chain.held(me)).toBe(14n * ONE);
    expect(chain.of('permit')).toHaveLength(2);
  });

  it('waits for a transaction still on its way, and plans nothing beside it', async () => {
    chain.holdsBack = true;
    await expect(t.press()).rejects.toThrow(/has not confirmed the transaction yet/);
    expect(await quickly(t.state().planSatoriSweep())).toBeNull();
    expect(t.sweep().error).toMatch(/is not through yet/);
    chain.holdsBack = false;
    chain.mine();
    await t.press();
    allOnce();
  });
});

describe('an answer lost', () => {
  it.each([true, 'before'] as const)('is looked up before a word is said, and nothing is sent twice (lost: %s)', async (how) => {
    // Each transaction in turn: the claim, then the first permit, then the first move.
    chain.onMined = (_tx, n) => {
      if (n < 3) t.w.node.lost = how;
    };
    t.w.node.lost = how;
    const back = setInterval(() => (t.w.node.lost = false), 700);
    await t.press().finally(() => clearInterval(back));
    allOnce();
    expect(t.w.node.taken).toHaveLength(5);
    expect(t.sweep().error).toBeNull();
  });

  it('never answered at all: it is not said to have failed, and pressing again sends nothing twice', async () => {
    chain.onMined = (_tx, n) => {
      if (n === 1) t.w.node.offline = true;
    };
    t.w.node.lost = true;
    await expect(t.press()).rejects.toThrow(/not known yet whether this was sent/);
    t.w.node.lost = false;
    t.w.node.offline = false;
    await t.press();
    allOnce();
  });

  it('a refusal for what is done all the same is no failure', async () => {
    chain.onMined = (_tx, n) => {
      if (n === 1) chain.refuseAfterMining = 'nonce too low';
    };
    await t.press();
    allOnce();
  });
});

describe('a node behind its own receipt', () => {
  it('is waited for: no permit is signed twice, none for less than the claim brought', async () => {
    chain.behind = 3;
    await t.press();
    allOnce();
    expect(chain.of('permit').map((tx) => tx.value)).toEqual([5n * ONE, 9n * ONE]);
  });

  it('among others that are not: a key it still shows as owed is not taken for empty, and none is left out', async () => {
    chain.freshFirst = 1;
    chain.behind = 2;
    await t.press();
    allOnce();
  });
});

describe('what stops it', () => {
  it.each([1, 2, 3])('a transaction signed by another account is not sent: number %i', async (count) => {
    const other = privateKeyToEvmKey(new Uint8Array(32).fill(7)).privateKey;
    const real = t.svc.signEvmTransaction.bind(t.svc);
    vi.spyOn(t.svc, 'signEvmTransaction').mockImplementation((r) => (chain.mined.length === count - 1 ? signTx(r, other) : real(r)));
    await expect(t.press()).rejects.toThrow(/account changed/);
    expect(chain.mined).toHaveLength(count - 1);
  });

  it('SATORI locked since the review, by the chain\'s clock: no permit is signed for it', async () => {
    await t.state().planSatoriSweep();
    chain.lock(t.key('0/2'), 0n);
    t.state().arm(true);
    await expect(quickly(t.state().confirmSatoriSweep())).rejects.toThrow(/^3 of 5 .* locked until/);
    expect(chain.of('permit').map((tx) => tx.owner)).toEqual([t.key('0/0')]);
  });

  it('a fee above the one reviewed', async () => {
    await t.state().planSatoriSweep();
    chain.baseFee *= 20n;
    const sign = vi.spyOn(t.svc, 'signEvmTransaction');
    t.state().arm(true);
    await expect(quickly(t.state().confirmSatoriSweep())).rejects.toThrow(/fee rose above/);
    expect(sign).not.toHaveBeenCalled();
  });

  it('is one at a time: no second sweep, and no claim of the card beside it', async () => {
    await t.state().planSatoriSweep();
    const held = t.w.node.holdNext('eth_sendRawTransaction');
    t.state().arm(true);
    const run = t.state().confirmSatoriSweep();
    await held.asked;
    await expect(t.state().confirmSatoriSweep()).rejects.toThrow(/already being sent/);
    // The claim of today's card, priced meanwhile.
    t.store.setState((s) => ({ satoriRewards: { ...s.satoriRewards, plan: { chainKey: 'base', from: t.me } as SatoriClaimPlan } }));
    await expect(t.state().confirmSatoriClaim()).rejects.toThrow(/already being sent/);
    held.release();
    await quickly(run);
    allOnce();
  });

  it('one Confirm arms one run: nothing is left armed while it goes', async () => {
    chain.onMined = () => expect(t.svc.allowBroadcast).toBe(false);
    await t.press();
    allOnce();
  });
});

// Last: these leave the wallet they were given.
describe('the wallet left', () => {
  it('another account opened while the plan was read: its answer is dropped', async () => {
    const held = t.w.node.holdNext('eth_estimateGas');
    const planning = t.state().planSatoriSweep();
    await held.asked;
    await t.state().addEvmAccount();
    await t.until(() => expect(t.state().address).not.toBe(t.me));
    held.release();
    expect(await quickly(planning)).toBeNull();
    expect(t.sweep().plan).toBeNull();
    expect(t.sweep().error).toBeNull();
  });

  it('a plan is held to the account reviewed, and a run stops when another is opened', async () => {
    const first = t.state().address;
    const plan = await t.state().planSatoriSweep();
    expect(plan!.to).toBe(first);
    const before = t.svc.activeWalletId()!;
    let opened: Promise<void> | null = null;
    chain.onMined = (_tx, n) => {
      if (n === 1) opened = t.state().addEvmAccount().then(() => undefined);
    };
    const signs = vi.spyOn(t.svc, 'signSatoriPermit');
    chain.behind = 6;
    t.state().arm(true);
    await expect(quickly(t.state().confirmSatoriSweep())).rejects.toThrow(/another one was opened/);
    await opened;
    expect(kinds()).toEqual(['claim']);
    expect(signs).not.toHaveBeenCalled();

    // The plan of one account under another.
    await t.state().switchWallet(before);
    await t.until(() => expect(t.state().address).toBe(first));
    chain.behind = 0;
    chain.onMined = () => {};
    const again = (await t.state().planSatoriSweep())!;
    t.store.setState((s) => ({ satoriRewards: { ...s.satoriRewards, sweep: { ...s.satoriRewards.sweep, plan: { ...again, to: `0x${'11'.repeat(20)}` } } } }));
    t.state().arm(true);
    await expect(t.state().confirmSatoriSweep()).rejects.toThrow(/account changed since/);
    expect(kinds()).toEqual(['claim']);
  });

  it('locked in between, it stops before the next signature', async () => {
    chain.onMined = (_tx, n) => {
      if (n === 1) t.state().lock();
    };
    await expect(t.press()).rejects.toThrow(/locked/);
    expect(kinds()).toEqual(['claim']);
  });
});
