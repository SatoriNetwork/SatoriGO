// Payment channels: opening one, or putting more money into one this wallet pays from. The form,
// the review, and what came of it. What is reviewed is the store's draft, and only that is sent.

import { useState } from 'react';
import { Button } from '../../components/Button';
import { TextField } from '../../components/TextField';
import { fund, LOCK_DAYS, LOCK_RANGE, quoteFund, quoteOpen, type ChannelView, type FundDraft } from '../../store/channels';
import { useLiveStore } from '../../store/liveStore';
import { AmountFields, Outcome, Review } from './channelParts';
import { amountOf, amountWords, coinWords, lockWords, payAmount, shortKey, shortWords } from './channelWords';
import { keyProblem } from './group/groups';
import { LiveNav } from './LiveNav';
import { Header } from './pageParts';
import { useSuccessHaptic } from './useSuccessHaptic';

const OWN_KEY = 'This is your own key. Ask the person you will pay for theirs.';

interface Props {
  /** The channel more money goes into; null to open a new one. */
  into: ChannelView | null;
  /** This wallet's own key, which a new one cannot pay. */
  myKey?: string;
  /** The coin's name on this network. */
  ticker: string;
  /** Whether a channel here can hold an asset as well as the coin. */
  holdsAssets: boolean;
  /** Back, nothing sent. */
  onBack(): void;
  /** Back after a send, on the channel at this address. */
  onDone(address: string): void;
}

export function LiveChannelFund({ into, myKey, ticker, holdsAssets, onBack, onDone }: Props) {
  const assets = useLiveStore((s) => s.assets);
  // The assets this wallet holds, by name; none where a channel holds the coin only.
  const held = holdsAssets ? assets.filter((a) => !a.isNative && a.name !== ticker && a.amountBase > 0n).map((a) => a.name) : [];

  const [receiverKey, setReceiverKey] = useState('');
  const [asset, setAsset] = useState('');
  const [amountText, setAmountText] = useState('');
  const [daysText, setDaysText] = useState(String(LOCK_DAYS.usual));
  const [building, setBuilding] = useState(false);
  const [formError, setFormError] = useState('');
  const [draft, setDraft] = useState<FundDraft | null>(null);
  const [sent, setSent] = useState<{ txid: string } | null>(null);
  useSuccessHaptic(sent !== null);

  // Money for a channel that is there already: opening one with the same key for as many days is that too.
  const adds = into !== null || draft?.same === true;
  const title = adds ? 'Add money' : 'Open a channel';
  const amount = payAmount(amountText).sats ?? null;
  const key = receiverKey.trim().toLowerCase();
  const wrongKey = key === '' ? null : key === myKey ? OWN_KEY : keyProblem(key, []);
  const days = Number(daysText);
  const wrongDays = daysText === '' || (days >= LOCK_DAYS.least && days <= LOCK_DAYS.most) ? null : LOCK_RANGE;
  const ready = amount !== null && (into !== null || (key !== '' && !wrongKey && daysText !== '' && !wrongDays));

  const handleReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || building) return;
    setFormError('');
    setBuilding(true);
    const pay = amountOf(amount, asset);
    try {
      const quoted = into ? await quoteFund(into.address, pay) : await quoteOpen(receiverKey, days, pay);
      if (quoted.ok) setDraft(quoted.draft);
      else setFormError(quoted.short ? shortWords(quoted.short, ticker, 'wallet') : quoted.message);
    } finally {
      setBuilding(false);
    }
  };

  if (sent && draft) {
    return (
      <Outcome title={title} heading={adds ? 'The money is on its way' : 'The channel is open'} testId="live-channel-sent" txid={sent.txid} onDone={() => onDone(draft.address)}>
        <p data-testid="live-channel-sent-amount">
          {amountWords(draft.pay, ticker)} is going into the channel. It counts once it is in a block, about a minute from
          now.
        </p>
      </Outcome>
    );
  }

  if (draft) {
    const lock = lockWords(draft.lock);
    const locked = `${amountWords(draft.pay, ticker)} is locked in the channel for ${lock}`;
    return (
      <Review
        warning={draft.same ? 'This goes into the channel you already have with them.' : null}
        rows={[
          { id: 'amount', name: 'Goes into the channel', value: amountWords(draft.pay, ticker) },
          { id: 'receiver', name: 'Can be paid to', value: draft.receiverKey, code: true },
          { id: 'lock', name: 'Locked for', value: `${lock}, from when it is in a block` },
          { id: 'fee', name: 'Network fee', value: coinWords(draft.fee, ticker) },
          { id: 'address', name: 'Channel address', value: draft.address, code: true },
        ]}
        agree={`I understand that ${locked}, that each claim starts the lock again on what is left, and that only what I have not paid can come back to me, after the lock ends.`}
        notice={`${locked}. Each claim starts the lock again on what is left. Only what you have not paid can come back to you, after the lock ends.`}
        action={adds ? 'Add money' : 'Open channel'}
        onBack={() => setDraft(null)}
        act={async () => {
          const done = await fund(draft);
          if (done.ok) {
            setSent({ txid: done.txid });
            return null;
          }
          if (!done.changed) return done.message;
          // What was reviewed is no longer so: it is drawn again from the form.
          setDraft(null);
          setFormError(done.message);
          return null;
        }}
      />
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
                label="Their key"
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
                error={wrongKey ?? undefined}
                hint='The person you will pay finds it on their Payment channels page, as "Your key". It is not an address.'
              />
            )}
            <AmountFields
              ticker={ticker}
              choices={['', ...held]}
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
              label="What to put in"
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
                error={wrongDays ?? undefined}
                hint={`${LOCK_DAYS.least} to ${LOCK_DAYS.most} days. What you have not paid by then can come back to you. When they claim, the lock starts again on what is left.`}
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
