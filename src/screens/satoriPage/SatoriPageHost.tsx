// The Satori page's requests, in the wallet's own window: the bridge that
// answers them as the extension answers a site (services/satoriPage), and for
// the one that needs the person, the extension's approval screen over the app.
//
// Locked, nothing of it is shown: the request waits in the bridge and is asked
// once the wallet is open. What is public the bridge answers all the same.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { NativeSatoriPage } from '../../platform/types';
import { createPageBridge } from '../../services/satoriPage/pageBridge';
import { hostedFrame, type DappHostSession } from '../dapp/DappApproval';
import { DappApprovalEvm } from '../dapp/DappApprovalEvm';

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

  const asking = !!pending && session.unlocked;
  useEffect(() => page.cover(asking), [page, asking]);

  if (!pending || !session.unlocked) return null;
  return (
    <DappApprovalEvm
      key={pending.id}
      pending={pending}
      hosted
      satoriTab
      session={session}
      settle={(outcome) => bridge.settle(pending.id, outcome)}
      frame={(children) => hostedFrame(pending.id, children)}
    />
  );
}
