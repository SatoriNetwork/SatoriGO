import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NEB_RPC_METHODS,
  NEB_UTXO_PAGE,
  NebRpcError,
  isValidNebNodeSet,
  nebGatewayBase,
  nebGatewayHeaders,
  nebRpc,
  parseNebHistory,
  parseNebInfo,
} from './rpc';

const GW = 'https://network.satorigo.app';
const TOKEN = 'sgw_test_token';
const CHAIN = 'da2f5af7bb4c5e2bcc8d558b2f4f01d4c88557a943e6cff9cd035638fe9439ae';
const LOCK = 'c3'.repeat(32);
const hex64 = (n: number) => n.toString(16).padStart(64, '0');

type Call = { url: string; init: RequestInit };

function stubFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return handler(url, init);
    }),
  );
  return calls;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const reqOf = (c: Call) => JSON.parse(String(c.init.body)) as { id: number; method: string; params: unknown[] };

/** Answer each POST by method: the handler's value becomes `result`, echoing the id. */
function rpcStub(byMethod: Record<string, (params: unknown[]) => unknown>): Call[] {
  return stubFetch((_url, init) => {
    const req = JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] };
    const h = byMethod[req.method];
    if (!h) return json({ error: { code: -32601, message: 'no' }, id: req.id, result: null });
    return json({ error: null, id: req.id, result: h(req.params) });
  });
}

async function rejected(p: Promise<unknown>): Promise<NebRpcError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(NebRpcError);
    return e as NebRpcError;
  }
  throw new Error('expected a rejection');
}

const INFO = {
  network: 'mainnet',
  chainid: CHAIN,
  blocks: 37_500,
  bestblockhash: hex64(0xabc),
  version: '1.2.0',
  keylocks: false,
  protocolversion: 3,
  connections: 8,
};

function utxoRow(n: number, over: Record<string, unknown> = {}) {
  return { txid: hex64(n), index: n % 3, amount: 1_000 + n, locktype: 1, height: 100 + (n % 50), coinbase: false, ...over };
}

afterEach(() => vi.unstubAllGlobals());

describe('neb/rpc: URL and headers', () => {
  it('builds <gateway>/neb/<set> and refuses a bad set or gateway', () => {
    expect(nebGatewayBase(GW)).toBe('https://network.satorigo.app/neb/main');
    expect(nebGatewayBase(`${GW}//`, 'test-1')).toBe('https://network.satorigo.app/neb/test-1');
    expect(isValidNebNodeSet('../x')).toBe(false);
    expect(() => nebGatewayBase(GW, '../evm')).toThrow(/node set/);
    expect(() => nebGatewayBase('')).toThrow(/gateway/);
    expect(() => nebGatewayBase('http://example.com')).toThrow(/https/);
    expect(() => nebGatewayBase(`${GW}?x=1`)).toThrow(/query/);
  });

  it('sends the client token and a JSON content type, no credentials, no cache', async () => {
    expect(nebGatewayHeaders('', false)).toEqual({});
    const calls = rpcStub({ getinfo: () => INFO });
    await nebRpc(GW, TOKEN).info();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${GW}/neb/main`);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers).toEqual({ 'content-type': 'application/json', 'X-Satori-Client': TOKEN });
    expect(calls[0].init.credentials).toBe('omit');
    expect(calls[0].init.cache).toBe('no-store');
    const req = reqOf(calls[0]);
    expect(Object.keys(req).sort()).toEqual(['id', 'method', 'params']);
    expect(req).toMatchObject({ method: 'getinfo', params: [] });
  });

  it('only the gateway methods are in the allowlist', () => {
    expect(NEB_RPC_METHODS).toContain('sendrawtransaction');
    expect(NEB_RPC_METHODS).not.toContain('dumpprivkey');
  });
});

describe('neb/rpc: info', () => {
  it('parses getinfo', async () => {
    rpcStub({ getinfo: () => INFO });
    expect(await nebRpc(GW, TOKEN).info()).toEqual({
      network: 'mainnet',
      chainId: CHAIN,
      blocks: 37_500,
      bestBlockHash: hex64(0xabc),
      version: '1.2.0',
      keylocks: false,
    });
  });

  it('refuses another chain id and a network that is not mainnet', async () => {
    rpcStub({ getinfo: () => ({ ...INFO, chainid: 'ee'.repeat(32) }) });
    const e = await rejected(nebRpc(GW, TOKEN).info());
    expect(e.kind).toBe('shape');
    expect(e.message).toMatch(/another chain/);
    expect(() => parseNebInfo({ ...INFO, network: 'testnet' })).toThrow(/not mainnet/);
    expect(() => parseNebInfo({ ...INFO, chainid: CHAIN.toUpperCase() })).toThrow(NebRpcError);
  });

  it('refuses a malformed getinfo field', () => {
    for (const bad of [
      { ...INFO, blocks: -1 },
      { ...INFO, blocks: '37500' },
      { ...INFO, bestblockhash: 'xyz' },
      { ...INFO, keylocks: 'false' },
      { ...INFO, version: 1 },
      null,
      [],
    ]) {
      expect(() => parseNebInfo(bad)).toThrow(NebRpcError);
    }
  });
});

describe('neb/rpc: error kinds', () => {
  it('http: a gateway refusal keeps its status and code', async () => {
    stubFetch(() => json({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'rate limited' } }, 429));
    const e = await rejected(nebRpc(GW, TOKEN).info());
    expect(e).toMatchObject({ kind: 'http', status: 429, code: -32600, maybeSent: false });
    stubFetch(() => new Response('bad gateway', { status: 502 }));
    expect(await rejected(nebRpc(GW, TOKEN).mempool())).toMatchObject({ kind: 'http', status: 502, code: null });
  });

  it('rpc: the node error carries its code and text', async () => {
    stubFetch((_u, init) => json({ error: { code: -22, message: 'input not found' }, id: reqOf({ url: '', init }).id, result: null }));
    const e = await rejected(nebRpc(GW, TOKEN).lockState(LOCK));
    expect(e).toMatchObject({ kind: 'rpc', status: 200, code: -22 });
    expect(e.message).toMatch(/input not found/);
  });

  it('shape: non-JSON, no result, wrong id, malformed error field', async () => {
    stubFetch(() => new Response('<html>oops</html>', { status: 200 }));
    expect(await rejected(nebRpc(GW, TOKEN).info())).toMatchObject({ kind: 'shape', status: 200 });
    stubFetch(() => json({ error: null, id: 1 }));
    expect((await rejected(nebRpc(GW, TOKEN).info())).kind).toBe('shape');
    stubFetch(() => json({ error: null, id: -5, result: INFO }));
    expect((await rejected(nebRpc(GW, TOKEN).info())).message).toMatch(/does not match/);
    stubFetch((_u, init) => json({ error: 'weird', id: reqOf({ url: '', init }).id, result: INFO }));
    expect((await rejected(nebRpc(GW, TOKEN).info())).kind).toBe('shape');
  });

  it('network: fetch throws, or the caller aborts', async () => {
    stubFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    const e = await rejected(nebRpc(GW, TOKEN).info());
    expect(e).toMatchObject({ kind: 'network', status: 0, maybeSent: false });
    const ctrl = new AbortController();
    ctrl.abort();
    stubFetch((_u, init) => {
      if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      return json({});
    });
    expect((await rejected(nebRpc(GW, TOKEN).info(ctrl.signal))).message).toMatch(/cancelled/);
  });

  it('refuses locally, with no request, a bad lock', async () => {
    const calls = rpcStub({});
    const rpc = nebRpc(GW, TOKEN);
    for (const bad of ['', LOCK.toUpperCase(), LOCK.slice(2), 'zz'.repeat(32)]) {
      expect((await rejected(rpc.utxos(bad))).kind).toBe('shape');
      expect((await rejected(rpc.lockState(bad))).kind).toBe('shape');
      expect((await rejected(rpc.history(bad))).kind).toBe('shape');
    }
    expect(calls).toHaveLength(0);
  });
});

describe('neb/rpc: utxos', () => {
  it('pages with the last outpoint until a short page, lock type 1 asked and enforced', async () => {
    const page1 = Array.from({ length: NEB_UTXO_PAGE }, (_, i) => utxoRow(i + 1));
    page1[5] = utxoRow(6, { locktype: 2 }); // multisig: dropped
    const page2 = Array.from({ length: NEB_UTXO_PAGE }, (_, i) => utxoRow(NEB_UTXO_PAGE + i + 1));
    const page3 = [utxoRow(3 * NEB_UTXO_PAGE), utxoRow(3 * NEB_UTXO_PAGE + 1, { locktype: 3, coinbase: true })];
    const pages = [page1, page2, page3];
    const seenParams: unknown[][] = [];
    const calls = rpcStub({
      getutxos: (params) => {
        seenParams.push(params);
        return pages[seenParams.length - 1];
      },
    });
    const out = await nebRpc(GW, TOKEN).utxos(LOCK);
    expect(calls).toHaveLength(3);
    expect(seenParams[0]).toEqual([LOCK, NEB_UTXO_PAGE, null, null, 1]);
    const last1 = page1[page1.length - 1];
    expect(seenParams[1]).toEqual([LOCK, NEB_UTXO_PAGE, last1.txid, last1.index, 1]);
    const last2 = page2[page2.length - 1];
    expect(seenParams[2]).toEqual([LOCK, NEB_UTXO_PAGE, last2.txid, last2.index, 1]);
    expect(out).toHaveLength(2 * NEB_UTXO_PAGE - 1 + 1);
    expect(out.every((u) => u.lockType === 1)).toBe(true);
    expect(out.some((u) => u.txid === hex64(6))).toBe(false);
    expect(typeof out[0].amount).toBe('bigint');
    expect(out[0]).toEqual({ txid: hex64(1), index: 1, amount: 1_001n, lockType: 1, height: 101, coinbase: false });
  });

  it('one short page is one call; an empty answer is no outputs', async () => {
    const calls = rpcStub({ getutxos: () => [] });
    expect(await nebRpc(GW, TOKEN).utxos(LOCK)).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('refuses a page that repeats, and a page longer than asked', async () => {
    const full = Array.from({ length: NEB_UTXO_PAGE }, (_, i) => utxoRow(i + 1));
    rpcStub({ getutxos: () => full });
    expect((await rejected(nebRpc(GW, TOKEN).utxos(LOCK))).message).toMatch(/repeated/);
    rpcStub({ getutxos: () => [...full, utxoRow(NEB_UTXO_PAGE + 1)] });
    expect((await rejected(nebRpc(GW, TOKEN).utxos(LOCK))).kind).toBe('shape');
  });

  it('a malformed row fails the read (amounts must be safe non-negative integers)', async () => {
    for (const bad of [
      { amount: 1.5 },
      { amount: -1 },
      { amount: 2 ** 53 },
      { amount: '1000' },
      { txid: 'AB'.repeat(32) },
      { index: -1 },
      { height: null },
      { coinbase: 'no' },
      { locktype: 'one' },
    ]) {
      rpcStub({ getutxos: () => [utxoRow(1, bad)] });
      const e = await rejected(nebRpc(GW, TOKEN).utxos(LOCK));
      expect(e.kind).toBe('shape');
    }
  });
});

describe('neb/rpc: lockState, mempool', () => {
  it('parses the three lock states and asks with lock type 1', async () => {
    const answers = [{ state: 'open' }, { state: 'closed', height: 41_000 }, { state: 'key', key: 'aa'.repeat(32) }];
    let i = 0;
    const calls = rpcStub({ getlock: () => answers[i++] });
    const rpc = nebRpc(GW, TOKEN);
    expect(await rpc.lockState(LOCK)).toEqual({ state: 'open' });
    expect(await rpc.lockState(LOCK)).toEqual({ state: 'closed', height: 41_000 });
    expect(await rpc.lockState(LOCK)).toEqual({ state: 'key', key: 'aa'.repeat(32) });
    expect(reqOf(calls[0]).params).toEqual([1, LOCK]);
    for (const bad of [{ state: 'closed' }, { state: 'key', key: 'x' }, { state: 'gone' }, null]) {
      rpcStub({ getlock: () => bad });
      expect((await rejected(rpc.lockState(LOCK))).kind).toBe('shape');
    }
  });

  it('mempool is a list of txids', async () => {
    rpcStub({ getrawmempool: () => [hex64(1), hex64(2), hex64(1)] });
    expect(await nebRpc(GW, TOKEN).mempool()).toEqual([hex64(1), hex64(2)]);
    rpcStub({ getrawmempool: () => [hex64(1), 'nope'] });
    expect((await rejected(nebRpc(GW, TOKEN).mempool())).kind).toBe('shape');
  });
});

describe('neb/rpc: send', () => {
  const TX = '01' + 'ab'.repeat(100);

  it('returns the node txid', async () => {
    const calls = rpcStub({ sendrawtransaction: () => hex64(77) });
    expect(await nebRpc(GW, TOKEN).send(TX)).toBe(hex64(77));
    expect(reqOf(calls[0])).toMatchObject({ method: 'sendrawtransaction', params: [TX] });
  });

  it('a node refusal is kind rpc with its text, not maybeSent', async () => {
    stubFetch((_u, init) => json({ error: { code: -22, message: 'fee too low' }, id: reqOf({ url: '', init }).id, result: null }));
    const e = await rejected(nebRpc(GW, TOKEN).send(TX));
    expect(e).toMatchObject({ kind: 'rpc', code: -22, maybeSent: false });
    expect(e.message).toMatch(/fee too low/);
    expect(e.message).not.toContain(TX);
  });

  it('504 is its own error: status 504, maybeSent, and exactly one request (never retried)', async () => {
    const calls = stubFetch(() => json({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'upstream timeout' } }, 504));
    const e = await rejected(nebRpc(GW, TOKEN).send(TX));
    expect(e).toMatchObject({ kind: 'http', status: 504, maybeSent: true });
    expect(e.message).toMatch(/mempool/);
    expect(calls).toHaveLength(1);
  });

  it('a 502 or a transport failure while sending is maybeSent too', async () => {
    stubFetch(() => new Response('', { status: 502 }));
    expect(await rejected(nebRpc(GW, TOKEN).send(TX))).toMatchObject({ kind: 'http', status: 502, maybeSent: true });
    stubFetch(() => {
      throw new TypeError('connection reset');
    });
    expect(await rejected(nebRpc(GW, TOKEN).send(TX))).toMatchObject({ kind: 'network', maybeSent: true });
  });

  it('an answer that is not a 64-hex txid is shape, maybeSent', async () => {
    for (const bad of ['ok', 'AB'.repeat(32), 'ab'.repeat(31), 42, null]) {
      rpcStub({ sendrawtransaction: () => bad });
      expect(await rejected(nebRpc(GW, TOKEN).send(TX))).toMatchObject({ kind: 'shape', maybeSent: true });
    }
  });

  it('refuses before sending: not hex, odd length, too large', async () => {
    const calls = rpcStub({});
    const rpc = nebRpc(GW, TOKEN);
    for (const bad of ['', 'xyz', 'abc', 'ab'.repeat(100_001)]) {
      expect((await rejected(rpc.send(bad))).kind).toBe('shape');
    }
    expect(calls).toHaveLength(0);
  });
});

describe('neb/rpc: history', () => {
  const PARTY = (n: number, amount: number) => ({ lock: hex64(n), locktype: 1, amount });
  const BODY = {
    tip: { height: 37_500, hash: hex64(0xbeef), time: 1_765_700_000 },
    lock: LOCK,
    locktype: 1,
    pending: [
      { txid: hex64(9), height: null, time: 1_765_700_010, coinbase: false, received: 5_000, sent: 0, fee: 10_000, complete: true, from: { list: [PARTY(3, 15_000)], more: 0 } },
    ],
    entries: [
      {
        txid: hex64(8),
        height: 37_490,
        pos: 2,
        time: 1_765_699_000,
        blockhash: hex64(0xb10c),
        coinbase: false,
        received: 40_000,
        sent: 100_000,
        fee: 10_000,
        to: { list: [PARTY(4, 50_000)], more: 2 },
      },
      { txid: hex64(7), height: 37_000, pos: 0, time: 1_765_600_000, blockhash: hex64(0xb10d), coinbase: true, received: 5_000_000_000, sent: 0, fee: null },
    ],
    next: '37000.0',
    total: 3,
  };

  it('GETs /history/<lock> with type, limit, before and the token, and parses it', async () => {
    const calls = stubFetch(() => json(BODY));
    const page = await nebRpc(GW, TOKEN).history(LOCK, { limit: 50, before: '37500.3' });
    expect(calls[0].url).toBe(`${GW}/neb/main/history/${LOCK}?type=1&limit=50&before=37500.3`);
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.headers).toEqual({ 'X-Satori-Client': TOKEN });
    expect(page.tip).toEqual(BODY.tip);
    expect(page.next).toBe('37000.0');
    expect(page.total).toBe(3);
    expect(page.pending).toEqual([
      {
        txid: hex64(9),
        height: null,
        time: 1_765_700_010,
        coinbase: false,
        received: 5_000n,
        sent: 0n,
        fee: 10_000n,
        complete: true,
        from: { list: [{ lock: hex64(3), lockType: 1, amount: 15_000n }], more: 0 },
      },
    ]);
    expect(page.entries[0]).toEqual({
      txid: hex64(8),
      height: 37_490,
      pos: 2,
      time: 1_765_699_000,
      blockhash: hex64(0xb10c),
      coinbase: false,
      received: 40_000n,
      sent: 100_000n,
      fee: 10_000n,
      to: { list: [{ lock: hex64(4), lockType: 1, amount: 50_000n }], more: 2 },
    });
    expect(page.entries[1].fee).toBeNull();
    expect(page.entries[1].coinbase).toBe(true);
  });

  it('a last page has next null; no opts sends type only', async () => {
    const calls = stubFetch(() => json({ ...BODY, next: null }));
    expect((await nebRpc(GW, TOKEN).history(LOCK)).next).toBeNull();
    expect(calls[0].url).toBe(`${GW}/neb/main/history/${LOCK}?type=1`);
  });

  it('503 / 502 / 404 come back as http errors with their status', async () => {
    for (const status of [503, 502, 404]) {
      stubFetch(() => json({ jsonrpc: '2.0', id: null, error: { code: -1, message: 'x' } }, status));
      expect(await rejected(nebRpc(GW, TOKEN).history(LOCK))).toMatchObject({ kind: 'http', status });
    }
    stubFetch(() => new Response('', { status: 503 }));
    expect((await rejected(nebRpc(GW, TOKEN).history(LOCK))).message).toMatch(/catching up/);
  });

  it('refuses a bad limit or cursor before any request', async () => {
    const calls = stubFetch(() => json(BODY));
    const rpc = nebRpc(GW, TOKEN);
    for (const opts of [{ limit: 0 }, { limit: 201 }, { limit: 1.5 }, { before: '37000' }, { before: '1.2&x=1' }]) {
      expect((await rejected(rpc.history(LOCK, opts))).kind).toBe('shape');
    }
    expect(calls).toHaveLength(0);
  });

  it('shape: not JSON, another lock, malformed rows', async () => {
    stubFetch(() => new Response('nope', { status: 200 }));
    expect((await rejected(nebRpc(GW, TOKEN).history(LOCK))).kind).toBe('shape');
    const bads: unknown[] = [
      { ...BODY, lock: hex64(1) },
      { ...BODY, locktype: 2 },
      { ...BODY, next: 'later' },
      { ...BODY, tip: { ...BODY.tip, hash: 'x' } },
      { ...BODY, pending: [{ ...BODY.pending[0], height: 5 }] },
      { ...BODY, entries: [{ ...BODY.entries[0], height: null }] },
      { ...BODY, entries: [{ ...BODY.entries[0], received: 1.5 }] },
      { ...BODY, entries: [{ ...BODY.entries[0], sent: -3 }] },
      { ...BODY, entries: [{ ...BODY.entries[0], to: { list: [{ lock: 'x', locktype: 1, amount: 1 }], more: 0 } }] },
      { ...BODY, entries: [{ ...BODY.entries[0], to: { list: [], more: -1 } }] },
      { ...BODY, total: '3' },
    ];
    for (const bad of bads) expect(() => parseNebHistory(bad, LOCK)).toThrow(NebRpcError);
  });
});
