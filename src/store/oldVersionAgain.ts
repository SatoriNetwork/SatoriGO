// "Bring in the old version's wallets again": while `asked`, App shows the move's screen (LiveMagicImport)
// in the wallet's place, as at the first open. `pastPassword`: asked on the locked screen, by one who forgot
// the app password.

import { create } from 'zustand';
import { liveService, useLiveStore } from './liveStore';

export const useOldVersionAgain = create(() => ({ asked: false, pastPassword: false }));

export function askOldVersionAgain({ pastPassword = false } = {}): void {
  // The move makes other wallets the active one, so the one on screen is left first, as at a switch: its
  // Monero worker closed, the service locked, nothing of it in the store. All within the press, the close
  // not waited for, as in lock(): a press that waited could be made again, and end in the middle of the move.
  void useLiveStore.getState().closeMoneroHost();
  liveService().lock();
  useLiveStore.getState().leaveWallet();
  useOldVersionAgain.setState({ asked: true, pastPassword });
}

/** Back to the wallet, which starts as at a launch: its init() reads everything again, and the press left
 *  nothing of a wallet in the store. */
export function leaveOldVersionAgain(): void {
  useOldVersionAgain.setState({ asked: false, pastPassword: false });
}
