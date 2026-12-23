// The Satori page's part of the wallet's own window: only where the shell shows
// the Satori site in a web view of its own (Android). Its host is loaded only
// there, and no other build carries it: the bridge behind it loads the EVM
// engine at once (background/evmDapp.ts).

import { Suspense, lazy } from 'react';
import { nativeSatoriPage } from '#platform-native';
import type { DappHostSession } from '../dapp/DappApproval';

// Looked at as this file loads, not at render, so that a build whose shell has no such page drops the
// host altogether (vite.config.ts's satoriPageGuard holds it to that).
const SatoriPageHost = nativeSatoriPage ? lazy(() => import('./SatoriPageHost')) : null;

export function SatoriPage({ session }: { session: DappHostSession }) {
  if (!nativeSatoriPage || !SatoriPageHost) return null;
  return (
    <Suspense fallback={null}>
      <SatoriPageHost page={nativeSatoriPage} session={session} />
    </Suspense>
  );
}
