// What must never be in the section's files, for the wallet the script sets up: the account's two Satori secrets, its
// link's signature and the wallet's own key, each in every form a file could hold it.
import { bech32 } from '@scure/base';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
import { derivedKeysOf } from '../../../src/services/satoriPage/derivedKeys.ts';
import { linkMessage } from '../../src/keys/link.js';

const forms = (what, hex) => {
  const bytes = Buffer.from(hexToBytes(hex));
  return [
    [`${what} as hex`, Buffer.from(hex)],
    [`${what} as HEX`, Buffer.from(hex.toUpperCase())],
    [`${what} as bytes`, bytes],
    [`${what} as base64`, Buffer.from(bytes.toString('base64').replace(/=+$/, ''))],
  ];
};

export function walletOf(words) {
  const account = mnemonicToAccount(words); // m/44'/60'/0'/0/0, the wallet's first account on Base
  const privateKey = account.getHdKey().privateKey;
  const { alias, nostr } = derivedKeysOf(privateKey);
  return { account, address: account.address, key: bytesToHex(privateKey), alias, nostr,
    aliasAddress: privateKeyToAccount(`0x${alias}`).address };
}

/**
 * → [[name, bytes]]. The link is signed when Satori is turned on, over that second: every second from `from` to `to`
 * is signed here, as the wallet signs it.
 */
export async function needles(wallet, { from, to }) {
  const out = [...forms("the alias's secret", wallet.alias), ...forms('the Nostr secret', wallet.nostr), ...forms("the wallet's key", wallet.key),
    ['the Nostr secret as nsec', Buffer.from(bech32.encodeFromBytes('nsec', hexToBytes(wallet.nostr)))]];
  for (let issued = from; issued <= to; issued++) {
    const message = linkMessage({ alias: wallet.aliasAddress, wallet: wallet.address, issued });
    const signature = await wallet.account.signMessage({ message });
    out.push(...forms("the link's signature", signature.slice(2)));
  }
  return out;
}
