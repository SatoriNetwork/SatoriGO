// The NEB side of the Satori GO gateway, as seen from the page (the NEB engine
// design notes §6): one JSON object per POST to `<gateway>/neb/<set>`, and the
// gateway's address-history indexer at `GET <gateway>/neb/<set>/history/<lock>`.
//
// Rules, the same ones substrate/rpc.ts and zcash/rpc.ts state for their
// traffic:
//   - One host. Every URL built here is under the gateway; nothing in this
//     directory names a NEB node.
//   - The client refuses, before any request, a method the gateway would drop
//     (NEB_RPC_METHODS).
//   - A request body (a signed transaction, a lock) never appears in an error
//     message, and text from a node is length capped before it reaches an Error.
//   - Every amount becomes a bigint at the JSON boundary. A JSON number that is
//     not a safe non-negative integer, or any field this client uses that is
//     not the documented shape, is a NebRpcError kind 'shape': fail closed,
//     never guess.
//   - A broadcast is never retried here. A send that fails in transport, times
//     out, or comes back 5xx (504: "timed out, the transaction may still be in
//     the mempool") is NOT known to be unsent: the error carries `maybeSent`,
//     and the caller settles it through the send log (sendLog.ts), never by
//     sending again.

import type { NebUtxo } from './builder';
import { NEB_CHAIN_ID_HEX } from './tx';
import { GATEWAY_CLIENT_TOKEN, gatewayUrl } from '../../gateway';

/** The methods the gateway relays for `/neb/<set>` (§6). */
export const NEB_RPC_METHODS: readonly string[] = Object.freeze([
  'getinfo',
  'getblockcount',
  'getbestblockhash',
  'getblockhash',
  'getblock',
  'getrawmempool',
  'getutxos',
  'getlock',
  'gettransaction',
  'sendrawtransaction',
]);

/** The node set every wallet build uses. */
export const NEB_DEFAULT_NODE_SET = 'main';
/** Most rows one getutxos call returns (the node's cap); also our page size. */
export const NEB_UTXO_PAGE = 20_000;
/** Most pages one utxos() read follows (2,000,000 outputs): a guard against a
 *  server that keeps answering full pages, not a real wallet's size. */
export const NEB_UTXO_MAX_PAGES = 100;
/** The indexer's largest page. */
export const NEB_HISTORY_MAX_LIMIT = 200;
/** Largest transaction the network relays (spec 5.4). */
export const NEB_MAX_TX_BYTES = 100_000;

/** Reads: the gateway gives a node a few seconds and fails over. */
const READ_TIMEOUT_MS = 25_000;
/** A broadcast waits longer than the gateway's own limit, so the gateway's
 *  504 (not our timeout) is the usual "may still be in the mempool". */
const SEND_TIMEOUT_MS = 60_000;
/** A 20,000-row utxo page is about 3 MB of JSON. */
const MAX_RESPONSE_CHARS = 8 * 1024 * 1024;
const MAX_FOREIGN_TEXT = 200;
/** Most counterparties one history row may list (the indexer lists 6). */
const MAX_PARTY_LIST = 64;

export interface NebInfo {
  network: string;
  chainId: string;
  blocks: number;
  bestBlockHash: string;
  version: string;
  keylocks: boolean;
}

export type NebLockState = { state: 'open' } | { state: 'closed'; height: number } | { state: 'key'; key: string };

/**
 * Why a gateway call failed.
 *   rpc      the node (or the gateway) answered with a JSON-RPC error object;
 *            `code` is its code, the message carries its text (capped)
 *   http     the gateway answered a non-2xx status without a node error
 *            (`status`); for a send, 504 = "timed out, may still be in the
 *            mempool" (`maybeSent`)
 *   network  no answer: offline, DNS, TLS, a timeout, or the caller aborted
 *   shape    the answer is not the documented shape (not JSON, a field
 *            missing or malformed, a wrong chain), or the request was refused
 *            here before sending (`status` 0)
 */
export class NebRpcError extends Error {
  readonly code: number | null;
  /** The HTTP status when there was an answer, else 0. */
  readonly status: number;
  readonly kind: 'rpc' | 'http' | 'network' | 'shape';
  /** Only for send(): the transaction may have reached a node (transport
   *  failure, a timeout, a 5xx, an unreadable success). Never send it again. */
  readonly maybeSent: boolean;
  constructor(
    kind: NebRpcError['kind'],
    message: string,
    extra: { status?: number; code?: number | null; maybeSent?: boolean } = {},
  ) {
    super(message);
    this.name = 'NebRpcError';
    this.kind = kind;
    this.status = extra.status ?? 0;
    this.code = extra.code ?? null;
    this.maybeSent = extra.maybeSent === true;
  }
}

export interface NebPartyRow {
  lock: string;
  lockType: number;
  amount: bigint;
}

export interface NebHistoryEntry {
  txid: string;
  height: number | null;
  pos?: number;
  time: number;
  blockhash?: string;
  coinbase: boolean;
  received: bigint;
  sent: bigint;
  fee: bigint | null;
  complete?: boolean;
  to?: { list: NebPartyRow[]; more: number };
  from?: { list: NebPartyRow[]; more: number };
}

export interface NebHistoryPage {
  tip: { height: number; hash: string; time: number };
  pending: NebHistoryEntry[];
  entries: NebHistoryEntry[];
  next: string | null;
  total: number;
}

export interface NebRpc {
  /** Refuses a chain id other than NEB_CHAIN_ID_HEX and a network other than mainnet. */
  info(signal?: AbortSignal): Promise<NebInfo>;
  /** Lock type 1 only, all pages. */
  utxos(lockHex: string, signal?: AbortSignal): Promise<NebUtxo[]>;
  lockState(lockHex: string): Promise<NebLockState>;
  mempool(): Promise<string[]>;
  /** The node's txid. NebRpcError kind 'rpc' carries its refusal text. */
  send(hex: string): Promise<string>;
  /** NebRpcError kind 'http' with status 503 (catching up) / 502 (down) / 404 as they come. */
  history(lockHex: string, opts?: { limit?: number; before?: string }): Promise<NebHistoryPage>;
}

// ---------------------------------------------------------------------------
// URL, headers, small checks
// ---------------------------------------------------------------------------

/** Node-set names are one gateway path segment (the gateway's own pattern).
 *  Anything else could climb out of `/neb/<set>`, so it is refused. */
export function isValidNebNodeSet(nodeSet: string): boolean {
  return typeof nodeSet === 'string' && /^[a-z0-9-]{1,32}$/.test(nodeSet);
}

function normalizeGateway(gatewayUrl: string): string {
  const raw = typeof gatewayUrl === 'string' ? gatewayUrl.trim().replace(/\/+$/, '') : '';
  if (!raw) throw new Error('NEB needs the Satori GO gateway, and this build has none configured.');
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('The gateway URL is not a valid URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    // A local gateway over http is allowed for development only.
    throw new Error('The gateway must be reached over https.');
  }
  if (parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new Error('The gateway URL must not carry a query, fragment or credentials.');
  }
  return raw;
}

/** `<gateway>/neb/<set>`: the relay URL, also the prefix of `/history`. */
export function nebGatewayBase(gatewayUrl: string, nodeSet: string = NEB_DEFAULT_NODE_SET): string {
  if (!isValidNebNodeSet(nodeSet)) throw new Error(`Not a valid NEB node set name: "${String(nodeSet).slice(0, 40)}".`);
  return `${normalizeGateway(gatewayUrl)}/neb/${nodeSet}`;
}

/** Headers for a gateway request: the client token when there is one (not a
 *  secret, it ships in the bundle), and a JSON content type on a POST. */
export function nebGatewayHeaders(clientToken: string, post: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (post) headers['content-type'] = 'application/json';
  if (clientToken) headers['X-Satori-Client'] = clientToken;
  return headers;
}

function capText(text: unknown): string {
  const s = typeof text === 'string' ? text : String(text ?? '');
  let clean = '';
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    clean += c < 0x20 || c === 0x7f ? ' ' : ch;
  }
  return clean.length > MAX_FOREIGN_TEXT ? `${clean.slice(0, MAX_FOREIGN_TEXT)}...` : clean;
}

const HEX64_RE = /^[0-9a-f]{64}$/;
const TX_HEX_RE = /^(?:[0-9a-f]{2})+$/;
const BEFORE_RE = /^[0-9]{1,10}\.[0-9]{1,10}$/;

function shape(what: string, status = 200, maybeSent = false): NebRpcError {
  return new NebRpcError('shape', `The NEB gateway's answer ${what}.`, { status, maybeSent });
}

function refusedHere(what: string): NebRpcError {
  return new NebRpcError('shape', `NEB request refused before sending: ${what}.`);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isUint(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function isHex64(v: unknown): v is string {
  return typeof v === 'string' && HEX64_RE.test(v);
}

/** A JSON amount to bigint: a safe non-negative integer, else 'shape'. */
export function nebAmountOf(v: unknown, what: string): bigint {
  if (!isUint(v)) throw shape(`${what} had an amount that is not a safe non-negative integer`);
  return BigInt(v);
}

function checkLock(lockHex: unknown): string {
  if (!isHex64(lockHex)) throw refusedHere('a lock is 64 lowercase hex characters');
  return lockHex;
}

// ---------------------------------------------------------------------------
// Parsers, exported so the tests can drive them without a network
// ---------------------------------------------------------------------------

/** A getinfo result. Refuses another chain or network outright: a
 *  misconfigured node set must never hand a mainnet wallet another chain's
 *  tip to build against. */
export function parseNebInfo(result: unknown): NebInfo {
  if (!isObj(result)) throw shape('to getinfo is not an object');
  const { network, chainid, blocks, bestblockhash, version, keylocks } = result;
  if (typeof network !== 'string') throw shape('to getinfo has no network');
  if (!isHex64(chainid)) throw shape('to getinfo has no valid chain id');
  if (chainid !== NEB_CHAIN_ID_HEX) {
    throw new NebRpcError('shape', `The NEB node is on another chain (chain id ${chainid.slice(0, 12)}...), refused.`, { status: 200 });
  }
  if (network !== 'mainnet') {
    throw new NebRpcError('shape', `The NEB node is on "${capText(network).slice(0, 40)}", not mainnet, refused.`, { status: 200 });
  }
  if (!isUint(blocks)) throw shape('to getinfo has no valid block height');
  if (!isHex64(bestblockhash)) throw shape('to getinfo has no valid best block hash');
  if (typeof version !== 'string' || version.length === 0 || version.length > 64) throw shape('to getinfo has no valid version');
  if (typeof keylocks !== 'boolean') throw shape('to getinfo has no keylocks flag');
  return { network, chainId: chainid, blocks, bestBlockHash: bestblockhash, version: capText(version), keylocks };
}

/** One getutxos page. Rows of a lock type other than 1 are dropped (after
 *  their shape is checked); every other malformed row fails the page. */
export function parseNebUtxoPage(result: unknown, limit: number): { rows: NebUtxo[]; rawCount: number; last: { txid: string; index: number } | null } {
  if (!Array.isArray(result)) throw shape('to getutxos is not a list');
  if (result.length > limit) throw shape('to getutxos has more rows than asked for');
  const rows: NebUtxo[] = [];
  let last: { txid: string; index: number } | null = null;
  for (const raw of result) {
    if (!isObj(raw)) throw shape('to getutxos has a row that is not an object');
    const { txid, index, amount, locktype, height, coinbase } = raw;
    if (!isHex64(txid)) throw shape('to getutxos has a malformed txid');
    if (!isUint(index) || index > 0xffffffff) throw shape('to getutxos has a malformed output index');
    const value = nebAmountOf(amount, 'to getutxos');
    if (!isUint(locktype) || locktype > 255) throw shape('to getutxos has a malformed lock type');
    if (!isUint(height)) throw shape('to getutxos has a malformed height');
    if (typeof coinbase !== 'boolean') throw shape('to getutxos has a malformed coinbase flag');
    last = { txid, index };
    if (locktype !== 1) continue;
    rows.push({ txid, index, amount: value, lockType: 1, height, coinbase });
  }
  return { rows, rawCount: result.length, last };
}

export function parseNebLockState(result: unknown): NebLockState {
  if (!isObj(result)) throw shape('to getlock is not an object');
  if (result.state === 'open') return { state: 'open' };
  if (result.state === 'closed') {
    if (!isUint(result.height)) throw shape('to getlock has a closed state without a height');
    return { state: 'closed', height: result.height };
  }
  if (result.state === 'key') {
    if (!isHex64(result.key)) throw shape('to getlock has a key state without a valid key');
    return { state: 'key', key: result.key };
  }
  throw shape('to getlock has an unknown state');
}

export function parseNebMempool(result: unknown): string[] {
  if (!Array.isArray(result)) throw shape('to getrawmempool is not a list');
  for (const t of result) if (!isHex64(t)) throw shape('to getrawmempool has a malformed txid');
  return [...new Set(result as string[])];
}

function parseParties(v: unknown, what: string): { list: NebPartyRow[]; more: number } {
  if (!isObj(v) || !Array.isArray(v.list) || v.list.length > MAX_PARTY_LIST) throw shape(`from history has a malformed ${what} list`);
  if (!isUint(v.more)) throw shape(`from history has a malformed ${what} count`);
  const list = v.list.map((p: unknown) => {
    if (!isObj(p) || !isHex64(p.lock)) throw shape(`from history has a malformed ${what} lock`);
    if (!isUint(p.locktype) || p.locktype > 255) throw shape(`from history has a malformed ${what} lock type`);
    return { lock: p.lock, lockType: p.locktype, amount: nebAmountOf(p.amount, 'from history') };
  });
  return { list, more: v.more };
}

function parseHistoryEntry(v: unknown, pending: boolean): NebHistoryEntry {
  if (!isObj(v)) throw shape('from history has a row that is not an object');
  if (!isHex64(v.txid)) throw shape('from history has a malformed txid');
  if (!isUint(v.time)) throw shape('from history has a malformed time');
  if (typeof v.coinbase !== 'boolean') throw shape('from history has a malformed coinbase flag');
  const entry: NebHistoryEntry = {
    txid: v.txid,
    height: null,
    time: v.time,
    coinbase: v.coinbase,
    received: nebAmountOf(v.received, 'from history'),
    sent: nebAmountOf(v.sent, 'from history'),
    fee: v.fee === null ? null : nebAmountOf(v.fee, 'from history'),
  };
  if (pending) {
    if (v.height !== null) throw shape('from history has a pending row with a height');
    if (v.complete !== undefined) {
      if (typeof v.complete !== 'boolean') throw shape('from history has a malformed complete flag');
      entry.complete = v.complete;
    }
  } else {
    if (!isUint(v.height)) throw shape('from history has a malformed height');
    if (!isUint(v.pos)) throw shape('from history has a malformed position');
    if (!isHex64(v.blockhash)) throw shape('from history has a malformed block hash');
    entry.height = v.height;
    entry.pos = v.pos;
    entry.blockhash = v.blockhash;
  }
  if (v.to !== undefined) entry.to = parseParties(v.to, 'recipient');
  if (v.from !== undefined) entry.from = parseParties(v.from, 'sender');
  return entry;
}

/** The indexer's answer (§6). The lock and lock type it names must be the
 *  ones asked for. */
export function parseNebHistory(body: unknown, lockHex: string): NebHistoryPage {
  if (!isObj(body)) throw shape('from history is not an object');
  const tip = body.tip;
  if (!isObj(tip) || !isUint(tip.height) || !isHex64(tip.hash) || !isUint(tip.time)) throw shape('from history has no valid tip');
  if (body.lock !== lockHex) throw shape('from history is for another lock');
  if (body.locktype !== 1) throw shape('from history is for another lock type');
  if (!Array.isArray(body.pending) || !Array.isArray(body.entries)) throw shape('from history has no lists');
  if (body.next !== null && (typeof body.next !== 'string' || !BEFORE_RE.test(body.next))) throw shape('from history has a malformed cursor');
  if (!isUint(body.total)) throw shape('from history has a malformed total');
  return {
    tip: { height: tip.height, hash: tip.hash, time: tip.time },
    pending: body.pending.map((e: unknown) => parseHistoryEntry(e, true)),
    entries: body.entries.map((e: unknown) => parseHistoryEntry(e, false)),
    next: body.next,
    total: body.total,
  };
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

/** Joins the caller's signal and a timeout into one controller. */
function linkedAbort(signal: AbortSignal | undefined, timeoutMs: number): { ctrl: AbortController; done: () => void; timedOut: () => boolean } {
  const ctrl = new AbortController();
  let timed = false;
  const timer = setTimeout(() => {
    timed = true;
    ctrl.abort();
  }, timeoutMs);
  const onOuter = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onOuter, { once: true });
  }
  return {
    ctrl,
    done: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onOuter);
    },
    timedOut: () => timed,
  };
}

interface RawAnswer {
  status: number;
  ok: boolean;
  text: string;
}

let nextId = 1;

/**
 * A client for the gateway's `/neb/<set>` routes. `token` is the shared client
 * identifier sent as `X-Satori-Client` (not a secret: it ships in the bundle);
 * an empty token sends no header, and the gateway then authenticates the
 * extension by its Origin. Throws synchronously on a missing or malformed
 * gateway URL or node set.
 */
export function nebRpc(gatewayUrl: string, token: string, nodeSet: string = NEB_DEFAULT_NODE_SET): NebRpc {
  const base = nebGatewayBase(gatewayUrl, nodeSet);
  const tok = typeof token === 'string' ? token : '';

  async function request(what: string, url: string, init: RequestInit, signal: AbortSignal | undefined, submit: boolean, timeoutMs: number): Promise<RawAnswer> {
    const link = linkedAbort(signal, timeoutMs);
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: link.ctrl.signal, cache: 'no-store', credentials: 'omit' });
    } catch (e) {
      link.done();
      const why = signal?.aborted ? 'was cancelled' : link.timedOut() ? 'got no answer in time' : `could not reach the network: ${capText((e as Error)?.message)}`;
      throw new NebRpcError('network', `The NEB request (${what}) ${why}.${submit ? ' The transaction may still go through.' : ''}`, { maybeSent: submit });
    }
    let text: string;
    try {
      text = await res.text();
    } catch {
      link.done();
      throw new NebRpcError('network', `The NEB answer was cut off (${what}).${submit ? ' The transaction may still go through.' : ''}`, {
        status: res.status,
        maybeSent: submit,
      });
    }
    link.done();
    if (text.length > MAX_RESPONSE_CHARS) throw shape(`to ${what} is too large`, res.status, submit);
    return { status: res.status, ok: res.ok, text };
  }

  async function call(method: string, params: unknown[], signal?: AbortSignal): Promise<unknown> {
    if (!NEB_RPC_METHODS.includes(method)) throw refusedHere(`method not allowed: ${capText(method).slice(0, 64)}`);
    const submit = method === 'sendrawtransaction';
    const id = nextId++;
    const { status, ok, text } = await request(
      method,
      base,
      { method: 'POST', headers: nebGatewayHeaders(tok, true), body: JSON.stringify({ id, method, params }) },
      signal,
      submit,
      submit ? SEND_TIMEOUT_MS : READ_TIMEOUT_MS,
    );
    let body: unknown = undefined;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON: handled below */
    }
    const obj = isObj(body) ? body : null;
    const err = obj && isObj(obj.error) ? obj.error : null;
    const errCode = err && typeof err.code === 'number' && Number.isSafeInteger(err.code) ? err.code : null;
    const errText = err ? `: ${capText(err.message)}` : '';

    // A broadcast that ended in any 5xx is not known to be unsent. 504 is the
    // gateway's "timed out, the transaction may still be in the mempool".
    if (submit && status >= 500) {
      throw new NebRpcError(
        'http',
        status === 504
          ? 'The network did not confirm the payment in time; it may still be in the mempool. Do not send it again.'
          : `The NEB gateway answered HTTP ${status} while sending; the payment may still go through.`,
        { status, code: errCode, maybeSent: true },
      );
    }
    if (!ok) {
      // The gateway's own refusals (400/403/404/413/429/502/504) carry a
      // JSON-RPC style error; the HTTP status is what the caller acts on.
      throw new NebRpcError('http', `The NEB gateway answered HTTP ${status} (${method})${errText}`, { status, code: errCode });
    }
    if (!obj) throw shape(`to ${method} is not JSON`, status, submit);
    if (err) {
      // The node's refusal: nothing was accepted (for a send, a rejection).
      throw new NebRpcError('rpc', `The NEB node refused ${method}${errText}`, { status, code: errCode });
    }
    if (obj.error !== null && obj.error !== undefined) throw shape(`to ${method} has a malformed error field`, status, submit);
    if (!('result' in obj)) throw shape(`to ${method} has no result`, status, submit);
    if (obj.id !== id) throw shape(`to ${method} does not match the request`, status, submit);
    return obj.result;
  }

  return {
    async info(signal) {
      return parseNebInfo(await call('getinfo', [], signal));
    },

    async utxos(lockHex, signal) {
      const lock = checkLock(lockHex);
      const out: NebUtxo[] = [];
      const seen = new Set<string>();
      let after: { txid: string; index: number } | null = null;
      for (let page = 0; ; page++) {
        if (page >= NEB_UTXO_MAX_PAGES) throw shape('to getutxos did not end after the page limit');
        const params = [lock, NEB_UTXO_PAGE, after ? after.txid : null, after ? after.index : null, 1];
        const { rows, rawCount, last } = parseNebUtxoPage(await call('getutxos', params, signal), NEB_UTXO_PAGE);
        for (const r of rows) {
          const key = `${r.txid}:${r.index}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(r);
        }
        if (rawCount < NEB_UTXO_PAGE || !last) break;
        if (after && last.txid === after.txid && last.index === after.index) throw shape('to getutxos repeated a page');
        after = last;
      }
      return out;
    },

    async lockState(lockHex) {
      return parseNebLockState(await call('getlock', [1, checkLock(lockHex)]));
    },

    async mempool() {
      return parseNebMempool(await call('getrawmempool', []));
    },

    async send(hex) {
      const h = typeof hex === 'string' ? hex.toLowerCase() : '';
      if (!TX_HEX_RE.test(h)) throw refusedHere('the transaction is not hex');
      if (h.length > 2 * NEB_MAX_TX_BYTES) throw refusedHere('the transaction is too large');
      const result = await call('sendrawtransaction', [h]);
      if (!isHex64(result)) {
        throw new NebRpcError('shape', 'The NEB node accepted the payment but its answer is not a txid. It may still go through.', {
          status: 200,
          maybeSent: true,
        });
      }
      return result;
    },

    async history(lockHex, opts = {}) {
      const lock = checkLock(lockHex);
      const q = new URLSearchParams({ type: '1' });
      if (opts.limit !== undefined) {
        if (!isUint(opts.limit) || opts.limit < 1 || opts.limit > NEB_HISTORY_MAX_LIMIT) {
          throw refusedHere(`history limit is 1 to ${NEB_HISTORY_MAX_LIMIT}`);
        }
        q.set('limit', String(opts.limit));
      }
      if (opts.before !== undefined) {
        if (typeof opts.before !== 'string' || !BEFORE_RE.test(opts.before)) throw refusedHere('history cursor is "<height>.<pos>"');
        q.set('before', opts.before);
      }
      const { status, ok, text } = await request('history', `${base}/history/${lock}?${q.toString()}`, { method: 'GET', headers: nebGatewayHeaders(tok, false) }, undefined, false, READ_TIMEOUT_MS);
      let body: unknown = undefined;
      try {
        body = JSON.parse(text);
      } catch {
        /* handled below */
      }
      if (!ok) {
        const err = isObj(body) && isObj(body.error) ? body.error : null;
        const what = status === 503 ? ' (the history index is catching up)' : status === 502 ? ' (history is unavailable)' : '';
        throw new NebRpcError('http', `The NEB history answered HTTP ${status}${what}${err ? `: ${capText(err.message)}` : ''}`, {
          status,
          code: err && typeof err.code === 'number' && Number.isSafeInteger(err.code) ? err.code : null,
        });
      }
      if (body === undefined) throw shape('from history is not JSON', status);
      return parseNebHistory(body, lock);
    },
  };
}

/** The client for this build's gateway and token (the values vite injects;
 *  see src/services/gateway.ts). Throws when the build has no gateway: NEB has
 *  no other route. */
export function defaultNebRpc(nodeSet: string = NEB_DEFAULT_NODE_SET): NebRpc {
  return nebRpc(gatewayUrl(), GATEWAY_CLIENT_TOKEN, nodeSet);
}
