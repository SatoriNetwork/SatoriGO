/**
 * @vitest-environment jsdom
 *
 * The worker wrapper (public/xmr-worker.js) under the engine's own HTTP client (axios, by its
 * XMLHttpRequest adapter, called as monero-ts calls it), against a real XMLHttpRequest (jsdom's):
 * the engine's requests leave by the web view itself.
 */
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import axios, { type AxiosRequestConfig } from 'axios';

const src = readFileSync(resolve(__dirname, '../../../../public/xmr-worker.js'), 'utf8');
const proto = window.XMLHttpRequest.prototype;
const browsers = { open: proto.open, send: proto.send, setRequestHeader: proto.setRequestHeader };

/** What left by the web view itself: nothing may, in a test. */
let byTheWebView: MockInstance;

/** Loads the wrapper as the worker does, then hands it the token. */
function load(): void {
  byTheWebView = vi.spyOn(proto, 'send').mockImplementation(() => undefined);
  const listeners: Array<(event: { data: unknown; stopImmediatePropagation(): void }) => void> = [];
  const self = {
    location: { href: 'https://localhost/xmr-worker.js?prefix=%2Fxmr%2Fmain' },
    XMLHttpRequest: window.XMLHttpRequest,
    addEventListener: (type: string, listener: (typeof listeners)[number]) => {
      if (type === 'message') listeners.push(listener);
    },
  };
  vm.runInContext(src, vm.createContext({ self, URL, importScripts: () => undefined }));
  const message = { type: 'satori:xmr-client-token', token: 'sgw_x' };
  for (const listener of listeners) listener({ data: message, stopImmediatePropagation: () => undefined });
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

describe('xmr-worker.js in the web view', () => {
  it('sends each request by the web view itself, with the token, and changes nothing else of XMLHttpRequest', async () => {
    const setHeader = vi.spyOn(proto, 'setRequestHeader');
    const untouched = proto.setRequestHeader;
    load();
    const pending = engine({ data: '{"method":"get_info"}' });
    void pending.catch(() => undefined);
    await turn();
    expect(byTheWebView).toHaveBeenCalledTimes(1);
    expect(byTheWebView).toHaveBeenCalledWith('{"method":"get_info"}');
    expect(setHeader).toHaveBeenCalledWith('X-Satori-Client', 'sgw_x');
    expect(proto.setRequestHeader).toBe(untouched);

    const plain = new XMLHttpRequest();
    const fresh = Object.getOwnPropertyNames(plain);
    plain.open('POST', `${NODE}/json_rpc`);
    plain.send('{}');
    expect(Object.getOwnPropertyNames(plain)).toEqual(fresh);
    expect(byTheWebView).toHaveBeenCalledTimes(2);
  });
});
