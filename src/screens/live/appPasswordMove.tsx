// What a first app password does to the wallets there are, counted and named as the person counts them: the app's
// offer of one (LiveForceAppPassword) and Settings, Security say the same of it.

import { AlertTriangle } from 'lucide-react';
import { appName } from '../../platform/shell';
import type { WalletSummary } from '../../services/chain/liveWallet';
import { walletsBySecret } from './walletsBySecret';
import { apartFromNamesake, nameList } from './walletGroups';

/** "one" .. "ten", then the digits. Copy reads better in words at small counts,
 *  and a wallet list is small by nature. */
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
export function count(n: number): string {
  return n < WORDS.length ? WORDS[n] : String(n);
}

/** A name as a sentence says it, and what tells it from another wallet of that name ('' where none). */
type Said = { name: string; apart: string };
export const quoted = ({ name, apart }: Said) => `"${name}"${apart}`;
export const listed = (all: Said[]) => nameList(all.map(({ name, apart }) => name + apart));

/** What a press did: the wallets moved, those that could not be, and those with a password of their own. */
export type Moved = { migrated: Said[]; kept: Said[]; own: Said[] };

/** The wallets BEFORE an app password is set, by what opens each. Taken before the move: afterwards these are
 *  ordinary app-protected wallets and nothing on an entry says which ones the press protected. */
export function byPassword(wallets: WalletSummary[]) {
  // WHAT IS SAID IS BY WALLET, NOT BY ENTRY (walletsBySecret): counted once, with one backup to show.
  // No wallet is app-protected before the first app password, so an entry opens with nothing typed or has a
  // password of its own, and one wallet can have both. It is called by its first entry that opens with
  // nothing, where it has one (`unprotected`: setting the password moves every such entry). Where an
  // entry has its own password that is said too, by that entry's name (`ownPassword`).
  const counted = walletsBySecret(wallets).map((entries) => {
    const open = entries.filter((w) => w.passwordless);
    const { id, name, kind, address } = open[0] ?? entries[0];
    return { id, name, kind, address, open, own: entries.find((w) => !w.passwordless) };
  });
  const unprotected = counted.filter((c) => c.open.length > 0);
  const ownPassword = counted.flatMap((c) => c.own ?? []);
  // Magic let two wallets have one name, and two buttons that read alike can have one phrase written down
  // twice and the other never. Where two entries named here (two wallets, or one wallet's two) are called by one
  // name, the address of each stands beside it, in every sentence, on the button and on the sheet.
  type Named = Parameters<typeof apartFromNamesake>[0];
  const apart = (c: Named) => apartFromNamesake(c, [...counted, ...ownPassword]);
  const said = (c: Named, name = c.name): Said => ({ name, apart: apart(c) });
  /** What the store answered of the move (ids of entries), in these names. */
  const moved = (result: { migrated: string[]; kept: string[] }): Moved => ({
    // A wallet is protected once every entry of it that opened with no password has moved. An entry
    // that could not be moved is named by itself.
    migrated: unprotected.filter((c) => c.open.every((w) => result.migrated.includes(w.id))).map((c) => said(c)),
    kept: unprotected.flatMap((c) => c.open.filter((w) => result.kept.includes(w.id)).map((w) => said(c, w.name))),
    own: ownPassword.map((c) => said(c)),
  });
  return { counted, unprotected, ownPassword, apart, said, moved };
}

/** Settings' line before the first app password: where the wallets there are will be once it is set. */
export function beforeAppPassword(wallets: WalletSummary[]): string {
  const one = 'One password opens every wallet.';
  const own = 'first set an app password.';
  if (!wallets.some((w) => w.passwordless)) return `${one} To move a wallet over, ${own}`;
  const open = `${one} A wallet with no password goes under it as soon as you set it.`;
  return wallets.some((w) => !w.passwordless) ? `${open} To move one with its own password, ${own}` : open;
}

export function MovedSentences({ migrated, kept, own }: Moved) {
  return (
    <>
      {migrated.length > 0 && (
        <p className="text-dim force-pw-text" data-testid="live-force-app-password-protected">
          {migrated.length === 1
            ? `${quoted(migrated[0])} is protected by it now.`
            : `${count(migrated.length).replace(/^./, (c) => c.toUpperCase())} wallets are protected by it now: ${listed(migrated)}.`}
        </p>
      )}

      {own.length > 0 && (
        <p className="text-dim force-pw-text" data-testid="live-force-app-password-still-own">
          {own.length === 1
            ? `${quoted(own[0])} still has its own password. To move it to your app password too, enter your app password first, then open it.`
            : `${count(own.length).replace(/^./, (c) => c.toUpperCase())} wallets still have their own password: ${listed(own)}. To move one to your app password too, enter your app password first, then open that wallet.`}
        </p>
      )}

      {own.length > 0 && (
        <div
          className="banner info"
          style={{ marginTop: 4, alignItems: 'flex-start' }}
          data-testid="live-force-app-password-both"
        >
          <span>
            Until then you need both: your app password to open {appName()}, and{' '}
            {own.length === 1 ? 'that password for that wallet' : 'those passwords for those wallets'}. Forgetting
            the app password does not lock you out of{' '}
            {own.length === 1 ? 'that wallet' : 'those wallets'}.
          </span>
        </div>
      )}

      {kept.length > 0 && (
        <div
          className="banner warning"
          style={{ marginTop: 8, alignItems: 'flex-start' }}
          data-testid="live-force-app-password-kept"
        >
          <AlertTriangle size={14} />
          <span>
            {kept.length === 1
              ? `${quoted(kept[0])} could not be moved and still opens with no password.`
              : `${count(kept.length).replace(/^./, (c) => c.toUpperCase())} wallets could not be moved and still open with no password: ${listed(kept)}.`}{' '}
            {appName()} offers to move {kept.length === 1 ? 'it' : 'them'} again the next
            time {kept.length === 1 ? 'it is' : 'they are'} opened.
          </span>
        </div>
      )}
    </>
  );
}
