// What the wallet asks of its own over the Satori section: to turn Satori on (turnOn.ts), and to sign what the section
// asks to have signed (sectionAsk.ts), on the wallet's own Sign screen. The section's view is out of the way for as
// long as it asks, or does not yet know whether to, and either is drawn once the view is gone.

import { useEffect, useRef, useState } from 'react';
import { nativeSatoriKeys } from '#platform-native';
import type { NativeSatoriSection } from '../../platform/types';
import { answerSection, sectionAsk, stillAllowed, type SectionAsk } from '../../services/satoriKeys/sectionAsk';
import { useSatoriAsk } from '../../services/satoriKeys/turnOn';
import { useLiveStore } from '../../store/liveStore';
import { hostedFrame, type DappHostSession } from '../dapp/DappApproval';
import { DappApprovalEvm } from '../dapp/DappApprovalEvm';
import { SatoriKeysSheet, SatoriNeedsBase } from '../satoriKeys/SatoriKeysSheet';
import { useTabInFront } from './tabFront';

/** The section's request that waits for the person, if one does. */
function useSectionAsk(section: NativeSatoriSection): [SectionAsk | null, () => void] {
  const [ask, setAsk] = useState<SectionAsk | null>(null);
  /** The number of the request last heard: one dropped, even while it was being checked, is not put up. */
  const heard = useRef<number | null>(null);
  useEffect(() => {
    const keys = nativeSatoriKeys;
    if (!keys) return;
    const offRequest = section.onRequest((request) => {
      heard.current = request.id;
      setAsk(null);
      void sectionAsk(request, section, keys, () => useLiveStore.getState().wallets).then((passed) => {
        if (heard.current === request.id) setAsk(passed);
      });
    });
    const offDropped = section.onRequestDropped((id) => {
      if (heard.current !== id) return;
      heard.current = null;
      setAsk(null);
    });
    return () => {
      offRequest();
      offDropped();
    };
  }, [section]);
  return [ask, () => setAsk(null)];
}

export default function SatoriPageHost({ section, session }: { section: NativeSatoriSection; session: DappHostSession }) {
  const inFront = useTabInFront();
  const satori = useSatoriAsk(session, inFront);
  const [signing, done] = useSectionAsk(section);
  const asking = satori.covers || !!signing;
  // The view goes first: until the shell's word that it is gone, nothing is drawn over it, so that a first second is
  // one the person sees. The word of an asking since ended counts for nothing.
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!asking) return void section.cover(false);
    let current = true;
    void section.cover(true).then(() => current && setGone(true));
    return () => {
      current = false;
      setGone(false);
    };
  }, [section, asking]);

  if (!gone) return null;
  if (satori.ask) {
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
  // Never over the wallet's own pages or its lock: the request waits until the wallet is open with the section in
  // front, and is then shown anew, its first second with it.
  if (!signing || !session.unlocked || !inFront) return null;
  return (
    <DappApprovalEvm
      key={signing.pending.id}
      pending={signing.pending}
      hosted
      satoriTab
      session={session}
      stillMay={async () => {
        const may = await stillAllowed(signing, section, nativeSatoriKeys!, () => useLiveStore.getState().wallets);
        if (!may) done();
        return may;
      }}
      settle={async (outcome) => {
        await answerSection(signing, outcome, section, nativeSatoriKeys!);
        done();
      }}
      frame={(children) => hostedFrame(signing.pending.id, children)}
    />
  );
}
