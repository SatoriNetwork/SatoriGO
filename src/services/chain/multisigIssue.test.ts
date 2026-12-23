// A shared wallet makes an asset, or changes one it made (multisig.ts proposeIssue, multisigIssue.ts): what a
// member is shown before signing is what the bytes do, or nothing can be signed. Every hand-made payment below
// adds up, so that only the rule it breaks refuses it. The keys are made for this test.

import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import * as secp256k1 from '@noble/secp256k1';
import {
  ASSET_SATS,
  EVRMORE_ISSUE,
  EVRMORE_TESTNET_ISSUE,
  ipfsBytes,
  issueOutputs,
  ownerTokenSpent,
  type Issue,
} from './assetIssue';
import { EVRMORE_MAINNET, EVRMORE_TESTNET } from './chainParams';
import { hash160, pubkeyToP2pkhAddress } from './keys';
import {
  finalTransaction,
  makeGroup,
  proposeIssue,
  proposeSpend,
  reviewProposal,
  signProposal,
  type Group,
  type IssueRequest,
  type ProposalRecord,
} from './multisig';
import { p2shAssetScript, p2shOutputScript, readP2shOutput, txFromHex, type P2shUtxo } from './p2sh';
import { serializeSignedTx, unsignedTx, type Tx, type TxOut } from './txBuilder';

const EVR = 100_000_000n;
const NOW = new Date('2026-01-02T03:04:05.000Z');
const NET = EVRMORE_TESTNET;
const BURN = EVRMORE_TESTNET_ISSUE.burn;
const key = (i: number) => sha256(utf8ToBytes(`shared wallet asset test key ${i}`));
const pub = (i: number) => bytesToHex(secp256k1.getPublicKey(key(i), true));
const trio = makeGroup(2, [pub(0), pub(1), pub(2)], NET);
/** The private key of each of the trio, in the order the script names them. */
const trioKeys = trio.pubkeys.map((p) => [0, 1, 2].map(key).find((k) => bytesToHex(secp256k1.getPublicKey(k, true)) === p)!);
const memberLock = concatBytes(Uint8Array.of(0x76, 0xa9, 0x14), hash160(hexToBytes(pub(0))), Uint8Array.of(0x88, 0xac));
const memberAddress = pubkeyToP2pkhAddress(hexToBytes(pub(0)), NET);
const IPFS = ipfsBytes('QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG')!;

/** A made-up transaction that pays `group`, and what is then on its address. */
let made = 0;
function fund(group: Group, holdings: [bigint, string?][], net = NET) {
  const outputs: TxOut[] = holdings.map(([value, asset]) => ({
    valueSats: asset ? 0n : value,
    scriptPubKey: asset ? p2shAssetScript(group.script, asset, value, net) : p2shOutputScript(group.script),
  }));
  const from = { txid: bytesToHex(sha256(utf8ToBytes(`asset funding ${made++}`))), vout: 0 };
  const { rawHex, txid } = serializeSignedTx(unsignedTx([from], outputs));
  const coins: P2shUtxo[] = holdings.map(([value, assetName], vout) => ({ txid, vout, valueSats: value, ...(assetName ? { assetName } : {}) }));
  return { coins, previous: new Map([[txid, rawHex]]) };
}

/** What a shared wallet that has made ABC holds. */
const held = () => fund(trio, [[3n * EVR], [700n * EVR], [ASSET_SATS, 'ABC!'], [9n * ASSET_SATS, 'ABC']]);

const request = (issue: Issue, coins: readonly P2shUtxo[], over: Partial<IssueRequest> = {}): IssueRequest => ({
  group: trio,
  coins,
  issue,
  satPerByte: 1100n,
  proposerPubkey: trio.pubkeys[0],
  createdAt: NOW,
  net: NET,
  ...over,
});

const newAsset = (name: string, over: Partial<Extract<Issue, { type: 'new' }>> = {}): Issue => ({
  type: 'new',
  name,
  amountSats: 1000n * ASSET_SATS,
  units: 2,
  reissuable: true,
  ...over,
});
const moreOf = (over: Partial<Extract<Issue, { type: 'reissue' }>> = {}): Issue => ({
  type: 'reissue',
  name: 'ABC',
  addSats: 1000n * ASSET_SATS,
  units: 2,
  oldUnits: 2,
  supplySats: 1000n * ASSET_SATS,
  reissuable: true,
  ...over,
});
const unique = newAsset('ABC#tag-Ab', { amountSats: ASSET_SATS, units: 0, reissuable: false });

const review = (record: ProposalRecord, previous: Map<string, string>, group = trio, net = NET) => reviewProposal(group, record, previous, net);

/** The proposal with its transaction changed, under the id of the bytes it now has. */
function handMade(record: ProposalRecord, change: (tx: Tx) => Partial<Tx>): ProposalRecord {
  const tx = txFromHex(record.partialTxHex);
  const next = { ...tx, ...change(tx) };
  const partialTxHex = serializeSignedTx(next).rawHex;
  return {
    ...record,
    partialTxHex,
    id: bytesToHex(sha256(sha256(hexToBytes(partialTxHex)))),
    signatures: next.inputs.map(() => ({})),
  };
}
const outputs = (change: (o: TxOut[]) => TxOut[]) => (tx: Tx) => ({ outputs: change(tx.outputs.map((o) => ({ ...o }))) });
/** Output `i`, the same but for what it pays: a member's own address. */
const toMember = (i: number) =>
  outputs((o) => {
    o[i].scriptPubKey = concatBytes(memberLock, o[i].scriptPubKey.slice(23));
    return o;
  });
/** Output `i` with one byte of its script, counted from the end, set. */
const lastByte = (i: number, fromEnd: number, value: number) =>
  outputs((o) => {
    const script = o[i].scriptPubKey.slice();
    script[script.length - fromEnd] = value;
    o[i].scriptPubKey = script;
    return o;
  });

describe('a shared wallet makes an asset', () => {
  const kinds: [string, Issue, string | null, bigint, string][] = [
    ['a new asset', newAsset('NEW', { ipfs: IPFS }), null, 500n * EVR, BURN.root.address],
    // Over 75 bytes of asset data, so its length is pushed the longer way.
    ['one with a long name and a text', newAsset(`ABC/${'L'.repeat(26)}`, { ipfs: IPFS }), 'ABC!', 100n * EVR, BURN.sub.address],
    ['one under it', newAsset('ABC/SUB', { amountSats: 5n * ASSET_SATS, units: 0, reissuable: false }), 'ABC!', 100n * EVR, BURN.sub.address],
    ['a unique one, with small letters after the #', unique, 'ABC!', 5n * EVR, BURN.unique.address],
    ['more of one', moreOf(), 'ABC!', 100n * EVR, BURN.reissue.address],
    ['one locked, with nothing more made', moreOf({ addSats: 0n, reissuable: false }), 'ABC!', 100n * EVR, BURN.reissue.address],
    ['one given more decimals and a new text', moreOf({ addSats: 150_000_000n, units: 4, ipfs: IPFS }), 'ABC!', 100n * EVR, BURN.reissue.address],
  ];

  it.each(kinds)('%s: proposed, reviewed and signed by two of three', (_, issue, owner, burnSats, burnAddress) => {
    const { coins, previous } = held();
    const record = proposeIssue(request(issue, coins));
    const reviewed = review(record, previous);

    // The owner token first, then the shared wallet's own plain coins.
    expect(reviewed.inputs.map((c) => c.assetName)).toEqual(
      owner ? [owner, ...new Array(reviewed.inputs.length - 1).fill(undefined)] : reviewed.inputs.map(() => undefined),
    );
    expect(ownerTokenSpent(issue)).toBe(owner);
    // The burn is what the chain asks and is not the fee.
    const coinIn = reviewed.inputs.filter((c) => !c.assetName).reduce((t, c) => t + c.valueSats, 0n);
    expect(reviewed.burn).toEqual({ address: burnAddress, sats: burnSats });
    expect(reviewed.feeSats).toBeGreaterThan(0n);
    expect(reviewed.feeSats).toBeLessThan(EVR / 10n);
    const changeSats = coinIn - burnSats - reviewed.feeSats;
    // The very outputs the wallet's own engine writes, what is made and the change staying here.
    expect(txFromHex(record.partialTxHex).outputs).toEqual(
      issueOutputs(EVRMORE_TESTNET_ISSUE, issue, { to: trio.address, changeAddress: trio.address, changeSats }),
    );
    expect(reviewed.issue).toEqual(
      issue.type === 'new'
        ? issue
        : {
            type: 'reissue',
            name: issue.name,
            addSats: issue.addSats,
            units: issue.units === issue.oldUnits ? null : issue.units,
            reissuable: issue.reissuable,
            ...(issue.ipfs ? { ipfs: issue.ipfs } : {}),
          },
    );

    const signed = signProposal(signProposal(reviewed, record, trioKeys[0]), record, trioKeys[2]);
    expect(signed.enough).toBe(true);
    const { rawHex, txid } = finalTransaction(signed);
    // The coins the shared wallet then reads name what was made and hold the owner token again.
    const last = signed.outputs.length - 1;
    expect(readP2shOutput(rawHex, txid, last, trio.script, NET)).toMatchObject({
      assetName: issue.name,
      valueSats: issue.type === 'new' ? issue.amountSats : issue.addSats,
    });
    if (owner) expect(readP2shOutput(rawHex, txid, 2, trio.script, NET)).toMatchObject({ assetName: owner, valueSats: ASSET_SATS });
  });

  it('shows every output: the change, the burn, the owner token back and what is made', () => {
    const { coins, previous } = held();
    const reviewed = review(proposeIssue(request(newAsset('ABC/SUB'), coins)), previous);
    const change = reviewed.outputs[0].valueSats;
    expect(reviewed.outputs).toEqual([
      { address: trio.address, valueSats: change, change: true },
      { address: BURN.sub.address, valueSats: 100n * EVR, change: false },
      { address: trio.address, valueSats: ASSET_SATS, assetName: 'ABC!', change: true },
      { address: trio.address, valueSats: ASSET_SATS, assetName: 'ABC/SUB!', change: true },
      { address: trio.address, valueSats: 1000n * ASSET_SATS, assetName: 'ABC/SUB', change: true },
    ]);
    expect(change + 100n * EVR + reviewed.feeSats).toBe(700n * EVR);
  });

  it('a new main asset needs no owner token, and a payment still says nothing is made', () => {
    const { coins, previous } = fund(trio, [[600n * EVR]]);
    expect(review(proposeIssue(request(newAsset('NEW'), coins)), previous).issue?.name).toBe('NEW');
    const paid = proposeSpend({
      group: trio, coins, to: memberAddress, amount: EVR, satPerByte: 1100n, proposerPubkey: trio.pubkeys[0], createdAt: NOW, net: NET,
    });
    expect(Object.keys(review(paid, previous))).not.toContain('issue');
    expect(Object.keys(review(paid, previous))).not.toContain('burn');
  });

  it("burns to the main network's address on the main network", () => {
    const group = makeGroup(2, [pub(0), pub(1), pub(2)], EVRMORE_MAINNET);
    const { coins, previous } = fund(group, [[600n * EVR]], EVRMORE_MAINNET);
    const record = proposeIssue(request(newAsset('NEW'), coins, { group, net: EVRMORE_MAINNET }));
    expect(review(record, previous, group, EVRMORE_MAINNET).burn).toEqual({ address: EVRMORE_ISSUE.burn.root.address, sats: 500n * EVR });
  });

  it('leaves change too small to keep to the fee', () => {
    const enough = fund(trio, [[600n * EVR]]);
    const fee = review(proposeIssue(request(newAsset('NEW'), enough.coins)), enough.previous).feeSats;
    const { coins, previous } = fund(trio, [[500n * EVR + fee + 100n]]);
    const reviewed = review(proposeIssue(request(newAsset('NEW'), coins)), previous);
    expect(reviewed.feeSats).toBe(fee + 100n);
    expect(reviewed.outputs[0]).toEqual({ address: BURN.root.address, valueSats: 500n * EVR, change: false });
  });

  it('takes a second coin for the fee where one is just the burn', () => {
    const { coins, previous } = fund(trio, [[500n * EVR], [EVR]]);
    const reviewed = review(proposeIssue(request(newAsset('NEW'), coins)), previous);
    expect(reviewed.inputs.map((c) => c.valueSats)).toEqual([500n * EVR, EVR]);
    expect(reviewed.outputs[0].valueSats + reviewed.feeSats).toBe(EVR);
  });

  it("pays a fee by a payment's rules, whatever rate is asked", () => {
    const { coins, previous } = held();
    for (const satPerByte of [1n, 1_000_000_000n]) {
      const record = proposeIssue(request(newAsset('NEW'), coins, { satPerByte }));
      const signed = signProposal(signProposal(review(record, previous), record, trioKeys[0]), record, trioKeys[1]);
      const bytes = BigInt(finalTransaction(signed).rawHex.length / 2);
      // At least what the network takes, and never more than half the most a rate may be.
      expect(signed.feeSats).toBeGreaterThanOrEqual(bytes * 1000n);
      expect(signed.feeSats).toBeLessThanOrEqual(bytes * 6000n);
    }
  });

  it('builds nothing without the coin for the burn and the fee', () => {
    for (const holdings of [[], [[499n * EVR]], [[500n * EVR]]] as [bigint][][]) {
      const { coins } = fund(trio, holdings.length ? holdings : [[1000n, 'OTHER']]);
      expect(() => proposeIssue(request(newAsset('NEW'), coins))).toThrow('insufficient-evr-for-burn');
    }
  });

  it('builds nothing without the owner token it needs', () => {
    const { coins } = fund(trio, [[700n * EVR], [ASSET_SATS, 'XYZ!'], [ASSET_SATS, 'ABC']]);
    for (const issue of [newAsset('ABC/SUB'), unique, moreOf()]) {
      expect(() => proposeIssue(request(issue, coins))).toThrow('no-owner-token');
    }
  });

  it('builds nothing the chain would refuse, and says why', () => {
    const { coins } = held();
    expect(() => proposeIssue(request(newAsset('new'), coins))).toThrow('capital letters');
    expect(() => proposeIssue(request(moreOf({ units: 1 }), coins))).toThrow('can only be added');
    // Said before anything is looked for: this one needs ABC! and coin, and there is neither.
    expect(() => proposeIssue(request(newAsset('ABC/sub'), []))).toThrow('capital letters');
  });
});

describe('what is not exactly that cannot be signed', () => {
  // ABC/SUB has every kind of output: 0 change, 1 burn, 2 ABC! back, 3 ABC/SUB!, 4 ABC/SUB.
  const sub = () => {
    const { coins, previous } = held();
    return { record: proposeIssue(request(newAsset('ABC/SUB', { ipfs: IPFS }), coins)), previous };
  };
  const refused = (record: ProposalRecord, previous: Map<string, string>, why = 'unreadable') =>
    expect(() => review(record, previous)).toThrow(why);

  it.each<[string, (tx: Tx) => Partial<Tx>]>([
    ['a burn one sat less', outputs((o) => ((o[1].valueSats -= 1n), (o[0].valueSats += 1n), o))],
    ['a burn one sat more', outputs((o) => ((o[1].valueSats += 1n), (o[0].valueSats -= 1n), o))],
    ['a burn to another address', outputs((o) => ((o[1].scriptPubKey = memberLock), o))],
    ["a burn to another kind's burn address", outputs((o) => ((o[1].scriptPubKey = issueOutputs(EVRMORE_TESTNET_ISSUE, newAsset('NEW'), { to: trio.address, changeAddress: trio.address, changeSats: 0n })[0].scriptPubKey), o))],
    ['the change to a member', toMember(0)],
    ['the owner token sent back to a member', toMember(2)],
    ['the new owner token to a member', toMember(3)],
    ['the new asset to a member', toMember(4)],
    ['two assets made at once', outputs((o) => [...o, o[4]])],
    ['a second asset in place of the new owner token', outputs((o) => ((o[3] = o[4]), o))],
    ['the owner token not sent back', outputs((o) => o.filter((_, i) => i !== 2))],
    ['no owner token made', outputs((o) => o.filter((_, i) => i !== 3))],
    ['no burn at all', outputs((o) => ((o[0].valueSats += o[1].valueSats), o.filter((_, i) => i !== 1)))],
    ['an output more', outputs((o) => ((o[0].valueSats -= EVR), [...o, { valueSats: EVR, scriptPubKey: memberLock }]))],
    ['the change and the burn in another order', outputs((o) => [o[1], o[0], o[2], o[3], o[4]])],
    ['the new owner token and the asset in another order', outputs((o) => [o[0], o[1], o[2], o[4], o[3]])],
    ['the asset before the burn', outputs((o) => [o[0], o[4], o[1], o[2], o[3]])],
    ['bytes after the new asset', outputs((o) => ((o[4].scriptPubKey = concatBytes(o[4].scriptPubKey, Uint8Array.of(0))), o))],
    // The end of the script: ... units, reissuable, has a text, the 34 bytes of it, OP_DROP.
    ['a reissuable byte that is neither yes nor no', lastByte(4, 37, 2)],
    ['a text that is neither an IPFS hash nor a transaction id', lastByte(4, 35, 0x13)],
    ['more decimals than there are', lastByte(4, 38, 9)],
  ])('%s', (_, change) => {
    const { record, previous } = sub();
    refused(handMade(record, change), previous);
  });

  it.each<[string, number, number]>([
    // The end of the script: ... units, reissuable, OP_DROP.
    ['no decimals written out, which no reissue of this wallet writes', 3, 0],
    ['more decimals than there are', 3, 9],
    ['a reissuable byte that is neither yes nor no', 2, 2],
  ])('a reissue with %s', (_, fromEnd, value) => {
    const { coins, previous } = held();
    const record = proposeIssue(request(moreOf(), coins));
    refused(handMade(record, lastByte(3, fromEnd, value)), previous);
  });

  it('a name the chain would not take, though the outputs are written right', () => {
    const { coins, previous } = held();
    const record = proposeIssue(request(newAsset('NEW'), coins));
    // NEW to NEw, in the asset and in its owner token.
    const lower = outputs((o) =>
      o.map((out) => {
        const hex = bytesToHex(out.scriptPubKey).replace('4e4557', '4e4577');
        return { ...out, scriptPubKey: hexToBytes(hex) };
      }),
    );
    refused(handMade(record, lower), previous);
  });

  it('an owner token or a new asset on its own, with nothing made beside it', () => {
    const { record, previous } = sub();
    refused(handMade(record, outputs((o) => [o[0], o[1], o[2], o[3]])), previous);
  });

  it("an asset of the shared wallet's spent beside it and not sent back", () => {
    const { coins, previous } = held();
    const record = proposeIssue(request(newAsset('NEW'), coins));
    for (const spent of [coins[2], coins[3]]) {
      const taken = handMade(record, (tx) => ({
        inputs: [...tx.inputs, { ...tx.inputs[0], txid: spent.txid, vout: spent.vout }],
      }));
      refused(taken, previous, 'unbalanced');
    }
  });

  it('an owner token sent out that was never spent', () => {
    const { record, previous } = sub();
    // Without the first input, the owner token: ABC! would come from nowhere.
    refused(handMade(record, (tx) => ({ inputs: tx.inputs.slice(1) })), previous, 'unbalanced');
  });

  it('a fee no asset needs, though the burn is right', () => {
    const { record, previous } = sub();
    refused(handMade(record, outputs((o) => ((o[0].valueSats -= EVR / 2n), o))), previous, 'fee-too-high');
  });
});
