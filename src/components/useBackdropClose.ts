import { useRef, type MouseEvent, type PointerEvent } from 'react';

/** For an overlay whose backdrop closes its box: spread on the overlay. It
 *  closes only on a tap that began on the backdrop too. A finger that went down
 *  on a row inside can come up on the backdrop when the page moves under it (the
 *  phone's keyboard leaving lowers a bottom sheet), and that must not close the
 *  box with nothing chosen. A finger that turns into a scroll never clicks, so
 *  it is forgotten: the next click, the phone's Back's among them, is its own. */
export function useBackdropClose(onClose: () => void) {
  const beganInside = useRef(false);
  return {
    onPointerDown: (e: PointerEvent) => {
      beganInside.current = e.target !== e.currentTarget;
    },
    onPointerCancel: () => {
      beganInside.current = false;
    },
    onClick: (e: MouseEvent) => {
      const inside = beganInside.current;
      beganInside.current = false;
      if (!inside && e.target === e.currentTarget) onClose();
    },
  };
}
