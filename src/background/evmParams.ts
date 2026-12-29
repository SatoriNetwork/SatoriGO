// What a request to sign or send must be before the person is asked about it, for the account and the chain it is
// asked on: the extension's sites (evmDapp.ts) and the app's Satori section (services/satoriKeys/sectionAsk.ts),
// which asks more of its own. Errors follow EIP-1193 and JSON-RPC.

import type { EvmProviderError } from './evmDapp';

export const isAddress = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v);
const isHex = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-fA-F]*$/.test(v);
/** Calldata: whole bytes only (an odd nibble count is not a byte string). */
export const isHexData = (v: unknown): v is string => typeof v === 'string' && /^0x([0-9a-fA-F]{2})*$/.test(v);
export const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The refusal of `method` with `params`, asked of `account` on `chain`; null where it may be put to the person. */
export function evmParamsRefusal(
  method: 'personal_sign' | 'eth_signTypedData_v4' | 'eth_sendTransaction',
  params: unknown,
  account: string,
  chain: { chainId: number; displayName: string },
  evm: Pick<typeof import('../services/chain/evm'), 'parseTypedData' | 'typedDataDigest' | 'typedDataChainId'>,
): EvmProviderError | null {
  const no = (code: number, message: string): EvmProviderError => ({ code, message });
  switch (method) {
    case 'personal_sign': {
      const p = Array.isArray(params) ? params : [];
      // Some older sites send [address, message]; accept either order.
      const [message, address] = isAddress(p[0]) && !isAddress(p[1]) ? [p[1], p[0]] : [p[0], p[1]];
      if (typeof message !== 'string') return no(-32602, 'Expected [message, address].');
      if (address !== undefined && (!isAddress(address) || !sameAddress(address, account))) {
        return no(4100, 'That address is not the account connected to this site.');
      }
      return null;
    }

    case 'eth_signTypedData_v4': {
      const p = Array.isArray(params) ? params : [];
      if (!isAddress(p[0]) || !sameAddress(p[0], account)) {
        return no(4100, 'That address is not the account connected to this site.');
      }
      // Refuse here, before any window opens, what cannot be signed exactly.
      try {
        const typed = evm.parseTypedData(p[1]);
        evm.typedDataDigest(typed);
        const domainChain = evm.typedDataChainId(typed);
        if (domainChain !== null && domainChain !== chain.chainId) {
          return no(-32602, `The typed data is for chain ${domainChain}, but this site is on ${chain.displayName} (${chain.chainId}).`);
        }
      } catch (e) {
        return no(-32602, e instanceof Error ? e.message : String(e));
      }
      return null;
    }

    case 'eth_sendTransaction': {
      const tx = Array.isArray(params) && params[0] && typeof params[0] === 'object' ? (params[0] as Record<string, unknown>) : null;
      if (!tx) return no(-32602, 'Expected [{ to, value?, data? }].');
      if (tx.from !== undefined && (!isAddress(tx.from) || !sameAddress(tx.from, account))) {
        return no(4100, 'That address is not the account connected to this site.');
      }
      if (!isAddress(tx.to)) return no(-32602, 'A transaction needs a "to" address. Contract deployment is not supported.');
      if (tx.value !== undefined && !isHex(tx.value)) return no(-32602, '"value" must be 0x hex wei.');
      const data = tx.data ?? tx.input;
      if (data !== undefined && !isHexData(data)) return no(-32602, '"data" must be 0x hex bytes.');
      if (tx.chainId !== undefined) {
        const id = typeof tx.chainId === 'string' ? Number.parseInt(tx.chainId, 16) : Number(tx.chainId);
        if (id !== chain.chainId) return no(-32602, `The transaction is for chain ${id}, but this site is on ${chain.displayName}.`);
      }
      return null;
    }
  }
}
