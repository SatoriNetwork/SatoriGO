// Which wallets of a backup file and of this phone are the same. A phrase or key typed in by hand
// has a new id, so the id alone cannot say: the address does. Only the addresses the entries state
// are compared, as nothing of the file is decrypted yet.

import { walletFamily } from './engine';
import type { WalletEntry } from './liveWallet';
import { owingScan } from './restoreScan';
import { secretMark } from './siblings';

const kindOf = (w: WalletEntry) => w.kind ?? 'seed';

/** The entry's key on its own chain. null where it keeps no address: its id alone says which it is. */
const onChain = (w: WalletEntry) =>
  w.address ? `${walletFamily(w)} ${w.network} ${kindOf(w)} ${w.address}` : null;

/** The words or single key of the entry, the same on every chain whose address can tell. */
const onAnyChain = (w: WalletEntry) => secretMark({ ...w, kind: kindOf(w), address: w.address ?? '' });

/** The entries of `from` that `list` has neither by id nor by any of `marks`. */
function without(from: WalletEntry[], list: WalletEntry[], marks: ((w: WalletEntry) => string | null)[]) {
  const ids = new Set(list.map((w) => w.id));
  const found = marks.map((mark) => [mark, new Set<string | null>(list.map(mark).filter((m) => m !== null))] as const);
  return from.filter((w) => !ids.has(w.id) && !found.some(([mark, have]) => have.has(mark(w))));
}

/** The entries of `from` to add to `list`: a key `list` has on one chain is still added on another. */
export const entriesNotIn = (from: WalletEntry[], list: WalletEntry[]) => without(from, list, [onChain]);

/** The entries of `from` whose words or single key `list` has on no chain. */
export const secretsNotIn = (from: WalletEntry[], list: WalletEntry[]) => without(from, list, [onChain, onAnyChain]);

/** `list` after an Add: where `from` has a copy of an entry under another id, which is then not added,
 *  the entry takes as many addresses as the copy had and owes the look for its coins again. Without
 *  it, coins past the first address would not show on a chain that is never looked over by itself. */
export function withAddressesOf(list: WalletEntry[], from: WalletEntry[]): WalletEntry[] {
  return list.map((w) => {
    const at = onChain(w);
    const copies = at === null ? [] : from.filter((f) => f.id !== w.id && onChain(f) === at);
    if (copies.length === 0) return w;
    const most = (count: (e: WalletEntry) => number) => Math.max(...[w, ...copies].map(count));
    const addressCount = most((e) => e.addressCount ?? 1);
    const changeCount = most((e) => e.changeCount ?? 0);
    return owingScan({ ...w, ...(addressCount > 1 ? { addressCount } : {}), ...(changeCount > 0 ? { changeCount } : {}) });
  });
}
