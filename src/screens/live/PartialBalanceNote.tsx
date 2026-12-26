// Under Home's balance, where what was read is only a part of the wallet (addressScan.part): a look for
// more addresses ended without an answer for all of them. A tap looks again.

import { useLiveStore } from '../../store/liveStore';

/** `shown`: there is an amount on screen, and the header does not say Syncing already. */
export function PartialBalanceNote({ shown }: { shown: boolean }) {
  const part = useLiveStore((s) => s.addressScan.part);
  const look = useLiveStore((s) => s.scanForUsedAddresses);
  if (!shown || !part) return null;
  // No count of addresses: a look that gave up on the server counts only the ones it asked.
  return (
    <div className="partial-note" data-testid="live-partial-balance">
      <span>This may not be all of it.</span>
      <button
        type="button"
        className="btn btn-sm btn-secondary"
        // Goes on with what is missing: an account removed before does not come back.
        onClick={() => void look({ accounts: true, byItself: true })}
      >
        Look again
      </button>
    </div>
  );
}
