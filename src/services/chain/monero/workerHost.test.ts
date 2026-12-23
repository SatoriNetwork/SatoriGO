// The page side of the worker (spawn, prefix, token by postMessage) and the
// worker wrapper itself (public/xmr-worker.js), run in a vm sandbox with a
// fake worker global: the XHR rewrite, the header, and that the token message
// never reaches monero-ts's own onmessage.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import type { NativeWorkerHttp } from '../../../platform/types';

// The Android app alone has a way out by the phone; everywhere else there is none (native.off.ts).
const native = vi.hoisted(() => ({ workerHttp: null as NativeWorkerHttp | null }));
vi.mock('#platform-native', () => ({
  get nativeWorkerHttp() {
    return native.workerHttp;
  },
}));

import { XMR_WORKER_TOKEN_MESSAGE, moneroWorkerPrefix, moneroWorkerUrl, spawnMoneroWorker } from './workerHost';

const NODE = 'https://network.satorigo.app/xmr/main';

describe('workerHost (page side)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    native.workerHttp = null;
  });

  it('builds /xmr/<set> and refuses anything else', () => {
    expect(moneroWorkerPrefix('main')).toBe('/xmr/main');
    for (const bad of ['', 'Main', '../x', 'a/b', 'x'.repeat(33)]) expect(() => moneroWorkerPrefix(bad)).toThrow();
  });

  it('uses chrome.runtime.getURL and puts only the prefix in the URL', () => {
    vi.stubGlobal('chrome', { runtime: { getURL: (p: string) => `chrome-extension://abc/${p}` } });
    expect(moneroWorkerUrl('main')).toBe('chrome-extension://abc/xmr-worker.js?prefix=%2Fxmr%2Fmain');
  });

  it('spawns a classic worker and posts the token as the very first message', () => {
    vi.stubGlobal('chrome', { runtime: { getURL: (p: string) => `moz-extension://uuid/${p}` } });
    const made: Array<{ url: string; opts: unknown; posted: unknown[] }> = [];
    vi.stubGlobal(
      'Worker',
      class {
        posted: unknown[] = [];
        constructor(url: string, opts?: unknown) {
          made.push({ url, opts, posted: this.posted });
        }
        postMessage(m: unknown) {
          this.posted.push(m);
        }
      },
    );
    spawnMoneroWorker('main', 'sgw_token', NODE);
    expect(made).toHaveLength(1);
    expect(made[0].url).toBe('moz-extension://uuid/xmr-worker.js?prefix=%2Fxmr%2Fmain');
    expect(made[0].url).not.toContain('sgw_token');
    expect(made[0].opts).toBeUndefined(); // classic, not { type: 'module' }
    expect(made[0].posted).toEqual([{ type: XMR_WORKER_TOKEN_MESSAGE, token: 'sgw_token' }]);
  });

  /** A Worker that says what it was handed and whether it was ended. */
  function fakeWorker() {
    const seen = { posted: [] as Array<{ message: Record<string, unknown>; transfer?: unknown[] }>, ended: 0 };
    vi.stubGlobal(
      'Worker',
      class {
        postMessage(message: Record<string, unknown>, transfer?: unknown[]) {
          seen.posted.push({ message, transfer });
        }
        terminate() {
          seen.ended++;
        }
      },
    );
    return seen;
  }

  // The extension and the iPhone app: the worker's requests leave as they always did.
  it('outside the Android app hands the worker its token and nothing else, and its end is its own', () => {
    const seen = fakeWorker();
    const channels = vi.fn();
    vi.stubGlobal('MessageChannel', channels);
    const worker = spawnMoneroWorker('main', 'sgw_token', NODE);
    expect(seen.posted).toEqual([{ message: { type: XMR_WORKER_TOKEN_MESSAGE, token: 'sgw_token' }, transfer: undefined }]);
    expect(channels).not.toHaveBeenCalled();
    expect(Object.getOwnPropertyNames(worker)).toEqual([]);
    worker.terminate();
    expect(seen.ended).toBe(1);
  });

  it("in the Android app hands the worker a port with its token, and the page serves the other end for the node's address", () => {
    const seen = fakeWorker();
    const stop = vi.fn();
    native.workerHttp = vi.fn(() => stop);
    spawnMoneroWorker('main', 'sgw_token', NODE);
    expect(seen.posted).toHaveLength(1);
    const { message, transfer } = seen.posted[0];
    expect(message).toMatchObject({ type: XMR_WORKER_TOKEN_MESSAGE, token: 'sgw_token' });
    expect(message.port).toBeInstanceOf(MessagePort);
    expect(transfer).toEqual([message.port]);
    expect(native.workerHttp).toHaveBeenCalledTimes(1);
    const [served, base] = vi.mocked(native.workerHttp).mock.calls[0];
    expect(served).toBeInstanceOf(MessagePort);
    expect(served).not.toBe(message.port);
    expect(base).toBe(NODE);
    // The two are the ends of one line: what the worker posts is what the page is served.
    served.close();
    (message.port as MessagePort).close();
  });

  // A lock ends the worker: what it had out by the phone ends with it, before a new one can begin.
  it('in the Android app ends what the worker had out when the worker is ended, then the worker', () => {
    const seen = fakeWorker();
    const order: string[] = [];
    native.workerHttp = (port) => {
      port.close();
      return () => order.push(`stopped with the worker ${seen.ended === 0 ? 'still there' : 'gone'}`);
    };
    const worker = spawnMoneroWorker('main', 'sgw_token', NODE);
    (seen.posted[0].message.port as MessagePort).close();
    expect(order).toEqual([]);
    worker.terminate();
    expect(order).toEqual(['stopped with the worker still there']);
    expect(seen.ended).toBe(1);
  });

  it('fails loudly where there is no Worker (a service worker), never falls back', () => {
    vi.stubGlobal('Worker', undefined);
    expect(() => spawnMoneroWorker('main', 't', NODE)).toThrow(/Web Worker/);
  });
});

// ---------------------------------------------------------------------------

interface Sandbox {
  opened: string[];
  headers: Array<[string, string]>;
  sent: number;
  moneroSaw: unknown[];
  dispatch(data: unknown): void;
  xhr(url: string): void;
}

function loadWrapper(workerUrl: string): Sandbox {
  const src = readFileSync(resolve(__dirname, '../../../../public/xmr-worker.js'), 'utf8');
  const listeners: Array<(e: { data: unknown; stopImmediatePropagation(): void }) => void> = [];
  const box: Sandbox = {
    opened: [],
    headers: [],
    sent: 0,
    moneroSaw: [],
    dispatch(data) {
      let stopped = false;
      const ev = { data, stopImmediatePropagation: () => (stopped = true) };
      for (const l of listeners) {
        l(ev);
        if (stopped) return;
      }
      // monero.worker.js sets self.onmessage; it runs after addEventListener
      // listeners registered earlier, unless one of them stopped the event.
      (self as unknown as { onmessage?: (e: unknown) => void }).onmessage?.(ev);
    },
    xhr(url) {
      const x = new FakeXHR();
      x.open('POST', url, true);
      x.send('{}');
    },
  };
  class FakeXHR {
    open(_m: string, url: string, _async?: boolean) {
      box.opened.push(url);
    }
    setRequestHeader(k: string, v: string) {
      box.headers.push([k, v]);
    }
    send(_body?: unknown) {
      box.sent++;
    }
  }
  const self = {
    location: { href: workerUrl },
    XMLHttpRequest: FakeXHR,
    addEventListener: (type: string, fn: (e: { data: unknown; stopImmediatePropagation(): void }) => void) => {
      if (type === 'message') listeners.push(fn);
    },
    onmessage: undefined as undefined | ((e: { data: unknown }) => void),
  };
  const ctx = vm.createContext({
    self,
    URL,
    importScripts: (name: string) => {
      expect(name).toBe('monero.worker.js');
      // What the stock bundle does: install its own onmessage.
      self.onmessage = (e) => box.moneroSaw.push(e.data);
    },
  });
  vm.runInContext(src, ctx);
  return box;
}

describe('public/xmr-worker.js (the wrapper)', () => {
  const BASE = 'chrome-extension://abc/xmr-worker.js';

  it('prefixes monerod paths with /xmr/<set>, once', () => {
    const w = loadWrapper(`${BASE}?prefix=%2Fxmr%2Fmain`);
    w.xhr('https://network.satorigo.app/json_rpc');
    w.xhr('https://network.satorigo.app:443/getblocks.bin');
    w.xhr('https://network.satorigo.app/xmr/main/gethashes.bin');
    expect(w.opened).toEqual([
      'https://network.satorigo.app/xmr/main/json_rpc',
      'https://network.satorigo.app/xmr/main/getblocks.bin',
      'https://network.satorigo.app/xmr/main/gethashes.bin',
    ]);
  });

  it('adds X-Satori-Client only after the token message, and hides that message from monero-ts', () => {
    const w = loadWrapper(`${BASE}?prefix=%2Fxmr%2Fmain`);
    w.xhr('https://network.satorigo.app/json_rpc');
    expect(w.headers).toEqual([]);
    w.dispatch({ type: 'satori:xmr-client-token', token: 'sgw_x' });
    expect(w.moneroSaw).toEqual([]);
    w.xhr('https://network.satorigo.app/json_rpc');
    expect(w.headers).toEqual([['X-Satori-Client', 'sgw_x']]);
    expect(w.sent).toBe(2);
    // Ordinary monero-ts calls pass straight through.
    w.dispatch(['obj', 'createWalletFull', 'cb']);
    expect(w.moneroSaw).toEqual([['obj', 'createWalletFull', 'cb']]);
  });

  it('ignores a prefix of any other shape (no rewrite at all)', () => {
    for (const bad of ['%2Fevm%2Fbase', '%2Fxmr%2F..%2Fevm', '%2Fxmr%2FMain', 'xmr%2Fmain']) {
      const w = loadWrapper(`${BASE}?prefix=${bad}`);
      w.xhr('https://network.satorigo.app/json_rpc');
      expect(w.opened).toEqual(['https://network.satorigo.app/json_rpc']);
    }
  });

  it('the token message constant matches the page side', () => {
    const src = readFileSync(resolve(__dirname, '../../../../public/xmr-worker.js'), 'utf8');
    expect(src).toContain(`'${XMR_WORKER_TOKEN_MESSAGE}'`);
  });
});
