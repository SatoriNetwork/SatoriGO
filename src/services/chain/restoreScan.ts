// A wallet out of a backup file owes the look for its coins again. The file says
// the look was had on the phone that saved it (widerScanned), and coins may sit
// on addresses first used since: left so, the new phone shows 0 there.

import { walletFamily, type WalletFamily } from './engine';
import type { WalletEntry } from './liveWallet';

/** The families with a look to run (needsWiderScan). A wallet of another one,
 *  marked, would owe it for ever. */
const SCANNED: readonly WalletFamily[] = ['utxo', 'zcash'];

/** `w` as a restore writes it: one of words owes its next open the look again,
 *  every address of it, so what a look not yet finished had answered is
 *  dropped. A single private key has one address and owes none. */
export function owingScan(w: WalletEntry): WalletEntry {
  if ((w.kind ?? 'seed') !== 'seed' || !SCANNED.includes(walletFamily(w))) return w;
  const entry: WalletEntry = { ...w, widerScanned: false };
  delete entry.widerScanRead;
  return entry;
}
