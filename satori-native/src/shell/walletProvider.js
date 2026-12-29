// The section's way to its wallet: an EIP-1193 provider for keys/connect.js's connectedWallet, over the app the section
// stands in (SatoriFrameModule.kt). The keys that move money stay there: each signature is asked of the person on the
// wallet's own Sign screen, one at a time.
import { NativeModules } from 'react-native';
import { BaseError, toHex } from 'viem';
import { MAINNET } from '../chain/mainnet.js';

/** Base, the one chain the wallet signs for here. */
const CHAIN = toHex(MAINNET.chainId);
/** What the wallet is asked: what the logic's signer signs with a wallet (chain/index.js toAccount). */
const ASKED = new Set(['eth_sendTransaction', 'eth_signTypedData_v4', 'personal_sign']);

/** The provider of the account the section is open on. */
export const walletProvider = (address) => ({
  async request({ method, params }) {
    if (method === 'eth_requestAccounts') return [address];
    if (method === 'eth_chainId') return CHAIN;
    // "Method not found": after it viem gives the first error it had, where it tries a second method for a transaction.
    if (!ASKED.has(method)) throw Object.assign(new Error(`Your wallet does not do ${method} here.`), { code: -32601 });
    try {
      return await NativeModules.SatoriFrame.ask(address, method, JSON.stringify(params));
    } catch (err) {
      // 4001 is a no, which the logic says in its own words. viem would put its own over any other code's: with none,
      // and as one of its errors, it is passed on as it is, so the page says what the wallet or the app said.
      if (Number(err.code) === 4001) throw Object.assign(new Error(err.message), { code: 4001 });
      throw new BaseError(err.message);
    }
  },
});
