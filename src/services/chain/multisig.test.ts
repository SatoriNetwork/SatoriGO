import { describe, it, expect } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import * as secp256k1 from '@noble/secp256k1';
import { groupRecord, makeGroup, readGroupRecord } from './multisig';
import { EVRMORE_MAINNET, EVRMORE_TESTNET, RAVENCOIN_MAINNET, type ChainNetwork } from './chainParams';
import { hash160 } from './keys';
// What Magic's own Dart code (multisig_service.dart, wallet_utils) gives for
// keys made for this test: each group, the payment it built, the signatures and
// the final transaction. The previous transactions are made up, and hash to the
// ids the payments spend.
import vectors from './testdata/multisig.magic.json';

const NET: Record<string, ChainNetwork> = { evrmore: EVRMORE_MAINNET, 'evrmore-test': EVRMORE_TESTNET };
const key = (i: number) => sha256(utf8ToBytes(`shared wallet test key ${i}`));
const pub = (i: number) => bytesToHex(secp256k1.getPublicKey(key(i), true));
const pubs = (n: number, from = 0) => Array.from({ length: n }, (_, i) => pub(from + i));

/** A record whose address really is what its keys and threshold work out to,
 *  whatever else is wrong with them: written out here, not by the engine. */
function recordFor(threshold: number, keys: string[], net = EVRMORE_TESTNET) {
  const script = concatBytes(
    Uint8Array.of(0x50 + threshold),
    ...keys.map((k) => concatBytes(Uint8Array.of(33), hexToBytes(k))),
    Uint8Array.of(0x50 + keys.length, 0xae),
  );
  return {
    blockchain: net === EVRMORE_MAINNET ? 'evrmore_mainnet' : 'evrmore_testnet',
    p2shAddress: base58check(sha256).encode(concatBytes(Uint8Array.of(net.scriptHash), hash160(script))),
    threshold,
    participantPubkeys: keys,
    proposerPubkey: keys[0],
    createdAt: '2026-01-02T03:04:05.000Z',
  };
}

describe('a group (rule 1)', () => {
  it("is the script and address Magic works out, in the record's own key order", () => {
    for (const v of vectors) {
      const record = { ...recordFor(v.threshold, v.magic.pubkeys, NET[v.chain]), p2shAddress: v.magic.p2shAddress };
      const read = readGroupRecord(record, [v.magic.pubkeys[0]], NET[v.chain]);
      expect(read, v.name).not.toBeNull();
      if (v.magic.pubkeys.length > 15) continue;
      if (read?.kind !== 'group') throw new Error(v.name);
      expect(bytesToHex(read.group.script), v.name).toBe(v.magic.redeemScript);
      expect(read.group.address, v.name).toBe(v.magic.p2shAddress);
      expect(read.group.pubkeys, v.name).toEqual(v.magic.pubkeys);
      expect(read.group.threshold).toBe(v.threshold);
    }
    // One of them must not be in sorted order, or the order is not tested.
    expect(vectors.some((v) => v.magic.pubkeys.join() !== [...v.magic.pubkeys].sort().join())).toBe(true);
  });

  it('is made with its keys sorted, so every order of them gives one address', () => {
    for (const v of vectors.filter((x) => !x.unsorted && x.keys.length <= 15)) {
      const keys = [...v.magic.pubkeys].reverse().map((k) => k.toUpperCase());
      const group = makeGroup(v.threshold, keys, NET[v.chain]);
      expect(group.pubkeys, v.name).toEqual(v.magic.pubkeys);
      expect(bytesToHex(group.script), v.name).toBe(v.magic.redeemScript);
      expect(group.address, v.name).toBe(v.magic.p2shAddress);
    }
  });

  it('has 2 to 15 members, 1 to all of them signing, no key twice, Evrmore only', () => {
    const bad: [number, string[]][] = [
      [1, pubs(1)],
      [2, pubs(16)],
      [1, pubs(17)],
      [0, pubs(3)],
      [4, pubs(3)],
      [1.5, pubs(3)],
      [2, [pub(0), pub(0), pub(1)]],
      [2, [pub(0), pub(1).toUpperCase(), pub(1)]],
      [2, [pub(0), `02${'ff'.repeat(32)}`]],
      [2, [pub(0), bytesToHex(secp256k1.getPublicKey(key(1), false))]],
    ];
    for (const [m, keys] of bad) {
      expect(() => makeGroup(m, keys, EVRMORE_TESTNET), `${m} of ${keys.length}`).toThrow('invalid-group');
    }
    expect(makeGroup(1, pubs(2), EVRMORE_TESTNET).pubkeys).toHaveLength(2);
    expect(makeGroup(15, pubs(15), EVRMORE_TESTNET).script).toHaveLength(513);
    expect(() => makeGroup(2, pubs(3), RAVENCOIN_MAINNET)).toThrow('evrmore-only');
  });

  it('counts from a record only when its address is the one its keys give', () => {
    const good = recordFor(2, pubs(3));
    expect(readGroupRecord(good, [pub(1)], EVRMORE_TESTNET)?.kind).toBe('group');
    const other = recordFor(2, pubs(3, 5)).p2shAddress;
    for (const changed of [
      { p2shAddress: other },
      { threshold: 1 },
      { participantPubkeys: [pub(0), pub(1), pub(9)] },
      { participantPubkeys: [pub(2), pub(1), pub(0)] },
    ]) {
      expect(readGroupRecord({ ...good, ...changed }, [pub(1)], EVRMORE_TESTNET)).toBeNull();
    }
  });

  it('counts only when one of my keys is in it', () => {
    const record = recordFor(2, pubs(3));
    expect(readGroupRecord(record, [pub(7), pub(8)], EVRMORE_TESTNET)).toBeNull();
    expect(readGroupRecord(record, [], EVRMORE_TESTNET)).toBeNull();
    expect(readGroupRecord(record, [pub(7), pub(2).toUpperCase()], EVRMORE_TESTNET)?.kind).toBe('group');
  });

  it('counts nothing else, though the address matches', () => {
    for (const record of [
      recordFor(1, pubs(1)),
      recordFor(2, pubs(17)),
      recordFor(0, pubs(3)),
      recordFor(4, pubs(3)),
      recordFor(2, [pub(0), pub(0), pub(1)]),
      recordFor(2, [pub(0), `02${'ff'.repeat(32)}`]),
      { ...recordFor(2, pubs(3)), threshold: '2' },
      { ...recordFor(2, pubs(3)), blockchain: 'evrmore_mainnet' },
      { ...recordFor(2, pubs(3)), blockchain: 'ravencoin_testnet' },
      { ...recordFor(2, pubs(3)), participantPubkeys: null },
      null,
      'a record',
    ]) {
      expect(readGroupRecord(record, [pub(0)], EVRMORE_TESTNET), JSON.stringify(record)).toBeNull();
    }
  });

  it('of 16 keys is shown and has no script, so nothing is paid into it', () => {
    const read = readGroupRecord(recordFor(2, pubs(16)), [pub(3)], EVRMORE_TESTNET);
    expect(read).toEqual({ kind: 'unpayable', threshold: 2, pubkeys: pubs(16), address: recordFor(2, pubs(16)).p2shAddress });
    expect(() => makeGroup(2, pubs(16), EVRMORE_TESTNET)).toThrow('invalid-group');
  });

  it("is written as Magic's record, every field of it", () => {
    const group = makeGroup(2, pubs(3), EVRMORE_TESTNET);
    const record = groupRecord(group, pub(0), new Date('2026-01-02T03:04:05.000Z'), EVRMORE_TESTNET);
    expect(record).toEqual({ ...recordFor(2, [...pubs(3)].sort()), proposerPubkey: pub(0) });
    expect(readGroupRecord(JSON.parse(JSON.stringify(record)), [pub(2)], EVRMORE_TESTNET)).toEqual({ kind: 'group', group });
  });
});
