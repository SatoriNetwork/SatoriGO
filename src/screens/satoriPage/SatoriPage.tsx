// The Satori tab's part of the wallet's own window: only where the shell has the Satori section (Android). Its host
// is loaded only there, and no other build carries it.

import { Suspense, lazy } from 'react';
import { nativeSatoriSection } from '#platform-native';
import type { DappHostSession } from '../dapp/DappApproval';

// Looked at as this file loads, not at render, so that a build whose shell has no section drops the
// host altogether (vite.config.ts's satoriPageGuard holds it to that).
const SatoriPageHost = nativeSatoriSection ? lazy(() => import('./SatoriPageHost')) : null;

export function SatoriPage({ session }: { session: DappHostSession }) {
  if (!nativeSatoriSection || !SatoriPageHost) return null;
  return (
    <Suspense fallback={null}>
      <SatoriPageHost section={nativeSatoriSection} session={session} />
    </Suspense>
  );
}
