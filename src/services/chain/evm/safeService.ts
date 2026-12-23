// Safe's own services: how one owner's signature reaches the others. The
// Transaction Service lists the Safes an address owns; the Queue Service keeps
// what waits to be signed on each, the list app.safe.global shows.
//
// What they say is only fields. The chain and the Safe are the ones asked about,
// the hash is worked out here, signatures come out unproved, and owners,
// threshold and nonce are read from the chain, never from here.
//
// Every call is one request, and nothing is retried or followed. Without a key
// Safe takes 5,000 requests in 30 days from one internet address, both services
// together (it sends the figure as X-RateLimit-Limit; its api-authentication
// page calls it the quota without a key), and 2 a second. Refused ones count,
// and phones on one carrier may share an address. Call these when a person asks.
// Only the Android notification check asks on a timer: one shared wallet at most
// once every 3 hours (alerts/run.ts).
//
// Nothing here throws: a call that did not work says why, in words for the screen.

import { isEvmAddress, normalizeEvmAddress } from './keys';
import { SAFE_CHAINS, safeTxHash, ZERO_ADDRESS, type SafeTx } from './safe';
import { MAX_SIGNATURES, SAFE_MAX_DATA_BYTES, safeChainId, signatureCandidates, type SafeProposal } from './safeShare';

const SAFE_API = 'https://api.safe.global';
const TIMEOUT_MS = 15_000;
/** The longest honest answer: 50 payments, each with the most data the service takes. */
const MAX_ANSWER_BYTES = 16 * 1024 * 1024;
const MAX_WAITING = 50;
const MAX_OWNED = 100;

export interface SafeServiceOptions {
  /** A stand-in in tests; Safe's own otherwise. */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * input: not sent, it is no address, chain or payment. limit: this internet
 * address has used up its requests. unreachable: no answer, or a failing one.
 * answer: one that cannot be read. refused: the service will not take it.
 * already: it has this payment (add the signature to it instead) or this
 * signature. missing: it has no such payment (propose it instead).
 */
export type SafeServiceWhy = 'input' | 'limit' | 'unreachable' | 'answer' | 'refused' | 'already' | 'missing';

export interface SafeServiceFailure {
  ok: false;
  why: SafeServiceWhy;
  message: string;
}

// Our words only: what the server writes is never shown.
const SAYS: Record<SafeServiceWhy, string> = {
  input: 'That is not a shared wallet address or payment.',
  limit: "Safe's service is taking no more requests from this internet connection for now.",
  unreachable: "Safe's service did not answer.",
  answer: "Safe's service gave an answer that could not be read.",
  refused: "Safe's service did not take this.",
  already: "Safe's service already has this.",
  missing: "Safe's service does not have this payment yet.",
};
const BY_TEXT = 'You can still pass the payment on as text or a QR code.';
const BY_ADDRESS = 'You can still add a shared wallet by its address.';
const MISSING_HERE =
  'Payments the other owners made may be missing here. To get one, ask them for its text or QR code, and add it with "Add a payment from text or QR".';

function failed(why: SafeServiceWhy, otherWay: string): SafeServiceFailure {
  const settled = why === 'input' || why === 'already';
  return { ok: false, why, message: settled ? SAYS[why] : `${SAYS[why]} ${otherWay}` };
}

function whyOf(status: number): SafeServiceWhy {
  if (status === 429) return 'limit';
  if (status === 409) return 'already';
  if (status >= 500) return 'unreachable';
  return status >= 400 ? 'refused' : 'answer';
}

/** The body as text, or null when it is longer than any honest answer. */
async function readSoFar(res: Response): Promise<string | null> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      void reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** One request: what a wanted status said (undefined if it is not JSON), or why not. */
async function ask(
  path: string,
  post: string | null,
  options: SafeServiceOptions,
): Promise<{ json: unknown } | { status: number } | { silent: true }> {
  const wanted = post === null ? 200 : 201;
  // The service answered a write with a success: it may have it, whatever follows.
  let taken = false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? TIMEOUT_MS);
  try {
    const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const res = await fetchImpl(`${options.baseUrl ?? SAFE_API}${path}`, {
      method: post === null ? 'GET' : 'POST',
      headers: { accept: 'application/json', ...(post === null ? {} : { 'content-type': 'application/json' }) },
      body: post ?? undefined,
      signal: controller.signal,
      // A redirect would take a signature, or bring an answer, from somewhere else.
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    });
    taken = post !== null && res.ok;
    if (res.status !== wanted) {
      void res.body?.cancel().catch(() => {});
      return { status: res.status };
    }
    const text = await readSoFar(res);
    try {
      return { json: text === null ? undefined : (JSON.parse(text) as unknown) };
    } catch {
      return { json: undefined };
    }
  } catch {
    return taken ? { json: undefined } : { silent: true };
  } finally {
    clearTimeout(timer);
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** The first `most` rows of a paged answer, how many more it held, and whether
 *  the service says there are others. Its `next` link is never followed. */
async function rowsOf(
  path: string,
  most: number,
  options: SafeServiceOptions,
): Promise<{ rows: unknown[]; beyond: number; more: boolean } | { why: SafeServiceWhy }> {
  const got = await ask(path, null, options);
  if ('silent' in got) return { why: 'unreachable' };
  if ('status' in got) return { why: whyOf(got.status) };
  const body = record(got.json);
  if (!body || !Array.isArray(body.results)) return { why: 'answer' };
  const rows = body.results.slice(0, most);
  const beyond = body.results.length - rows.length;
  const counted = typeof body.count === 'number' && body.count > body.results.length;
  return { rows, beyond, more: beyond > 0 || counted || !!body.next };
}

const isAddress = (value: unknown): value is string => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value) && isEvmAddress(value);

export async function safesOwnedBy(
  chainKey: string,
  owner: string,
  options: SafeServiceOptions = {},
): Promise<{ ok: true; safes: string[]; leftOut: number; more: boolean } | SafeServiceFailure> {
  if (safeChainId(chainKey) === null || !isAddress(owner)) return failed('input', BY_ADDRESS);
  const { service } = SAFE_CHAINS[chainKey];
  const path = `/tx-service/${service}/api/v2/owners/${normalizeEvmAddress(owner)}/safes/?limit=${MAX_OWNED}`;
  const got = await rowsOf(path, MAX_OWNED, options);
  if ('why' in got) return failed(got.why, BY_ADDRESS);
  const safes = new Set<string>();
  let leftOut = got.beyond;
  for (const row of got.rows) {
    const address = record(row)?.address;
    if (isAddress(address)) safes.add(normalizeEvmAddress(address));
    else leftOut++;
  }
  return { ok: true, safes: [...safes], leftOut, more: got.more };
}

// The services write amounts as text, so that none is rounded on the way.
function uint(value: unknown): bigint | null {
  if (typeof value !== 'string' || value.length > 78 || !/^(0|[1-9][0-9]*)$/.test(value)) return null;
  const n = BigInt(value);
  return n >> 256n ? null : n;
}

/** null is how the service writes the zero address; anything else must be one. */
function addressOrZero(value: unknown): string | null {
  if (value === null) return ZERO_ADDRESS;
  return isAddress(value) ? normalizeEvmAddress(value) : null;
}

function txOf(row: Record<string, unknown>): SafeTx | null {
  const to = addressOrZero(row.to);
  const gasToken = addressOrZero(row.gasToken);
  const refundReceiver = addressOrZero(row.refundReceiver);
  const value = uint(row.value);
  const safeTxGas = uint(row.safeTxGas);
  const baseGas = uint(row.baseGas);
  const gasPrice = uint(row.gasPrice);
  const nonce = uint(row.nonce);
  const data = row.data === null ? '0x' : row.data;
  const { operation } = row;
  if (to === null || gasToken === null || refundReceiver === null) return null;
  if (value === null || safeTxGas === null || baseGas === null || gasPrice === null || nonce === null) return null;
  if (typeof data !== 'string' || data.length > 2 + 2 * SAFE_MAX_DATA_BYTES || !/^0x([0-9a-fA-F]{2})*$/.test(data)) return null;
  if (operation !== 0 && operation !== 1) return null;
  return { to, value, data: data.toLowerCase(), operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, nonce };
}

export interface SafeWaiting extends SafeProposal {
  /** The service named another hash for these fields. Ours is the one in `hash`. */
  hashDiffers: boolean;
  /** How many signatures the service lists that cannot be read here, a contract
   *  owner's for one: app.safe.global may count more than this wallet does. */
  unread: number;
}

/** An owner's approval by a transaction of its own (v 1): read from the chain. */
const APPROVAL = /^0x[0-9a-f]{128}01$/;

/** What waits on a Safe, lowest nonce first. The chain says which nonce is next:
 *  a row below it is spent, whatever the service lists. */
export async function waitingOnSafe(
  chainKey: string,
  safe: string,
  options: SafeServiceOptions = {},
): Promise<{ ok: true; waiting: SafeWaiting[]; leftOut: number; more: boolean } | SafeServiceFailure> {
  const chainId = safeChainId(chainKey);
  if (chainId === null || !isAddress(safe)) return failed('input', MISSING_HERE);
  const address = normalizeEvmAddress(safe);
  const query = `safes=${address}%3A${chainId}&nonceOrder=asc&limit=${MAX_WAITING}`;
  const got = await rowsOf(`/queue/api/v1/multisig-transactions/queue?${query}`, MAX_WAITING, options);
  if ('why' in got) return failed(got.why, MISSING_HERE);
  // `listed`: what the service shows as signatures of each, once however many rows.
  const byHash = new Map<string, { tx: SafeTx; listed: Map<string, unknown>; hashDiffers: boolean }>();
  let leftOut = got.beyond;
  for (const raw of got.rows) {
    const row = record(raw);
    const tx = row && txOf(row);
    if (!row || !tx) {
      leftOut++;
      continue;
    }
    const hash = safeTxHash(chainId, address, tx);
    const theirs = row.safeTxHash;
    const payment = byHash.get(hash) ?? { tx, listed: new Map<string, unknown>(), hashDiffers: false };
    byHash.set(hash, payment);
    payment.hashDiffers ||= typeof theirs !== 'string' || theirs.toLowerCase() !== hash;
    const confirmations = Array.isArray(row.confirmations) ? (row.confirmations as unknown[]) : [];
    // No more of a row's than a payment takes: an answer has room for millions, and each one kept costs memory.
    for (const confirmation of confirmations.slice(0, MAX_SIGNATURES)) {
      const signature = record(confirmation)?.signature;
      // What is not text cannot be told from another: each counts.
      const key = typeof signature === 'string' ? signature.toLowerCase() : `?${payment.listed.size}`;
      payment.listed.set(key, signature);
    }
  }
  const waiting = [...byHash].map(([hash, { tx, listed, hashDiffers }]) => {
    const signatures = signatureCandidates([...listed.values()]);
    const read = new Set(signatures);
    const unread = [...listed.keys()].filter((key) => !read.has(key) && !APPROVAL.test(key)).length;
    return { tx, hash, signatures, hashDiffers, unread };
  });
  return { ok: true, waiting, leftOut, more: got.more };
}

/** JSON with each bigint written as the whole number it is: the service takes
 *  no text here, and a JavaScript number would round above 2^53. */
function body(fields: Record<string, string | number | bigint | string[]>): string {
  const pairs = Object.entries(fields).map(([k, v]) => `${JSON.stringify(k)}:${typeof v === 'bigint' ? v : JSON.stringify(v)}`);
  return `{${pairs.join(',')}}`;
}

/** What both writes need, or null when it is not a signed payment of a Safe. */
function signed(chainKey: string, safe: string, tx: SafeTx, signature: string) {
  const chainId = safeChainId(chainKey);
  const signatures = signatureCandidates([signature]);
  if (chainId === null || !isAddress(safe) || !signatures.length) return null;
  const address = normalizeEvmAddress(safe);
  try {
    return { chainKey, chainId, address, signatures, hash: safeTxHash(chainId, address, tx) };
  } catch {
    return null;
  }
}

type SafeSent = { ok: true; hash: string } | SafeServiceFailure;

/** Whether an answer to a write names the payment, and the signature when one
 *  was added: a proposal is answered with the payment as recorded, an added
 *  signature with a list of those added (seen on Base's test network; the
 *  schema shows one, not a list). */
function names(json: unknown, hash: string, signature: string | null): boolean {
  return [json].flat().some((item: unknown) => {
    const theirs = record(item);
    if (typeof theirs?.safeTxHash !== 'string' || theirs.safeTxHash.toLowerCase() !== hash) return false;
    return signature === null || (typeof theirs.signature === 'string' && theirs.signature.toLowerCase() === signature);
  });
}

/**
 * One write. A 201 that names what was sent has taken it. Any other success may
 * have too, so what waits on the Safe is asked, once: it is sent when what was
 * sent is there, which is what the other owners see.
 */
async function write(
  path: string,
  fields: Record<string, string | number | bigint | string[]>,
  to: { chainKey: string; address: string; hash: string },
  /** The signature that must be there too, when one is being added. */
  added: string | null,
  /** What a "not found" answer means for this write. */
  notFound: SafeServiceWhy,
  options: SafeServiceOptions,
): Promise<SafeSent> {
  const sent: SafeSent = { ok: true, hash: to.hash };
  const got = await ask(path, body(fields), options);
  if ('silent' in got) return failed('unreachable', BY_TEXT);
  if ('status' in got) {
    if (got.status < 200 || got.status >= 300) return failed(got.status === 404 ? notFound : whyOf(got.status), BY_TEXT);
  } else if (names(got.json, to.hash, added)) {
    return sent;
  }
  const list = await waitingOnSafe(to.chainKey, to.address, options);
  // Said of the payment being posted, not of the list it was looked for in.
  if (!list.ok) return failed(list.why, BY_TEXT);
  const listed = list.waiting.some((p) => p.hash === to.hash && (added === null || p.signatures.includes(added)));
  return listed ? sent : failed('answer', BY_TEXT);
}

/** Put a payment on the Safe's list, with the first owner's signature. */
export async function proposeSafeTx(
  chainKey: string,
  safe: string,
  tx: SafeTx,
  signature: string,
  options: SafeServiceOptions = {},
): Promise<SafeSent> {
  const s = signed(chainKey, safe, tx, signature);
  if (!s) return failed('input', BY_TEXT);
  const fields = { safe: s.address, chainId: s.chainId, ...tx, signatures: s.signatures };
  return write('/queue/api/v1/multisig-transactions', fields, s, null, 'refused', options);
}

/** Add an owner's signature to a payment already on the list. */
export async function addSafeSignature(
  chainKey: string,
  safe: string,
  tx: SafeTx,
  signature: string,
  options: SafeServiceOptions = {},
): Promise<SafeSent> {
  const s = signed(chainKey, safe, tx, signature);
  if (!s) return failed('input', BY_TEXT);
  const path = `/queue/api/v1/multisig-transactions/${s.hash}/signatures`;
  return write(path, { signatures: s.signatures }, s, s.signatures[0], 'missing', options);
}
