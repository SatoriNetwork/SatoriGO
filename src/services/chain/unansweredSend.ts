// A send whose answer was lost: the words every chain says for one, and the coin chains' rule
// (Bitcoin, Litecoin, Evrmore, Ravencoin and the rest that go out through an Electrum server).
//
// A phone loses its network at the very moment a transaction is handed to a server: the bytes may be
// on their way or not, and nothing says which. A second transaction built then, from other coins,
// would pay twice. So the signed bytes are kept, and the wallet's next send on that chain first hands
// the SAME bytes over again, which cannot pay twice (one transaction, one txid), and asks for that
// txid. Nothing new goes out until a server that answered says what became of them.
//
// Base has the same rule (store/evmSend.ts) and says the same words. Its rule is not this code: there
// the bytes hold the account's nonce and the errors are typed for its store; here a server answers in
// Electrum's words. Only the words are common, so only they are shared.

import { ELECTRUM_METHODS } from './network';

// --- the words, for every chain ------------------------------------------------

/** This press left and no answer came back. */
export const unansweredSendText = (chainName: string): string =>
  `${chainName} did not answer, so it is not known yet whether this was sent. Press again to check. It cannot be sent twice.`;

/** Another send is asked for while the last one's fate is still not known. */
export const lastSendUnknownText = (chainName: string): string =>
  `It is not known yet whether your last transaction on ${chainName} was sent. Nothing else can be sent from this account until it is. Try again in a moment.`;

/** Told once: the person may be sending this one because they took the other for lost. */
export const lastSendWentText = (chainName: string): string =>
  `Your last transaction on ${chainName} was sent. Check Activity before you send another.`;

// --- what a server's answer to handed-over bytes means ---------------------------

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A server's answer to a lookup by txid: it knows no such transaction, in its mempool or in a block.
 *  The daemon's own words. A request that could not be asked (no connection, no reply in time), a
 *  server's error of another kind, and "No such mempool transaction. Use -txindex" (it cannot look in
 *  blocks) are not that answer. */
const NO_SUCH_TRANSACTION = /no such (mempool or blockchain )?transaction|missing transaction|transaction not found/i;

/** A server's words for "these very bytes are out already", in its mempool or in a block. They come
 *  inside the same "rejected by network rules" a refusal does, and mean the opposite. The daemon's own
 *  reasons, whole: "Asset with this name is already in the mempool" is another transaction's, and a
 *  refusal of this one. */
const ALREADY_OUT = /txn-already-known|txn-already-in-mempool|already in block chain|outputs already in utxo set/i;

export function saysNoSuchTransaction(err: unknown): boolean {
  return NO_SUCH_TRANSACTION.test(errorText(err));
}

export function saysAlreadyOut(err: unknown): boolean {
  return ALREADY_OUT.test(errorText(err));
}

/** True only for a clean, definitive daemon rejection (Electrum error code 1, "rejected by network
 *  rules") of bytes that are not out already. Any other error's outcome is UNKNOWN. */
export function isCleanBroadcastRejection(err: unknown): boolean {
  return /rejected by network rules/i.test(errorText(err)) && !saysAlreadyOut(err);
}

/** The node's own reason, out of a refusal: what a person is shown of one. The wallet's server
 *  words a refusal "the transaction was rejected by network rules.\n\n<reason>\n[<the whole
 *  transaction>]", and the wallet's client ends it with " (code 1)": neither is the reason. */
export function nodeReason(err: unknown): string {
  return errorText(err)
    .replace(/^[\s\S]*?rejected by network rules\.?/i, '')
    .replace(/\s*\(code -?\d+\)\s*$/, '')
    .replace(/\s*\[[0-9a-f]*\]\s*$/i, '')
    .trim();
}

/** A transaction id as both sides write it: exactly 64 hex characters. */
const TXID_HEX_RE = /^[0-9a-f]{64}$/i;

/**
 * Does the server's answer to `blockchain.transaction.broadcast` name the SAME
 * transaction we signed?
 *
 * An honest server computes the txid itself from the bytes we handed it, so its
 * answer is character-for-character the id we already computed locally and this
 * is true with no extra work. A hostile or buggy server can instead swallow the
 * transaction and answer a plausible-looking id, which would show the user a
 * "sent" transaction and a transaction id that is not theirs. Compared trimmed
 * and case-insensitively; an answer that is not a 64-hex id at all (empty, a
 * status word, an object) is a mismatch, never a match.
 */
export function broadcastAnswerMatches(answer: unknown, expectedTxid: string): boolean {
  if (typeof answer !== 'string') return false;
  const got = answer.trim().toLowerCase();
  if (!TXID_HEX_RE.test(got)) return false;
  return got === expectedTxid.trim().toLowerCase();
}

// --- the coin chains' rule -------------------------------------------------------

/** What this rule tells a press. Its message is the words for the person, as they are: a caller that
 *  turns errors into words of its own passes these through, never as "not sent". */
export class CoinSendHeldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CoinSendHeldError';
  }
}

/** The signed bytes left and no answer came back: not known yet whether it was sent. Pressing again
 *  asks, and cannot send it twice. `txid` is the one the chain will know it by. */
export class UnansweredCoinSendError extends CoinSendHeldError {
  readonly txid: string;
  constructor(chainName: string, txid: string) {
    super(unansweredSendText(chainName));
    this.name = 'UnansweredCoinSendError';
    this.txid = txid;
  }
}

interface UnansweredCoinSend {
  txid: string;
  rawHex: string;
}

/** At most one for a wallet on a chain. Held in memory only, never stored, and dropped the moment its
 *  fate is known. */
const unanswered = new Map<string, UnansweredCoinSend>();

export function resetUnansweredCoinSendsForTests(): void {
  unanswered.clear();
}

/** Keep the bytes of a send no server has answered for, and say so. */
export function holdUnansweredCoinSend(wallet: string, chainName: string, send: UnansweredCoinSend): never {
  unanswered.set(wallet, send);
  throw new UnansweredCoinSendError(chainName, send.txid);
}

type Ask = (method: string, params: unknown[]) => Promise<unknown>;

/**
 * What became of bytes handed over before. They are handed over again and their txid is asked for:
 *   sent      the server took them, holds them already, or knows their txid;
 *   not sent  it refused them and, asked, answers that it knows no such txid;
 *   unknown   anything else: it did not answer, or what it answered settles nothing (a lookup that
 *             fails for a reason of the server's own says nothing of the txid).
 */
async function fateOf(ask: Ask, send: UnansweredCoinSend): Promise<'sent' | 'not-sent' | 'unknown'> {
  let refused = false;
  try {
    if (broadcastAnswerMatches(await ask(ELECTRUM_METHODS.txBroadcast, [send.rawHex]), send.txid)) return 'sent';
  } catch (err) {
    if (saysAlreadyOut(err)) return 'sent';
    refused = isCleanBroadcastRejection(err);
  }
  try {
    await ask(ELECTRUM_METHODS.txGet, [send.txid]);
    return 'sent';
  } catch (err) {
    return refused && NO_SUCH_TRANSACTION.test(errorText(err)) ? 'not-sent' : 'unknown';
  }
}

/**
 * Before anything new is handed over for `wallet`: the fate of its unanswered send, if it has one.
 * `txid` is that of the send now pressed. Only the same bytes are the same press: a new plan for the
 * same recipient and amount may be a second payment meant as one, days later, and is never called sent.
 *
 * Returns the earlier send's txid when this press is those same bytes and they are out: it went, once.
 * Returns null when nothing stands in the way (none held, or the held one was not sent and is dropped).
 * Throws when the earlier one's fate is still not known, and once when it went and these are other
 * bytes: the person looks at Activity, and the next press goes.
 */
export async function settleUnansweredCoinSend(
  ask: Ask,
  wallet: string,
  chainName: string,
  txid: string,
): Promise<string | null> {
  const held = unanswered.get(wallet);
  if (!held) return null;
  const same = held.txid === txid;
  const fate = await fateOf(ask, held);
  if (fate === 'unknown') {
    throw same ? new UnansweredCoinSendError(chainName, held.txid) : new CoinSendHeldError(lastSendUnknownText(chainName));
  }
  if (unanswered.get(wallet) === held) unanswered.delete(wallet);
  if (fate === 'not-sent') return null;
  if (same) return held.txid;
  throw new CoinSendHeldError(lastSendWentText(chainName));
}
