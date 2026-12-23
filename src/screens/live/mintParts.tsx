// What the forms that make or change an asset share: the header, the fields they
// have in common, the review with its tick, password and send, and what came of it.

import { useState, type CSSProperties, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle, ChevronLeft, Clock, Minus, Plus, XCircle } from 'lucide-react';
import { Button } from '../../components/Button';
import { SyncStatusPill } from '../../components/SyncStatusPill';
import { PasswordField, TextField } from '../../components/TextField';
import { Toggle } from '../../components/Toggle';
import { useLiveStore } from '../../store/liveStore';
import { formatAmount } from '../../services/chain/amounts';
import { ipfsBytes } from '../../services/chain/assetIssue';
import {
  AssetLockedError, NoOwnerTokenError, NotInABlockError, NothingToChangeError, NotEnoughCoinError,
} from '../../services/chain/assetIssuePlan';
import { CoinSendHeldError } from '../../services/chain/unansweredSend';
import { sendReviewed, type IssueOutcome, type Reviewed } from './mintAsset';
import { useSuccessHaptic } from './useSuccessHaptic';
import { useSending } from './useSending';

export const evr = (sats: bigint) => `${formatAmount(sats, 8, { grouping: true })} EVR`;

/** Why no review could be opened, in words. `changing` is the asset being changed, when one is. */
export function buildProblem(err: unknown, changing?: string): string {
  const nothing = `Nothing was ${changing ? 'changed' : 'made'}.`;
  if (err instanceof NoOwnerTokenError) return `${err.token.slice(0, -1)} is no longer yours to change in this wallet. ${nothing}`;
  if (err instanceof AssetLockedError) return `${err.asset} is now fixed for good. ${nothing}`;
  if (err instanceof NotInABlockError) {
    return `A change to ${err.asset} is not in a block yet. ${nothing} Wait about a minute, then press Review again.`;
  }
  if (err instanceof NothingToChangeError) return `${changing} is already like that. ${nothing}`;
  if (err instanceof NotEnoughCoinError) {
    return `Not enough EVR. This needs ${evr(err.burnSats + err.feeSats)}: ${evr(err.burnSats)} that is destroyed and a network fee of ${evr(err.feeSats)}. You have ${evr(err.haveSats)}, so ${evr(err.missingSats)} is missing.`;
  }
  const message = err instanceof Error ? err.message : String(err);
  if (message === 'ipfs-unreadable') return 'The IPFS text cannot be stored. Correct it or clear it.';
  if (message === 'wallet-changed') return `The wallet or network changed. ${nothing} Start again.`;
  if (message === 'input-verify-failed' || message === 'input-value-mismatch') {
    return `Your EVR could not be checked against the network. ${nothing} Try again in a moment.`;
  }
  // A change's form holds to these by what its page read: from the plan, they mean the asset has moved since.
  if (changing && /^(Decimal places|The amount has more decimal places|The most there can be)/.test(message)) {
    return `${changing} is not as it was when this page opened. ${nothing} Go back to see it as it is now.`;
  }
  if (message === 'unknown-asset' || message === 'asset-lookup-failed') {
    return `The network did not say how this asset stands. ${nothing} Try again in a moment.`;
  }
  return `This could not be prepared. ${nothing} (${message})`;
}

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

/** What is wrong with the IPFS text typed; null for one that can be stored, and for none. */
export function ipfsProblem(text: string): string | null {
  const typed = text.trim();
  return typed !== '' && ipfsBytes(typed) === null
    ? 'This is not an IPFS hash that starts with Qm, nor a transaction ID of 64 characters. Correct it or clear it.'
    : null;
}

export function IpfsField({ value, onChange, hint }: { value: string; onChange(text: string): void; hint: string }) {
  return (
    <TextField
      label="IPFS hash or transaction ID (optional)"
      placeholder="Qm..."
      value={value}
      onChange={(e) => onChange(e.target.value)}
      autoCapitalize="off"
      autoCorrect="off"
      autoComplete="off"
      spellCheck={false}
      testId="live-mint-ipfs"
      error={ipfsProblem(value) ?? undefined}
      hint={hint}
    />
  );
}

/** `least` is what an asset has today: places can only be added. */
export function DecimalPlaces({ units, least = 0, onChange }: { units: number; least?: number; onChange(units: number): void }) {
  return (
    <div className="list-row" style={{ marginBottom: 10 }}>
      <span className="row-main">
        <span className="row-title">Decimal places</span>
        <span className="row-desc">
          {units === 0 ? 'Whole ones only' : `One can be split down to ${formatAmount(10n ** BigInt(8 - units), 8)}`}
        </span>
      </span>
      <button
        type="button"
        className="icon-btn"
        aria-label="Fewer decimal places"
        disabled={units <= least}
        onClick={() => onChange(units - 1)}
        data-testid="live-mint-units-less"
      >
        <Minus size={16} />
      </button>
      <span data-testid="live-mint-units" style={{ minWidth: 18, textAlign: 'center', fontWeight: 600 }}>
        {units}
      </span>
      <button
        type="button"
        className="icon-btn"
        aria-label="More decimal places"
        disabled={units === 8}
        onClick={() => onChange(units + 1)}
        data-testid="live-mint-units-more"
      >
        <Plus size={16} />
      </button>
    </div>
  );
}

export function ChangeableRow({ checked, onChange }: { checked: boolean; onChange(checked: boolean): void }) {
  return (
    <div className="list-row" style={{ marginBottom: 10 }}>
      <span className="row-main">
        <span className="row-title">Can be changed later</span>
        <span className="row-desc">
          {checked ? 'You can make more of it later' : 'Fixed for good: no more can ever be made'}
        </span>
      </span>
      <Toggle checked={checked} onChange={onChange} label="Can be changed later" testId="live-mint-reissuable" />
    </div>
  );
}

export function SumRow({
  label,
  testId,
  valueClass = 'sum-val',
  valueStyle,
  children,
}: {
  label: string;
  testId?: string;
  valueClass?: string;
  valueStyle?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div className="sum-row" data-testid={testId}>
      <span className="sum-key">{label}</span>
      <span className={valueClass} style={valueStyle}>{children}</span>
    </div>
  );
}

/** The review's card: the rows of what is asked, then what it destroys and costs. `after` are rows below those. */
export function ReviewCard({
  burnSats,
  feeSats,
  after,
  children,
}: {
  burnSats: bigint;
  feeSats: bigint;
  after?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="card solid" style={{ marginBottom: 14 }}>
      <div className="summary-table">
        {children}
        <SumRow label="Destroyed for good" testId="live-mint-review-burn" valueStyle={{ color: 'var(--danger)' }}>
          {evr(burnSats)}
        </SumRow>
        <SumRow label="Network fee" testId="live-mint-review-fee">{evr(feeSats)}</SumRow>
        {after}
      </div>
    </div>
  );
}

/**
 * A plan's review and the last tap: the tick, the password, the send. Back is
 * held while a send is out. `children` is what is asked, under the warning.
 */
export function IssueReview({
  reviewed,
  warning,
  action,
  onBack,
  onSent,
  children,
}: {
  reviewed: Reviewed;
  warning: ReactNode;
  /** What the last button says. */
  action: string;
  onBack(): void;
  onSent(outcome: IssueOutcome): void;
  children: ReactNode;
}) {
  const arm = useLiveStore((s) => s.arm);
  const broadcast = useLiveStore((s) => s.broadcast);
  const verifyPassword = useLiveStore((s) => s.verifyPassword);
  const requirePasswordToSend = useLiveStore((s) => s.requirePasswordToSend);
  const wallets = useLiveStore((s) => s.wallets);
  const activeWalletId = useLiveStore((s) => s.activeWalletId);
  const activeWallet = wallets.find((w) => w.id === activeWalletId);
  // The same two settings as Send: a wallet that asks no password, and the tick.
  const requirePassword =
    requirePasswordToSend && !((activeWallet?.passwordless ?? false) || (activeWallet?.noSendPassword ?? false));
  const askConfirmTick = requirePasswordToSend;

  const [ticked, setTicked] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const { sending, send } = useSending();
  const [sendError, setSendError] = useState('');
  const burn = evr(reviewed.plan.burnSats);

  const handleSend = async () => {
    setSendError('');
    setPasswordError('');
    if (requirePassword && !(await verifyPassword(password))) {
      setPasswordError('Incorrect password');
      return;
    }
    try {
      onSent(await sendReviewed(reviewed, { arm, broadcast }));
    } catch (err) {
      // Nothing was sent: an earlier send holds this one up (the wallet's own words), or the name check failed.
      setSendError(
        err instanceof CoinSendHeldError
          ? err.message
          : 'The name could not be checked just now, so nothing was sent. Try again in a moment.',
      );
    }
  };

  return (
    <div className="app-frame screen-enter">
      <Header title="Review" onBack={onBack} held={sending} />
      <div className="app-content send-pinned" data-testid="live-mint-review">
        <div className="send-scroll">
          <div className="banner warning" style={{ marginBottom: 14 }}>
            <AlertTriangle size={14} />
            {warning}
          </div>
          {children}
        </div>
        <div className="send-cta">
          {askConfirmTick && (
            <div className="card" style={{ marginBottom: 14 }}>
              <div
                role="checkbox"
                aria-checked={ticked}
                tabIndex={0}
                data-testid="live-mint-tick"
                onClick={() => setTicked(!ticked)}
                onKeyDown={(e) => {
                  if (e.key === ' ' || e.key === 'Enter') {
                    e.preventDefault();
                    setTicked(!ticked);
                  }
                }}
                style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}
              >
                <div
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
                <span style={{ fontSize: 12, lineHeight: 1.5 }}>
                  I understand that {burn} is destroyed for good and cannot be returned.
                </span>
              </div>
            </div>
          )}
          {requirePassword && (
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
                testId="live-mint-password"
                enterClicks="live-mint-send"
                error={passwordError || undefined}
              />
            </div>
          )}
          {sendError && (
            <div className="banner danger" style={{ marginBottom: 14 }} data-testid="live-mint-send-error">
              {sendError}
            </div>
          )}
          <div style={{ display: 'flex', gap: 9 }}>
            <Button variant="secondary" onClick={onBack} disabled={sending}>Back</Button>
            <Button
              block
              variant="danger"
              disabled={askConfirmTick && !ticked}
              loading={sending}
              onClick={() => void send(handleSend)}
              data-testid="live-mint-send"
            >
              {action}
            </Button>
          </div>
          {sending && (
            <p className="text-faint" data-testid="live-mint-sending" style={{ fontSize: 11.5, margin: '10px 2px 0' }}>
              Sending. Keep this open: it can take a few minutes when the network is slow.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/** What came of the send, one of three things. The words of what was asked are the caller's. */
export function IssueResult({
  title,
  outcome,
  made,
  notMade,
  unknown,
  onBack,
  onChangeIt,
}: {
  title: string;
  outcome: IssueOutcome;
  /** The heading and what to expect, over the transaction's id. */
  made: ReactNode;
  /** The heading when nothing happened. */
  notMade: string;
  /** What is said under "Not known yet". */
  unknown: ReactNode;
  onBack(): void;
  onChangeIt(): void;
}) {
  useSuccessHaptic(outcome.kind === 'made');
  return (
    <div className="app-frame screen-enter">
      <Header title={title} onBack={onBack} />
      <div className="app-content">
        <div className="result-screen" data-testid={`live-mint-result-${outcome.kind}`}>
          {outcome.kind === 'made' && (
            <>
              <div className="result-icon success"><CheckCircle size={32} /></div>
              {made}
              <div className="card" style={{ marginTop: 16, width: '100%', textAlign: 'left' }}>
                <div className="section-label" style={{ marginTop: 0 }}>Transaction ID</div>
                <span className="mono" style={{ fontSize: 11, wordBreak: 'break-all', color: 'var(--text-dim)' }}>
                  {outcome.txid}
                </span>
              </div>
            </>
          )}
          {outcome.kind === 'not-made' && (
            <>
              <div className="result-icon error"><XCircle size={32} /></div>
              <h3>{notMade}</h3>
              <p data-testid="live-mint-nothing-burned">Nothing was destroyed and no fee was paid.</p>
              <p>
                {outcome.why === 'name-taken' && 'Someone else took this name first. Choose another name.'}
                {outcome.why === 'wallet-changed' && 'The wallet or network changed after the review.'}
                {outcome.why === 'not-in-a-block' &&
                  'Its making, or the last change to it, is not in a block yet. Wait for the next block, about a minute, then try again.'}
                {outcome.why === 'refused' && 'The network refused it.'}
              </p>
              {outcome.why === 'refused' && outcome.words && (
                <p className="mono" style={{ fontSize: 10.5, wordBreak: 'break-word' }} data-testid="live-mint-refused-words">
                  {outcome.words}
                </p>
              )}
            </>
          )}
          {outcome.kind === 'unknown' && (
            <>
              <div className="result-icon" style={{ background: 'var(--warning-bg)', color: 'var(--warning)' }}>
                <Clock size={32} />
              </div>
              <h3>Not known yet</h3>
              {unknown}
            </>
          )}
          {outcome.kind === 'not-made' && outcome.why !== 'wallet-changed' && (
            <Button block variant="secondary" onClick={onChangeIt} style={{ marginTop: 20 }} data-testid="live-mint-change">
              Change it
            </Button>
          )}
          <Button block onClick={onBack} style={{ marginTop: outcome.kind === 'not-made' ? 9 : 20 }} data-testid="live-mint-done">
            Done
          </Button>
        </div>
      </div>
    </div>
  );
}
