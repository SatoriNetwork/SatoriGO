// What the old version of the app kept and a list of this one does not show (store/oldVersion.ts), said above that list:
// the shared wallets' (group/LiveGroups.tsx) and the channels' (LiveChannels.tsx).

import type { MagicNotShown } from '../../store/oldVersion';
import { Banner } from './safe/parts';
import { shortAccountAddress } from './walletGroups';

/** What the list is of, and its own words. */
export interface OldKind {
  /** 'shared wallet', 'payment channel'. */
  thing: string;
  /** What is so of one whatever could not be read. */
  untouched: string;
  /** How to have one here again when none of the old version's can be read, where there is a way. */
  wayBack?: string;
  /** How to get to one of a wallet whose name is not known here. */
  whose: string;
  /** What the test ids begin with. */
  testId: string;
}

/** One thing of Magic's that is not on the list, said. It is named by the ends of its address, enough to know it
 *  by and not enough to pay into: no address is shown whole but the one to receive at. */
function notShownSentence(u: MagicNotShown, { thing, untouched, wayBack }: OldKind): string {
  const name = u.name && shortAccountAddress(u.name);
  if (name === null) {
    // `locked` is also a list with no copy, and one the phone cannot say the old version had at all.
    const said =
      u.why === 'locked'
        ? `The phone could not bring over what the old version kept, so its ${thing}s may be missing here.`
        : `The old version kept ${thing}s on this phone, and that list could not be read.`;
    return [said, untouched, wayBack].filter(Boolean).join(' ');
  }
  if (u.why === 'wrong') {
    return `The old version kept a ${thing} whose keys do not give its address (${name}). It is not shown here, and it is not safe to pay into.`;
  }
  return `One ${thing} the old version kept (${name}) could not be read, and is not shown here. ${untouched}`;
}

/** One of Magic's that is another wallet's: by the name the person gave it, and in which wallet it is. */
function elsewhereSentence(u: MagicNotShown, { thing }: OldKind): string {
  const what = u.label ? `${u.label}, a ${thing} of the old version,` : `A ${thing} of the old version (${shortAccountAddress(u.name!)})`;
  return u.wallet ? `${what} is in your wallet ${u.wallet}.` : `${what} was made with a key of another wallet.`;
}

/** All of them in one card, a line each, and once how to get to one. News, not a fault. */
function Elsewhere({ found, kind }: { found: readonly MagicNotShown[]; kind: OldKind }) {
  if (!found.length) return null;
  const several = found.length > 1;
  const how = several ? 'To see one, switch to its wallet.' : found[0].wallet ? 'Switch to that wallet to see it.' : kind.whose;
  return (
    <Banner tone="info" testId={`${kind.testId}-elsewhere`}>
      {several
        ? found.map((u) => (
            <span key={u.name} data-testid={`${kind.testId}-line`} style={{ display: 'block', marginBottom: 6 }}>
              {elsewhereSentence(u, kind)}
            </span>
          ))
        : `${elsewhereSentence(found[0], kind)} `}
      {how}
    </Banner>
  );
}

/** Every one of `unread`: a warning for each that could not be read, and one card for those of other wallets. */
export function OldVersionCards({ unread, kind }: { unread: readonly MagicNotShown[]; kind: OldKind }) {
  return (
    <>
      {unread
        .filter((u) => u.why !== 'not-mine')
        .map((u, i) => (
          <Banner key={`${u.name}:${u.why}:${i}`} tone={u.why === 'wrong' ? 'danger' : 'warning'} testId={`${kind.testId}-unread`}>
            {notShownSentence(u, kind)}
          </Banner>
        ))}
      <Elsewhere found={unread.filter((u) => u.why === 'not-mine')} kind={kind} />
    </>
  );
}
