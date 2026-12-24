// A shared wallet's payments, on its page: the way to a new one (LiveGroupPay.tsx) and to the tool that makes an asset
// (LiveMintAsset.tsx), those that wait, those not known yet, and what was sent or can no longer happen, each opened by
// a tap (LiveGroupPayment.tsx). store/groupPayments.ts does all of it; this draws it. Every amount and every count of
// signatures here is the store's, the engine's own reading of a payment's bytes.

import { useLayoutEffect, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, Coins, RefreshCw } from 'lucide-react';
import { Button } from '../../../components/Button';
import { CopyButton } from '../../../components/CopyButton';
import { unreadableWords, useGroupPayments, type GroupPayment, type GroupRef } from '../../../store/groupPayments';
import { useLiveStore } from '../../../store/liveStore';
import { LiveMintAsset } from '../LiveMintAsset';
import { useSeenSignatures } from '../useSeenNews';
import { Banner } from '../safe/parts';
import { shortAccountAddress } from '../walletGroups';
import { LiveGroupPay } from './LiveGroupPay';
import { LiveGroupPayment } from './LiveGroupPayment';
import { amountWords, standsWords, titleWords } from './paymentWords';

const RELAY_FAILED = {
  unreachable: 'News from the other members could not be checked',
  /** Never asked: the wallet could not be read first. */
  unasked: 'News from the other members has not been checked',
} as const;

/** Another wallet, network or shared wallet starts it over, so that nothing of the old one stays. */
export function LiveGroupPayments({ group, neverPayInto }: GroupRef) {
  const walletId = useLiveStore((s) => s.activeWalletId);
  const address = useLiveStore((s) => s.address);
  const network = useLiveStore((s) => s.wallets.find((w) => w.id === s.activeWalletId)?.network);
  const of = [walletId, address, network, group.address, ...neverPayInto].join('|');
  return <Payments key={of} group={group} neverPayInto={neverPayInto} />;
}

function Payments({ group, neverPayInto }: GroupRef) {
  const { loading, problem, holds, payments, relay, relayLeftOut, magicUnread, magicFailed, refresh } = useGroupPayments();
  const [showDone, setShowDone] = useState(false);
  // What is open over the page (a payment, a new one, or the tool that makes an asset), and where the page's own frame
  // hangs.
  const [over, setOver] = useState<{ at: Element; id: string | null; mint?: boolean } | null>(null);
  const openOver = (id: string | null, mint?: boolean) => (e: MouseEvent<HTMLElement>) =>
    setOver({ at: e.currentTarget.closest('.app-frame')?.parentElement ?? document.body, id, mint });

  // Before paint, so that no row of an earlier one is ever seen.
  useLayoutEffect(() => {
    void useGroupPayments.getState().open({ group, neverPayInto });
    return () => useGroupPayments.getState().close();
    // The key above starts this over when any of it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const waiting = payments.filter((p) => p.state === 'waiting');
  const unsure = payments.filter((p) => p.state === 'maybe-sent');
  const done = payments.filter((p) => p.state === 'sent' || p.state === 'dead');
  // Under a page opened over them the rows are not in front: then only the payment that page is of.
  useSeenSignatures(over ? payments.filter((p) => p.id === over.id) : waiting);
  const notFromRelay = relay === 'ok' || relay === 'partial' ? null : relay === null ? (loading ? null : 'unasked') : relay;
  const whole = relay === 'ok' && !magicUnread && !magicFailed;
  const holdsSomething = !!holds && (holds.coin > 0n || Object.values(holds.assets).some((sats) => sats > 0n));
  const opened = over?.id ? payments.find((p) => p.id === over.id)?.review : null;

  return (
    <div data-testid="live-grouppay" style={{ marginBottom: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div className="section-label">Payments</div>
        <button type="button" className="icon-btn" onClick={() => void refresh()} aria-label="Look for payments again" data-testid="live-grouppay-refresh" disabled={loading}>
          <RefreshCw size={16} className={loading ? 'spin' : ''} />
        </button>
      </div>

      {problem && (
        <Banner tone="danger" testId="live-grouppay-problem">
          {problem}
          {payments.length > 0 && ' What is shown is as it last was.'}
        </Banner>
      )}
      {notFromRelay && (
        <Banner tone="warning" testId="live-grouppay-relay">
          {RELAY_FAILED[notFromRelay]}, so this is only what this phone keeps. A payment another member made may be missing.
          <span style={{ display: 'block', marginTop: 8 }}>
            <Button size="sm" variant="secondary" onClick={() => void refresh()} disabled={loading} data-testid="live-grouppay-relay-again">
              Ask again
            </Button>
          </span>
        </Banner>
      )}
      {magicUnread > 0 && (
        <Banner tone="warning" testId="live-grouppay-magic-unread">
          {magicUnread === 1
            ? 'One payment the old version kept on this phone could not be read, and is not shown. It may be of this shared wallet.'
            : `${magicUnread} payments the old version kept on this phone could not be read, and are not shown. They may be of this shared wallet.`}
        </Banner>
      )}
      {magicFailed && (
        <Banner tone="warning" testId="live-grouppay-magic-failed">
          What the old version kept on this phone could not all be read. A payment of this shared wallet may be missing.
        </Banner>
      )}

      {holdsSomething && (
        <>
          <Button
            block
            onClick={openOver(null)}
            data-testid="live-grouppay-new"
            style={{ marginBottom: 10 }}
          >
            Pay from this shared wallet
          </Button>
          <button
            type="button"
            className="list-row"
            onClick={openOver(null, true)}
            data-testid="live-grouppay-mint"
            style={{ textAlign: 'left', marginBottom: 10 }}
          >
            <span className="row-icon">
              <Coins size={17} />
            </span>
            <span className="row-main">
              <span className="row-title">Create an asset</span>
            </span>
            <ChevronRight size={16} className="text-faint" />
          </button>
        </>
      )}

      {waiting.length > 0 && (
        <div data-testid="live-grouppay-waiting">
          <div className="section-label">Waiting ({waiting.length})</div>
          {waiting.map((p) => <PaymentRow key={p.id} payment={p} onOpen={openOver(p.id)} />)}
        </div>
      )}
      {unsure.length > 0 && (
        <div data-testid="live-grouppay-unsure">
          <div className="section-label">Not known yet ({unsure.length})</div>
          {unsure.map((p) => <PaymentRow key={p.id} payment={p} onOpen={openOver(p.id)} />)}
        </div>
      )}
      {loading ? (
        <p className="text-dim" style={{ fontSize: 12.5 }} data-testid="live-grouppay-looking">Looking for payments…</p>
      ) : relay === 'partial' ? (
        // In the place of "No payment is waiting.", which is said alone only of a whole read, or under those that do.
        <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5 }} data-testid="live-grouppay-partial">
          Not everything the other members sent could be read, so an older payment, or a signature on one, may be missing.
        </p>
      ) : (
        !problem &&
        !waiting.length && (
          <p className="text-dim" style={{ fontSize: 12.5 }} data-testid="live-grouppay-none">
            {whole ? 'No payment is waiting.' : 'No payment is waiting among those that could be read.'}
          </p>
        )
      )}

      {done.length > 0 && (
        <div data-testid="live-grouppay-done">
          <button
            type="button"
            className="section-label"
            aria-expanded={showDone}
            onClick={() => setShowDone(!showDone)}
            data-testid="live-grouppay-done-toggle"
            style={{ display: 'flex', alignItems: 'center', gap: 5, background: 'none', border: 0, padding: '6px 0', cursor: 'pointer' }}
          >
            {showDone ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Sent, or can no longer happen ({done.length})
          </button>
          {showDone && done.map((p) => <PaymentRow key={p.id} payment={p} onOpen={openOver(p.id)} />)}
          {showDone && relayLeftOut > 0 && (
            <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5 }} data-testid="live-grouppay-more">
              {relayLeftOut === 1 ? '1 older payment that was' : `${relayLeftOut} older payments that were`} sent or can no longer happen {relayLeftOut === 1 ? 'is' : 'are'} not shown.
            </p>
          )}
        </div>
      )}

      {over &&
        // A whole screen over the page. Modal, so that the phone's Back presses its arrow and not the page's.
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={over.mint ? 'Create an asset' : over.id ? (opened && titleWords(opened)) || 'Payment' : 'New payment'}
            style={{ position: 'absolute', inset: 0 }}
          >
            {over.mint ? (
              <LiveMintAsset forGroup onBack={() => setOver(null)} />
            ) : over.id ? (
              <LiveGroupPayment key={over.id} id={over.id} onBack={() => setOver(null)} />
            ) : (
              <LiveGroupPay onBack={() => setOver(null)} />
            )}
          </div>,
          over.at,
        )}
    </div>
  );
}

/** One payment: to whom, how much of what, and where it stands. One that makes or changes an asset says which, and
 *  nothing of whom it pays: the coin it destroys is no payment. One that cannot be read has no amount. */
function PaymentRow({ payment, onOpen }: { payment: GroupPayment; onOpen(e: MouseEvent<HTMLElement>): void }) {
  const { review, unreadable, state, txid } = payment;
  const made = review && titleWords(review);
  const pays = (!made && review?.outputs.filter((o) => !o.change)) || [];
  const stands = standsWords(payment);
  const title = { whiteSpace: 'normal', overflowWrap: 'anywhere' } as const;
  const line = { fontSize: 11.5, lineHeight: 1.45 } as const;

  return (
    <div data-testid="live-grouppay-row">
      <button type="button" className="list-row" onClick={onOpen} data-testid="live-grouppay-open" style={{ textAlign: 'left' }}>
        <span className="row-main">
          {made && <span className="row-title" style={title}>{made}</span>}
          {pays.map((o, i) => (
            <span key={i} className="row-title" style={title}>
              {amountWords(o.valueSats, o.assetName)} to {shortAccountAddress(o.address)}
            </span>
          ))}
          {review && !made && !pays.length && <span className="row-title" style={title}>Only the network fee leaves it</span>}
          {!review && <span className="row-title" style={title}>A payment that cannot be read</span>}
          {stands && <span className="text-dim" style={line}>{stands}</span>}
          {!review && <span className="text-dim" style={line}>{unreadableWords(unreadable ?? '')}</span>}
        </span>
        <ChevronRight size={16} className="text-faint" style={{ flexShrink: 0 }} />
      </button>
      {/* Outside the row's button: it has one of its own. */}
      {state === 'sent' && txid && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 13px 8px' }}>
          <span className="text-faint mono" style={{ fontSize: 10.5, overflowWrap: 'anywhere', minWidth: 0, flex: 1 }} data-testid="live-grouppay-txid">
            {txid}
          </span>
          <CopyButton value={txid} label="Copy the transaction ID" />
        </div>
      )}
    </div>
  );
}
