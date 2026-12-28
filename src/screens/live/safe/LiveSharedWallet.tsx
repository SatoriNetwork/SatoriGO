// One shared wallet (Safe): what it holds, its owners, the payments that wait, and signing, sending, rejecting and
// passing on one of them. store/safePayments.ts does all of that; this screen draws it and asks before anything is
// signed, with the tick and the password a send asks for. Nothing is imported at run time from services/chain/evm (the
// build flag).

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, RefreshCw, ScanLine } from 'lucide-react';
import { nativeScanQr } from '#platform-native';
import { Button } from '../../../components/Button';
import { CopyButton } from '../../../components/CopyButton';
import { QRCodeView } from '../../../components/QRCodeView';
import { RecipientRiskBanners } from '../../../components/RecipientRiskBanners';
import { TextField } from '../../../components/TextField';
import { UntrustedTokenBadge } from '../../../components/UntrustedTokenBadge';
import { formatAmount, readAmount } from '../../../services/chain/amounts';
import { paysZeroAddress, safeSignable } from '../../../services/chain/safeSignable';
import { displaySymbol } from '../../../services/displaySymbol';
import { assessRecipient } from '../../../services/recipientRisk';
import { signedWords } from '../../../services/signedWords';
import { useLiveStore, walletsOnChain } from '../../../store/liveStore';
import {
  isSafeOwner,
  nextSafeNonce,
  sameAddress,
  safeSigner,
  safeNumberTaken,
  useSafePayments,
  type SafeDraft,
  type SafeHolding,
  type SafePayment,
  type SafeSendQuote,
  type SafeSent,
  type SafeToken,
} from '../../../store/safePayments';
import { ADDRESS_SHAPE, ADDRESS_TYPO } from '../../../store/safeList';
import type { SafeTxMeaning } from '../../../services/chain/evm/safe';
import { CameraRefused, cameraRefusal, useCameraRefusal } from '../CameraRefused';
import { ContactsPicker, MyWalletsPicker } from '../RecipientPickers';
import { ScanQrField } from '../ScanQrField';
import { PULL_TRIGGER, usePullToRefresh } from '../usePullToRefresh';
import { useSending } from '../useSending';
import { usePaidAddresses } from '../foldedActivity';
import { apartFromNamesake, shortAccountAddress } from '../walletGroups';
import { Banner, Confirm, EVM_ADDRESS_RE, Frame, onlyOn, Row, useNameOf, ZERO_RE } from './parts';
import { useSeenSafe } from '../useSeenNews';

/** A longer text makes a QR code a phone cannot read. */
const MAX_QR_TEXT = 1800;

interface Props {
  chainKey: string;
  address: string;
  name?: string;
  /** It is on the person's own list: without that nothing on the page asks for money. */
  listed?: boolean;
  /** Drawn above everything on the wallet's own page, by the screen that opened it. */
  top?: ReactNode;
  onBack(): void;
}

/** What was typed to pay out, kept while its review is up. The asset is its token, null for the coin. */
interface Typed {
  token: SafeToken | null;
  to: string;
  amount: string;
}

type View =
  | { name: 'main' }
  | { name: 'payment'; hash: string }
  | { name: 'pay'; typed?: Typed }
  | { name: 'take' }
  | { name: 'sign'; draft: SafeDraft; rejecting: boolean; back: View }
  | { name: 'send'; quote: SafeSendQuote; back: View };

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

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

const SEND_AGAIN =
  'Nothing has been paid so far. You can send this same payment again: the shared wallet pays it only once. Do not make a new one: that could pay a second time.';

/** "Paid 0.1 ETH to Bob (0x...)" and the other ways a sending ends. */
function sentWords(sent: SafeSent, what: string): { tone: 'info' | 'warning' | 'danger'; text: string } {
  const n = sent.tx.nonce;
  switch (sent.kind) {
    case 'pending':
      if (sent.unsure) {
        return {
          tone: 'warning',
          text: 'The network has not answered for this yet, so it may or may not have gone out. It is followed here, and cannot be sent again until the network says how it ended.',
        };
      }
      return {
        tone: 'info',
        text: sent.late
          ? 'Sent, but not confirmed yet. Look it up in the explorer before doing anything else.'
          : 'Sent. Waiting for the network to confirm it.',
      };
    case 'not-sent':
      return { tone: 'warning', text: `The network did not take this and has no trace of it. ${SEND_AGAIN}` };
    case 'no-trace':
      return { tone: 'warning', text: `More than five minutes after this was sent, the network has no trace of it. ${SEND_AGAIN}` };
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
        text: `This sending did not go through: number ${n} was used by another one first. The payment may already have been made. Check what the shared wallet holds before paying again.`,
      };
    case 'reverted':
      return { tone: 'danger', text: 'The network refused it. Nothing was paid by it.' };
    case 'unclear':
      return { tone: 'warning', text: 'It was confirmed, but the shared wallet did not say what happened. Check what it holds before paying again.' };
  }
}

/** What Sign does to a payment and what is still to come. */
const signingWords = (needs: number) =>
  `Signing moves no money yet, but it cannot be taken back. Once ${needs} owner${needs > 1 ? 's have' : ' has'} signed, the payment can be sent, for a network fee.`;

// ---------------------------------------------------------------------------
// Small parts
// ---------------------------------------------------------------------------

/** Under the rows that give a payment's number, which by itself says nothing. */
const IN_ORDER = (
  <div className="text-faint" style={{ fontSize: 11.5, marginTop: 8, lineHeight: 1.5 }}>
    Payments are sent in the order of their numbers, starting at 0.
  </div>
);

/** Why no new payment can be made: said once nothing is reading any more. */
function NotAllRead() {
  const stuck = useSafePayments((s) => !s.waitingRead && !s.loading);
  if (!stuck) return null;
  return (
    <p className="text-dim" data-testid="live-safe-unread" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '0 0 6px' }}>
      Not all waiting payments are read. Refresh before making a new one.
    </p>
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
            {said.text}
            {/* An explorer finds nothing of one the network has no trace of. */}
            {s.kind !== 'not-sent' && s.kind !== 'no-trace' && (
              <>
                {' '}
                <a href={s.explorerUrl} target="_blank" rel="noreferrer">Open in explorer</a>
              </>
            )}
          </Banner>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------

export function LiveSharedWallet({ chainKey, address, name, listed, top, onBack }: Props) {
  const open = useSafePayments((s) => s.open);
  const close = useSafePayments((s) => s.close);
  const refresh = useSafePayments((s) => s.refresh);
  const ref = useSafePayments((s) => s.ref);
  const { safe, payments, waitingRead, loading, problem, sent } = useSafePayments();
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
  // What this page draws of the payments: all that wait, or the one opened.
  useSeenSafe(chainKey, address, !safe || ref?.address.toLowerCase() !== address.toLowerCase() ? [] : view.name === 'main' ? payments : payment ? [payment] : []);

  if (!ref || !safe) {
    return (
      // The page's own element from the start: pull to refresh is put on it once, at the first drawing.
      <Frame title={title} onBack={onBack} rootRef={rootRef}>
        {problem && <Banner tone="danger" testId="live-safe-problem">{problem}</Banner>}
        {loading && <p className="text-dim">Reading the shared wallet…</p>}
        {!loading && (
          <Button block variant="secondary" onClick={() => void refresh()} data-testid="live-safe-refresh">Try again</Button>
        )}
      </Frame>
    );
  }

  if (view.name === 'sign') {
    return <SignStep banner={banner} view={view} go={go} setNotice={setNotice} setView={setView} />;
  }
  if (view.name === 'send') {
    return <SendStep view={view} go={go} setNotice={setNotice} setView={setView} />;
  }
  if (view.name === 'pay') {
    return <PayForm banner={banner} typed={view.typed} go={go} />;
  }
  if (view.name === 'take') {
    return <Take go={go} setNotice={setNotice} />;
  }
  if (view.name === 'payment') {
    const shown = payment ?? gone;
    const number = shown?.tx.nonce.toString();
    return (
      // A key of its own: in the wallet page's place it would keep that page's scroll, and open with what it pays out of sight.
      <Frame key="payment" title={!shown ? 'Payment' : shown.meaning.kind === 'cancel' ? `Rejection of number ${number}` : `Payment number ${number}`} onBack={() => go({ name: 'main' })}>
        {banner}
        <SentList only={view.hash} />
        {payment && <Payment key={payment.hash} payment={payment} go={go} setNotice={setNotice} />}
        {/* Off a page not all read, one not on it is not known to be gone. */}
        {!shown && <p className="text-dim" data-testid="live-safe-payment">{waitingRead ? 'This payment no longer waits: its number is used.' : 'This payment is not read yet. Go back and refresh if it does not show.'}</p>}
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
      {top}
      {banner}
      <Main go={go} listed={listed} />
    </Frame>
  );
}

function Main({ go, listed }: { go(view: View): void; listed?: boolean }) {
  const words = useWords();
  const { nameOf, short, amountOf, chain } = words;
  const { safe, payments, waitingRead, holdings, holdingsComplete, problem, serviceNote, leftOut, more, loading, sent } = useSafePayments();
  const wallets = useLiveStore((s) => s.wallets);
  useLiveStore((s) => s.address);
  if (!safe || !chain) return null;
  const account = safeSigner();
  const owner = isSafeOwner(safe, account);
  const other = owner ? undefined : wallets.find((w) => isSafeOwner(safe, w.address));
  const version = safe.version;
  // Money is asked for only where it would be the person's to spend. Anyone can make a shared wallet that names them
  // as an owner, at an address made to look like one of theirs; and a module, a helper that is not Safe's or a guard
  // lets somebody else take what is sent there, or keep it in.
  const plain = !safe.modules.length && !safe.foreignHandler && !safe.guard;
  const receives = !!listed && !!version && plain && wallets.some((w) => isSafeOwner(safe, w.address));
  // With the service not answering, a row of it unread, or the payments not all read, an empty list is not known to be
  // all there is.
  const unsure = !!serviceNote || leftOut > 0 || !waitingRead;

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
            This app cannot sign or send for this version of shared wallet{safe.named ? ` (${safe.named})` : ''}. You can look, but it may not show everything that can spend from it.
          </Banner>
        )}
      </div>
      <SentList />

      <div className="section-label">{receives ? 'Receive at' : 'Address'}</div>
      <div className="card solid" style={{ marginBottom: 14 }} data-testid="live-safe-card">
        <div className="mono" style={{ fontSize: 12, overflowWrap: 'anywhere', marginBottom: 10 }}>{safe.address}</div>
        <CopyButton value={safe.address} label="Copy the shared wallet's address" text="Copy address" />
        {receives && (
          <div className="text-faint" style={{ fontSize: 11.5, marginTop: 8, lineHeight: 1.5 }}>
            Send {chain.nativeTicker} or tokens on {chain.displayName} here to put money in it.
          </div>
        )}
        <div className="text-dim" style={{ fontSize: 12, marginTop: 8 }}>
          On {chain.displayName}. {safe.threshold} of {safe.owners.length} owners must sign every payment.
        </div>
        <div className="text-dim" style={{ fontSize: 12, marginTop: 6 }}>{onlyOn(chain.displayName)}</div>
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

      <div className="section-label">Waiting{!payments.length && unsure ? '' : ` (${payments.length})`}</div>
      {(serviceNote || leftOut > 0 || more) && (
        <div data-testid="live-safe-service">
          {serviceNote && <Banner tone="warning">{serviceNote}</Banner>}
          {leftOut > 0 && (
            <Banner tone="warning">{leftOut} waiting payment{leftOut > 1 ? 's' : ''} from Safe's service could not be read and {leftOut > 1 ? 'are' : 'is'} not shown.</Banner>
          )}
          {more && <Banner tone="warning">More payments wait than are shown here.</Banner>}
        </div>
      )}
      {!payments.length && (loading || !unsure) && (
        <p className="text-dim" style={{ fontSize: 12.5 }}>{loading ? 'Looking…' : 'Nothing is waiting to be signed.'}</p>
      )}
      {payments.map((p) => {
        const said = describe(p.meaning, p.tx.nonce, words);
        return (
          <button key={p.hash} type="button" className="list-row" data-testid="live-safe-waiting" onClick={() => go({ name: 'payment', hash: p.hash })} style={{ width: '100%', textAlign: 'left' }}>
            <span className="row-main">
              <span className="row-title" style={{ overflowWrap: 'anywhere', whiteSpace: 'normal' }}>{said.title}</span>
              <span className="text-dim" style={{ fontSize: 11.5 }}>
                {said.to && !said.why ? `To ${short(said.to)}. ` : ''}Number {p.tx.nonce.toString()}. {p.sentTxid ? (sent.some((s) => s.txid === p.sentTxid && s.unsure) ? 'May have been sent' : 'Sent, not confirmed yet') : signedWords(safe.threshold, p.signed.length)}
                {said.why ? '. Cannot be signed here' : ''}
              </span>
            </span>
            <ChevronRight size={16} style={{ flexShrink: 0 }} />
          </button>
        );
      })}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 9, margin: '12px 0' }}>
        {owner && version && <NotAllRead />}
        {owner && version && (
          <Button block disabled={!waitingRead} onClick={() => go({ name: 'pay' })} data-testid="live-safe-new">Pay from this wallet</Button>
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
        {other ? ` Your account ${other.name}${apartFromNamesake(other, wallets)} is an owner: switch to it on the wallet's home to sign.` : ''}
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
  const paid = usePaidAddresses();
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
    history: paid,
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
  const taken = useSafePayments((s) => safeNumberTaken(s, payment.hash, payment.tx.nonce));
  const [sharing, setSharing] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  // A price, or what Safe's list said, can come after the person has left this payment's page: it then opens and says
  // nothing over where they are now.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  if (!safe || !chain) return null;

  const { tx, meaning } = payment;
  const said = describe(meaning, tx.nonce, words);
  const account = safeSigner();
  const owner = isSafeOwner(safe, account);
  const signedByMe = !!account && payment.signed.some((o) => sameAddress(o, account));
  const toZero = paysZeroAddress(meaning);
  const signable = safeSignable(safe.version, meaning);
  const sending = !!payment.sentTxid || sent.some((s) => s.hash === payment.hash && s.kind === 'pending');
  const sameNumber = payments.filter((p) => p.tx.nonce === tx.nonce).length;
  const missing = safe.threshold - payment.signed.length - (owner && !signedByMe ? 1 : 0);
  const held = (token: string | null) => holdings.find((h) => (h.token?.address.toLowerCase() ?? null) === token)?.amount ?? 0n;
  const short =
    (meaning.kind === 'coin' && held(null) < meaning.amount) || (meaning.kind === 'token' && held(meaning.token.toLowerCase()) < meaning.amount);
  const canSend = signable && !sending && !taken && !!account && tx.nonce === safe.nonce && missing <= 0;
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
    if (!here.current) return;
    setBusy('');
    if (quoted.ok) go({ name: 'send', quote: quoted.quote, back: { name: 'payment', hash: payment.hash } });
    else setError(quoted.message);
  };
  const post = async () => {
    // What the signing said of Safe's list would say it a second time.
    setNotice(null);
    setError('');
    setBusy('post');
    const done = await putOnList(payment.hash);
    if (!here.current) return;
    setBusy('');
    if (done.ok) {
      const text = payment.onService
        ? "Safe's list has the signatures now, where the other owners can see them."
        : "It is on Safe's list now, where the other owners can see it.";
      setNotice(done.note ? { tone: 'warning', text: `${text} ${done.note}` } : { tone: 'info', text });
    } else setError(done.message);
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
        {IN_ORDER}
      </div>

      {said.to && meaning.kind !== 'unsupported' && <Recipient to={said.to} />}
      {sameNumber > 1 && (
        <Banner tone="warning">{sameNumber} payments have the number {tx.nonce.toString()}. Only one of them can happen.</Banner>
      )}
      {tx.nonce > safe.nonce && <Banner tone="info">It can be sent after the payments before it (next is number {safe.nonce.toString()}).</Banner>}
      {!sending && taken && <Banner tone="info">{taken}</Banner>}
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
      {payment.strangers > 0 && (
        <Banner tone="warning">
          {payment.strangers} signature{payment.strangers > 1 ? 's do' : ' does'} not match any owner and {payment.strangers > 1 ? 'are' : 'is'} not counted.
        </Banner>
      )}

      <div className="section-label">{signedWords(safe.threshold, payment.signed.length)}</div>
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
      {sending && (
        <p className="text-dim" style={{ fontSize: 12.5, marginBottom: 10 }}>
          Its sending is being followed. It cannot be sent again until the network says how that ended.
        </p>
      )}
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
        {payment.unlisted && !sending && (
          <Button block variant="secondary" loading={busy === 'post'} onClick={() => void post()} data-testid="live-safe-post">
            {payment.onService ? "Add signatures to Safe's list" : "Put it on Safe's list"}
          </Button>
        )}
        {/* A text no owner has signed is refused where it is added. */}
        {payment.signed.length > 0 && (
          <Button block variant="secondary" onClick={() => setSharing((v) => !v)} data-testid="live-safe-share">
            Pass it on as text or QR
          </Button>
        )}
        {!!safe.version && owner && !sending && meaning.kind !== 'cancel' && !alreadyRejected && (
          <Button block variant="ghost" onClick={() => startSign(rejectDraft, true)} data-testid="live-safe-reject">Reject</Button>
        )}
      </div>

      {sharing && (
        <div className="card solid" style={{ textAlign: 'center', marginBottom: 14 }}>
          <p className="text-dim" style={{ fontSize: 12, margin: '0 0 10px' }}>
            Another owner opens this shared wallet and adds a payment from text or QR.
          </p>
          {payment.share.length <= MAX_QR_TEXT ? (
            <div className="qr-card">
              <QRCodeView value={payment.share} size={230} />
            </div>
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

function SignStep({ banner, view, go, setNotice, setView }: StepProps<Extract<View, { name: 'sign' }>> & { banner: ReactNode }) {
  const words = useWords();
  const { nameOf, chain } = words;
  const safe = useSafePayments((s) => s.safe)!;
  const sign = useSafePayments((s) => s.sign);
  const [error, setError] = useState('');
  const act = useSending();
  const { draft, rejecting } = view;
  // Drawn from the very transaction that is signed.
  const { meaning } = draft;
  const said = describe(meaning, draft.tx.nonce, words);
  const n = draft.tx.nonce.toString();
  // Also one another owner started, which is signed with the Sign button of its own page.
  const cancels = meaning.kind === 'cancel';

  const confirm = async () => {
    setError('');
    const done = await sign(draft);
    if (done.ok) {
      // A page not read again shows the payment as before, or not at all: the wallet's own page has Refresh.
      setView(done.stale ? { name: 'main' } : { name: 'payment', hash: done.hash });
      setNotice(
        done.note
          ? { tone: 'warning', text: `Signed, and kept on this phone. ${done.note}` }
          : { tone: 'info', text: "Signed. The other owners can see it on Safe's list." },
      );
    } else if (done.again) {
      // Nothing was signed: the same step, with the number it has now.
      setView({ ...view, draft: done.again });
      setNotice({ tone: 'warning', text: done.message });
    } else if (done.changed) {
      setView(view.back);
      setNotice({ tone: 'warning', text: done.message });
    } else setError(done.message);
  };

  return (
    <Frame title={rejecting ? 'Reject payment' : 'Check and sign'} onBack={() => go(view.back)} held={act.sending}>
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
            {!cancels && (
              <Row label="Must sign">
                {safe.threshold} of {safe.owners.length} owner{safe.owners.length > 1 ? 's' : ''}
              </Row>
            )}
            <Row label="Signing as">
              {nameOf(draft.account) ?? 'This account'} ({shortAccountAddress(draft.account)})
            </Row>
          </div>
          {IN_ORDER}
        </div>
        {said.to && <Recipient to={said.to} />}
        {draft.tx.nonce > safe.nonce && <Banner tone="info">It can be sent after the payments before it.</Banner>}
        {banner}
        {error && <Banner tone="danger" testId="live-safe-error">{error}</Banner>}
        <Confirm
          act={act}
          label={rejecting ? 'Sign rejection' : 'Sign'}
          rejecting={cancels}
          undone={cancels ? undefined : signingWords(safe.threshold)}
          onBack={() => go(view.back)}
          onConfirm={confirm}
        />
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
  const act = useSending();
  const { quote } = view;
  const { plan } = quote;
  const { meaning } = quote;
  const said = describe(meaning, quote.tx.nonce, words);
  const wallets = useLiveStore((s) => s.wallets);
  const paying = wallets.find((w) => w.address && sameAddress(w.address, quote.account));
  const me = (nameOf(quote.account) ?? shortAccountAddress(quote.account)) + (paying ? apartFromNamesake(paying, wallets) : '');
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
    <Frame title="Check and send" onBack={() => go(view.back)} held={act.sending}>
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
          {IN_ORDER}
        </div>
        <Banner tone="info">
          You pay the network fee from {me}, not the shared wallet.
          {quote.signsToo ? ` Sending is also your signature, as ${me}.` : ''}
        </Banner>
        {said.to && <Recipient to={said.to} />}
        {problem && <Banner tone="danger">{problem}</Banner>}
        {error && <Banner tone="danger" testId="live-safe-error">{error}</Banner>}
        <Confirm
          act={act}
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

function PayForm({ banner, typed, go }: { banner: ReactNode; typed?: Typed; go(view: View): void }) {
  const words = useWords();
  const { chain, amountOf } = words;
  const { safe, holdings, payments, waitingRead } = useSafePayments();
  const { payment, draft } = useSafePayments.getState();
  const wallets = useLiveStore((s) => s.wallets);
  const addressBook = useLiveStore((s) => s.addressBook);
  // By its token, not its place in the row, which a read can change.
  const [token, setToken] = useState(typed?.token ?? null);
  const [to, setTo] = useState(typed?.to ?? '');
  const [amount, setAmount] = useState(typed?.amount ?? '');
  const [toError, setToError] = useState('');
  const [amountError, setAmountError] = useState('');
  if (!safe || !chain) return null;

  const isPicked = (h: SafeHolding) => h.token?.address.toLowerCase() === token?.address.toLowerCase();
  // A token whose decimals are not known cannot have an amount typed for it.
  const held = holdings.filter((h) => !h.token || (h.token.decimals !== null && h.token.decimals <= 36));
  const found = held.find(isPicked);
  // The one picked is offered though none of it is held or read: what was typed is for no other.
  const picked: SafeHolding = found ?? { token, amount: 0n };
  const assets = found ? held : token ? [...held, picked] : [picked, ...held];
  const decimals = picked.token ? picked.token.decimals! : chain.nativeDecimals;
  const label = picked.token ? (picked.token.symbol ? displaySymbol(picked.token.symbol) : `token ${shortAccountAddress(picked.token.address)}`) : chain.nativeTicker;
  const trimmed = to.trim();
  const nonce = nextSafeNonce(safe, payments);
  const mine = walletsOnChain(wallets, `evm:${chain.key}`).filter((w) => w.address);
  const contacts = addressBook.filter((c) => EVM_ADDRESS_RE.test(c.address));

  // A box's red words are from the last press: a change of that box takes them.
  const fillRecipient = (addr: string) => {
    setTo(addr);
    setToError('');
  };
  const putAmount = (val: string) => {
    setAmount(val);
    setAmountError('');
  };

  const review = () => {
    setToError('');
    setAmountError('');
    if (!EVM_ADDRESS_RE.test(trimmed)) return setToError(ADDRESS_SHAPE);
    if (ZERO_RE.test(trimmed)) return setToError('That is the zero address. Money sent there is lost.');
    if (sameAddress(trimmed, safe.address)) return setToError('That is this shared wallet itself.');
    const { sats: base, problem } = readAmount(amount, decimals);
    if (problem !== undefined) return setAmountError(problem);
    if (base <= 0n) return setAmountError('Enter an amount.');
    if (base > picked.amount) return setAmountError('The shared wallet does not hold that much.');
    const tx = payment(picked.token?.address ?? null, trimmed, base);
    if (!tx) return setToError(ADDRESS_TYPO);
    const made = draft(tx);
    const back: View = { name: 'pay', typed: { token: picked.token, to, amount } };
    if (made) go({ name: 'sign', draft: made, rejecting: false, back });
  };

  return (
    <Frame title="Pay from this wallet" onBack={() => go({ name: 'main' })}>
      {banner}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
        {assets.map((h, i) => (
          <button
            key={h.token?.address ?? 'coin'}
            type="button"
            className={isPicked(h) ? 'chip' : 'chip neutral'}
            aria-pressed={isPicked(h)}
            data-testid={`live-safe-asset-${i}`}
            onClick={() => {
              setToken(h.token);
              putAmount('');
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
        onChange={(e) => fillRecipient(e.target.value)}
        testId="live-safe-to"
        wrap
        error={toError || undefined}
        onScan={fillRecipient}
        onError={setToError}
        scanTestId="live-safe-scan"
      />
      <MyWalletsPicker wallets={mine} current={trimmed} onPick={fillRecipient} testIdPrefix="live-safe" noun="accounts" shortLen={6} caseInsensitive />
      <ContactsPicker contacts={contacts} onPick={fillRecipient} testIdPrefix="live-safe" shortLen={10} />
      <TextField
        label={`Amount (${label})`}
        placeholder="0.00"
        inputMode="decimal"
        value={amount}
        onChange={(e) => putAmount(e.target.value)}
        testId="live-safe-amount"
        error={amountError || undefined}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, margin: '6px 0 14px' }}>
        <span className="text-dim" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>In the shared wallet: {amountOf(picked.amount, picked.token)}</span>
        <button type="button" className="chip neutral" data-testid="live-safe-max" onClick={() => putAmount(formatAmount(picked.amount, decimals))} style={{ cursor: 'pointer' }}>
          Max
        </button>
      </div>
      {nonce > safe.nonce && (
        <Banner tone="info">This will be number {nonce.toString()}: it can be sent after the payments waiting before it.</Banner>
      )}
      <NotAllRead />
      <Button block disabled={!waitingRead} onClick={review} data-testid="live-safe-review-button">Review</Button>
    </Frame>
  );
}

function Take({ go, setNotice }: Pick<StepProps<View>, 'go' | 'setNotice'>) {
  const take = useSafePayments((s) => s.take);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // An answer can come after the person has left this page: it then moves them nowhere and says nothing.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const add = async (value: string) => {
    setError('');
    setBusy(true);
    const done = await take(value);
    if (!here.current) return;
    setBusy(false);
    if (!done.ok) return setError(done.message);
    go(done.stale ? { name: 'main' } : { name: 'payment', hash: done.hash });
    if (done.note) setNotice({ tone: 'warning', text: `Added. ${done.note}` });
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
      <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, marginTop: 0, marginBottom: 14 }}>
        Paste the text another owner sent you{__NATIVE__ ? ', or scan their code' : ''}. You see what it does before anything is signed.
      </p>
      {__NATIVE__ && (
        <Button block variant="secondary" icon={<ScanLine size={16} />} onClick={() => void scan()} data-testid="live-safe-take-scan" style={{ marginBottom: 12 }}>
          Scan a QR code
        </Button>
      )}
      {refused && <CameraRefused refused={refused} askLabel="Allow camera" onAsk={() => void scan()} />}
      <TextField label="Payment text" placeholder="satori-safe:..." value={text} onChange={(e) => setText(e.target.value)} testId="live-safe-take-text" />
      {error && (
        <div style={{ marginTop: 12 }}>
          <Banner tone="danger" testId="live-safe-take-error">{error}</Banner>
        </div>
      )}
      <Button block loading={busy} onClick={() => void add(text)} disabled={!text.trim()} data-testid="live-safe-take-add" style={{ marginTop: 12 }}>
        Add
      </Button>
    </Frame>
  );
}
