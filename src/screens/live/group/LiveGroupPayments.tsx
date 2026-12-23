// A shared wallet's payments, on its page: the way to a new one (LiveGroupPay.tsx), those that wait, those not known
// yet, and what was sent or can no longer happen. store/groupPayments.ts does all of it; this draws it. Every amount
// and every count of signatures here is the store's, the engine's own reading of a payment's bytes.

import { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { Button } from '../../../components/Button';
import { CopyButton } from '../../../components/CopyButton';
import { RELAY_PAYMENTS_READ, unreadableWords, useGroupPayments, type GroupPayment } from '../../../store/groupPayments';
import { useLiveStore } from '../../../store/liveStore';
import { Banner } from '../safe/parts';
import { addressEnds } from './groups';
import type { PaymentsOf } from './LiveGroup';
import { LiveGroupPay } from './LiveGroupPay';
import { amountWords } from './paymentWords';

const RELAY_FAILED = {
  unreachable: 'The Satori server could not be reached',
  refused: 'The Satori server refused to answer',
  answer: 'The Satori server did not answer as it should',
  /** Never asked: the wallet could not be read first. */
  unasked: 'The Satori server has not been asked',
} as const;

/** The seam's node (LiveGroups.tsx `payments`). Another wallet, network or shared wallet starts it over, so that
 *  nothing of the old one stays. */
export function LiveGroupPayments({ group, neverPayInto }: PaymentsOf) {
  const walletId = useLiveStore((s) => s.activeWalletId);
  const address = useLiveStore((s) => s.address);
  const network = useLiveStore((s) => s.wallets.find((w) => w.id === s.activeWalletId)?.network);
  const of = [walletId, address, network, group.address, ...neverPayInto].join('|');
  return <Payments key={of} group={group} neverPayInto={neverPayInto} />;
}

function Payments({ group, neverPayInto }: PaymentsOf) {
  const { loading, problem, holds, payments, relay, relayLeftOut, magicUnread, magicFailed, refresh } = useGroupPayments();
  const [showDone, setShowDone] = useState(false);
  // Where the page's own frame hangs, while a new payment is open over it.
  const [over, setOver] = useState<Element | null>(null);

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
  const notFromRelay = relay === 'ok' ? null : relay === null ? (loading ? null : 'unasked') : relay;
  const whole = relay === 'ok' && !relayLeftOut && !magicUnread && !magicFailed;
  const holdsSomething = !!holds && (holds.coin > 0n || Object.values(holds.assets).some((sats) => sats > 0n));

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
      {relayLeftOut > 0 && (
        <Banner tone="warning" testId="live-grouppay-more">
          Only the first {RELAY_PAYMENTS_READ} payments on the Satori server are read. {relayLeftOut} more {relayLeftOut === 1 ? 'is' : 'are'} not shown.
        </Banner>
      )}
      {magicUnread > 0 && (
        <Banner tone="warning" testId="live-grouppay-magic-unread">
          {magicUnread === 1
            ? 'One payment the Magic app kept on this phone could not be read, and is not shown. It may be of this shared wallet.'
            : `${magicUnread} payments the Magic app kept on this phone could not be read, and are not shown. They may be of this shared wallet.`}
        </Banner>
      )}
      {magicFailed && (
        <Banner tone="warning" testId="live-grouppay-magic-failed">
          The payments the Magic app kept on this phone could not be asked for. One of them may be missing.
        </Banner>
      )}

      {holdsSomething && (
        <Button
          block
          onClick={(e) => setOver(e.currentTarget.closest('.app-frame')?.parentElement ?? document.body)}
          data-testid="live-grouppay-new"
          style={{ marginBottom: 10 }}
        >
          Pay from this shared wallet
        </Button>
      )}

      {waiting.length > 0 && (
        <div data-testid="live-grouppay-waiting">
          <div className="section-label">Waiting ({waiting.length})</div>
          {waiting.map((p) => <PaymentRow key={p.id} payment={p} />)}
        </div>
      )}
      {unsure.length > 0 && (
        <div data-testid="live-grouppay-unsure">
          <div className="section-label">Not known yet ({unsure.length})</div>
          {unsure.map((p) => <PaymentRow key={p.id} payment={p} />)}
        </div>
      )}
      {loading ? (
        <p className="text-dim" style={{ fontSize: 12.5 }} data-testid="live-grouppay-looking">Looking for payments…</p>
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
          {showDone && done.map((p) => <PaymentRow key={p.id} payment={p} />)}
        </div>
      )}

      {over &&
        // A whole screen over the page. Modal, so that the phone's Back presses its arrow and not the page's.
        createPortal(
          <div role="dialog" aria-modal="true" aria-label="New payment" style={{ position: 'absolute', inset: 0 }}>
            <LiveGroupPay onBack={() => setOver(null)} />
          </div>,
          over,
        )}
    </div>
  );
}

/** Where one payment stands, in a line. */
function standsWords({ state, review, waits }: GroupPayment): string | null {
  if (state === 'maybe-sent') return 'The network has not answered yet. It may have gone through.';
  if (state === 'sent') return 'Sent';
  if (state === 'dead') return 'Can no longer happen: another payment used its coins';
  if (!review) return null;
  const next = review.enough ? ' · can be sent' : waits ? ' · waits for you' : '';
  return `${review.signers.length} of ${review.group.threshold} signed${next}`;
}

/** One payment: to whom, how much of what, and where it stands. One that cannot be read has no amount. */
function PaymentRow({ payment }: { payment: GroupPayment }) {
  const { review, unreadable, state, txid } = payment;
  const pays = review?.outputs.filter((o) => !o.change) ?? [];
  const stands = standsWords(payment);
  const title = { whiteSpace: 'normal', overflowWrap: 'anywhere' } as const;
  const line = { fontSize: 11.5, lineHeight: 1.45 } as const;

  return (
    <div className="list-row" data-testid="live-grouppay-row">
      <div className="row-main">
        {pays.map((o, i) => (
          <span key={i} className="row-title" style={title}>
            {amountWords(o.valueSats, o.assetName)} to {addressEnds(o.address)}
          </span>
        ))}
        {review && !pays.length && <span className="row-title" style={title}>Only the network fee leaves it</span>}
        {!review && <span className="row-title" style={title}>A payment that cannot be read</span>}
        {stands && <span className="text-dim" style={line}>{stands}</span>}
        {!review && <span className="text-dim" style={line}>{unreadableWords(unreadable ?? '')}</span>}
        {state === 'sent' && txid && (
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
            <span className="text-faint mono" style={{ fontSize: 10.5, overflowWrap: 'anywhere', minWidth: 0, flex: 1 }} data-testid="live-grouppay-txid">
              {txid}
            </span>
            <CopyButton value={txid} label="Copy the transaction ID" />
          </span>
        )}
      </div>
    </div>
  );
}
