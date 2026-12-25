// Payment channels: what their screens share. A channel's figures, the amount asked for, what an
// act's review shows, and what came of it.

import type { ReactNode } from 'react';
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, CheckCircle, ChevronRight, Clock } from 'lucide-react';
import { Button } from '../../components/Button';
import { Segmented } from '../../components/Segmented';
import { TextField } from '../../components/TextField';
import { displaySymbol } from '../../services/displaySymbol';
import type { ChannelView } from '../../store/channels';
import { UNCONFIRMED, amountWords, backDay, backWords, coinWords, isNothing, lockWords, payAmount, shortKey } from './channelWords';
import { leftOutWords } from './leftOut';
import { Header, ReviewPage, type Asked } from './pageParts';
import { useSeenChannel } from './useSeenNews';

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
  useSeenChannel(view);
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
        {/* With nothing in it there is no figure to tell it by from the next one with the same person. */}
        {isNothing(view.holds) ? (
          <>
            {view.held.length > 0 && (
              <div className="sum-row" data-testid="live-channels-held">
                <span className="sum-key">Held before</span>
                <span className="sum-val">{view.held.map((name) => (name === '' ? ticker : displaySymbol(name))).join(' and ')}</span>
              </div>
            )}
            <div className="sum-row" data-testid="live-channels-lock">
              <span className="sum-key">Locked for</span>
              <span className="sum-val">{lockWords(view.lock)}</span>
            </div>
          </>
        ) : (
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
      {view.needsCoin > 0n && (
        <p className="text-dim" style={NOTE} data-testid="live-channels-claim-cost">
          Claiming it takes {coinWords(view.needsCoin, ticker)} from this wallet for the network fee.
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

/** What a channel is not until it is kept, on its card and on its page. */
export const NOT_KEPT_YET = 'Until you keep it you get no notice of it, not even when to claim.';
/** Of the channels somebody opened to this wallet. */
export const ANYONE_CAN = 'Anyone who has your key can do this. What is paid to you here is yours to claim, kept or not.';

/** With more to choose from than this, they are a drop-down: as chips they push the amount screens down. */
const MOST_CHIPS = 6;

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
        <div style={{ margin: '13px 0 14px' }} data-testid="live-channel-asset">
          <div className="section-label" style={{ marginTop: 0 }}>{label}</div>
          {choices.length > MOST_CHIPS ? (
            <select className="live-picker" data-testid="live-channel-asset-select" aria-label={label} value={asset} onChange={(e) => onAsset(e.target.value)} style={{ width: '100%' }}>
              {/* One no longer among them stays the one shown: the drop-down would show the first in its place. */}
              {!choices.includes(asset) && <option value={asset} disabled>{named(asset)}</option>}
              {choices.map((name) => <option key={name} value={name}>{named(name)}</option>)}
            </select>
          ) : (
            <Segmented wrap options={choices.map((name) => ({ value: name, label: named(name) }))} value={asset} onChange={onAsset} testIdPrefix="live-channel-asset" />
          )}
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

/** A card of lines, each a name and a value: a review's, and what the chain says of an asset. `red` names a line drawn in red. */
export function RowsCard({ rows, testId, red }: { rows: ReviewRow[]; testId?(id: string): string; red?: string }) {
  return (
    <div className="card solid" style={{ marginBottom: 14 }}>
      <div className="summary-table">
        {rows.map((row) => (
          <div key={row.id} className="sum-row" data-testid={testId?.(row.id)}>
            <span className="sum-key">{row.name}</span>
            <span className={row.code ? 'sum-val mono' : 'sum-val'} style={row.code ? { fontSize: 11, wordBreak: 'break-all' } : row.id === red ? { color: 'var(--danger)' } : undefined}>
              {row.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The review of an act: the warning there is and the rows. See ReviewPage for what its last tap needs. */
export function Review({ warning, rows, ...asked }: { warning: string | null; rows: ReviewRow[] } & Asked) {
  return (
    <ReviewPage prefix="live-channel" {...asked}>
      {warning && <Warning testId="live-channel-review-warning">{warning}</Warning>}
      <RowsCard rows={rows} testId={(id) => `live-channel-review-${id}`} />
    </ReviewPage>
  );
}

/** The id of what was sent: under what came of an act, and of an asset made or changed. */
export function TxidCard({ txid }: { txid: string }) {
  return (
    <div className="card" style={{ marginTop: 16, width: '100%', textAlign: 'left' }}>
      <div className="section-label" style={{ marginTop: 0 }}>Transaction ID</div>
      <span className="mono" style={{ fontSize: 11, wordBreak: 'break-all', color: 'var(--text-dim)' }}>{txid}</span>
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
          {txid && <TxidCard txid={txid} />}
          <Button block variant={waits ? 'secondary' : 'primary'} onClick={onDone} disabled={held} style={{ marginTop: waits ? 9 : 20 }} data-testid="live-channel-done">
            Done
          </Button>
        </div>
      </div>
    </div>
  );
}
