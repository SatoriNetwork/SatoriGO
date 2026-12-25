// WHEN WHAT THE PAGE WAS JUST TOLD TO SHOW IS ON THE SCREEN: two frames on. The first is asked for before the
// page is painted, the second only after that paint.

/** Runs `then` at the second frame from now. No frame comes while the page is hidden: this waits for one
 *  however long that takes, and what must not wait so long says so itself (chain/scryptDrawn.ts). */
export function onceDrawn(then: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(then));
}
