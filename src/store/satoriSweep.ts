// The sweep: all SATORI on the keys of the open account's Evrmore addresses, owed by the airdrop
// or lying there, brought to that account. It sends and pays every transaction, so no key needs ETH.
//
//   PLAN  read afresh, before anything is signed: what lands, in how many transactions, for what
//         fee; which addresses were not read.
//   RUN   claimAirdropForMany for what is owed, then for each key a permit it signs and a
//         transferFrom. planEvmCall simulates and prices each, broadcastEvmPlan signs and sends it.
//
// THE CHAIN SAYS WHERE A RUN IS, never a note of ours. What is owed, held and allowed is read
// before each transaction and decides it, so a run started again does nothing twice; and no
// failure is told before the chain was asked whether the thing happened all the same.

import { loadEvmModules } from '../services/chain/engine';
import { formatAmount, formatListAmount } from '../services/chain/amounts';
import { SATORI_BASE_TOKEN } from '../services/assetNotes';
import { lastSendUnknownText, lastSendWentText } from '../services/chain/unansweredSend';
import type { EvmWalletDataProvider } from '../services/chain/evm/evmProvider';
import type { EvmFeeQuote } from '../services/chain/evm/fees';
import type { EvmNonceTracker } from '../services/chain/evm/nonce';
import type { SatoriPermit } from '../services/chain/evm/satoriSweep';
import type { EvmTxRequest, SignedEvmTx } from '../services/chain/evm/tx';
import type { SatoriEvrKey } from '../services/chain/satoriEvrKeys';
import { planEvmCall, type EvmCallPlan } from './evmCall';
import type { EvmChainInfo } from './evmChains';
import { decoded, readTogether } from './evmReads';
import { EvmSendError, EvmUnansweredSendError, broadcastEvmPlan, revertReason, settleUnansweredEvmSend } from './evmSend';
import { notRead, readSatoriAllotments, type SatoriAllotment } from './satoriAllotments';
import { refuseMovedContracts } from './satoriRewards';

type EvmMods = NonNullable<Awaited<ReturnType<typeof loadEvmModules>>>;

export interface SatoriSweepKey extends SatoriEvrKey {
  /** All of it: what is owed there and what lies there. */
  amountBase: bigint;
}

export interface SatoriSweepPlan {
  chainKey: string;
  walletId: string;
  /** The open account: it pays, and everything lands on it. */
  to: string;
  /** Whom the airdrop still owes: it mints to each of them. */
  owed: string[];
  /** The keys brought in. */
  keys: SatoriSweepKey[];
  /** Not answered in full, so counted nowhere above. Never "nothing there". */
  unread: SatoriEvrKey[];
  /** What lands on `to`. */
  amountBase: bigint;
  transactions: number;
  /** The likely fee of them all, and the most it can come to. */
  feeBase: bigint;
  maxFeeBase: bigint;
  /** The words for the ETH that `to` lacks for `maxFeeBase`. Null where it has enough. */
  shortfall: string | null;
}

export interface SatoriSweepState {
  plan: SatoriSweepPlan | null;
  /** SatoriEvrKeys.unscanned, of the read the last review went by. It outlasts the plan, for the
   *  run's end. */
  unscanned: readonly string[];
  sending: boolean;
  /** Transactions of the run that are through. */
  done: number;
  error: string | null;
  /** The node's own words, where it refused a step: for whoever helps, never for the person alone. */
  reason: string | null;
}

/** A node refused a step, when it was simulated or when it was handed over. Nothing was sent for it, and
 *  no person reads the node's own words, so these are said in their place. */
class StepRefusedError extends EvmSendError {
  constructor(
    chainName: string,
    readonly reason: string,
  ) {
    super('quote-failed', `${chainName} refused this step, and nothing was sent for it. All there is to do is to try again later.`);
    this.name = 'StepRefusedError';
  }
}

/** `err`, or a StepRefusedError where a node's refusal is behind it. */
function plainly(evm: EvmMods, chain: EvmChainInfo, err: unknown): unknown {
  const cause = err instanceof EvmSendError ? err.cause : null;
  if (cause instanceof evm.EvmFeeQuoteError && cause.reason === 'estimate-reverted') {
    return new StepRefusedError(chain.displayName, revertReason(cause.detail ?? ''));
  }
  return cause instanceof evm.EvmRpcError ? new StepRefusedError(chain.displayName, revertReason(cause.message)) : err;
}

/** What is told of a failure. Of a run also what is through, and one thing to do: what the button does,
 *  which is to plan again from what the chain shows. */
export function sweepFailure(err: unknown, run?: { chain: EvmChainInfo; done: number; transactions: number }): { error: string; reason: string | null } {
  const why = err instanceof Error ? err.message : String(err);
  const reason = err instanceof StepRefusedError ? err.reason : null;
  if (!run) return { error: why, reason };
  const { chain, done, transactions } = run;
  const some = done > 0;
  const through = some ? `${done} of ${transactions} transactions are through and stay so. ` : '';
  if (err instanceof EvmUnansweredSendError) {
    const unknown = `${chain.displayName} did not answer, so it is not known yet whether ${some ? 'the next one' : 'this'} was sent.`;
    return { error: `${through}${unknown} Try again to check it${some ? ' and bring the rest' : ''}. Nothing is sent twice.`, reason };
  }
  // Not twice: some of these say it themselves.
  return { error: `${through}${why}${some && !/try again/i.test(why) ? ' Try again to bring the rest.' : ''}`, reason };
}

/** Addresses in one claim: about 5.7 million gas, where Base takes no transaction over 16.7. */
const OWED_A_CLAIM = 100;
/** Gas a step may need, its headroom in it. A permit or a move cannot be simulated before the step it
 *  follows is through, so the plan counts with these, measured on Base and on a fork of it. The token
 *  tells the hub of a move when EITHER side has staked or predicted, so `move` is by how many have:
 *  64,321 for none, up to 236,764 for one and 343,667 for both, where they delegate. */
const GAS = { permit: 100_000n, move: [85_000n, 300_000n, 450_000n] } as const;
const PERMIT_BYTES = 228;
/** Holds no code, so any calldata can be priced against it. Nothing is ever sent there. */
const NOBODY = '0x000000000000000000000000000000000000dEaD';
/** A permit is used by the very next transaction. */
const PERMIT_SECONDS = 600n;

const READS_A_REQUEST = 150;
const POLL_MS = 2_000;
/** Until a transaction is through, and until the node that is read shows it. */
const MINED_WITHIN_MS = 90_000;
const SHOWN_WITHIN_MS = 30_000;
const SIMULATED_WITHIN_MS = 6_000;

const pause = () => new Promise((resolve) => setTimeout(resolve, POLL_MS));

/** What `ask` says once it says something, or null when it has not within `ms`. */
async function until<T>(ms: number, ask: () => Promise<T | null>): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    const said = await ask().catch(() => null);
    if (said !== null || Date.now() >= end) return said;
    await pause();
  }
}

/** The account that pays, before a plan and again before a run: its ETH, once nothing it sent
 *  before is still on its way. What such a transaction does would be planned a second time. */
async function payerBalance(provider: EvmWalletDataProvider, chain: EvmChainInfo, payer: string): Promise<bigint> {
  const evm = (await loadEvmModules())!;
  const fate = await settleUnansweredEvmSend(provider, payer);
  if (fate === 'unknown') throw new EvmSendError('gated', lastSendUnknownText(chain.displayName));
  // Told first, as a new send is (evmSend.ts): settled here, nothing later would say it.
  if (fate === 'sent') throw new EvmSendError('gated', lastSendWentText(chain.displayName));
  let through: bigint, sent: bigint, balance: bigint;
  try {
    [through, sent, balance] = (
      await provider.rpc.batch([
        { method: 'eth_getTransactionCount', params: [payer, 'latest'] },
        { method: 'eth_getTransactionCount', params: [payer, 'pending'] },
        { method: 'eth_getBalance', params: [payer, 'latest'] },
      ])
    ).map((r) => {
      if (!r.ok) throw r.error;
      return evm.fromQuantity(r.result);
    });
  } catch {
    throw new EvmSendError('quote-failed', 'The balance could not be read right now. Try again.');
  }
  if (sent > through) {
    throw new EvmSendError('gated', `Your last transaction on ${chain.displayName} is not through yet. Try again in a moment.`);
  }
  return balance;
}

function shortfallOf(chain: EvmChainInfo, maxFeeBase: bigint, balance: bigint): string | null {
  if (maxFeeBase <= balance) return null;
  const { nativeDecimals, nativeTicker } = chain;
  const upTo = (v: bigint) => `${formatFeeUp(v, nativeDecimals)} ${nativeTicker}`;
  return `Not enough ${nativeTicker} to pay the network fees: they can reach ${upTo(maxFeeBase)}, this account has ${formatListAmount(balance, nativeDecimals)} ${nativeTicker}. Add ${upTo(maxFeeBase - balance)}.`;
}

/** An amount of the chain's coin that must be there, short enough to type: 8 places, rounded UP, so that
 *  who adds what is said has enough. */
export function formatFeeUp(base: bigint, decimals: number): string {
  const step = 10n ** BigInt(Math.max(0, decimals - 8));
  return formatAmount(((base + step - 1n) / step) * step, decimals);
}

/** Reads of the token, each a number. Null for one not answered. */
async function askToken(evm: EvmMods, provider: EvmWalletDataProvider, calls: readonly string[]): Promise<Array<bigint | null>> {
  const out: Array<bigint | null> = [];
  for (let from = 0; from < calls.length; from += READS_A_REQUEST) {
    const some = calls.slice(from, from + READS_A_REQUEST);
    const reads = some.map((data) => ({ to: SATORI_BASE_TOKEN, data }));
    const answers = await readTogether(evm, (batch) => provider.rpc.batch(batch), reads).catch(() => null);
    some.forEach((_, i) => out.push(decoded(answers?.[i], evm.decodeUint256)));
  }
  return out;
}

/** Every address known was read, and none has any: after a run that stopped, all of it came after all. */
export const NO_SATORI_LEFT = 'There is no SATORI left on your Evrmore addresses.';

function nothingToBring(places: number, unread: number): EvmSendError {
  if (unread > 0) return new EvmSendError('quote-failed', `${unread} of your ${places} Evrmore addresses could not be read right now. Try again.`);
  return new EvmSendError('invalid-amount', NO_SATORI_LEFT);
}

/** Null once `left` says the answer is no longer wanted. Throws EvmSendError, whose words are shown. */
export async function planSatoriSweep(args: {
  provider: EvmWalletDataProvider;
  chain: EvmChainInfo;
  walletId: string;
  to: string;
  keys: readonly SatoriEvrKey[];
  left: () => boolean;
}): Promise<SatoriSweepPlan | null> {
  const evm = await loadEvmModules();
  if (!evm) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
  const { provider, chain, walletId, to, left } = args;
  const balance = await payerBalance(provider, chain, to);

  let places: SatoriAllotment[] = [];
  await readSatoriAllotments(provider, args.keys, left, (all) => (places = all));
  if (left()) return null;
  const unread = places.filter(notRead).map(({ path, address }) => ({ path, address }));
  const owed: string[] = [];
  const keys: SatoriSweepKey[] = [];
  for (const { path, address, claimableBase, heldBase } of places) {
    if (claimableBase === null || heldBase === null) continue;
    const amountBase = claimableBase + heldBase;
    if (amountBase === 0n) continue;
    if (claimableBase > 0n) owed.push(address);
    keys.push({ path, address, amountBase });
  }
  if (keys.length === 0) throw nothingToBring(places.length, unread.length);
  if (owed.length > 0) await refuseMovedContracts(evm);

  const price = async (callee: string, data: Uint8Array): Promise<EvmFeeQuote> => {
    const priced: EvmCallPlan = await planEvmCall({ provider, chain, from: to, input: { to: callee, data, value: 0n, description: '' } }).catch((err: unknown) => {
      throw plainly(evm, chain, err);
    });
    if (priced.capRefusal) throw new EvmSendError('fee-cap', priced.capRefusal);
    return priced.quote;
  };
  let feeBase = 0n;
  let maxFeeBase = 0n;
  let claims = 0;
  // A claim follows nothing, so it is simulated as it is: one to a key that has predicted costs more.
  for (let from = 0; from < owed.length; from += OWED_A_CLAIM) {
    const quote = await price(evm.SATORI_REWARD_CONTRACTS.airdrop, evm.encodeClaimAirdropForMany(owed.slice(from, from + OWED_A_CLAIM)));
    feeBase += quote.estimatedTotal;
    maxFeeBase += quote.maxTotal;
    claims++;
  }
  const [toTold, ...ofKeys] = await askToken(evm, provider, [
    evm.encodeHasParticipated(to),
    ...keys.map((key) => evm.encodeHasParticipated(key.address)),
    ...keys.map((key) => evm.encodeAllowance(key.address, to)),
  ]);
  // Not answered: counted as the dearer of the two.
  const sidesTold = (i: number) => [toTold, ofKeys[i]].filter((said) => said !== 0n).length;
  const moveGas = keys.reduce((sum, _, i) => sum + GAS.move[sidesTold(i)], 0n);
  const permits = keys.filter((key, i) => (ofKeys[keys.length + i] ?? 0n) < key.amountBase).length;
  // Bytes no compression shortens: never less than the real ones cost.
  const quote = await price(NOBODY, crypto.getRandomValues(new Uint8Array(PERMIT_BYTES)));
  const [likely, most] =
    quote.fee.type === 'eip1559'
      ? [(quote.baseFeePerGas ?? 0n) + quote.fee.maxPriorityFeePerGas, quote.fee.maxFeePerGas]
      : [quote.fee.gasPrice, quote.fee.gasPrice];
  const permitGas = GAS.permit * BigInt(permits);
  const l1 = quote.l1DataFee * BigInt(permits + keys.length);
  feeBase += (permitGas + moveGas) * likely + l1;
  // The most goes by no flag: one misread would stop the run at the same key on every press.
  maxFeeBase += (permitGas + GAS.move[2] * BigInt(keys.length)) * most + l1;

  return {
    chainKey: chain.key,
    walletId,
    to,
    owed,
    keys,
    unread,
    amountBase: keys.reduce((sum, key) => sum + key.amountBase, 0n),
    transactions: claims + permits + keys.length,
    feeBase,
    maxFeeBase,
    shortfall: shortfallOf(chain, maxFeeBase, balance),
  };
}

interface KeyNow {
  owed: bigint;
  held: bigint;
  allowed: bigint;
  nonce: bigint;
  /** Seconds, by the chain's clock. */
  chainTime: bigint;
}

/** One key in one request, so all of it is of one block. Null when a part was not answered. */
async function keyNow(evm: EvmMods, provider: EvmWalletDataProvider, address: string, spender: string): Promise<KeyNow | null> {
  const answers = await readTogether(evm, (calls) => provider.rpc.batch(calls), [
    { to: evm.SATORI_REWARD_CONTRACTS.airdrop, data: evm.encodeClaimableAirdrop(address) },
    { to: SATORI_BASE_TOKEN, data: evm.encodeBalanceOf(address) },
    { to: SATORI_BASE_TOKEN, data: evm.encodeAllowance(address, spender) },
    { to: SATORI_BASE_TOKEN, data: evm.encodePermitNonces(address) },
    { to: evm.MULTICALL3, data: evm.SATORI_SWEEP_SELECTORS.getCurrentBlockTimestamp },
  ]);
  const values = (answers ?? []).map((answer) => decoded(answer, evm.decodeUint256));
  if (values.length === 0 || values.includes(null)) return null;
  const [owed, held, allowed, nonce, chainTime] = values as bigint[];
  return { owed, held, allowed, nonce, chainTime };
}

type Receipt = { status?: string; gasUsed?: string; effectiveGasPrice?: string; l1Fee?: string };

/** What a transaction has cost, its L1 part with it, or null when its receipt does not say. */
function costOf(evm: EvmMods, { gasUsed, effectiveGasPrice, l1Fee }: Receipt): bigint | null {
  try {
    return evm.fromQuantity(gasUsed) * evm.fromQuantity(effectiveGasPrice) + evm.fromQuantity(l1Fee);
  } catch {
    return null;
  }
}

/**
 * Carry out a reviewed plan. Stops at the first thing that fails, by throwing: `through` has been
 * told of each transaction before it. Gives back the SATORI its own moves brought: a move counts
 * only when its own receipt says it went through, so it can be less than was reviewed. `still` says
 * whether the wallet, account and network that were reviewed are the open ones, and is asked before
 * each signature.
 */
export async function runSatoriSweep(args: {
  provider: EvmWalletDataProvider;
  chain: EvmChainInfo;
  plan: SatoriSweepPlan;
  nonces: EvmNonceTracker;
  allowBroadcast: boolean;
  sign: (request: EvmTxRequest) => SignedEvmTx;
  signPermit: (path: string, permit: SatoriPermit) => string;
  still: () => boolean;
  through: () => void;
}): Promise<bigint> {
  const evm = await loadEvmModules();
  if (!evm) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
  const { provider, chain, plan, still, through } = args;
  const { to } = plan;
  const mustBeOpen = () => {
    if (!still()) throw new EvmSendError('gated', 'The wallet was locked or another one was opened.');
  };
  // Before the first signature: a permit is one too, and broadcastEvmPlan does not see it made.
  if (!args.allowBroadcast) throw new EvmSendError('gated', 'Broadcast is disabled. Live sending must be explicitly armed (mainnet safety gate).');
  const shortfall = shortfallOf(chain, plan.maxFeeBase, await payerBalance(provider, chain, to));
  if (shortfall) throw new EvmSendError('insufficient', shortfall);

  /** What the steps so far have cost. One with no receipt to go by counts as the most it could. */
  let spent = 0n;
  /** A step that came about with no receipt of ours to show for it. */
  const unseen = () => (through(), false);
  /** One transaction, seen through: true where its own receipt says it went through. `happened` asks
   *  the chain for what it is to bring about: before a failure is told, and after a success, since a
   *  node can be behind its own receipt. */
  const send = async (call: { to: string; data: Uint8Array; description: string }, happened: () => Promise<boolean>) => {
    const didHappen = () => until(0, async () => (await happened()) || null);
    // Asked again for a little while: the node that simulates may be behind the one that was read.
    let refusal: unknown;
    const planned = await until(SIMULATED_WITHIN_MS, () =>
      planEvmCall({ provider, chain, from: to, input: { ...call, value: 0n } }).catch((err: unknown) => {
        refusal = err;
        return null;
      }),
    );
    if (!planned) {
      if (await didHappen()) return unseen();
      throw plainly(evm, chain, refusal);
    }
    const most = planned.quote.maxTotal;
    if (spent + most > plan.maxFeeBase) throw new EvmSendError('fee-cap', 'The network fee rose above the one you reviewed.');
    spent += most;
    let txid: string;
    try {
      ({ txid } = await broadcastEvmPlan({
        provider,
        plan: planned,
        nonces: args.nonces,
        sign: (request) => {
          mustBeOpen();
          return args.sign(request);
        },
        allowBroadcast: args.allowBroadcast,
      }));
    } catch (err) {
      if (!(err instanceof EvmUnansweredSendError)) {
        if (await didHappen()) return unseen();
        throw plainly(evm, chain, err);
      }
      txid = err.txid;
      const fate = await until(SHOWN_WITHIN_MS, async () => {
        const said = await settleUnansweredEvmSend(provider, to, txid);
        return said === 'unknown' ? null : (said ?? 'sent');
      });
      if (fate !== 'sent') {
        if (await didHappen()) return unseen();
        throw fate === null ? err : new EvmSendError('broadcast-failed', `${chain.displayName} did not take the transaction.`);
      }
    }
    const receipt = await until(MINED_WITHIN_MS, async () => {
      const said = await provider.rpc.call<Receipt | null>('eth_getTransactionReceipt', [txid]);
      return said?.status ? said : null;
    });
    if (receipt) spent += (costOf(evm, receipt) ?? most) - most;
    if (receipt?.status !== '0x1') {
      if (await didHappen()) return unseen();
      throw receipt === null
        ? new EvmSendError('maybe-sent', `${chain.displayName} has not confirmed the transaction yet.`)
        : new EvmSendError('broadcast-failed', `${chain.displayName} refused the transaction.`);
    }
    through();
    if (!(await until(SHOWN_WITHIN_MS, async () => (await happened()) || null))) {
      throw new EvmSendError('quote-failed', `${chain.displayName} does not show the last transaction yet.`);
    }
    return true;
  };

  const stillOwed = async (users: readonly string[]): Promise<string[] | null> => {
    const reads = users.map((user) => ({ to: evm.SATORI_REWARD_CONTRACTS.airdrop, data: evm.encodeClaimableAirdrop(user) }));
    const answers = await readTogether(evm, (calls) => provider.rpc.batch(calls), reads);
    const amounts = users.map((_, i) => decoded(answers?.[i], evm.decodeUint256));
    return amounts.includes(null) ? null : users.filter((_, i) => amounts[i]! > 0n);
  };
  const unreadable = () => new EvmSendError('quote-failed', `${chain.displayName} could not be read right now.`);

  for (let from = 0; from < plan.owed.length; from += OWED_A_CLAIM) {
    mustBeOpen();
    const users = await until(SHOWN_WITHIN_MS, () => stillOwed(plan.owed.slice(from, from + OWED_A_CLAIM)));
    if (!users) throw unreadable();
    if (users.length === 0) continue;
    await send(
      {
        to: evm.SATORI_REWARD_CONTRACTS.airdrop,
        data: evm.encodeClaimAirdropForMany(users),
        description: 'Claim the airdrop of your Evrmore addresses, each to its own address.',
      },
      async () => (await stillOwed(users))?.length === 0,
    );
  }

  let brought = 0n;
  for (const { path, address } of plan.keys) {
    mustBeOpen();
    // One still owed is read by a node that has not seen the claim: what it says is held is too little.
    const now = await until(SHOWN_WITHIN_MS, async () => {
      const read = await keyNow(evm, provider, address, to);
      return read?.owed === 0n ? read : null;
    });
    if (!now) throw unreadable();
    const value = now.held;
    if (value === 0n) continue;
    if (now.allowed < value) {
      const permit: SatoriPermit = { owner: address, value, nonce: now.nonce, deadline: now.chainTime + PERMIT_SECONDS };
      mustBeOpen();
      await send(
        {
          to: SATORI_BASE_TOKEN,
          data: evm.encodeSatoriPermit(to, permit, args.signPermit(path, permit)),
          description: 'Let this account take the SATORI of one of your Evrmore addresses.',
        },
        async () => ((await keyNow(evm, provider, address, to))?.allowed ?? 0n) >= value,
      );
    }
    const moved = await send(
      {
        to: SATORI_BASE_TOKEN,
        data: evm.encodeTransferFrom(address, to, value),
        description: 'Bring the SATORI of one of your Evrmore addresses to this account.',
      },
      async () => {
        const read = await keyNow(evm, provider, address, to);
        return read !== null && read.held < value;
      },
    );
    if (moved) brought += value;
  }
  return brought;
}
