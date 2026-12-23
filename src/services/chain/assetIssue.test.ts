import { describe, it, expect } from 'vitest';
import * as secp256k1 from '@noble/secp256k1';
import {
  EVRMORE_ISSUE,
  EVRMORE_TESTNET_ISSUE,
  RAVENCOIN_ISSUE,
  ASSET_SATS,
  MAX_ASSET_SATS,
  issueChainFor,
  assetNameProblem,
  amountProblem,
  ipfsBytes,
  ownerTokenSpent,
  issueBurnSats,
  issueOutputs,
  issueTxBytes,
  buildAndSignIssue,
  type NewAssetIssue,
  type ReissueIssue,
} from './assetIssue';
import { buildTransferAssetScriptFromHash160, decodeAssetScript, bytesToHex, hexToBytes } from './assetScript';
import { EVRMORE_MAINNET, EVRMORE_TESTNET, RAVENCOIN_MAINNET, BITCOIN_MAINNET } from './chainParams';
import { hash160, p2pkhScript, pubkeyToAddress, addressToHash160 } from './keys';
import { base58check } from '@scure/base';
import { sha256 } from '@noble/hashes/sha256';

// The scripts below came out of Magic's own Dart code
// (wallet_utils lib/src/assets.dart) run on the same inputs.
const H = hexToBytes('00112233445566778899aabbccddeeff00112233');
const address = (version: number) => base58check(sha256).encode(new Uint8Array([version, ...H]));
const EVR = address(33);
const EVR_P2SH = address(92);
const RVN = address(60);
const RVN_P2SH = address(122);

const QM = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
const TXID = 'aa'.repeat(31) + '01';
const LONG = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ.123';

const fresh = (over: Partial<NewAssetIssue> = {}): NewAssetIssue => ({
  type: 'new',
  name: 'MYASSET',
  amountSats: 100_000_000_000n,
  units: 2,
  reissuable: true,
  ...over,
});
const again = (over: Partial<ReissueIssue> = {}): ReissueIssue => ({
  type: 'reissue',
  name: 'MYASSET',
  addSats: 500_000_000n,
  units: 2,
  oldUnits: 2,
  supplySats: 100_000_000_000n,
  reissuable: true,
  ...over,
});

const scripts = (outputs: { scriptPubKey: Uint8Array }[]) => outputs.map((o) => bytesToHex(o.scriptPubKey));
const out = (issue: NewAssetIssue | ReissueIssue, chain = EVRMORE_ISSUE, to = EVR) =>
  issueOutputs(chain, issue, { to, changeAddress: to, changeSats: 0n });
const last = (issue: NewAssetIssue | ReissueIssue, chain = EVRMORE_ISSUE, to = EVR) => scripts(out(issue, chain, to)).at(-1);

describe("the scripts are Magic's, byte for byte", () => {
  it('new asset, its owner token, and the order the node asks for', () => {
    const [burn, owner, asset, ...rest] = out(fresh());
    expect(rest).toEqual([]);
    expect(burn.valueSats).toBe(500n * ASSET_SATS);
    expect(bytesToHex(burn.scriptPubKey)).toBe(
      bytesToHex(p2pkhScript(addressToHash160('EXissueAssetXXXXXXXXXXXXXXXXYiYRBD').hash)),
    );
    expect(owner.valueSats).toBe(0n);
    expect(bytesToHex(owner.scriptPubKey)).toBe('76a91400112233445566778899aabbccddeeff0011223388acc00d6576726f084d5941535345542175');
    expect(asset.valueSats).toBe(0n);
    expect(bytesToHex(asset.scriptPubKey)).toBe(
      '76a91400112233445566778899aabbccddeeff0011223388acc01765767271074d59415353455400e876481700000002010075',
    );
  });

  it('with IPFS text, and a name long enough for a two-byte push with a transaction id', () => {
    expect(last(fresh({ units: 0, reissuable: false, ipfs: ipfsBytes(QM)! }))).toBe(
      '76a91400112233445566778899aabbccddeeff0011223388acc03965767271074d59415353455400e876481700000000000112209d6c2be50f706953479ab9df2ce3edca90b68053c00b3004b7f0accbe1e8eedf75',
    );
    expect(last(fresh({ name: LONG, amountSats: MAX_ASSET_SATS, units: 8, ipfs: ipfsBytes(TXID)! }))).toBe(
      '76a91400112233445566778899aabbccddeeff0011223388acc04c50657672711e4142434445464748494a4b4c4d4e4f505152535455565758595a2e313233000052acdfb2241d0801015420aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa0175',
    );
  });

  it('a sub asset spends and returns its parent owner token before its own', () => {
    const list = scripts(out(fresh({ name: 'MYASSET/CHILD', amountSats: 500_000_000n, units: 0 })));
    expect(list).toHaveLength(4);
    expect(list[1]).toBe('76a91400112233445566778899aabbccddeeff0011223388acc01565767274084d5941535345542100e1f5050000000075');
    expect(decodeAssetScript(list[2])?.transfer).toMatchObject({ kind: 'owner', name: 'MYASSET/CHILD!' });
    expect(list[3]).toBe(
      '76a91400112233445566778899aabbccddeeff0011223388acc01d657672710d4d5941535345542f4348494c440065cd1d0000000000010075',
    );
  });

  it('a unique asset has no owner token of its own', () => {
    const issue = fresh({ name: 'MYASSET#Tag-1', amountSats: ASSET_SATS, units: 0, reissuable: false });
    const list = out(issue);
    expect(list).toHaveLength(3);
    expect(list[0].valueSats).toBe(5n * ASSET_SATS);
    expect(decodeAssetScript(list[1].scriptPubKey)?.transfer).toMatchObject({ kind: 'transfer', name: 'MYASSET!' });
    expect(bytesToHex(list[2].scriptPubKey)).toBe(
      '76a91400112233445566778899aabbccddeeff0011223388acc01d657672710d4d594153534554235461672d3100e1f5050000000000000075',
    );
  });

  it('reissue: the owner token goes back and the reissue is last', () => {
    const list = out(again());
    expect(list).toHaveLength(3);
    expect(list[0].valueSats).toBe(100n * ASSET_SATS);
    expect(bytesToHex(list[1].scriptPubKey)).toBe(
      '76a91400112233445566778899aabbccddeeff0011223388acc01565767274084d5941535345542100e1f5050000000075',
    );
    expect(bytesToHex(list[2].scriptPubKey)).toBe(
      '76a91400112233445566778899aabbccddeeff0011223388acc01665767272074d5941535345540065cd1d00000000ff0175',
    );
    expect(last(again({ addSats: 0n, units: 4, reissuable: false, ipfs: ipfsBytes(QM)! }))).toBe(
      '76a91400112233445566778899aabbccddeeff0011223388acc03865767272074d5941535345540000000000000000040012209d6c2be50f706953479ab9df2ce3edca90b68053c00b3004b7f0accbe1e8eedf75',
    );
  });

  it('Ravencoin: its own marker and burn addresses', () => {
    expect(last(fresh(), RAVENCOIN_ISSUE, RVN)).toBe(
      '76a91400112233445566778899aabbccddeeff0011223388acc01772766e71074d59415353455400e876481700000002010075',
    );
    expect(scripts(out(fresh(), RAVENCOIN_ISSUE, RVN))[1]).toBe(
      '76a91400112233445566778899aabbccddeeff0011223388acc00d72766e6f084d5941535345542175',
    );
    expect(last(again(), RAVENCOIN_ISSUE, RVN)).toBe(
      '76a91400112233445566778899aabbccddeeff0011223388acc01672766e72074d5941535345540065cd1d00000000ff0175',
    );
    expect(bytesToHex(out(fresh(), RAVENCOIN_ISSUE, RVN)[0].scriptPubKey)).toBe(
      bytesToHex(p2pkhScript(addressToHash160('RXissueAssetXXXXXXXXXXXXXXXXXhhZGt').hash)),
    );
  });

  it('Evrmore holds assets at a script address; Ravencoin does not, but takes the coin change there', () => {
    expect(last(fresh(), EVRMORE_ISSUE, EVR_P2SH)).toBe(
      'a91400112233445566778899aabbccddeeff0011223387c01765767271074d59415353455400e876481700000002010075',
    );
    expect(() => out(fresh(), RAVENCOIN_ISSUE, RVN_P2SH)).toThrow(/cannot hold assets/i);
    const [change] = issueOutputs(RAVENCOIN_ISSUE, fresh(), { to: RVN, changeAddress: RVN, changeSats: 1000n });
    expect(change.valueSats).toBe(1000n);
  });

  it('refuses an address of another chain', () => {
    expect(() => out(fresh(), EVRMORE_ISSUE, RVN)).toThrow(/address/i);
  });

  it('puts the coin change first, as Magic does', () => {
    const list = issueOutputs(EVRMORE_ISSUE, fresh(), { to: EVR, changeAddress: EVR, changeSats: 12_345n });
    expect(list).toHaveLength(4);
    expect(list[0].valueSats).toBe(12_345n);
    expect(bytesToHex(list[0].scriptPubKey)).toBe(bytesToHex(p2pkhScript(H)));
  });
});

describe('which chains can do this', () => {
  it('Evrmore and Ravencoin only, not every chain that shares their marker', () => {
    expect(issueChainFor(EVRMORE_MAINNET)).toBe(EVRMORE_ISSUE);
    expect(issueChainFor(EVRMORE_TESTNET)).toBe(EVRMORE_TESTNET_ISSUE);
    expect(issueChainFor(RAVENCOIN_MAINNET)).toBe(RAVENCOIN_ISSUE);
    expect(issueChainFor(BITCOIN_MAINNET)).toBeNull();
    expect(issueChainFor({ ...RAVENCOIN_MAINNET, chainId: 'neoxa-mainnet' })).toBeNull();
  });

  it("burns what each chain's source asks", () => {
    for (const chain of [EVRMORE_ISSUE, RAVENCOIN_ISSUE]) {
      expect(issueBurnSats(chain, fresh())).toBe(500n * ASSET_SATS);
      expect(issueBurnSats(chain, fresh({ name: 'MYASSET/A' }))).toBe(100n * ASSET_SATS);
      expect(issueBurnSats(chain, fresh({ name: 'MYASSET#A' }))).toBe(5n * ASSET_SATS);
      expect(issueBurnSats(chain, again())).toBe(100n * ASSET_SATS);
    }
  });

  it('burns to the address the chain names for each kind, as its source spells them', () => {
    // src/chainparams.cpp: the node refuses the transaction if the coin goes anywhere else.
    const spelled = [
      [EVRMORE_ISSUE, ['EXissueAssetXXXXXXXXXXXXXXXXYiYRBD', 'EXissueSubAssetXXXXXXXXXXXXXWW1ASo',
        'EXissueUniqueAssetXXXXXXXXXXTZjZJ5', 'EXReissueAssetXXXXXXXXXXXXXXY1ANQH']],
      [EVRMORE_TESTNET_ISSUE, ['n1issueAssetXXXXXXXXXXXXXXXXWdnemQ', 'n1issueSubAssetXXXXXXXXXXXXXbNiH6v',
        'n1issueUniqueAssetXXXXXXXXXXS4695i', 'n1ReissueAssetXXXXXXXXXXXXXXWG9NLd']],
      [RAVENCOIN_ISSUE, ['RXissueAssetXXXXXXXXXXXXXXXXXhhZGt', 'RXissueSubAssetXXXXXXXXXXXXXWcwhwL',
        'RXissueUniqueAssetXXXXXXXXXXWEAe58', 'RXReissueAssetXXXXXXXXXXXXXXVEFAWu']],
    ] as const;
    const issues = [fresh(), fresh({ name: 'MYASSET/A' }), fresh({ name: 'MYASSET#A', amountSats: ASSET_SATS, units: 0, reissuable: false }), again()];
    for (const [chain, addresses] of spelled) {
      const to = address(chain.pubKeyHash);
      issues.forEach((issue, i) => {
        const [burn] = issueOutputs(chain, issue, { to, changeAddress: to, changeSats: 0n });
        expect(burn.valueSats, issue.name).toBe(issueBurnSats(chain, issue));
        expect(bytesToHex(burn.scriptPubKey), `${addresses[i]}`).toBe(
          bytesToHex(p2pkhScript(addressToHash160(addresses[i]).hash)),
        );
      });
    }
  });

  it('says which owner token is spent', () => {
    expect(ownerTokenSpent(fresh())).toBeNull();
    expect(ownerTokenSpent(fresh({ name: 'A.B/C/D' }))).toBe('A.B/C!');
    expect(ownerTokenSpent(fresh({ name: 'ABC/D#e' }))).toBe('ABC/D!');
    expect(ownerTokenSpent(again({ name: 'ABC/D' }))).toBe('ABC/D!');
  });
});

describe("names, as the node's assets.cpp takes them", () => {
  const ok = (name: string, chain = EVRMORE_ISSUE) => expect(assetNameProblem(name, chain), name).toBeNull();
  const bad = (name: string, why: RegExp, chain = EVRMORE_ISSUE) => expect(assetNameProblem(name, chain), name).toMatch(why);

  it('a main name: 3 to 30 of A-Z 0-9 . _', () => {
    ok('ABC');
    ok('A.B_C9');
    ok('A'.repeat(30));
    bad('', /enter a name/i);
    bad('AB', /3 to 30/);
    bad('A'.repeat(31), /3 to 30/);
    bad('abc', /capital/i);
    bad('AB C', /capital/i);
    bad('AB-C', /capital/i);
    bad('.ABC', /start or end/i);
    bad('ABC_', /start or end/i);
    bad('AB._C', /next to each other/i);
    expect(assetNameProblem('', EVRMORE_ISSUE)).toBe('Enter a name.');
  });

  it('reserved names, more of them on Evrmore', () => {
    for (const name of ['EVR', 'EVRMORE', 'EVERMORECOINS', 'RVN', 'RAVENS']) bad(name, /reserved/i);
    bad('RVN', /reserved/i, RAVENCOIN_ISSUE);
    ok('EVR', RAVENCOIN_ISSUE);
    ok('RAVENS', RAVENCOIN_ISSUE);
    bad('EVR/ABC', /reserved/i);
  });

  it('a sub name: the parent, then at least one more, 30 in all', () => {
    ok('ABC/D');
    ok('ABC/D/E.F');
    ok('ABC/' + 'D'.repeat(26));
    bad('ABC/' + 'D'.repeat(27), /30 characters/);
    expect(assetNameProblem('ABC/', EVRMORE_ISSUE)).toBe('Add a name after the /.');
    bad('ABC/d', /capital/i);
    bad('ABC/.D', /start or end/i);
  });

  it('a unique name: the parent, then a tag, 31 in all', () => {
    ok('ABC#a');
    ok('ABC/D#Tag-1@$%&*()[]{}_.?:');
    ok('ABC#' + 't'.repeat(27));
    bad('ABC#' + 't'.repeat(28), /31 characters/);
    expect(assetNameProblem('ABC#', EVRMORE_ISSUE)).toBe('Add a tag after the #.');
    expect(assetNameProblem('ABC#a b', EVRMORE_ISSUE)).toBe('A tag takes letters, numbers and @ $ % & * ( ) [ ] { } _ . ? : -.');
    bad('ABC#a/b', /tag/i);
    bad('ABC#a#b', /tag/i);
    bad('AB#a', /3 to 30/);
  });
});

describe('amounts and IPFS text', () => {
  it('more than nothing, at most 21 billion, and no finer than its decimals', () => {
    expect(amountProblem(1n, 8)).toBeNull();
    expect(amountProblem(MAX_ASSET_SATS, 0)).toBeNull();
    expect(amountProblem(0n, 8)).toMatch(/more than 0/);
    expect(amountProblem(MAX_ASSET_SATS + 1n, 8)).toMatch(/21,000,000,000/);
    expect(amountProblem(ASSET_SATS / 2n, 0)).toBe('The amount has more decimal places than the asset.');
    expect(amountProblem(ASSET_SATS / 2n, 1)).toBeNull();
    expect(amountProblem(ASSET_SATS, 9)).toBe('Decimals go from 0 to 8.');
  });

  it('takes a Qm hash or a 64-character transaction id, nothing else', () => {
    expect(bytesToHex(ipfsBytes(QM)!).slice(0, 4)).toBe('1220');
    expect(bytesToHex(ipfsBytes(TXID)!)).toBe('5420' + TXID);
    expect(ipfsBytes(QM.slice(0, -1))).toBeNull();
    expect(ipfsBytes('bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi')).toBeNull();
    expect(ipfsBytes('Qm' + '0'.repeat(44))).toBeNull();
    expect(ipfsBytes('')).toBeNull();
  });
});

describe('what is refused before anything is signed', () => {
  const none = (issue: NewAssetIssue | ReissueIssue) => () => out(issue);
  it('a bad name, amount or unique asset', () => {
    expect(none(fresh({ name: 'ab' }))).toThrow();
    expect(none(fresh({ amountSats: 0n }))).toThrow(/more than 0/);
    expect(none(fresh({ amountSats: 1n, units: 2 }))).toThrow(/decimal/);
    expect(none(fresh({ name: 'MYASSET#a' }))).toThrow('A unique asset is exactly 1, with no decimals, and cannot be changed.');
    expect(none(fresh({ ipfs: new Uint8Array(32) }))).toThrow('IPFS text must be 34 bytes.');
  });

  it('a reissue past the largest supply, finer than it was, or with fewer decimals', () => {
    expect(none(again({ addSats: MAX_ASSET_SATS - 100_000_000_000n }))).not.toThrow();
    expect(none(again({ addSats: MAX_ASSET_SATS - 100_000_000_000n + 1_000_000n }))).toThrow(/21,000,000,000/);
    expect(none(again({ addSats: -1n }))).toThrow('The amount cannot be less than 0.');
    expect(none(again({ units: 9 }))).toThrow('Decimals go from 0 to 8.');
    // Against the decimals it has now, as the node checks, not the new ones.
    expect(none(again({ addSats: 50_000_000n, oldUnits: 0, units: 2, supplySats: ASSET_SATS }))).toThrow(/decimal/);
    expect(none(again({ units: 1 }))).toThrow(/decimal places can only be added/i);
    expect(none(again({ name: 'MYASSET#a' }))).toThrow('A unique asset cannot be changed.');
  });
});

describe('signing with the wallet\'s own keys', () => {
  const key = hexToBytes('11'.repeat(32));
  const publicKey = secp256k1.getPublicKey(key, true);
  const mine = pubkeyToAddress(publicKey, EVRMORE_MAINNET);
  const script = bytesToHex(p2pkhScript(hash160(publicKey)));
  const coin = (valueSats: bigint, vout = 0) => ({
    txid: 'ab'.repeat(32), vout, valueSats, scriptPubKeyHex: script, privateKey: key, publicKey,
  });
  const token = (name: string) => ({
    ...coin(ASSET_SATS, 7),
    scriptPubKeyHex: bytesToHex(buildTransferAssetScriptFromHash160(hash160(publicKey), name, ASSET_SATS)),
  });
  const base = { chain: EVRMORE_ISSUE, to: mine, changeAddress: mine, feeSats: 1_000_000n };

  it('burns, pays the fee and keeps the change', () => {
    const tx = buildAndSignIssue({ ...base, issue: fresh(), coinInputs: [coin(600n * ASSET_SATS)] });
    expect(tx.feeSats).toBe(1_000_000n);
    expect(tx.rawHex).toContain(bytesToHex(p2pkhScript(addressToHash160('EXissueAssetXXXXXXXXXXXXXXXXYiYRBD').hash)));
  });

  it('folds change too small to send into the fee', () => {
    const tx = buildAndSignIssue({ ...base, issue: fresh(), coinInputs: [coin(500n * ASSET_SATS + 1_000_100n)] });
    expect(tx.feeSats).toBe(1_000_100n);
  });

  it('will not build without the coins for the burn and the fee', () => {
    expect(() => buildAndSignIssue({ ...base, issue: fresh(), coinInputs: [coin(500n * ASSET_SATS)] })).toThrow(/not enough/i);
    expect(() => buildAndSignIssue({ ...base, issue: fresh(), coinInputs: [] })).toThrow(/not enough/i);
  });

  it('wants the right owner token, and only when one is needed', () => {
    const coinInputs = [coin(200n * ASSET_SATS)];
    const tx = buildAndSignIssue({ ...base, issue: again(), coinInputs, ownerInput: token('MYASSET!') });
    expect(tx.rawHex.length).toBeGreaterThan(400);
    expect(() => buildAndSignIssue({ ...base, issue: again(), coinInputs })).toThrow(/MYASSET!/);
    expect(() => buildAndSignIssue({ ...base, issue: again(), coinInputs, ownerInput: token('OTHER!') })).toThrow(/MYASSET!/);
    expect(() =>
      buildAndSignIssue({ ...base, issue: fresh(), coinInputs: [coin(600n * ASSET_SATS)], ownerInput: token('MYASSET!') }),
    ).toThrow(/owner token/i);
  });

  it('will not take an owner token another key holds', () => {
    const theirs = secp256k1.getPublicKey(hexToBytes('22'.repeat(32)), true);
    const other = {
      ...token('MYASSET!'),
      scriptPubKeyHex: bytesToHex(buildTransferAssetScriptFromHash160(hash160(theirs), 'MYASSET!', ASSET_SATS)),
    };
    expect(() =>
      buildAndSignIssue({ ...base, issue: again(), coinInputs: [coin(200n * ASSET_SATS)], ownerInput: other }),
    ).toThrow(/MYASSET!/);
  });

  it('will not spend an asset as if it were coin', () => {
    expect(() =>
      buildAndSignIssue({ ...base, issue: fresh(), coinInputs: [coin(600n * ASSET_SATS), token('PRECIOUS')] }),
    ).toThrow(/coin/i);
  });

  it('estimates a size no smaller than what it signs', () => {
    const issue = fresh({ name: LONG, ipfs: ipfsBytes(QM)! });
    const coins = [coin(300n * ASSET_SATS, 0), coin(300n * ASSET_SATS, 1)];
    const tx = buildAndSignIssue({ ...base, issue, coinInputs: coins });
    const estimate = issueTxBytes(issueOutputs(base.chain, issue, { to: mine, changeAddress: mine, changeSats: 1n }), 2);
    expect(estimate).toBeGreaterThanOrEqual(tx.virtualSize);
    expect(estimate).toBeLessThan(tx.virtualSize + 10);
  });
});
