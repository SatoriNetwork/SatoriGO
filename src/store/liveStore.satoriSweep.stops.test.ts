// The sweep when things go wrong: an answer lost, a run cut off and pressed again, a node that is behind
// or wrong, a wallet left in between. Whatever happens, each thing is done once. Same fake Base.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The read of the Evrmore addresses is the Android app's alone (liveStore.ts).
vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  isAndroid: true,
}));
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
const REFUSED = 'Base refused this step, and nothing was sent for it. All there is to do is to try again later.';
const WENT = 'Your last transaction on Base was sent. Check Activity before you send another.';
const kinds = () => chain.mined.map((tx) => tx.kind);
/** The press that learns an unanswered transaction went says so, and sends nothing: `taken` stay the only ones. */
async function toldItWent(taken: number) {
  await expect(t.press()).rejects.toThrow(WENT);
  expect(t.w.node.taken).toHaveLength(taken);
}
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
    // One instruction, and it is what the button does.
    const words = 'Base did not answer, so it is not known yet whether this was sent. Try again to check it. Nothing is sent twice.';
    await expect(t.press()).rejects.toThrow(words);
    expect(t.sweep()).toMatchObject({ error: words, reason: null });
    t.w.node.lost = false;
    t.w.node.offline = false;
    await toldItWent(1);
    await t.press();
    allOnce();
  });

  it('never answered after some are through: what is through is said too, and still one thing to do', async () => {
    chain.onMined = (_tx, n) => {
      if (n === 3) t.w.node.lost = t.w.node.offline = true;
    };
    await expect(t.press()).rejects.toThrow();
    expect(t.sweep().error).toBe(
      '2 of 5 transactions are through and stay so. Base did not answer, so it is not known yet whether the next one was sent. ' +
        'Try again to check it and bring the rest. Nothing is sent twice.',
    );
    t.w.node.lost = false;
    t.w.node.offline = false;
    await toldItWent(3);
    await t.press();
    allOnce();
  });

  it('its fate still not known when the next step is due: one thing to do there too', async () => {
    chain.onMined = (_tx, n) => {
      if (n === 2) t.w.node.lost = true;
    };
    await expect(t.press()).rejects.toThrow(/^2 of 5 .* not known yet whether your last transaction on Base was sent/);
    expect(t.sweep().error!.match(/again/gi)).toHaveLength(1);
    t.w.node.lost = false;
    await toldItWent(2);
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

describe('another send of the account, its answer lost, and found sent by the sweep', () => {
  /** ETH sent from the open account: the node takes it, and its answer never arrives. */
  async function lostSend() {
    await quickly(t.state().quoteEvmSend({ assetId: 'ETH', to: `0x${'11'.repeat(20)}`, amountText: '0.001' }));
    t.state().arm(true);
    t.w.node.lost = true;
    await expect(quickly(t.state().confirmEvmSend())).rejects.toThrow(/not known yet whether this was sent/);
    t.w.node.lost = false;
  }

  it('at the review: told once, and asked again it plans', async () => {
    await lostSend();
    const sign = vi.spyOn(t.svc, 'signEvmTransaction');
    expect(await quickly(t.state().planSatoriSweep())).toBeNull();
    expect(t.sweep().error).toBe(WENT);
    expect(sign).not.toHaveBeenCalled();
    expect(await quickly(t.state().planSatoriSweep())).not.toBeNull();
  });

  it('at Confirm, the send made since the review: told, and nothing is signed on that press', async () => {
    await quickly(t.state().planSatoriSweep());
    await lostSend();
    const [sign, permit] = [vi.spyOn(t.svc, 'signEvmTransaction'), vi.spyOn(t.svc, 'signSatoriPermit')];
    t.state().arm(true);
    await expect(quickly(t.state().confirmSatoriSweep())).rejects.toThrow(WENT);
    expect(sign).not.toHaveBeenCalled();
    expect(permit).not.toHaveBeenCalled();
    await t.press();
    expect(kinds()).toEqual(['other', ...ALL]);
  });
});

describe('a node behind its own receipt', () => {
  it('is waited for: no permit is signed twice, none for less than the claim brought', async () => {
    chain.behind = 3;
    await t.press();
    allOnce();
    expect(chain.of('permit').map((tx) => tx.value)).toEqual([5n * ONE, 9n * ONE]);
  });

  it('for longer than a simulation is asked again: the next step waits until the last one shows', async () => {
    // One read every 2 s: 16 s, where a refused simulation is given up after 6 and a step not shown after 30.
    chain.behind = 8;
    await t.press();
    allOnce();
  });

  it('among others that are not: a key it still shows as owed is not taken for empty, and none is left out', async () => {
    chain.freshFirst = 1;
    chain.behind = 2;
    await t.press();
    allOnce();
  });
});

describe('done by someone else since the review', () => {
  it('every address of a claim claimed: none is sent for nobody, and the run ends whole', async () => {
    await quickly(t.state().planSatoriSweep());
    // Anyone may claim for another: what was owed lies on the keys now.
    for (const who of [t.key('0/0'), t.key('0/2')]) {
      chain.hold(who, chain.held(who) + chain.owed(who));
      chain.owe(who, 0n);
    }
    t.state().arm(true);
    await quickly(t.state().confirmSatoriSweep());
    expect(t.w.node.taken).toHaveLength(4);
    expect(kinds()).toEqual(ALL.slice(1));
    expect(chain.held(me)).toBe(14n * ONE);
    expect(t.sweep()).toMatchObject({ sending: false, error: null, done: 4 });
  });

  it('a key emptied before its turn: no transfer of nothing is sent, and the run goes on to the next', async () => {
    chain.onMined = (_tx, n) => {
      if (n === 1) chain.hold(t.key('0/0'), 0n);
    };
    await t.press();
    expect(t.w.node.taken).toHaveLength(3);
    expect(kinds()).toEqual(['claim', 'permit', 'move']);
    expect(chain.held(me)).toBe(9n * ONE);
    expect(t.sweep()).toMatchObject({ sending: false, error: null, done: 3 });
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

  it.each([
    ['permit', 1],
    ['move', 2],
  ] as const)('a %s the token refuses when it is simulated: no transaction is signed for it or after it, and the next press goes on', async (kind, through) => {
    chain.refuses = kind;
    const [sign, permit] = [vi.spyOn(t.svc, 'signEvmTransaction'), vi.spyOn(t.svc, 'signSatoriPermit')];
    await expect(t.press()).rejects.toThrow();
    // The node's own words are kept apart: they are for whoever helps.
    expect(t.sweep().error).toBe(`${through} of 5 transactions are through and stay so. ${REFUSED}`);
    expect(t.sweep().reason).toMatch(/execution reverted: not now/);
    expect(t.sweep()).toMatchObject({ plan: null, sending: false, done: through });
    expect(sign).toHaveBeenCalledTimes(through);
    // The first key's, which has to be made to be simulated. None for the key behind it.
    expect(permit).toHaveBeenCalledTimes(1);
    expect(kinds()).toEqual(ALL.slice(0, through));

    chain.refuses = null;
    const plan = await t.press();
    expect(plan.transactions).toBe(5 - through);
    allOnce();
  });

  it('a claim the airdrop refuses when the plan simulates it: said the same way, and the next plan forgets it', async () => {
    chain.refuses = 'claim';
    expect(await quickly(t.state().planSatoriSweep())).toBeNull();
    expect(t.sweep()).toMatchObject({ error: REFUSED });
    expect(t.sweep().reason).toMatch(/execution reverted: not now/);
    chain.refuses = null;
    await quickly(t.state().planSatoriSweep());
    expect(t.sweep()).toMatchObject({ error: null, reason: null });
  });

  it('a transaction the node will not take: said the same way', async () => {
    t.w.node.refuseNext = 'transaction underpriced';
    await expect(t.press()).rejects.toThrow(REFUSED);
    expect(t.sweep().reason).toMatch(/transaction underpriced/);
    await t.press();
    allOnce();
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
    // Gathered, and checked after: what throws in there is taken for an answer lost.
    const armed: boolean[] = [];
    chain.onMined = () => armed.push(t.svc.allowBroadcast);
    await t.press();
    allOnce();
    expect(armed).toEqual(ALL.map(() => false));
  });
});

describe('the fee reviewed is the most a run may cost', () => {
  let most: bigint;
  /** Reviewed with every side having predicted: each move then costs near what the plan allows for one. */
  async function reviewed() {
    for (const who of [me, t.key('0/0'), t.key('0/2')]) chain.told.add(who);
    most = (await quickly(t.state().planSatoriSweep()))!.maxFeeBase;
    t.state().arm(true);
  }
  const confirm = () => quickly(t.state().confirmSatoriSweep());
  afterEach(() => expect(chain.spent).toBeLessThanOrEqual(most));

  it('the price up by half since: what is through counts as what it cost, and the run ends whole', async () => {
    await reviewed();
    chain.baseFee = (chain.baseFee * 3n) / 2n;
    await confirm();
    allOnce();
  });

  it('a step with no receipt to go by counts as the most it could cost', async () => {
    await reviewed();
    chain.baseFee = (chain.baseFee * 3n) / 2n;
    chain.onMined = () => (chain.refuseAfterMining = 'nonce too low');
    await expect(confirm()).rejects.toThrow(/^3 of 5 .* fee rose above/);
    expect(chain.mined).toHaveLength(3);
  });

  it('up far more in the middle: it stops before the signature that could pass it, and the next review goes on', async () => {
    await reviewed();
    chain.onMined = (_tx, n) => {
      if (n === 2) chain.baseFee *= 4n;
    };
    const sign = vi.spyOn(t.svc, 'signEvmTransaction');
    await expect(confirm()).rejects.toThrow(/^2 of 5 .* fee rose above/);
    expect(sign).toHaveBeenCalledTimes(2);
    const { spent } = chain;
    most = spent + (await t.press()).maxFeeBase;
    allOnce();
  });

  it('the L1 part of what is through counts too', async () => {
    chain.l1Fee = 10n ** 14n;
    await reviewed();
    chain.onMined = (_tx, n) => {
      if (n === 1) chain.l1Fee *= 3n;
    };
    await expect(confirm()).rejects.toThrow(/^2 of 5 .* fee rose above/);
    expect(chain.mined).toHaveLength(2);
  });
});

describe('what the Rewards screen holds of the addresses', () => {
  const places = () => t.state().satoriRewards.allotments?.places ?? [];

  it('is read again after a run; what was read before it is not told as still there when that fails', async () => {
    await quickly(t.state().refreshSatoriRewards());
    await quickly(vi.waitFor(() => expect(places().filter((p) => p.outcome === 'something')).toHaveLength(2)));
    chain.onMined = (_tx, n) => {
      if (n === 5) chain.spoil = () => true;
    };
    await expect(t.press()).rejects.toThrow();
    await quickly(vi.waitFor(() => expect(places()).toHaveLength(6)));
    expect(places().map((p) => p.outcome)).toEqual(places().map(() => 'unanswered'));
  });

  it('a read begun before the run ended, and answered after it, puts back nothing that has come', async () => {
    await quickly(t.state().refreshSatoriRewards());
    await quickly(vi.waitFor(() => expect(places().filter((p) => p.outcome === 'something')).toHaveLength(2)));
    // The node answers it now, with everything still there. The answer arrives when the run is over.
    const late = t.w.node.holdNext('eth_call');
    const reading = t.state().refreshSatoriAllotments();
    await late.asked;
    // The read that follows a run asks other things first: it has not come to the addresses yet.
    const { refreshSatoriRewards } = t.state();
    let next = () => {};
    const waits = new Promise<void>((resolve) => (next = resolve));
    t.store.setState({ refreshSatoriRewards: () => waits.then(refreshSatoriRewards) });
    await t.press();
    late.release();
    await quickly(reading);
    // And then has no answer for them, which would keep what was last read.
    chain.spoil = () => true;
    next();
    await quickly(vi.waitFor(() => expect(places()).toHaveLength(6)));
    t.store.setState({ refreshSatoriRewards });
    expect(places().map((p) => [p.claimableBase, p.heldBase])).toEqual(places().map(() => [null, null]));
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

  it('locked and opened again while a step is waited for, it stops too, and until then the next press is told to wait', async () => {
    expect(await t.state().unlock('')).toBe(true);
    await t.until(() => expect(t.state().address).toBeTruthy());
    chain.owe(t.key('0/0'), 5n * ONE);
    const permit = vi.spyOn(t.svc, 'signSatoriPermit');
    await quickly(t.state().planSatoriSweep());
    // The claim's receipt is kept back: the run is still waiting for it, however long the unlock takes.
    const held = t.w.node.holdNext('eth_getTransactionReceipt');
    t.state().arm(true);
    let over = false;
    const run = t.state().confirmSatoriSweep().finally(() => (over = true));
    await quickly(held.asked);
    t.state().lock();
    expect(await t.state().unlock('')).toBe(true);
    expect(over).toBe(false);
    expect(await quickly(t.state().planSatoriSweep())).toBeNull();
    expect(t.sweep().error).toBe('What you started before is still being sent. Try again in a moment.');
    held.release();
    await expect(quickly(run)).rejects.toThrow(/locked/);
    expect(permit).not.toHaveBeenCalled();
    expect(kinds()).toEqual(['claim']);
  });

  // Opened again, the wallet can sign: only the run itself keeps it from that.
  it('locked and opened again while the fee of a step is asked: that step is not signed', async () => {
    const sign = vi.spyOn(t.svc, 'signEvmTransaction');
    await quickly(t.state().planSatoriSweep());
    const held = t.w.node.holdNext('eth_estimateGas');
    t.state().arm(true);
    const run = t.state().confirmSatoriSweep();
    await quickly(held.asked);
    t.state().lock();
    expect(await t.state().unlock('')).toBe(true);
    held.release();
    await expect(quickly(run)).rejects.toThrow(/locked/);
    expect(sign).not.toHaveBeenCalled();
    expect(t.w.node.taken).toEqual([]);
  });

  it('locked and opened again while a key is read: no permit is signed for it', async () => {
    // Nothing owed, so no claim: the first read after Confirm is the first key's.
    chain.now.owed.clear();
    chain.hold(t.key('0/0'), 5n * ONE);
    const permit = vi.spyOn(t.svc, 'signSatoriPermit');
    await quickly(t.state().planSatoriSweep());
    const held = t.w.node.holdNext('eth_call');
    t.state().arm(true);
    const run = t.state().confirmSatoriSweep();
    await quickly(held.asked);
    t.state().lock();
    expect(await t.state().unlock('')).toBe(true);
    held.release();
    await expect(quickly(run)).rejects.toThrow(/locked/);
    expect(permit).not.toHaveBeenCalled();
    expect(t.w.node.taken).toEqual([]);
  });
});
