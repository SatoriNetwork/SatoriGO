// How a shared wallet's payment is written: an amount, where it stands, the lines of its review and the words of the
// tick. Every figure is the engine's reading of the payment's own bytes.

import { formatAmount } from '../../../services/chain/amounts';
import type { Review } from '../../../services/chain/multisig';
import { displaySymbol, MAX_DISPLAY_ASSET_NAME_LENGTH } from '../../../services/displaySymbol';
import type { GroupPayment } from '../../../store/groupPayments';
import type { ReviewRow } from '../channelParts';

export const SIGN_FINAL = 'Once you sign, your signature cannot be taken back.';
export const SEND_FINAL = 'A payment that is sent cannot be taken back.';
export const SIGNING = 'Signing, and telling the other members. Keep this open.';

/** Exact, and the asset's whole name: cut short, two assets could read the same. */
export const amountWords = (sats: bigint, asset?: string) =>
  `${formatAmount(sats, 8, { grouping: true })} ${asset ? displaySymbol(asset, MAX_DISPLAY_ASSET_NAME_LENGTH) : 'EVR'}`;

/** A member's key, short enough to read and long enough to tell from another's. */
export const keyEnds = (key: string) => `${key.slice(0, 6)}…${key.slice(-4)}`;

/** Where one payment stands, in a line, on its row and on its page; null for one that waits and cannot be read. */
export function standsWords({ state, review, waits }: GroupPayment): string | null {
  if (state === 'maybe-sent') return 'The network has not answered yet. It may have gone through.';
  if (state === 'sent') return 'Sent';
  if (state === 'dead') return 'Can no longer happen: another payment used its coins';
  if (!review) return null;
  const next = review.enough ? ' · can be sent' : waits ? ' · waits for you' : '';
  return `${review.signers.length} of ${review.group.threshold} signed${next}`;
}

/** What leaves the shared wallet. */
const paidBy = (review: Review) => review.outputs.filter((o) => !o.change);

function signedWords({ signers, group }: Review, mine: readonly string[]): string {
  const count = `${signers.length} of ${group.threshold}`;
  if (!signers.length) return count;
  const others = signers.filter((key) => !mine.includes(key)).length;
  if (others === signers.length) return `${count}: not you`;
  return others ? `${count}: you and ${others} ${others === 1 ? 'other' : 'others'}` : `${count}: you`;
}

/** Every line of a payment's review. `mine` are this wallet's keys, given for a payment that exists: who has signed
 *  it is said then. */
export function reviewRows(review: Review, mine?: readonly string[]): ReviewRow[] {
  const { outputs, feeSats, group } = review;
  const paid = paidBy(review);
  return [
    ...paid.flatMap((o, i) => [
      { id: `pays-${i}`, name: 'Pays', value: amountWords(o.valueSats, o.assetName) },
      { id: `to-${i}`, name: 'To', value: o.address, code: true },
    ]),
    ...(paid.length ? [] : [{ id: 'pays-0', name: 'Pays', value: 'No one. Only the network fee leaves it.' }]),
    ...outputs
      .filter((o) => o.change)
      .map((o, i) => ({ id: `back-${i}`, name: 'Back to the shared wallet', value: amountWords(o.valueSats, o.assetName) })),
    { id: 'fee', name: 'Network fee', value: amountWords(feeSats) },
    { id: 'must-sign', name: 'Must sign', value: `${group.threshold} of ${group.pubkeys.length} members` },
    ...(mine ? [{ id: 'signed', name: 'Signed', value: signedWords(review, mine) }] : []),
  ];
}

/** The words of the tick, and the same where no tick is asked. `final` says what cannot be undone. With more than
 *  one "Pays" line they say how many, so that one below the fold is not missed. It is payments that are counted, not
 *  addresses: one address can be paid twice. */
export function tickWords(review: Review, final: string): { agree: string; notice: string } {
  const paid = paidBy(review).length;
  const many = `This makes ${paid} payments.`;
  return {
    agree: `${paid > 1 ? `${many} I have checked each one and its amount.` : 'I have checked what is paid and to whom.'} ${final}`,
    notice: paid > 1 ? `${many} ${final}` : final,
  };
}
