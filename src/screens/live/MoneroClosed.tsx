// What the screens say of a Monero wallet that has no open host yet. Home takes its opening words from
// here, and Receive and Send show this in their own place.
import { useLiveStore } from '../../store/liveStore';

export const MONERO_OPENING = 'Opening the Monero wallet…';

/** A wallet still opening, which takes minutes on a phone, is not called "not open": nothing is to be
 *  unlocked, and the screen changes by itself once the host is there. */
export function MoneroClosed({ to }: { to: 'receive' | 'send' }) {
  const opening = useLiveStore((s) => s.monero.status === 'opening');
  return (
    <div className={`banner ${opening ? 'info' : 'danger'}`} data-testid={`live-xmr-${to}-closed`}>
      {opening ? MONERO_OPENING : `Your Monero wallet is not open. Unlock it to ${to}.`}
    </div>
  );
}
