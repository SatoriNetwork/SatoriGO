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
// The wallet's key, phrase and password never pass through here: the approval
// screen signs. One ask is the app's own, which the extension does not know:
// satori_derivedKeys, the two keys the Satori site works with (derivedKeys.ts).

import {
  EVM_CHAIN_SWITCH_METHODS,
  applyEvmChainSwitch,
  bindEvmOrigin,
  handleEvmDappRequest,
  toEvmProviderError,
  type EvmDappDeps,
  type EvmDappRequestMessage,
  type EvmDappResponse,
  type EvmProviderError,
} from '../../background/evmDapp';
import type { DappHostSession } from '../../screens/dapp/DappApproval';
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

/** The one site whose keys are given: SatoriPageRules.ORIGIN. */
const SATORI_ORIGIN = 'https://app.satorinet.io';

/** The wallet as it is open in the app. */
export interface PageWallet {
  unlocked: boolean;
  service: Pick<DappHostSession['service'], 'getAddress' | 'satoriDerivedKeys'>;
}

const sameAddress = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

/** satori_derivedKeys [address]: for the Satori site, the account it is
 *  connected to, while that account is the open one of an unlocked wallet. A
 *  refusal is never "unknown method": the site would make random keys then. */
async function derivedKeys(
  msg: EvmDappRequestMessage,
  evmDeps: EvmDappDeps,
  wallet: () => PageWallet,
): Promise<EvmDappResponse> {
  const refuse = (message: string) => ({ error: { code: 4100, message } });
  if (msg.origin !== SATORI_ORIGIN) return refuse('Only Satori can ask for its keys.');
  const address = Array.isArray(msg.params) ? msg.params[0] : undefined;
  const connected = await handleEvmDappRequest({ ...msg, method: 'eth_accounts' }, evmDeps);
  if (!sameAddress(address, (connected.result as string[] | undefined)?.[0])) {
    return refuse('That address is not the account connected to this site.');
  }
  // Read after the last await: the wallet as it is now.
  const { unlocked, service } = wallet();
  if (!unlocked) return refuse('Unlock your wallet, then try again.');
  if (!sameAddress(service.getAddress(), address)) {
    return refuse('Open the account connected to Satori in your wallet, then try again.');
  }
  return { result: service.satoriDerivedKeys() };
}

export function createPageBridge(deps: { send(message: PageBridgeMessage): void; wallet(): PageWallet }): PageBridge {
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
        const asked: EvmDappRequestMessage = { type: 'evm-dapp', id, method, params, origin };
        const evmDeps: EvmDappDeps = {
          defer: async (walletId, extra) => {
            if (waiting) return { error: 'approval-already-open' };
            setWaiting({ id, origin, method, params, ...(walletId ? { walletId } : {}), chainKey: extra.chainKey });
            return { deferred: true };
          },
          pushEvent: (event, data) => deps.send({ event, data }),
        };
        const r =
          method === 'satori_derivedKeys'
            ? await derivedKeys(asked, evmDeps, deps.wallet)
            : await handleEvmDappRequest(asked, evmDeps);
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
