import type { ReactNode } from 'react';

/**
 * The plain line a confirm step shows in place of the "I understand" tick when
 * "Require password to send" is off: the same words, the same size, nothing to
 * click. The review above it is what the user confirms; the button sends.
 */
export function SendFinalNotice({ children }: { children: ReactNode }) {
  return (
    <p data-testid="live-send-notice" style={{ fontSize: 12, lineHeight: 1.5, margin: 0 }}>
      {children}
    </p>
  );
}
