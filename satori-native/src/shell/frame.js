// What a page takes from the frame it stands in (README, "The frame"). A page drawn alone, as in a test, gets the
// defaults here.
import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { goBack } from './back.js';

/** One section's frame. `onSecret(on)` is told as a secret comes on the screen and leaves it. */
export function createFrame({ onSecret = () => {} } = {}) {
  const open = []; // what closes each thing a page has open, the latest last
  const listeners = new Set();
  let secrets = 0;
  let wanted = ''; // the section last asked for, until it is scrolled to
  let asked = 0;
  return {
    closes(close) {
      open.push(close);
      return () => {
        const at = open.lastIndexOf(close);
        if (at >= 0) open.splice(at, 1);
      };
    },
    /** Android's Back. False: it is the wallet's. */
    back: (state, a) => goBack(open, state, a),
    claimSecret() {
      if (++secrets === 1) onSecret(true);
      return () => {
        if (--secrets === 0) onSecret(false);
      };
    },
    /** The app's actions as the pages get them: `go` also keeps the section it names, for that part of the page. */
    actions: (a) => ({
      ...a,
      go(where, section = '') {
        wanted = section;
        asked++;
        a.go(where, section);
        for (const listener of [...listeners]) listener();
      },
    }),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    asked: () => asked,
    /** Whether `id` is the section asked for: answered yes once. */
    take(id) {
      if (wanted !== id) return false;
      wanted = '';
      return true;
    },
  };
}

export const FrameContext = createContext(createFrame());
export const DarkContext = createContext(false);
/** Whether the page is the one on the screen: a page left is kept, hidden, with what was typed in it. */
export const ShownContext = createContext(true);
/** Scrolls the page to one of its views. */
export const ScrollContext = createContext(() => {});

export const useDark = () => useContext(DarkContext);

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

/** A part of a page that `a.go(page, id)` scrolls to. */
export function Section({ id, style, children }) {
  const view = useRef(null);
  const frame = useContext(FrameContext);
  const asked = useSyncExternalStore(frame.subscribe, frame.asked);
  const shown = useContext(ShownContext);
  const scroll = useContext(ScrollContext);
  useEffect(() => {
    if (shown && frame.take(id)) scroll(view.current);
  }, [frame, id, asked, shown, scroll]);
  return <View ref={view} style={style} collapsable={false}>{children}</View>;
}
