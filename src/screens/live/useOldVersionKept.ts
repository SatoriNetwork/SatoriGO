// What the screens ask about the old version, which the Android app is the update of.

import { useEffect, useState } from 'react';
import { nativeMagicKeys } from '#platform-native';

/** The button that moves the old version's wallets in once more, where a wallet is added. */
export const BRING_AGAIN = "Bring in the old version's wallets again";

/** Did the old version keep something on this phone? Null until the phone answers. Only an answer of none
 *  says it did not. `sure`: for what is shown or promised only where its keys can be brought in, so a failed
 *  answer is no yes, nor is one that says they can never be opened. */
export function useOldVersionKept({ sure = false } = {}): boolean | null {
  const [kept, setKept] = useState<boolean | null>(nativeMagicKeys ? null : false);
  useEffect(() => {
    nativeMagicKeys?.read().then(
      (answer) => setKept(answer.status !== 'none' && !(sure && (answer.status === 'failed' || answer.status === 'lost'))),
      () => setKept(!sure),
    );
  }, [sure]);
  return kept;
}
