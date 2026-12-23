import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Same alias as vite.config.ts; tests get the real engine and mock what they must.
  resolve: {
    alias: [
      { find: /^#worker-evm$/, replacement: new URL('./src/background/workerEvm.ts', import.meta.url).pathname },
      // Tests are never a native app: the stub, as in every extension build.
      { find: /^#platform-native$/, replacement: new URL('./src/platform/native.off.ts', import.meta.url).pathname },
      { find: /^#derived-keys$/, replacement: new URL('./src/services/satoriPage/derivedKeys.ts', import.meta.url).pathname },
    ],
  },
  // Mirror vite.config.ts: the EVM build flag defaults to OFF in tests too, so a
  // test that reaches the flag sees exactly what a shipped package sees. The
  // EVM modules' own tests import them directly and are unaffected.
  define: {
    __EVM_ENABLED__: JSON.stringify(process.env.EVM_ENABLED === '1'),
    // Same rule for the Monero flag: OFF unless MONERO_ENABLED=1, so a test
    // that reaches loadMoneroModules() sees a wallet without the engine. The
    // monero/ modules' own tests import them directly and are unaffected.
    __MONERO_ENABLED__: JSON.stringify(process.env.MONERO_ENABLED === '1'),
    // Never a native app build in tests: what runs only in the iOS shell is
    // tested through src/platform's own seams, not through this flag.
    __NATIVE__: 'false',
    // The platform layer's own tests say which phone by what they mock.
    __IOS__: 'false',
    __APP_VERSION__: JSON.stringify('0.0.0-test'),
    // No provider key in tests: the registry's public endpoints are what the
    // fakes answer for; live checks that need a key read it from the env.
    __ALCHEMY_API_KEY__: JSON.stringify(process.env.ALCHEMY_API_KEY ?? ''),
    // No gateway in tests either: the URL builders take the gateway as an
    // explicit argument where the gateway shape is what is under test.
    __EVM_GATEWAY_URL__: JSON.stringify(process.env.EVM_GATEWAY_URL ?? ''),
    __EVM_CLIENT_TOKEN__: JSON.stringify(process.env.EVM_CLIENT_TOKEN ?? ''),
  },
  test: {
    environment: 'node',
    setupFiles: ['src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    // Real scrypt (N=2^17, ~128 MB) runs in vault/liveWallet tests; under full
    // parallel load the default 5 s per-test timeout flakes. Do NOT lower N.
    testTimeout: 30_000,
    // A hook (a wallet made before each test) has 10 s unless told otherwise: the same machine, the same load.
    hookTimeout: 30_000,
  },
});
