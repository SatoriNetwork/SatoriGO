// The site's build takes its settings from import.meta.env, which Hermes cannot read (a parse error). In the app they are
// app.satorinet.io's own build (the site's deploy/build.env): Base mainnet and its Satori Service, relay and RPC. In Node
// (the tests) none is set, as in the site's tests.
const APP = Object.freeze({
  VITE_CHAIN_ID: '8453',
  VITE_CENTRAL_URL: 'https://network.satorinet.io',
  VITE_NOSTR_RELAYS: 'wss://nostr.satorinet.io',
  VITE_BASE_RPC: 'https://mainnet.base.org',
});

export const env = globalThis.navigator?.product === 'ReactNative' ? APP : {};
