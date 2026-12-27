// An account that leaves the wallet takes its Satori keys off the phone (../satoriPage/turnOn.ts puts them there), unless another
// wallet in the app is the same account. As the saved passwords are (forgetLeftPasswords), against the whole list.

import { nativeSatoriKeys } from '#platform-native';

/** Removes the keys of every account that no wallet of `wallets`, the whole list, is. A list with no wallet is also
 *  what a record that answered nothing gives, so it removes none, unless `emptied`: a removal took the last wallet.
 *  Never throws. */
export async function forgetLeftSatoriKeys(
  wallets: readonly { family?: string; address: string }[],
  emptied = false,
): Promise<void> {
  if (!nativeSatoriKeys || (wallets.length === 0 && !emptied)) return;
  try {
    const here = new Set(wallets.filter((w) => w.family === 'evm').map((w) => w.address.toLowerCase()));
    for (const address of await nativeSatoriKeys.list()) {
      if (!here.has(address)) await nativeSatoriKeys.remove(address);
    }
  } catch {
    // They stay until the next time the list is read.
  }
}

/** Removes every account's Satori keys: the app's reset. Never throws. */
export async function forgetSatoriKeys(): Promise<void> {
  try {
    await nativeSatoriKeys?.removeAll();
  } catch {
    // Nothing more to do: the next read of a list with a wallet in it takes what is left.
  }
}
