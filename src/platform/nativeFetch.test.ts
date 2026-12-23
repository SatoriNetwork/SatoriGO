import { describe, expect, it, vi } from 'vitest';
import { gatewayFetch, phoneHttp, type PhoneAnswer, type PhoneHttp, type PhoneRequest } from './nativeFetch';
import { fetchTokenLogo } from '../services/chain/evm/tokenLogos';

const GATEWAY = 'https://network.satorigo.app';

const base64 = (body: string | Uint8Array) => Buffer.from(body).toString('base64');
/** What the phone was handed to send, as the bytes it will send. */
const sent = (request: PhoneRequest) => new Uint8Array(Buffer.from(request.body ?? '', 'base64'));

const answers = (status: number, body: string | Uint8Array = '', headers: Record<string, string> = {}): PhoneAnswer => ({
  status,
  headers,
  body: base64(body),
});

function setup(answer: PhoneAnswer = answers(200, '{"ok":true}', { 'content-type': 'application/json' })) {
  const web = vi.fn(async () => new Response('from the page'));
  const http = vi.fn<PhoneHttp>(async () => answer);
  return { web, http, fetch: gatewayFetch(GATEWAY, web as unknown as typeof fetch, http) };
}

/** Every value a byte can have, in an order no text encoding would leave alone. */
const everyByte = (length: number) => Uint8Array.from({ length }, (_, i) => (i * 31 + (i >> 8)) & 0xff);

describe('gatewayFetch', () => {
  it('sends a request to the gateway through the phone, with its token header, and answers a Response', async () => {
    const { web, http, fetch } = setup();
    const res = await fetch(`${GATEWAY}/prices`, { headers: { 'X-Satori-Client': 'sgw_token' } });
    expect(web).not.toHaveBeenCalled();
    expect(http).toHaveBeenCalledWith({
      url: `${GATEWAY}/prices`,
      method: 'GET',
      headers: { 'x-satori-client': 'sgw_token' },
      body: undefined,
      timeoutMs: 30_000,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('sends a POST body as it is, with its content type', async () => {
    const { http, fetch } = setup();
    const body = JSON.stringify({ jsonrpc: '2.0', method: 'eth_blockNumber', params: [], id: 1 });
    await fetch(`${GATEWAY}/rpc/base`, { method: 'post', headers: { 'content-type': 'application/json' }, body });
    expect(http.mock.calls[0][0]).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' }, body: base64(body) });
  });

  // A node reads the JSON it is sent as it was written: a value over 2^53, the spacing a signature was made over.
  it('sends JSON as it was written, its long numbers and its letters of every script whole', async () => {
    const { http, fetch } = setup();
    const body = '{ "amount":18446744073709551615, "n": 9007199254740993,"e":1.0e2, "memo":"\\u00e9 é ₿ 😀" }';
    await fetch(`${GATEWAY}/xmr/a/json_rpc`, { method: 'POST', body });
    expect(new TextDecoder().decode(sent(http.mock.calls[0][0]))).toBe(body);
  });

  it('sends a body of bytes as the bytes it is, from an array, a buffer or a view of part of one', async () => {
    const { web, http, fetch } = setup();
    const bytes = everyByte(4096);
    expect(new Set(bytes).size).toBe(256);
    await fetch(`${GATEWAY}/xmr/a/getblocks.bin`, { method: 'POST', body: bytes });
    await fetch(`${GATEWAY}/xmr/a/getblocks.bin`, { method: 'POST', body: bytes.buffer.slice(0) });
    const within = new Uint8Array(8192);
    within.set(bytes, 100);
    await fetch(`${GATEWAY}/xmr/a/getblocks.bin`, { method: 'POST', body: new DataView(within.buffer, 100, 4096) });
    expect(web).not.toHaveBeenCalled();
    for (const [request] of http.mock.calls) expect(sent(request)).toEqual(bytes);
  });

  it('gives a POST with nothing in it a body of no length, as fetch does, and a GET or a DELETE none', async () => {
    const { http, fetch } = setup();
    await fetch(`${GATEWAY}/a`, { method: 'POST' });
    await fetch(`${GATEWAY}/a`);
    await fetch(`${GATEWAY}/a`, { method: 'DELETE' });
    expect(http.mock.calls.map(([r]) => [r.method, r.body])).toEqual([['POST', ''], ['GET', undefined], ['DELETE', undefined]]);
  });

  it('reads a Request: its url, method, headers and body', async () => {
    const { http, fetch } = setup();
    await fetch(new Request(`${GATEWAY}/x`, { method: 'POST', headers: { 'x-a': '1' }, body: 'hello' }));
    expect(http.mock.calls[0][0]).toMatchObject({ url: `${GATEWAY}/x`, method: 'POST', body: base64('hello') });
    expect(http.mock.calls[0][0].headers['x-a']).toBe('1');
  });

  it('leaves every other host to the page, one that only starts like the gateway included', async () => {
    const { web, http, fetch } = setup();
    const res = await fetch('https://mempool.space/api/blocks/tip/height', { headers: { a: 'b' } });
    expect(http).not.toHaveBeenCalled();
    expect(web).toHaveBeenCalledWith('https://mempool.space/api/blocks/tip/height', { headers: { a: 'b' } });
    expect(await res.text()).toBe('from the page');
    await fetch('https://network.satorigo.app.evil.example/prices');
    await fetch('http://network.satorigo.app/prices');
    expect(http).not.toHaveBeenCalled();
  });

  it('is the page for every request when the build has no gateway', async () => {
    const web = vi.fn(async () => new Response('page'));
    const http = vi.fn();
    // A path, which has no origin either, is the one that could match no gateway.
    await gatewayFetch('', web as unknown as typeof fetch, http as unknown as PhoneHttp)('/prices');
    expect(http).not.toHaveBeenCalled();
  });

  // Capacitor's own HTTP parsed whatever a server called JSON and wrote it again: a number over 2^53 came back rounded.
  it('hands JSON back as the text the server wrote, a number over 2^53 whole', async () => {
    const wrote = '{ "height":18446744073709551615, "n": 9007199254740993,"e":1.0e2 }';
    const res = await setup(answers(200, wrote, { 'content-type': 'application/json' })).fetch(`${GATEWAY}/a`);
    expect(await res.text()).toBe(wrote);
    const list = await setup(answers(200, '[1, 2]', { 'content-type': 'application/json' })).fetch(`${GATEWAY}/a`);
    expect(await list.json()).toEqual([1, 2]);
  });

  it('hands text back as text, its letters of every script whole', async () => {
    const res = await setup(answers(200, 'plain words, é ₿ 😀 \\u00e9')).fetch(`${GATEWAY}/a`);
    expect(await res.text()).toBe('plain words, é ₿ 😀 \\u00e9');
  });

  // Read as text on the way, a picture's first byte (0x89) became three others, and the token was taken for one with no picture.
  it('hands bytes back as the bytes they were, megabytes of them too', async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80]);
    const picture = await setup(answers(200, png, { 'content-type': 'image/png' })).fetch(`${GATEWAY}/evm/marks/base/0x1`);
    expect(new Uint8Array(await picture.arrayBuffer())).toEqual(png);
    const blocks = everyByte(3 * 1024 * 1024 + 1);
    const { http, fetch } = setup(answers(200, blocks, { 'content-type': 'application/octet-stream' }));
    const res = await fetch(`${GATEWAY}/xmr/a/getblocks.bin`, { method: 'POST', body: blocks });
    expect(Buffer.compare(Buffer.from(await res.arrayBuffer()), Buffer.from(blocks))).toBe(0);
    expect(Buffer.compare(Buffer.from(sent(http.mock.calls[0][0])), Buffer.from(blocks))).toBe(0);
  });

  it("brings a token's picture whole, so it is found and not taken for a token with none", async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...everyByte(700)]);
    const { fetch } = setup(answers(200, png, { 'content-type': 'image/png', 'content-length': String(png.length) }));
    const probe = await fetchTokenLogo(`${GATEWAY}/evm/marks/base/0x4200000000000000000000000000000000000006`, fetch);
    expect(probe).toEqual({ kind: 'found', dataUrl: `data:image/png;base64,${base64(png)}` });
  });

  it('hands an answer with nothing in it back empty', async () => {
    const none = await setup(answers(200)).fetch(`${GATEWAY}/a`);
    expect(none.status).toBe(200);
    expect(await none.text()).toBe('');
    expect((await none.arrayBuffer().catch(() => null))?.byteLength ?? 0).toBe(0);
  });

  it('answers a refusal as a Response, as fetch does, with its body and its headers', async () => {
    const refused = await setup(answers(403, 'no')).fetch(`${GATEWAY}/a`);
    expect(refused.ok).toBe(false);
    expect(refused.status).toBe(403);
    expect(await refused.text()).toBe('no');
    const busy = await setup(answers(429, '{"error":"slow down"}', { 'retry-after': '7', 'content-type': 'application/json' })).fetch(`${GATEWAY}/a`);
    expect(busy.status).toBe(429);
    expect(busy.headers.get('Retry-After')).toBe('7');
    expect(await busy.json()).toEqual({ error: 'slow down' });
    const broken = await setup(answers(502, '<html>bad gateway</html>', { 'content-type': 'text/html' })).fetch(`${GATEWAY}/a`);
    expect(broken.status).toBe(502);
    expect(await broken.text()).toBe('<html>bad gateway</html>');
  });

  it('answers a status that has no body (204, 304) with none', async () => {
    const empty = await setup(answers(204)).fetch(`${GATEWAY}/a`, { method: 'POST', body: '{}' });
    expect(empty.status).toBe(204);
    expect(await empty.text()).toBe('');
    expect((await setup(answers(304)).fetch(`${GATEWAY}/a`)).status).toBe(304);
  });

  // The phone does not follow one (PhoneHttp.kt): the token stays with the address asked.
  it('answers a redirect as the answer it is', async () => {
    const moved = await setup(answers(307, '', { location: 'https://elsewhere.example/a' })).fetch(`${GATEWAY}/a`);
    expect(moved.status).toBe(307);
    expect(moved.headers.get('location')).toBe('https://elsewhere.example/a');
  });

  it('rejects when the phone got no answer', async () => {
    const { http, fetch } = setup();
    http.mockRejectedValueOnce(new Error('Unable to resolve host'));
    await expect(fetch(`${GATEWAY}/a`)).rejects.toThrow('Unable to resolve host');
  });

  it('rejects at once for a signal that is already aborted, without a request', async () => {
    const { http, fetch } = setup();
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(fetch(`${GATEWAY}/a`, { signal: ctrl.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(http).not.toHaveBeenCalled();
  });

  it("stops waiting when the page's own deadline passes, with the signal's reason", async () => {
    const http = vi.fn(() => new Promise<never>(() => undefined));
    const f = gatewayFetch(GATEWAY, vi.fn() as unknown as typeof fetch, http);
    const ctrl = new AbortController();
    const pending = f(`${GATEWAY}/a`, { signal: ctrl.signal });
    ctrl.abort(new DOMException('timed out', 'TimeoutError'));
    await expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  // Megabytes of blocks, or a request a lock has made pointless: the phone's own request ends too.
  it('hands its signal on, so that the phone ends its own request when the page stops waiting', async () => {
    const { http, fetch } = setup();
    const ctrl = new AbortController();
    await fetch(`${GATEWAY}/a`, { signal: ctrl.signal });
    expect(http.mock.calls[0][1]).toBe(ctrl.signal);
    await fetch(new Request(`${GATEWAY}/a`, { signal: ctrl.signal }));
    expect(http.mock.calls[1][1]).toBeInstanceOf(AbortSignal);
    await fetch(`${GATEWAY}/a`);
    expect(http.mock.calls[2][1]).toBeUndefined();
  });

  it('a finished request leaves no listener on the signal', async () => {
    const { fetch } = setup();
    const ctrl = new AbortController();
    const remove = vi.spyOn(ctrl.signal, 'removeEventListener');
    await fetch(`${GATEWAY}/a`, { signal: ctrl.signal });
    await Promise.resolve();
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});

describe('phoneHttp', () => {
  const request: PhoneRequest = { url: `${GATEWAY}/a`, method: 'GET', headers: {}, timeoutMs: 30_000 };

  /** The shell's plugin, each request answered when the test says so. */
  function plugin() {
    const out = new Map<string, { resolve: (a: PhoneAnswer) => void; reject: (e: Error) => void }>();
    const sent: Array<PhoneRequest & { id: string }> = [];
    const cancelled: string[] = [];
    return {
      out,
      sent,
      cancelled,
      request: (options: PhoneRequest & { id: string }) =>
        new Promise<PhoneAnswer>((resolve, reject) => {
          sent.push(options);
          out.set(options.id, { resolve, reject });
        }),
      cancel: async ({ id }: { id: string }) => {
        cancelled.push(id);
        out.get(id)?.reject(new Error('cancelled'));
      },
    };
  }

  it('sends each request under a name of its own, and answers what the phone answered', async () => {
    const phone = plugin();
    const http = phoneHttp(phone);
    const first = http(request);
    const second = http({ ...request, method: 'POST', body: 'aGk=' });
    expect(phone.sent).toHaveLength(2);
    expect(phone.sent[0]).toMatchObject(request);
    expect(phone.sent[1]).toMatchObject({ method: 'POST', body: 'aGk=' });
    expect(phone.sent[0].id).not.toBe(phone.sent[1].id);
    phone.out.get(phone.sent[1].id)!.resolve(answers(201, 'two'));
    phone.out.get(phone.sent[0].id)!.resolve(answers(200, 'one'));
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(201);
    expect(phone.cancelled).toEqual([]);
  });

  // The page makes one for its own fetch and one for each Monero worker (native.ts): a name given
  // twice would end, or answer, another's request.
  it("gives no name twice, whichever of the page's senders asks", () => {
    const phone = plugin();
    void phoneHttp(phone)(request);
    void phoneHttp(phone)(request);
    expect(phone.sent[0].id).not.toBe(phone.sent[1].id);
  });

  it("ends the phone's own request when its signal aborts, that one and no other", async () => {
    const phone = plugin();
    const http = phoneHttp(phone);
    const ctrl = new AbortController();
    const stays = http(request, new AbortController().signal);
    const ended = http(request, ctrl.signal);
    ctrl.abort();
    expect(phone.cancelled).toEqual([phone.sent[1].id]);
    await expect(ended).rejects.toThrow('cancelled');
    phone.out.get(phone.sent[0].id)!.resolve(answers(200));
    expect((await stays).status).toBe(200);
  });

  it('ends nothing once the request is over, answered or not, and leaves no listener', async () => {
    const phone = plugin();
    const http = phoneHttp(phone);
    const ctrl = new AbortController();
    const remove = vi.spyOn(ctrl.signal, 'removeEventListener');
    const answered = http(request, ctrl.signal);
    phone.out.get(phone.sent[0].id)!.resolve(answers(200));
    await answered;
    const failed = http(request, ctrl.signal);
    phone.out.get(phone.sent[1].id)!.reject(new Error('Unable to resolve host'));
    await expect(failed).rejects.toThrow('Unable to resolve host');
    expect(remove).toHaveBeenCalledTimes(2);
    ctrl.abort();
    expect(phone.cancelled).toEqual([]);
  });

  it('sends nothing for a signal that has already aborted', async () => {
    const phone = plugin();
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(phoneHttp(phone)(request, ctrl.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(phone.sent).toEqual([]);
  });

  it('a cancel the phone refuses is nobody\'s error', async () => {
    const phone = plugin();
    phone.cancel = async () => {
      throw new Error('no such plugin method');
    };
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const ctrl = new AbortController();
    const pending = phoneHttp(phone)(request, ctrl.signal);
    ctrl.abort();
    phone.out.get(phone.sent[0].id)!.resolve(answers(200));
    expect((await pending).status).toBe(200);
    await new Promise((r) => setTimeout(r, 0));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});
