// A new payment from a shared wallet: the form, the review, and what came of the signature. Nothing is kept or told
// to anyone before the signature, and nothing leaves the shared wallet here. What is reviewed is the engine's reading
// of the store's draft, never what was typed, and that draft alone is signed.

import { useState } from 'react';
import { Button } from '../../../components/Button';
import { TextField } from '../../../components/TextField';
import { formatAmount } from '../../../services/chain/amounts';
import { useGroupPayments, type GroupDraft } from '../../../store/groupPayments';
import { AmountFields, Header, Outcome, Review, Warning, type ReviewRow } from '../channelParts';
import { readAmount } from '../channelWords';
import { LiveNav } from '../LiveNav';
import { useSuccessHaptic } from '../useSuccessHaptic';
import { amountWords, reviewRows, tickWords } from './paymentWords';

const TITLE = 'New payment';
const NO_FEE = 'A payment needs a little EVR in the shared wallet for the network fee. Send some to it first.';
export const SIGN_FINAL = 'Once you sign, your signature cannot be taken back.';
export const SIGNING = 'Signing, and telling the other members. Keep this open.';

/** The review's lines, and the maker's own words: anyone can write those, so they are no part of the transaction. */
function draftRows({ review }: GroupDraft): ReviewRow[] {
  const words = review.record.description;
  return [...reviewRows(review), ...(words ? [{ id: 'words', name: 'Note (not signed)', value: `"${words}"` }] : [])];
}

export function LiveGroupPay({ onBack }: { onBack(): void }) {
  const holds = useGroupPayments((s) => s.holds);
  const payments = useGroupPayments((s) => s.payments);
  const [to, setTo] = useState('');
  /** '' is EVR. */
  const [asset, setAsset] = useState('');
  const [amountText, setAmountText] = useState('');
  const [all, setAll] = useState(false);
  const [words, setWords] = useState('');
  const [building, setBuilding] = useState(false);
  const [formError, setFormError] = useState('');
  const [draft, setDraft] = useState<GroupDraft | null>(null);
  const [signed, setSigned] = useState<{ id: string; note: string | null } | null>(null);
  useSuccessHaptic(signed !== null);

  const assets = Object.keys(holds?.assets ?? {})
    .filter((name) => holds!.assets[name] > 0n)
    .sort((a, b) => a.localeCompare(b));
  const held = (asset ? holds?.assets[asset] : holds?.coin) ?? 0n;
  const noFee = holds?.coin === 0n && assets.length > 0;
  const amount = all ? 'all' : readAmount(amountText);
  const ready = to.trim() !== '' && amount !== null && !noFee;

  /** A field was changed: what stopped the last try may no longer. */
  const edit = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setFormError('');
  };

  const handleReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || building) return;
    setFormError('');
    setBuilding(true);
    try {
      const made = await useGroupPayments.getState().propose({ to, asset: asset || undefined, amount, description: words });
      if (made.ok) setDraft(made.draft);
      else setFormError(made.message);
    } finally {
      setBuilding(false);
    }
  };

  if (signed && draft) {
    // This wallet's signature, and every other the payment is listed with.
    const listed = payments.find((p) => p.id === signed.id)?.review?.signers ?? [];
    const more = draft.review.group.threshold - new Set([draft.member, ...listed]).size;
    return (
      <Outcome
        title={TITLE}
        heading={signed.note ? 'Signed, waiting to reach the others' : 'Signed'}
        waits={!!signed.note}
        testId="live-grouppay-signed"
        onDone={onBack}
      >
        <p data-testid="live-grouppay-signed-next">
          {more <= 0
            ? 'It can now be sent, from the list.'
            : `${more} more ${more === 1 ? 'member' : 'members'} must sign before it can be sent.`}
        </p>
        {signed.note && <p data-testid="live-grouppay-signed-note">{signed.note}</p>}
      </Outcome>
    );
  }

  if (draft) {
    return (
      <Review
        warning={null}
        rows={draftRows(draft)}
        {...tickWords(draft.review, SIGN_FINAL)}
        action="Sign"
        working={SIGNING}
        onBack={() => setDraft(null)}
        act={async () => {
          const done = await useGroupPayments.getState().sign(draft);
          if (done.ok) {
            setSigned({ id: done.id, note: done.note });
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
      <Header title={TITLE} onBack={onBack} pill />
      <div className="app-content send-pinned">
        <form onSubmit={handleReview}>
          <div className="send-scroll">
            {noFee && <Warning testId="live-grouppay-no-fee">{NO_FEE}</Warning>}
            <TextField
              label="To"
              placeholder="Evrmore address"
              value={to}
              onChange={(e) => edit(setTo)(e.target.value)}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              testId="live-grouppay-to"
            />
            <AmountFields
              ticker="EVR"
              choices={['', ...assets]}
              asset={asset}
              onAsset={edit(setAsset)}
              // All of it: what leaves the shared wallet, the fee with it when it is EVR.
              text={all ? formatAmount(held, 8) : amountText}
              onText={(text) => {
                setAll(false);
                edit(setAmountText)(text);
              }}
              label="What to pay"
              hint={all && !asset ? 'All of it: the network fee comes out of this.' : `In the shared wallet: ${amountWords(held, asset || undefined)}`}
            />
            <button
              type="button"
              className={all ? 'chip' : 'chip neutral'}
              aria-pressed={all}
              data-testid="live-grouppay-all"
              onClick={() => {
                edit(setAll)(!all);
                setAmountText('');
              }}
              style={{ cursor: 'pointer', marginTop: 6, marginBottom: 12 }}
            >
              All of it
            </button>
            <TextField
              label="A few words for the others (optional)"
              placeholder="e.g. Rent for May"
              value={words}
              onChange={(e) => edit(setWords)(e.target.value)}
              maxLength={200}
              autoComplete="off"
              testId="live-grouppay-words"
              hint="The other members can read them."
            />
          </div>
          <div className="send-cta">
            {formError && (
              <div className="banner danger" data-testid="live-grouppay-form-error" style={{ marginBottom: 10 }}>
                {formError}
              </div>
            )}
            <Button type="submit" block loading={building} disabled={!ready} data-testid="live-grouppay-review-open">
              Review
            </Button>
          </div>
        </form>
      </div>
      <LiveNav />
    </div>
  );
}
