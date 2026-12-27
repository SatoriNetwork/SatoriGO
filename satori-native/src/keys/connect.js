// The one wallet of this section is the phone's own, and the section has no signer for it: none of the site's finding,
// asking or signing through wallet apps is here. Only what the chain module signs with, for a wallet it is given.
//   const wallet = connectedWallet({ address, name, provider })  // what the chain module signs with (chain/index.js)
import { getAddress } from 'viem';

/** The rdns of the Satori phone app's wallet. */
export const SATORI_GO = 'io.satorinet.go';
/** The requests that need the person's account: the wallet app is asked for its accounts first. */
const SIGNING = new Set(['eth_sendTransaction', 'eth_signTypedData_v4', 'personal_sign', 'eth_sign']);

/**
 * What the chain module signs with (chain/index.js toAccount: a JSON-RPC account over `provider`). Its provider asks
 * the wallet app for its accounts before each signature, so a wallet on another account is said plainly, not sent.
 */
export function connectedWallet({ address, name, provider }) {
  const guarded = {
    async request(args) {
      if (SIGNING.has(args?.method)) {
        const accounts = (await provider.request({ method: 'eth_requestAccounts' })) ?? [];
        if (!accounts.some((a) => a?.toLowerCase() === address.toLowerCase())) {
          throw new Error(`${name} is on another account: choose ${address} in it, then try again.`);
        }
      }
      return provider.request(args);
    },
  };
  return { evmAddress: getAddress(address), name, provider: guarded, connected: true, locked: false, lock() {} };
}
