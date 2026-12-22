/** The check's page with no screen: what goes over the shell's bridge. */

import { describe, expect, it, vi } from 'vitest';
import type { AlertsBridge } from './bridge';
import { bridgeHttp } from './http';
import { run } from './run';
import { standIn, type Check } from './standIn';

function shell(input: object, kept = true) {
  return {
    input: vi.fn(() => JSON.stringify(input)),
    report: vi.fn((_key: string, _alerts: string, _state: string) => kept),
    http: vi.fn((_id: number, _request: string) => undefined),
    done: vi.fn(),
  } satisfies AlertsBridge;
}

const watch = { accounts: [{ key: 'w1:evrmore', walletId: 'w1' }] };

describe('A run', () => {
  it('gives the check what the shell keeps, and the shell each account as it is read', async () => {
    const bridge = shell({ watch, state: { 'w1:evrmore': { tip: 7 } } });
    const check = vi.fn<Check>(async (_watch, _state, report) => {
      await report('w1:evrmore', [{ id: 'a', walletId: 'w1', title: 't', text: 'x' }], { tip: 8 });
    });
    await run(bridge, check);
    expect(check.mock.calls[0].slice(0, 2)).toEqual([watch, { 'w1:evrmore': { tip: 7 } }]);
    expect(bridge.report.mock.calls).toEqual([
      ['w1:evrmore', '[{"id":"a","walletId":"w1","title":"t","text":"x"}]', '{"tip":8}'],
    ]);
    expect(bridge.done).toHaveBeenCalledTimes(1);
  });

  it('tells the check that an account the shell did not keep is not done', async () => {
    const bridge = shell({ watch, state: {} }, false);
    await expect(run(bridge, standIn)).rejects.toThrow('not kept');
  });

  it('says it is done however the check ends', async () => {
    const bridge = shell({ watch, state: {} });
    await expect(run(bridge, async () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect(bridge.done).toHaveBeenCalledTimes(1);
  });
});

describe('A request the phone makes', () => {
  const request = (url: string) => ({ url, method: 'GET', headers: {}, connectTimeout: 1, readTimeout: 1 });

  it('is answered by its number, in whatever order the answers come', async () => {
    const bridge = shell({});
    const page: Pick<Window, '__alertsHttp'> = {};
    const http = bridgeHttp(bridge, page);
    const first = http(request('https://one.example/'));
    const second = http(request('https://two.example/'));
    const [a, b] = bridge.http.mock.calls.map(([id]) => id);
    expect(JSON.parse(bridge.http.mock.calls[0][1])).toEqual(request('https://one.example/'));
    page.__alertsHttp!(b, '{"status":404,"headers":{},"data":"no"}');
    page.__alertsHttp!(a, '{"status":200,"headers":{"a":"b"},"data":"yes"}');
    expect(await first).toEqual({ status: 200, headers: { a: 'b' }, data: 'yes' });
    expect(await second).toEqual({ status: 404, headers: {}, data: 'no' });
  });

  it('fails as a fetch does where there was no answer', async () => {
    const bridge = shell({});
    const page: Pick<Window, '__alertsHttp'> = {};
    const asked = bridgeHttp(bridge, page)(request('https://one.example/'));
    page.__alertsHttp!(bridge.http.mock.calls[0][0], '{"error":"no route"}');
    await expect(asked).rejects.toThrow(TypeError);
  });
});
