// The way back past a forgotten app password, on a phone that still has the old version's keys: they are
// brought in again, and what the app password locked is set aside in the wallet record, never deleted.
//
// The move (magicImport.ts) runs on a store held in memory, so nothing is written until every key with an
// address is in and checked. Then ONE write swaps the locked wallets for the ones the move made, what is
// kept by wallet id is copied for those and the move's lines of where else they were used are kept, and each
// of them is read back from the phone and opened. One that does not open: a second write puts all back, and
// the copies and lines are taken off again.
//
// The screen's part (LiveMagicImport): asking the phone's lock, reading the keys, and the move's note. Here the
// note's `told` alone is emptied after the write, for a run killed before its page is drawn.

import { forgetSavedPasswords } from './biometricUnlock';
import { genWalletId, LiveWalletService, type LiveWalletsStore, type WalletEntry, type WalletSummary } from './chain/liveWallet';
import { onChain, withAddressesOf } from './chain/sameWallet';
import { seedIdOfHeld } from './chain/seedId';
import { isVaultRecordV2 } from './chain/vault';
import { isIn, magicHeld, magicMakes, readMagicNote, runMagicImport, writeMagicNote, type MagicItem, type MagicResult } from './magicImport';
import { addMagicUsed, keepMagicUsedOf } from './magicUsed';
import { forgetDeclinedOffer } from './phoneLock';
import { MemoryStorageAdapter, type KeyValueStorage } from './storage';

/** 'done': the new wallets are in and open. 'short': a key with an address did not get in, or none has
 *  one. 'failed': something went wrong before or at the write, or a locked wallet that was to come back has none
 *  to take its place. 'undone': a new wallet did not open, and all is as it was. 'stuck': one did not open
 *  and putting all back failed; what was locked is still set aside. After 'short' and 'failed' no wallet was
 *  written; after 'failed', "Not now", said to the offer of an app password, may already be forgotten. */
export type WayBackEnd = 'done' | 'short' | 'failed' | 'undone' | 'stuck';

/** What makes one wallet like another, and whether the app password locks it. */
type Like = Pick<WalletSummary, 'family' | 'network' | 'kind' | 'address' | 'appProtected'>;

const at = (w: Omit<Like, 'appProtected'>) => `${w.family} ${w.network} ${w.kind} ${w.address.toLowerCase()}`;

/** The wallets the app password locks with none like them, of their family, chain, kind and address, among
 *  those that stay and those `coming`. */
function lockedWithout<W extends Like>(wallets: W[], coming: Like[]): W[] {
  const here = new Set([...wallets.filter((w) => !w.appProtected), ...coming].map(at));
  return wallets.filter((w) => w.appProtected && !(w.address && here.has(at(w))));
}

/** The locked wallets the way back does not bring: no key makes one like it, and none that stays is one. */
export const leftBehind = <W extends Like>(items: MagicItem[], wallets: W[]) => lockedWithout(wallets, items.flatMap(magicMakes));

/** A wallet left behind that can be added again from `of`, which will be in the app and has the same
 *  recovery phrase or private key. */
export interface AddAgain<W> {
  wallet: W;
  of: Pick<WalletSummary, 'name' | 'address'>;
}

/** Splits the wallets left behind (`left`, of `wallets`) by the mark of their words or key (seedId.ts): those
 *  with the mark of one of the old version's (`items`) are not lost. One with no mark proves nothing. This is
 *  what the page before the press can say; the write does not ask it. */
export async function canBeAddedAgain<W extends Like & Pick<WalletSummary, 'name' | 'seedId'>>(
  left: W[],
  items: MagicItem[],
  wallets: W[],
): Promise<{ again: AddAgain<W>[]; lost: W[] }> {
  // A mark takes a seed, slow on an old phone: none is made where no wallet left behind has one to match.
  if (!left.some((w) => w.seedId)) return { again: [], lost: left };
  /** By mark, the wallet that will be in the app of those words or that key: its address, and the name of the
   *  one here that it finds or replaces, else the old version's. */
  const coming = new Map<string, AddAgain<W>['of']>();
  for (const item of items) {
    const [made] = magicMakes(item);
    const mark = made && (await seedIdOfHeld(magicHeld(item)));
    if (!mark || coming.has(mark)) continue;
    const there = wallets.filter((w) => at(w) === at(made));
    coming.set(mark, { name: (there.find((w) => !w.appProtected) ?? there[0])?.name ?? item.name, address: made.address });
  }
  const again = left.flatMap((wallet) => {
    const of = wallet.seedId && coming.get(wallet.seedId);
    return of ? [{ wallet, of }] : [];
  });
  return { again, lost: left.filter((w) => !again.some((a) => a.wallet === w)) };
}

export interface WayBack {
  end: WayBackEnd;
  /** What the move made of each key: for the screen, and for the note it keeps after 'done'. */
  results: Record<string, MagicResult>;
}

const isLocked = (w: WalletEntry) => isVaultRecordV2(w.vault);

/** Is the wallet, as the phone has it, there to open and at its address? */
async function opens(storage: KeyValueStorage, wallet: WalletEntry): Promise<boolean> {
  // A service of its own: the page's would move the screen's wallet.
  const svc = new LiveWalletService(undefined, { storage });
  try {
    svc.adoptWallet(wallet.id);
    // One that is not there leaves the service on another wallet, at another address.
    return (await svc.unlock('')) && svc.getAddress() === wallet.address;
  } catch {
    return false;
  } finally {
    svc.lockApp();
  }
}

async function bringBack(
  phone: LiveWalletService,
  items: MagicItem[],
  onResult?: (key: string, result: MagicResult) => void,
): Promise<WayBack> {
  let results: Record<string, MagicResult> = {};
  const memory = new MemoryStorageAdapter();
  const ids = new Map<string, string>();
  /** The id of each locked wallet the write replaced, to the id of the new one in its place. */
  const places = new Map<string, string>();
  let made: WalletEntry[] = [];
  let before!: Pick<LiveWalletsStore, 'activeId' | 'appKey'> & { order: string[] };
  let setAside = false;
  try {
    // What the app password does not lock, for the move to find its keys in.
    let open: WalletEntry[] = [];
    await phone.editRecord((record) => {
      open = record.wallets.filter((w) => !isLocked(w));
      return false;
    });
    const seen = open.map((w) => w.id);
    await memory.set('liveWallets', { version: 1, wallets: open, activeId: seen[0] ?? '' } satisfies LiveWalletsStore);
    const svc = new LiveWalletService(undefined, { storage: memory });
    results = await runMagicImport(svc, items, onResult);
    const keys = items.filter((item) => item.address !== null);
    if (keys.length === 0 || !keys.every((item) => isIn(results[item.key]))) return { end: 'short', results };
    const moved = (await memory.get<LiveWalletsStore>('liveWallets'))!.wallets.filter((w) => !seen.includes(w.id));

    // Before the write: killed just after it, the app would have wallets with no password and never offer one.
    await forgetDeclinedOffer();
    const written = await phone.editRecord((record) => {
      // A wallet the run counted on has been taken off or locked since.
      if (!seen.every((id) => record.wallets.some((w) => w.id === id && !isLocked(w)))) return false;
      // What the page did not name as staying behind comes back, or nothing is written: a Ravencoin wallet
      // that could not be made is no reason to set the locked one aside.
      const now = record.wallets.map((w) => phone.summaryOf(w));
      const named = leftBehind(items, now);
      const coming = moved.map((w) => phone.summaryOf(w));
      // Words have the key of their first address: where they will be, a locked single key of it is not missing.
      const words = [...now.filter((w) => !w.appProtected), ...coming].filter((w) => w.kind === 'seed');
      const theirKeys = words.map((w) => ({ ...w, kind: 'pk' as const }));
      if (lockedWithout(now, [...coming, ...theirKeys]).some((w) => !named.includes(w))) return false;
      const locked = record.wallets.filter(isLocked);
      before = { order: record.wallets.map((w) => w.id), activeId: record.activeId, appKey: record.appKey };
      const taken = new Set([...record.wallets, ...(record.setAside ?? []).flatMap((a) => a.wallets)].map((w) => w.id));
      ids.clear();
      places.clear();
      made = moved.map((w) => {
        const id = genWalletId(taken);
        taken.add(id);
        ids.set(w.id, id);
        return { ...w, id };
      });
      const last = [...made];
      record.wallets = record.wallets.flatMap((w) => {
        if (!isLocked(w)) return [w];
        // The new wallet of the same key takes its place and its name.
        const at = last.findIndex((m) => onChain(m) === onChain(w));
        if (at < 0) return [];
        const [own] = last.splice(at, 1);
        own.name = w.name;
        places.set(w.id, own.id);
        if (record.activeId === w.id) record.activeId = own.id;
        return [own];
      });
      record.wallets.push(...last);
      // Every wallet of a locked one's key has given out as many addresses: a new one, and one that stayed.
      record.wallets = withAddressesOf(record.wallets, locked);
      if (!record.wallets.some((w) => w.id === record.activeId)) record.activeId = record.wallets[0].id;
      setAside = locked.length > 0;
      if (setAside) record.setAside = [...(record.setAside ?? []), { wallets: locked, appKey: record.appKey }];
      delete record.appKey;
      return true;
    });
    if (!written) return { end: 'failed', results };
  } catch {
    return { end: 'failed', results };
  }

  // The move's note now says that nothing was told: killed from here on, before the screen has drawn what this run
  // made, the next open shows it. Killed in the instant between the write and this one, that open says nothing.
  const note = await readMagicNote();
  if (note) await writeMagicNote({ ...note, told: '' });

  // What is kept by wallet id (tokens added by hand, hidden assets, the pool history) is kept for the new
  // wallet too, the old key left as it is. By the keys the phone has: a list of their names would go stale.
  // One that cannot be copied is that one lost, and no more. Copied before the new wallets are opened, which
  // takes seconds: nothing copies later, so an app closed in them would lose these for good.
  const copies: string[] = [];
  for (const key of await phone.storage.keys().catch(() => [])) {
    const carried = key.split(':').map((part) => places.get(part) ?? part).join(':');
    if (carried === key) continue;
    copies.push(carried);
    await phone.storage.get(key).then((value) => phone.storage.set(carried, value)).catch(() => undefined);
  }

  // The move's lines of where else a wallet was used (magicUsed.ts) are kept now for the same reason. A line
  // that cannot be written is that line lost: the wallets are there.
  await addMagicUsed(memory, ids).catch(() => undefined);

  let good = true;
  for (const wallet of made) good &&= await opens(phone.storage, wallet);
  if (!good) {
    const gone = new Set(ids.values());
    const place = (w: WalletEntry) => (before.order.includes(w.id) ? before.order.indexOf(w.id) : before.order.length);
    const undone = await phone
      .editRecord((record) => {
        const element = setAside ? record.setAside!.pop()! : { wallets: [], appKey: before.appKey };
        if (record.setAside?.length === 0) delete record.setAside;
        record.wallets = [...record.wallets.filter((w) => !gone.has(w.id)), ...element.wallets].sort((a, b) => place(a) - place(b));
        record.activeId = before.activeId;
        if (element.appKey) record.appKey = element.appKey;
        return true;
      })
      .catch(() => false);
    // The copies and lines go with the wallets they were made for. One that cannot be removed holds nothing up.
    if (undone) for (const key of copies) await phone.storage.remove(key).catch(() => undefined);
    if (undone) await keepMagicUsedOf(new Set(before.order)).catch(() => undefined);
    // The screen says either end itself. Left emptied, the next open would call a wallet that does not open "Checked".
    if (note) await writeMagicNote(note);
    return { end: undone ? 'undone' : 'stuck', results };
  }

  await forgetSavedPasswords();
  return { end: 'done', results };
}

/** The run at work on a phone's wallets: one at a time for each. */
const running = new WeakMap<KeyValueStorage, Promise<WayBack>>();

/** Brings the old version's keys (`items`, of planMagicImport) into `phone`, the page's wallet service,
 *  past an app password nobody has. Asked again while it runs, it answers that run. Afterwards, however it
 *  ended once something was written, no wallet is open. Never throws. */
export function bringBackPastPassword(...args: Parameters<typeof bringBack>): Promise<WayBack> {
  const storage = args[0].storage;
  let run = running.get(storage);
  if (!run) {
    run = bringBack(...args).finally(() => running.delete(storage));
    running.set(storage, run);
  }
  return run;
}
