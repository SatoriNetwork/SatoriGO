// The parts every shared wallet screen is drawn with: the frame, a banner, a row of a summary, what an address is
// called here, and the confirm step with the tick and the password a send asks for.

import { Children, useState, type ReactNode } from 'react';
import { AlertTriangle, ChevronLeft, Info } from 'lucide-react';
import { Button } from '../../../components/Button';
import { SendFinalNotice } from '../../../components/SendFinalNotice';
import { PasswordField } from '../../../components/TextField';
import { useLiveStore } from '../../../store/liveStore';
import { sameAddress } from '../../../store/safePayments';
import { LiveNav } from '../LiveNav';
import type { useSending } from '../useSending';

export const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
export const ZERO_RE = /^0x0{40}$/i;

/** The part of a row that opens it, its small buttons apart: a button with none of a button's own look. */
export const OPEN = {
  flex: 1,
  minWidth: 0,
  padding: 0,
  border: 0,
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
} as const;

/** What an address is called in this wallet, or null. */
export function useNameOf() {
  const wallets = useLiveStore((s) => s.wallets);
  const contacts = useLiveStore((s) => s.addressBook);
  return (address: string): string | null =>
    wallets.find((w) => w.address && sameAddress(w.address, address))?.name ??
    contacts.find((c) => sameAddress(c.address, address))?.label ??
    null;
}

/** Said wherever a shared wallet's address is given out to be paid into. */
export const onlyOn = (network: string) =>
  `Only on ${network}: the same address on another network is not this shared wallet, and money sent there can be lost.`;

export function Banner({ tone, testId, children }: { tone: 'info' | 'warning' | 'danger'; testId?: string; children: ReactNode }) {
  return (
    <div className={`banner ${tone}`} data-testid={testId} style={{ alignItems: 'flex-start', marginBottom: 10 }}>
      {tone === 'info' ? <Info size={14} style={{ flexShrink: 0, marginTop: 2 }} /> : <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />}
      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{children}</span>
    </div>
  );
}

export function Row({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="sum-row" style={mono ? { gap: 8 } : undefined}>
      <span className="sum-key">{label}</span>
      <span className={mono ? 'sum-val mono' : 'sum-val'} style={{ overflowWrap: 'anywhere', ...(mono ? { fontSize: 11, letterSpacing: 0 } : {}) }}>
        {mono ? Children.map(children, halved) : children}
      </span>
    </div>
  );
}

/** An address too wide for its row breaks in the middle, never leaving a character or two by themselves. */
function halved(part: ReactNode) {
  if (typeof part !== 'string' || part.length < 34 || part.includes(' ')) return part;
  const at = Math.floor(part.length / 2) + 1;
  // A block of its own, so that after a name it takes the next line whole before it is broken.
  return <span style={{ display: 'inline-block', verticalAlign: 'top' }}>{part.slice(0, at)}<wbr />{part.slice(at)}</span>;
}

export function Frame({ title, onBack, held, right, children, rootRef, footer }: {
  title: string;
  onBack(): void;
  /** Something is out: the arrow waits for its answer, and with it the phone's Back. */
  held?: boolean;
  right?: ReactNode;
  children: ReactNode;
  rootRef?: React.RefObject<HTMLDivElement>;
  footer?: ReactNode;
}) {
  return (
    <div className="app-frame screen-enter" ref={rootRef}>
      <div className="sub-header">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Back" data-testid="live-safe-back" disabled={held}>
          <ChevronLeft size={20} />
        </button>
        <h2 style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</h2>
        {right ?? <span />}
      </div>
      {footer}
      <div className="app-content">{children}</div>
      <LiveNav />
    </div>
  );
}

// ---------------------------------------------------------------------------
// The confirm step, for a signature as for a send
// ---------------------------------------------------------------------------

export function Confirm({ act, label, rejecting, undone, blocked, onBack, onConfirm }: {
  /** The step's own, which holds its Back too. */
  act: ReturnType<typeof useSending>;
  label: string;
  rejecting?: boolean;
  /** What cannot be undone, when it is neither a payment nor a rejection. */
  undone?: string;
  blocked?: boolean;
  onBack(): void;
  onConfirm(): Promise<void>;
}) {
  const requirePasswordToSend = useLiveStore((s) => s.requirePasswordToSend);
  const verifyPassword = useLiveStore((s) => s.verifyPassword);
  const wallet = useLiveStore((s) => s.wallets.find((w) => w.id === s.activeWalletId));
  const needsPassword = requirePasswordToSend && !(wallet?.passwordless || wallet?.noSendPassword);
  const [armed, setArmed] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const final = undone ?? (rejecting ? 'A rejection that is sent cannot be undone.' : 'This moves real money and cannot be undone.');

  const go = async () => {
    setError('');
    if (needsPassword && !(await verifyPassword(password))) {
      setError('Incorrect password');
      return;
    }
    await onConfirm();
  };

  return (
    <>
      <div className="card" style={{ marginBottom: 14 }}>
        {requirePasswordToSend ? (
          <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer', fontSize: 12, lineHeight: 1.5 }}>
            <input type="checkbox" checked={armed} onChange={(e) => setArmed(e.target.checked)} data-testid="live-safe-arm" />
            <span>I understand. {final}</span>
          </label>
        ) : (
          <SendFinalNotice>{final}</SendFinalNotice>
        )}
      </div>
      {needsPassword && (
        <div style={{ marginBottom: 14 }}>
          <PasswordField
            label="Wallet password"
            showLabel="Show password"
            hideLabel="Hide password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setError('');
            }}
            placeholder="Enter your password to confirm"
            testId="live-safe-password"
            enterClicks="live-safe-confirm"
          />
          {error && (
            <span role="alert" data-testid="live-safe-password-error" style={{ fontSize: 11.5, color: 'var(--danger)', display: 'block', marginTop: 4 }}>
              {error}
            </span>
          )}
        </div>
      )}
      <div style={{ display: 'flex', gap: 9 }}>
        <Button variant="secondary" onClick={onBack} disabled={act.sending}>Back</Button>
        <Button
          block
          variant="danger"
          disabled={blocked || (requirePasswordToSend && !armed)}
          loading={act.sending}
          onClick={() => void act.send(go)}
          data-testid="live-safe-confirm"
        >
          {label}
        </Button>
      </div>
    </>
  );
}
