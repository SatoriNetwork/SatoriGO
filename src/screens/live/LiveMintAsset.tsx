// Creating an asset on Evrmore: the form, the review, and what came of it.
// Its rules are in mintAsset.ts and services/chain/assetIssuePlan.ts.

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle, ChevronLeft, ChevronRight, Clock, Minus, Plus, XCircle } from 'lucide-react';
import { Button } from '../../components/Button';
import { SendFinalNotice } from '../../components/SendFinalNotice';
import { SyncStatusPill } from '../../components/SyncStatusPill';
import { PasswordField, TextField } from '../../components/TextField';
import { Toggle } from '../../components/Toggle';
import { liveService, useLiveStore } from '../../store/liveStore';
import { formatAmount, parseAmount } from '../../services/chain/amounts';
import { amountProblem, assetNameProblem, EVRMORE_ISSUE, ipfsBytes } from '../../services/chain/assetIssue';
import { NotEnoughCoinError, type IssueRequest } from '../../services/chain/assetIssuePlan';
import { CoinSendHeldError } from '../../services/chain/unansweredSend';
import { LiveNav } from './LiveNav';
import type { ChainToolProps } from './chainTools';
import { buildForReview, mintChain, sendReviewed, type IssueOutcome, type Reviewed } from './mintAsset';
import { useSuccessHaptic } from './useSuccessHaptic';

type Step = 'menu' | 'form' | 'review' | 'result';
type NameState = 'checking' | 'free' | 'taken' | 'unchecked';

/** How long typing rests before the name is asked of the network. */
const NAME_CHECK_MS = 400;

const evr = (sats: bigint) => `${formatAmount(sats, 8, { grouping: true })} EVR`;
const NEW_ASSET_BURN = evr(EVRMORE_ISSUE.burn.root.sats);

/** The amount typed, in the chain's units; or what is wrong with it. */
function readAmount(text: string, units: number): { sats: bigint } | { problem: string } {
  // More digits after the point than the places chosen: the way out is the row under the field.
  const places = /^\d*\.(\d+)$/.exec(text.trim())?.[1].length ?? 0;
  if (places > units) {
    return {
      problem:
        units === 0 ? 'Enter a whole number, or add decimal places below.'
        : units === 8 ? 'An asset has at most 8 digits after the point.'
        : `Too many digits after the point: add decimal places below, or enter at most ${units}.`,
    };
  }
  try {
    const sats = parseAmount(text, units) * 10n ** BigInt(8 - units);
    const problem = amountProblem(sats, units);
    return problem ? { problem } : { sats };
  } catch (err) {
    return { problem: err instanceof Error ? err.message : 'Enter an amount.' };
  }
}

function buildProblem(err: unknown): string {
  if (err instanceof NotEnoughCoinError) {
    return `Not enough EVR. This needs ${evr(err.burnSats + err.feeSats)}: ${evr(err.burnSats)} that is destroyed and a network fee of ${evr(err.feeSats)}. You have ${evr(err.haveSats)}, so ${evr(err.missingSats)} is missing.`;
  }
  const message = err instanceof Error ? err.message : String(err);
  if (message === 'ipfs-unreadable') return 'The IPFS text cannot be stored. Correct it or clear it.';
  if (message === 'wallet-changed') return 'The wallet or network changed. Nothing was made. Start again.';
  if (message === 'input-verify-failed' || message === 'input-value-mismatch') {
    return 'Your EVR could not be checked against the network. Nothing was made. Try again in a moment.';
  }
  return `This could not be prepared. Nothing was made. (${message})`;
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

export function LiveMintAsset({ onBack }: ChainToolProps) {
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

  const chainId = mintChain();
  const [step, setStep] = useState<Step>('menu');

  const [name, setName] = useState('');
  const [nameState, setNameState] = useState<NameState>('unchecked');
  // Counted up to ask for the same name once more.
  const [nameAsks, setNameAsks] = useState(0);
  const [amountText, setAmountText] = useState('');
  const [units, setUnits] = useState(0);
  const [reissuable, setReissuable] = useState(true);
  const [ipfsText, setIpfsText] = useState('');
  const [building, setBuilding] = useState(false);
  const [formError, setFormError] = useState('');

  const [reviewed, setReviewed] = useState<Reviewed | null>(null);
  const [ticked, setTicked] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  // The button only turns busy after the password check: a second tap is faster.
  const sendStarted = useRef(false);
  const [outcome, setOutcome] = useState<IssueOutcome | null>(null);
  useSuccessHaptic(outcome?.kind === 'made');

  const nameProblem = name === '' ? null : assetNameProblem(name, EVRMORE_ISSUE);
  const amount = amountText.trim() === '' ? null : readAmount(amountText, units);
  const ipfsTyped = ipfsText.trim();
  const ipfsProblem =
    ipfsTyped !== '' && ipfsBytes(ipfsTyped) === null
      ? 'This is not an IPFS hash that starts with Qm, nor a transaction ID of 64 characters. Correct it or clear it.'
      : null;

  // Is the name free: asked once typing rests, and only of a name the chain allows.
  useEffect(() => {
    if (name === '' || nameProblem !== null) return;
    let stale = false;
    const timer = setTimeout(() => {
      liveService()
        .assetOnChain(name)
        .then(
          (found) => !stale && setNameState(found === null ? 'free' : 'taken'),
          () => !stale && setNameState('unchecked'),
        );
    }, NAME_CHECK_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [name, nameProblem, nameAsks]);

  const typeName = (text: string) => {
    const typed = text.toUpperCase().trim();
    if (typed === name) return;
    setName(typed);
    setNameState('checking');
    setFormError('');
  };

  const checkNameAgain = () => {
    setNameState('checking');
    setNameAsks(nameAsks + 1);
  };

  // 'free' is only ever the answer for the name now in the field, and only a name the chain allows is asked for.
  const ready = nameState === 'free' && amount !== null && 'sats' in amount && ipfsProblem === null;

  const handleReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || building) return;
    setFormError('');
    setBuilding(true);
    const request: IssueRequest = { type: 'new', name, amountSats: amount.sats, units, reissuable, ipfsText };
    try {
      setReviewed(await buildForReview(request));
      // A new review is a new send: the guard against a second tap is per review.
      sendStarted.current = false;
      setTicked(false);
      setPassword('');
      setPasswordError('');
      setSendError('');
      setStep('review');
    } catch (err) {
      setFormError(buildProblem(err));
    } finally {
      setBuilding(false);
    }
  };

  const backToForm = () => {
    // A send that is out is waited for: leaving would lose what came of it.
    if (sending) return;
    if (outcome?.kind === 'not-made' && outcome.why === 'name-taken') setNameState('taken');
    setReviewed(null);
    setOutcome(null);
    setStep('form');
  };

  const handleSend = async () => {
    if (!reviewed || sendStarted.current) return;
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
      setOutcome(await sendReviewed(reviewed, { arm, broadcast }));
      setStep('result');
    } catch (err) {
      // Nothing was sent: an earlier send holds this one up (the wallet's own words), or the name check failed.
      setSendError(
        err instanceof CoinSendHeldError
          ? err.message
          : 'The name could not be checked just now, so nothing was sent. Try again in a moment.',
      );
      sendStarted.current = false;
    } finally {
      setSending(false);
    }
  };

  if (step === 'result' && outcome && reviewed) {
    const made = reviewed.plan.issue.name;
    return (
      <div className="app-frame screen-enter">
        <Header title="Create an asset" onBack={onBack} />
        <div className="app-content">
          <div className="result-screen" data-testid={`live-mint-result-${outcome.kind}`}>
            {outcome.kind === 'made' && (
              <>
                <div className="result-icon success"><CheckCircle size={32} /></div>
                <h3>{made} was made</h3>
                <p>It will show in your wallet in a moment.</p>
                <p data-testid="live-mint-wait-note">
                  It cannot be sent until the next block is in, about a minute from now.
                </p>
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
                <h3>{made} was not made</h3>
                <p data-testid="live-mint-nothing-burned">Nothing was destroyed and no fee was paid.</p>
                <p>
                  {outcome.why === 'name-taken' && 'Someone else took this name first. Choose another name.'}
                  {outcome.why === 'wallet-changed' && 'The wallet or network changed after the review.'}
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
                <p>
                  The network did not answer, so {made} may or may not have been made, and the {evr(reviewed.plan.burnSats)}{' '}
                  may or may not be gone.
                </p>
                <p>
                  Do not make it again now. Look at your wallet in a few minutes: if {made} is there, it was made.
                </p>
              </>
            )}
            {outcome.kind === 'not-made' && outcome.why !== 'wallet-changed' && (
              <Button block variant="secondary" onClick={backToForm} style={{ marginTop: 20 }} data-testid="live-mint-change">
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

  if (chainId === null) {
    return (
      <div className="app-frame screen-enter">
        <Header title="Create an asset" onBack={onBack} />
        <div className="app-content" data-testid="live-mint-unavailable">
          <p className="text-dim" style={{ fontSize: 12.5 }}>Assets can be created on Evrmore only.</p>
        </div>
        <LiveNav />
      </div>
    );
  }

  if (step === 'review' && reviewed) {
    const { issue, burnSats, feeSats } = reviewed.plan;
    const burn = evr(burnSats);
    return (
      <div className="app-frame screen-enter">
        <Header title="Review" onBack={backToForm} held={sending} />
        <div className="app-content send-pinned" data-testid="live-mint-review">
          <div className="send-scroll">
            <div className="banner warning" style={{ marginBottom: 14 }}>
              <AlertTriangle size={14} />
              Making this asset destroys {burn} for good. It cannot be undone.
            </div>
            <div className="card solid" style={{ marginBottom: 14 }}>
              <div className="summary-table">
                <div className="sum-row" data-testid="live-mint-review-name">
                  <span className="sum-key">You are making</span>
                  <span className="sum-val">{issue.name}</span>
                </div>
                {issue.type === 'new' && (
                  <div className="sum-row" data-testid="live-mint-review-amount">
                    <span className="sum-key">How many</span>
                    <span className="sum-val">{formatAmount(issue.amountSats, 8, { grouping: true })}</span>
                  </div>
                )}
                <div className="sum-row" data-testid="live-mint-review-units">
                  <span className="sum-key">Decimal places</span>
                  <span className="sum-val">{issue.units === 0 ? 'None: whole ones only' : issue.units}</span>
                </div>
                <div className="sum-row" data-testid="live-mint-review-change">
                  <span className="sum-key">Can be changed later</span>
                  <span className="sum-val">{issue.reissuable ? 'Yes: you can make more' : 'No: fixed for good'}</span>
                </div>
                {ipfsTyped !== '' && (
                  <div className="sum-row" data-testid="live-mint-review-ipfs">
                    <span className="sum-key">IPFS</span>
                    <span className="sum-val mono" style={{ fontSize: 11, wordBreak: 'break-all' }}>{ipfsTyped}</span>
                  </div>
                )}
                <div className="sum-row" data-testid="live-mint-review-burn">
                  <span className="sum-key">Destroyed for good</span>
                  <span className="sum-val" style={{ color: 'var(--danger)' }}>{burn}</span>
                </div>
                <div className="sum-row" data-testid="live-mint-review-fee">
                  <span className="sum-key">Network fee</span>
                  <span className="sum-val">{evr(feeSats)}</span>
                </div>
                <div className="sum-row">
                  <span className="sum-key">Arrives in</span>
                  <span className="sum-val">This wallet</span>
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
              ) : (
                <SendFinalNotice>{burn} is destroyed for good and cannot be returned.</SendFinalNotice>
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
              <Button variant="secondary" onClick={backToForm} disabled={sending}>Back</Button>
              <Button
                block
                variant="danger"
                disabled={askConfirmTick && !ticked}
                loading={sending}
                onClick={handleSend}
                data-testid="live-mint-send"
              >
                Create asset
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

  if (step === 'form') {
    const nameHint =
      name === '' ? '3 to 30 characters: capital letters, numbers, dots and underscores'
      : nameState === 'checking' ? 'Checking the name...'
      : nameState === 'free' ? 'This name is free'
      : undefined;
    const nameError =
      nameProblem ??
      (name === '' ? undefined
      : nameState === 'taken' ? 'This name is already taken'
      : nameState === 'unchecked' ? 'The name could not be checked. Check your connection.'
      : undefined);
    return (
      <div className="app-frame screen-enter">
        <Header title="New asset" onBack={() => setStep('menu')} pill />
        <div className="app-content send-pinned">
          <form onSubmit={handleReview}>
            <div className="send-scroll">
              <TextField
                label="Name"
                placeholder="MY_ASSET"
                value={name}
                onChange={(e) => typeName(e.target.value)}
                autoCapitalize="characters"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                maxLength={30}
                testId="live-mint-name"
                error={nameError}
                hint={nameHint}
                suffixEl={
                  nameState === 'free' ? (
                    <CheckCircle size={16} style={{ color: 'var(--success)', flexShrink: 0 }} />
                  ) : nameState === 'unchecked' && name !== '' ? (
                    <button
                      type="button"
                      className="chip neutral"
                      style={{ cursor: 'pointer', flexShrink: 0 }}
                      onClick={checkNameAgain}
                      data-testid="live-mint-name-again"
                    >
                      Check again
                    </button>
                  ) : undefined
                }
              />
              <TextField
                label="How many"
                placeholder="1000"
                inputMode="decimal"
                autoComplete="off"
                value={amountText}
                onChange={(e) => {
                  setAmountText(e.target.value);
                  setFormError('');
                }}
                testId="live-mint-amount"
                error={amount && 'problem' in amount ? amount.problem : undefined}
              />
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
                  disabled={units === 0}
                  onClick={() => setUnits(units - 1)}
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
                  onClick={() => setUnits(units + 1)}
                  data-testid="live-mint-units-more"
                >
                  <Plus size={16} />
                </button>
              </div>
              <div className="list-row" style={{ marginBottom: 10 }}>
                <span className="row-main">
                  <span className="row-title">Can be changed later</span>
                  <span className="row-desc">
                    {reissuable ? 'You can make more of it later' : 'Fixed for good: no more can ever be made'}
                  </span>
                </span>
                <Toggle checked={reissuable} onChange={setReissuable} label="Can be changed later" testId="live-mint-reissuable" />
              </div>
              <TextField
                label="IPFS hash or transaction ID (optional)"
                placeholder="Qm..."
                value={ipfsText}
                onChange={(e) => {
                  setIpfsText(e.target.value);
                  setFormError('');
                }}
                autoCapitalize="off"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                testId="live-mint-ipfs"
                error={ipfsProblem ?? undefined}
                hint="A file or note about the asset, kept with it"
              />
            </div>
            <div className="send-cta">
              {formError && (
                <div className="banner danger" data-testid="live-mint-form-error" style={{ marginBottom: 10 }}>
                  {formError}
                </div>
              )}
              <p className="text-faint" style={{ fontSize: 11.5, margin: '0 2px 8px' }}>
                Making it destroys {NEW_ASSET_BURN} for good, plus a small network fee.
              </p>
              <Button type="submit" block loading={building} disabled={!ready} data-testid="live-mint-review-open">
                Review
              </Button>
            </div>
          </form>
        </div>
        <LiveNav />
      </div>
    );
  }

  return (
    <div className="app-frame screen-enter">
      <Header title="Create an asset" onBack={onBack} pill />
      <div className="app-content" data-testid="live-mint-menu">
        <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '0 2px 12px' }}>
          An asset is a token of your own on Evrmore, under a name nobody else can use. Making one destroys EVR for
          good.
        </p>
        <div className="stack">
          <button type="button" className="list-row" onClick={() => setStep('form')} data-testid="live-mint-new">
            <span className="row-icon">
              <Plus size={17} />
            </span>
            <span className="row-main">
              <span className="row-title">New asset</span>
              <span className="row-desc">A name of your own, and how many to make. Destroys {NEW_ASSET_BURN}.</span>
            </span>
            <ChevronRight size={16} className="text-faint" />
          </button>
        </div>
      </div>
      <LiveNav />
    </div>
  );
}
