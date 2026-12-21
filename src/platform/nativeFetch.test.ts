import { describe, expect, it, vi } from 'vitest';
import { gatewayFetch, type NativeHttp, type NativeHttpRequest } from './nativeFetch';

const GATEWAY = 'https://network.satorigo.app';

function setup(answer: Awaited<ReturnType<NativeHttp>> = { status: 200, headers: { 'content-type': 'application/json' }, data: { ok: true } }) {
  const web = vi.fn(async () => new Response('from the page'));
  const http = vi.fn<(r: NativeHttpRequest) => ReturnType<NativeHttp>>(async () => answer);
  return { web, http, fetch: gatewayFetch(GATEWAY, web as unknown as typeof fetch, http) };
}

describe('gatewayFetch', () => {
  it('sends a request to the gateway through the phone, with its token header, and answers a Response', async () => {
    const { web, http, fetch } = setup();
    const res = await fetch(`${GATEWAY}/prices`, { headers: { 'X-Satori-Client': 'sgw_token' } });
    expect(web).not.toHaveBeenCalled();
    expect(http).toHaveBeenCalledWith({
      url: `${GATEWAY}/prices`,
      method: 'GET',
      headers: { 'x-satori-client': 'sgw_token' },
      data: undefined,
      connectTimeout: 30_000,
      readTimeout: 30_000,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('sends a POST body as it is, with its content type', async () => {
    const { http, fetch } = setup();
    const body = JSON.stringify({ jsonrpc: '2.0', method: 'eth_blockNumber', params: [], id: 1 });
    await fetch(`${GATEWAY}/rpc/base`, { method: 'post', headers: { 'content-type': 'application/json' }, body });
    expect(http.mock.calls[0][0]).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' }, data: body });
  });

  it('reads a Request: its url, method, headers and body', async () => {
    const { http, fetch } = setup();
    await fetch(new Request(`${GATEWAY}/x`, { method: 'POST', headers: { 'x-a': '1' }, body: 'hello' }));
    expect(http.mock.calls[0][0]).toMatchObject({ url: `${GATEWAY}/x`, method: 'POST', data: 'hello' });
    expect(http.mock.calls[0][0].headers['x-a']).toBe('1');
  });

  it('leaves every other host to the page', async () => {
    const { web, http, fetch } = setup();
    const res = await fetch('https://mempool.space/api/blocks/tip/height', { headers: { a: 'b' } });
    expect(http).not.toHaveBeenCalled();
    expect(web).toHaveBeenCalledWith('https://mempool.space/api/blocks/tip/height', { headers: { a: 'b' } });
    expect(await res.text()).toBe('from the page');
  });

  it('does not mistake a host that only starts like the gateway for it', async () => {
    const { http, fetch } = setup();
    await fetch('https://network.satorigo.app.evil.example/prices');
    await fetch('http://network.satorigo.app/prices');
    expect(http).not.toHaveBeenCalled();
  });

  it('leaves a body that is not text to the page', async () => {
    const { web, http, fetch } = setup();
    await fetch(`${GATEWAY}/upload`, { method: 'POST', body: new Uint8Array([1, 2]) });
    expect(http).not.toHaveBeenCalled();
    expect(web).toHaveBeenCalledTimes(1);
  });

  it('is the page for every request when the build has no gateway', async () => {
    const web = vi.fn(async () => new Response('page'));
    const http = vi.fn();
    await gatewayFetch('', web as unknown as typeof fetch, http as unknown as NativeHttp)(`${GATEWAY}/prices`);
    expect(http).not.toHaveBeenCalled();
  });

  it('hands text back as text and JSON back as the JSON it was', async () => {
    const text = await setup({ status: 200, headers: {}, data: 'plain words' }).fetch(`${GATEWAY}/a`);
    expect(await text.text()).toBe('plain words');
    const list = await setup({ status: 200, headers: {}, data: [1, 2] }).fetch(`${GATEWAY}/a`);
    expect(await list.json()).toEqual([1, 2]);
    const none = await setup({ status: 200, headers: {}, data: null }).fetch(`${GATEWAY}/a`);
    expect(await none.text()).toBe('');
  });

  it('answers an error status as a Response, as fetch does, and 204 with no body', async () => {
    const refused = await setup({ status: 403, headers: {}, data: 'no' }).fetch(`${GATEWAY}/a`);
    expect(refused.ok).toBe(false);
    expect(refused.status).toBe(403);
    const empty = await setup({ status: 204, headers: {}, data: '' }).fetch(`${GATEWAY}/a`, { method: 'POST', body: '{}' });
    expect(empty.status).toBe(204);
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

  it('a finished request leaves no listener on the signal', async () => {
    const { fetch } = setup();
    const ctrl = new AbortController();
    const remove = vi.spyOn(ctrl.signal, 'removeEventListener');
    await fetch(`${GATEWAY}/a`, { signal: ctrl.signal });
    await Promise.resolve();
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});
