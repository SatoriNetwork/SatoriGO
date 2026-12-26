// Under Home's balance, where what was read is only a part of the wallet (addressScan.part): a look for
// more addresses ended without an answer for all of them. A tap looks again.

import { activeFamily, useLiveStore } from '../../store/liveStore';

/** `shown`: there is an amount on screen, and the header does not say Syncing already. */
export function PartialBalanceNote({ shown }: { shown: boolean }) {
  const scan = useLiveStore((s) => s.addressScan);
  const look = useLiveStore((s) => s.scanForUsedAddresses);
  if (!shown || !scan.part) return null;
  // Zcash's look says only that a read failed, not how many addresses it left.
  const missed = activeFamily() === 'zcash' ? 0 : (scan.result?.failedReads ?? 0);
  return (
    <div className="partial-note" data-testid="live-partial-balance">
      <span>
        This may not be all of it.
        {missed > 0 && ` ${missed} ${missed === 1 ? 'address' : 'addresses'} could not be checked.`}
      </span>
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
