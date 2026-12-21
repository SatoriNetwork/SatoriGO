// One success tap of the phone's haptic engine when a send goes out (iOS app only).
import { useEffect } from 'react';
import { nativeHaptic } from '#platform-native';

export function useSuccessHaptic(succeeded: boolean): void {
  useEffect(() => {
    if (__NATIVE__ && succeeded) nativeHaptic('success');
  }, [succeeded]);
}
