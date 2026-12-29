// What the wallet asks of its own over the Satori section: to turn Satori on (turnOn.ts), and to sign what the section
// asks to have signed (sectionAsk.ts), on the wallet's own Sign screen. The section's view is out of the way for as
// long as it asks, or does not yet know whether to, and either is drawn once the view is gone.
//
// Locked, or with the person elsewhere than on the section, nothing of it is shown: a request waits, and is reviewed
// anew. A send that is out is the exception. That it is out is known to the screen it was confirmed on and to no other,
// and asked anew it could be confirmed and sent twice: that screen is kept, off the screen, until the person has had
// its end before them, the request let go meanwhile or not. A send the node never answered for has no end yet: its
// screen is kept until they answer it, where a yes first asks what became of those very bytes.

import { useCallback, useEffect, useRef, useState } from 'react';
import { nativeSatoriKeys } from '#platform-native';
import type { NativeSatoriSection } from '../../platform/types';
import { answerSection, sectionAsk, stillAllowed, type SectionAsk } from '../../services/satoriKeys/sectionAsk';
import { useSatoriAsk } from '../../services/satoriKeys/turnOn';
import { useLiveStore } from '../../store/liveStore';
import { hostedFrame, type DappHostSession } from '../dapp/DappApproval';
import { DappApprovalEvm } from '../dapp/DappApprovalEvm';
import { SatoriKeysSheet, SatoriNeedsBase, SatoriSent } from '../satoriKeys/SatoriKeysSheet';
import { useTabInFront } from './tabFront';

/** The wallet's wallets as they are when asked. */
const wallets = () => useLiveStore.getState().wallets;

/** The request on the screen, or waiting for it, and how its send stands. */
interface Signing {
  ask: SectionAsk;
  /** Confirm was pressed and its end is not known yet. */
  out?: boolean;
  /** Confirm was pressed, and its end has not been before the person: the screen is kept. */
  kept?: boolean;
  /** Let go while kept: nothing more is signed for it. */
  over?: boolean;
  /** Let go, and sent all the same. */
  sent?: boolean;
  /** A send of it went unanswered: it may have been sent, however the screen is left. */
  maybeSent?: boolean;
}

/** The section's request that waits for the person, if one does. */
function useSectionAsk(section: NativeSatoriSection) {
  const [signing, setSigning] = useState<Signing | null>(null);
  /** The same, for what is called between two drawings. */
  const now = useRef<Signing | null>(null);
  const put = useCallback((next: Signing | null) => {
    now.current = next;
    setSigning(next);
  }, []);
  /** Changes the request on the screen, or with null takes it away, only while it is still `id`'s. */
  const change = useCallback(
    (id: string, part: Partial<Signing> | null) => {
      if (now.current?.ask.pending.id === id) put(part && { ...now.current, ...part });
    },
    [put],
  );
  /** The number of the request last heard: one dropped, even while it was being checked, is not put up. */
  const heard = useRef<number | null>(null);
  useEffect(() => {
    const keys = nativeSatoriKeys;
    if (!keys) return;
    const offRequest = section.onRequest((request) => {
      // The shell holds one at a time, and has let go of the one still on the screen: that one is read first.
      if (now.current?.over) {
        void section.answer({ id: request.id, code: -32002, message: 'Another request is waiting in your wallet.' });
        return;
      }
      heard.current = request.id;
      put(null);
      void sectionAsk(request, section, keys, wallets).then((ask) => {
        if (heard.current === request.id) put(ask && { ask });
      });
    });
    const offDropped = section.onRequestDropped((id) => {
      if (heard.current !== id) return;
      heard.current = null;
      put(now.current?.kept ? { ...now.current, over: true } : null);
    });
    return () => {
      offRequest();
      offDropped();
    };
  }, [section, put]);
  return { signing, now, change };
}

export default function SatoriPageHost({ section, session }: { section: NativeSatoriSection; session: DappHostSession }) {
  const inFront = useTabInFront();
  const shown = session.unlocked && inFront;
  const satori = useSatoriAsk(session, inFront);
  const { signing, now, change } = useSectionAsk(section);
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

  // The end of a send is before the person: from here on the request is as any other.
  useEffect(() => {
    if (signing?.kept && !signing.out && !signing.maybeSent && shown) change(signing.ask.pending.id, { kept: false });
  }, [signing, shown, change]);

  if (!gone) return null;
  // A request's screen comes before the question of turning Satori on: a send's screen taken away would be asked anew.
  if (satori.ask && !signing) {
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
  if (!signing || (!shown && !signing.kept)) return null;
  const { id } = signing.ask.pending;
  return (
    <div hidden={!shown}>
      {signing.sent ? (
        hostedFrame(id, <SatoriSent onClose={() => change(id, null)} />)
      ) : (
        <DappApprovalEvm
          key={id}
          pending={signing.ask.pending}
          hosted
          satoriTab
          session={session}
          unshown={!shown}
          over={signing.over}
          onSendOut={(out) => change(id, out ? { out, kept: true } : { out })}
          onMaybeSent={() => change(id, { maybeSent: true })}
          stillMay={async () => {
            const may = await stillAllowed(signing.ask, section, nativeSatoriKeys!, wallets);
            if (!may) change(id, null);
            // Nor where the request was let go since the yes.
            return may && now.current?.ask.pending.id === id && !now.current.over;
          }}
          settle={async (outcome) => {
            if (now.current?.over && typeof outcome.result === 'string') return change(id, { sent: true });
            const maybeSent = now.current?.maybeSent;
            await answerSection(signing.ask, { ...outcome, maybeSent }, section, nativeSatoriKeys!);
            change(id, null);
          }}
          frame={(children) => hostedFrame(id, children)}
        />
      )}
    </div>
  );
}
