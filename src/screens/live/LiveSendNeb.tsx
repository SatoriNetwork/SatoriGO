// Send screen for a NEB wallet (docs/design/neb-engine.md sections 10 and
// 11). Same three steps (form -> review -> success) and the same arming
// discipline as LiveSendTao.tsx: a real-money banner, an explicit "I
// understand" check, the wallet password when the user asked to be asked.
//
// Like LiveSendTao it calls STORE ACTIONS (buildNebSend / confirmNebSend /
// clearNebSend) and reads the `neb` slice; the store builds the send deps and
// zeroes the account copy.
//
// What is different because the chain is different:
//   - Max is a sweep of every spendable output (at most 255), one output, no change;
//   - one send at a time: a pending earlier send and a changed lock state are
//     full-width notices in the form and block Send;
//   - mining rewards are maturing and shown on their own line;
//   - there is no explorer: the success step shows the txid as copyable text.

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, AlertTriangle, CheckCircle } from 'lucide-react';
import { Button } from '../../components/Button';
import { ScanQrField } from './ScanQrField';
import { useSuccessHaptic } from './useSuccessHaptic';
import { CopyButton } from '../../components/CopyButton';
import { TextField, PasswordField } from '../../components/TextField';
import { SendFinalNotice } from '../../components/SendFinalNotice';
import { TokenIcon } from '../../components/BrandLogo';
import { useLiveStore, walletsOnChain } from '../../store/liveStore';
import type { NebSendPlan } from '../../store/nebSend';
import { NEB_TARGET, NEB_CHAIN, nebExplorerTxUrl } from '../../store/nebChain';
import { typedAmount } from '../../services/chain/amounts';
import { parseNeb, formatNeb, isValidNebAddress } from '../../services/chain/neb';
import { LiveNav } from './LiveNav';
import { ContactsPicker, MyWalletsPicker, SaveContactPanel } from './RecipientPickers';
import { useSending } from './useSending';
import { withTicker } from './firstLoad';

interface LiveSendNebProps {
  onBack(): void;
  onDone?(): void;
}

type SendStep = 'form' | 'review' | 'success';

export const NEB_PENDING_NOTICE = 'Waiting for your last payment to confirm.';
export const NEB_LOCK_NOTICE =
  'This address was locked or moved to another key type by other software, so this wallet can no longer spend from it.';
export const NEB_SWEEP_HINT = 'Sending your entire spendable balance. The exact amount is shown on the next screen.';
export const NEB_BAD_ADDRESS = 'That is not a valid NEB address. NEB addresses start with neb1.';

/** Same pause as every other Send screen's success step. */
const SUCCESS_AUTO_RETURN_MS = 4_000;

/** First-glance filter for the contacts list; the real check is isValidNebAddress. */
function looksLikeNebAddress(address: string): boolean {
  return address.startsWith('neb1') && (address.length === 62 || address.length === 63);
}

/** A NebSendError (or any error) -> the sentence the screen shows. The store
 *  layer already writes every message in plain words. */
export function friendlyNebSendError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong sending NEB. Try again in a moment.';
}

export function LiveSendNeb({ onBack, onDone }: LiveSendNebProps) {
  const neb = useLiveStore((s) => s.neb);
  const reviewed = useLiveStore((s) => s.nebSend) as NebSendPlan | null;
  // Sent once and no more, whatever comes of it: the store lets the plan go as it leaves. The review stays, with
  // the answer on it.
  const [sent, setSent] = useState<NebSendPlan | null>(null);
  const plan = reviewed ?? sent;
  const loadingPlan = useLiveStore((s) => s.loadingNebSend);
  const buildNebSend = useLiveStore((s) => s.buildNebSend);
  const confirmNebSend = useLiveStore((s) => s.confirmNebSend);
  const clearNebSend = useLiveStore((s) => s.clearNebSend);
  const wallets = useLiveStore((s) => s.wallets);
  const activeWalletId = useLiveStore((s) => s.activeWalletId);
  const addressBook = useLiveStore((s) => s.addressBook);
  const addContact = useLiveStore((s) => s.addContact);
  const requirePasswordToSend = useLiveStore((s) => s.requirePasswordToSend);
  const verifyPassword = useLiveStore((s) => s.verifyPassword);
  const arm = useLiveStore((s) => s.arm);
  const refresh = useLiveStore((s) => s.refresh);

  const activeWallet = wallets.find((w) => w.id === activeWalletId);
  const isPasswordless = (activeWallet?.passwordless ?? false) || (activeWallet?.noSendPassword ?? false);
  const requirePassword = requirePasswordToSend && !isPasswordless;
  // With "Require password to send" on, the confirm step also asks for the
  // "I understand" tick before its button works. Off, the review itself is the
  // confirmation: a plain notice stands where the tick was, and pressing the
  // button arms the broadcast gate for that one attempt.
  const askConfirmTick = requirePasswordToSend;

  const snapshot = neb?.snapshot ?? null;
  const spendable = snapshot?.spendableTotal ?? 0n;
  const maturing = snapshot?.maturingTotal ?? 0n;
  const pendingSend = neb?.pendingSend ?? null;
  const lockBlocked = snapshot !== null && snapshot.lock.state !== 'open';
  const blocked = lockBlocked || pendingSend !== null;

  const myWallets = walletsOnChain(wallets, NEB_TARGET).filter((w) => w.id !== activeWalletId && w.address);
  const chainContacts = addressBook.filter((c) => looksLikeNebAddress(c.address));

  const [step, setStep] = useState<SendStep>('form');
  useSuccessHaptic(step === 'success');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [sweep, setSweep] = useState(false);
  const [recipientError, setRecipientError] = useState('');
  const [fieldError, setFieldError] = useState('');

  const [armed, setArmed] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const { sending, send } = useSending();
  const [broadcastError, setBroadcastError] = useState('');
  const [successTxid, setSuccessTxid] = useState('');

  // Leaving gives up the review, one still being asked for too.
  useEffect(() => () => clearNebSend(), [clearNebSend]);

  const handleDone = useCallback(() => {
    clearNebSend();
    void refresh({ silent: true });
    (onDone ?? onBack)();
  }, [clearNebSend, refresh, onDone, onBack]);

  const doneRef = useRef(handleDone);
  useEffect(() => {
    doneRef.current = handleDone;
  }, [handleDone]);
  useEffect(() => {
    if (step !== 'success') return;
    const timer = setTimeout(() => doneRef.current(), SUCCESS_AUTO_RETURN_MS);
    return () => clearTimeout(timer);
  }, [step]);

  const trimmedTo = to.trim();
  const alreadySaved = chainContacts.some((c) => c.address === trimmedTo);
  const isOwnWallet = myWallets.some((w) => w.address === trimmedTo);
  const canSaveContact = looksLikeNebAddress(trimmedTo) && !alreadySaved && !isOwnWallet;

  const fillRecipient = (addr: string) => {
    setTo(addr);
    setRecipientError('');
  };

  const toggleMax = () => {
    if (sweep) {
      setSweep(false);
      return;
    }
    setSweep(true);
    setAmount('');
    setFieldError('');
  };

  // 25 / 50 / 75 % of the spendable balance, in base units (exact, floored).
  // The fee comes on top, so at these shares it always fits; "all of it" is
  // Max, which is a sweep and takes the fee out of the amount.
  const fillPct = (pct: number) => {
    setAmount(formatNeb((spendable * BigInt(pct)) / 100n));
    setSweep(false);
    setFieldError('');
  };

  const setAmountManual = (val: string) => {
    setAmount(val);
    setSweep(false);
    setFieldError('');
  };

  const handleBuild = async (e: React.FormEvent) => {
    e.preventDefault();
    setFieldError('');
    setRecipientError('');
    if (blocked) return;

    if (!trimmedTo) {
      setRecipientError('Recipient address is required.');
      return;
    }
    if (!isValidNebAddress(trimmedTo)) {
      setRecipientError(NEB_BAD_ADDRESS);
      return;
    }
    if (!sweep) {
      if (!amount.trim()) {
        setFieldError('Enter an amount, or use Max to send the rest of your balance.');
        return;
      }
      let base: bigint;
      try {
        base = parseNeb(typedAmount(amount));
      } catch (err) {
        setFieldError(err instanceof Error && err.message ? err.message : 'Enter a valid amount.');
        return;
      }
      if (base <= 0n) {
        setFieldError('Enter an amount greater than 0.');
        return;
      }
      if (base > spendable) {
        setFieldError('That is more than your spendable balance.');
        return;
      }
    }

    try {
      await buildNebSend({ to: trimmedTo, amount: typedAmount(amount), sweep });
      setStep('review');
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const message = friendlyNebSendError(err);
      if (code === 'recipient' || code === 'pq-not-yet') setRecipientError(message);
      else setFieldError(message);
    }
  };

  const handleBack = () => {
    if (step === 'review') {
      clearNebSend();
      setArmed(false);
      setPassword('');
      setPasswordError('');
      setBroadcastError('');
      arm(false);
      setStep('form');
    } else {
      onBack();
    }
  };

  const handleArmToggle = (val: boolean) => {
    setArmed(val);
    arm(val);
  };

  const handleBroadcast = async () => {
    if (!reviewed) return;
    setSent(reviewed);
    setBroadcastError('');
    setPasswordError('');

    if (requirePassword) {
      const ok = await verifyPassword(password);
      if (!ok) {
        setPasswordError('Incorrect password');
        return;
      }
    }
    // No tick armed the gate on this setting: the press itself is the arming act.
    if (!askConfirmTick) arm(true);

    try {
      const { txid } = await confirmNebSend();
      setSuccessTxid(txid);
      setStep('success');
    } catch (err) {
      setBroadcastError(friendlyNebSendError(err));
      // The payment may have gone out (a dropped connection): show the pending block.
      void refresh({ silent: true });
    } finally {
      arm(false);
      setArmed(false);
    }
  };

  const explorerUrl = successTxid ? nebExplorerTxUrl(successTxid) : null;

  if (step === 'success') {
    return (
      <div className="app-frame screen-enter">
        <div className="sub-header">
          <button type="button" className="icon-btn" onClick={handleDone} aria-label="Back">
            <ChevronLeft size={20} />
          </button>
          <h2>Sent</h2>
          <span />
        </div>
        <div className="app-content">
          <div className="result-screen">
            <div className="result-icon success">
              <CheckCircle size={32} />
            </div>
            <h3>Broadcast successful</h3>
            <p>Your payment has been submitted to the NEB network. It confirms in about a minute.</p>
            <div className="card" style={{ marginTop: 16, width: '100%', textAlign: 'left' }} data-testid="live-neb-send-txid">
              <div className="section-label" style={{ marginTop: 0 }}>Transaction id</div>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                <span className="mono" style={{ fontSize: 11, wordBreak: 'break-all', color: 'var(--text-dim)', flex: 1 }}>
                  {successTxid}
                </span>
                <CopyButton value={successTxid} label="Copy transaction id" size={14} testId="live-neb-send-txid-copy" />
              </div>
            </div>
            {explorerUrl && (
              <a
                href={explorerUrl}
                target="_blank"
                rel="noreferrer"
                className="btn btn-secondary btn-sm"
                data-testid="live-neb-send-explorer-link"
                style={{ marginTop: 12 }}
              >
                Open in explorer
              </a>
            )}
            <Button block onClick={handleDone} style={{ marginTop: 12 }}>
              Done
            </Button>
            <p className="text-faint" style={{ fontSize: 10.5, marginTop: 10 }}>
              Returning to your wallet in a few seconds…
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (step === 'review' && plan) {
    const sendDisabled = !reviewed || (askConfirmTick && !armed);
    return (
      <div className="app-frame screen-enter">
        <div className="sub-header">
          <button type="button" className="icon-btn" onClick={handleBack} aria-label="Back" disabled={sending}>
            <ChevronLeft size={20} />
          </button>
          <h2>Review send</h2>
          <span />
        </div>
        <div className="app-content send-pinned" data-testid="live-neb-send-review">
          <div className="send-scroll">
            <div className="banner warning" style={{ marginBottom: 14 }}>
              <AlertTriangle size={14} />
              This broadcasts a real NEB transaction to the NEB network. Sends cannot be undone.
            </div>

            {plan.warnings.map((w, i) => (
              <div className="banner info" style={{ marginBottom: 10 }} key={i} data-testid={`live-neb-send-warning-${i}`}>
                {w}
              </div>
            ))}

            <div className="card solid" style={{ marginBottom: 14 }}>
              <div className="summary-table">
                <div className="sum-row">
                  <span className="sum-key">To</span>
                  <span className="sum-val mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>{plan.to}</span>
                </div>
                <div className="sum-row">
                  <span className="sum-key">Amount</span>
                  <span className="sum-val" data-testid="live-neb-send-amount-row">{plan.amountNeb} NEB</span>
                </div>
                <div className="sum-row" data-testid="live-neb-send-fee" data-fee-base={plan.signed.fee.toString()}>
                  <span className="sum-key">Network fee</span>
                  <span className="sum-val">{plan.feeNeb} NEB</span>
                </div>
                <div className="sum-row" data-testid="live-neb-send-total">
                  <span className="sum-key">Total</span>
                  <span className="sum-val">{plan.totalNeb} NEB</span>
                </div>
              </div>
            </div>
          </div>{/* /send-scroll */}
          <div className="send-cta">
            <div className="section-label">Confirm &amp; Send</div>
            <div className="card" style={{ marginBottom: 14 }}>
              {askConfirmTick ? (
                <div
                  role="checkbox"
                  aria-checked={armed}
                  tabIndex={0}
                  data-testid="live-neb-arm-checkbox"
                  onClick={() => handleArmToggle(!armed)}
                  onKeyDown={(e) => {
                    if (e.key === ' ' || e.key === 'Enter') {
                      e.preventDefault();
                      handleArmToggle(!armed);
                    }
                  }}
                  style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}
                >
                  <div
                    style={{
                      width: 18,
                      height: 18,
                      borderRadius: 5,
                      border: `2px solid ${armed ? 'var(--danger)' : 'var(--border-strong)'}`,
                      background: armed ? 'var(--danger-bg)' : 'transparent',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      marginTop: 1,
                      transition: 'all 0.15s',
                    }}
                  >
                    {armed && <span style={{ color: 'var(--danger)', fontSize: 11, fontWeight: 700 }}>✓</span>}
                  </div>
                  <span style={{ fontSize: 12, lineHeight: 1.5 }}>
                    I understand this sends real NEB and cannot be undone.
                  </span>
                </div>
              ) : (
                <SendFinalNotice>This sends real NEB and cannot be undone.</SendFinalNotice>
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
                  testId="live-neb-send-password"
                  enterClicks="live-neb-broadcast"
                />
                {passwordError && (
                  <span
                    role="alert"
                    data-testid="live-neb-send-password-error"
                    style={{ fontSize: 11.5, color: 'var(--danger)', display: 'block', marginTop: 4 }}
                  >
                    {passwordError}
                  </span>
                )}
              </div>
            )}

            {broadcastError && (
              <div className="banner danger" style={{ marginBottom: 14 }} data-testid="live-neb-send-error">
                {broadcastError}
              </div>
            )}

            <div style={{ display: 'flex', gap: 9 }}>
              <Button variant="secondary" onClick={handleBack} disabled={sending}>Back</Button>
              <Button
                block
                variant="danger"
                disabled={sendDisabled}
                loading={sending}
                onClick={() => void send(handleBroadcast)}
                data-testid="live-neb-broadcast"
              >
                Confirm & Send
              </Button>
            </div>
          </div>{/* /send-cta */}
        </div>
      </div>
    );
  }

  // step === 'form'
  return (
    <div className="app-frame screen-enter">
      <div className="sub-header">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Back">
          <ChevronLeft size={20} />
        </button>
        <h2>Send NEB</h2>
        <span />
      </div>
      <div className="app-content send-pinned">
        <form onSubmit={(e) => { void handleBuild(e); }}>
          <div className="send-scroll">
            {pendingSend && (
              <div className="banner warning" style={{ marginBottom: 12 }} data-testid="live-neb-pending-banner">
                <AlertTriangle size={14} />
                {NEB_PENDING_NOTICE}
              </div>
            )}
            {lockBlocked && (
              <div className="banner danger" style={{ marginBottom: 12 }} data-testid="live-neb-lock-banner">
                <AlertTriangle size={14} />
                {NEB_LOCK_NOTICE}
              </div>
            )}

            <ScanQrField
              label="Recipient address"
              placeholder="NEB address (starts with neb1)"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setRecipientError('');
              }}
              testId="live-neb-send-to"
              disabled={blocked}
              error={recipientError || undefined}
              onScan={fillRecipient}
              onError={setRecipientError}
              scanTestId="live-neb-send-scan"
            />

            <MyWalletsPicker wallets={myWallets} current={trimmedTo} onPick={fillRecipient} testIdPrefix="live-neb-send" />
            <ContactsPicker contacts={chainContacts} onPick={fillRecipient} testIdPrefix="live-neb-send" />
            <SaveContactPanel
              canSave={canSaveContact}
              recipient={trimmedTo}
              onSave={(label) => addContact(label, trimmedTo)}
              testIdPrefix="live-neb-send"
            />

            <TextField
              label="Amount (NEB)"
              placeholder="0.00"
              type="text"
              inputMode="decimal"
              value={sweep ? '' : amount}
              disabled={sweep || blocked}
              onChange={(e) => setAmountManual(e.target.value)}
              testId="live-neb-send-amount"
              error={fieldError || undefined}
            />

            {sweep && (
              <div className="text-dim" data-testid="live-neb-send-sweep-hint" style={{ fontSize: 11.5, margin: '6px 2px 0' }}>
                {NEB_SWEEP_HINT}
              </div>
            )}

            <div className="text-dim" data-testid="live-neb-send-available" style={{ fontSize: 11.5, margin: '6px 2px 8px' }}>
              Available: {withTicker(snapshot ? formatNeb(spendable) : 'Loading…', 'NEB')}
            </div>
            {maturing > 0n && (
              <div className="text-dim" data-testid="live-neb-send-maturing" style={{ fontSize: 11.5, margin: '0 2px 8px' }}>
                {formatNeb(maturing)} NEB maturing (mining rewards)
              </div>
            )}

            <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
              {[25, 50, 75].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  className="chip neutral"
                  data-testid={`live-neb-send-amt-${pct}`}
                  disabled={blocked || spendable === 0n}
                  onClick={() => fillPct(pct)}
                  style={{ flex: 1, justifyContent: 'center', cursor: blocked || spendable === 0n ? 'not-allowed' : 'pointer' }}
                >
                  {pct}%
                </button>
              ))}
              <button
                type="button"
                className={sweep ? 'chip' : 'chip neutral'}
                data-testid="live-neb-send-max"
                aria-pressed={sweep}
                disabled={blocked || spendable === 0n}
                onClick={toggleMax}
                style={{ flex: 1, justifyContent: 'center', cursor: blocked || spendable === 0n ? 'not-allowed' : 'pointer' }}
              >
                Max
              </button>
            </div>

            <div className="token-row" style={{ marginBottom: 10 }}>
              <TokenIcon assetId="NEB" size={30} />
              <div style={{ minWidth: 0, marginLeft: 8, flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 13 }}>NEB</div>
                <div className="text-dim" style={{ fontSize: 11.5 }}>{NEB_CHAIN.displayName}</div>
              </div>
            </div>
          </div>

          <div className="send-cta">
            <Button
              type="submit"
              block
              loading={loadingPlan}
              disabled={blocked}
              data-testid="live-neb-send-submit"
            >
              Review transaction
            </Button>
          </div>
        </form>
      </div>
      <LiveNav />
    </div>
  );
}
