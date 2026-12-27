// What a page takes from the frame it stands in (README, "The frame"). A page drawn alone, as in a test, gets the
// defaults here.
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { subscribe } from '../parts/reactive.js';
import { state } from '../parts/state.js';
import { createTrail, goBack } from './back.js';

/** One section's frame. `onSecret(on)` is told as a secret comes on the screen and leaves it. */
export function createFrame({ onSecret = () => {} } = {}) {
  const open = []; // what closes each thing a page has open, the latest last
  let secrets = 0;
  let returned = false; // the page coming onto the screen is one Back returned to
  const trail = createTrail();
  return {
    closes(close) {
      open.push(close);
      return () => {
        const at = open.lastIndexOf(close);
        if (at >= 0) open.splice(at, 1);
      };
    },
    /** The page on the screen, told at each change: Back returns along these. */
    at: trail.on,
    /** Android's Back. False: it is the wallet's. */
    back(state, a) {
      const from = state.tab;
      const taken = goBack(open, trail, state, a);
      returned = state.tab !== from;
      return taken;
    },
    claimSecret() {
      if (++secrets === 1) onSecret(true);
      return () => {
        if (--secrets === 0) onSecret(false);
      };
    },
    /** Whether the page now coming onto the screen starts at its top: all do but one Back returns to. */
    fresh() {
      const was = returned;
      returned = false;
      return !was;
    },
  };
}

export const FrameContext = createContext(createFrame());
/** null outside a frame. */
export const DarkContext = createContext(null);
/** Whether the page is the one on the screen: a page left is kept, hidden, with what was typed in it. */
export const ShownContext = createContext(true);
/** Scrolls the page to one of its views. */
export const ScrollContext = createContext(() => {});

export const useDark = () => useContext(DarkContext) ?? false;

/** A heading's face, the logo's, spread into its style. Android finds it by both: at a weight under 700 it takes the
 *  phone's own face. The file is in the app's assets/fonts, the site's 900 as TrueType, its licence beside it. */
export const HEADING_FONT = { fontFamily: 'ZenMaruGothic', fontWeight: '900' };

/** While `open`, Android's Back calls `close`. */
export function useBack(open, close) {
  const frame = useContext(FrameContext);
  const shown = useContext(ShownContext);
  const latest = useRef(close);
  useEffect(() => void (latest.current = close));
  useEffect(() => (open && shown ? frame.closes(() => latest.current()) : undefined), [frame, open, shown]);
}

/** While `on`, a secret is on the page: the window is kept from screenshots. */
export function useSecret(on) {
  const frame = useContext(FrameContext);
  const shown = useContext(ShownContext);
  useEffect(() => (on && shown ? frame.claimSecret() : undefined), [frame, on, shown]);
}

// The section of a page asked for is `state.section`, written by the app's `go` whoever called it: a screen, or the
// logic's own, as for Home's card. The frame reads it there.
const useAsked = () => useSyncExternalStore(subscribe, () => state.section);

/**
 * A `Fold`'s `open` and `onToggle`, for one that is a section or holds some: asking for one of `ids` opens it.
 * `const advanced = useFold('relays', 'base')`, then `<Fold {...advanced}>` around the sections of those names.
 */
export function useFold(...ids) {
  const [open, setOpen] = useState(false);
  const asked = useAsked();
  const shown = useContext(ShownContext);
  const wanted = shown && ids.includes(asked);
  useEffect(() => void (wanted && setOpen(true)), [wanted]);
  return { open, onToggle: setOpen };
}

/** A part of a page that `a.go(page, id)` scrolls to. */
export function Section({ id, style, children }) {
  const view = useRef(null);
  const asked = useAsked();
  const shown = useContext(ShownContext);
  const scroll = useContext(ScrollContext);
  useEffect(() => {
    if (!shown || asked !== id) return;
    state.section = ''; // answered: asked for again, it is a change again
    scroll(view.current);
  }, [asked, id, shown, scroll]);
  return <View ref={view} style={style} collapsable={false}>{children}</View>;
}
