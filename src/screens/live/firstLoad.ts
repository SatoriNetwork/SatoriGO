/**
 * Whether nothing has been read yet of the wallet on screen, on its chain. Until
 * something has, an empty list is no balance: a screen shows its placeholder,
 * never 0.
 *
 * True for an open wallet with no saved row on screen and no answer since it or
 * its chain was opened, or with none on screen while a refresh asked for by hand
 * is on its way. A read that answered ends it, and so does one that could not
 * (offline).
 */
export function isFirstLoad(s: {
  address: string;
  assets: readonly unknown[];
  network: unknown;
  offline: boolean;
  loadingRefresh: boolean;
}): boolean {
  return !!s.address && s.assets.length === 0 && (s.loadingRefresh || (!s.network && !s.offline));
}
