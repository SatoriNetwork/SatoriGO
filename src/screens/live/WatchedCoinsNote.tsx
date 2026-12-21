// Coins this wallet can see and cannot spend, under Home's balance.
//
// Other wallets of the same words may have paid into wrapped segwit (BIP-49,
// '3…') or taproot (BIP-86) addresses of Bitcoin. GO signs neither, so those
// coins are in no balance and no send. Without a word here they would simply
// look gone; this line says they are there and how to get them.
//
// A NOTE, never a balance: if the read fails it shows nothing.

import { useEffect, useState } from 'react';
import { liveService, useLiveStore } from '../../store/liveStore';
import { formatListAmount } from '../../services/chain/amounts';

/** After a failed read: try again after these waits, then stop. */
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000];

/** The sentence itself, kept pure so it can be tested without a wallet. */
export function watchedCoinsText(sats: bigint, ticker: string, scale: number, hide: boolean): string {
  const amount = hide ? '••••' : formatListAmount(sats, scale);
  return (
    `${amount} ${ticker} is on wrapped or Taproot addresses of these words, which this wallet cannot spend. ` +
    'Move it from the wallet that made them to your Receive address here.'
  );
}

export function WatchedCoinsNote({
  address,
  balanceKey,
  ticker,
  scale,
  hide,
}: {
  /** The active wallet's address: a result is only ever shown for the address
   *  it was read for, so a wallet switch can never show the last wallet's. */
  address: string | null;
  /** Changes whenever the native balance does (the coins arrived): re-read. */
  balanceKey: string;
  ticker: string;
  scale: number;
  hide: boolean;
}) {
  // A scan is what finds these addresses, and finding them moves no balance.
  const scanned = useLiveStore((s) => s.addressScan.result);
  const [state, setState] = useState<{ address: string; sats: bigint | null } | null>(null);

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const read = async () => {
      let sats: bigint | null = null;
      try {
        sats = await liveService().getWatchedSats();
      } catch {
        // One failed read must not silence it: right after the window opens the
        // wallet may not be connected yet.
        if (cancelled) return;
        failures += 1;
        if (failures <= RETRY_DELAYS_MS.length) timer = setTimeout(() => void read(), RETRY_DELAYS_MS[failures - 1]);
        return;
      }
      if (!cancelled) setState({ address, sats });
    };
    void read();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [address, balanceKey, scanned]);

  const sats = state && state.address === address ? state.sats : null;
  if (!sats) return null;
  return (
    <div className="text-dim immature-note" data-testid="live-watched-coins">
      {watchedCoinsText(sats, ticker, scale, hide)}
    </div>
  );
}
