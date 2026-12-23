// What losing the app password costs, said before one is set (the offer, and Settings). On a phone that can
// still bring the old version's keys in, not every wallet is lost with it.

import type { WalletSummary } from '../../services/chain/liveWallet';
import { useOldVersionKept } from './useOldVersionKept';
import { backupNoun, restoredFrom } from './walletKindTag';

export function IfPasswordLost({ wallets }: { wallets: WalletSummary[] }) {
  const oldVersionKept = useOldVersionKept({ sure: true });
  return (
    <>
      {oldVersionKept
        ? `If you lose this password, the old version's wallets can be brought in again on this phone. Any other wallet it protects can only be restored from its ${backupNoun(wallets)}.`
        : `If you lose this password, the wallets it protects can only be restored from their ${restoredFrom(wallets)}.`}
    </>
  );
}
