/**
 * @vitest-environment jsdom
 *
 * The Satori section's adapter (native.ts's nativeSatoriSection) and the keys': what goes to the
 * shell's plugins and what comes back from them, on Android alone.
 */

import { describe, expect, it, vi } from 'vitest';

let platform = 'android';
const calls: unknown[] = [];
const listeners = new Map<string, (event: unknown) => void>();
const removed = vi.fn();
let answerCover = () => undefined as void;
const call = (name: string) => async (options?: unknown) => void calls.push(options === undefined ? [name] : [name, options]);

const plugins: Record<string, unknown> = {
  SatoriKeys: {
    list: async () => ({ addresses: ['0xab'] }),
    put: call('put'),
    remove: call('remove'),
    rename: call('rename'),
  },
  SatoriSection: {
    show: call('show'),
    hide: call('hide'),
    cover: (options: unknown) => {
      calls.push(['cover', options]);
      return new Promise<void>((answer) => void (answerCover = answer));
    },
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
  return (await import('./native')).nativeSatoriSection;
};

describe('the Satori section’s adapter', () => {
  it('passes each call to the plugin, and each event back', async () => {
    const section = (await load())!;
    section.show({ top: 24, edge: 34, dark: true });
    section.cover(true);
    section.reload();
    section.hide();
    expect(calls).toEqual([['show', { top: 24, edge: 34, dark: true }], ['cover', { on: true }], ['reload'], ['hide']]);

    const loaded = vi.fn();
    const stop = section.onLoad(loaded);
    const wallet = vi.fn();
    section.onWallet(wallet);
    listeners.get('load')!({ state: 'shown' });
    listeners.get('wallet')!({});
    expect(loaded).toHaveBeenCalledWith('shown');
    expect(wallet).toHaveBeenCalledTimes(1);
    stop();
    await vi.waitFor(() => expect(removed).toHaveBeenCalledWith('load'));
  });

  it('says the view is gone when the plugin does, and not before', async () => {
    const section = (await load())!;
    let said = false;
    void section.cover(true).then(() => (said = true));
    await new Promise((r) => setTimeout(r));
    expect(said).toBe(false);
    answerCover();
    await vi.waitFor(() => expect(said).toBe(true));
  });

  it('is not there on the iPhone', async () => {
    platform = 'ios';
    expect(await load()).toBeNull();
  });

  it('hands the keys plugin what it keeps, on Android alone', async () => {
    platform = 'android';
    vi.resetModules();
    const keys = (await import('./native')).nativeSatoriKeys!;
    calls.length = 0;
    await expect(keys.list()).resolves.toEqual(['0xab']);
    const entry = { address: '0xAb', name: 'a', alias: 'b', nostr: 'c', link: { message: 'm', signature: 's' }, created: 1 };
    await keys.put(entry);
    await keys.rename('0xAb', 'd');
    await keys.remove('0xAb');
    expect(calls).toEqual([
      ['put', entry],
      ['rename', { address: '0xAb', name: 'd' }],
      ['remove', { address: '0xAb' }],
    ]);

    platform = 'ios';
    vi.resetModules();
    expect((await import('./native')).nativeSatoriKeys).toBeNull();
  });
});
