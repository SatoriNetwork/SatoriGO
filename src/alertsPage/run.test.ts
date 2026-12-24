/** The check's page with no screen: what goes over the shell's bridge. */

import { describe, expect, it, vi } from 'vitest';
import type { AlertsBridge } from './bridge';
import { bridgeHttp } from './http';
import { run, type Check } from './run';

function shell(input: object, kept = true) {
  return {
    input: vi.fn(() => JSON.stringify(input)),
    report: vi.fn((_key: string, _alerts: string, _state: string) => kept),
    tried: vi.fn((_key: string, _state: string) => kept),
    http: vi.fn((_id: number, _request: string) => undefined),
    done: vi.fn(),
  } satisfies AlertsBridge;
}

const watch = { v: 1, hideBalances: false, accounts: [] };
const seen = { kind: 'payments', tip: 7, addresses: [], seen: [] };

describe('A run', () => {
  it('gives the check what the shell keeps, and the shell each account as it is read', async () => {
    const shown = { 'w1:evrmore-mainnet': { txids: ['abc'] } };
    const bridge = shell({ watch, state: { 'w1:evrmore-mainnet': seen }, shown });
    const check = vi.fn<Check>(async (_watch, _state, report) => {
      await report('w1:evrmore-mainnet', [{ id: 'a', walletId: 'w1', title: 't', text: 'x' }], { ...seen, kind: 'payments', tip: 8 });
    });
    await run(bridge, check);
    expect(check.mock.calls[0].slice(0, 2)).toEqual([watch, { 'w1:evrmore-mainnet': seen }]);
    expect(check.mock.calls[0][3]).toEqual({ shown });
    expect(bridge.report.mock.calls).toEqual([
      ['w1:evrmore-mainnet', '[{"id":"a","walletId":"w1","title":"t","text":"x"}]', JSON.stringify({ ...seen, tip: 8 })],
    ]);
    expect(bridge.done).toHaveBeenCalledTimes(1);
  });

  it('gives the shell an account that could not be read as tried, not as read', async () => {
    const bridge = shell({ watch, state: {} });
    await run(bridge, async (_watch, _state, report) => report('k', [], seen as never, true));
    expect(bridge.tried.mock.calls).toEqual([['k', JSON.stringify(seen)]]);
    expect(bridge.report).not.toHaveBeenCalled();
  });

  it('tells the check that an account the shell did not keep is not done', async () => {
    const bridge = shell({ watch, state: {} }, false);
    await expect(run(bridge, async (_watch, _state, report) => report('k', [], seen as never))).rejects.toThrow('not kept');
  });

  // The module graph of the real check, loaded where there is no Capacitor and no storage.
  it("is what the page's script does with the real check", async () => {
    const bridge = shell({ watch, state: {}, shown: {} });
    vi.stubGlobal('window', { AlertsBridge: bridge, fetch });
    await import('./index');
    await vi.waitFor(() => expect(bridge.done).toHaveBeenCalledTimes(1));
    expect(bridge.input).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('says it is done however the check ends', async () => {
    const bridge = shell({ watch, state: {}, shown: {} });
    await expect(run(bridge, async () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect(bridge.done).toHaveBeenCalledTimes(1);
  });
});

describe('A request the phone makes', () => {
  const request = (url: string) => ({ url, method: 'GET', headers: {}, timeoutMs: 1 });

  it('is answered by its number, in whatever order the answers come', async () => {
    const bridge = shell({});
    const page: Pick<Window, '__alertsHttp'> = {};
    const http = bridgeHttp(bridge, page);
    const first = http(request('https://one.example/'));
    const second = http(request('https://two.example/'));
    const [a, b] = bridge.http.mock.calls.map(([id]) => id);
    expect(JSON.parse(bridge.http.mock.calls[0][1])).toEqual(request('https://one.example/'));
    page.__alertsHttp!(b, '{"status":404,"headers":{},"body":"bm8="}');
    page.__alertsHttp!(a, '{"status":200,"headers":{"a":"b"},"body":"eWVz"}');
    expect(await first).toEqual({ status: 200, headers: { a: 'b' }, body: 'eWVz' });
    expect(await second).toEqual({ status: 404, headers: {}, body: 'bm8=' });
  });

  it('fails as a fetch does where there was no answer', async () => {
    const bridge = shell({});
    const page: Pick<Window, '__alertsHttp'> = {};
    const asked = bridgeHttp(bridge, page)(request('https://one.example/'));
    page.__alertsHttp!(bridge.http.mock.calls[0][0], '{"error":"no route"}');
    await expect(asked).rejects.toThrow(TypeError);
  });
});
