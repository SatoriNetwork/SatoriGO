// SATORI on the keys of the account's Evrmore addresses, brought to this account: what Rewards says of
// it (SatoriOnEvrmore), and the review, the run and its end (LiveSatoriSweep). What is found is
// store/satoriAllotments.ts, what is planned and sent store/satoriSweep.ts; the confirm step is that of a claim
// (LiveRewards.tsx).
//
// It is written for a person who moved here from the old app and sees less SATORI than they had.

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle, ChevronLeft, Info } from 'lucide-react';
import { Button } from '../../components/Button';
import { CopyButton } from '../../components/CopyButton';
import { PasswordField } from '../../components/TextField';
import { SendFinalNotice } from '../../components/SendFinalNotice';
import { formatAmount, formatListAmount } from '../../services/chain/amounts';
import { EVRMORE_MAINNET } from '../../services/chain/chainParams';
import { activeEvmChain, useLiveStore, walletsOnChain } from '../../store/liveStore';
import type { SatoriAllotments } from '../../store/satoriAllotments';
import { magicSatoriRead } from '../../services/magicUsed';
import { NO_SATORI_LEFT, formatFeeUp } from '../../store/satoriSweep';
import { LiveNav } from './LiveNav';
import { useSending } from './useSending';
import { apartFromNamesake, nameList } from './walletGroups';

export const SATORI_DECIMALS = 18;
const someAddresses = (n: number) => `${n} of your Evrmore addresses`;

/** What to call each Evrmore wallet that owed its scan at the last read (`unscanned`) and is still in the list. One
 *  removed since does not count: its addresses are not looked at, so nothing is said of it. */
function useOwing(unscanned: readonly string[]): string[] {
  const there = walletsOnChain(useLiveStore((s) => s.wallets), EVRMORE_MAINNET.chainId);
  return there.filter((w) => unscanned.includes(w.id)).map((w) => `"${w.name}"${apartFromNamesake(w, there)}`);
}

/** Said while such a wallet is there: not every address of these words is known yet, so a sum, or an end, may be of
 *  a part of them only. */
function NotAllKnown({ owing }: { owing: readonly string[] }) {
  return (
    <>
      Not all your Evrmore addresses are known yet, so some SATORI may not show here. Open {nameList(owing)} on
      Evrmore, let {owing.length > 1 ? 'each' : 'it'} finish syncing, then look here again.
    </>
  );
}

/** On Rewards: how much is there, and the way to it. Nothing at all where every address was read and is empty
 *  and no Evrmore wallet of the words owes its scan.
 *  `keyBelow` is the address of the old Evrmore key where Rewards shows its section too: what of it is in
 *  the sum is said, so that nobody takes it for more SATORI. */
export function SatoriOnEvrmore({ allotments, keyBelow, onBring }: { allotments: SatoriAllotments; keyBelow?: string; onBring(): void }) {
  const { places, unread } = allotments;
  const owing = useOwing(allotments.unscanned);
  const found = places.filter((p) => p.outcome === 'something');
  const amountBase = found.reduce((sum, p) => sum + (p.claimableBase ?? 0n) + (p.heldBase ?? 0n), 0n);
  const keyInSum = found.some((p) => p.address === keyBelow && p.claimableBase !== null && p.heldBase !== null);
  // Home's line about it (MagicSatoriLine) ends here, but not while a wallet owes its scan: nothing
  // else would tell of what the scan finds.
  const what = owing.length > 0 ? null : found.length > 0 ? 'shown' : unread === 0 ? 'empty' : null;
  useEffect(() => {
    if (!what) return;
    const account = useLiveStore.getState().wallets.find((w) => w.address === allotments.mainAddress);
    void magicSatoriRead(account?.seedGroup ?? allotments.mainAddress, what);
  }, [what, allotments.mainAddress]);
  if (found.length === 0 && unread === 0 && owing.length === 0) return null;
  return (
    <div data-testid="live-sweep-card" style={{ marginBottom: 16 }}>
      <div className="section-label" style={{ marginTop: 0 }}>On your Evrmore addresses</div>
      {found.length > 0 && (
        <div className="card solid">
          <div style={{ fontWeight: 700, fontSize: 18, overflowWrap: 'anywhere' }} data-testid="live-sweep-found">
            {formatListAmount(amountBase, SATORI_DECIMALS)} SATORI
          </div>
          <div className="text-dim" style={{ fontSize: 12, lineHeight: 1.5, margin: '4px 0 12px' }}>
            It is yours, on {someAddresses(found.length)}. Bring it to this account to use it.
            {keyInSum && ' The airdrop and balance of the old Evrmore key below are in this sum.'}
          </div>
          <Button block onClick={onBring} data-testid="live-sweep-open">
            Bring it here
          </Button>
        </div>
      )}
      {unread > 0 && (
        <div className="text-dim" style={{ fontSize: 11.5, lineHeight: 1.5, marginTop: 8 }} data-testid="live-sweep-card-unread">
          {someAddresses(unread)} could not be read just now, so {found.length > 0 ? 'this may not be all' : 'there may be SATORI there'}.
          Press refresh at the top to ask again.
        </div>
      )}
      {owing.length > 0 && (
        <div className="text-dim" style={{ fontSize: 11.5, lineHeight: 1.5, marginTop: 8 }} data-testid="live-sweep-card-unscanned">
          <NotAllKnown owing={owing} />
        </div>
      )}
    </div>
  );
}

export function LiveSatoriSweep({ onBack }: { onBack(): void }) {
  const { plan, sending: running, done, error, reason, unscanned } = useLiveStore((s) => s.satoriRewards.sweep);
  const planSatoriSweep = useLiveStore((s) => s.planSatoriSweep);
  const confirmSatoriSweep = useLiveStore((s) => s.confirmSatoriSweep);
  const clearSatoriSweep = useLiveStore((s) => s.clearSatoriSweep);
  const arm = useLiveStore((s) => s.arm);
  const verifyPassword = useLiveStore((s) => s.verifyPassword);
  const requirePasswordToSend = useLiveStore((s) => s.requirePasswordToSend);
  const wallets = useLiveStore((s) => s.wallets);
  const activeWalletId = useLiveStore((s) => s.activeWalletId);
  const chain = useLiveStore(activeEvmChain);
  const owing = useOwing(unscanned);

  const [armed, setArmed] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [confirmError, setConfirmError] = useState('');
  const { sending, send } = useSending();
  /** What was confirmed: the plan itself is gone from the store when the run ends. */
  const [run, setRun] = useState<{ amountBase: bigint; transactions: number } | null>(null);
  /** What a run that ended saw arrive. Null where none has ended. */
  const [brought, setBrought] = useState<bigint | null>(null);

  const review = useCallback(() => {
    setArmed(false);
    setPassword('');
    setPasswordError('');
    setConfirmError('');
    void planSatoriSweep();
  }, [planSatoriSweep]);

  // A plan is read on open, and none survives leaving.
  useEffect(() => {
    review();
    return () => clearSatoriSweep();
  }, [review, clearSatoriSweep]);

  const isPasswordless = wallets.find((w) => w.id === activeWalletId)?.passwordless ?? false;
  const requirePassword = requirePasswordToSend && !isPasswordless;
  const network = chain?.displayName ?? 'Base';
  const ticker = chain?.nativeTicker ?? 'ETH';
  const decimals = chain?.nativeDecimals ?? 18;
  const satori = (base: bigint) => `${formatAmount(base, SATORI_DECIMALS, { grouping: true })} SATORI`;

  const handleConfirm = async () => {
    if (!plan) return;
    setConfirmError('');
    setPasswordError('');
    try {
      if (requirePassword && !(await verifyPassword(password))) {
        setPasswordError('Incorrect password');
        return;
      }
      setRun({ amountBase: plan.amountBase, transactions: plan.transactions });
      arm(true);
      setBrought(await confirmSatoriSweep());
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : String(err));
    } finally {
      arm(false);
    }
  };

  // Held while it runs, as after any payment: leaving would look like a stop, and be none.
  const frame = (title: string, body: ReactNode) => (
    <div className="app-frame screen-enter">
      <div className="sub-header">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Back" disabled={sending} style={sending ? { opacity: 0.35 } : undefined}>
          <ChevronLeft size={20} />
        </button>
        <h2>{title}</h2>
        <span />
      </div>
      <div className="app-content" data-testid="live-sweep">
        {body}
      </div>
      <LiveNav />
    </div>
  );

  // Or nothing left to bring: none was there, or after a stopped run it has gone, here or elsewhere.
  if (brought !== null || error === NO_SATORI_LEFT) {
    const came = brought ?? 0n;
    // Not every address known: nothing here speaks as if these were all.
    const part = owing.length > 0;
    return frame(
      'Bring your SATORI here',
      <div className="result-screen" data-testid="live-sweep-done">
        {/* The green check is for SATORI that came. With none, somebody may still be looking for theirs. */}
        <div className={`result-icon ${came > 0n ? 'success' : 'info'}`}>
          {came > 0n ? <CheckCircle size={32} /> : <Info size={32} />}
        </div>
        <h3>{came > 0n ? (part ? 'SATORI has arrived' : 'Your SATORI is here') : part ? 'Nothing found so far' : 'Nothing left to bring'}</h3>
        <p>
          {came > 0n && (
            <>
              <b style={{ color: 'var(--text)', overflowWrap: 'anywhere' }}>{satori(came)}</b> came to this account.{' '}
            </>
          )}
          {brought === null
            ? `${part ? 'There is no SATORI on the addresses known so far.' : NO_SATORI_LEFT}${run ? ' Look at your balance.' : ''}`
            : run && brought < run.amountBase
              ? 'This run did not see the whole sum arrive, and your Evrmore addresses no longer hold it. Look at your balance.'
              : 'Your balance shows it in a moment.'}
        </p>
        {part && (
          <p data-testid="live-sweep-done-unscanned">
            <NotAllKnown owing={owing} />
          </p>
        )}
        <Button block onClick={onBack} style={{ marginTop: 12 }}>
          Done
        </Button>
      </div>,
    );
  }

  if (running) {
    const all = run?.transactions ?? plan?.transactions ?? 0;
    return frame(
      'Bring your SATORI here',
      <div className="result-screen" data-testid="live-sweep-running">
        <span className="spinner" aria-hidden style={{ width: 30, height: 30, marginBottom: 12 }} />
        <h3>Your SATORI is on its way</h3>
        <p data-testid="live-sweep-progress" style={{ color: 'var(--text)', fontWeight: 600 }}>
          {done} of {all} transactions are through
        </p>
        <div
          role="progressbar"
          aria-label="Transactions through"
          aria-valuemin={0}
          aria-valuemax={all}
          aria-valuenow={done}
          style={{ height: 4, width: '100%', maxWidth: 220, borderRadius: 2, background: 'var(--border-strong)', overflow: 'hidden', margin: '2px 0 8px' }}
        >
          <div style={{ width: `${all > 0 ? (100 * done) / all : 0}%`, height: '100%', background: 'var(--accent)', transition: 'width 300ms ease-out' }} />
        </div>
        <p>This takes a while. Keep the app open and the phone awake. This screen stays until it is done.</p>
        <p>Should it be cut off, nothing is lost: open Rewards again and press Bring it here.</p>
      </div>,
    );
  }

  if (error) {
    return frame(
      'Bring your SATORI here',
      <div className="result-screen" data-testid="live-sweep-stopped">
        <div className="result-icon" style={{ background: 'var(--warning-bg)', color: 'var(--warning)' }}>
          <AlertTriangle size={32} />
        </div>
        <h3>{run ? 'Not all of it is here yet' : 'This cannot start yet'}</h3>
        <p data-testid="live-sweep-error">{error}</p>
        {run && <p>Nothing is lost: what has not come yet is still on your Evrmore addresses.</p>}
        <Button block onClick={review} data-testid="live-sweep-again" style={{ marginTop: 12 }}>
          Try again
        </Button>
        {reason && (
          <p className="text-faint" style={{ fontSize: 10.5, marginTop: 10, overflowWrap: 'anywhere' }} data-testid="live-sweep-reason">
            For whoever helps you: {reason}
          </p>
        )}
      </div>,
    );
  }

  if (!plan) {
    return frame(
      'Bring your SATORI here',
      <div className="result-screen" data-testid="live-sweep-planning">
        <span className="spinner" aria-hidden style={{ width: 30, height: 30, marginBottom: 12 }} />
        <h3>Looking at your addresses</h3>
        <p>What is there, and what it costs to bring it. This can take some seconds.</p>
      </div>,
    );
  }

  return frame(
    'Review',
    <div data-testid="live-sweep-review">
      {/* First: most who come from the old app have no ETH yet, and nothing else here can be done. */}
      {plan.shortfall && (
        <>
          <div className="banner danger" style={{ marginBottom: 14 }} data-testid="live-sweep-shortfall">
            <AlertTriangle size={14} style={{ flexShrink: 0 }} />
            <span>{plan.shortfall}</span>
          </div>
          <div className="card" style={{ marginBottom: 14 }} data-testid="live-sweep-add-to">
            <div style={{ fontSize: 12, lineHeight: 1.5, marginBottom: 8 }}>
              Send the {ticker} to this address, on the {network} network. A little more than that is better, since fees
              change.
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="mono" style={{ fontSize: 11.5, wordBreak: 'break-all', flex: 1, minWidth: 0 }}>{plan.to}</span>
              <CopyButton value={plan.to} label="Copy address" size={14} />
            </div>
          </div>
          <Button block onClick={review} data-testid="live-sweep-check-again" style={{ marginBottom: 18 }}>
            I have added it, check again
          </Button>
        </>
      )}
      <div className="card solid" style={{ marginBottom: 14 }}>
        <div className="summary-table">
          <div className="sum-row" data-testid="live-sweep-amount">
            <span className="sum-key">You receive</span>
            <span className="sum-val">{satori(plan.amountBase)}</span>
          </div>
          <div className="sum-row">
            <span className="sum-key">From</span>
            <span className="sum-val">{someAddresses(plan.keys.length)}</span>
          </div>
          <div className="sum-row" data-testid="live-sweep-to">
            <span className="sum-key">To this account</span>
            <span className="sum-val mono" style={{ fontSize: 10.5, wordBreak: 'break-all' }}>{plan.to}</span>
          </div>
          <div className="sum-row">
            <span className="sum-key">Network</span>
            <span className="sum-val">{network}</span>
          </div>
          <div className="sum-row" data-testid="live-sweep-transactions">
            <span className="sum-key">Transactions</span>
            <span className="sum-val">{plan.transactions}</span>
          </div>
          <div className="sum-row" data-testid="live-sweep-fee">
            <span className="sum-key">Likely fee for all</span>
            <span className="sum-val">about {formatFeeUp(plan.feeBase, decimals)} {ticker}</span>
          </div>
          <div className="sum-row" data-testid="live-sweep-max-fee">
            <span className="sum-key">Must be on the account</span>
            <span className="sum-val">{formatFeeUp(plan.maxFeeBase, decimals)} {ticker}</span>
          </div>
        </div>
        <div className="text-dim" style={{ fontSize: 11.5, lineHeight: 1.5, marginTop: 8 }}>
          The second figure is not the price. It is the most the fee can reach, and has to be there in case it rises.
          What is not spent stays yours.
        </div>
      </div>

      {plan.unread.length > 0 && (
        <div className="banner info" style={{ marginBottom: 14 }} data-testid="live-sweep-unread">
          <Info size={14} style={{ flexShrink: 0 }} />
          <span>
            {someAddresses(plan.unread.length)} could not be read just now, so what may be there is not in this sum. It is not
            lost: Rewards asks again.
          </span>
        </div>
      )}
      {owing.length > 0 && (
        <div className="banner info" style={{ marginBottom: 14 }} data-testid="live-sweep-unscanned">
          <Info size={14} style={{ flexShrink: 0 }} />
          <span>
            <NotAllKnown owing={owing} />
          </span>
        </div>
      )}

      {!plan.shortfall && (
        <>
          <div className="section-label">Confirm</div>
          <div className="card" style={{ marginBottom: 14 }}>
            {requirePasswordToSend ? (
              <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={armed}
                  onChange={(e) => setArmed(e.target.checked)}
                  data-testid="live-sweep-arm"
                  style={{ marginTop: 2 }}
                />
                <span style={{ fontSize: 12, lineHeight: 1.5 }}>
                  I understand this sends real transactions on {network} and cannot be undone.
                </span>
              </label>
            ) : (
              <SendFinalNotice>This sends real transactions on {network} and cannot be undone.</SendFinalNotice>
            )}
          </div>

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
                testId="live-sweep-password"
                enterClicks="live-sweep-confirm"
              />
              {passwordError && (
                <span role="alert" style={{ fontSize: 11.5, color: 'var(--danger)', display: 'block', marginTop: 4 }}>
                  {passwordError}
                </span>
              )}
            </div>
          )}

          {confirmError && (
            <div className="banner danger" style={{ marginBottom: 14 }} data-testid="live-sweep-confirm-error">
              {confirmError}
            </div>
          )}

          <div style={{ display: 'flex', gap: 9 }}>
            <Button variant="secondary" onClick={onBack} disabled={sending}>Back</Button>
            <Button
              block
              variant="danger"
              disabled={requirePasswordToSend && !armed}
              loading={sending}
              onClick={() => void send(handleConfirm)}
              data-testid="live-sweep-confirm"
            >
              Confirm
            </Button>
          </div>
        </>
      )}
    </div>,
  );
}
