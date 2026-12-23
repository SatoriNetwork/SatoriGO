// "Bring in the old version's wallets again": while `asked`, App shows the move's screen (LiveMagicImport)
// in the wallet's place, as at the first open.

import { create } from 'zustand';
import { useLiveStore } from './liveStore';

export const useOldVersionAgain = create<{ asked: boolean }>(() => ({ asked: false }));

export async function askOldVersionAgain(): Promise<void> {
  // The move makes other wallets the active one: a Monero wallet's worker is closed first, as at a switch.
  await useLiveStore.getState().closeMoneroHost();
  useOldVersionAgain.setState({ asked: true });
}

/** Back to the wallet, which starts as at a launch: what the store held was of the wallets before the move. */
export function leaveOldVersionAgain(): void {
  useLiveStore.setState(useLiveStore.getInitialState(), true);
  useOldVersionAgain.setState({ asked: false });
}
