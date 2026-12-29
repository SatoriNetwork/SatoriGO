// The EVM send path (phase 3): plan, then broadcast. One builder, every caller.
//
// the EVM engine design notes, section 10, lesson 3: transactions are built HERE,
// never in a screen. The send screen hands over text (recipient, amount, which
// asset, which fee level) and gets back a plan it can only display and confirm.
// When the dApp surface arrives (phase 5) it becomes a second SOURCE of the same
// EvmTxRequest, not a second builder.
//
// The order inside broadcastEvmPlan is the order that keeps funds safe:
//   gate  -> caps -> nonce -> sign -> eth_sendRawTransaction -> nonce.sent()
// and any failure before the node accepted the bytes releases the nonce.
//
// Everything EVM is reached through loadEvmModules() (the build flag). The
// type-only imports below are erased at compile time.

import { loadEvmModules } from '../services/chain/engine';
import { formatAmount, parseAmount } from '../services/chain/amounts';
import { lastSendUnknownText, lastSendWentText, unansweredSendText } from '../services/chain/unansweredSend';
import { displaySymbol } from '../services/displaySymbol';
import { SATORI_BASE_TOKEN } from '../services/assetNotes';
import type { EvmWalletDataProvider } from '../services/chain/evm/evmProvider';
import type { EvmFeeLevel, EvmFeeQuote } from '../services/chain/evm/fees';
import type { SatoriLock } from '../services/chain/evm/satoriRewards';
import type { EvmTxRequest, SignedEvmTx } from '../services/chain/evm/tx';
import type { EvmNonceReservation, EvmNonceTracker } from '../services/chain/evm/nonce';
import type { EvmChainInfo } from './evmChains';
import type { LiveAssetBalance } from '../services/chain/electrumProvider';

/** What the user is sending: the chain's coin, or an ERC-20 by CONTRACT. */
export type EvmSendAsset =
  | { kind: 'native'; ticker: string; decimals: number }
  /** `sharedName`: another listed token has this one's name, so no balance row (they carry the
   *  name only) is read for it, and Review says the contract. */
  | { kind: 'token'; address: string; symbol: string; decimals: number; sharedName?: true };

export interface EvmSendInput {
  to: string;
  /** As typed. Parsed exactly at the asset's decimals, never through a float. */
  amountText: string;
  /** The chain's native ticker (e.g. 'ETH'), or a token CONTRACT address. */
  assetId: string;
  level?: EvmFeeLevel;
}

export interface EvmSendPlan {
  chainKey: string;
  chainId: number;
  from: string;
  /** EIP-55 form of the recipient. */
  to: string;
  asset: EvmSendAsset;
  amountBase: bigint;
  amountText: string;
  level: EvmFeeLevel;
  /** Every level, so switching in the UI needs no new quote (the gas estimate
   *  and the fee market are the same for all three). */
  quotes: Record<EvmFeeLevel, EvmFeeQuote>;
  /** The quote for `level`. */
  quote: EvmFeeQuote;
  /** The transaction to sign, minus the nonce, which is reserved at broadcast. */
  unsigned: Omit<EvmTxRequest, 'nonce'>;
  /** Null when the balances cover amount + worst-case fee; else the reason. */
  shortfall: string | null;
  /** Fee-cap verdict for `level`: null when within caps, else the refusal text.
   *  A capped plan can be displayed but never broadcast. */
  capRefusal: string | null;
}

/** The plan's refusal of the recipient, for a screen to draw at the address. */
export const EVM_BAD_ADDRESS = 'Enter a valid EVM address: 0x followed by 40 hex characters (mixed case must carry a valid checksum).';

/** An address with none of the chain's coin pays no fee: a plan's refusal, and a screen's words before one. */
export const evmNoFeeText = (chain: EvmChainInfo) =>
  `This address has no ${chain.nativeTicker} on ${chain.displayName} to pay the network fee. Send it a little ${chain.nativeTicker} first.`;

export class EvmSendError extends Error {
  readonly code:
    | 'no-engine'
    | 'invalid-address'
    | 'invalid-amount'
    | 'unknown-asset'
    | 'quote-failed'
    | 'insufficient'
    | 'fee-cap'
    | 'gated'
    | 'locked'
    | 'broadcast-failed'
    | 'maybe-sent';
  constructor(code: EvmSendError['code'], message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'EvmSendError';
    this.code = code;
  }
}

/** A node's revert text, without the raw ABI-encoded error data it appends
 *  ("…: 0x08c379a0000…" is the same message again, as bytes): the words are
 *  what the user can act on (e.g. a token's "Transfer amount exceeds the
 *  maxTxAmount", its own per-transaction limit). */
export function revertReason(detail: string): string {
  return detail.replace(/:?\s*0x[0-9a-fA-F]{8,}(\.\.\.)?(\s*\(\d+ chars\))?\s*$/, '').trim();
}

/** The SATORI token's lock on `address`, read from the contract now. */
export async function readSatoriLock(provider: EvmWalletDataProvider, address: string): Promise<SatoriLock | null> {
  const evm = await loadEvmModules();
  if (!evm) return null;
  const result = await provider.rpc.call<string>('eth_call', [
    { to: SATORI_BASE_TOKEN, data: evm.encodeTransferLockedUntil(address) },
    'latest',
  ]);
  return evm.satoriLockOf(evm.decodeUint256(result as string), Date.now());
}

/** The lock's words for a screen, or null when it no longer holds anything. */
export function satoriLockText(lock: SatoriLock | null | undefined, nowMs = Date.now()): string | null {
  if (!lock || lock.kind === 'free') return null;
  if (lock.kind === 'delegated') return 'All SATORI on this address is locked while it is delegated on-chain.';
  if (lock.freeAtMs <= nowMs) return null;
  const when = new Date(lock.freeAtMs).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return `All SATORI on this address is locked until ${when}.`;
}

/** Refuse before quoting: left to the node, this is only an opaque revert.
 *  A failed read refuses nothing, the simulation still stands behind it. */
export async function refuseLockedSatori(provider: EvmWalletDataProvider, from: string): Promise<void> {
  const text = satoriLockText(await readSatoriLock(provider, from).catch(() => null));
  if (text) throw new EvmSendError('locked', `${text} It cannot be sent until the lock ends.`);
}

/** Resolve `assetId` against the chain and the balances on screen. */
export function resolveEvmSendAsset(
  chain: EvmChainInfo,
  assetId: string,
  assets: readonly LiveAssetBalance[],
  isAddress: (s: string) => boolean,
  /** The tokens the account lists besides the chain's defaults: added, or found and vouched for. */
  extraTokens: ReadonlyArray<{ address: string; symbol?: string; decimals?: number }> = [],
): EvmSendAsset | null {
  if (assetId.toUpperCase() === chain.nativeTicker.toUpperCase()) {
    return { kind: 'native', ticker: chain.nativeTicker, decimals: chain.nativeDecimals };
  }
  if (!isAddress(assetId)) return null;
  const lower = assetId.toLowerCase();
  const listed = [...chain.defaultTokens, ...extraTokens];
  const known = listed.find((t) => t.address.toLowerCase() === lower) ?? null;
  const upper = (s?: string) => s?.trim().toUpperCase();
  const sharedName = !!known?.symbol && listed.some((t) => t.address.toLowerCase() !== lower && upper(t.symbol) === upper(known.symbol));
  // The balance row (if the token is tracked and was read) carries the chain's
  // own symbol/decimals; the registry hint is the fallback; without either the
  // token cannot be scaled and is refused. A shared name's row may be the other
  // token's (its decimals would send another amount), so only the hint is read.
  const row = sharedName ? undefined : assets.find((a) => !a.isNative && a.name === (known?.symbol ?? '__none__'));
  const decimals = row?.decimals ?? known?.decimals;
  const symbol = row?.name ?? known?.symbol;
  if (decimals === undefined || symbol === undefined) return null;
  return { kind: 'token', address: assetId, symbol, decimals, ...(sharedName && { sharedName: true as const }) };
}

/**
 * Build a plan: parse, resolve the asset, quote every fee level (with the L1
 * surcharge where the chain has one), check the caps and the balances. Pure
 * apart from the two RPC round trips inside quoteEvmFees. Throws EvmSendError.
 */
export async function buildEvmSendPlan(args: {
  provider: EvmWalletDataProvider;
  chain: EvmChainInfo;
  from: string;
  assets: readonly LiveAssetBalance[];
  input: EvmSendInput;
  /** The account's listed tokens besides the defaults (contract-keyed), so an
   *  imported or added token is sendable, not only the chain's defaults. */
  extraTokens?: ReadonlyArray<{ address: string; symbol?: string; decimals?: number }>;
}): Promise<EvmSendPlan> {
  const evm = await loadEvmModules();
  if (!evm) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
  const { provider, chain, from, assets, input, extraTokens = [] } = args;

  if (!evm.isEvmAddress(input.to.trim())) {
    throw new EvmSendError('invalid-address', EVM_BAD_ADDRESS);
  }
  const to = evm.normalizeEvmAddress(input.to.trim());

  const asset = resolveEvmSendAsset(chain, input.assetId, assets, evm.isEvmAddress, extraTokens);
  if (!asset) throw new EvmSendError('unknown-asset', `Unknown asset on ${chain.displayName}: ${input.assetId}`);

  let amountBase: bigint;
  try {
    amountBase = parseAmount(input.amountText, asset.decimals);
  } catch (err) {
    throw new EvmSendError('invalid-amount', err instanceof Error ? err.message : String(err));
  }
  if (amountBase <= 0n) throw new EvmSendError('invalid-amount', 'Enter an amount greater than zero.');
  if (chain.key === 'base' && asset.kind === 'token' && asset.address.toLowerCase() === SATORI_BASE_TOKEN.toLowerCase()) {
    await refuseLockedSatori(provider, from);
  }

  // One model for both: an ERC-20 transfer is a zero-value call carrying data.
  const value = asset.kind === 'native' ? amountBase : 0n;
  const data = asset.kind === 'native' ? new Uint8Array() : evm.encodeTransfer(to, amountBase);
  const callTo = asset.kind === 'native' ? to : asset.address;

  let quotes: Record<EvmFeeLevel, EvmFeeQuote>;
  try {
    quotes = await evm.quoteEvmFees(provider.rpc, { from, to: callTo, value, data });
  } catch (err) {
    if (err instanceof evm.EvmFeeQuoteError) {
      const short = err.reason === 'estimate-reverted' ? unpayable(chain, asset, amountBase, assets, err.detail ?? '') : null;
      if (short) throw new EvmSendError('insufficient', short);
      const text =
        err.reason === 'estimate-reverted'
          ? `${chain.displayName} refused to simulate this transaction${err.detail ? `: ${revertReason(err.detail)}` : ''}.`
          : err.reason === 'unavailable'
            ? `${chain.displayName} is unreachable right now; the fee cannot be quoted.`
            : `${chain.displayName} returned unusable fee data${err.detail ? ` (${err.detail})` : ''}; try again.`;
      throw new EvmSendError('quote-failed', text);
    }
    throw new EvmSendError('quote-failed', err instanceof Error ? err.message : String(err));
  }

  const level: EvmFeeLevel = input.level ?? 'normal';
  const quote = quotes[level];
  const unsigned: Omit<EvmTxRequest, 'nonce'> = {
    chainId: chain.chainId,
    to: callTo,
    value,
    data,
    gasLimit: quote.gasLimit,
    fee: quote.fee,
  };

  return {
    chainKey: chain.key,
    chainId: chain.chainId,
    from,
    to,
    asset,
    amountBase,
    amountText: input.amountText.trim(),
    level,
    quotes,
    quote,
    unsigned,
    shortfall: shortfallFor(chain, asset, amountBase, quote, assets),
    capRefusal: capRefusalFor(evm, chain.key, quote),
  };
}

/** Re-derive the level-dependent parts of a plan without a new quote. */
export async function withEvmFeeLevel(plan: EvmSendPlan, level: EvmFeeLevel, chain: EvmChainInfo, assets: readonly LiveAssetBalance[]): Promise<EvmSendPlan> {
  const evm = await loadEvmModules();
  if (!evm) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
  const quote = plan.quotes[level];
  return {
    ...plan,
    level,
    quote,
    unsigned: { ...plan.unsigned, gasLimit: quote.gasLimit, fee: quote.fee },
    shortfall: shortfallFor(chain, plan.asset, plan.amountBase, quote, assets),
    capRefusal: capRefusalFor(evm, chain.key, quote),
  };
}

function nativeBalance(chain: EvmChainInfo, assets: readonly LiveAssetBalance[]): bigint | null {
  const row = assets.find((a) => a.isNative && a.name === chain.nativeTicker);
  return row ? row.amountBase : null;
}

function shortfallFor(
  chain: EvmChainInfo,
  asset: EvmSendAsset,
  amountBase: bigint,
  quote: EvmFeeQuote,
  assets: readonly LiveAssetBalance[],
): string | null {
  const native = nativeBalance(chain, assets);
  // Balances unknown (never refreshed): do not block, the node's estimateGas
  // already refused an unfunded native send, and the token contract will
  // refuse an unfunded token send at simulation. Say nothing rather than guess.
  if (native === null) return null;
  const t = chain.nativeTicker;
  const fmt = (v: bigint) => formatAmount(v, chain.nativeDecimals);
  if (asset.kind === 'native') {
    if (amountBase + quote.maxTotal > native) {
      // The numbers, so the user can see WHICH side is short: sending the whole
      // balance is the usual cause, and Max is the answer to that.
      return `Not enough ${t}: ${fmt(amountBase)} plus the maximum fee ${fmt(quote.maxTotal)} exceeds the balance ${fmt(native)} ${t}. Use Max to send the most that fits.`;
    }
    return null;
  }
  if (quote.maxTotal > native) {
    return `Not enough ${t} to pay the network fee: the fee can reach ${fmt(quote.maxTotal)} ${t}, the balance is ${fmt(native)} ${t}.`;
  }
  return tokenShortfall(asset, amountBase, assets);
}

function tokenShortfall(asset: Extract<EvmSendAsset, { kind: 'token' }>, amountBase: bigint, assets: readonly LiveAssetBalance[]): string | null {
  // A shared name's row may be the other token's: the node judges then.
  const tokenRow = asset.sharedName ? undefined : assets.find((a) => !a.isNative && a.name === asset.symbol);
  if (!tokenRow || amountBase <= tokenRow.amountBase) return null;
  // The symbol is rendered into a sentence the wallet wrote, so it is drawn
  // safely; the lookup above still matches on the raw one.
  const shown = displaySymbol(asset.symbol);
  return `Not enough ${shown}: ${formatAmount(amountBase, asset.decimals)} exceeds the balance ${formatAmount(tokenRow.amountBase, asset.decimals)} ${shown}.`;
}

/** What a send the node would not run is short of, in the wallet's words: with no quote there is no fee to show.
 *  Null when neither the balances nor the node say it is a matter of money, and the node's reason stands. */
function unpayable(chain: EvmChainInfo, asset: EvmSendAsset, amountBase: bigint, assets: readonly LiveAssetBalance[], detail: string): string | null {
  const native = nativeBalance(chain, assets);
  const noFunds = /insufficient funds for (gas|transfer)|outoffunds/i.test(detail); // the node's own phrases
  const t = chain.nativeTicker;
  if (asset.kind === 'native') {
    const short = noFunds || (native !== null && amountBase > native);
    return short ? `Insufficient ${t} balance for this transaction (amount + network fee).` : null;
  }
  const noCoin = noFunds || native === 0n;
  return tokenShortfall(asset, amountBase, assets) ?? (noCoin ? `Not enough ${t} to cover the network fee for this asset transfer.` : null);
}

type EvmMods = NonNullable<Awaited<ReturnType<typeof loadEvmModules>>>;

function capRefusalFor(evm: EvmMods, chainKey: string, quote: EvmFeeQuote): string | null {
  try {
    evm.assertEvmFeeWithinCaps(chainKey, { fee: quote.fee, maxTotal: quote.maxTotal });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// --- a send whose answer was lost ---------------------------------------------
// A phone loses its network at the very moment a transaction is handed to the node: the bytes may be
// on their way or not, and nothing says which. Signing another then would pay twice, under the next
// nonce. So the signed bytes are kept, and until the node says what became of them NOTHING else is
// signed for that account on that chain. broadcastEvmPlan is the one place a key meets a node, so the
// rule lives here and every caller has it.

/** The signed transaction left and no answer came back: not known yet whether it was sent. Pressing
 *  again asks, and cannot send it twice. `txid` is its hash, by which the chain will know it. */
export class EvmUnansweredSendError extends EvmSendError {
  readonly txid: string;
  constructor(chainName: string, txid: string) {
    super('maybe-sent', unansweredSendText(chainName));
    this.name = 'EvmUnansweredSendError';
    this.txid = txid;
  }
}

/** A node's words for "I hold these very bytes already": the transaction is out, whichever node says so. */
const ALREADY_KNOWN = /already known/i;

/** Held in memory only, never stored, and dropped the moment its fate is known. */
interface UnansweredEvmSend {
  txid: string;
  rawHex: string;
  nonce: bigint;
  unsigned: Omit<EvmTxRequest, 'nonce'>;
  /** Its nonce stays taken meanwhile. */
  reservation: EvmNonceReservation;
}

/** At most one for an account on a chain. */
const unansweredSends = new Map<string, UnansweredEvmSend>();
const accountOn = (chainId: number, from: string) => `${chainId}:${from.toLowerCase()}`;
/** Unanswered sends found sent since, their own plan not told yet: a screen may still show that plan. */
const untold = new WeakMap<UnansweredEvmSend['unsigned'], UnansweredEvmSend>();

export function resetUnansweredEvmSendsForTests(): void {
  unansweredSends.clear();
}

export type EvmSendFate = 'sent' | 'not-sent' | 'unknown';

/**
 * What became of the account's unanswered send (of `txid`, when one is named), or null when it has none.
 *
 * The node is handed the SAME signed bytes again, which cannot pay twice (one transaction, one hash),
 * and asked for that hash, all in one request so that one node answers it all:
 *   sent      it took the bytes, holds them already, or has mined them;
 *   not sent  it refused them and has no trace of that hash;
 *   unknown   it did not answer.
 * A refusal from a node asked after another went silent on this same request is no "not sent": the
 * silent one may have taken the bytes. A fate that is known is final here: the bytes are dropped and
 * the nonce is counted or freed.
 */
export async function settleUnansweredEvmSend(provider: EvmWalletDataProvider, from: string, txid?: string): Promise<EvmSendFate | null> {
  const key = accountOn(provider.rpc.chain.chainId, from);
  const held = unansweredSends.get(key);
  if (!held || (txid !== undefined && held.txid.toLowerCase() !== txid.toLowerCase())) return null;
  let fate: EvmSendFate = 'unknown';
  try {
    const [handed, receipt, known] = await provider.rpc.batch([
      { method: 'eth_sendRawTransaction', params: [held.rawHex] },
      { method: 'eth_getTransactionReceipt', params: [held.txid] },
      { method: 'eth_getTransactionByHash', params: [held.txid] },
    ]);
    if (handed.ok || (receipt.ok && receipt.result) || (known.ok && known.result) || ALREADY_KNOWN.test(handed.error.message)) {
      fate = 'sent';
    } else if (receipt.ok && known.ok && !handed.error.afterSilence) {
      fate = 'not-sent';
    }
  } catch {
    // No answer: not known yet.
  }
  if (fate === 'unknown') return fate;
  if (unansweredSends.get(key) === held) unansweredSends.delete(key);
  if (fate === 'sent') {
    untold.set(held.unsigned, held);
    held.reservation.sent();
  } else held.reservation.release();
  return fate;
}

/**
 * The subset of a plan the broadcast path actually reads. `EvmSendPlan`
 * satisfies it, and so does `EvmCallPlan` (store/evmCall.ts, the generic
 * contract call behind native staking and, later, the dApp surface): there is
 * ONE place where a key meets a nonce and a node, and widening this type is how
 * a second plan shape reuses it instead of copying it.
 */
export interface BroadcastableEvmPlan {
  chainKey: string;
  chainId: number;
  from: string;
  unsigned: Omit<EvmTxRequest, 'nonce'>;
  quote: Pick<EvmFeeQuote, 'maxTotal'>;
  /** Non-null when the account cannot cover this transaction; refuses here too,
   *  not only in the UI. */
  shortfall: string | null;
}

/**
 * Sign and broadcast a plan. `sign` is the service's signEvmTransaction (the
 * key never comes here); `allowBroadcast` is the same explicit arming gate the
 * UTXO path uses. Returns the txid the node accepted.
 */
export async function broadcastEvmPlan(args: {
  provider: EvmWalletDataProvider;
  plan: BroadcastableEvmPlan;
  nonces: EvmNonceTracker;
  sign: (request: EvmTxRequest) => SignedEvmTx;
  allowBroadcast: boolean;
}): Promise<{ txid: string; nonce: bigint; rawHex: string }> {
  const evm = await loadEvmModules();
  if (!evm) throw new EvmSendError('no-engine', 'This build of Satori GO has no EVM engine.');
  const { provider, plan, nonces, sign, allowBroadcast } = args;

  if (!allowBroadcast) {
    throw new EvmSendError('gated', 'Broadcast is disabled. Live sending must be explicitly armed (mainnet safety gate).');
  }
  // This very plan went, unanswered then, and another's asking found that out first (a later send, a
  // follow-up): pressed again, it is told, and nothing more goes.
  const went = untold.get(plan.unsigned);
  if (went) {
    untold.delete(plan.unsigned);
    return { txid: went.txid, nonce: went.nonce, rawHex: went.rawHex };
  }
  // An earlier send of this account that no node has answered for: its fate first, and nothing is
  // signed until it is known (see settleUnansweredEvmSend).
  const earlier = unansweredSends.get(accountOn(plan.chainId, plan.from));
  if (earlier) {
    const chainName = provider.chain.displayName;
    // Only the plan that was pressed is the same press. A new plan alike in every field may be a second
    // payment meant as one, days later: it is told, never called sent.
    const same = earlier.unsigned === plan.unsigned;
    const fate = await settleUnansweredEvmSend(provider, plan.from, earlier.txid);
    if (fate === 'unknown') {
      if (same) throw new EvmUnansweredSendError(chainName, earlier.txid);
      throw new EvmSendError('gated', lastSendUnknownText(chainName));
    }
    if (fate === 'sent') {
      // This press IS that plan: it went, once.
      if (same) {
        untold.delete(plan.unsigned);
        return { txid: earlier.txid, nonce: earlier.nonce, rawHex: earlier.rawHex };
      }
      // Told first: the person may be sending this one because they took the other for lost.
      throw new EvmSendError('gated', lastSendWentText(chainName));
    }
    // Not sent, or settled by someone else meanwhile: this one goes as any other.
  }
  if (plan.shortfall) throw new EvmSendError('insufficient', plan.shortfall);
  // Re-check the caps at the moment of signing, never trust the plan's verdict
  // alone: the plan is data that crossed the UI.
  evm.assertEvmFeeWithinCaps(plan.chainKey, { fee: plan.unsigned.fee, maxTotal: plan.quote.maxTotal });

  const reservation = await nonces.reserve(provider.rpc, plan.from).catch((err: unknown) => {
    // Nothing has left yet: say so, not the node client's own account of itself.
    if (err instanceof evm.EvmRpcUnavailableError) {
      throw new EvmSendError('broadcast-failed', `${provider.chain.displayName} is unreachable right now. Nothing was sent.`);
    }
    throw err;
  });
  let accepted = false;
  let unanswered = false;
  try {
    const request: EvmTxRequest = { ...plan.unsigned, nonce: reservation.nonce };
    evm.validateEvmTxRequest(request);
    const signed = sign(request);
    // Belt and braces on the money path: what we are about to broadcast decodes
    // back to what the user confirmed, and was signed by the account.
    const decoded = evm.decodeSignedTx(signed.raw);
    if (
      decoded.tx.chainId !== plan.chainId ||
      decoded.tx.to.toLowerCase() !== plan.unsigned.to.toLowerCase() ||
      decoded.tx.value !== plan.unsigned.value ||
      evm.toHexData(decoded.tx.data) !== evm.toHexData(plan.unsigned.data)
    ) {
      throw new EvmSendError('broadcast-failed', 'Signed transaction does not match the confirmed plan; nothing was sent.');
    }
    // And by the account reviewed, whichever account is open by now.
    if (!evm.isSameEvmAddress(evm.publicKeyToEvmAddress(evm.recoverTxPublicKey(signed.raw)), plan.from)) {
      throw new EvmSendError('broadcast-failed', 'The account changed since this was reviewed. Nothing was sent.');
    }
    let txid: string;
    try {
      txid = (await provider.rpc.call<string>('eth_sendRawTransaction', [signed.rawHex])) ?? '';
    } catch (err) {
      const refused = err instanceof evm.EvmRpcError;
      if (refused && ALREADY_KNOWN.test(err.message)) {
        txid = signed.hash;
      } else if (refused && !err.afterSilence) {
        // The first node asked, with none silent before it: a plain refusal, nothing was sent.
        throw new EvmSendError('broadcast-failed', `${provider.chain.displayName} rejected the transaction: ${err.message}`, { cause: err });
      } else if (refused || err instanceof evm.EvmRpcUnavailableError) {
        // No answer, or a refusal that came after another node went silent on these bytes.
        unansweredSends.set(accountOn(plan.chainId, plan.from), {
          txid: signed.hash,
          rawHex: signed.rawHex,
          nonce: reservation.nonce,
          unsigned: plan.unsigned,
          reservation,
        });
        unanswered = true; // its nonce is not freed: it is that transaction's until its fate is known
        throw new EvmUnansweredSendError(provider.chain.displayName, signed.hash);
      } else {
        throw err;
      }
    }
    if (typeof txid !== 'string' || txid.toLowerCase() !== signed.hash.toLowerCase()) {
      // The node accepted SOMETHING but not under the hash we computed: treat as
      // sent (the bytes left us) and surface our own hash, which is what the
      // explorer will show for these bytes.
      txid = signed.hash;
    }
    accepted = true;
    reservation.sent();
    return { txid, nonce: reservation.nonce, rawHex: signed.rawHex };
  } finally {
    if (!accepted && !unanswered) reservation.release();
  }
}
