// The review of a draft made on a form, and what came of its signature: a new payment's (LiveGroupPay.tsx), and of an
// asset made or changed (useAssetDraft.tsx). What is reviewed is the engine's reading of the store's draft, never what
// was typed, and that draft alone is signed.

import { useState } from 'react';
import { useGroupPayments, type GroupDraft } from '../../../store/groupPayments';
import { Review, type ReviewRow } from '../channelParts';
import { LiveGroupSigned } from './LiveGroupSigned';
import { lockWords, SIGN_FINAL, SIGNING, tickWords, titleWords } from './paymentWords';

export function LiveGroupDraftReview({ title, draft, rows, onBack, onChanged, onDone }: {
  /** Over the last screen, of a payment. One that makes or changes an asset has its own. */
  title: string;
  draft: GroupDraft;
  rows: ReviewRow[];
  /** Back to the form, as it was left. */
  onBack(): void;
  /** What was reviewed is no longer so: back to the form, with the words for why. */
  onChanged(message: string): void;
  onDone(): void;
}) {
  const [signed, setSigned] = useState<{ id: string; note: string | null } | null>(null);
  if (signed) {
    return <LiveGroupSigned title={titleWords(draft.review) ?? title} draft={draft} id={signed.id} note={signed.note} onDone={onDone} />;
  }
  return (
    <Review
      warning={lockWords(draft.review)}
      rows={rows}
      {...tickWords(draft.review, SIGN_FINAL)}
      action="Sign"
      working={SIGNING}
      onBack={onBack}
      act={async () => {
        const done = await useGroupPayments.getState().sign(draft);
        if (done.ok) {
          setSigned({ id: done.id, note: done.note });
          return null;
        }
        if (!done.changed) return done.message;
        // It is drawn again from the form.
        onChanged(done.message);
        return null;
      }}
    />
  );
}
