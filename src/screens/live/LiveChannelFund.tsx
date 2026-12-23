// Payment channels: opening one, or putting more money into one this wallet pays from. The form,
// the review, and what came of it. What is reviewed is the store's draft, and only that is sent.

import { useRef, useState } from 'react';
import { AlertTriangle, CheckCircle, ChevronLeft } from 'lucide-react';
import { Button } from '../../components/Button';
import { Segmented } from '../../components/Segmented';
import { SendFinalNotice } from '../../components/SendFinalNotice';
import { SyncStatusPill } from '../../components/SyncStatusPill';
import { PasswordField, TextField } from '../../components/TextField';
import { parseAmount } from '../../services/chain/amounts';
import type { Amounts } from '../../services/chain/channel';
import { displaySymbol } from '../../services/displaySymbol';
import { fund, LOCK_DAYS, quoteFund, quoteOpen, type ChannelView, type FundDraft } from '../../store/channels';
import { useLiveStore } from '../../store/liveStore';
import { amountWords, coinWords, lockWords, shortKey } from './channelWords';
import { LiveNav } from './LiveNav';
import { useSuccessHaptic } from './useSuccessHaptic';

interface Props {
  /** The channel more money goes into; null to open a new one. */
  into: ChannelView | null;
  /** The coin's name on this network. */
  ticker: string;
  /** Whether a channel here can hold an asset as well as the coin. */
  holdsAssets: boolean;
  /** Back to the list, nothing sent. */
  onBack(): void;
  /** Back to the list after a send. */
  onDone(): void;
}

function Header({ title, onBack, pill, held }: { title: string; onBack(): void; pill?: boolean; held?: boolean }) {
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

/** The amount typed, in the chain's smallest unit; null when it is not one. */
function readAmount(text: string): bigint | null {
  try {
    const sats = parseAmount(text, 8);
    return sats > 0n ? sats : null;
  } catch {
    return null;
  }
}

export function LiveChannelFund({ into, ticker, holdsAssets, onBack, onDone }: Props) {
  const arm = useLiveStore((s) => s.arm);
  const verifyPassword = useLiveStore((s) => s.verifyPassword);
  const requirePasswordToSend = useLiveStore((s) => s.requirePasswordToSend);
  const wallets = useLiveStore((s) => s.wallets);
  const activeWalletId = useLiveStore((s) => s.activeWalletId);
  const assets = useLiveStore((s) => s.assets);
  const activeWallet = wallets.find((w) => w.id === activeWalletId);
  // The same two settings as Send: a wallet that asks no password, and the tick.
  const requirePassword =
    requirePasswordToSend && !((activeWallet?.passwordless ?? false) || (activeWallet?.noSendPassword ?? false));
  const askConfirmTick = requirePasswordToSend;

  // The assets this wallet holds, by name; none where a channel holds the coin only.
  const held = holdsAssets ? assets.filter((a) => !a.isNative && a.name !== ticker && a.amountBase > 0n).map((a) => a.name) : [];

  const [receiverKey, setReceiverKey] = useState('');
  const [asset, setAsset] = useState('');
  const [amountText, setAmountText] = useState('');
  const [daysText, setDaysText] = useState(String(LOCK_DAYS.usual));
  const [building, setBuilding] = useState(false);
  const [formError, setFormError] = useState('');

  const [draft, setDraft] = useState<FundDraft | null>(null);
  const [ticked, setTicked] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  // The button only turns busy after the password check: a second tap is faster.
  const sendStarted = useRef(false);
  const [sent, setSent] = useState<{ txid: string; note: string | null } | null>(null);
  useSuccessHaptic(sent !== null);

  const title = into ? 'Add money' : 'Open a channel';
  const amount = amountText.trim() === '' ? null : readAmount(amountText);
  const ready = amount !== null && (into !== null || (receiverKey.trim() !== '' && daysText !== ''));

  const handleReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || building) return;
    setFormError('');
    setBuilding(true);
    const pay: Amounts = asset === '' ? { coin: amount, assets: {} } : { coin: 0n, assets: { [asset]: amount } };
    try {
      const quoted = into ? await quoteFund(into.address, pay) : await quoteOpen(receiverKey, Number(daysText), pay);
      if (!quoted.ok) {
        setFormError(quoted.message);
        return;
      }
      setDraft(quoted.draft);
      // A new review is a new send: the guard against a second tap is per review.
      sendStarted.current = false;
      setTicked(false);
      setPassword('');
      setPasswordError('');
      setSendError('');
    } finally {
      setBuilding(false);
    }
  };

  const backToForm = () => {
    // A send that is out is waited for: leaving would lose what came of it.
    if (sending) return;
    setDraft(null);
  };

  const handleSend = async () => {
    if (!draft || sendStarted.current) return;
    sendStarted.current = true;
    setSendError('');
    setPasswordError('');
    if (requirePassword && !(await verifyPassword(password))) {
      setPasswordError('Incorrect password');
      sendStarted.current = false;
      return;
    }
    setSending(true);
    try {
      // The store sends only when armed, and disarms itself after the one try.
      arm(true);
      const done = await fund(draft);
      if (done.ok) {
        setSent({ txid: done.txid, note: done.note });
      } else if (done.changed) {
        // What was reviewed is no longer so: it is drawn again from the form.
        setDraft(null);
        setFormError(done.message);
      } else {
        setSendError(done.message);
        sendStarted.current = false;
      }
    } finally {
      arm(false);
      setSending(false);
    }
  };

  if (sent && draft) {
    return (
      <div className="app-frame screen-enter">
        <Header title={title} onBack={onDone} />
        <div className="app-content">
          <div className="result-screen" data-testid="live-channel-sent">
            <div className="result-icon success"><CheckCircle size={32} /></div>
            <h3>{into ? 'The money is on its way' : 'The channel is open'}</h3>
            <p data-testid="live-channel-sent-amount">
              {amountWords(draft.pay, ticker)} is going into the channel. It counts once it is in a block, about a minute
              from now.
            </p>
            {sent.note && <p data-testid="live-channel-sent-note">{sent.note}</p>}
            <div className="card" style={{ marginTop: 16, width: '100%', textAlign: 'left' }}>
              <div className="section-label" style={{ marginTop: 0 }}>Transaction ID</div>
              <span className="mono" style={{ fontSize: 11, wordBreak: 'break-all', color: 'var(--text-dim)' }}>{sent.txid}</span>
            </div>
            <Button block onClick={onDone} style={{ marginTop: 20 }} data-testid="live-channel-done">
              Done
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (draft) {
    const lock = lockWords(draft.lock);
    const locked = `${amountWords(draft.pay, ticker)} is locked in the channel for ${lock}`;
    return (
      <div className="app-frame screen-enter">
        <Header title="Review" onBack={backToForm} held={sending} />
        <div className="app-content send-pinned" data-testid="live-channel-review">
          <div className="send-scroll">
            <div className="banner warning" style={{ marginBottom: 14 }}>
              <AlertTriangle size={14} />
              Money in a channel is locked. What you have not paid comes back to you only after the lock ends.
            </div>
            <div className="card solid" style={{ marginBottom: 14 }}>
              <div className="summary-table">
                <div className="sum-row" data-testid="live-channel-review-amount">
                  <span className="sum-key">Goes into the channel</span>
                  <span className="sum-val">{amountWords(draft.pay, ticker)}</span>
                </div>
                <div className="sum-row" data-testid="live-channel-review-receiver">
                  <span className="sum-key">Can be paid to</span>
                  <span className="sum-val mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>{draft.receiverKey}</span>
                </div>
                <div className="sum-row" data-testid="live-channel-review-lock">
                  <span className="sum-key">Locked for</span>
                  <span className="sum-val">{lock}, from when it is in a block</span>
                </div>
                <div className="sum-row" data-testid="live-channel-review-fee">
                  <span className="sum-key">Network fee</span>
                  <span className="sum-val">{coinWords(draft.fee, ticker)}</span>
                </div>
                <div className="sum-row" data-testid="live-channel-review-address">
                  <span className="sum-key">Channel address</span>
                  <span className="sum-val mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>{draft.address}</span>
                </div>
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
                  <span style={{ fontSize: 12, lineHeight: 1.5 }}>
                    I understand that {locked}, and that only what I have not paid comes back to me after that.
                  </span>
                </div>
              ) : (
                <SendFinalNotice>{locked}. Only what you have not paid comes back to you after that.</SendFinalNotice>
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
            {sendError && (
              <div className="banner danger" style={{ marginBottom: 14 }} data-testid="live-channel-send-error">
                {sendError}
              </div>
            )}
            <div style={{ display: 'flex', gap: 9 }}>
              <Button variant="secondary" onClick={backToForm} disabled={sending}>Back</Button>
              <Button
                block
                variant="danger"
                disabled={askConfirmTick && !ticked}
                loading={sending}
                onClick={handleSend}
                data-testid="live-channel-send"
              >
                {into ? 'Add money' : 'Open channel'}
              </Button>
            </div>
            {sending && (
              <p className="text-faint" data-testid="live-channel-sending" style={{ fontSize: 11.5, margin: '10px 2px 0' }}>
                Sending. Keep this open: it can take a few minutes when the network is slow.
              </p>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-frame screen-enter">
      <Header title={title} onBack={onBack} pill />
      <div className="app-content send-pinned">
        <form onSubmit={handleReview}>
          <div className="send-scroll">
            {into ? (
              <div className="card solid" style={{ marginBottom: 14 }} data-testid="live-channel-into">
                <div className="summary-table">
                  <div className="sum-row">
                    <span className="sum-key">Channel to</span>
                    <span className="sum-val mono">{shortKey(into.otherKey)}</span>
                  </div>
                  <div className="sum-row">
                    <span className="sum-key">Locked for</span>
                    <span className="sum-val">{lockWords(into.lock)}, from when it is in a block</span>
                  </div>
                </div>
              </div>
            ) : (
              <TextField
                label="Their channel key"
                placeholder="Paste the key they gave you"
                value={receiverKey}
                onChange={(e) => {
                  setReceiverKey(e.target.value);
                  setFormError('');
                }}
                autoCapitalize="off"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                testId="live-channel-key"
                hint="The person you will pay finds it on this page of their own wallet. It is not an address."
              />
            )}
            {held.length > 0 && (
              <div style={{ margin: '6px 0 14px' }} data-testid="live-channel-asset">
                <div className="section-label" style={{ marginTop: 0 }}>What to put in</div>
                <Segmented
                  wrap
                  options={[{ value: '', label: ticker }, ...held.map((name) => ({ value: name, label: displaySymbol(name) }))]}
                  value={asset}
                  onChange={(name) => {
                    setAsset(name);
                    setFormError('');
                  }}
                  testIdPrefix="live-channel-asset"
                />
              </div>
            )}
            <TextField
              label="Amount"
              placeholder="0"
              inputMode="decimal"
              autoComplete="off"
              value={amountText}
              onChange={(e) => {
                setAmountText(e.target.value);
                setFormError('');
              }}
              testId="live-channel-amount"
              error={amountText.trim() !== '' && amount === null ? 'Enter an amount.' : undefined}
              suffixEl={<span className="text-dim" style={{ fontSize: 12, flexShrink: 0 }}>{asset === '' ? ticker : displaySymbol(asset)}</span>}
              hint="The most you can pay through this channel. You can add more later."
            />
            {!into && (
              <TextField
                label="Days it stays locked"
                inputMode="numeric"
                autoComplete="off"
                value={daysText}
                onChange={(e) => {
                  setDaysText(e.target.value.replace(/\D/g, ''));
                  setFormError('');
                }}
                testId="live-channel-days"
                hint={`${LOCK_DAYS.least} to ${LOCK_DAYS.most} days. What you have not paid by then comes back to you.`}
              />
            )}
          </div>
          <div className="send-cta">
            {formError && (
              <div className="banner danger" data-testid="live-channel-form-error" style={{ marginBottom: 10 }}>
                {formError}
              </div>
            )}
            <Button type="submit" block loading={building} disabled={!ready} data-testid="live-channel-review-open">
              Review
            </Button>
          </div>
        </form>
      </div>
      <LiveNav />
    </div>
  );
}
