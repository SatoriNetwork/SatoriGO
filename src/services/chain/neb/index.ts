// The NEB engine (docs/design/neb-engine.md). Pure TypeScript, no build flag:
// a static import wherever it is needed, like the Zcash and Substrate engines.
// This barrel is what the store and the screens import; nothing outside
// src/services/chain/neb/ reaches into a single module of it, except
// liveWallet.ts, which takes the key layer and the send-log deleter directly.

export * from './keys';
export * from './address';
export * from './tx';
export * from './fees';
export * from './builder';
export * from './rpc';
export * from './reader';
export * from './sendLog';
// fees.ts and rpc.ts each state the 100,000-byte limit (the builder's and the
// client's own guard). An explicit export settles which one the barrel carries.
export { NEB_MAX_TX_BYTES } from './fees';
