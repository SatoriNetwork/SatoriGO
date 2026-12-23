// @vitest-environment jsdom
//
// The two scripts the app puts in the Satori page, run together as the page
// runs them: the wallet's own provider (public/inpage-evm.js, the extension's,
// which names itself by the port) and the relay that stands where the
// extension's content script stands (public/satori-page-relay.js). The web
// view's port is played here.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

interface Provider {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  on(event: string, fn: (data: unknown) => void): void;
  chainId: string | null;
  selectedAddress: string | null;
}

const ADDR = '0x1111111111111111111111111111111111111111';
// By path: under jsdom, URL is the page's own, which node's fs does not take.
const here = path.dirname(fileURLToPath(import.meta.url));
const script = (name: string) => readFileSync(path.join(here, '../../../public', name), 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 5));

/** The object the web view puts in the page: strings out, strings in. */
const port = {
  postMessage: vi.fn<(text: string) => void>(),
  onmessage: null as ((event: { data: unknown }) => void) | null,
};
const fromWallet = (message: unknown) => port.onmessage!({ data: JSON.stringify(message) });
const sent = () => port.postMessage.mock.calls.map(([text]) => JSON.parse(text) as { id: string; method: string; params?: unknown });
const lastSent = () => sent().at(-1)!;

let provider: Provider;
const announced: { info: { rdns: string; name: string }; provider: Provider }[] = [];

beforeAll(async () => {
  // jsdom's postMessage leaves event.source empty; a browser sets it to the
  // posting window, and both scripts take a message only from their own.
  window.postMessage = ((message: unknown) => {
    setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data: message, source: window })), 0);
  }) as typeof window.postMessage;
  window.addEventListener('eip6963:announceProvider', (e) => announced.push((e as CustomEvent).detail));
  (window as unknown as { satoriGoPort: typeof port }).satoriGoPort = port;
  window.eval(script('satori-page-relay.js'));
  window.eval(script('inpage-evm.js'));
  provider = (window as unknown as { ethereum: Provider }).ethereum;
  await tick();
});

describe('the Satori page finds the wallet', () => {
  it('as window.ethereum and among wallets as this phone’s, never by the extension’s name', () => {
    expect(provider).toBeTruthy();
    expect(announced).toHaveLength(1);
    // The rdns is the extension's: the site asks the alias and Nostr keys by it.
    expect(announced[0].info).toMatchObject({ rdns: 'io.satorinet.go', name: "this phone's wallet" });
    expect(announced[0].provider).toBe(provider);
  });

  it('and its first questions reach the port as text: the id, the method, the params, and no more', () => {
    const first = sent();
    expect(first.map((m) => m.method)).toEqual(['eth_chainId', 'eth_accounts']);
    for (const m of first) expect(Object.keys(m).sort()).toEqual(['id', 'method', 'params']);
  });

  it('and learns the chain from the answer', async () => {
    fromWallet({ id: sent()[0].id, result: '0x2105' });
    await tick();
    expect(provider.chainId).toBe('0x2105');
  });
});

describe('a request of the page', () => {
  beforeEach(() => port.postMessage.mockClear());

  it('goes out through the port and takes the answer that names it', async () => {
    const asked = provider.request({ method: 'eth_requestAccounts' });
    await tick();
    expect(lastSent()).toMatchObject({ method: 'eth_requestAccounts', params: [] });
    fromWallet({ id: lastSent().id, result: [ADDR] });
    await expect(asked).resolves.toEqual([ADDR]);
    expect(provider.selectedAddress).toBe(ADDR);
  });

  it('is told no as the wallet said it', async () => {
    const asked = provider.request({ method: 'personal_sign', params: ['0x6869', ADDR] });
    await tick();
    fromWallet({ id: lastSent().id, error: { code: 4001, message: 'User rejected the request.' } });
    await expect(asked).rejects.toMatchObject({ code: 4001, message: 'User rejected the request.' });
  });

  it('fails at once when the port is gone, and does not hang', async () => {
    port.postMessage.mockImplementationOnce(() => {
      throw new Error('gone');
    });
    await expect(provider.request({ method: 'eth_accounts' })).rejects.toMatchObject({ code: 4900 });
  });
});

describe('what the wallet tells the page unasked', () => {
  it('reaches the site as the provider event', async () => {
    const seen = vi.fn();
    provider.on('accountsChanged', seen);
    fromWallet({ event: 'accountsChanged', data: [] });
    await tick();
    expect(seen).toHaveBeenCalledWith([]);
    expect(provider.selectedAddress).toBeNull();
  });

  it('is dropped when it is not what the wallet sends', async () => {
    port.onmessage!({ data: 'not json' });
    port.onmessage!({ data: JSON.stringify(null) });
    port.onmessage!({ data: JSON.stringify({ result: 'no id' }) });
    port.onmessage!({ data: { id: 'x' } });
    await tick();
    expect(provider.chainId).toBe('0x2105');
  });
});

describe('what is not the provider speaking', () => {
  beforeEach(() => port.postMessage.mockClear());

  it('never reaches the port', async () => {
    window.postMessage({ source: 'someone-else', id: 'x', method: 'eth_accounts' }, '*');
    window.postMessage({ source: 'satorigo-evm-inpage', id: 7, method: 'eth_accounts' }, '*');
    window.postMessage({ source: 'satorigo-evm-inpage', id: 'x' }, '*');
    // Another window (a frame, an opener) posting into this one.
    window.dispatchEvent(new MessageEvent('message', { data: { source: 'satorigo-evm-inpage', id: 'y', method: 'eth_accounts' } }));
    await tick();
    expect(port.postMessage).not.toHaveBeenCalled();
  });
});
