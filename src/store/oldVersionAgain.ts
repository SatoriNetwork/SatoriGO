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

/** Off the screen, by whatever way: back to the wallet as at a launch. Nothing it had unlocked outlives it (the
 *  store's own lock takes the app password's key and the phone's pass), and init() reads everything again. */
export function leaveOldVersionAgain(): void {
  useLiveStore.getState().lock();
  // Not a lock screen for the moment before init() has read which one, if any.
  useLiveStore.setState({ phase: 'boot' });
  useOldVersionAgain.setState({ asked: false, pastPassword: false });
}
