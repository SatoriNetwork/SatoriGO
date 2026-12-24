// What a form of the tool "Create an asset" does where a shared wallet makes it: the store is asked for a draft in the
// wallet's place (store/groupPayments.ts), and the review of one, and what follows, are the shared wallet's.

import { useState } from 'react';
import type { IssueRequest } from '../../../services/chain/assetIssuePlan';
import { useGroupList } from '../../../store/groupList';
import { useGroupPayments, type GroupDraft } from '../../../store/groupPayments';
import { nameOf } from './groups';
import { LiveGroupDraftReview } from './LiveGroupDraftReview';
import { reviewRows } from './paymentWords';

/** The shared wallet as the tool's first page and form name it: it makes the asset, and its EVR pays. */
export function usePayingGroup(): string {
  const address = useGroupPayments((s) => s.ref?.group.address);
  const row = useGroupList((s) => s.rows.find((r) => r.address === address));
  if (!row) return 'The shared wallet';
  return row.name ? `The shared wallet ${row.name}` : nameOf(row);
}

export function useAssetDraft(title: string, onDone: () => void, setFormError: (words: string) => void) {
  const [draft, setDraft] = useState<GroupDraft | null>(null);
  return {
    /** A draft for what the form asks; else the words for what stops it, on the form. Answers as the store did. */
    async ask(request: IssueRequest) {
      const made = await useGroupPayments.getState().proposeAsset(request);
      if (made.ok) setDraft(made.draft);
      else setFormError(made.message);
      return made;
    },
    /** What stands in the form's place once there is a draft; null while there is none. */
    screen: draft && (
      <LiveGroupDraftReview
        title={title}
        draft={draft}
        rows={reviewRows(draft.review, undefined, draft.asset)}
        onBack={() => setDraft(null)}
        onChanged={(message) => {
          setDraft(null);
          setFormError(message);
        }}
        onDone={onDone}
      />
    ),
  };
}
