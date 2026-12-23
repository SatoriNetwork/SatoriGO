// Payment channels: what their screens share. A channel's figures, the amount asked for, the one
// review with its password, and what came of an act.

import { useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, CheckCircle, ChevronLeft, ChevronRight, Clock } from 'lucide-react';
import { Button } from '../../components/Button';
import { Segmented } from '../../components/Segmented';
import { SendFinalNotice } from '../../components/SendFinalNotice';
import { SyncStatusPill } from '../../components/SyncStatusPill';
import { PasswordField, TextField } from '../../components/TextField';
import { displaySymbol } from '../../services/displaySymbol';
import type { ChannelView } from '../../store/channels';
import { useLiveStore } from '../../store/liveStore';
import { UNCONFIRMED, amountWords, backDay, backWords, coinWords, isNothing, payAmount, shortKey } from './channelWords';
import { leftOutWords } from './leftOut';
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

export function Warning({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <div className="banner warning" style={{ marginBottom: 12 }} data-testid={testId}>
      <AlertTriangle size={14} style={{ flexShrink: 0 }} />
      <span>{children}</span>
    </div>
  );
}

const NOTE = { fontSize: 11.5, lineHeight: 1.5, margin: '10px 2px 0' } as const;

/** What a channel is and holds, the same in the list and on its own page. */
export function Figures({ view, ticker, opens }: { view: ChannelView; ticker: string; opens?: boolean }) {
  const pays = view.role === 'payer';
  const leftOut = leftOutWords(view.leftOut);
  return (
    <>
      <div className="summary-table">
        <div className="sum-row">
          <span className="sum-key" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {pays ? <ArrowUpRight size={14} /> : <ArrowDownLeft size={14} />}
            {pays ? 'You pay' : 'Pays you'}
          </span>
          <span className="sum-val" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="mono" data-testid="live-channels-other">{shortKey(view.otherKey)}</span>
            {opens && <ChevronRight size={15} className="text-faint" aria-hidden />}
          </span>
        </div>
        {!isNothing(view.holds) && (
          <>
            <div className="sum-row" data-testid="live-channels-left">
              <span className="sum-key">{pays && !view.noMore ? 'Left to pay' : 'Left in the channel'}</span>
              <span className="sum-val">{amountWords(view.left, ticker)}</span>
            </div>
            <div className="sum-row" data-testid="live-channels-paid">
              <span className="sum-key">{pays ? 'Paid, not claimed yet' : 'Yours to claim'}</span>
              <span className="sum-val">{amountWords(view.paid, ticker, pays ? 'Nothing' : 'Nothing now')}</span>
            </div>
            <div className="sum-row" data-testid="live-channels-back">
              <span className="sum-key">{pays ? 'Can come back to you' : 'Can go back to them'}</span>
              <span className="sum-val">{backWords(view)}</span>
            </div>
          </>
        )}
      </div>
      {isNothing(view.holds) && (
        <p className="text-dim" style={NOTE} data-testid="live-channels-nothing-in">
          {view.fresh ? 'Nothing is in it now.' : 'What is in it is not known yet.'}
        </p>
      )}
      {view.heldBack > 0n && (
        <p className="text-faint" style={NOTE} data-testid="live-channels-held-back">
          {coinWords(view.heldBack, ticker)} more is held back for the fee of closing it.
        </p>
      )}
      {leftOut && <p style={{ ...NOTE, color: 'var(--warning)' }} data-testid="live-channels-left-out">{leftOut}</p>}
      {view.canClaim && !view.paidConfirmed && (
        <p style={{ ...NOTE, color: 'var(--warning)' }} data-testid="live-channels-unconfirmed">{UNCONFIRMED}</p>
      )}
      {view.claimSoon && (
        <p style={{ ...NOTE, color: 'var(--danger)', fontWeight: 600 }} data-testid="live-channels-claim-soon">
          {view.lockEnded
            ? 'Claim it now: they can already take back what you have not claimed.'
            : `Claim it soon: from ${backDay(view)} they can take back what you have not claimed.`}
        </p>
      )}
      {view.unpublished && (
        <p style={{ ...NOTE, color: 'var(--warning)' }} data-testid="live-channels-undelivered">
          Your newest payment has not reached them yet.
        </p>
      )}
    </>
  );
}

/** Which of the coin and the assets, and how much of it. `asset` is '' for the coin. */
export function AmountFields({ ticker, choices, asset, onAsset, text, onText, label, hint }: {
  ticker: string;
  /** What there is to choose from, '' for the coin. */
  choices: string[];
  asset: string;
  onAsset(asset: string): void;
  text: string;
  onText(text: string): void;
  label: string;
  hint: string;
}) {
  const named = (name: string) => (name === '' ? ticker : displaySymbol(name));
  return (
    <>
      {choices.length > 1 && (
        <div style={{ margin: '6px 0 14px' }} data-testid="live-channel-asset">
          <div className="section-label" style={{ marginTop: 0 }}>{label}</div>
          <Segmented wrap options={choices.map((name) => ({ value: name, label: named(name) }))} value={asset} onChange={onAsset} testIdPrefix="live-channel-asset" />
        </div>
      )}
      <TextField
        label="Amount"
        placeholder="0"
        inputMode="decimal"
        autoComplete="off"
        value={text}
        onChange={(e) => onText(e.target.value)}
        testId="live-channel-amount"
        error={text.trim() === '' ? undefined : payAmount(text).problem}
        suffixEl={<span className="text-dim" style={{ fontSize: 12, flexShrink: 0 }}>{named(asset)}</span>}
        hint={hint}
      />
    </>
  );
}

export interface ReviewRow {
  id: string;
  name: string;
  value: string;
  /** A key or an address: small, and broken anywhere. */
  code?: boolean;
}

/**
 * The review of an act, and the only way to it: `act` runs once the tick and the password are given
 * as Send asks them, the wallet armed for that one try and disarmed after it. It answers what stopped
 * it, to be shown here with the way to try again, or null when the screen has moved on.
 */
export function Review({ warning, rows, agree, notice, action, working = 'Sending. Keep this open: it can take a few minutes when the network is slow.', onBack, act }: {
  warning: string | null;
  rows: ReviewRow[];
  /** The words of the tick, and the same said plainly where no tick is asked. */
  agree: string;
  notice: string;
  action: string;
  /** What is said while the act is out, where it is not a sending. */
  working?: string;
  onBack(): void;
  act(): Promise<string | null>;
}) {
  const arm = useLiveStore((s) => s.arm);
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
  const [error, setError] = useState('');
  // An act runs once, unless it answers what stopped it: a tap can come before the screen has moved on.
  const ran = useRef(false);

  const handleAct = () =>
    send(async () => {
      if (ran.current) return;
      setError('');
      setPasswordError('');
      if (requirePassword && !(await verifyPassword(password))) {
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
      <div className="app-content send-pinned" data-testid="live-channel-review">
        <div className="send-scroll">
          {warning && <Warning testId="live-channel-review-warning">{warning}</Warning>}
          <div className="card solid" style={{ marginBottom: 14 }}>
            <div className="summary-table">
              {rows.map((row) => (
                <div key={row.id} className="sum-row" data-testid={`live-channel-review-${row.id}`}>
                  <span className="sum-key">{row.name}</span>
                  <span className={row.code ? 'sum-val mono' : 'sum-val'} style={row.code ? { fontSize: 11, wordBreak: 'break-all' } : undefined}>
                    {row.value}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="send-cta">
          <div className="card" style={{ marginBottom: 14 }}>
            {askConfirmTick ? (
              <div
                role="checkbox"
                aria-checked={ticked}
                tabIndex={0}
                data-testid="live-channel-tick"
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
                <span style={{ fontSize: 12, lineHeight: 1.5 }}>{agree}</span>
              </div>
            ) : (
              <SendFinalNotice>{notice}</SendFinalNotice>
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
                testId="live-channel-password"
                enterClicks="live-channel-send"
                error={passwordError || undefined}
              />
            </div>
          )}
          {error && (
            <div className="banner danger" style={{ marginBottom: 14 }} data-testid="live-channel-send-error">
              {error}
            </div>
          )}
          <div style={{ display: 'flex', gap: 9 }}>
            <Button variant="secondary" onClick={onBack} disabled={sending}>Back</Button>
            <Button block variant="danger" disabled={askConfirmTick && !ticked} loading={sending} onClick={handleAct} data-testid="live-channel-send">
              {action}
            </Button>
          </div>
          {sending && (
            <p className="text-faint" data-testid="live-channel-sending" style={{ fontSize: 11.5, margin: '10px 2px 0' }}>
              {working}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/** What came of an act. `waits` when it is done here and has not arrived there. */
export function Outcome({ title, heading, waits, testId, txid, onDone, held, children }: {
  title: string;
  heading: string;
  waits?: boolean;
  testId: string;
  txid?: string;
  onDone(): void;
  /** Something of it is still out: Back and Done wait for its answer. */
  held?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="app-frame screen-enter">
      <Header title={title} onBack={onDone} held={held} />
      <div className="app-content">
        <div className="result-screen" data-testid={testId}>
          {waits ? (
            <div className="result-icon" style={{ background: 'var(--warning-bg)', color: 'var(--warning)' }}><Clock size={32} /></div>
          ) : (
            <div className="result-icon success"><CheckCircle size={32} /></div>
          )}
          <h3>{heading}</h3>
          {children}
          {txid && (
            <div className="card" style={{ marginTop: 16, width: '100%', textAlign: 'left' }}>
              <div className="section-label" style={{ marginTop: 0 }}>Transaction ID</div>
              <span className="mono" style={{ fontSize: 11, wordBreak: 'break-all', color: 'var(--text-dim)' }}>{txid}</span>
            </div>
          )}
          <Button block variant={waits ? 'secondary' : 'primary'} onClick={onDone} disabled={held} style={{ marginTop: waits ? 9 : 20 }} data-testid="live-channel-done">
            Done
          </Button>
        </div>
      </div>
    </div>
  );
}
