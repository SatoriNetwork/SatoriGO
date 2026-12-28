// The section's way to its wallet: an EIP-1193 provider for keys/connect.js's connectedWallet, over the app the section
// stands in (SatoriFrameModule.kt). The keys that move money stay there: each signature is asked of the person on the
// wallet's own Sign screen, one at a time.
import { NativeModules } from 'react-native';

/** Base, the one chain the wallet signs for here. */
const CHAIN = '0x2105';
/** What the wallet is asked: what the logic's signer signs with a wallet (chain/index.js toAccount). */
const ASKED = new Set(['eth_sendTransaction', 'eth_signTypedData_v4', 'personal_sign']);

const refusal = (message, code) => Object.assign(new Error(message), { code });

/** The provider of the account the section is open on. */
export const walletProvider = (address) => ({
  async request({ method, params }) {
    if (method === 'eth_requestAccounts') return [address];
    if (method === 'eth_chainId') return CHAIN;
    // "Method not found": after it viem gives the first error it had, where it tries a second method for a transaction.
    if (!ASKED.has(method)) throw refusal(`Your wallet does not do ${method} here.`, -32601);
    try {
      return await NativeModules.SatoriFrame.ask(address, method, JSON.stringify(params));
    } catch (err) {
      throw refusal(err.message, Number(err.code)); // the code is a number to viem and the logic: 4001 is a no
    }
  },
});
