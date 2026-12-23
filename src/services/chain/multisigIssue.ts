// What a shared wallet's proposal makes or changes of an asset (multisig.ts). MONEY: a burn is paid for good, so
// the Issue read out of the bytes is written again by the wallet's own issueOutputs, and the outputs must be those,
// every byte, in the same order. Anything else is `unreadable`: a burn to another address or of another amount,
// an owner token or the asset to anyone but the shared wallet, a second asset, an owner token not sent back.

import { bytesToHex } from '@noble/hashes/utils';
import { ASSET_SATS, burnOf, issueChainFor, issueKindOf, issueOutputs, type Issue, type NewAssetIssue } from './assetIssue';
import { readAssetAfterLock } from './assetScript';
import type { ChainNetwork } from './chainParams';
import { p2shOutputScript } from './p2sh';
import type { TxOut } from './txBuilder';

/** An Issue as the bytes of a proposal say it. */
export type ReadIssue =
  | NewAssetIssue
  | {
      type: 'reissue';
      name: string;
      addSats: bigint;
      /** null: the asset's decimal places are left as they are, and how many that is only the chain says. */
      units: number | null;
      reissuable: boolean;
      ipfs?: Uint8Array;
    };

export interface IssueRead {
  issue: ReadIssue;
  /** Coin destroyed to do it, which is not the fee. */
  burn: { address: string; sats: bigint };
  /** What did not exist before, in the order of the outputs, which are the transaction's last. */
  made: { assetName: string; valueSats: bigint }[];
}

/** The byte a reissue writes for decimal places that stay as they are. */
const SAME_UNITS = 0xff;

const UNREADABLE = () => new Error('unreadable');

/** The kind of asset output `script` is, to a shared wallet or to an ordinary address. */
const kindOf = (script: Uint8Array) => readAssetAfterLock(script, script[0] === 0x76 ? 25 : 23)?.kind;

/** The asset output as issueOutputs writes it to a script address: the 23 bytes that pay it, OP_ASSET, the push,
 *  then marker and kind (4), the name and its length, and the rest. Read loosely: writing it again is the judge. */
function issueIn(script: Uint8Array): { issue: Issue; read: ReadIssue } {
  let at = 24;
  if (script[at] === 0x4c) at++;
  const blob = script.slice(at + 1, -1);
  const kind = String.fromCharCode(blob[3]);
  const name = String.fromCharCode(...blob.slice(5, 5 + blob[4]));
  const rest = blob.slice(5 + blob[4]);
  const amount = new DataView(rest.buffer).getBigUint64(0, true);
  const units = rest[8];
  const reissuable = rest[9] === 1;
  if (kind === 'q') {
    const ipfs = rest[10] ? rest.slice(11) : undefined;
    const issue: NewAssetIssue = { type: 'new', name, amountSats: amount, units, reissuable, ...(ipfs ? { ipfs } : {}) };
    return { issue, read: issue };
  }
  const ipfs = rest.length > 10 ? rest.slice(10) : undefined;
  const same = units === SAME_UNITS;
  // No reissue of this wallet writes 0: decimal places are only added, so 0 is always "as they are".
  if (units === 0) throw UNREADABLE();
  const read: ReadIssue = { type: 'reissue', name, addSats: amount, units: same ? null : units, reissuable, ...(ipfs ? { ipfs } : {}) };
  // What the asset is today is not in the bytes. These stand for it in writing them again: the most decimal places
  // it can have had, and no supply: the most there can be is then the node's to hold it to.
  return { issue: { ...read, units: same ? 8 : units, oldUnits: same ? 8 : units - 1, supplySats: 0n }, read };
}

/** An IPFS hash or a transaction id, the two texts the chain keeps for an asset (ipfsBytes writes both). */
const isText = (ipfs: Uint8Array) => (ipfs[0] === 0x12 || ipfs[0] === 0x54) && ipfs[1] === 0x20;

/**
 * What `outputs` make or change of an asset for the shared wallet whose script is `redeemScript` and address
 * `address`; null when no output makes or changes one, which is an ordinary payment. Throws `unreadable` for
 * outputs that are not exactly the ones issueOutputs writes.
 */
export function readIssue(
  outputs: readonly TxOut[],
  { script: redeemScript, address }: { script: Uint8Array; address: string },
  net: ChainNetwork,
): IssueRead | null {
  const makes = outputs.find((o) => ['issue', 'reissue'].includes(kindOf(o.scriptPubKey) ?? ''));
  if (!makes) return null;
  const chain = issueChainFor(net);
  if (!chain) throw UNREADABLE();
  const lock = bytesToHex(p2shOutputScript(redeemScript));
  const changeSats = bytesToHex(outputs[0].scriptPubKey) === lock ? outputs[0].valueSats : 0n;
  let found: ReturnType<typeof issueIn>;
  let written: TxOut[];
  try {
    found = issueIn(makes.scriptPubKey);
    written = issueOutputs(chain, found.issue, { to: address, changeAddress: address, changeSats });
  } catch {
    throw UNREADABLE();
  }
  const said = (list: readonly TxOut[]) => list.map((o) => `${o.valueSats}:${bytesToHex(o.scriptPubKey)}`).join();
  const { issue, read } = found;
  if (said(written) !== said(outputs) || (read.ipfs && !isText(read.ipfs))) throw UNREADABLE();

  const amount = issue.type === 'new' ? issue.amountSats : issue.addSats;
  const owner = issue.type === 'new' && issueKindOf(issue.name) !== 'unique' ? [{ assetName: `${issue.name}!`, valueSats: ASSET_SATS }] : [];
  return {
    issue: read,
    burn: burnOf(chain, issue),
    made: [...owner, { assetName: issue.name, valueSats: amount }],
  };
}
