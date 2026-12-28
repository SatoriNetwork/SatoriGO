// Whether the phone asks for less motion (the site's prefers-reduced-motion): what moves then holds still.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, LayoutAnimation } from 'react-native';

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

/** When `key` changes, the change of height eases rather than snapping the page under it. */
export function useEase(key) {
  const reduced = useReducedMotion();
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) first.current = false;
    else if (!reduced) LayoutAnimation.configureNext(LayoutAnimation.create(250, 'easeInEaseOut', 'opacity'));
  }, [key, reduced]);
}
