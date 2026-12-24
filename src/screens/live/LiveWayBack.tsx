// What the move's screen (LiveMagicImport) says on the way back past a forgotten app password and nowhere
// else (services/magicWayBack.ts): what will not come back, before the press, and the ends that did not
// bring the wallets in. The person reading may fear their money is gone: each says first what became of it.

import type { ReactNode } from 'react';
import type { WalletSummary } from '../../services/chain/liveWallet';
import type { WayBackEnd } from '../../services/magicWayBack';
import { useTabKeeps } from '../satoriPage/useTabKeeps';
import { backupNetworkLabel } from './LiveRecovery';
import { backupNoun, restoredFrom } from './walletKindTag';

export type NotDone = Exclude<WayBackEnd, 'done'>;

export const END_HEADING: Record<NotDone, string> = {
  short: 'Nothing was changed',
  failed: 'It did not work just now',
  undone: 'Everything is as it was',
  stuck: 'Some wallets may not open',
};

const PARA = { marginTop: 8 } as const;

/** A wallet that will not come back, in its row. What the Satori tab keeps is said here, of the one it is
 *  connected to: under the whole list nobody would know which is meant. `twin`: another on the page has its name. */
function LeftWallet({ wallet, twin }: { wallet: WalletSummary; twin: boolean }) {
  const tabKeeps = useTabKeeps(wallet.id);
  return (
    <li style={{ marginTop: 3 }}>
      {wallet.name} · {backupNetworkLabel(wallet.network)}
      {wallet.address && twin && (
        <div className="mono" style={{ wordBreak: 'break-all', fontWeight: 400 }}>
          {wallet.address}
        </div>
      )}
      {tabKeeps && <div style={{ margin: '2px 0 8px' }}>{tabKeeps}</div>}
    </li>
  );
}

/** The wallets the app password locks that will not be in the app (leftBehind), by name. `names`: every name
 *  on the page, so that two of one name are told apart by their addresses. `unread`: some of the old version's
 *  keys could not be read, so it is not known that it lacks these. */
export function WontComeBack({ left, names, unread }: { left: WalletSummary[]; names: string[]; unread: boolean }) {
  const one = left.length === 1;
  const them = one ? 'it' : 'them';
  return (
    <div className="banner warning" data-testid="live-magic-way-back-left" style={{ display: 'block', marginBottom: 14, textAlign: 'left', fontWeight: 400, flexShrink: 0 }}>
      <strong style={{ fontSize: 14 }}>{one ? '1 wallet' : `${left.length} wallets`} will not come back</strong>
      <div style={{ fontSize: 14, fontWeight: 600, marginTop: 4 }}>Try your password first.</div>
      <ul style={{ margin: '6px 0 0', paddingLeft: 18, overflowWrap: 'anywhere' }}>
        {left.map((w) => (
          <LeftWallet key={w.id} wallet={w} twin={names.filter((name) => name === w.name).length > 1} />
        ))}
      </ul>
      <p style={PARA}>
        The app password locks {them}, and{' '}
        {unread ? `${one ? 'it is' : 'they are'} not among the old version's wallets that could be read` : `the old version does not have ${them}`}
        . After this {one ? 'it is' : 'they are'} not in the app any more, not even if you remember the password later.
      </p>
      <p style={PARA}>
        {one ? `Its ${backupNoun(left)} brings it back.` : `Their ${restoredFrom(left)} bring them back.`} A backup file does too, but one
        saved under this app password asks for that password as well.
      </p>
    </div>
  );
}

/** What an end that did not bring them in says. `missing`: the rows of the keys that did not get in, and `kept`
 *  what is said wherever something of the old version's is not in. */
export function WayBackNotDone({ end, missing, kept }: { end: NotDone; missing: ReactNode[]; kept: string }) {
  if (end === 'stuck') {
    return (
      <>
        <p>What the app password locked is still kept on this phone.</p>
        <div className="banner warning" style={{ marginTop: 12, textAlign: 'left' }}>
          Do not uninstall this app or clear its data: that would delete it, and what the old version kept.
        </div>
      </>
    );
  }
  return (
    <>
      {end === 'short' && (
        <>
          <p style={{ marginBottom: 12 }}>
            {missing.length === 1 ? 'This wallet' : 'These wallets'} from the old version could not be brought in, so none were.
          </p>
          {missing}
        </>
      )}
      {end === 'undone' && <p>A wallet did not open after it was brought in, so everything was put back.</p>}
      <p style={PARA}>
        {end === 'failed' && 'Nothing was changed. '}The app password still locks your wallets, as before.
        {end === 'failed' && ' Try again, or go back.'}
      </p>
      <p className="text-dim" style={PARA}>
        {kept}
      </p>
    </>
  );
}
