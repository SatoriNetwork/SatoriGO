import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

test('in Node nothing is set, so the copied tests see what the site\'s tests see: Base Sepolia', async () => {
  const { env } = await import('./env.js');
  const { DEFAULTS } = await import('../chain/config.js');
  expect(env).toEqual({});
  expect(DEFAULTS.chainId).toBe(84532);
});

test('in the app it is app.satorinet.io\'s build: Base mainnet, its Satori Service, its relay, its RPC', async () => {
  vi.stubGlobal('navigator', { product: 'ReactNative' });
  vi.resetModules();
  const { env } = await import('./env.js');
  const { DEFAULTS } = await import('../chain/config.js');
  const { defaultsFrom, BUILD_DEFAULTS } = await import('../config.js');
  expect(DEFAULTS.chainId).toBe(8453);
  expect(defaultsFrom(env, BUILD_DEFAULTS)).toMatchObject({
    central: 'https://network.satorinet.io', relays: ['wss://nostr.satorinet.io'], centralWrite: true, rpc: 'https://mainnet.base.org',
  });
});
