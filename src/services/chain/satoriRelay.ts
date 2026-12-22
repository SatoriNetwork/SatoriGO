// The Satori app's relay: where the people in a payment channel (and, beside it, in a shared wallet)
// leave each other what is not on the chain yet. It takes anything from anyone and anyone can delete
// what it holds, so nothing it says is believed here beyond its shape: what a commitment pays is read
// from its transaction and checked against its signatures, never from the amounts sent beside it.
//
// It answers no browser (no CORS headers), so on a phone main.tsx sends these requests through the
// phone's own HTTP (platform/nativeFetch.ts).

export const SATORI_RELAY_URL = 'https://mobile.satorinet.io/v1';

const TIMEOUT_MS = 20_000;
const MAX_ANSWER_CHARS = 8_000_000;
/** A standard transaction is at most 100 kB. */
const MAX_TX_CHARS = 200_000;
const MAX_SIGNATURES = 700;

/** `unreachable`: no answer, so a change may or may not have landed. `refused`: the relay said no.
 *  `answer`: it answered something that is not an answer to the question. */
export class RelayError extends Error {
  constructor(
    readonly kind: 'unreachable' | 'refused' | 'answer',
    detail = '',
  ) {
    super(`relay ${kind}${detail ? `: ${detail}` : ''}`);
    this.name = 'RelayError';
  }
}

/** One request; its JSON, null for an empty body. */
export async function relayRequest(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<unknown> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
  let status: number;
  let text: string;
  try {
    const res = await fetch(SATORI_RELAY_URL + path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: timeout.signal,
    });
    status = res.status;
    text = await res.text();
  } catch {
    throw new RelayError('unreachable');
  } finally {
    clearTimeout(timer);
  }
  if (status < 200 || status >= 300) throw new RelayError(status >= 500 ? 'unreachable' : 'refused', `HTTP ${status}`);
  if (text.length > MAX_ANSWER_CHARS) throw new RelayError('answer', 'too long');
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new RelayError('answer', 'not JSON');
  }
}

async function acknowledged(method: 'POST' | 'DELETE', path: string, body?: unknown): Promise<void> {
  const answer = await relayRequest(method, path, body);
  if ((answer as { ok?: unknown } | null)?.ok !== true) throw new RelayError('answer', 'not acknowledged');
}

// ---------------------------------------------------------------------------
// Payment channels: one commitment a channel, replaced by each publish.
// ---------------------------------------------------------------------------

export interface RelayCommitment {
  p2shAddress: string;
  senderPubkey: string;
  receiverPubkey: string;
  /** The sender's half-signed spend of the channel. */
  partialTxHex: string;
  /** One signature an input, hex, the sighash byte last. */
  senderSigs: string[];
}

export interface PublishedCommitment extends RelayCommitment {
  /** In sats, by asset name, the chain's own coin as 'EVR' on Ravencoin too, as Magic writes it:
   *  what its receiver is shown. */
  offeredAmounts: Record<string, bigint>;
  remainderSats: bigint;
  fee: bigint;
}

const PUBKEY = /^0[23][0-9a-f]{64}$/i;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{26,36}$/;
const HEX = /^(?:[0-9a-f]{2})+$/i;

const isString = (value: unknown, shape: RegExp, max: number): value is string =>
  typeof value === 'string' && value.length <= max && shape.test(value);

function readCommitment(value: unknown): RelayCommitment | null {
  if (typeof value !== 'object' || value === null) return null;
  const { p2shAddress, senderPubkey, receiverPubkey, partialTxHex, senderSigs } = value as Record<string, unknown>;
  if (!isString(p2shAddress, ADDRESS, 36) || !isString(senderPubkey, PUBKEY, 66) || !isString(receiverPubkey, PUBKEY, 66)) return null;
  if (!isString(partialTxHex, HEX, MAX_TX_CHARS)) return null;
  if (!Array.isArray(senderSigs) || senderSigs.length === 0 || senderSigs.length > MAX_SIGNATURES) return null;
  if (!senderSigs.every((sig) => isString(sig, HEX, 150))) return null;
  return { p2shAddress, senderPubkey, receiverPubkey, partialTxHex, senderSigs: senderSigs as string[] };
}

export async function publishCommitment({ offeredAmounts, remainderSats, fee, ...record }: PublishedCommitment): Promise<void> {
  const offered = Object.entries(offeredAmounts).map(([name, sats]) => [name, Number(sats)] as const);
  const asset = offered.find(([name]) => name !== 'EVR');
  await acknowledged('POST', '/channel/commitment', {
    ...record,
    offeredAmounts: Object.fromEntries(offered),
    payAmountSats: offered[0]?.[1] ?? 0,
    ...(asset ? { assetSymbol: asset[0] } : {}),
    remainderSats: Number(remainderSats),
    fee: Number(fee),
    // The relay asks for it.
    format: 2,
  });
}

/** Every well-formed commitment the relay holds for these receiver keys. Anyone can address one to
 *  anyone: a channel already known is asked for by its address ([commitmentOf]). */
export async function commitmentsFor(receiverPubkeys: string[]): Promise<RelayCommitment[]> {
  if (receiverPubkeys.length === 0) return [];
  const answer = await relayRequest('POST', '/channel/commitments/batch', { receiverPubkeys });
  if (!Array.isArray(answer)) throw new RelayError('answer', 'not a list');
  const asked = new Set(receiverPubkeys.map((key) => key.toLowerCase()));
  return answer
    .map(readCommitment)
    .filter((c): c is RelayCommitment => c !== null && asked.has(c.receiverPubkey.toLowerCase()));
}

export async function commitmentOf(p2shAddress: string): Promise<RelayCommitment | null> {
  const answer = await relayRequest('GET', `/channel/commitment/${encodeURIComponent(p2shAddress)}`);
  if (answer === null) return null;
  const commitment = readCommitment(answer);
  if (commitment?.p2shAddress !== p2shAddress) throw new RelayError('answer', 'not this channel');
  return commitment;
}

export async function removeCommitment(p2shAddress: string): Promise<void> {
  await acknowledged('DELETE', `/channel/commitment/${encodeURIComponent(p2shAddress)}`);
}
