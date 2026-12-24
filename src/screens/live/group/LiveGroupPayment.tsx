// One payment of a shared wallet, opened from its row: what it does, read from its own bytes, then a signature, a no
// or the sending, and what came of each. One that makes or changes an asset is read by what the chain says of it today,
// and one that cannot be done now is neither signed nor sent. A signature and a sending go through the one review there is (channelParts
// Review), which alone asks the tick and the password, arms the wallet and guards against a second tap.

import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import { CopyButton } from '../../../components/CopyButton';
import type { Review as Read } from '../../../services/chain/multisig';
import { useGroupList } from '../../../store/groupList';
import { unreadableWords, useGroupPayments, type GroupAsset, type GroupDone, type GroupDraft } from '../../../store/groupPayments';
import { Outcome, Review } from '../channelParts';
import { Banner, Frame, Row } from '../safe/parts';
import { useSending } from '../useSending';
import { useSuccessHaptic } from '../useSuccessHaptic';
import { shortAccountAddress } from '../walletGroups';
import { LiveGroupSigned } from './LiveGroupSigned';
import { lockWords, reviewRows, rivalWords, SEND_FINAL, SIGN_FINAL, SIGNING, standsWords, tickWords, titleWords } from './paymentWords';

const TITLE = 'Payment';
const NONE: readonly string[] = [];

/** The review being looked at, or the no being asked. */
type Step = null | { name: 'sign'; draft: GroupDraft } | { name: 'send'; review: Read } | { name: 'no' };

type Came = null | { name: 'signed'; draft: GroupDraft; note: string | null } | { name: 'sent'; txid: string | null; note: string | null };

function Txid({ label, txid }: { label: string; txid: string }) {
  return (
    <div className="card" style={{ width: '100%', textAlign: 'left', marginBottom: 12 }}>
      <div className="section-label" style={{ marginTop: 0 }}>{label}</div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <span className="mono text-dim" style={{ fontSize: 11, wordBreak: 'break-all', flex: 1, minWidth: 0 }} data-testid="live-grouppay-txid">
          {txid}
        </span>
        <CopyButton value={txid} label="Copy the transaction ID" />
      </div>
    </div>
  );
}

export function LiveGroupPayment({ id, onBack }: { id: string; onBack(): void }) {
  const payment = useGroupPayments((s) => s.payments.find((p) => p.id === id));
  const rival = useGroupPayments((s) => {
    const one = s.payments.find((p) => p.id === id);
    return one ? rivalWords(one, s.payments) : null;
  });
  const loading = useGroupPayments((s) => s.loading);
  const problem = useGroupPayments((s) => s.problem);
  const address = useGroupPayments((s) => s.ref?.group.address);
  // Which keys are this wallet's: what the page under this one calls "You" by.
  const myKeys = useGroupList((s) => [...s.rows, ...s.added, ...s.hidden].find((r) => r.address === address)?.myKeys ?? NONE);
  const [step, setStep] = useState<Step>(null);
  const [came, setCame] = useState<Came>(null);
  const [message, setMessage] = useState('');
  const [noError, setNoError] = useState('');
  // What came of a no. It stands where the question did, where the press was: the page may be long.
  const [noAnswer, setNoAnswer] = useState('');
  const no = useSending();
  // A sending of this screen's own that is out: the store shows its end before it answers.
  const acting = useRef(false);
  useSuccessHaptic(came?.name === 'sent' && !came.note);

  const waiting = payment?.state === 'waiting';
  const title = (payment?.review && titleWords(payment.review)) || TITLE;
  /** Why it cannot be done now, of an asset. */
  const cannot = payment?.asset?.whyNot ?? null;
  // The chain's word of the asset, for a review: as it is while the payment waits. A sending of this screen's own ends
  // the asking, and its review keeps what it said.
  const asset = useRef<GroupAsset | null>(null);
  if (payment?.state === 'waiting') asset.current = payment.asset;
  // What a row says of an asset is of the list's last reading, which may be long past: its page asks again.
  useEffect(() => {
    if (useGroupPayments.getState().payments.some((p) => p.id === id && p.asset)) void useGroupPayments.getState().refresh();
  }, [id]);
  // Sent by another member, used up or gone from the list: a step begun on it is over.
  useEffect(() => {
    if (!waiting && !acting.current) setStep(null);
  }, [waiting]);
  // What cannot be done now has no review to sign or send it on.
  useEffect(() => {
    if (cannot && !acting.current) setStep((at) => (at?.name === 'no' ? at : null));
  }, [cannot]);

  const go = (next: Step) => {
    setMessage('');
    setNoError('');
    setNoAnswer('');
    setStep(next);
  };

  /** What a review's act does with the store's answer: a refusal stays on the review while the payment still waits,
   *  anything else leaves it. */
  const act = async (press: () => Promise<GroupDone>, done: (note: string | null) => Came): Promise<string | null> => {
    acting.current = true;
    try {
      const answer = await press();
      // Asked of the store now: a sending that is refused may have drawn the list again first.
      const after = useGroupPayments.getState().payments.find((p) => p.id === id);
      const why = after?.asset?.whyNot;
      if (!answer.ok && !answer.changed && after?.state === 'waiting' && !why) return answer.message;
      if (answer.ok) setCame(done(answer.note));
      // Why it cannot be done stands on the page itself.
      else if (answer.message !== why) setMessage(answer.message);
      setStep(null);
      return null;
    } finally {
      acting.current = false;
    }
  };

  const sayNo = () =>
    no.send(async () => {
      setNoError('');
      const done = await useGroupPayments.getState().sayNo(id);
      if (!done.ok && !done.changed) return setNoError(done.message);
      setStep(null);
      setNoAnswer(done.ok ? (done.note ?? '') : done.message);
    });

  if (came?.name === 'signed') {
    return <LiveGroupSigned title={title} draft={came.draft} id={id} note={came.note} onDone={onBack} />;
  }
  if (came?.name === 'sent') {
    return (
      <Outcome title={title} heading={came.note ? 'Not known yet' : 'Sent'} waits={!!came.note} testId="live-grouppay-sent" onDone={() => setCame(null)}>
        {came.note && <p>{came.note}</p>}
        {came.txid && <Txid label={came.note ? 'Transaction ID to look for' : 'Transaction ID'} txid={came.txid} />}
      </Outcome>
    );
  }
  if (step?.name === 'sign') {
    const { draft } = step;
    return (
      <Review
        warning={lockWords(draft.review)}
        rows={reviewRows(draft.review, myKeys, asset.current)}
        {...tickWords(draft.review, SIGN_FINAL)}
        action="Sign"
        working={SIGNING}
        onBack={() => setStep(null)}
        act={() => act(() => useGroupPayments.getState().sign(draft), (note) => ({ name: 'signed', draft, note }))}
      />
    );
  }
  if (step?.name === 'send') {
    return (
      <Review
        warning={lockWords(step.review)}
        rows={reviewRows(step.review, myKeys, asset.current)}
        {...tickWords(step.review, SEND_FINAL)}
        action="Send"
        onBack={() => setStep(null)}
        act={() =>
          act(
            () => useGroupPayments.getState().send(id),
            (note) => ({ name: 'sent', note, txid: useGroupPayments.getState().payments.find((p) => p.id === id)?.txid ?? null }),
          )
        }
      />
    );
  }

  const review = payment?.review;
  const saidNo = payment?.saidNo ?? NONE;

  return (
    // One step: the question about saying no goes first.
    <Frame title={title} onBack={() => (step ? go(null) : onBack())} held={no.sending}>
      <div data-testid="live-grouppay-one">
        {message && <Banner tone="warning" testId="live-grouppay-one-message">{message}</Banner>}
        {problem && <Banner tone="danger" testId="live-grouppay-one-problem">{problem}</Banner>}
        {!payment ? (
          <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5 }} data-testid="live-grouppay-one-gone">
            {loading ? 'Looking for it…' : 'It cannot be shown just now. Go back and look again.'}
          </p>
        ) : (
          <>
            <p style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.45, margin: '0 2px 12px' }} data-testid="live-grouppay-one-stands">
              {standsWords(payment) ?? 'A payment that cannot be read'}
            </p>
            {!review && <Banner tone="danger">{unreadableWords(payment.unreadable ?? '')}</Banner>}
            {payment.txid && !waiting && (
              <Txid
                label={{ sent: 'Transaction ID', 'maybe-sent': 'Transaction ID to look for', dead: 'The transaction that used its coins', waiting: '' }[payment.state]}
                txid={payment.txid}
              />
            )}
            {waiting && review && !payment.shared && !loading && (
              <Banner tone="warning" testId="live-grouppay-one-unshared">
                {payment.proposerTells
                  ? 'The other members may not see it yet. It is passed on when the member who proposed it opens this shared wallet in this app, unless they took it back.'
                  : 'The other members may not see all of it yet. It is kept on this phone and given again when you open this.'}
              </Banner>
            )}
            {review && (
              <>
                {cannot && (
                  <Banner tone="warning" testId="live-grouppay-one-why">
                    {cannot}
                    <span style={{ display: 'block', marginTop: 8 }}>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void useGroupPayments.getState().refresh()}
                        disabled={loading}
                        data-testid="live-grouppay-one-why-again"
                      >
                        Check again
                      </Button>
                    </span>
                  </Banner>
                )}
                {rival && <Banner tone="info" testId="live-grouppay-one-rival">{rival}</Banner>}
                <div className="card solid" style={{ marginBottom: 12 }}>
                  <div className="summary-table" data-testid="live-grouppay-one-rows">
                    {reviewRows(review, myKeys, payment.asset).map((row) => (
                      <Row key={row.id} label={row.name} mono={row.code}>{row.value}</Row>
                    ))}
                  </div>
                </div>
                {/* Anyone can write what follows: none of it is part of the transaction. */}
                {payment.description && (
                  <div className="card" style={{ marginBottom: 12 }} data-testid="live-grouppay-one-words">
                    <div className="section-label" style={{ marginTop: 0 }}>Words sent with it</div>
                    <div style={{ fontSize: 12.5, lineHeight: 1.5, overflowWrap: 'anywhere' }}>{payment.description}</div>
                    <div className="text-faint" style={{ fontSize: 11, marginTop: 6 }}>
                      Any member can write these. What it does is above.
                    </div>
                  </div>
                )}
                {saidNo.length > 0 && (
                  <p className="text-dim" style={{ fontSize: 12, lineHeight: 1.5, margin: '0 2px 12px' }} data-testid="live-grouppay-one-said-no">
                    Said no: {saidNo.map((key) => (myKeys.includes(key) ? 'you' : `another member (${shortAccountAddress(key)})`)).join(', ')}.
                    {waiting && ' A no does not stop it.'}
                  </p>
                )}
              </>
            )}
            {noAnswer && <Banner tone="warning" testId="live-grouppay-no-answer">{noAnswer}</Banner>}
            {waiting && review && step?.name === 'no' && (
              <div className="card" style={{ fontSize: 12.5, lineHeight: 1.5 }} data-testid="live-grouppay-no-ask">
                Say no to this? The other members see that you did. It does not stop it: if enough of them sign, it can
                still be sent.
                {noError && (
                  <div style={{ marginTop: 10 }}>
                    <Banner tone="danger" testId="live-grouppay-no-error">{noError}</Banner>
                  </div>
                )}
                <div style={{ display: 'flex', gap: 10, marginTop: 10 }}>
                  <Button variant="secondary" onClick={() => go(null)} disabled={no.sending} data-testid="live-grouppay-no-back">Back</Button>
                  <Button block variant="danger" loading={no.sending} onClick={() => void sayNo()} data-testid="live-grouppay-no-yes">
                    Say no
                  </Button>
                </div>
              </div>
            )}
            {waiting && review && !step && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {review.enough && !cannot && (
                  <Button block onClick={() => go({ name: 'send', review })} data-testid="live-grouppay-send">Send</Button>
                )}
                {!review.enough && payment.signer && (
                  <Button
                    block
                    onClick={() => {
                      const draft = useGroupPayments.getState().draft(id);
                      if (draft) go({ name: 'sign', draft });
                    }}
                    data-testid="live-grouppay-sign"
                  >
                    Sign
                  </Button>
                )}
                {/* Not enough yet, a key of this wallet can still sign, and it has not said no. */}
                {payment.waits && (
                  <Button block variant="secondary" onClick={() => go({ name: 'no' })} data-testid="live-grouppay-no">Say no</Button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Frame>
  );
}
