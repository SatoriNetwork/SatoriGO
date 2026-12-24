// A page's header, and the review: the last page before money moves. It is written once. What is shown
// on it and what a press does are the caller's: an asset made or changed (mintParts.tsx), a payment
// channel or a shared wallet's payment (channelParts.tsx). What is asked before the money moves, and the card
// of the tick, a shared wallet on Base reads too (safe/parts.tsx).

import { useRef, useState, type ReactNode } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Button } from '../../components/Button';
import { SendFinalNotice } from '../../components/SendFinalNotice';
import { SyncStatusPill } from '../../components/SyncStatusPill';
import { PasswordField } from '../../components/TextField';
import { useLiveStore } from '../../store/liveStore';
import { useSending } from './useSending';

export function Header({ title, onBack, pill, held }: { title: string; onBack(): void; pill?: boolean; held?: boolean }) {
  return (
    <div className="sub-header">
      <button type="button" className="icon-btn" onClick={onBack} aria-label="Back" disabled={held}>
        <ChevronLeft size={20} />
      </button>
      <h2>{title}</h2>
      {pill ? <SyncStatusPill compact /> : <span />}
    </div>
  );
}

/** What is asked before money moves, as Send asks it: the tick unless "Require password to send" is off, and then
 *  the password too, unless this wallet sends without one. */
export function useSendAsks() {
  const requirePasswordToSend = useLiveStore((s) => s.requirePasswordToSend);
  const verifyPassword = useLiveStore((s) => s.verifyPassword);
  const wallet = useLiveStore((s) => s.wallets.find((w) => w.id === s.activeWalletId));
  const askPassword = requirePasswordToSend && !(wallet?.passwordless || wallet?.noSendPassword);
  return {
    askTick: requirePasswordToSend,
    askPassword,
    /** Whether the act may go on with what was typed. Anything will do where no password is asked. */
    passes: async (typed: string) => !askPassword || (await verifyPassword(typed)),
  };
}

/** The card above the last button: the tick to make, or the same said plainly where none is asked. */
export function AgreeCard({ ask, ticked, onTick, agree, notice, testId }: {
  ask: boolean;
  ticked: boolean;
  onTick(ticked: boolean): void;
  /** The words beside the tick, and the ones said where there is none. */
  agree: string;
  notice: string;
  testId: string;
}) {
  return (
    <div className="card" style={{ marginBottom: 14 }}>
      {ask ? (
        <div
          role="checkbox"
          aria-checked={ticked}
          tabIndex={0}
          data-testid={testId}
          onClick={() => onTick(!ticked)}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              onTick(!ticked);
            }
          }}
          style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}
        >
          {/* The box is for the eye: a screen reader is told the state, and the words alone name it. */}
          <div
            aria-hidden
            style={{
              width: 18,
              height: 18,
              borderRadius: 5,
              border: `2px solid ${ticked ? 'var(--danger)' : 'var(--border-strong)'}`,
              background: ticked ? 'var(--danger-bg)' : 'transparent',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              marginTop: 1,
              transition: 'all 0.15s',
            }}
          >
            {ticked && <span style={{ color: 'var(--danger)', fontSize: 11, fontWeight: 700 }}>✓</span>}
          </div>
          <span style={{ fontSize: 12, lineHeight: 1.5 }}>{agree}</span>
        </div>
      ) : (
        <SendFinalNotice>{notice}</SendFinalNotice>
      )}
    </div>
  );
}

/** What a review asks, and what its press does. */
export interface Asked {
  /** The words of the tick, and the same said plainly where no tick is asked. */
  agree: string;
  notice: string;
  /** What the last button says. */
  action: string;
  /** What is said while the act is out, where it is not a sending. */
  working?: string;
  onBack(): void;
  /** Answers what stopped it, to be shown on the review with the way to try again, or null when the screen has
   *  moved on. */
  act(): Promise<string | null>;
}

/**
 * The review of an act, and the only way to it: `act` runs once the tick and the password are given
 * as Send asks them, the wallet armed for that one try and disarmed after it. `children` is what is
 * reviewed. `prefix` begins its test ids.
 */
export function ReviewPage({ prefix, agree, notice, action, working = 'Sending. Keep this open: it can take a few minutes when the network is slow.', onBack, act, children }:
  Asked & { prefix: 'live-mint' | 'live-channel'; children: ReactNode }) {
  const arm = useLiveStore((s) => s.arm);
  const { askTick, askPassword, passes } = useSendAsks();

  const [ticked, setTicked] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const { sending, send } = useSending();
  const [error, setError] = useState('');
  // An act runs once, unless it answers what stopped it: a tap can come before the screen has moved on.
  const ran = useRef(false);

  const handleAct = () =>
    send(async () => {
      if (ran.current) return;
      setError('');
      setPasswordError('');
      if (!(await passes(password))) {
        setPasswordError('Incorrect password');
        return;
      }
      try {
        arm(true);
        ran.current = true;
        const stopped = await act();
        if (stopped !== null) {
          ran.current = false;
          setError(stopped);
        }
      } finally {
        arm(false);
      }
    });

  return (
    <div className="app-frame screen-enter">
      {/* An act that is out is waited for: leaving would lose what came of it. */}
      <Header title="Review" onBack={onBack} held={sending} />
      <div className="app-content send-pinned" data-testid={`${prefix}-review`}>
        <div className="send-scroll">{children}</div>
        <div className="send-cta">
          <AgreeCard ask={askTick} ticked={ticked} onTick={setTicked} agree={agree} notice={notice} testId={`${prefix}-tick`} />
          {askPassword && (
            <div style={{ marginBottom: 14 }}>
              <PasswordField
                label="Wallet password"
                showLabel="Show password"
                hideLabel="Hide password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setPasswordError('');
                }}
                placeholder="Enter your password to confirm"
                testId={`${prefix}-password`}
                enterClicks={`${prefix}-send`}
                error={passwordError || undefined}
              />
            </div>
          )}
          {error && (
            <div className="banner danger" style={{ marginBottom: 14 }} data-testid={`${prefix}-send-error`}>
              {error}
            </div>
          )}
          <div style={{ display: 'flex', gap: 9 }}>
            <Button variant="secondary" onClick={onBack} disabled={sending}>Back</Button>
            <Button block variant="danger" disabled={askTick && !ticked} loading={sending} onClick={handleAct} data-testid={`${prefix}-send`}>
              {action}
            </Button>
          </div>
          {sending && (
            <p className="text-faint" data-testid={`${prefix}-sending`} style={{ fontSize: 11.5, margin: '10px 2px 0' }}>
              {working}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
