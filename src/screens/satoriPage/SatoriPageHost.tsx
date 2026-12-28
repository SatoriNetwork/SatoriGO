// What the wallet asks of its own over the Satori section: to turn Satori on (turnOn.ts). The section's view is out
// of the way for as long as it asks, or does not yet know whether to, and the sheet is drawn once the view is gone.

import { useEffect, useState } from 'react';
import type { NativeSatoriSection } from '../../platform/types';
import { useSatoriAsk } from '../../services/satoriKeys/turnOn';
import { hostedFrame, type DappHostSession } from '../dapp/DappApproval';
import { SatoriKeysSheet, SatoriNeedsBase } from '../satoriKeys/SatoriKeysSheet';
import { useTabInFront } from './tabFront';

export default function SatoriPageHost({ section, session }: { section: NativeSatoriSection; session: DappHostSession }) {
  const satori = useSatoriAsk(session, useTabInFront());
  const asking = satori.covers;
  // The view goes first: until the shell's word that it is gone, the sheet is not drawn, so that its first second is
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

  if (!satori.ask || !gone) return null;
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
