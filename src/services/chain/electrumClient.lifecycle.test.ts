import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  WssElectrumClient,
  ELECTRUM_CLOSED,
  ELECTRUM_IDLE_RELEASE_MS,
  ELECTRUM_NOT_CONNECTED,
  electrumBackoffDelayMs,
} from './electrumClient';
import { ElectrumWalletDataProvider } from './electrumProvider';
import { buildEvrElectrumPool, ELECTRUM_METHODS, type ElectrumEndpoint } from './network';

// Connection lifecycle of the wss client: reconnect backoff after refused
// attempts, idle release with reconnect on demand, one socket per client, and
// close() ending an attempt that is still running.

type OnFn = ((ev: unknown) => void) | null;

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: OnFn = null;
  onmessage: OnFn = null;
  onerror: OnFn = null;
  onclose: OnFn = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = MockWebSocket.CLOSED;
  }
  emitOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.({});
  }
  /** What a browser shows for a refused upgrade (e.g. HTTP 429): an error and
   *  a close, both before open. */
  refuse(): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onerror?.({});
    this.onclose?.({});
  }
  reply(result: unknown): void {
    const { id } = this.lastSent();
    this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id, result }) });
  }
  lastSent(): { id: number; method: string; params: unknown[] } {
    return JSON.parse(this.sent[this.sent.length - 1].trim());
  }
}

const MockWSImpl = MockWebSocket as unknown as typeof WebSocket;
const ONE: ElectrumEndpoint[] = [{ host: 'a.example', wssPort: 50004, sslPort: 50002, network: 'mainnet' }];
const TWO: ElectrumEndpoint[] = [
  ...ONE,
  { host: 'b.example', wssPort: 50004, sslPort: 50002, network: 'mainnet' },
];

const tick = () => vi.advanceTimersByTimeAsync(0);
const last = () => MockWebSocket.instances[MockWebSocket.instances.length - 1];

function makeClient(servers = ONE, opts: { idleReleaseMs?: number; requestTimeoutMs?: number } = {}) {
  return new WssElectrumClient(servers, { WebSocketImpl: MockWSImpl, random: () => 0, ...opts });
}

/** Open the newest socket and answer its server.version handshake. */
async function acceptNewest(): Promise<MockWebSocket> {
  const ws = last();
  ws.emitOpen();
  await tick();
  expect(ws.lastSent().method).toBe(ELECTRUM_METHODS.version);
  ws.reply(['ElectrumX 1.16', '1.4']);
  await tick();
  return ws;
}

async function connected(servers = ONE, opts: { idleReleaseMs?: number; requestTimeoutMs?: number } = {}) {
  const client = makeClient(servers, opts);
  const p = client.connect();
  await tick();
  const ws = await acceptNewest();
  await p;
  return { client, ws };
}

/** One connect attempt that the server refuses. */
async function refusedAttempt(client: WssElectrumClient): Promise<void> {
  const p = client.connect();
  const assertion = expect(p).rejects.toThrow(/All Electrum servers failed/);
  await tick();
  last().refuse();
  await assertion;
}

beforeEach(() => {
  vi.useFakeTimers();
  MockWebSocket.instances = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('reconnect backoff', () => {
  it('doubles from 1 s, stops at 30 s, and jitter only ever adds up to 25%', () => {
    const nominal = [1, 2, 3, 4, 5, 6, 7, 20].map((n) => electrumBackoffDelayMs(n, () => 0));
    expect(nominal).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
    expect(electrumBackoffDelayMs(1, () => 0.999999)).toBeLessThanOrEqual(1_250);
    expect(electrumBackoffDelayMs(6, () => 1)).toBe(37_500);
    for (let n = 1; n < 10; n++) {
      expect(electrumBackoffDelayMs(n)).toBeGreaterThanOrEqual(electrumBackoffDelayMs(n, () => 0));
    }
  });

  it('refuses to open a socket until the delay has passed, then tries again; the delay grows per failure', async () => {
    const client = makeClient();
    await refusedAttempt(client);
    expect(MockWebSocket.instances).toHaveLength(1);

    // Inside the 1 s window: rejected at once, no socket.
    await vi.advanceTimersByTimeAsync(999);
    await expect(client.connect()).rejects.toThrow(ELECTRUM_NOT_CONNECTED);
    expect(MockWebSocket.instances).toHaveLength(1);

    // At 1 s: a real attempt, refused again -> the next window is 2 s.
    await vi.advanceTimersByTimeAsync(1);
    await refusedAttempt(client);
    expect(MockWebSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_999);
    await expect(client.connect()).rejects.toThrow(ELECTRUM_NOT_CONNECTED);
    expect(MockWebSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await refusedAttempt(client);
    expect(MockWebSocket.instances).toHaveLength(3);
    client.close();
  });

  it('a successful connect resets the schedule to 1 s', async () => {
    const client = makeClient();
    await refusedAttempt(client);
    await vi.advanceTimersByTimeAsync(1_000);
    await refusedAttempt(client);
    await vi.advanceTimersByTimeAsync(2_000);

    const p = client.connect();
    await tick();
    await acceptNewest();
    await p;
    expect(client.isConnected()).toBe(true);

    // The server drops the socket; the next refusal starts again at 1 s.
    last().readyState = MockWebSocket.CLOSED;
    await refusedAttempt(client);
    const before = MockWebSocket.instances.length;
    await vi.advanceTimersByTimeAsync(999);
    await expect(client.connect()).rejects.toThrow(ELECTRUM_NOT_CONNECTED);
    await vi.advanceTimersByTimeAsync(1);
    await refusedAttempt(client);
    expect(MockWebSocket.instances.length).toBe(before + 1);
    client.close();
  });

  it('a failover to a public server is a success: the bridge refusal alone does not start a backoff', async () => {
    const client = makeClient(buildEvrElectrumPool('https://network.satorigo.app', 'tok'));
    const p = client.connect();
    await tick();
    expect(last().url).toBe('wss://network.satorigo.app/electrum/evr');
    last().refuse();
    await tick();
    expect(last().url).toBe('wss://electrum1-mainnet.evrmorecoin.org:50004');
    await acceptNewest();
    await p;
    expect(client.isConnected()).toBe(true);
    client.close();
  });

  it('retryNow() and close() allow ONE immediate attempt and keep the failure count', async () => {
    const client = makeClient();
    await refusedAttempt(client); // failures = 1, window 1 s
    client.retryNow();
    await refusedAttempt(client); // immediate; failures = 2, window 2 s
    expect(MockWebSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(client.connect()).rejects.toThrow(ELECTRUM_NOT_CONNECTED);

    client.close();
    await refusedAttempt(client); // immediate again; failures = 3, window 4 s
    expect(MockWebSocket.instances).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(3_999);
    await expect(client.connect()).rejects.toThrow(ELECTRUM_NOT_CONNECTED);
    expect(MockWebSocket.instances).toHaveLength(3);
    client.close();
  });
});

describe('no tight retry loop', () => {
  it('a burst of reads after a refusal opens no further socket', async () => {
    const client = makeClient();
    await refusedAttempt(client);
    const provider = new ElectrumWalletDataProvider(client);
    // What one refresh plus an address scan used to do: one connect per read.
    const reads = Array.from({ length: 25 }, () =>
      provider.getAllAssetBalances('EXaMCWYaWpAAhEFSpEaRmGzGYbpRgGQLTn').catch((e) => e as Error),
    );
    const results = await Promise.all(reads);
    expect(results.every((r) => r instanceof Error)).toBe(true);
    expect(MockWebSocket.instances).toHaveLength(1);
    // Direct requests (the send path) also stay off the network.
    await expect(client.request(ELECTRUM_METHODS.estimateFee, [6])).rejects.toThrow(ELECTRUM_NOT_CONNECTED);
    expect(MockWebSocket.instances).toHaveLength(1);
    client.close();
  });

  it('a minute of constant demand against a refusing server makes at most seven attempts', async () => {
    const client = makeClient();
    for (let t = 0; t < 60_000; t += 100) {
      const p = client.connect().catch(() => undefined);
      await tick();
      const ws = last();
      if (ws && ws.readyState === MockWebSocket.CONNECTING) ws.refuse();
      await p;
      await vi.advanceTimersByTimeAsync(100);
    }
    // Attempts at 0, 1, 3, 7, 15, 31 s and one at ~61 s at most.
    expect(MockWebSocket.instances.length).toBeGreaterThanOrEqual(6);
    expect(MockWebSocket.instances.length).toBeLessThanOrEqual(7);
    client.close();
  });
});

describe('idle release', () => {
  it('closes an unused socket after the idle period and reconnects on the next request', async () => {
    const { client, ws } = await connected(ONE, { idleReleaseMs: 45_000 });
    await vi.advanceTimersByTimeAsync(44_999);
    expect(ws.readyState).toBe(MockWebSocket.OPEN);
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.readyState).toBe(MockWebSocket.CLOSED);
    expect(client.isConnected()).toBe(false);
    expect(client.endpoint()).toBeNull();

    // A direct request (the send path calls request() without connect()).
    const p = client.request<number>(ELECTRUM_METHODS.estimateFee, [6]);
    await tick();
    expect(MockWebSocket.instances).toHaveLength(2);
    const ws2 = await acceptNewest();
    expect(ws2.lastSent().method).toBe(ELECTRUM_METHODS.estimateFee);
    ws2.reply(0.01);
    await expect(p).resolves.toBe(0.01);
    expect(client.isConnected()).toBe(true);
    client.close();
  });

  it('the default idle period is 45 s', () => {
    expect(ELECTRUM_IDLE_RELEASE_MS).toBe(45_000);
  });

  it('a released client whose reconnect is refused reports not-connected and backs off', async () => {
    const { client } = await connected(ONE, { idleReleaseMs: 1_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    const p = client.request(ELECTRUM_METHODS.estimateFee, [6]);
    const assertion = expect(p).rejects.toThrow(ELECTRUM_NOT_CONNECTED);
    await tick();
    last().refuse();
    await assertion;
    const count = MockWebSocket.instances.length;
    await expect(client.request(ELECTRUM_METHODS.estimateFee, [6])).rejects.toThrow(ELECTRUM_NOT_CONNECTED);
    expect(MockWebSocket.instances).toHaveLength(count);
    client.close();
  });

  it('releaseWhenIdle() closes at once, but never under a pending request', async () => {
    const { client, ws } = await connected();
    const p = client.request('slow.method');
    client.releaseWhenIdle();
    expect(ws.readyState).toBe(MockWebSocket.OPEN);
    ws.reply('done');
    await expect(p).resolves.toBe('done');
    client.releaseWhenIdle();
    expect(ws.readyState).toBe(MockWebSocket.CLOSED);
    client.close();
  });

  it('a closed client does not reconnect by itself', async () => {
    const { client } = await connected(ONE, { idleReleaseMs: 1_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    client.close();
    await expect(client.request('x')).rejects.toThrow(ELECTRUM_CLOSED);
    expect(MockWebSocket.instances).toHaveLength(1);
  });
});

describe('one socket per client', () => {
  it('concurrent requests after an idle release share ONE reconnect', async () => {
    const { client } = await connected(ONE, { idleReleaseMs: 1_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    const ps = [client.request('a'), client.request('b'), client.request('c')];
    await tick();
    expect(MockWebSocket.instances).toHaveLength(2);
    const ws2 = await acceptNewest();
    await tick();
    const methods = ws2.sent.map((s) => JSON.parse(s).method);
    expect(methods).toEqual([ELECTRUM_METHODS.version, 'a', 'b', 'c']);
    for (const raw of ws2.sent.slice(1)) {
      const { id } = JSON.parse(raw);
      ws2.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id, result: id }) });
    }
    await Promise.all(ps);
    expect(MockWebSocket.instances).toHaveLength(2);
    client.close();
  });

  it('close() during a connect ends that attempt: it does not move on to the next server', async () => {
    const client = makeClient(TWO);
    const p = client.connect();
    const assertion = expect(p).rejects.toThrow(ELECTRUM_CLOSED);
    await tick();
    const first = last();
    client.close();
    await assertion;
    expect(first.readyState).toBe(MockWebSocket.CLOSED);
    // Long after the old connect timeout: still no socket to b.example.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(MockWebSocket.instances).toHaveLength(1);

    // The next connect is a fresh attempt from the head of the pool.
    const again = client.connect();
    await tick();
    expect(MockWebSocket.instances).toHaveLength(2);
    expect(last().url).toBe('wss://a.example:50004');
    await acceptNewest();
    await again;
    expect(client.isConnected()).toBe(true);
    client.close();
  });

  it('close() while the handshake is in flight leaves no socket open', async () => {
    const client = makeClient(TWO);
    const p = client.connect();
    const assertion = expect(p).rejects.toThrow(ELECTRUM_CLOSED);
    await tick();
    last().emitOpen();
    await tick();
    client.close();
    await assertion;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(MockWebSocket.instances.every((w) => w.readyState === MockWebSocket.CLOSED)).toBe(true);
  });
});

describe('the chain in use is never released', () => {
  it('a 20 s refresh cadence keeps the same socket for ten minutes', async () => {
    const { client, ws } = await connected();
    for (let t = 0; t < 600_000; t += 20_000) {
      const p = client.request(ELECTRUM_METHODS.headersSubscribe, []);
      await tick();
      ws.reply({ height: 1 });
      await p;
      await vi.advanceTimersByTimeAsync(20_000);
    }
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(ws.readyState).toBe(MockWebSocket.OPEN);
    expect(client.isConnected()).toBe(true);
    client.close();
  });

  it('a request still in flight past the idle period keeps the socket', async () => {
    const { client, ws } = await connected(ONE, { idleReleaseMs: 1_000, requestTimeoutMs: 60_000 });
    const p = client.request('slow.method');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ws.readyState).toBe(MockWebSocket.OPEN);
    ws.reply('ok');
    await expect(p).resolves.toBe('ok');
    // The idle clock starts only once nothing is in flight.
    await vi.advanceTimersByTimeAsync(999);
    expect(ws.readyState).toBe(MockWebSocket.OPEN);
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.readyState).toBe(MockWebSocket.CLOSED);
    client.close();
  });
});
