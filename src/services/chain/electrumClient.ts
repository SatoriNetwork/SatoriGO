// Electrum-over-WebSocket (wss) transport client for the Evrmore wallet.
//
// Chrome MV3 / browser environment: uses the native `WebSocket` global (also
// present in Node 21+, which is how the tests exercise it). No 'ws' package, no
// Node APIs, CSP-safe, Uint8Array/strings only.
//
// Protocol: each JSON-RPC request is one text WebSocket message, terminated with
// '\n' except to the gateway's bridge (see lineEnd). Each response is a text
// message containing one JSON object, but we stay robust and split every inbound
// message on '\n', parsing each non-empty line as its own JSON-RPC frame.
// Replies are correlated to requests by their `id`; unsolicited subscription
// notifications (a `method`, no `id`) are ignored.

import {
  type ElectrumClient,
  type ElectrumBalance,
  type ElectrumHistoryItem,
  type ElectrumUtxo,
} from './electrumTypes';
import {
  getElectrumServerPool,
  electrumWssUrl,
  parseServerUrl,
  ELECTRUM_METHODS,
  type ElectrumEndpoint,
} from './network';
import { networkFor, type ChainId } from './chainParams';

// Identifiers advertised in the server.version handshake.
const CLIENT_NAME = 'Satori-GO-Wallet';

// Protocol negotiation is a RANGE [min, max], not a fixed version, because the
// server picks the highest version it supports within it. A fixed value is a
// hard requirement: sending "1.10" made every Fulcrum server reject the
// handshake with "Unsupported protocol version" (Fulcrum caps at 1.6), so the
// client never connected and the whole chain showed as offline.
//
// The MAX is deliberately 1.6, not the newest protocol in existence. The range
// must not exceed the protocol this client's METHOD SET targets: every read
// here is `blockchain.scripthash.*`, which belongs to the 1.4-1.6 family.
// ElectrumX 2.0.0 offers 1.7.0, and negotiating it made the server answer
// `unknown method "blockchain.scripthash.get_balance"` on EVERY read, i.e. a
// connected socket that can do nothing. Raise this ONLY together with the
// method names. Verified live against all three chains: EVR, BTGS and LTC all
// negotiate 1.6 and serve get_balance + listunspent correctly.
/** Rejection messages for a call made before/after the socket is usable. These
 *  reach the SEND screen, whose friendlyError() falls through to showing the
 *  raw string, so a user tapping Review right after a chain switch used to read
 *  "Electrum client is not connected". Exported so the UI matches the constant
 *  instead of a copied literal that can drift out of sync. */
export const ELECTRUM_CLOSED = 'electrum-closed';
export const ELECTRUM_NOT_CONNECTED = 'electrum-not-connected';
/** A server that holds another chain than the one it was connected for. */
const OTHER_CHAIN = 'electrum-other-chain';
/** A request whose connection the server closed, once nothing more is tried. */
const DROPPED = 'WebSocket closed with request pending';

const PROTOCOL_MIN = '1.4';
const PROTOCOL_MAX = '1.6';

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

/** How long an open socket may sit with no request before it is closed.
 *
 *  The gateway caps concurrent Electrum sockets PER CLIENT IP across all chains,
 *  so a socket nobody is using takes a slot another chain may need. 45 s is
 *  chosen against the two periodic readers:
 *  - the wallet page refreshes its active chain every 20 s while visible
 *    (AUTO_REFRESH_MS in liveStore), so 45 s outlasts two ticks and the chain
 *    the user is looking at never drops between them, even when one tick is
 *    skipped because the previous refresh was still running;
 *  - the background deposit poll runs once a minute, and releases each chain
 *    explicitly when it is done with it (releaseWhenIdle), so it does not rely
 *    on this timer at all.
 *  A released socket reconnects on the next request (see request()), so the
 *  only cost of a release is one handshake. */
export const ELECTRUM_IDLE_RELEASE_MS = 45_000;

/** Reconnect backoff after a connect attempt in which EVERY server of the pool
 *  failed. A refused WebSocket (the gateway's per-IP cap answers 429) is not
 *  visible to page JavaScript: it arrives as an error/close before open, which
 *  is exactly a failed attempt here. Without a backoff every read of a refresh
 *  (and every address of a scan) opened its own socket and was refused again,
 *  about a dozen attempts in a few seconds. Delays double from 1 s and stop at
 *  30 s, so a chain recovers within half a minute of the cap freeing up. */
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
/** Random extra delay, as a fraction of the nominal delay, so several contexts
 *  refused at the same moment do not retry in lockstep. Only ever ADDED, so a
 *  retry never comes sooner than the nominal schedule. */
const BACKOFF_JITTER = 0.25;

/** Nominal-plus-jitter delay before the next connect attempt after `failures`
 *  consecutive failed attempts (failures >= 1). Exported for the tests. */
export function electrumBackoffDelayMs(failures: number, random: () => number = Math.random): number {
  const exp = Math.min(Math.max(failures, 1) - 1, 30);
  const nominal = Math.min(BACKOFF_BASE_MS * 2 ** exp, BACKOFF_MAX_MS);
  const r = Math.min(Math.max(random(), 0), 1);
  return Math.round(nominal * (1 + BACKOFF_JITTER * r));
}

export interface ElectrumClientOptions {
  requestTimeoutMs?: number;
  connectTimeoutMs?: number;
  /** Lets tests inject a mock; defaults to the global WebSocket. */
  WebSocketImpl?: typeof WebSocket;
  /** Which chain's server pool this client resolves at connect time when no
   *  explicit `servers` list is given. Default = Evrmore. Ravencoin clients pass
   *  'ravencoin-mainnet'. Ignored when an explicit `servers` array is supplied. */
  chainId?: string;
  /** Idle period before an unused socket is closed. Default
   *  ELECTRUM_IDLE_RELEASE_MS; tests pass a short value. */
  idleReleaseMs?: number;
  /** Source of the backoff jitter in [0, 1). Default Math.random; tests pin it. */
  random?: () => number;
  /** Ask again what was out when the server closed the connection (see
   *  askAlone). False on the connections that do that asking. Default true. */
  askAgain?: boolean;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  method: string;
  params: unknown[];
}

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params: unknown[];
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | null;
  method?: string; // present on subscription notifications
  result?: unknown;
  error?: { code?: number; message?: string } | string | null;
}

/** A field a reply gets beside `sats_in_circulation`: its digits as the server
 *  wrote them. JSON.parse rounds a whole number above 2^53, which an asset's
 *  supply can reach. */
export const SUPPLY_DIGITS = 'sats_in_circulation_digits';
const SUPPLY = /"sats_in_circulation":\s*(\d+)(?=\s*[,}])/g;

export class WssElectrumClient implements ElectrumClient {
  /** Explicit server list captured at construction (used by unit tests). When
   *  null the live pool is resolved lazily at connect time (getElectrumServerPool)
   *  so user-configured servers added after startup are honoured. */
  private readonly explicitServers: ElectrumEndpoint[] | null;
  private readonly requestTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly WebSocketImpl: typeof WebSocket;
  /** Chain whose pool doConnect() resolves when no explicit servers were given.
   *  Mutable so the foreground service can retarget it on an active-wallet chain
   *  change (setPoolChain); the client is closed on change so the next connect
   *  re-resolves against the new chain's pool. */
  private poolChainId: string | undefined;

  private readonly options: ElectrumClientOptions;
  private readonly askAgain: boolean;
  /** The server the socket was last opened to. */
  private server: ElectrumEndpoint | null = null;
  /** Requests that were out when the server closed a connection and have not
   *  been answered since. Any of them may be what closed it, so none goes on
   *  the shared socket again: each is asked alone. */
  private readonly suspects = new Set<string>();
  /** Those of them that closed a connection with nothing else out on it. Kept
   *  over close(), which the app coming back calls. */
  private readonly closers = new Set<string>();
  /** The lone asks, one after another, and how many have not ended. */
  private lone: Promise<unknown> = Promise.resolve();
  private loneLeft = 0;
  /** The connections the lone asks are made on, by the servers they may use. */
  private readonly sides = new Map<string, WssElectrumClient>();

  private ws: WebSocket | null = null;
  /** The socket whose server has passed the handshake, the only one a request goes out on. */
  private verified: WebSocket | null = null;
  /** What ends each message on the socket being used. The gateway's bridge hands
   *  a message to its server as one line and ends it itself: a newline of ours
   *  would be a second, empty line there, which the server takes as a bad
   *  request. */
  private lineEnd = '\n';
  /** When the server was last heard from (the socket opened or a message
   *  arrived). A socket can stay OPEN to the page after the far end is gone,
   *  e.g. once a phone has slept: then nothing is heard at all. */
  private lastHeardAt = 0;
  private url: string | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private closed = false;
  /** In-flight connect promise, shared by concurrent connect() callers so they
   *  don't each open (and mutually close) a socket. */
  private connecting: Promise<void> | null = null;
  /** Bumped by close(). A connect attempt started under an older generation is
   *  stale: it must not go on to the next server or adopt a socket, otherwise a
   *  close() during a connect (a chain switch) let the old attempt finish on
   *  the OLD chain's next server and leave that socket open behind the new one. */
  private generation = 0;
  /** Rejects the socket attempt currently in connectTo(), so close() ends it at
   *  once instead of leaving it to the connect timeout. */
  private abortAttempt: ((err: Error) => void) | null = null;

  private readonly idleReleaseMs: number;
  private readonly random: () => number;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** True after the idle timer (or releaseWhenIdle), or the server, closed the
   *  socket. Only in this state does request() reconnect by itself: not after
   *  close(), nor after a server that fell silent. */
  private released = false;
  /** Consecutive connect attempts in which every server failed. */
  private connectFailures = 0;
  /** Epoch ms before which connect() refuses to open a socket (backoff). */
  private retryAt = 0;

  constructor(servers?: ElectrumEndpoint[], opts: ElectrumClientOptions = {}) {
    // An explicit array (as the tests pass) is used verbatim; with no argument
    // the pool is resolved live in doConnect() from getElectrumServerPool().
    this.explicitServers = servers ?? null;
    this.poolChainId = opts.chainId;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.connectTimeoutMs = opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.idleReleaseMs = opts.idleReleaseMs ?? ELECTRUM_IDLE_RELEASE_MS;
    this.random = opts.random ?? Math.random;
    const impl = opts.WebSocketImpl ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (!impl) {
      throw new Error('No WebSocket implementation available (pass opts.WebSocketImpl).');
    }
    this.WebSocketImpl = impl;
    this.options = opts;
    this.askAgain = opts.askAgain ?? true;
  }

  /** Connect if needed. Idempotent and concurrency-safe: an already-open client
   *  returns immediately, and concurrent callers share one in-flight attempt
   *  (otherwise each would open a socket and close the others' — which shows up
   *  as "WebSocket closed before the connection is established"). */
  async connect(): Promise<void> {
    if (this.isConnected()) return;
    if (this.connecting) return this.connecting;
    // Backoff after failed attempts: refuse without opening a socket. The
    // caller sees the same "not connected" it would see after a failed
    // attempt, so the chain shows offline exactly as before.
    if (Date.now() < this.retryAt) throw new Error(ELECTRUM_NOT_CONNECTED);
    const attempt = this.doConnect();
    this.connecting = attempt;
    try {
      await attempt;
    } finally {
      // Only clear our own attempt: close() may already have dropped it and a
      // newer connect() may own the slot by now.
      if (this.connecting === attempt) this.connecting = null;
    }
  }

  /** The servers this client may use: the explicit list (unit tests) as it
   *  is, else the chain's pool as configured now. */
  private pool(): ElectrumEndpoint[] {
    return this.explicitServers ?? getElectrumServerPool(this.poolChainId);
  }

  /** Try each configured server in order until one connects + handshakes. */
  private async doConnect(): Promise<void> {
    const gen = this.generation;
    this.closed = false;
    const errors: string[] = [];
    // Resolved now, so servers the user configures AFTER startup are honoured.
    for (const server of this.pool()) {
      const url = electrumWssUrl(server);
      this.lineEnd = server.gateway ? '' : '\n';
      try {
        await this.connectTo(url, server.protocols);
        // close() ran while the handshake was finishing. It already tore this
        // attempt's socket down; this.ws may by now be a newer attempt's.
        if (gen !== this.generation) throw new Error(ELECTRUM_CLOSED);
        this.url = url;
        this.server = server;
        this.released = false;
        this.connectFailures = 0;
        this.retryAt = 0;
        this.armIdleTimer();
        return;
      } catch (err) {
        // A stale attempt stops here: close() already tore its socket down, and
        // this.ws may now be a NEWER attempt's socket, which must survive.
        if (gen !== this.generation) throw new Error(ELECTRUM_CLOSED);
        errors.push(`${url}: ${(err as Error).message}`);
        // Ensure a half-open socket from the failed attempt is torn down.
        this.teardownSocket();
      }
    }
    this.connectFailures += 1;
    this.retryAt = Date.now() + electrumBackoffDelayMs(this.connectFailures, this.random);
    throw new Error(`All Electrum servers failed. ${errors.join('; ')}`);
  }

  /** Open one socket, wire handlers, run the handshake.
   *
   *  `protocols` is passed to the WebSocket constructor ONLY when the endpoint
   *  carries some, which today means only the Satori GO gateway bridge (its
   *  ['satori-v1', <clientToken>] pair is how the gateway authenticates the
   *  socket). A plain public ElectrumX node must be opened with NO subprotocol:
   *  it would not echo one back, and a server that does not select a requested
   *  subprotocol makes the BROWSER fail the handshake. So this is not a
   *  cosmetic distinction, offering the pair to everything would break every
   *  public node in the pool. */
  private connectTo(url: string, protocols?: string[]): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let ws: WebSocket;
      try {
        ws = protocols && protocols.length > 0
          ? new this.WebSocketImpl(url, protocols)
          : new this.WebSocketImpl(url);
      } catch (err) {
        reject(new Error(`WebSocket construction failed: ${(err as Error).message}`));
        return;
      }
      this.ws = ws;

      const connectTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        reject(new Error(`connect timeout after ${this.connectTimeoutMs}ms`));
      }, this.connectTimeoutMs);

      // close() ends this attempt at once (its socket is torn down there).
      this.abortAttempt = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        reject(err);
      };

      ws.onmessage = (ev: MessageEvent) => this.onMessage(ev);

      ws.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        reject(new Error('WebSocket error during connect'));
      };

      ws.onclose = () => {
        if (!settled) {
          settled = true;
          clearTimeout(connectTimer);
          reject(new Error('WebSocket closed during connect'));
          return;
        }
        // The server closed a connection that was in use: a failed attempt's
        // socket is torn down, handlers and all, before its close arrives.
        this.onSocketClosed();
      };

      ws.onopen = () => {
        this.lastHeardAt = Date.now();
        // Perform the handshake. Only after it resolves do we consider the
        // connection usable.
        this.handshake()
          .then(() => {
            if (settled) return;
            settled = true;
            clearTimeout(connectTimer);
            this.verified = ws;
            resolve();
          })
          .catch((err: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(connectTimer);
            try {
              ws.close();
            } catch {
              /* ignore */
            }
            reject(new Error(`handshake failed: ${err.message}`));
          });
      };
    });
  }

  private async handshake(): Promise<void> {
    const reply = await this.ask<[string, string]>(ELECTRUM_METHODS.version, [
      CLIENT_NAME,
      [PROTOCOL_MIN, PROTOCOL_MAX],
    ]);
    // A valid reply looks like ["ElectrumX Evrmore 1.12","1.10"] or, on a server
    // that caps lower, ["Fulcrum 2.1.0","1.6"].
    if (!Array.isArray(reply) || reply.length < 2) {
      throw new Error(`unexpected server.version reply: ${JSON.stringify(reply)}`);
    }
    await this.checkChain();
  }

  /** Nothing is read from a server, or sent through it, before it has shown that it holds the client's chain: the
   *  header after the chain's first block names that block, and Bitcoin's and BLAKE2b's must name their split
   *  too. As Electrum does with its own chain, a server that does not answer is not used. The header is asked and
   *  not server.features: Evrmore's servers give a genesis hash of all zeros there, and BLAKE2b's give Bitcoin's. */
  private async checkChain(): Promise<void> {
    const net = networkFor((this.poolChainId ?? 'mainnet') as ChainId);
    const blocks = [{ height: 0, hash: net.genesisHash }, ...(net.splitBlock ? [net.splitBlock] : [])];
    for (const { height, hash } of blocks) {
      const header = await this.ask<string>(ELECTRUM_METHODS.blockHeader, [height + 1]);
      // Bytes 4..36 of a header, on every one of these chains, are the hash of the block before, backwards.
      const before = header.slice(8, 72).match(/../g)?.reverse().join('');
      if (before !== hash) throw new Error(OTHER_CHAIN);
    }
  }

  /** JSON-RPC call. Correlates the reply by id; rejects on error/timeout/close. */
  request<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
    if (!this.closed && this.suspects.size > 0 && this.suspects.has(askKey(method, params))) {
      return this.askAlone<T>(method, params);
    }
    // The socket was closed for being idle, not for failing: reconnect on
    // demand so a caller that reads without connecting first (the send path's
    // fee, UTXO and broadcast calls) is not broken by the idle release. Any
    // connect failure, the backoff included, reads as "not connected", the
    // same answer such a caller got before the idle release existed.
    if (this.released && !this.closed && !this.isConnected()) {
      return this.connect().then(
        () => this.request<T>(method, params),
        () => {
          throw new Error(ELECTRUM_NOT_CONNECTED);
        },
      );
    }
    // An open socket is not yet one to ask: the handshake may still be out.
    if (!this.closed && !this.isConnected()) return Promise.reject(new Error(ELECTRUM_NOT_CONNECTED));
    return this.ask<T>(method, params);
  }

  /** Put one request on the socket. Only request() and the handshake call this. */
  private ask<T>(method: string, params: unknown[]): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.closed) {
        reject(new Error(ELECTRUM_CLOSED));
        return;
      }
      const ws = this.ws;
      if (!ws || ws.readyState !== this.WebSocketImpl.OPEN) {
        reject(new Error(ELECTRUM_NOT_CONNECTED));
        return;
      }

      const id = this.nextId++;
      const payload: JsonRpcRequest = { jsonrpc: '2.0', id, method, params };
      // A request in flight keeps the socket: no idle release until it settles.
      this.clearIdleTimer();

      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`request timeout after ${this.requestTimeoutMs}ms (${method})`));
        // Nothing at all heard from the server for the whole wait: the socket
        // only looks open. Drop it, so the next request (which connects first)
        // opens a new one instead of timing out on this one forever.
        if (this.ws === ws && Date.now() - this.lastHeardAt >= this.requestTimeoutMs) {
          this.rejectAllPending(new Error('Electrum connection lost (no reply from the server)'));
          this.teardownSocket();
          // rejectAllPending armed the idle clock while the socket still looked
          // connected; there is no socket to release now.
          this.clearIdleTimer();
        }
        this.onRequestSettled();
      }, this.requestTimeoutMs);

      this.pending.set(id, {
        resolve: (value: unknown) => {
          (resolve as (value: unknown) => void)(value);
          this.onRequestSettled();
        },
        reject: (reason: Error) => {
          reject(reason);
          this.onRequestSettled();
        },
        timer,
        method,
        params,
      });

      try {
        ws.send(JSON.stringify(payload) + this.lineEnd);
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error(`failed to send request (${method}): ${(err as Error).message}`));
        this.onRequestSettled();
      }
    });
  }

  /** After a request settles: once nothing is in flight, start the idle clock. */
  private onRequestSettled(): void {
    if (this.pending.size === 0 && this.isConnected()) this.armIdleTimer();
  }

  private armIdleTimer(): void {
    this.clearIdleTimer();
    if (!(this.idleReleaseMs > 0) || !Number.isFinite(this.idleReleaseMs)) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.releaseWhenIdle();
    }, this.idleReleaseMs);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  /** Close the socket now if nothing is in flight; the next request reconnects
   *  on demand (see request()). Leaves a busy or connecting client alone. */
  releaseWhenIdle(): void {
    if (this.closed || this.connecting || this.pending.size > 0) return;
    if (!this.ws) return;
    this.clearIdleTimer();
    this.teardownSocket();
    this.url = null;
    this.released = true;
  }

  /** Lift the backoff for one immediate attempt (a user action). The failure
   *  count stays, so another failure continues the schedule where it was. */
  retryNow(): void {
    this.retryAt = 0;
  }

  private onMessage(ev: MessageEvent): void {
    this.lastHeardAt = Date.now();
    const raw = typeof ev.data === 'string' ? ev.data : String(ev.data);
    // A single message may hold multiple newline-delimited JSON objects.
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let frame: JsonRpcResponse;
      try {
        frame = JSON.parse(trimmed.replace(SUPPLY, `$&,"${SUPPLY_DIGITS}":"$1"`)) as JsonRpcResponse;
      } catch {
        // Non-JSON garbage: ignore rather than crash.
        continue;
      }
      this.dispatch(frame);
    }
  }

  private dispatch(frame: JsonRpcResponse): void {
    // Unsolicited subscription notification: a `method` and no numeric `id`.
    if (typeof frame.id !== 'number') {
      // Nothing to correlate; ignore safely (covers header/scripthash subs).
      return;
    }
    const pending = this.pending.get(frame.id);
    if (!pending) return; // late/duplicate reply after timeout — ignore.
    this.pending.delete(frame.id);
    if (pending.timer) clearTimeout(pending.timer);

    if (frame.error != null) {
      pending.reject(new Error(`Electrum error: ${electrumErrorText(frame.error)}`));
      return;
    }
    pending.resolve(frame.result);
  }

  private onSocketClosed(): void {
    const lost = Array.from(this.pending.values());
    this.pending.clear();
    this.clearIdleTimer();
    this.teardownSocket();
    this.url = null;
    this.released = true;
    for (const p of lost) {
      clearTimeout(p.timer);
      // What sends money out is never sent twice by this.
      if (!this.askAgain || p.method === ELECTRUM_METHODS.txBroadcast) p.reject(new Error(DROPPED));
      else this.askAlone(p.method, p.params).then(p.resolve, p.reject);
    }
  }

  /** Ask with nothing else out, on a connection of its own, so that what closes
   *  it takes no other request with it and the shared one goes on. A transaction
   *  that closes it alone (a reply too big for that server) is asked of the
   *  chain's other servers; they learn one transaction's id and none of the
   *  wallet's addresses, so an address's own read is never asked of them. */
  private askAlone<T>(method: string, params: unknown[]): Promise<T> {
    const generation = this.generation;
    const server = this.server!;
    const key = askKey(method, params);
    this.suspects.add(key);
    this.loneLeft += 1;
    const turn = this.lone.then(async () => {
      if (generation !== this.generation) throw new Error(ELECTRUM_CLOSED);
      try {
        const value = await this.askOn<T>([server], method, params);
        this.suspects.delete(key);
        this.closers.delete(key);
        return value;
      } catch (err) {
        if ((err as Error).message !== DROPPED) throw err;
        this.closers.add(key);
        if (method !== ELECTRUM_METHODS.txGet) throw err;
        const url = electrumWssUrl(server);
        const others = this.pool().filter((s) => electrumWssUrl(s) !== url);
        if (others.length === 0) throw err;
        return this.askOn<T>(others, method, params);
      }
    });
    this.lone = turn
      .catch(() => {})
      .then(() => {
        this.loneLeft -= 1;
        if (this.loneLeft === 0) this.sides.forEach((side) => side.releaseWhenIdle());
      });
    return turn;
  }

  private async askOn<T>(servers: ElectrumEndpoint[], method: string, params: unknown[]): Promise<T> {
    const key = servers.map(electrumWssUrl).join(' ');
    let side = this.sides.get(key);
    if (!side) {
      // Kept, so that a server refusing connections is backed off from.
      side = new WssElectrumClient(servers, { ...this.options, chainId: this.poolChainId, askAgain: false });
      this.sides.set(key, side);
    }
    await side.connect().catch(() => {
      throw new Error(ELECTRUM_NOT_CONNECTED);
    });
    return side.request<T>(method, params);
  }

  private rejectAllPending(err: Error): void {
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const p of entries) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(err);
    }
  }

  private teardownSocket(): void {
    const ws = this.ws;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
  }

  /** Clear timers, reject pending, close the socket. Idempotent. */
  close(): void {
    // Whatever connect attempt is running belongs to the state being closed:
    // end it here so it cannot go on to another server (see `generation`).
    this.generation += 1;
    this.connecting = null;
    const abort = this.abortAttempt;
    this.abortAttempt = null;
    this.clearIdleTimer();
    this.released = false;
    this.suspects.clear();
    this.closers.forEach((key) => this.suspects.add(key));
    this.sides.forEach((side) => side.close());
    this.sides.clear();
    // A close is a deliberate reset (chain switch, server-pool edit): the next
    // connect may run at once. The failure count stays, so a refusal right
    // after continues the backoff schedule instead of restarting it.
    this.retryAt = 0;
    if (abort) abort(new Error(ELECTRUM_CLOSED));
    if (this.closed) {
      // Still make sure any lingering socket is gone.
      this.teardownSocket();
      return;
    }
    this.closed = true;
    this.rejectAllPending(new Error('Electrum client closed'));
    this.teardownSocket();
    this.url = null;
  }

  isConnected(): boolean {
    return (
      !this.closed &&
      this.ws != null &&
      this.ws === this.verified &&
      this.ws.readyState === this.WebSocketImpl.OPEN
    );
  }

  endpoint(): string | null {
    return this.isConnected() ? this.url : null;
  }

  /** Retarget the chain whose pool doConnect() resolves (Evrmore vs Ravencoin).
   *  A no-op when unchanged. Does NOT itself close the socket — the caller (the
   *  live service) closes on an actual chain change so the next connect
   *  re-resolves against the new chain's pool. Ignored while explicit servers
   *  were supplied at construction (unit tests). */
  setPoolChain(chainId: string): void {
    if (this.explicitServers) return;
    this.poolChainId = chainId;
  }
}

const askKey = (method: string, params: unknown[]): string => JSON.stringify([method, ...params]);

function electrumErrorText(error: NonNullable<JsonRpcResponse['error']>): string {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    const { code, message } = error;
    if (message && code != null) return `${message} (code ${code})`;
    if (message) return message;
    if (code != null) return `code ${code}`;
  }
  return JSON.stringify(error);
}

// ---------------------------------------------------------------------------
// Factory + provider helpers

/** Default factory: a wss client over the Evrmore server pool. With no explicit
 *  `servers` the client resolves the LIVE pool (getElectrumServerPool) at connect
 *  time, so user-configured servers are picked up without recreating the client. */
export function createElectrumClient(
  servers?: ElectrumEndpoint[],
  opts?: ElectrumClientOptions,
): ElectrumClient {
  return new WssElectrumClient(servers, opts);
}

/** Health-check ONE server of a chain: connect over wss + fetch the block height. Returns
 *  online/offline plus the height and round-trip latency. Never throws — a bad
 *  URL, self-signed cert, timeout etc. all resolve to `{ online: false }`, and a
 *  server of another chain says so too. */
export async function checkElectrumServer(
  url: string,
  opts?: { chainId?: string; timeoutMs?: number },
): Promise<{ online: boolean; height?: number; latencyMs?: number; otherChain?: true }> {
  const ep = parseServerUrl(url);
  if (!ep) return { online: false };
  const t = opts?.timeoutMs ?? 6000;
  const client = new WssElectrumClient([ep], { chainId: opts?.chainId, connectTimeoutMs: t, requestTimeoutMs: t });
  const start = Date.now();
  try {
    await client.connect();
    const header = await client.request<{ height: number }>(ELECTRUM_METHODS.headersSubscribe, []);
    return { online: true, height: header?.height, latencyMs: Date.now() - start };
  } catch (err) {
    return (err as Error).message.includes(OTHER_CHAIN) ? { online: false, otherChain: true } : { online: false };
  } finally {
    client.close();
  }
}

/** EVR (or a specific asset) balance for a scripthash. Passes `asset` as the
 *  2nd param only when provided. */
export function electrumGetBalance(
  client: ElectrumClient,
  scripthash: string,
  asset?: string,
): Promise<ElectrumBalance> {
  const params: unknown[] = asset === undefined ? [scripthash] : [scripthash, asset];
  return client.request<ElectrumBalance>(ELECTRUM_METHODS.getBalance, params);
}

/** Confirmed + mempool history for a scripthash. */
export function electrumGetHistory(
  client: ElectrumClient,
  scripthash: string,
): Promise<ElectrumHistoryItem[]> {
  return client.request<ElectrumHistoryItem[]>(ELECTRUM_METHODS.getHistory, [scripthash]);
}

/** Unspent outputs (EVR, or a specific asset when provided; `true` for EVR and every asset) for a scripthash, each
 *  once. For some seconds after a block the server has a new coin in the block and still among what waits, and names it
 *  both times: the line with a height is the one kept, which a lock and a reward's age count from. */
export async function electrumListUnspent(
  client: ElectrumClient,
  scripthash: string,
  asset?: string | true,
): Promise<ElectrumUtxo[]> {
  const params: unknown[] = asset === undefined ? [scripthash] : [scripthash, asset];
  const rows = await client.request<ElectrumUtxo[]>(ELECTRUM_METHODS.listUnspent, params);
  // What is no list is each caller's to take as it does.
  if (!Array.isArray(rows)) return rows;
  const byOutput = new Map<string, ElectrumUtxo>();
  for (const row of rows) {
    const output = `${row?.tx_hash}:${row?.tx_pos}`;
    if (!byOutput.has(output) || row?.height > 0) byOutput.set(output, row);
  }
  return [...byOutput.values()];
}

/** Raw transaction hex for a txid (non-verbose blockchain.transaction.get). The
 *  raw bytes let a caller recompute the txid and thus trust the tx's contents —
 *  used to verify prevout amounts before signing (see verifyInputAmounts). */
export function electrumGetRawTx(client: ElectrumClient, txHash: string): Promise<string> {
  return client.request<string>(ELECTRUM_METHODS.txGet, [txHash]);
}
