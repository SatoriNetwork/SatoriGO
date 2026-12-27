// Whether the phone asks for less motion (the site's prefers-reduced-motion): what moves then holds still.
import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

export function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let on = true;
    AccessibilityInfo.isReduceMotionEnabled()?.then?.((v) => on && setReduced(!!v));
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      on = false;
      sub?.remove();
    };
  }, []);
  return reduced;
}
