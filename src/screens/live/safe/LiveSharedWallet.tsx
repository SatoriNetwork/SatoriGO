// One shared wallet (Safe): what it holds, its owners, the payments that wait, and signing, sending, rejecting and
// passing on one of them. store/safePayments.ts does all of that; this screen draws it and asks before anything is
// signed, with the tick and the password a send asks for. Nothing is imported at run time from services/chain/evm (the
// build flag).

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, Info, RefreshCw, ScanLine } from 'lucide-react';
import { nativeScanQr } from '#platform-native';
import { Button } from '../../../components/Button';
import { CopyButton } from '../../../components/CopyButton';
import { QRCodeView } from '../../../components/QRCodeView';
import { RecipientRiskBanners } from '../../../components/RecipientRiskBanners';
import { SendFinalNotice } from '../../../components/SendFinalNotice';
import { PasswordField, TextField } from '../../../components/TextField';
import { UntrustedTokenBadge } from '../../../components/UntrustedTokenBadge';
import { formatAmount, parseAmount } from '../../../services/chain/amounts';
import { displaySymbol } from '../../../services/displaySymbol';
import { assessRecipient } from '../../../services/recipientRisk';
import { useLiveStore, walletsOnChain } from '../../../store/liveStore';
import {
  isSafeOwner,
  nextSafeNonce,
  sameAddress,
  safeSigner,
  useSafePayments,
  type SafeDraft,
  type SafeHolding,
  type SafePayment,
  type SafeSendQuote,
  type SafeSent,
  type SafeToken,
} from '../../../store/safePayments';
import type { SafeTxMeaning } from '../../../services/chain/evm/safe';
import { CameraRefused, cameraRefusal, useCameraRefusal } from '../CameraRefused';
import { LiveNav } from '../LiveNav';
import { ContactsPicker, MyWalletsPicker } from '../RecipientPickers';
import { ScanQrField } from '../ScanQrField';
import { PULL_TRIGGER, usePullToRefresh } from '../usePullToRefresh';
import { shortAccountAddress } from '../walletGroups';

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO_RE = /^0x0{40}$/i;
/** A longer text makes a QR code a phone cannot read. */
const MAX_QR_TEXT = 1800;

interface Props {
  chainKey: string;
  address: string;
  name?: string;
  onBack(): void;
}

type View =
  | { name: 'main' }
  | { name: 'payment'; hash: string }
  | { name: 'pay' }
  | { name: 'take' }
  | { name: 'sign'; draft: SafeDraft; rejecting: boolean; back: View }
  | { name: 'send'; quote: SafeSendQuote; back: View };

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** What an address is called in this wallet, or null. */
function useNameOf() {
  const wallets = useLiveStore((s) => s.wallets);
  const contacts = useLiveStore((s) => s.addressBook);
  return (address: string): string | null =>
    wallets.find((w) => w.address && sameAddress(w.address, address))?.name ??
    contacts.find((c) => sameAddress(c.address, address))?.label ??
    null;
}

function useWords() {
  const chain = useSafePayments((s) => s.chain);
  const tokens = useSafePayments((s) => s.tokens);
  const nameOf = useNameOf();
  const token = (address: string): SafeToken => tokens[address.toLowerCase()] ?? { address, symbol: null, decimals: null };
  /** "5 USDC", or "5 of token 0x...": a token this wallet does not list is its address, never a name. */
  const amountOf = (amount: bigint, t: SafeToken | null): string => {
    if (!t) return `${formatAmount(amount, chain!.nativeDecimals)} ${chain!.nativeTicker}`;
    const number = t.decimals === null || t.decimals > 36 ? `${amount} units` : formatAmount(amount, t.decimals);
    return t.symbol ? `${number} ${displaySymbol(t.symbol)}` : `${number} of token ${t.address}`;
  };
  const short = (address: string) => {
    const name = nameOf(address);
    return name ? `${name} (${shortAccountAddress(address)})` : shortAccountAddress(address);
  };
  return { chain, nameOf, short, token, amountOf };
}

const SETTINGS_WORDS: Record<string, string> = {
  addOwner: 'Add an owner',
  removeOwner: 'Remove an owner',
  swapOwner: 'Replace an owner',
  changeThreshold: 'Change how many owners must sign',
  enableModule: 'Add a module, which can spend without any signature',
  disableModule: 'Remove a module',
  setGuard: 'Add or remove a guard',
  setModuleGuard: 'Add or remove a module guard',
  setFallbackHandler: 'Change the helper contract',
  upgrade: 'Change the contract version',
};

/** What a payment does, the address it names (and what that address is to it) and, when it cannot be signed here, why. */
function describe(meaning: SafeTxMeaning, nonce: bigint, words: ReturnType<typeof useWords>): { title: string; to: string | null; toIs?: string; why: string | null } {
  const { amountOf, token } = words;
  switch (meaning.kind) {
    case 'coin':
      return { title: `Send ${amountOf(meaning.amount, null)}`, to: meaning.to, why: null };
    case 'token':
      return { title: `Send ${amountOf(meaning.amount, token(meaning.token))}`, to: meaning.to, why: null };
    case 'cancel':
      return { title: `Reject payment number ${nonce}`, to: null, why: null };
  }
  switch (meaning.why) {
    case 'delegatecall':
      return {
        title: meaning.batch ? 'Several actions in one batch' : "Run another contract's code as the shared wallet",
        to: meaning.to,
        toIs: 'Code from',
        why: 'It could take everything the shared wallet holds, and this app cannot show what it does, so it cannot be signed here.',
      };
    case 'refund':
      return {
        title: 'Pays a fee out of the shared wallet',
        to: meaning.refundTo,
        toIs: 'Fee to',
        why: 'It pays whoever sends it from the shared wallet, on top of what it shows, so it cannot be signed here.',
      };
    case 'settings':
      return {
        title: meaning.action ? SETTINGS_WORDS[meaning.action] : 'Change the shared wallet itself',
        to: null,
        why: "Changes to the shared wallet cannot be signed here. Safe's own app can.",
      };
    case 'approve': {
      const t = token(meaning.token);
      const what = meaning.unlimited ? `all its ${t.symbol ? displaySymbol(t.symbol) : `token ${t.address}`}` : amountOf(meaning.amount, t);
      return { title: `Let an address spend ${what}`, to: meaning.spender, toIs: 'Spender', why: 'Allowances cannot be signed here.' };
    }
    case 'call':
      return {
        title: meaning.value > 0n ? `Call a contract with ${amountOf(meaning.value, null)}` : 'Call a contract',
        to: meaning.to,
        toIs: 'Contract',
        why: 'This app cannot show what this call does, so it cannot be signed here.',
      };
  }
}

/** "Paid 0.1 ETH to Bob (0x...)" and the other ways a sending ends. */
function sentWords(sent: SafeSent, what: string): { tone: 'info' | 'warning' | 'danger'; text: string } {
  const n = sent.tx.nonce;
  switch (sent.kind) {
    case 'pending':
      return {
        tone: 'info',
        text: sent.late
          ? 'Sent, but not confirmed yet. Look it up in the explorer before doing anything else.'
          : 'Sent. Waiting for the network to confirm it.',
      };
    case 'done':
      return {
        tone: 'info',
        text:
          sent.meaning.kind === 'cancel'
            ? `Rejected. Number ${n} is used up, so the other payment with that number can no longer happen.`
            : `Paid: ${what}.`,
      };
    case 'payment-failed':
      return { tone: 'danger', text: `Sent, but the payment failed inside the shared wallet. Nobody was paid, and number ${n} is used up.` };
    case 'number-used':
      return {
        tone: 'danger',
        text: `Your sending did not go through: someone else used number ${n} first. It may already have been paid. Check what the shared wallet holds before paying again.`,
      };
    case 'reverted':
      return { tone: 'danger', text: 'The network refused it. Nothing was paid.' };
    case 'unclear':
      return { tone: 'warning', text: 'It was confirmed, but the shared wallet did not say what happened. Check what it holds before paying again.' };
  }
}

// ---------------------------------------------------------------------------
// Small parts
// ---------------------------------------------------------------------------

function Banner({ tone, testId, children }: { tone: 'info' | 'warning' | 'danger'; testId?: string; children: ReactNode }) {
  return (
    <div className={`banner ${tone}`} data-testid={testId} style={{ alignItems: 'flex-start', marginBottom: 10 }}>
      {tone === 'info' ? <Info size={14} style={{ flexShrink: 0, marginTop: 2 }} /> : <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />}
      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{children}</span>
    </div>
  );
}

function Row({ label, children, mono }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="sum-row">
      <span className="sum-key">{label}</span>
      <span className={mono ? 'sum-val mono' : 'sum-val'} style={{ overflowWrap: 'anywhere', ...(mono ? { fontSize: 11 } : {}) }}>
        {children}
      </span>
    </div>
  );
}

function Frame({ title, onBack, right, children, rootRef, footer }: {
  title: string;
  onBack(): void;
  right?: ReactNode;
  children: ReactNode;
  rootRef?: React.RefObject<HTMLDivElement>;
  footer?: ReactNode;
}) {
  return (
    <div className="app-frame screen-enter" ref={rootRef}>
      <div className="sub-header">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Back" data-testid="live-safe-back">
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

/** The payments sent from here, or one of them, and how each went. */
function SentList({ only }: { only?: string }) {
  const words = useWords();
  const sent = useSafePayments((s) => s.sent);
  return (
    <>
      {sent.filter((s) => !only || s.hash === only).map((s) => {
        const what = describe(s.meaning, s.tx.nonce, words);
        const said = sentWords(s, `${what.title.replace(/^Send /, '')}${what.to ? ` to ${words.short(what.to)}` : ''}`);
        return (
          <Banner key={s.txid} tone={said.tone} testId="live-safe-sent">
            {said.text}{' '}
            <a href={s.explorerUrl} target="_blank" rel="noreferrer">Open in explorer</a>
          </Banner>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------------------
// The confirm step, for a signature as for a send
// ---------------------------------------------------------------------------

function Confirm({ label, rejecting, blocked, onBack, onConfirm }: {
  label: string;
  rejecting?: boolean;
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
  const [working, setWorking] = useState(false);
  const final = rejecting ? 'A rejection that is sent cannot be undone.' : 'This moves real money and cannot be undone.';
  // A second tap while the password is being checked must not sign or send twice.
  const started = useRef(false);

  const go = async () => {
    if (started.current) return;
    started.current = true;
    setError('');
    try {
      if (needsPassword && !(await verifyPassword(password))) {
        setError('Incorrect password');
        return;
      }
      setWorking(true);
      await onConfirm();
    } finally {
      started.current = false;
      setWorking(false);
    }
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
        <Button variant="secondary" onClick={onBack}>Back</Button>
        <Button
          block
          variant="danger"
          disabled={blocked || (requirePasswordToSend && !armed)}
          loading={working}
          onClick={() => void go()}
          data-testid="live-safe-confirm"
        >
          {label}
        </Button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------

export function LiveSharedWallet({ chainKey, address, name, onBack }: Props) {
  const open = useSafePayments((s) => s.open);
  const close = useSafePayments((s) => s.close);
  const refresh = useSafePayments((s) => s.refresh);
  const ref = useSafePayments((s) => s.ref);
  const { safe, payments, loading, problem, sent } = useSafePayments();
  const [view, setView] = useState<View>({ name: 'main' });
  const [notice, setNotice] = useState<{ tone: 'info' | 'warning' | 'danger'; text: string } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const { pull, refreshing } = usePullToRefresh(rootRef, refresh, __NATIVE__ && view.name === 'main');

  useEffect(() => {
    setView({ name: 'main' });
    setNotice(null);
    void open({ chainKey, address });
    return close;
  }, [chainKey, address, open, close]);

  const title = name || 'Shared wallet';
  const go = (next: View) => {
    setNotice(null);
    setView(next);
  };
  const banner = notice && <Banner tone={notice.tone} testId="live-safe-notice">{notice.text}</Banner>;
  const payment = view.name === 'payment' ? payments.find((p) => p.hash === view.hash) : undefined;
  const gone = view.name === 'payment' && !payment ? sent.find((s) => s.hash === view.hash) : undefined;

  if (!ref || !safe) {
    return (
      <Frame title={title} onBack={onBack}>
        {problem && <Banner tone="danger" testId="live-safe-problem">{problem}</Banner>}
        {loading && <p className="text-dim">Reading the shared wallet…</p>}
        {!loading && (
          <Button block variant="secondary" onClick={() => void refresh()} data-testid="live-safe-refresh">Try again</Button>
        )}
      </Frame>
    );
  }

  if (view.name === 'sign') {
    return <SignStep view={view} go={go} setNotice={setNotice} setView={setView} />;
  }
  if (view.name === 'send') {
    return <SendStep view={view} go={go} setNotice={setNotice} setView={setView} />;
  }
  if (view.name === 'pay') {
    return <PayForm banner={banner} go={go} />;
  }
  if (view.name === 'take') {
    return <Take go={go} />;
  }
  if (view.name === 'payment') {
    const shown = payment ?? gone;
    const number = shown?.tx.nonce.toString();
    return (
      <Frame title={!shown ? 'Payment' : shown.meaning.kind === 'cancel' ? `Rejection of number ${number}` : `Payment number ${number}`} onBack={() => go({ name: 'main' })}>
        {banner}
        <SentList only={view.hash} />
        {payment && <Payment key={payment.hash} payment={payment} go={go} setNotice={setNotice} />}
        {!shown && <p className="text-dim" data-testid="live-safe-payment">This payment no longer waits: its number is used.</p>}
      </Frame>
    );
  }

  return (
    <Frame
      title={title}
      onBack={onBack}
      rootRef={rootRef}
      right={
        <button type="button" className="icon-btn" onClick={() => void refresh()} aria-label="Refresh" data-testid="live-safe-refresh" disabled={loading}>
          <RefreshCw size={17} className={loading ? 'spin' : ''} />
        </button>
      }
      footer={
        (pull > 0 || refreshing) && (
          <div className="pull-refresh" style={{ transform: `translate(-50%, ${pull}px)`, opacity: Math.min(1, pull / PULL_TRIGGER) }} aria-hidden>
            <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
          </div>
        )
      }
    >
      {banner}
      <Main go={go} />
    </Frame>
  );
}

function Main({ go }: { go(view: View): void }) {
  const words = useWords();
  const { nameOf, short, amountOf, chain } = words;
  const { safe, payments, holdings, holdingsComplete, problem, serviceNote, leftOut, more, loading } = useSafePayments();
  const wallets = useLiveStore((s) => s.wallets);
  useLiveStore((s) => s.address);
  if (!safe || !chain) return null;
  const account = safeSigner();
  const owner = isSafeOwner(safe, account);
  const other = owner ? undefined : wallets.find((w) => isSafeOwner(safe, w.address));
  const version = safe.version;

  return (
    <>
      {problem && <Banner tone="danger" testId="live-safe-problem">{problem}</Banner>}
      <div data-testid="live-safe-warnings">
        {safe.modules.map((m) => (
          <Banner key={m} tone="danger">A module on this shared wallet can spend from it without any signature: {m}</Banner>
        ))}
        {safe.guard && <Banner tone="warning">A guard contract can block any payment of this shared wallet: {safe.guard}</Banner>}
        {safe.foreignHandler && (
          <Banner tone="danger">A helper contract that is not Safe's own can sign for this shared wallet on its own, for some tokens: {safe.foreignHandler}</Banner>
        )}
        {!version && (
          <Banner tone="warning">
            This app cannot sign or send for this version of shared wallet{safe.named ? ` (${safe.named})` : ''}. You can look.
          </Banner>
        )}
      </div>
      <SentList />

      <div className="card solid" style={{ marginBottom: 14 }} data-testid="live-safe-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="mono" style={{ fontSize: 11.5, overflowWrap: 'anywhere', flex: 1 }}>{safe.address}</span>
          <CopyButton value={safe.address} label="Copy the shared wallet's address" />
        </div>
        <div className="text-dim" style={{ fontSize: 12, marginTop: 8 }}>
          On {chain.displayName}. {safe.threshold} of {safe.owners.length} owners must sign every payment.
        </div>
      </div>

      <div className="section-label">Holds</div>
      <div className="card solid" style={{ marginBottom: 14 }} data-testid="live-safe-holds">
        {holdings.map((h) => (
          <div key={h.token?.address ?? 'coin'} style={{ display: 'flex', gap: 7, alignItems: 'center', padding: '3px 0', fontSize: 13.5 }}>
            <span style={{ overflowWrap: 'anywhere', minWidth: 0 }}>{amountOf(h.amount, h.token)}</span>
            {h.token?.symbol && <UntrustedTokenBadge symbol={h.token.symbol} />}
          </div>
        ))}
        {!holdingsComplete && <div className="text-dim" style={{ fontSize: 11.5 }}>Some balances did not answer. Refresh to try again.</div>}
        <div className="text-dim" style={{ fontSize: 11, marginTop: 6 }}>Another token shows once you add it to your wallet.</div>
      </div>

      <div className="section-label">Waiting ({payments.length})</div>
      {(serviceNote || leftOut > 0 || more) && (
        <div data-testid="live-safe-service">
          {serviceNote && <Banner tone="warning">{serviceNote}</Banner>}
          {leftOut > 0 && (
            <Banner tone="warning">{leftOut} waiting payment{leftOut > 1 ? 's' : ''} from Safe's service could not be read and {leftOut > 1 ? 'are' : 'is'} not shown.</Banner>
          )}
          {more && <Banner tone="warning">More payments wait than are shown here.</Banner>}
        </div>
      )}
      {!payments.length && <p className="text-dim" style={{ fontSize: 12.5 }}>{loading ? 'Looking…' : 'Nothing is waiting to be signed.'}</p>}
      {payments.map((p) => {
        const said = describe(p.meaning, p.tx.nonce, words);
        return (
          <button key={p.hash} type="button" className="list-row" data-testid="live-safe-waiting" onClick={() => go({ name: 'payment', hash: p.hash })} style={{ width: '100%', textAlign: 'left' }}>
            <span className="row-main">
              <span className="row-title" style={{ overflowWrap: 'anywhere', whiteSpace: 'normal' }}>{said.title}</span>
              <span className="text-dim" style={{ fontSize: 11.5 }}>
                {said.to && !said.why ? `To ${short(said.to)}. ` : ''}Number {p.tx.nonce.toString()}. {p.sentTxid ? 'Sent, not confirmed yet' : `${p.signed.length} of ${safe.threshold} signed`}
                {said.why ? '. Cannot be signed here' : ''}
              </span>
            </span>
            <ChevronRight size={16} style={{ flexShrink: 0 }} />
          </button>
        );
      })}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 9, margin: '12px 0' }}>
        {owner && version && (
          <Button block onClick={() => go({ name: 'pay' })} data-testid="live-safe-new">Pay from this wallet</Button>
        )}
        <Button block variant="secondary" onClick={() => go({ name: 'take' })} data-testid="live-safe-take">
          Add a payment from text or QR
        </Button>
      </div>

      <div className="text-dim" style={{ fontSize: 12, marginBottom: 14, lineHeight: 1.5 }} data-testid="live-safe-account">
        {!account
          ? 'Switch to an Ethereum-type account of yours to sign or send.'
          : owner
            ? `Signing as ${nameOf(account) ?? 'this account'} (${shortAccountAddress(account)}), an owner.`
            : `${nameOf(account) ?? 'This account'} (${shortAccountAddress(account)}) is not one of the owners, so it can look but cannot sign.`}
        {other ? ` Your account ${other.name} is an owner: switch to it on the wallet's home to sign.` : ''}
      </div>

      <div className="section-label">Owners</div>
      <div className="card solid" style={{ marginBottom: 14 }}>
        {safe.owners.map((o) => (
          <div key={o} data-testid="live-safe-owner" style={{ padding: '4px 0' }}>
            <div style={{ fontSize: 12.5, fontWeight: 600 }}>
              {nameOf(o) ?? 'Owner'}
              {account && sameAddress(o, account) ? ' (signing now)' : ''}
            </div>
            <div className="mono text-dim" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>{o}</div>
          </div>
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// One payment
// ---------------------------------------------------------------------------

/** The wallet's own look at a recipient: an address that only imitates a known one, and the two that are a mistake. */
function Recipient({ to }: { to: string }) {
  const safe = useSafePayments((s) => s.safe)!;
  const isContract = useSafePayments((s) => s.isContract);
  const wallets = useLiveStore((s) => s.wallets);
  const contacts = useLiveStore((s) => s.addressBook);
  const txs = useLiveStore((s) => s.txs);
  const [contract, setContract] = useState(false);
  const valid = EVM_ADDRESS_RE.test(to);
  useEffect(() => {
    setContract(false);
    if (!valid) return;
    let here = true;
    const timer = setTimeout(() => void isContract(to).then((yes) => here && setContract(yes)), 400);
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [to, valid, isContract]);
  if (!valid) return null;
  if (ZERO_RE.test(to)) return <Banner tone="danger">This is the zero address. Money sent there is lost.</Banner>;
  if (sameAddress(to, safe.address)) return <Banner tone="warning">This is this shared wallet itself: nothing would leave it.</Banner>;
  const risk = assessRecipient(to, {
    mine: [safe.address, ...safe.owners, ...wallets.map((w) => w.address).filter((a) => EVM_ADDRESS_RE.test(a ?? ''))],
    contacts: contacts.map((c) => c.address).filter((a) => EVM_ADDRESS_RE.test(a)),
    history: txs.map((t) => t.counterparty),
    caseInsensitive: true,
  });
  return (
    <RecipientRiskBanners
      firstTime={risk.firstTime}
      lookalikeOf={risk.lookalikeOf ? shortAccountAddress(risk.lookalikeOf) : null}
      isContract={contract}
    />
  );
}

function Payment({ payment, go, setNotice }: {
  payment: SafePayment;
  go(view: View): void;
  setNotice(notice: { tone: 'info' | 'warning' | 'danger'; text: string } | null): void;
}) {
  const words = useWords();
  const { nameOf, chain } = words;
  const { safe, payments, holdings, sent } = useSafePayments();
  const { draft, rejection, quoteSend, putOnList } = useSafePayments.getState();
  useLiveStore((s) => s.address);
  const [sharing, setSharing] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  if (!safe || !chain) return null;

  const { tx, meaning } = payment;
  const said = describe(meaning, tx.nonce, words);
  const account = safeSigner();
  const owner = isSafeOwner(safe, account);
  const signedByMe = !!account && payment.signed.some((o) => sameAddress(o, account));
  const toZero = !!said.to && ZERO_RE.test(said.to) && meaning.kind !== 'unsupported';
  const signable = !!safe.version && !said.why && !toZero;
  const sending = !!payment.sentTxid || sent.some((s) => s.hash === payment.hash && s.kind === 'pending');
  const sameNumber = payments.filter((p) => p.tx.nonce === tx.nonce).length;
  const missing = safe.threshold - payment.signed.length - (owner && !signedByMe ? 1 : 0);
  const held = (token: string | null) => holdings.find((h) => (h.token?.address.toLowerCase() ?? null) === token)?.amount ?? 0n;
  const short =
    (meaning.kind === 'coin' && held(null) < meaning.amount) || (meaning.kind === 'token' && held(meaning.token.toLowerCase()) < meaning.amount);
  const canSend = signable && !sending && !!account && tx.nonce === safe.nonce && missing <= 0;
  const reject = rejection(tx.nonce);
  const rejectDraft = reject && draft(reject);
  const alreadyRejected =
    !!rejectDraft && !!account && payments.some((p) => p.hash === rejectDraft.hash && p.signed.some((o) => sameAddress(o, account)));

  const why = said.why
    ? said.why
    : toZero
      ? 'A payment to the zero address cannot be signed or sent here.'
      : !safe.version
        ? null
        : !account
          ? 'Switch to an Ethereum-type account of yours to sign or send.'
          : !owner
            ? 'Your account is not an owner, so it cannot sign.'
            : null;

  const startSign = (target: SafeDraft | null, rejecting: boolean) => {
    if (target) go({ name: 'sign', draft: target, rejecting, back: { name: 'payment', hash: payment.hash } });
  };
  const startSend = async () => {
    setError('');
    setBusy('send');
    const quoted = await quoteSend(payment.hash);
    setBusy('');
    if (quoted.ok) go({ name: 'send', quote: quoted.quote, back: { name: 'payment', hash: payment.hash } });
    else setError(quoted.message);
  };
  const post = async () => {
    setError('');
    setBusy('post');
    const done = await putOnList(payment.hash);
    setBusy('');
    if (done.ok) setNotice({ tone: 'info', text: "It is on Safe's list now, where the other owners can see it." });
    else setError(done.message);
  };

  return (
    <div data-testid="live-safe-payment">
      <div className="card solid" style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 8, overflowWrap: 'anywhere' }}>{said.title}</div>
        <div className="summary-table">
          {said.to && (
            <Row label={said.toIs ?? 'To'} mono>
              {nameOf(said.to) ? `${nameOf(said.to)} ` : ''}
              {said.to}
            </Row>
          )}
          {meaning.kind === 'token' && <Row label="Token" mono>{meaning.token}</Row>}
          {meaning.kind === 'cancel' && <Row label="What it does">Uses up number {tx.nonce.toString()}. Nothing is paid.</Row>}
          <Row label="Network">{chain.displayName}</Row>
          <Row label="Number">{tx.nonce.toString()}</Row>
        </div>
      </div>

      {said.to && meaning.kind !== 'unsupported' && <Recipient to={said.to} />}
      {sameNumber > 1 && (
        <Banner tone="warning">{sameNumber} payments have the number {tx.nonce.toString()}. Only one of them can happen.</Banner>
      )}
      {tx.nonce > safe.nonce && <Banner tone="info">It can be sent after the payments before it (next is number {safe.nonce.toString()}).</Banner>}
      {short && <Banner tone="warning">The shared wallet holds less than this now.</Banner>}
      {payment.hashDiffers && (
        <Banner tone="warning">
          Safe's service gave a different fingerprint for this payment than this phone works out. Sign only if what you see here is what you expect.
        </Banner>
      )}
      {payment.unread > 0 && (
        <Banner tone="warning">
          {payment.unread} signature{payment.unread > 1 ? 's' : ''} could not be checked on this phone and {payment.unread > 1 ? 'are' : 'is'} not counted.
        </Banner>
      )}

      <div className="section-label">{payment.signed.length} of {safe.threshold} signed</div>
      <div className="card solid" style={{ marginBottom: 14 }}>
        {safe.owners.map((o) => {
          const done = payment.signed.some((s) => sameAddress(s, o));
          return (
            <div key={o} data-testid="live-safe-signer" style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '4px 0', fontSize: 12.5 }}>
              <span style={{ minWidth: 0 }}>
                {nameOf(o) ? `${nameOf(o)} ` : ''}
                <span className="mono text-dim" style={{ fontSize: 11 }}>{shortAccountAddress(o)}</span>
              </span>
              <span className={done ? 'text-success' : 'text-dim'} style={{ flexShrink: 0 }}>{done ? 'Signed' : 'Not yet'}</span>
            </div>
          );
        })}
      </div>

      {why && <p className="text-dim" data-testid="live-safe-why" style={{ fontSize: 12.5, lineHeight: 1.5, marginBottom: 10 }}>{why}</p>}
      {!why && signedByMe && !sending && missing > 0 && (
        <p className="text-dim" style={{ fontSize: 12.5, marginBottom: 10 }}>You have signed. {missing} more {missing > 1 ? 'owners have' : 'owner has'} to sign.</p>
      )}
      {sending && <p className="text-dim" style={{ fontSize: 12.5, marginBottom: 10 }}>It has been sent. Wait for the network to confirm it.</p>}
      {error && <Banner tone="danger" testId="live-safe-error">{error}</Banner>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 9, marginBottom: 14 }}>
        {canSend && (
          <Button block loading={busy === 'send'} onClick={() => void startSend()} data-testid="live-safe-send">
            {owner && !signedByMe ? 'Sign and send' : 'Send'}
          </Button>
        )}
        {signable && !sending && owner && !signedByMe && (
          <Button block variant={canSend ? 'secondary' : 'primary'} onClick={() => startSign(draft(tx), false)} data-testid="live-safe-sign">
            {canSend ? 'Sign only' : 'Sign'}
          </Button>
        )}
        {!payment.onService && payment.signed.length > 0 && !sending && (
          <Button block variant="secondary" loading={busy === 'post'} onClick={() => void post()} data-testid="live-safe-post">
            Put it on Safe's list
          </Button>
        )}
        <Button block variant="secondary" onClick={() => setSharing((v) => !v)} data-testid="live-safe-share">
          Pass it on as text or QR
        </Button>
        {!!safe.version && owner && !sending && meaning.kind !== 'cancel' && !alreadyRejected && (
          <Button block variant="ghost" onClick={() => startSign(rejectDraft, true)} data-testid="live-safe-reject">Reject</Button>
        )}
      </div>

      {sharing && (
        <div className="card solid" style={{ textAlign: 'center', marginBottom: 14 }}>
          <p className="text-dim" style={{ fontSize: 12, marginTop: 0 }}>
            Another owner opens this shared wallet and adds a payment from text or QR.
          </p>
          {payment.share.length <= MAX_QR_TEXT ? (
            <QRCodeView value={payment.share} size={230} />
          ) : (
            <p className="text-dim" style={{ fontSize: 12 }}>Too long for a QR code: copy the text.</p>
          )}
          <div className="mono text-dim" data-testid="live-safe-share-text" style={{ fontSize: 10, overflowWrap: 'anywhere', textAlign: 'left', maxHeight: 72, overflowY: 'auto', margin: '10px 0' }}>
            {payment.share}
          </div>
          <CopyButton value={payment.share} label="Copy the payment as text" text="Copy text" />
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The two confirm steps
// ---------------------------------------------------------------------------

interface StepProps<V> {
  view: V;
  go(view: View): void;
  setNotice(notice: { tone: 'info' | 'warning' | 'danger'; text: string } | null): void;
  setView(view: View): void;
}

function SignStep({ view, go, setNotice, setView }: StepProps<Extract<View, { name: 'sign' }>>) {
  const words = useWords();
  const { nameOf, chain } = words;
  const safe = useSafePayments((s) => s.safe)!;
  const sign = useSafePayments((s) => s.sign);
  const [error, setError] = useState('');
  const { draft, rejecting } = view;
  // Drawn from the very transaction that is signed.
  const { meaning } = draft;
  const said = describe(meaning, draft.tx.nonce, words);
  const n = draft.tx.nonce.toString();

  const confirm = async () => {
    setError('');
    const done = await sign(draft);
    if (done.ok) {
      setView({ name: 'payment', hash: done.hash });
      setNotice(
        done.note
          ? { tone: 'warning', text: `Signed, and kept on this phone. ${done.note}` }
          : { tone: 'info', text: "Signed. The other owners can see it on Safe's list." },
      );
    } else if (done.changed) {
      setView(view.back);
      setNotice({ tone: 'warning', text: done.message });
    } else setError(done.message);
  };

  return (
    <Frame title={rejecting ? 'Reject payment' : 'Check and sign'} onBack={() => go(view.back)}>
      <div data-testid="live-safe-review">
        {rejecting && (
          <Banner tone="warning">
            Rejecting needs {safe.threshold} signature{safe.threshold > 1 ? 's, like a payment' : ''}, and then a network fee to send it. It uses up
            number {n}. Until the rejection is sent, the payment can still be sent.
          </Banner>
        )}
        <div className="card solid" style={{ marginBottom: 14 }}>
          <div className="summary-table">
            <Row label="What">{said.title}</Row>
            {said.to && (
              <Row label="To" mono>
                {nameOf(said.to) ? `${nameOf(said.to)} ` : ''}
                {said.to}
              </Row>
            )}
            {meaning.kind === 'token' && <Row label="Token" mono>{meaning.token}</Row>}
            <Row label="From" mono>{safe.address}</Row>
            <Row label="Network">{chain!.displayName}</Row>
            <Row label="Number">{n}</Row>
            <Row label="Signing as">
              {nameOf(draft.account) ?? 'This account'} ({shortAccountAddress(draft.account)})
            </Row>
          </div>
        </div>
        {said.to && <Recipient to={said.to} />}
        {draft.tx.nonce > safe.nonce && <Banner tone="info">It can be sent after the payments before it.</Banner>}
        {error && <Banner tone="danger" testId="live-safe-error">{error}</Banner>}
        <Confirm label={rejecting ? 'Sign rejection' : 'Sign'} rejecting={rejecting} onBack={() => go(view.back)} onConfirm={confirm} />
      </div>
    </Frame>
  );
}

function SendStep({ view, go, setNotice, setView }: StepProps<Extract<View, { name: 'send' }>>) {
  const words = useWords();
  const { nameOf, chain, amountOf } = words;
  const safe = useSafePayments((s) => s.safe)!;
  const send = useSafePayments((s) => s.send);
  const [error, setError] = useState('');
  const { quote } = view;
  const { plan } = quote;
  const { meaning } = quote;
  const said = describe(meaning, quote.tx.nonce, words);
  const me = nameOf(quote.account) ?? shortAccountAddress(quote.account);
  const problem = plan.shortfall ?? plan.capRefusal;

  const confirm = async () => {
    setError('');
    const done = await send(quote);
    if (done.ok) setView({ name: 'payment', hash: done.hash });
    else if (done.changed) {
      setView(view.back);
      setNotice({ tone: 'warning', text: done.message });
    } else setError(done.message);
  };

  return (
    <Frame title="Check and send" onBack={() => go(view.back)}>
      <div data-testid="live-safe-review">
        <div className="card solid" style={{ marginBottom: 14 }}>
          <div className="summary-table">
            <Row label="What">{said.title}</Row>
            {said.to && (
              <Row label="To" mono>
                {nameOf(said.to) ? `${nameOf(said.to)} ` : ''}
                {said.to}
              </Row>
            )}
            {meaning.kind === 'token' && <Row label="Token" mono>{meaning.token}</Row>}
            <Row label="From" mono>{safe.address}</Row>
            <Row label="Network">{chain!.displayName}</Row>
            <Row label="Number">{quote.tx.nonce.toString()}</Row>
            <Row label="Estimated fee">{amountOf(plan.quote.estimatedTotal, null)}</Row>
            <Row label="Maximum fee">{amountOf(plan.quote.maxTotal, null)}</Row>
          </div>
        </div>
        <Banner tone="info">
          You pay the network fee from {me}, not the shared wallet.
          {quote.signsToo ? ` Sending is also your signature, as ${me}.` : ''}
        </Banner>
        {said.to && <Recipient to={said.to} />}
        {problem && <Banner tone="danger">{problem}</Banner>}
        {error && <Banner tone="danger" testId="live-safe-error">{error}</Banner>}
        <Confirm
          label={quote.signsToo ? 'Sign and send' : 'Send'}
          rejecting={meaning.kind === 'cancel'}
          blocked={!!problem}
          onBack={() => go(view.back)}
          onConfirm={confirm}
        />
      </div>
    </Frame>
  );
}

// ---------------------------------------------------------------------------
// Paying out, and taking one in
// ---------------------------------------------------------------------------

function PayForm({ banner, go }: { banner: ReactNode; go(view: View): void }) {
  const words = useWords();
  const { chain, amountOf } = words;
  const { safe, holdings, payments } = useSafePayments();
  const { payment, draft } = useSafePayments.getState();
  const wallets = useLiveStore((s) => s.wallets);
  const addressBook = useLiveStore((s) => s.addressBook);
  const [asset, setAsset] = useState(0);
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [toError, setToError] = useState('');
  const [amountError, setAmountError] = useState('');
  if (!safe || !chain) return null;

  const coin: SafeHolding = { token: null, amount: 0n };
  // A token whose decimals are not known cannot have an amount typed for it.
  const assets = (holdings.length ? holdings : [coin]).filter((h) => !h.token || (h.token.decimals !== null && h.token.decimals <= 36));
  const picked = assets[asset] ?? coin;
  const decimals = picked.token ? picked.token.decimals! : chain.nativeDecimals;
  const label = picked.token ? (picked.token.symbol ? displaySymbol(picked.token.symbol) : `token ${shortAccountAddress(picked.token.address)}`) : chain.nativeTicker;
  const trimmed = to.trim();
  const nonce = nextSafeNonce(safe, payments);
  const mine = walletsOnChain(wallets, `evm:${chain.key}`).filter((w) => w.address);
  const contacts = addressBook.filter((c) => EVM_ADDRESS_RE.test(c.address));

  const review = () => {
    setToError('');
    setAmountError('');
    if (!EVM_ADDRESS_RE.test(trimmed)) return setToError('Enter an address: 0x followed by 40 letters and numbers.');
    if (ZERO_RE.test(trimmed)) return setToError('That is the zero address. Money sent there is lost.');
    if (sameAddress(trimmed, safe.address)) return setToError('That is this shared wallet itself.');
    let base: bigint;
    try {
      base = parseAmount(amount, decimals);
    } catch (err) {
      return setAmountError((err as Error).message);
    }
    if (base <= 0n) return setAmountError('Enter an amount.');
    if (base > picked.amount) return setAmountError('The shared wallet does not hold that much.');
    const tx = payment(picked.token?.address ?? null, trimmed, base);
    if (!tx) return setToError('That address has a typo: its capital letters do not add up. Copy it again.');
    const made = draft(tx);
    if (made) go({ name: 'sign', draft: made, rejecting: false, back: { name: 'pay' } });
  };

  return (
    <Frame title="Pay from this wallet" onBack={() => go({ name: 'main' })}>
      {banner}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
        {assets.map((h, i) => (
          <button
            key={h.token?.address ?? 'coin'}
            type="button"
            className={asset === i ? 'chip' : 'chip neutral'}
            aria-pressed={asset === i}
            data-testid={`live-safe-asset-${i}`}
            onClick={() => {
              setAsset(i);
              setAmount('');
            }}
            style={{ cursor: 'pointer' }}
          >
            {h.token ? (h.token.symbol ? displaySymbol(h.token.symbol) : shortAccountAddress(h.token.address)) : chain.nativeTicker}
          </button>
        ))}
      </div>
      {/* The two mistakes are said under the field, on Review. */}
      {!ZERO_RE.test(trimmed) && !sameAddress(trimmed, safe.address) && <Recipient to={trimmed} />}
      <ScanQrField
        label="Recipient address"
        placeholder="0x..."
        value={to}
        onChange={(e) => setTo(e.target.value)}
        testId="live-safe-to"
        error={toError || undefined}
        onScan={setTo}
        onError={setToError}
        scanTestId="live-safe-scan"
      />
      <MyWalletsPicker wallets={mine} current={trimmed} onPick={setTo} testIdPrefix="live-safe" noun="accounts" shortLen={6} caseInsensitive />
      <ContactsPicker contacts={contacts} onPick={setTo} testIdPrefix="live-safe" shortLen={10} />
      <TextField
        label={`Amount (${label})`}
        placeholder="0.00"
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        testId="live-safe-amount"
        error={amountError || undefined}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, margin: '6px 0 14px' }}>
        <span className="text-dim" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>In the shared wallet: {amountOf(picked.amount, picked.token)}</span>
        <button type="button" className="chip neutral" data-testid="live-safe-max" onClick={() => setAmount(formatAmount(picked.amount, decimals))} style={{ cursor: 'pointer' }}>
          Max
        </button>
      </div>
      {nonce > safe.nonce && (
        <Banner tone="info">This will be number {nonce.toString()}: it can be sent after the payments waiting before it.</Banner>
      )}
      <Button block onClick={review} data-testid="live-safe-review-button">Review</Button>
    </Frame>
  );
}

function Take({ go }: { go(view: View): void }) {
  const take = useSafePayments((s) => s.take);
  const [text, setText] = useState('');
  const [error, setError] = useState('');

  const add = async (value: string) => {
    setError('');
    const done = await take(value);
    if (done.ok) go({ name: 'payment', hash: done.hash });
    else setError(done.message);
  };
  const scan = async () => {
    setRefused(null);
    try {
      const got = await nativeScanQr();
      if (got) await add(got);
    } catch (err) {
      const refusal = cameraRefusal(err);
      if (refusal) setRefused(refusal);
      else setError(err instanceof Error ? err.message : 'The scanner could not start.');
    }
  };
  const [refused, setRefused] = useCameraRefusal(() => void scan());

  return (
    <Frame title="Add a payment" onBack={() => go({ name: 'main' })}>
      <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, marginTop: 0 }}>
        Paste the text another owner sent you{__NATIVE__ ? ', or scan their code' : ''}. You see what it does before anything is signed.
      </p>
      {__NATIVE__ && (
        <Button block variant="secondary" icon={<ScanLine size={16} />} onClick={() => void scan()} data-testid="live-safe-take-scan" style={{ marginBottom: 12 }}>
          Scan a QR code
        </Button>
      )}
      {refused && <CameraRefused refused={refused} askLabel="Allow camera" onAsk={() => void scan()} />}
      <TextField label="Payment text" placeholder="satori-safe:..." value={text} onChange={(e) => setText(e.target.value)} testId="live-safe-take-text" />
      {error && <Banner tone="danger" testId="live-safe-take-error">{error}</Banner>}
      <Button block onClick={() => void add(text)} disabled={!text.trim()} data-testid="live-safe-take-add" style={{ marginTop: 12 }}>
        Add
      </Button>
    </Frame>
  );
}
