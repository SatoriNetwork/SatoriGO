// An account that leaves the wallet takes its Satori keys off the phone (turnOn.ts puts them there), unless another
// wallet in the app is the same account. As the saved passwords are (forgetLeftPasswords), against the whole list.
// Those that stay take the wallet's name for the account, which the Satori section shows.

import { nativeSatoriKeys } from '#platform-native';

/** Removes the keys of every account that no wallet of `wallets`, the whole list, is, and names the rest as their
 *  first wallet there is named. A list with no wallet is also what a record that answered nothing gives, so it removes
 *  none, unless `emptied`: a removal takes the last wallet.
 *  Never throws. */
export async function forgetLeftSatoriKeys(
  wallets: readonly { family?: string; address: string; name: string }[],
  emptied = false,
): Promise<void> {
  if (!nativeSatoriKeys || (wallets.length === 0 && !emptied)) return;
  try {
    for (const address of await nativeSatoriKeys.list()) {
      const wallet = wallets.find((w) => w.family === 'evm' && w.address.toLowerCase() === address);
      // A name the phone cannot save holds no removal back.
      if (wallet) await nativeSatoriKeys.rename(address, wallet.name).catch(() => undefined);
      else await nativeSatoriKeys.remove(address);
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
