/**
 * @vitest-environment jsdom
 *
 * Which phone gives a worker a way out by its own HTTP (native.ts's nativeWorkerHttp): Android,
 * whose web view the gateway refuses. The iPhone app's worker keeps the requests it makes itself.
 */

import { describe, expect, it, vi } from 'vitest';

let platform = 'android';
const request = vi.fn(async () => ({ status: 200, headers: {}, body: '' }));

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => platform },
  CapacitorHttp: {},
  registerPlugin: (name: string) => (name === 'PhoneHttp' ? { request, cancel: async () => undefined } : {}),
}));
vi.mock('@capacitor/preferences', () => ({ Preferences: {} }));
vi.mock('@capacitor/haptics', () => ({ Haptics: {}, ImpactStyle: {}, NotificationType: {} }));

/** native.ts reads which phone it is on once, as it loads. */
async function phone(name: 'android' | 'ios') {
  platform = name;
  vi.resetModules();
  return (await import('./native')).nativeWorkerHttp;
}

describe("A worker's requests in the app", () => {
  it('have no way out by the phone on an iPhone: the worker makes them itself, as it always did', async () => {
    expect(await phone('ios')).toBeNull();
  });

  it("go out by the phone's own HTTP on Android, the node's address and no other", async () => {
    const serve = await phone('android');
    const { port1: page, port2: worker } = new MessageChannel();
    const stop = serve!(page, 'https://network.satorigo.app/xmr/main');
    const got: unknown[] = [];
    worker.onmessage = (e) => got.push(e.data);
    const asks = (id: number, url: string) => ({ id, url, method: 'POST', headers: {}, timeoutMs: 180_000 });
    worker.postMessage(asks(1, 'https://network.satorigo.app/xmr/main/json_rpc'));
    worker.postMessage(asks(2, 'https://network.satorigo.app/evm/base'));
    await vi.waitFor(() => expect(got).toHaveLength(2));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]).toMatchObject([{ url: 'https://network.satorigo.app/xmr/main/json_rpc', id: expect.any(String) }]);
    expect(got).toContainEqual({ id: 2, error: true });
    expect(got).toContainEqual(expect.objectContaining({ id: 1, status: 200 }));
    stop();
    worker.close();
  });
});
