type Balances = {
  address: string;
  assets: readonly unknown[];
  network: unknown;
  offline: boolean;
  loadingRefresh: boolean;
};

/**
 * Whether no balance of the wallet on screen is known, on its chain: none saved
 * and none answered. An empty list is then no balance, and nothing says 0 of it.
 * (Every read that answers has the coin's row, at 0 too. Saved, it says 0 offline
 * on the next open; Monero's is not saved, and reads "-" until a scan.)
 */
export function isUnread(s: Balances): boolean {
  return !!s.address && s.assets.length === 0 && (s.loadingRefresh || s.offline || !s.network);
}

/** Unread, with an answer still on its way: the screen shows its placeholder. */
export function isFirstLoad(s: Balances): boolean {
  return isUnread(s) && (s.loadingRefresh || !s.offline);
}

/** What stands where an unread amount would: the placeholder's words, or a still
 *  "-" where it could not be read (offline). Null where there is an amount to say. */
export function unreadAmount(s: Balances): 'Loading…' | '-' | null {
  if (!isUnread(s)) return null;
  return isFirstLoad(s) ? 'Loading…' : '-';
}
