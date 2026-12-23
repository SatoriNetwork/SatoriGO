/**
 * @vitest-environment jsdom
 *
 * The worker wrapper's second way out (public/xmr-worker.js): in the Android app the page hands
 * it a port, and each request the engine makes goes to the page by it instead of leaving from the
 * web view. Run here against a real XMLHttpRequest (jsdom's) and the engine's own HTTP client
 * (axios, by its XMLHttpRequest adapter, called as monero-ts calls it), so that what the engine
 * sees of an answer, a refusal, a time limit and a broken line is what it sees in the extension.
 * With no port (the extension, the iPhone) the wrapper is what it was.
 */
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import axios, { type AxiosRequestConfig } from 'axios';

const src = readFileSync(resolve(__dirname, '../../../../public/xmr-worker.js'), 'utf8');
const proto = window.XMLHttpRequest.prototype;
const browsers = { open: proto.open, send: proto.send, setRequestHeader: proto.setRequestHeader };

interface Port {
  posted: Array<Record<string, unknown> & { id: number }>;
  postMessage(message: Record<string, unknown> & { id: number }): void;
  onmessage: null | ((event: { data: unknown }) => void);
}

/** What left by the web view itself: nothing may, in a test. */
let byTheWebView: MockInstance;

/** Loads the wrapper as the worker does, then hands it the token, and with it a port or none. */
function load(withPort: boolean): Port {
  byTheWebView = vi.spyOn(proto, 'send').mockImplementation(() => undefined);
  const listeners: Array<(event: { data: unknown; stopImmediatePropagation(): void }) => void> = [];
  const self = {
    location: { href: 'https://localhost/xmr-worker.js?prefix=%2Fxmr%2Fmain' },
    XMLHttpRequest: window.XMLHttpRequest,
    addEventListener: (type: string, listener: (typeof listeners)[number]) => {
      if (type === 'message') listeners.push(listener);
    },
  };
  const globals = { self, URL, TextEncoder, TextDecoder, Blob, ProgressEvent: window.ProgressEvent, setTimeout, clearTimeout };
  vm.runInContext(src, vm.createContext({ ...globals, importScripts: () => undefined }));
  const port: Port = {
    posted: [],
    postMessage(message) {
      this.posted.push(message);
    },
    onmessage: null,
  };
  const message = { type: 'satori:xmr-client-token', token: 'sgw_x', ...(withPort ? { port } : {}) };
  for (const listener of listeners) listener({ data: message, stopImmediatePropagation: () => undefined });
  return port;
}

afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(proto, browsers);
});

const NODE = 'https://network.satorigo.app';

/** A request as monero-ts makes one (HttpClient.axiosDigestAuthRequest), by axios's XMLHttpRequest adapter. */
const engine = (config: AxiosRequestConfig) =>
  axios.request({
    url: `${NODE}/json_rpc`,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    timeout: 180_000,
    transformResponse: (res: unknown) => res,
    adapter: 'xhr',
    ...config,
  });

/** axios reaches its adapter a few turns after it is called. */
const turn = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

const bytes = (text: string) => new TextEncoder().encode(text).buffer;
const text = (buffer: unknown) => new TextDecoder().decode(buffer as ArrayBuffer);
/** Every value a byte can have, in an order no text encoding would leave alone. */
const everyByte = (length: number) => Uint8Array.from({ length }, (_, i) => (i * 31 + (i >> 8)) & 0xff);

describe("xmr-worker.js with the page's port (the Android app)", () => {
  it('hands a request to the page, prefixed and with the token, and nothing leaves by the web view', async () => {
    const port = load(true);
    const pending = engine({ data: '{"method":"get_info"}' });
    await turn();
    expect(port.posted).toHaveLength(1);
    const asked = port.posted[0];
    expect(asked).toMatchObject({ url: `${NODE}/xmr/main/json_rpc`, method: 'POST', timeoutMs: 180_000 });
    expect(asked.headers).toMatchObject({ 'content-type': 'application/json', 'x-satori-client': 'sgw_x' });
    expect(text(asked.body)).toBe('{"method":"get_info"}');
    expect(byTheWebView).not.toHaveBeenCalled();

    // A number over 2^53 reaches the engine as the node wrote it.
    const wrote = '{ "height":18446744073709551615, "n": 9007199254740993 }';
    port.onmessage!({ data: { id: asked.id, status: 200, headers: { 'content-type': 'application/json', 'x-a': 'b' }, body: bytes(wrote) } });
    const res = await pending;
    expect(res.status).toBe(200);
    expect(res.statusText).toBe('');
    expect(res.data).toBe(wrote);
    expect(res.headers['content-type']).toBe('application/json');
    expect(res.headers['x-a']).toBe('b');
  });

  it('carries bytes both ways as they are', async () => {
    const port = load(true);
    const sent = everyByte(4096);
    const pending = engine({ url: `${NODE}/getblocks.bin`, data: sent, responseType: 'arraybuffer' });
    await turn();
    const asked = port.posted[0];
    expect(asked.url).toBe(`${NODE}/xmr/main/getblocks.bin`);
    expect(new Uint8Array(asked.body as ArrayBuffer)).toEqual(sent);
    const blocks = everyByte(70_000).reverse();
    port.onmessage!({ data: { id: asked.id, status: 200, headers: {}, body: blocks.buffer } });
    const res = await pending;
    expect(new Uint8Array(res.data as ArrayBuffer)).toEqual(blocks);
  });

  it('gives each request a number of its own and each answer to the request that asked', async () => {
    const port = load(true);
    const first = engine({ data: 'one' });
    const second = engine({ data: 'two' });
    await turn();
    const [a, b] = port.posted;
    expect(a.id).not.toBe(b.id);
    port.onmessage!({ data: { id: b.id, status: 200, headers: {}, body: bytes('for two') } });
    port.onmessage!({ data: { id: a.id, status: 200, headers: {}, body: bytes('for one') } });
    expect((await first).data).toBe('for one');
    expect((await second).data).toBe('for two');
  });

  it('shows the engine a refusal as XMLHttpRequest does: the status, the body and the headers', async () => {
    const port = load(true);
    const pending = engine({ data: '{}' });
    await turn();
    port.onmessage!({ data: { id: port.posted[0].id, status: 429, headers: { 'retry-after': '7' }, body: bytes('{"error":"slow down"}') } });
    const refused = await pending.catch((e: unknown) => e);
    expect(axios.isAxiosError(refused) && refused.response).toMatchObject({ status: 429, data: '{"error":"slow down"}' });
    expect(axios.isAxiosError(refused) && refused.response?.headers['retry-after']).toBe('7');
  });

  // Half an answer, a broken line, no network, an address the page will not send: no answer.
  it('shows the engine a request with no answer as a network error, and a late answer changes nothing', async () => {
    const port = load(true);
    const pending = engine({ data: '{}' });
    const loaded = vi.fn();
    await turn();
    const { id } = port.posted[0];
    port.onmessage!({ data: { id, error: true } });
    const failed = await pending.then(loaded, (e: unknown) => e);
    expect(loaded).not.toHaveBeenCalled();
    expect(failed).toMatchObject({ code: 'ERR_NETWORK', message: 'Network Error' });
    expect(() => port.onmessage!({ data: { id, status: 200, headers: {}, body: bytes('{"height":1}') } })).not.toThrow();
  });

  it("ends a request at the engine's own time limit as XMLHttpRequest does, and tells the page to end it", async () => {
    const port = load(true);
    const pending = engine({ data: '{}', timeout: 40 });
    const failed = await pending.catch((e: unknown) => e);
    expect(failed).toMatchObject({ code: 'ECONNABORTED', message: 'timeout of 40ms exceeded' });
    const [asked, ended] = port.posted;
    expect(asked.timeoutMs).toBe(40);
    expect(ended).toEqual({ id: asked.id, cancel: true });
    // What comes after is for no one.
    expect(() => port.onmessage!({ data: { id: asked.id, status: 200, headers: {}, body: bytes('late') } })).not.toThrow();
    expect(port.posted).toHaveLength(2);
  });

  it('tells the page to end a request the engine aborts', async () => {
    const port = load(true);
    const given = new AbortController();
    const pending = engine({ data: '{}', signal: given.signal });
    await turn();
    given.abort();
    expect(await pending.catch((e: unknown) => e)).toMatchObject({ code: 'ERR_CANCELED' });
    expect(port.posted[1]).toEqual({ id: port.posted[0].id, cancel: true });
  });

  // A view may be a small part of a large buffer: XMLHttpRequest sends what it shows and no more.
  it('sends of a view the bytes it shows, not the buffer it is cut from', () => {
    const port = load(true);
    const whole = everyByte(4096);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${NODE}/getblocks.bin`);
    xhr.send(whole.subarray(100, 1100));
    expect(new Uint8Array(port.posted[0].body as ArrayBuffer)).toEqual(whole.slice(100, 1100));
  });

  // A finished request is forgotten: its answer, megabytes of blocks, is not kept for the worker's
  // life, and nothing that comes or is asked afterwards reaches it.
  it.each([
    ['was answered', (_: XMLHttpRequest, port: Port, id: number) => port.onmessage!({ data: { id, status: 200, headers: {}, body: bytes('first') } })],
    ['ran out of time', () => new Promise((r) => setTimeout(r, 30))],
    ['was aborted', (xhr: XMLHttpRequest) => xhr.abort()],
  ])('changes nothing on a request that %s, by a later answer or a later abort', async (_, finish) => {
    const port = load(true);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${NODE}/json_rpc`);
    xhr.timeout = 20;
    xhr.send('{}');
    const { id } = port.posted[0];
    await finish(xhr, port, id);
    expect(xhr.readyState).toBe(4);

    const event = vi.fn();
    for (const type of ['readystatechange', 'load', 'error', 'timeout', 'abort', 'loadend']) xhr.addEventListener(type, event);
    const had = { status: xhr.status, response: xhr.response, told: port.posted.length };
    port.onmessage!({ data: { id, status: 500, headers: {}, body: bytes('second') } });
    xhr.abort();
    expect({ status: xhr.status, response: xhr.response, told: port.posted.length }).toEqual(had);
    expect(event).not.toHaveBeenCalled();
  });

  it('takes no answer it did not ask for', async () => {
    const port = load(true);
    const pending = engine({ data: '{}' });
    const settled = vi.fn();
    void pending.then(settled, settled);
    await turn();
    const { id } = port.posted[0];
    expect(() => port.onmessage!({ data: { id: id + 100, status: 200, headers: {}, body: bytes('{"height":1}') } })).not.toThrow();
    expect(() => port.onmessage!({ data: null })).not.toThrow();
    await turn();
    expect(settled).not.toHaveBeenCalled();
    port.onmessage!({ data: { id, status: 200, headers: {}, body: bytes('its own') } });
    expect((await pending).data).toBe('its own');
  });

  it('leaves to the web view what it cannot carry as it is: a request that waits in place, an address that is not http', () => {
    const port = load(true);
    const waits = new XMLHttpRequest();
    waits.open('GET', `${NODE}/file`, false);
    waits.send(null);
    const local = new XMLHttpRequest();
    local.open('GET', 'blob:https://localhost/1234');
    local.send(null);
    expect(byTheWebView).toHaveBeenCalledTimes(2);
    expect(port.posted).toEqual([]);
  });
});

describe('xmr-worker.js with no port (the extension, the iPhone app)', () => {
  it('sends each request by the web view itself, as before, and changes nothing else of XMLHttpRequest', async () => {
    const setHeader = vi.spyOn(proto, 'setRequestHeader');
    const untouched = proto.setRequestHeader;
    const port = load(false);
    const pending = engine({ data: '{"method":"get_info"}' });
    void pending.catch(() => undefined);
    await turn();
    expect(byTheWebView).toHaveBeenCalledTimes(1);
    expect(byTheWebView).toHaveBeenCalledWith('{"method":"get_info"}');
    expect(setHeader).toHaveBeenCalledWith('X-Satori-Client', 'sgw_x');
    expect(proto.setRequestHeader).toBe(untouched);
    expect(port.posted).toEqual([]);

    const plain = new XMLHttpRequest();
    const fresh = Object.getOwnPropertyNames(plain);
    plain.open('POST', `${NODE}/json_rpc`);
    plain.send('{}');
    expect(Object.getOwnPropertyNames(plain)).toEqual(fresh);
    expect(byTheWebView).toHaveBeenCalledTimes(2);
  });
});
