// Payment channels: a payment on one this wallet pays from. An amount now, the review of what the
// other side can claim with it, and whether it reached them.

import { useState } from 'react';
import { Button } from '../../components/Button';
import { pay, publishAgain, quotePay, type ChannelView, type PayDraft } from '../../store/channels';
import { AmountFields, Outcome, Review } from './channelParts';
import { amountOf, amountWords, coinWords, isNothing, payAmount, shortWords } from './channelWords';
import { LiveNav } from './LiveNav';
import { Header } from './pageParts';
import { useSending } from './useSending';
import { useSuccessHaptic } from './useSuccessHaptic';

interface Props {
  view: ChannelView;
  ticker: string;
  /** Back to the channel, nothing signed. */
  onBack(): void;
  /** The channel is no longer as shown: it is read again, with this form open. */
  onChanged(): void;
  /** Back to the channel after a payment. */
  onDone(): void;
}

export function LiveChannelPay({ view, ticker, onBack, onChanged, onDone }: Props) {
  // What there is left to pay with, the coin as ''.
  const choices = [...(view.left.coin > 0n ? [''] : []), ...Object.keys(view.left.assets).filter((name) => view.left.assets[name] > 0n)];
  const [asset, setAsset] = useState(choices[0] ?? '');
  const [amountText, setAmountText] = useState('');
  const [building, setBuilding] = useState(false);
  const [formError, setFormError] = useState('');
  const [draft, setDraft] = useState<PayDraft | null>(null);
  /** The payment is signed: whether it reached the other side, and if not, why. */
  const [signed, setSigned] = useState<{ published: boolean; note: string | null } | null>(null);
  const resend = useSending();
  useSuccessHaptic(signed?.published ?? false);

  const amount = payAmount(amountText).sats ?? null;

  const handleReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (amount === null || building) return;
    setFormError('');
    setBuilding(true);
    try {
      const quoted = await quotePay(view.address, amountOf(amount, asset));
      if (quoted.ok) setDraft(quoted.draft);
      else if (quoted.short) {
        setFormError(shortWords(quoted.short, ticker, 'channel'));
        // Not what this form says is left: the channel is read again, with the form open.
        const left = asset === '' ? view.left.coin : (view.left.assets[asset] ?? 0n);
        if (quoted.short.have !== left) onChanged();
      }
      else setFormError(quoted.least ? `${quoted.message} The least now is ${amountWords(quoted.least, ticker)}.` : quoted.message);
    } finally {
      setBuilding(false);
    }
  };

  /** Another phone with the same words paid meanwhile: back to the form, over the channel as it is now. */
  const startOver = (message: string) => {
    setSigned(null);
    setDraft(null);
    setFormError(message);
    onChanged();
  };

  const sendAgain = () =>
    resend.send(async () => {
      const answer = await publishAgain(view.address);
      if (answer.ok) setSigned({ published: true, note: null });
      else if (answer.changed) startOver(answer.message);
      else setSigned({ published: false, note: answer.message });
    });

  if (signed && draft) {
    return signed.published ? (
      <Outcome title="Pay" heading={`You paid ${amountWords(draft.add, ticker)}`} testId="live-channel-paid" onDone={onDone}>
        <p>They can claim {amountWords(draft.gives, ticker)} in all from this channel.</p>
      </Outcome>
    ) : (
      <Outcome title="Pay" heading="It has not reached them yet" waits testId="live-channel-undelivered" onDone={onDone} held={resend.sending}>
        <p data-testid="live-channel-undelivered-note">{signed.note}</p>
        <Button block loading={resend.sending} onClick={sendAgain} style={{ marginTop: 20 }} data-testid="live-channel-send-again">
          Send it again
        </Button>
      </Outcome>
    );
  }

  if (draft) {
    const add = amountWords(draft.add, ticker);
    return (
      <Review
        warning={null}
        rows={[
          { id: 'amount', name: 'You pay now', value: add },
          { id: 'total', name: 'They can claim, in all', value: amountWords(draft.gives, ticker) },
          // Nothing is held back of a channel with no coin in it: a line saying 0 would read as closing being free.
          ...(draft.fee > 0n ? [{ id: 'fee', name: 'Held back for the fee of closing', value: coinWords(draft.fee, ticker) }] : []),
          { id: 'receiver', name: 'Paid to', value: view.otherKey, code: true },
        ]}
        agree={`I understand that ${add} is theirs to claim once I pay it, and that I cannot undo it.`}
        notice={`${add} is theirs to claim once you pay it. You cannot undo it.`}
        action="Pay"
        onBack={() => setDraft(null)}
        act={async () => {
          const paid = await pay(draft);
          if (paid.ok) {
            setSigned({ published: paid.published, note: paid.note });
            return null;
          }
          if (!paid.changed) return paid.message;
          startOver(paid.message);
          return null;
        }}
      />
    );
  }

  return (
    <div className="app-frame screen-enter">
      <Header title="Pay" onBack={onBack} pill />
      <div className="app-content send-pinned">
        <form onSubmit={handleReview} data-testid="live-channel-pay-form">
          <div className="send-scroll">
            <AmountFields
              ticker={ticker}
              choices={choices}
              asset={asset}
              onAsset={(name) => {
                setAsset(name);
                setFormError('');
              }}
              text={amountText}
              onText={(text) => {
                setAmountText(text);
                setFormError('');
              }}
              label="What to pay"
              hint={`Left to pay: ${amountWords(view.left, ticker)}.${isNothing(view.paid) ? '' : ' This is paid on top of what you paid before.'}`}
            />
          </div>
          <div className="send-cta">
            {formError && (
              <div className="banner danger" data-testid="live-channel-form-error" style={{ marginBottom: 10 }}>
                {formError}
              </div>
            )}
            <Button type="submit" block loading={building} disabled={amount === null} data-testid="live-channel-review-open">
              Review
            </Button>
          </div>
        </form>
      </div>
      <LiveNav />
    </div>
  );
}
