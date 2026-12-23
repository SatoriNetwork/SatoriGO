// The Satori site's two keys for an account: its alias and its Nostr key. The site asks its
// wallet for them when it connects, so that they come back with the wallet.
//
// The rule is the site's own for a wallet it holds (satori src/keys/derive.js, keysFromWallet),
// so the same private key imported at app.satorinet.io gives the same two: the key's 32 bytes as
// BIP-39 words, their seed (no passphrase), then
//   alias  m/44'/60'/1'/0'/0'
//   Nostr  m/44'/1237'/0'/0/0   (NIP-06)
// One vector, made with the site's code, is in both repos' tests. Changing anything here gives
// people other keys than the ones they have.

import { HDKey } from '@scure/bip32';
import { entropyToMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { bytesToHex } from '@noble/hashes/utils';

export interface SatoriDerivedKeys {
  /** 64 hex, the alias's private key. */
  alias: string;
  /** 64 hex, the Nostr private key. */
  nostr: string;
}

export function derivedKeysOf(privateKey: Uint8Array): SatoriDerivedKeys {
  const seed = mnemonicToSeedSync(entropyToMnemonic(privateKey, wordlist));
  const master = HDKey.fromMasterSeed(seed);
  const at = (path: string) => {
    const node = master.derive(path);
    const hex = bytesToHex(node.privateKey!);
    node.wipePrivateData();
    return hex;
  };
  try {
    return { alias: at("m/44'/60'/1'/0'/0'"), nostr: at("m/44'/1237'/0'/0/0") };
  } finally {
    master.wipePrivateData();
    seed.fill(0);
  }
}
