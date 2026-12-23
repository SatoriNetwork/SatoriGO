// The last screen of a signature, for a new payment and for one that was waiting. Nothing has left the shared wallet.

import { useGroupPayments, type GroupDraft } from '../../../store/groupPayments';
import { Outcome } from '../channelParts';
import { useSuccessHaptic } from '../useSuccessHaptic';

interface Props {
  title: string;
  /** What was signed. */
  draft: GroupDraft;
  id: string;
  /** Why the others do not see it yet. */
  note: string | null;
  onDone(): void;
}

export function LiveGroupSigned({ title, draft, id, note, onDone }: Props) {
  useSuccessHaptic(true);
  // This wallet's signature, and every other the payment is listed with.
  const listed = useGroupPayments((s) => s.payments.find((p) => p.id === id)?.review?.signers);
  const more = draft.review.group.threshold - new Set([draft.member, ...(listed ?? [])]).size;
  return (
    <Outcome title={title} heading={note ? 'Signed, waiting to reach the others' : 'Signed'} waits={!!note} testId="live-grouppay-signed" onDone={onDone}>
      <p data-testid="live-grouppay-signed-next">
        {more <= 0 ? 'It can now be sent, on this shared wallet\'s page.' : `${more} more ${more === 1 ? 'member' : 'members'} must sign before it can be sent.`}
      </p>
      {note && <p data-testid="live-grouppay-signed-note">{note}</p>}
    </Outcome>
  );
}
