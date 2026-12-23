// How a shared wallet's payment is written: an amount, where it stands, the lines of its review and the words of the
// tick. A payment may instead make an asset, or change one: it then has lines and words of its own, and none that are
// true only of a payment. Every figure is the engine's reading of the payment's own bytes, but for what the asset is
// today, which is the chain's (store/groupPayments.ts GroupAsset).

import { formatAmount } from '../../../services/chain/amounts';
import { ipfsText, issueKindOf } from '../../../services/chain/assetIssue';
import type { Review } from '../../../services/chain/multisig';
import type { ReadIssue } from '../../../services/chain/multisigIssue';
import { displaySymbol, MAX_DISPLAY_ASSET_NAME_LENGTH } from '../../../services/displaySymbol';
import type { GroupAsset, GroupPayment } from '../../../store/groupPayments';
import type { ReviewRow } from '../channelParts';

export const SIGN_FINAL = 'Once you sign, your signature cannot be taken back.';
export const SEND_FINAL = 'A payment that is sent cannot be taken back.';
export const SIGNING = 'Signing, and telling the other members. Keep this open.';

const count = (sats: bigint) => formatAmount(sats, 8, { grouping: true });

/** The asset's whole name: cut short, two assets could read the same. */
const assetName = (name: string) => displaySymbol(name, MAX_DISPLAY_ASSET_NAME_LENGTH);

/** Exact, and the asset's whole name. */
export const amountWords = (sats: bigint, asset?: string) => `${count(sats)} ${asset ? assetName(asset) : 'EVR'}`;

/** The title of one that makes or changes an asset, on its row and its page; null for a payment, which keeps its own. */
export function titleWords({ issue }: Review): string | null {
  return issue ? `${issue.type === 'new' ? 'Makes' : 'Changes'} ${assetName(issue.name)}` : null;
}

/** Where one payment stands, in a line, on its row and on its page; null for one that waits and cannot be read. */
export function standsWords({ state, review, waits, asset }: GroupPayment): string | null {
  if (state === 'maybe-sent') return 'The network has not answered yet. It may have gone through.';
  if (state === 'sent') return 'Sent';
  if (state === 'dead') return 'Can no longer happen: another payment used its coins';
  if (!review) return null;
  // Why it cannot is said on its page (GroupAsset `whyNot`).
  const next = asset?.whyNot ? ' · cannot be done now' : review.enough ? ' · can be sent' : waits ? ' · waits for you' : '';
  return `${review.signers.length} of ${review.group.threshold} signed${next}`;
}

const coinIds = (review: Review) => review.inputs.map((c) => `${c.txid}:${c.vout}`);

/** For one that waits and spends a coin another that waits spends too: the chain takes only one of the two. Told from
 *  the coins their own bytes spend; null where it shares none. */
export function rivalWords({ id, state, review }: GroupPayment, payments: readonly GroupPayment[]): string | null {
  if (state !== 'waiting' || !review) return null;
  const mine = new Set(coinIds(review));
  const rival = payments.some((p) => p.id !== id && p.state === 'waiting' && p.review && coinIds(p.review).some((coin) => mine.has(coin)));
  return rival ? 'Another one that is waiting uses the same coins: only one of the two can happen.' : null;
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

const backRows = (outputs: Review['outputs']): ReviewRow[] =>
  outputs.map((o, i) => ({ id: `back-${i}`, name: 'Back to the shared wallet', value: amountWords(o.valueSats, o.assetName) }));

const feeRow = (feeSats: bigint): ReviewRow => ({ id: 'fee', name: 'Network fee', value: amountWords(feeSats) });

function paymentRows(review: Review): ReviewRow[] {
  const paid = paidBy(review);
  return [
    ...paid.flatMap((o, i) => [
      { id: `pays-${i}`, name: 'Pays', value: amountWords(o.valueSats, o.assetName) },
      { id: `to-${i}`, name: 'To', value: o.address, code: true },
    ]),
    ...(paid.length ? [] : [{ id: 'pays-0', name: 'Pays', value: 'No one. Only the network fee leaves it.' }]),
    ...backRows(review.outputs.filter((o) => o.change)),
    feeRow(review.feeSats),
  ];
}

function newRows(issue: Extract<ReadIssue, { type: 'new' }>): ReviewRow[] {
  // Of a unique one nothing is chosen but its name and its text.
  const unique = issueKindOf(issue.name) === 'unique';
  return [
    { id: 'makes', name: 'Makes', value: assetName(issue.name) },
    { id: 'how-many', name: 'How many', value: unique ? 'Exactly one, for good' : count(issue.amountSats) },
    ...(unique
      ? []
      : [
          { id: 'units', name: 'Decimal places', value: issue.units ? `${issue.units}` : 'None: whole ones only' },
          { id: 'changeable', name: 'Can be changed later', value: issue.reissuable ? 'Yes: more can be made' : 'No: fixed for good' },
        ]),
  ];
}

function changeRows(issue: Extract<ReadIssue, { type: 'reissue' }>, asset?: GroupAsset | null): ReviewRow[] {
  // While a change is not in a block, what the chain answers is not how the asset is today (AssetOnChain `pending`).
  const today = asset?.onChain?.pending ? null : asset?.onChain;
  // null in the bytes: left as they are, and how many that is only the chain says.
  const units = issue.units ?? today?.units;
  const was = today && today.units !== units ? ` (was ${today.units || 'none'})` : '';
  return [
    { id: 'changes', name: 'Changes', value: assetName(issue.name) },
    ...(today ? [{ id: 'now', name: 'There are now', value: count(today.supplySats) }] : []),
    { id: 'more', name: 'How many more', value: issue.addSats === 0n ? 'None' : count(issue.addSats) },
    ...(today ? [{ id: 'after', name: 'After this', value: count(today.supplySats + issue.addSats) }] : []),
    { id: 'units', name: 'Decimal places', value: units === undefined ? 'As they are' : `${units || 'None'}${was}` },
    // Only one that is open to change can be changed, so a lock can say that it was.
    { id: 'changeable', name: 'Can be changed later', value: issue.reissuable ? 'Yes' : 'No (was yes)' },
  ];
}

/** What is made or changed, what is destroyed for it, and the EVR that comes back. What is made and the owner token
 *  stay with the shared wallet and are not said to come back; the coin destroyed is paid to no one. */
function issueRows({ burn, outputs, feeSats }: Review, issue: ReadIssue, asset?: GroupAsset | null): ReviewRow[] {
  return [
    ...(issue.type === 'new' ? newRows(issue) : changeRows(issue, asset)),
    ...(issue.ipfs ? [{ id: 'ipfs', name: issue.type === 'new' ? 'IPFS' : 'New IPFS', value: ipfsText(issue.ipfs), code: true }] : []),
    { id: 'burn', name: 'Destroyed for good', value: amountWords(burn!.sats) },
    feeRow(feeSats),
    ...(issue.type === 'new' || issue.addSats > 0n ? [{ id: 'arrives', name: 'Arrives in', value: 'The shared wallet' }] : []),
    ...backRows(outputs.filter((o) => o.change && !o.assetName)),
  ];
}

/** Every line of a review. `mine` are this wallet's keys, given for a payment that exists: who has signed it is said
 *  then. `asset` is that payment's, or the draft's. */
export function reviewRows(review: Review, mine?: readonly string[], asset?: GroupAsset | null): ReviewRow[] {
  const { issue, group } = review;
  return [
    ...(issue ? issueRows(review, issue, asset) : paymentRows(review)),
    { id: 'must-sign', name: 'Must sign', value: `${group.threshold} of ${group.pubkeys.length} members` },
    ...(mine ? [{ id: 'signed', name: 'Signed', value: signedWords(review, mine) }] : []),
  ];
}

/** For a change that locks, in the wallet's own words (LiveChangeAsset.tsx); null for every other. It is the warning
 *  of every review of one. */
export const lockWords = ({ issue }: Review) =>
  issue?.type === 'reissue' && !issue.reissuable ? `After this nobody can ever make more of ${assetName(issue.name)}, or change it.` : null;

/** The tick of one that makes or changes an asset: the coin destroyed, and for a lock the asset itself. */
function issueTick(review: Review, issue: ReadIssue, final: string): { agree: string; notice: string } {
  const burn = amountWords(review.burn!.sats);
  const lock = lockWords(review);
  // SEND_FINAL calls it a payment.
  const last = final === SEND_FINAL ? 'What is sent cannot be taken back.' : final;
  const said = (...words: (string | null)[]) => words.filter(Boolean).join(' ');
  return {
    agree: said(`I understand that ${burn} is destroyed for good and cannot be returned.`, lock, last),
    notice: said(`${issue.type === 'new' ? 'Making this asset' : 'This change'} destroys ${burn} for good. It cannot be undone.`, lock, last),
  };
}

/** The words of the tick, and the same where no tick is asked. `final` says what cannot be undone. With more than
 *  one "Pays" line they say how many, so that one below the fold is not missed. It is payments that are counted, not
 *  addresses: one address can be paid twice. */
export function tickWords(review: Review, final: string): { agree: string; notice: string } {
  if (review.issue) return issueTick(review, review.issue, final);
  const paid = paidBy(review).length;
  const many = `This makes ${paid} payments.`;
  return {
    agree: `${paid > 1 ? `${many} I have checked each one and its amount.` : 'I have checked what is paid and to whom.'} ${final}`,
    notice: paid > 1 ? `${many} ${final}` : final,
  };
}
