import { describe, it, expect } from 'vitest';
import { hexToBytes, bytesToHex } from '@noble/hashes/utils';
import {
  OP_EVR_ASSET,
  OP_DROP,
  buildTransferAssetScriptFromHash160,
  buildTransferAssetScript,
  decodeAssetScript,
  readAssetAfterLock,
} from './assetScript';

// ---------------------------------------------------------------------------
// Real on-chain vectors, decoded from live Evrmore tx 85060ed6...472467.
// Whitespace is stripped by hexToBytes(script.trim()) via the decoder, but we
// pre-join here so the raw bytes are unambiguous.
// ---------------------------------------------------------------------------

// Transfer output: type "transfer_asset", asset {name:"SATORI!", amount:1.0}.
const TRANSFER_HEX =
  '76a91472e8ba9b5b0bd9cf46398f35155a9faf10e5e3eb88ac' + // P2PKH (25 bytes)
  'c0' + // OP_EVR_ASSET
  '14' + // pushlen = 20
  '65767274' + // "evrt"
  '07' + // name length 7
  '5341544f524921' + // "SATORI!"
  '00e1f50500000000' + // amount 100000000 LE
  '75'; // OP_DROP

// Reissue output: type "reissue_asset", {name:"SATORI", amount:45000, divisions:255, reissuable:1}.
const REISSUE_HEX =
  '76a9140262bfb0ac9a63e74a32f27aad59c435d2ddd75788ac' + // P2PKH (25 bytes)
  'c0' + // OP_EVR_ASSET
  '15' + // pushlen = 21
  '65767272' + // "evrr"
  '06' + // name length 6
  '5341544f5249' + // "SATORI"
  '00c8e6bc17040000' + // amount 4500000000000 LE
  'ff' + // divisions 255 (unchanged)
  '01' + // reissuable 1
  '75'; // OP_DROP

const TRANSFER_HASH160 = '72e8ba9b5b0bd9cf46398f35155a9faf10e5e3eb';

// A plain P2PKH scriptPubKey with NO asset payload.
const PLAIN_P2PKH_HEX = '76a91472e8ba9b5b0bd9cf46398f35155a9faf10e5e3eb88ac';

describe('decodeAssetScript — real on-chain vectors', () => {
  it('1. decodes the real transfer output', () => {
    const result = decodeAssetScript(TRANSFER_HEX);
    expect(result).not.toBeNull();
    expect(result!.transfer.kind).toBe('transfer');
    expect(result!.transfer.name).toBe('SATORI!');
    expect(result!.transfer.amount).toBe(100000000n);
    expect(bytesToHex(result!.p2pkhHash160)).toBe(TRANSFER_HASH160);
  });

  it('2. decodes the real reissue output', () => {
    const result = decodeAssetScript(REISSUE_HEX);
    expect(result).not.toBeNull();
    expect(result!.transfer.kind).toBe('reissue');
    expect(result!.transfer.name).toBe('SATORI');
    expect(result!.transfer.amount).toBe(4500000000000n);
  });
});

describe('buildTransferAssetScriptFromHash160 — round-trip', () => {
  it('3. build then decode preserves name, amount, kind, and hash160', () => {
    const h = hexToBytes(TRANSFER_HASH160);
    const script = buildTransferAssetScriptFromHash160(h, 'SATORI', 250000000n);
    const hex = bytesToHex(script);

    const decoded = decodeAssetScript(script);
    expect(decoded).not.toBeNull();
    expect(decoded!.transfer.kind).toBe('transfer');
    expect(decoded!.transfer.name).toBe('SATORI');
    expect(decoded!.transfer.amount).toBe(250000000n);
    expect(bytesToHex(decoded!.p2pkhHash160)).toBe(TRANSFER_HASH160);

    // Structural checks on the produced hex.
    expect(hex.endsWith('75')).toBe(true); // OP_DROP
    expect(hex.includes('c0')).toBe(true); // OP_EVR_ASSET
    expect(hex.includes('65767274')).toBe(true); // "evrt"

    // buildTransferAssetScript (address form) must agree with the hash160 form.
    // (We reuse the hash160 path indirectly by confirming the exported symbol
    // exists and produces the same layout for a decoded address is covered in
    // keys.test.ts; here we assert the constants are wired.)
    expect(OP_EVR_ASSET).toBe(0xc0);
    expect(OP_DROP).toBe(0x75);
    expect(typeof buildTransferAssetScript).toBe('function');
  });
});

describe('amount little-endian encoding', () => {
  it('4. building amount 100000000n yields amount bytes 00e1f50500000000', () => {
    const h = hexToBytes(TRANSFER_HASH160);
    const script = buildTransferAssetScriptFromHash160(h, 'SATORI', 100000000n);
    const hex = bytesToHex(script);
    // The 8-byte LE amount must appear verbatim in the script.
    expect(hex.includes('00e1f50500000000')).toBe(true);
  });
});

describe('push length correctness', () => {
  it('5. pushlen is 0x13 for a 6-char name and 0x14 for a 7-char name', () => {
    const h = hexToBytes(TRANSFER_HASH160);

    // Name "SATORI" (6): pushlen = 4 + 1 + 6 + 8 = 19 = 0x13.
    const s6 = buildTransferAssetScriptFromHash160(h, 'SATORI', 100000000n);
    // P2PKH is 25 bytes; byte[25] is OP_EVR_ASSET, byte[26] is the push length.
    expect(s6[25]).toBe(0xc0);
    expect(s6[26]).toBe(0x13);

    // Name "SATORI!" (7): pushlen = 4 + 1 + 7 + 8 = 20 = 0x14.
    const s7 = buildTransferAssetScriptFromHash160(h, 'SATORI!', 100000000n);
    expect(s7[25]).toBe(0xc0);
    expect(s7[26]).toBe(0x14);
  });
});

describe('non-asset scripts', () => {
  it('6. decodeAssetScript returns null for a plain P2PKH script', () => {
    expect(decodeAssetScript(PLAIN_P2PKH_HEX)).toBeNull();
  });
});

describe('validation', () => {
  it('7. building with an empty name or amount 0n throws', () => {
    const h = hexToBytes(TRANSFER_HASH160);
    expect(() => buildTransferAssetScriptFromHash160(h, '', 100000000n)).toThrow();
    expect(() => buildTransferAssetScriptFromHash160(h, 'SATORI', 0n)).toThrow();
  });
});

// ---------------------------------------------------------------------------
// Ravencoin ('rvn') marker family. Only the 3-char marker prefix differs from
// Evrmore ('rvnt' vs 'evrt' etc.); the opcode (0xc0), layout and amount encoding
// are identical. Markers verified against RavenProject/Ravencoin src/assets/
// assets.h (RVN_R=114 'r', RVN_V=118 'v', RVN_N=110 'n', RVN_T=116 't') and a
// REAL on-chain transfer (fixture below).
// ---------------------------------------------------------------------------
describe('Ravencoin marker family (rvn)', () => {
  it('8. builds a byte-exact "rvnt" transfer script for a known hash160/name/amount', () => {
    const h = hexToBytes(TRANSFER_HASH160);
    // P2PKH(25) + c0 + pushlen(0x13=19) + "rvnt"(72766e74) + nameLen(6) +
    // "SATORI"(5341544f5249) + 250000000 LE (80b2e60e00000000) + OP_DROP(75).
    const EXPECTED =
      '76a91472e8ba9b5b0bd9cf46398f35155a9faf10e5e3eb88ac' + // P2PKH
      'c0' + // OP_RVN_ASSET (same value as OP_EVR_ASSET)
      '13' + // pushlen = 4 + 1 + 6 + 8 = 19
      '72766e74' + // "rvnt"
      '06' + // name length 6
      '5341544f5249' + // "SATORI"
      '80b2e60e00000000' + // 250000000 LE
      '75'; // OP_DROP
    const hex = bytesToHex(buildTransferAssetScriptFromHash160(h, 'SATORI', 250000000n, 'rvn'));
    expect(hex).toBe(EXPECTED);
  });

  it('9. round-trips build -> decode under the rvn family', () => {
    const h = hexToBytes(TRANSFER_HASH160);
    const script = buildTransferAssetScriptFromHash160(h, 'SATORI', 250000000n, 'rvn');
    const decoded = decodeAssetScript(script, 'rvn');
    expect(decoded).not.toBeNull();
    expect(decoded!.transfer.kind).toBe('transfer');
    expect(decoded!.transfer.name).toBe('SATORI');
    expect(decoded!.transfer.amount).toBe(250000000n);
    expect(bytesToHex(decoded!.p2pkhHash160)).toBe(TRANSFER_HASH160);
    expect(decoded!.markerPrefix).toBe('rvn');
  });

  it('10. FAILS CLOSED across families: rvn script !decodes as evr, evr script !decodes as rvn', () => {
    const h = hexToBytes(TRANSFER_HASH160);
    const rvnScript = buildTransferAssetScriptFromHash160(h, 'SATORI', 250000000n, 'rvn');
    const evrScript = buildTransferAssetScriptFromHash160(h, 'SATORI', 250000000n, 'evr');
    // A well-formed asset script of the OTHER family must return null (not throw),
    // so verifyUtxo can reject a wrong-chain prevout by treating null as fail-closed.
    expect(decodeAssetScript(rvnScript, 'evr')).toBeNull();
    expect(decodeAssetScript(evrScript, 'rvn')).toBeNull();
    // ...and each decodes under its own family.
    expect(decodeAssetScript(rvnScript, 'rvn')).not.toBeNull();
    expect(decodeAssetScript(evrScript, 'evr')).not.toBeNull();
  });

  // REAL on-chain Ravencoin transfer output, fetched live 2026-07-21 from the
  // ting.finance mainnet gateway (POST rvn-rpc-mainnet.ting.finance/rpc) by
  // scanning recent blocks for an OP_RVN_ASSET "rvnt" output:
  //   block 4463131, txid d88d5229636e92f6602ec9d9ed8496198721e048ea49b63a25ddfe5aa126f2f6, vout 1
  //   node asm: ... OP_RVN_ASSET 1672766e7409234445504f5349543200e1f5050000000075
  //   asset name "#DEPOSIT2", amount 100000000 (1.0), hash160 7538db8d…9abf.
  // Confirmed live that our decodeAssetScript(hex,'rvn') parses it coherently and
  // decodeAssetScript(hex,'evr') returns null.
  const REAL_RVN_TRANSFER =
    '76a9147538db8d7279e84a53bb85ff13a5d74a30759abf88ac' + // P2PKH
    'c0' + // OP_RVN_ASSET
    '16' + // pushlen = 22
    '72766e74' + // "rvnt"
    '09' + // name length 9
    '234445504f53495432' + // "#DEPOSIT2"
    '00e1f50500000000' + // 100000000 LE
    '75'; // OP_DROP
  it('11. decodes a REAL on-chain rvn transfer output (rvn family), and rejects it as evr', () => {
    const decoded = decodeAssetScript(REAL_RVN_TRANSFER, 'rvn');
    expect(decoded).not.toBeNull();
    expect(decoded!.transfer.kind).toBe('transfer');
    expect(decoded!.transfer.name).toBe('#DEPOSIT2');
    expect(decoded!.transfer.amount).toBe(100000000n);
    expect(bytesToHex(decoded!.p2pkhHash160)).toBe('7538db8d7279e84a53bb85ff13a5d74a30759abf');
    expect(decoded!.markerPrefix).toBe('rvn');
    // Wrong family -> fail closed.
    expect(decodeAssetScript(REAL_RVN_TRANSFER, 'evr')).toBeNull();
  });

  // Both are outputs of creating an asset, which the wallet then has to spend:
  // verifyUtxo compares their decode with the amount the server reports.
  it('reads an owner token as the 1 the chain counts it as', () => {
    const owner = '76a91400112233445566778899aabbccddeeff0011223388acc00d6576726f084d5941535345542175';
    expect(decodeAssetScript(owner)?.transfer).toEqual({ kind: 'owner', name: 'MYASSET!', amount: 100_000_000n });
  });

  it('reads an asset output long enough for a two-byte push', () => {
    const long =
      '76a91400112233445566778899aabbccddeeff0011223388acc04c50657672711e4142434445464748494a4b4c4d4e4f505152535455565758595a2e313233000052acdfb2241d0801015420aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa0175';
    expect(decodeAssetScript(long)?.transfer).toEqual({
      kind: 'issue',
      name: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ.123',
      amount: 2_100_000_000_000_000_000n,
    });
  });
});

// The node does not read the count after the asset opcode, nor ask for a byte
// that closes it. It looks for the marker two bytes after the opcode, or three
// when the byte there is not the marker's first letter, and reads the name and
// the amount from there to the end of the script (script.cpp IsAssetScript,
// assets.cpp ParseAssetScript). Each script below was given to an Evrmore v1.1
// node's decodescript, which says of it what is expected here.
describe('reads what the node reads, and nothing it refuses', () => {
  const ADDRESS = '76a914111111111111111111111111111111111111111188ac';
  const HASH = '11'.repeat(20);
  const NAME = '065341544f5249'; // 6, "SATORI"
  const AMOUNT = '00093d0000000000'; // 0.04
  const EVRT = '65767274';
  const satori = (kind: string, amount = 4_000_000n) => ({ kind, name: 'SATORI', amount });

  // Evrmore's main chain, 533ff7b3caab0e5dfe161fdb56afe42902219d805da417e644dd4c6652804ebd output 3
  // (height 1225402): 0.04 SATORI at a script address, with one more byte before "evrt".
  const REAL_LOCK = 'a91488784d7ed1f337eb57d01162d0ab4014c6598c0a87';
  const REAL_ASSET = 'c0141365767274065341544f524900093d000000000075';

  it('the real output whose marker sits one byte later, at a script address and at an ordinary one', () => {
    expect(readAssetAfterLock(hexToBytes(REAL_LOCK + REAL_ASSET), 23)).toEqual(satori('transfer'));
    const ordinary = decodeAssetScript(ADDRESS + REAL_ASSET);
    expect(ordinary?.transfer).toEqual(satori('transfer'));
    expect(bytesToHex(ordinary!.p2pkhHash160)).toBe(HASH);
    expect(ordinary!.markerPrefix).toBe('evr');
  });

  it('the same on Ravencoin, each chain reading only its own marker', () => {
    const rvn = `${ADDRESS}c0141372766e74${NAME}${AMOUNT}75`;
    expect(decodeAssetScript(rvn, 'rvn')?.transfer).toEqual(satori('transfer'));
    expect(decodeAssetScript(rvn, 'evr')).toBeNull();
    expect(decodeAssetScript(ADDRESS + REAL_ASSET, 'rvn')).toBeNull();
  });

  it.each([
    ['a count that is not the length', `c000${EVRT}${NAME}${AMOUNT}75`, satori('transfer')],
    ['no closing byte', `c013${EVRT}${NAME}${AMOUNT}`, satori('transfer')],
    ['no closing byte, the marker one byte later', `c0ff00${EVRT}${NAME}${AMOUNT}`, satori('transfer')],
    ['bytes after the closing byte', `c013${EVRT}${NAME}${AMOUNT}75deadbeef`, satori('transfer')],
    ['a message', `c035${EVRT}${NAME}${AMOUNT}1220${'aa'.repeat(32)}75`, satori('transfer')],
    ['a message 256 bytes long', `c035${EVRT}${NAME}${AMOUNT}12fd0001${'bb'.repeat(256)}75`, satori('transfer')],
    ['32 bytes after the amount, too few for a message', `c035${EVRT}${NAME}${AMOUNT}${'ff'.repeat(32)}`, satori('transfer')],
    ['a new asset', `c01665767271${NAME}${AMOUNT}08010075`, satori('issue')],
    ['a new asset that says it has a picture and has none', `c01665767271${NAME}${AMOUNT}08010175`, satori('issue')],
    ['more of an asset', `c01565767272${NAME}${AMOUNT}ff0175`, satori('reissue')],
    ['more of an asset, none added', `c01565767272${NAME}0000000000000000ff0175`, satori('reissue', 0n)],
    ['an owner token, the marker one byte later', 'c0140c6576726f075341544f52492175', { kind: 'owner', name: 'SATORI!', amount: 100_000_000n }],
  ])('takes %s', (_what, asset, expected) => {
    expect(decodeAssetScript(ADDRESS + asset)?.transfer).toEqual(expected);
  });

  it.each([
    // "e" where the marker may start, and "evr" only after it: the node does not look further.
    ['another byte where the asset opcode is', `c113${EVRT}${NAME}${AMOUNT}75`],
    ['the marker after a byte that is its first letter', `c01465${EVRT}${NAME}${AMOUNT}75`],
    ['the marker two bytes later', `c0141313${EVRT}${NAME}${AMOUNT}75`],
    ['an amount of nothing', `c013${EVRT}${NAME}000000000000000075`],
    ['an amount below nothing', `c013${EVRT}${NAME}000000000000008075`],
    ['an amount above all there can be', `c013${EVRT}${NAME}010052acdfb2241d75`],
    ['an amount cut short', `c013${EVRT}${NAME}00093d00000075`],
    ['a name with no letters', `c013${EVRT}00${AMOUNT}75`],
    ['a name longer than the script', `c013${EVRT}fd0001${AMOUNT}75`],
    ['a name whose length is not written the shortest way', `c013${EVRT}fd0600${NAME.slice(2)}${AMOUNT}75`],
    ['a message longer than the script', `c035${EVRT}${NAME}${AMOUNT}1240${'aa'.repeat(32)}75`],
    ['a message whose length is not written the shortest way', `c035${EVRT}${NAME}${AMOUNT}12fd2000${'aa'.repeat(32)}75`],
    ['33 bytes after the amount that are no message', `c035${EVRT}${NAME}${AMOUNT}${'ff'.repeat(33)}`],
    ['a new asset cut short', `c01565767271${NAME}${AMOUNT}0801`],
    ['more of an asset, cut short', `c01465767272${NAME}${AMOUNT}ff`],
    ['more of an asset, all there can be', `c01565767272${NAME}000052acdfb2241dff0175`],
    ['an owner token with no name', 'c0056576726f0075'],
    ['an owner token whose name is cut short', 'c00d6576726f085341544f524921'],
    ['a kind there is not', `c01365767278${NAME}${AMOUNT}75`],
  ])('refuses %s', (_what, asset) => {
    expect(decodeAssetScript(ADDRESS + asset)).toBeNull();
  });

  it('all there can be of an asset is read', () => {
    const most = 2_100_000_000_000_000_000n;
    expect(decodeAssetScript(`${ADDRESS}c013${EVRT}${NAME}000052acdfb2241d75`)?.transfer).toEqual(satori('transfer', most));
  });

  it('an asset only where the lock ends: an ordinary address is 25 bytes and nothing else', () => {
    // The node reads these two as assets of some address; neither is an ordinary address paid here.
    expect(decodeAssetScript(`00a914${HASH}8888c013${EVRT}${NAME}${AMOUNT}75`)).toBeNull();
    expect(decodeAssetScript(`${REAL_LOCK}0000c013${EVRT}${NAME}${AMOUNT}75`)).toBeNull();
    expect(readAssetAfterLock(hexToBytes(`${REAL_LOCK}0000c013${EVRT}${NAME}${AMOUNT}75`), 23)).toBeNull();
    // A two-byte push of 0x65 bytes puts "e" where the marker may start: the node reads no asset.
    expect(readAssetAfterLock(hexToBytes(`${REAL_LOCK}c04c65${EVRT}${NAME}${AMOUNT}75`), 23)).toBeNull();
  });
});
