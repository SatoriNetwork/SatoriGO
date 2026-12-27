// The Satori page's requests, in the wallet's own window: the bridge that
// answers them as the extension answers a site (services/satoriPage), and for
// the one that needs the person, the extension's approval screen over the app.
//
// Locked, or with the person elsewhere than on the Satori tab, nothing of it is
// shown: the request waits in the bridge and is asked once the wallet is open and
// the tab is in front. What is public the bridge answers all the same.
//
// Where the Satori section is React Native's there is no page to ask anything: the
// wallet asks of its own, over the section's view, to turn Satori on (turnOn.ts).

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { NativeSatoriPage } from '../../platform/types';
import { createPageBridge } from '../../services/satoriPage/pageBridge';
import { useSatoriAsk } from '../../services/satoriPage/turnOn';
import { SATORI_ORIGIN } from '../../services/satoriOrigin';
import { useLiveStore } from '../../store/liveStore';
import { hostedFrame, type DappHostSession } from '../dapp/DappApproval';
import { DappApprovalEvm } from '../dapp/DappApprovalEvm';
import { SatoriKeysSheet, SatoriNeedsBase } from '../satoriKeys/SatoriKeysSheet';
import { useTabInFront } from './tabFront';

export default function SatoriPageHost({ page, session }: { page: NativeSatoriPage; session: DappHostSession }) {
  const now = useRef(session);
  useEffect(() => void (now.current = session), [session]);
  const [bridge] = useState(() =>
    createPageBridge({ send: (message) => page.send(JSON.stringify(message)), wallet: () => now.current }),
  );
  const pending = useSyncExternalStore(bridge.subscribe, bridge.pending);

  useEffect(
    () =>
      page.onMessage((text, origin) => {
        let message: unknown;
        try {
          message = JSON.parse(text);
        } catch {
          return; // not the relay's: it sends JSON alone
        }
        void bridge.request(message, origin);
      }),
    [page, bridge],
  );

  const inFront = useTabInFront();
  const shown = session.unlocked && inFront;
  // The wallet's own question, where the Satori section is React Native's: no page asks it there.
  const satori = useSatoriAsk(session, inFront);
  // The view is out of the way for as long as a request waits, wherever the person is: a return to the tab
  // or an unlock then has nothing of the site to put over the sheet.
  const asking = !!pending || satori.covers;
  // The view goes first: until the shell's word that it is gone, what is asked ends above the app's bar
  // and counts no first second. The word of an asking since ended counts for nothing.
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!asking) return void page.cover(false);
    let current = true;
    void page.cover(true).then(() => current && setGone(true));
    return () => {
      current = false;
      setGone(false);
    };
  }, [page, asking]);

  // That a send is out is known to the screen it was confirmed on and to no other: that screen is
  // kept through a lock or a change of screen, unshown. Asked anew, the same request could be
  // confirmed and sent twice.
  const [sending, setSending] = useState(false);

  // A disconnect in Settings is told to the page, and told again at each change of the open account for
  // as long as the page holds none: it asks then to connect, and is offered the one that is open.
  const listed = useLiveStore((s) => s.connectedSites.some((c) => c.family === 'evm' && c.origin === SATORI_ORIGIN));
  const was = useRef(listed);
  const off = useRef(false);
  useEffect(() => {
    if (was.current && !listed) off.current = true;
    was.current = listed;
    if (off.current) void bridge.disconnected(sending);
  }, [bridge, listed, session.activeWalletId, sending]);

  // The shell closed the page for a day's run made out of sight: what it asked goes with it.
  const out = useRef(sending);
  useEffect(() => void (out.current = sending), [sending]);
  useEffect(() => page.onLoad((load) => void (load === 'closed' && bridge.closed(out.current))), [page, bridge]);

  if (satori.ask) {
    // Drawn once the view is gone, so that its first second is one the person sees.
    if (!gone) return null;
    const { ask, busy, error, yes, no } = satori;
    return hostedFrame(
      'satori-keys',
      ask.kind === 'ask' ? (
        <SatoriKeysSheet name={ask.name} address={ask.address} busy={busy} error={error} onYes={yes} onNo={no} />
      ) : (
        <SatoriNeedsBase onClose={no} />
      ),
    );
  }

  if (!pending || (!shown && !sending)) return null;
  return (
    <div hidden={!shown}>
      <DappApprovalEvm
        key={pending.id}
        pending={pending}
        hosted
        satoriTab
        unshown={!gone || !shown}
        session={session}
        settle={(outcome) => bridge.settle(pending.id, outcome)}
        onSendOut={setSending}
        frame={(children) => hostedFrame(pending.id, children, gone ? 0 : 'var(--satori-bar-room, 0px)')}
      />
    </div>
  );
}
