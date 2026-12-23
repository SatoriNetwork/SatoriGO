import { useRef, useState } from 'react';

/** One sending at a time. `sending` is true from the press, the password check included, till its answer is on the
 *  screen: the Confirm that calls `send` shows it as busy, and the screen's Backs are disabled by it, which holds
 *  the phone's Back (services/phoneGestures.ts) and the bottom tabs (LiveNav) too. Leaving meanwhile would lose
 *  what came of the payment. */
export function useSending() {
  const [sending, setSending] = useState(false);
  // State only reaches the button on the next render: a double tap is faster.
  const started = useRef(false);
  const send = async (run: () => Promise<void>): Promise<void> => {
    if (started.current) return;
    started.current = true;
    setSending(true);
    try {
      await run();
    } finally {
      started.current = false;
      setSending(false);
    }
  };
  return { sending, send };
}
