// The page's side of a worker's requests on Android: which address may go out by the phone, the
// bytes both ways, and that an answer only ever reaches the worker that asked and still waits.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PhoneAnswer, PhoneRequest } from './nativeFetch';
import { serveWorkerHttp } from './workerHttp';

const NODE = 'https://network.satorigo.app/xmr/main';

const base64 = (body: string | Uint8Array) => Buffer.from(body).toString('base64');
/** Every value a byte can have, in an order no text encoding would leave alone. */
const everyByte = (length: number) => Uint8Array.from({ length }, (_, i) => (i * 31 + (i >> 8)) & 0xff);

interface Out {
  request: PhoneRequest;
  signal: AbortSignal;
  answer(status: number, body?: string | Uint8Array, headers?: Record<string, string>): void;
  fail(): void;
}

const opened: MessagePort[] = [];
afterEach(() => {
  for (const port of opened.splice(0)) port.close();
});

/** A worker and the page that serves it: what the phone was asked, and what was posted to the worker. */
function setup(base = NODE) {
  const { port1: page, port2: worker } = new MessageChannel();
  opened.push(page, worker);
  const out: Out[] = [];
  const http = vi.fn((request: PhoneRequest, signal?: AbortSignal) => {
    return new Promise<PhoneAnswer>((resolve, reject) => {
      out.push({
        request,
        signal: signal!,
        answer: (status, body = '', headers = {}) => resolve({ status, headers, body: base64(body) }),
        fail: () => reject(new Error('Unable to resolve host')),
      });
    });
  });
  const posted = vi.spyOn(page, 'postMessage');
  const stop = serveWorkerHttp(page, base, http);
  const got: unknown[] = [];
  worker.onmessage = (e) => got.push(e.data);
  /** Lets what was posted cross the channel, both ways, and the page's own steps run. */
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const ask = async (message: Record<string, unknown>) => {
    worker.postMessage(message);
    await settle();
  };
  return { worker, http, out, posted, got, stop, settle, ask };
}

const asks = (id: number, path = '/json_rpc', more: Record<string, unknown> = {}) => ({
  id,
  url: `${NODE}${path}`,
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-satori-client': 'token' },
  body: new TextEncoder().encode('{"method":"get_info"}').buffer,
  timeoutMs: 180_000,
  ...more,
});

describe('serveWorkerHttp', () => {
  it("sends the worker's request by the phone and posts the answer back, the bytes as they were both ways", async () => {
    const { ask, out, got, settle, posted } = setup();
    const sent = everyByte(4096);
    await ask(asks(7, '/getblocks.bin', { body: sent.buffer.slice(0), headers: { 'content-type': 'application/octet-stream' } }));
    expect(out).toHaveLength(1);
    expect(out[0].request).toMatchObject({
      url: `${NODE}/getblocks.bin`,
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: base64(sent),
    });
    const blocks = everyByte(3 * 1024 * 1024 + 1).reverse();
    out[0].answer(200, blocks, { 'content-type': 'application/octet-stream' });
    await settle();
    expect(got).toHaveLength(1);
    const answer = got[0] as { id: number; status: number; headers: Record<string, string>; body: ArrayBuffer };
    expect(answer).toMatchObject({ id: 7, status: 200, headers: { 'content-type': 'application/octet-stream' } });
    expect(Buffer.compare(Buffer.from(answer.body), Buffer.from(blocks))).toBe(0);
    // Megabytes are handed over, not copied.
    expect(posted.mock.calls[0][1]).toEqual([expect.any(ArrayBuffer)]);
  });

  it('hands JSON back as the bytes the node wrote, a number over 2^53 whole', async () => {
    const { ask, out, got, settle } = setup();
    await ask(asks(1));
    expect(Buffer.from(out[0].request.body!, 'base64').toString()).toBe('{"method":"get_info"}');
    const wrote = '{ "height":18446744073709551615, "n": 9007199254740993 }';
    out[0].answer(200, wrote, { 'content-type': 'application/json' });
    await settle();
    expect(new TextDecoder().decode((got[0] as { body: ArrayBuffer }).body)).toBe(wrote);
  });

  it("gives the phone the engine's own time limit, the usual one where it has none, and room for a block answer", async () => {
    const { ask, out } = setup();
    await ask(asks(1));
    await ask(asks(2, '/json_rpc', { timeoutMs: 0 }));
    expect(out[0].request.timeoutMs).toBe(180_000);
    expect(out[1].request.timeoutMs).toBe(30_000);
    // A node's block answer is 9 to 11 MB: over what any other answer may be (8 MB).
    expect(out[0].request.maxBytes).toBeGreaterThan(11 * 1024 * 1024);
  });

  it('hands a refusal on as the answer it is: its status, its body, its headers', async () => {
    const { ask, out, got, settle } = setup();
    await ask(asks(1));
    out[0].answer(429, '{"error":"slow down"}', { 'retry-after': '7' });
    await settle();
    const answer = got[0] as { status: number; headers: Record<string, string>; body: ArrayBuffer };
    expect(answer).toMatchObject({ id: 1, status: 429, headers: { 'retry-after': '7' } });
    expect(new TextDecoder().decode(answer.body)).toBe('{"error":"slow down"}');
  });

  it("sends nothing that is not the node's: only the gateway's origin, under this worker's own prefix", async () => {
    const { ask, http, got } = setup();
    const others = [
      'https://network.satorigo.app/evm/base',
      'https://network.satorigo.app/xmr/other/json_rpc',
      'https://network.satorigo.app/xmr/mainnet/json_rpc',
      'https://network.satorigo.app/xmr/main',
      'https://network.satorigo.app/xmr/main/../../evm/base',
      'https://network.satorigo.app/xmr/main/%2e%2e/%2e%2e/evm/base',
      'https://network.satorigo.app.evil.example/xmr/main/json_rpc',
      'https://network.satorigo.app:8443/xmr/main/json_rpc',
      'https://network.satorigo.app@evil.example/xmr/main/json_rpc',
      'http://network.satorigo.app/xmr/main/json_rpc',
      'https://evil.example/xmr/main/json_rpc',
      '/xmr/main/json_rpc',
      'not an address',
    ];
    for (const [i, url] of others.entries()) await ask(asks(i + 1, '', { url }));
    expect(http).not.toHaveBeenCalled();
    // To the engine each is a request that got no answer.
    expect(got).toEqual(others.map((_, i) => ({ id: i + 1, error: true })));
  });

  // What the phone is given is the address that was checked, not another spelling of it.
  it('sends the address as it was read, not as it was written', async () => {
    const { ask, out } = setup();
    await ask(asks(1, '', { url: 'https://NETWORK.satorigo.app:443/xmr/main/a/../json_rpc' }));
    expect(out[0].request.url).toBe(`${NODE}/json_rpc`);
  });

  it('tells the worker there was no answer when the phone got none, and nothing more', async () => {
    const { ask, out, got, settle } = setup();
    await ask(asks(3));
    out[0].fail();
    await settle();
    expect(got).toEqual([{ id: 3, error: true }]);
  });

  // Half an answer is none.
  it('takes an answer it cannot read whole for no answer', async () => {
    const { port1: page, port2: worker } = new MessageChannel();
    opened.push(page, worker);
    serveWorkerHttp(page, NODE, async () => ({ status: 200, headers: {}, body: 'not base64 !!' }));
    const got: unknown[] = [];
    worker.onmessage = (e) => got.push(e.data);
    worker.postMessage(asks(4));
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(got).toEqual([{ id: 4, error: true }]);
  });

  it("ends the phone's request when the worker gives up on it, and drops the answer if one still comes", async () => {
    const { ask, out, got, posted, settle } = setup();
    await ask(asks(1));
    await ask(asks(2));
    await ask({ id: 1, cancel: true });
    expect(out[0].signal.aborted).toBe(true);
    expect(out[1].signal.aborted).toBe(false);
    out[0].answer(200, 'late');
    out[1].answer(200, 'in time');
    await settle();
    expect(posted).toHaveBeenCalledTimes(1);
    expect(got).toMatchObject([{ id: 2, status: 200 }]);
  });

  // A lock ends the worker: what it had out is ended, and nothing of it comes back to anyone.
  it('ends every request still out when the worker ends, and posts nothing after', async () => {
    const { ask, out, posted, stop, settle } = setup();
    await ask(asks(1));
    await ask(asks(2, '/getblocks.bin'));
    stop();
    expect(out.map((o) => o.signal.aborted)).toEqual([true, true]);
    out[0].answer(200, 'blocks for a wallet that is locked');
    out[1].fail();
    await settle();
    expect(posted).not.toHaveBeenCalled();
  });

  it('never gives a later worker the answer an earlier one asked for, though they count alike', async () => {
    const first = setup();
    await first.ask(asks(1));
    first.stop();
    const second = setup();
    await second.ask(asks(1));
    first.out[0].answer(200, 'for the first worker');
    await second.settle();
    expect(second.posted).not.toHaveBeenCalled();
    expect(first.posted).not.toHaveBeenCalled();
    second.out[0].answer(200, 'for the second worker');
    await second.settle();
    expect(second.got).toHaveLength(1);
    expect(new TextDecoder().decode((second.got[0] as { body: ArrayBuffer }).body)).toBe('for the second worker');
    expect(first.got).toEqual([]);
  });

  it('asks nothing more of the phone once the worker has ended', async () => {
    const { ask, http, stop } = setup();
    stop();
    await ask(asks(1));
    expect(http).not.toHaveBeenCalled();
  });
});
