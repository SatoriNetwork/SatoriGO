// What the forms that make or change an asset share: the fields they have in
// common, what their review shows, and what came of it.

import type { CSSProperties, ReactNode } from 'react';
import { AlertTriangle, CheckCircle, Clock, Minus, Plus, XCircle } from 'lucide-react';
import { Button } from '../../components/Button';
import { TextField } from '../../components/TextField';
import { Toggle } from '../../components/Toggle';
import { useLiveStore } from '../../store/liveStore';
import { formatAmount } from '../../services/chain/amounts';
import { ipfsBytes, IssueProblemError } from '../../services/chain/assetIssue';
import { assetStep } from '../../services/chain/channel';
import {
  AssetLockedError, FEE_TOO_HIGH, IPFS_UNREADABLE, NoOwnerTokenError, NotInABlockError, NothingToChangeError,
  NotEnoughCoinError,
} from '../../services/chain/assetIssuePlan';
import { CoinSendHeldError } from '../../services/chain/unansweredSend';
import type { ReviewRow } from './channelParts';
import { sendReviewed, type IssueOutcome, type Reviewed } from './mintAsset';
import { Header, ReviewPage } from './pageParts';
import { useSuccessHaptic } from './useSuccessHaptic';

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
  // A rule of the chain. A change's form holds to them by what its page read: one from the plan means the asset has
  // moved since.
  if (err instanceof IssueProblemError) {
    return changing
      ? `${changing} is not as it was when this page opened. ${nothing} Go back to see it as it is now.`
      : `${err.message} ${nothing}`;
  }
  const message = err instanceof Error ? err.message : String(err);
  if (message === 'ipfs-unreadable') return IPFS_UNREADABLE;
  if (message === 'wallet-changed') return `The wallet or network changed. ${nothing} Start again.`;
  if (message === 'input-verify-failed' || message === 'input-value-mismatch') {
    return `Your EVR could not be checked against the network. ${nothing} Try again in a moment.`;
  }
  if (message === 'unknown-asset' || message === 'asset-lookup-failed') {
    return `The network did not say how this asset stands. ${nothing} Try again in a moment.`;
  }
  // Trying again cannot help here, so it is not left to read as the network's silence.
  if (message.startsWith('fee-too-high')) {
    return `${FEE_TOO_HIGH} ${nothing} Send larger amounts of EVR to this wallet first.`;
  }
  // What is not known is never printed: it is the code's own words.
  return `This could not be read from the network. ${nothing} Check your connection and try again.`;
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
          {units === 0 ? 'Whole ones only' : `One can be split down to ${formatAmount(assetStep(units), 8)}`}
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

/** The test ids these reviews give the lines of assetRows. */
const LINE_IDS: Record<string, string> = {
  makes: 'live-mint-review-name',
  'how-many': 'live-mint-review-amount',
  changes: 'live-change-review-name',
  now: 'live-change-review-now',
  more: 'live-change-review-more',
  after: 'live-change-review-after',
  units: 'live-mint-review-units',
  changeable: 'live-mint-review-change',
  owner: 'live-mint-review-owner',
  ipfs: 'live-mint-review-ipfs',
  burn: 'live-mint-review-burn',
  fee: 'live-mint-review-fee',
};

/** The review's card: what is made or changed and what it costs, line by line (assetRows). */
export function ReviewCard({ rows }: { rows: ReviewRow[] }) {
  return (
    <div className="card solid" style={{ marginBottom: 14 }}>
      <div className="summary-table">
        {rows.map((row) => (
          <SumRow
            key={row.id}
            label={row.name}
            testId={LINE_IDS[row.id]}
            valueClass={row.code ? 'sum-val mono' : undefined}
            valueStyle={row.code ? { fontSize: 11, wordBreak: 'break-all' } : row.id === 'burn' ? { color: 'var(--danger)' } : undefined}
          >
            {row.value}
          </SumRow>
        ))}
      </div>
    </div>
  );
}

/**
 * A plan's review: the warning, what is asked (`children`), and on the last tap
 * the send. See ReviewPage for what that tap needs.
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
  const broadcast = useLiveStore((s) => s.broadcast);
  const burn = evr(reviewed.plan.burnSats);

  const send = async () => {
    try {
      onSent(await sendReviewed(reviewed, broadcast));
      return null;
    } catch (err) {
      // Nothing was sent: an earlier send holds this one up (the wallet's own words), or the name check failed.
      return err instanceof CoinSendHeldError
        ? err.message
        : 'The name could not be checked just now, so nothing was sent. Try again in a moment.';
    }
  };

  return (
    <ReviewPage
      prefix="live-mint"
      agree={`I understand that ${burn} is destroyed for good and cannot be returned.`}
      notice={`This destroys ${burn} for good. It cannot be returned.`}
      action={action}
      onBack={onBack}
      act={send}
    >
      <div className="banner warning" style={{ marginBottom: 14 }}>
        <AlertTriangle size={14} />
        {warning}
      </div>
      {children}
    </ReviewPage>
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
              {/* The signed bytes are held, in memory, and handed over before this wallet's next send on the chain
                  (unansweredSend.ts): what was asked can still happen then. */}
              <p data-testid="live-mint-held-note">
                If it has not gone through, this wallet tries it again before it makes your next payment on Evrmore, for
                as long as the app stays open.
              </p>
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
