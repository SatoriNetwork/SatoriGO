// What is made or changed of an asset, as the lines a person reads before coin is destroyed for it. The wallet's own
// reviews (LiveNewAsset.tsx, LiveChangeAsset.tsx) write them of their plan, a shared wallet's (group/paymentWords.ts)
// of the payment's bytes.

import { formatAmount } from '../../services/chain/amounts';
import { issueKindOf } from '../../services/chain/assetIssue';
import type { AssetOnChain } from '../../services/chain/assetIssuePlan';
import type { ReadIssue } from '../../services/chain/multisigIssue';
import { displaySymbol, MAX_DISPLAY_ASSET_NAME_LENGTH } from '../../services/displaySymbol';
import type { ReviewRow } from './channelParts';

export const count = (sats: bigint) => formatAmount(sats, 8, { grouping: true });

/** The asset's whole name: cut short, two assets could read the same. */
export const assetName = (name: string) => displaySymbol(name, MAX_DISPLAY_ASSET_NAME_LENGTH);

/** Whether more of it can be made. */
export const changeableWords = (reissuable: boolean) => (reissuable ? 'Yes: more can be made' : 'No: fixed for good');

/** The warning of a change that locks. */
export const lockSentence = (name: string) => `After this nobody can ever make more of ${assetName(name)}, or change it.`;

type Today = Pick<AssetOnChain, 'units' | 'supplySats'> | null | undefined;

/** What the owner token of a new asset is for: its holder alone changes the asset and makes assets under it
 *  (assetIssue.ts). One fixed for good can still have assets made under it. */
function ownerWords({ name, reissuable }: Extract<ReadIssue, { type: 'new' }>): string {
  const can = reissuable ? `change ${assetName(name)} and make assets under it` : `make assets under ${assetName(name)}`;
  return `${assetName(`${name}!`)} comes with it. Keep it: whoever holds it can ${can}.`;
}

function newRows(issue: Extract<ReadIssue, { type: 'new' }>): ReviewRow[] {
  // Of a unique one nothing is chosen but its name and its text, and no owner token comes with it.
  const unique = issueKindOf(issue.name) === 'unique';
  return [
    { id: 'makes', name: 'Makes', value: assetName(issue.name) },
    { id: 'how-many', name: 'How many', value: unique ? 'Exactly one, for good' : count(issue.amountSats) },
    ...(unique
      ? []
      : [
          { id: 'units', name: 'Decimal places', value: issue.units ? `${issue.units}` : 'None: whole ones only' },
          { id: 'changeable', name: 'Can be changed later', value: changeableWords(issue.reissuable) },
          { id: 'owner', name: 'Owner token', value: ownerWords(issue) },
        ]),
  ];
}

function changeRows(issue: Extract<ReadIssue, { type: 'reissue' }>, today: Today): ReviewRow[] {
  // null in a shared wallet's bytes: left as they are, and how many that is only the chain says.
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

/** From its name to where what is made arrives. What leaves and comes back, and who signs, is the caller's to add. */
export function assetRows({ issue, today, ipfs, burnSats, feeSats, arrivesIn }: {
  issue: ReadIssue;
  /** How an asset that is changed is today; nothing where that is not known. */
  today?: Today;
  /** Its IPFS text, '' for none. */
  ipfs: string;
  burnSats: bigint;
  feeSats: bigint;
  /** The wallet that gets what is made. */
  arrivesIn: string;
}): ReviewRow[] {
  return [
    ...(issue.type === 'new' ? newRows(issue) : changeRows(issue, today)),
    ...(ipfs ? [{ id: 'ipfs', name: issue.type === 'new' ? 'IPFS' : 'New IPFS', value: ipfs, code: true }] : []),
    { id: 'burn', name: 'Destroyed for good', value: `${count(burnSats)} EVR` },
    { id: 'fee', name: 'Network fee', value: `${count(feeSats)} EVR` },
    ...(issue.type === 'new' || issue.addSats > 0n ? [{ id: 'arrives', name: 'Arrives in', value: arrivesIn }] : []),
  ];
}
