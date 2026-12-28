/**
 * @vitest-environment jsdom
 *
 * The Satori page's adapter (native.ts's nativeSatoriPage): what goes to the
 * shell's plugin and what comes back from it, on Android alone.
 */

import { describe, expect, it, vi } from 'vitest';

let platform = 'android';
/** The shell's switch, as its plugin answers it. */
let section = true;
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
    removeAll: call('removeAll'),
  },
  SatoriPage: {
    nativeSection: async () => ({ on: section }),
    show: call('show'),
    hide: call('hide'),
    cover: (options: unknown) => {
      calls.push(['cover', options]);
      return new Promise<void>((answer) => void (answerCover = answer));
    },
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
    page.show({ top: 24, bottom: 70, edge: 34, dark: true });
    page.cover(true);
    page.send('{"id":"a"}');
    page.reload();
    page.hide();
    expect(calls).toEqual([['show', { top: 24, bottom: 70, edge: 34, dark: true }], ['cover', { on: true }], ['send', { text: '{"id":"a"}' }], ['reload'], ['hide']]);

    const said = vi.fn();
    const loaded = vi.fn();
    const stop = page.onMessage(said);
    page.onLoad(loaded);
    const wallet = vi.fn();
    page.onWallet(wallet);
    listeners.get('message')!({ text: 't', origin: 'https://app.satorinet.io' });
    listeners.get('load')!({ state: 'shown' });
    listeners.get('wallet')!({});
    expect(said).toHaveBeenCalledWith('t', 'https://app.satorinet.io');
    expect(loaded).toHaveBeenCalledWith('shown');
    expect(wallet).toHaveBeenCalledTimes(1);
    stop();
    await vi.waitFor(() => expect(removed).toHaveBeenCalledWith('message'));
  });

  it('says the view is gone when the plugin does, and not before', async () => {
    const page = (await load())!;
    let said = false;
    void page.cover(true).then(() => (said = true));
    await new Promise((r) => setTimeout(r));
    expect(said).toBe(false);
    answerCover();
    await vi.waitFor(() => expect(said).toBe(true));
  });

  it('is not there on the iPhone', async () => {
    platform = 'ios';
    expect(await load()).toBeNull();
  });

  it('asks the shell for its switch and hands the keys plugin what it keeps, on Android alone', async () => {
    platform = 'android';
    vi.resetModules();
    const keys = (await import('./native')).nativeSatoriKeys!;
    calls.length = 0;
    await expect(keys.on()).resolves.toBe(true);
    section = false;
    await expect(keys.on()).resolves.toBe(false);
    await expect(keys.list()).resolves.toEqual(['0xab']);
    const entry = { address: '0xAb', name: 'a', alias: 'b', nostr: 'c', link: { message: 'm', signature: 's' }, created: 1 };
    await keys.put(entry);
    await keys.rename('0xAb', 'd');
    await keys.remove('0xAb');
    await keys.removeAll();
    expect(calls).toEqual([
      ['put', entry],
      ['rename', { address: '0xAb', name: 'd' }],
      ['remove', { address: '0xAb' }],
      ['removeAll'],
    ]);

    platform = 'ios';
    vi.resetModules();
    expect((await import('./native')).nativeSatoriKeys).toBeNull();
  });
});
