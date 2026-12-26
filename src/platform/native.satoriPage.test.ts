/**
 * @vitest-environment jsdom
 *
 * The Satori page's adapter (native.ts's nativeSatoriPage): what goes to the
 * shell's plugin and what comes back from it, on Android alone.
 */

import { describe, expect, it, vi } from 'vitest';

let platform = 'android';
const calls: unknown[] = [];
const listeners = new Map<string, (event: unknown) => void>();
const removed = vi.fn();
const call = (name: string) => async (options?: unknown) => void calls.push(options === undefined ? [name] : [name, options]);

const plugins: Record<string, unknown> = {
  SatoriPage: {
    show: call('show'),
    hide: call('hide'),
    cover: call('cover'),
    send: call('send'),
    reload: call('reload'),
    addListener: async (name: string, fn: (event: unknown) => void) => {
      listeners.set(name, fn);
      return { remove: async () => removed(name) };
    },
  },
};

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => platform },
  CapacitorHttp: {},
  registerPlugin: (name: string) => plugins[name] ?? {},
}));

const load = async () => {
  vi.resetModules();
  return (await import('./native')).nativeSatoriPage;
};

describe('the Satori page’s adapter', () => {
  it('passes each call to the plugin, and each event back', async () => {
    const page = (await load())!;
    page.show({ top: 24, bottom: 70, dark: true });
    page.cover(true);
    page.send('{"id":"a"}');
    page.reload();
    page.hide();
    expect(calls).toEqual([['show', { top: 24, bottom: 70, dark: true }], ['cover', { on: true }], ['send', { text: '{"id":"a"}' }], ['reload'], ['hide']]);

    const said = vi.fn();
    const loaded = vi.fn();
    const stop = page.onMessage(said);
    page.onLoad(loaded);
    const wallet = vi.fn();
    page.onWallet(wallet);
    listeners.get('message')!({ text: 't', origin: 'https://app.satorinet.io' });
    listeners.get('load')!({ state: 'shown', bar: true });
    listeners.get('wallet')!({});
    expect(said).toHaveBeenCalledWith('t', 'https://app.satorinet.io');
    expect(loaded).toHaveBeenCalledWith('shown', true);
    expect(wallet).toHaveBeenCalledTimes(1);
    stop();
    await vi.waitFor(() => expect(removed).toHaveBeenCalledWith('message'));
  });

  it('is not there on the iPhone', async () => {
    platform = 'ios';
    expect(await load()).toBeNull();
  });
});
