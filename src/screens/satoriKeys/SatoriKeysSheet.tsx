// The wallet's question, asked once for an account: turn Satori on for it? Yes has the wallet make the
// account's two Satori keys and keep them on the phone, so the words say that and what it does not allow.
// Drawn as a site's Connect is (DappApprovalEvm): a screen of its own, answered by its two buttons,
// the phone's Back standing for the no, and a yes that takes no press in its first second.

import { ShieldCheck } from 'lucide-react';
import { Button } from '../../components/Button';
import { useFirstSecond } from '../dapp/useFirstSecond';

/** For an open account that Satori cannot use. */
export const NEEDS_BASE = 'Satori needs an account with Base. Open one, then come back.';

export interface SatoriKeysSheetProps {
  /** The account's name and address. */
  name: string;
  address: string;
  /** The yes is being carried out: neither button, nor Back, answers. */
  busy: boolean;
  /** Why the last yes did not work, or nothing. */
  error: string;
  onYes(): void;
  onNo(): void;
}

function shortAddress(address: string): string {
  return `${address.slice(0, 10)}…${address.slice(-8)}`;
}

export function SatoriKeysSheet({ name, address, busy, error, onYes, onNo }: SatoriKeysSheetProps) {
  const yesArmed = useFirstSecond(true, address);
  const words = { fontSize: 12.5, lineHeight: 1.5, margin: '0 2px 10px', flexShrink: 0 };

  return (
    <div className="app-frame screen-enter" data-testid="satori-keys-sheet" data-back-held={busy}>
      <div className="sub-header">
        <span style={{ width: 32 }} />
        <h2 style={{ flex: 1 }}>Satori</h2>
        <span style={{ width: 32 }} />
      </div>
      <div className="app-content" style={{ display: 'flex', flexDirection: 'column' }}>
        <h3 style={{ fontSize: 15, margin: '0 2px 10px', flexShrink: 0 }}>Turn Satori on for this account?</h3>
        <div className="card solid" style={{ marginBottom: 10, flexShrink: 0 }}>
          <div className="summary-table">
            <div className="sum-row">
              <span className="sum-key">Account</span>
              <span className="sum-val">{name}</span>
            </div>
            <div className="sum-row">
              <span className="sum-key">Address</span>
              <span className="sum-val mono" style={{ fontSize: 11 }}>{shortAddress(address)}</span>
            </div>
          </div>
        </div>
        <p className="text-dim" style={words}>
          Satori makes two keys of its own from this account, so they come back when you restore your wallet.
        </p>
        <p className="text-dim" style={words}>
          They stay on this phone, so Satori can predict while the app is closed.
        </p>
        <p className="text-dim" style={words}>
          This does not let Satori move the money in your wallet.
        </p>
        {error && (
          <div className="banner danger" style={{ margin: '0 0 10px', flexShrink: 0 }} role="alert">
            {error}
          </div>
        )}
        <div style={{ display: 'flex', gap: 10, marginTop: 4, flexShrink: 0 }}>
          <Button block variant="secondary" data-phone-back disabled={busy} onClick={onNo}>
            Not now
          </Button>
          <Button block loading={busy} icon={<ShieldCheck size={16} />} disabled={!yesArmed} onClick={onYes}>
            Turn on
          </Button>
        </div>
      </div>
    </div>
  );
}

/** A word of Satori's over the app, and its one button. */
function SatoriWord({ testId, kind, words, onClose }: { testId: string; kind: 'info' | 'warning'; words: string; onClose(): void }) {
  return (
    <div className="app-frame screen-enter" data-testid={testId}>
      <div className="sub-header">
        <span style={{ width: 32 }} />
        <h2 style={{ flex: 1 }}>Satori</h2>
        <span style={{ width: 32 }} />
      </div>
      <div className="app-content">
        <div className={`banner ${kind}`} style={{ marginBottom: 10 }}>
          {words}
        </div>
        <Button block variant="secondary" data-phone-back onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}

/** The open account has no Base and Satori has nothing else to show. */
export function SatoriNeedsBase({ onClose }: { onClose(): void }) {
  return <SatoriWord testId="satori-keys-sheet" kind="warning" words={NEEDS_BASE} onClose={onClose} />;
}

/** A transaction that went out after Satori had stopped waiting for it: only the wallet can say so. */
export function SatoriSent({ onClose }: { onClose(): void }) {
  const words = 'Sent. Satori had stopped waiting for it, so look for it in your wallet\'s activity.';
  return <SatoriWord testId="satori-sent" kind="info" words={words} onClose={onClose} />;
}
