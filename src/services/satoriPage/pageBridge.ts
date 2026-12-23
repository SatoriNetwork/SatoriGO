// The Satori page's requests, answered in the app.
//
// The app shows the Satori site in a web view of its own, with the wallet
// connected to it the way the extension connects to any site: the site talks
// to window.ethereum (public/inpage-evm.js), and what it asks arrives here.
// What the worker decides in the extension (background/evmDapp.ts) decides
// here too, unchanged. This file is only what stands around it there
// (background/index.ts): the request that waits for the person, and what their
// answer does. Its rules are the worker's:
//   - one request waits at a time; another that needs the person is refused;
//   - it waits in memory, and is gone with the app;
//   - a connection is bound to the account the person picked (bindEvmOrigin);
//   - a change of network moves the page to the chain it asked for WHEN it
//     asked, never to one named with the answer.
// No key, phrase or password passes through here: the approval screen signs.

import {
  EVM_CHAIN_SWITCH_METHODS,
  applyEvmChainSwitch,
  bindEvmOrigin,
  handleEvmDappRequest,
  toEvmProviderError,
  type EvmProviderError,
} from '../../background/evmDapp';
import type { PendingEvmRequest } from '../../screens/dapp/DappApprovalEvm';

/** What goes back to the page: the answer to a request of its, or an event. */
export type PageBridgeMessage =
  | { id: string; result?: unknown; error?: EvmProviderError }
  | { event: 'chainChanged' | 'accountsChanged'; data: unknown };

/** The approval screen's outcome (DappApprovalEvm's settle). */
export interface PageBridgeOutcome {
  result?: unknown;
  error?: unknown;
  approveOrigin?: string;
  walletId?: string;
}

export interface PageBridge {
  /** A message from the page. `origin` is the web view's own word on where it
   *  came from, never the message's. */
  request(message: unknown, origin: string): Promise<void>;
  /** The request that waits for the person, if one does. */
  pending(): PendingEvmRequest | null;
  /** Told whenever pending() changes. Returns the way to stop. */
  subscribe(listener: () => void): () => void;
  /** The person's answer to the waiting request `id`. Taken once. */
  settle(id: string, outcome: PageBridgeOutcome): Promise<void>;
}

export function createPageBridge(deps: { send(message: PageBridgeMessage): void }): PageBridge {
  let waiting: PendingEvmRequest | null = null;
  const listeners = new Set<() => void>();
  const setWaiting = (next: PendingEvmRequest | null) => {
    waiting = next;
    for (const fn of [...listeners]) fn();
  };
  const answer = (id: string, result: unknown, error: EvmProviderError | undefined) =>
    deps.send(error ? { id, error } : { id, result });

  return {
    async request(message, origin) {
      const m = message as { id?: unknown; method?: unknown; params?: unknown } | null;
      if (!m || typeof m.id !== 'string' || typeof m.method !== 'string') return;
      const { id, method, params } = m as { id: string; method: string; params?: unknown };
      try {
        const r = await handleEvmDappRequest(
          { type: 'evm-dapp', id, method, params, origin },
          {
            defer: async (walletId, extra) => {
              if (waiting) return { error: 'approval-already-open' };
              setWaiting({ id, origin, method, params, ...(walletId ? { walletId } : {}), chainKey: extra.chainKey });
              return { deferred: true };
            },
            pushEvent: (event, data) => deps.send({ event, data }),
          },
        );
        if (!r.deferred) answer(id, r.result, r.error);
      } catch (e) {
        answer(id, undefined, { code: -32603, message: e instanceof Error ? e.message : String(e) });
      }
    },

    pending: () => waiting,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async settle(id, outcome) {
      const asked = waiting;
      if (!asked || asked.id !== id) return;
      setWaiting(null);
      if (EVM_CHAIN_SWITCH_METHODS.includes(asked.method)) {
        if (outcome.error) answer(id, undefined, toEvmProviderError(outcome.error));
        else if (await applyEvmChainSwitch(asked.origin, asked.chainKey)) answer(id, null, undefined);
        else answer(id, undefined, toEvmProviderError('This site is no longer connected.'));
        return;
      }
      if (!outcome.error && outcome.approveOrigin === asked.origin) {
        await bindEvmOrigin(asked.origin, outcome.walletId, asked.chainKey);
      }
      answer(id, outcome.result, toEvmProviderError(outcome.error));
    },
  };
}
