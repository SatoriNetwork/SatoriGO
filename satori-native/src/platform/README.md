# What the logic needs from the phone in place of a browser

The copied logic is the website's. Where it leans on something a browser has, this folder stands behind it.

- `env.js`: the settings the site's build takes from `import.meta.env`. In the app they are app.satorinet.io's.
- `globals.js`, `globals.native.js`: what is installed before the logic loads. Each entry of the app imports `./platform/globals` first, without the extension, so React Native takes the `.native` file. Today: a standard `URL`, and a `scheduler.yield` that waits on no timer.
- `store.js`: `localStorage`, and the entries the site keeps in IndexedDB (the wallet list, the daily run's state), over `db/device.js`. `globals.native.js` imports it, so it is there before anything reads it.
- `handoff.js`: what `neuron/base.js` asks of the site's service worker. There is none, so a batch is sent at once.

## What Hermes lacks (React Native 0.88.2)

From Hermes's and React Native's source and docs at those versions.

| lacks | does the logic use it | stand-in |
|---|---|---|
| `crypto` (getRandomValues, subtle) | yes | `react-native-get-random-values`, the entry's first import (`index.js`): `@noble` reads `globalThis.crypto` once, as it loads; `@noble/ciphers` for AES |
| `import.meta` (a parse error) | `chain/config.js` | `env.js` |
| a whole `URL` and `URLSearchParams` | `util.js`, invite links, relay and RPC addresses | `react-native-url-polyfill` |
| `scheduler`, `MessageChannel` | `util.js` `turn()` | `globals.native.js`: `scheduler.yield` on the engine's own scheduler, as React Native runs no timer while its app is away |
| `navigator.locks` | `neuron/index.js` | one neuron per JavaScript runtime |
| `structuredClone`, `toSorted` | not used | |
| `RTCPeerConnection` | `neuron/direct.js`, which does without | none: everything comes over the relays |

Present, so nothing to do: `TextEncoder`, `TextDecoder` with `fatal`, `BigInt`, `at`, `findLast`, `toReversed`, `replaceAll`, `atob`, `btoa`, `fetch`, `WebSocket`, `AbortController`, `AbortSignal.timeout`, `performance.now`, `queueMicrotask`.

Node and Hermes are different engines: a global not in these lists is checked before it is used.

The tests run in Node. `scripts/hermes-smoke/run.sh` (from `satori-native/`, with a phone or emulator on adb) is what tries
the copied logic in Hermes itself: it loads every module there and runs one recorded day of one wallet, with no network,
and answers PASS or FAIL in one line with the day's milliseconds. Run it after a change that brings a new global or package.
