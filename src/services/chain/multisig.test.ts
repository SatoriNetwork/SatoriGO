import { describe, it, expect } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import * as secp256k1 from '@noble/secp256k1';
import { groupRecord, makeGroup, proposeSpend, readGroupRecord, type Group, type SpendRequest } from './multisig';
import { EVRMORE_MAINNET, EVRMORE_TESTNET, RAVENCOIN_MAINNET, type ChainNetwork } from './chainParams';
import { hash160, pubkeyToP2pkhAddress } from './keys';
import { p2shAssetScript, p2shOutputScript, readP2shUtxos, txFromHex, type P2shUtxo } from './p2sh';
import type { ElectrumClient } from './electrumTypes';
import { serializeSignedTx, txid, unsignedTx, type TxOut } from './txBuilder';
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

const EVR = 100_000_000n;
const NOW = new Date('2026-01-02T03:04:05.000Z');
const elsewhere = pubkeyToP2pkhAddress(hexToBytes(pub(40)), EVRMORE_TESTNET);
const trio = makeGroup(2, pubs(3), EVRMORE_TESTNET);

/** A made-up transaction that pays `group`, and what is then on its address. */
let made = 0;
function fund(group: Group, holdings: [bigint, string?][], net = EVRMORE_TESTNET) {
  const outputs: TxOut[] = holdings.map(([value, asset]) => ({
    valueSats: asset ? 0n : value,
    scriptPubKey: asset ? p2shAssetScript(group.script, asset, value, net) : p2shOutputScript(group.script),
  }));
  const from = { txid: bytesToHex(sha256(utf8ToBytes(`funding ${made++}`))), vout: 0 };
  const { rawHex, txid } = serializeSignedTx(unsignedTx([from], outputs));
  const coins: P2shUtxo[] = holdings.map(([value, assetName], vout) => ({
    txid,
    vout,
    valueSats: value,
    ...(assetName ? { assetName } : {}),
  }));
  return { coins, previous: new Map([[txid, rawHex]]) };
}

/** The amounts and scripts of a proposal's outputs, and its fee. */
function read(partialTxHex: string, coins: readonly P2shUtxo[]) {
  const tx = txFromHex(partialTxHex);
  const spent = tx.inputs.map((i) => coins.find((c) => c.txid === i.txid && c.vout === i.vout)!);
  const coinIn = spent.filter((c) => !c.assetName).reduce((t, c) => t + c.valueSats, 0n);
  const fee = coinIn - tx.outputs.reduce((t, o) => t + o.valueSats, 0n);
  return { tx, spent, fee, values: tx.outputs.map((o) => o.valueSats) };
}

const request = (over: Partial<SpendRequest> & Pick<SpendRequest, 'coins'>): SpendRequest => ({
  group: trio,
  to: elsewhere,
  amount: 1n * EVR,
  satPerByte: 1100n,
  proposerPubkey: trio.pubkeys[0],
  createdAt: NOW,
  net: EVRMORE_TESTNET,
  ...over,
});

/** The vectors that are payments, each with its group and coins. */
const payments = vectors
  .filter((v) => v.send)
  .map((v) => {
    const net = NET[v.chain];
    const record = { ...recordFor(v.threshold, v.magic.pubkeys, net), p2shAddress: v.magic.p2shAddress };
    const read = readGroupRecord(record, v.magic.pubkeys, net);
    if (read?.kind !== 'group') throw new Error(v.name);
    const coins: P2shUtxo[] = v.utxos.map((u) => ({
      txid: u.txid,
      vout: u.vout,
      valueSats: BigInt(u.valueSats),
      ...(u.symbol ? { assetName: u.symbol } : {}),
    }));
    const signers = v.signers.map((i) => {
      const k = v.keys.map(hexToBytes).find((x) => bytesToHex(secp256k1.getPublicKey(x, true)) === v.magic.pubkeys[i]);
      return { pubkey: v.magic.pubkeys[i], privateKey: k! };
    });
    const spend: SpendRequest = {
      group: read.group,
      coins,
      to: v.send!.to,
      ...(v.send!.asset ? { asset: v.send!.asset } : {}),
      amount: v.all ? 'all' : BigInt(v.send!.amount),
      satPerByte: 1100n,
      proposerPubkey: signers[0].pubkey,
      createdAt: NOW,
      net,
    };
    const previous = new Map(v.prevTxs.map((raw) => [txid(raw), raw]));
    return { name: v.name, net, group: read.group, coins, signers, spend, previous, magic: v.magic };
  });

describe('a payment, built as Magic builds it', () => {
  it("is Magic's transaction byte for byte, under Magic's id", () => {
    expect(payments).toHaveLength(8);
    for (const p of payments) {
      const record = proposeSpend(p.spend);
      expect(record.partialTxHex, p.name).toBe(p.magic.partialTxHex);
      expect(record.id, p.name).toBe(p.magic.id);
      expect(record.signatures, p.name).toEqual(p.magic.signatures!.map(() => ({})));
    }
  });

  it('carries every field Magic reads', () => {
    const { coins } = fund(trio, [[10n * EVR]]);
    const record = proposeSpend(request({ coins, description: 'rent' }));
    expect(Object.keys(record).sort()).toEqual(
      'blockchain createdAt description id p2shAddress participantPubkeys partialTxHex proposerPubkey rejectorPubkeys signatures threshold'.split(' ').sort(),
    );
    expect(record).toMatchObject({
      blockchain: 'evrmore_testnet',
      p2shAddress: trio.address,
      description: 'rent',
      threshold: 2,
      createdAt: NOW.toISOString(),
      rejectorPubkeys: [],
      participantPubkeys: trio.pubkeys,
    });
    expect(proposeSpend(request({ coins })).description).toBeNull();
  });

  it('never sends less than was asked', () => {
    const { coins } = fund(trio, [[1n * EVR], [1n * EVR]]);
    // Magic would send what is left after the fee.
    expect(() => proposeSpend(request({ coins, amount: 2n * EVR }))).toThrow('insufficient-funds');
    expect(() => proposeSpend(request({ coins, amount: 2n * EVR - 1n }))).toThrow('insufficient-funds');
    expect(() => proposeSpend(request({ coins, amount: 3n * EVR }))).toThrow('insufficient-funds');
    const all = read(proposeSpend(request({ coins, amount: 'all' })).partialTxHex, coins);
    expect(all.values).toEqual([2n * EVR - all.fee]);
    // To the sat: what 'all' sends can be asked for by its number.
    const exact = read(proposeSpend(request({ coins, amount: 2n * EVR - all.fee })).partialTxHex, coins);
    expect(exact.values).toEqual([2n * EVR - all.fee]);
    expect(() => proposeSpend(request({ coins, amount: 2n * EVR - all.fee + 1n }))).toThrow('insufficient-funds');
  });

  it('leaves no change too small to spend: it goes to the fee', () => {
    const { coins } = fund(trio, [[2n * EVR]]);
    const plain = read(proposeSpend(request({ coins })).partialTxHex, coins);
    // Ask for all but the fee and 545 more.
    const sent = 2n * EVR - plain.fee - 545n;
    const tight = read(proposeSpend(request({ coins, amount: sent })).partialTxHex, coins);
    expect(tight.values).toEqual([sent]);
    expect(tight.fee).toBe(plain.fee + 545n);
    const kept = read(proposeSpend(request({ coins, amount: sent - 1n })).partialTxHex, coins);
    expect(kept.values).toEqual([sent - 1n, 546n]);
  });

  it('refuses an amount too small to spend, and no amount', () => {
    const { coins } = fund(trio, [[2n * EVR]]);
    expect(() => proposeSpend(request({ coins, amount: 545n }))).toThrow('amount-too-small');
    expect(proposeSpend(request({ coins, amount: 546n })).partialTxHex).toBeTruthy();
    expect(() => proposeSpend(request({ coins, amount: 0n }))).toThrow('invalid-amount');
    expect(() => proposeSpend(request({ coins, amount: -1n }))).toThrow('invalid-amount');
  });

  it('pays no less than the network takes, however long the asset name', () => {
    const name = 'A_VERY_LONG_ASSET_NAME_OF_30CH';
    const big = makeGroup(1, pubs(2), EVRMORE_TESTNET);
    const { coins } = fund(big, [[5n * EVR, name], [1n * EVR]]);
    const spend = request({ group: big, coins, asset: name, amount: 1n * EVR, satPerByte: 1n });
    const { tx, fee } = read(proposeSpend(spend).partialTxHex, coins);
    const signature = concatBytes(Uint8Array.of(72), new Uint8Array(72));
    const scriptSig = concatBytes(Uint8Array.of(0), signature, Uint8Array.of(big.script.length), big.script);
    const signed = { ...tx, inputs: tx.inputs.map((i) => ({ ...i, scriptSig })) };
    expect(fee).toBeGreaterThanOrEqual(BigInt(serializeSignedTx(signed).virtualSize) * 1000n);
  });

  it('pays no more than a fee that is sane, whatever rate is asked', () => {
    const { coins } = fund(trio, [[2n * EVR]]);
    const dear = read(proposeSpend(request({ coins, satPerByte: 10n ** 12n })).partialTxHex, coins);
    expect(dear.fee).toBeLessThan(EVR / 50n);
    const many = makeGroup(15, pubs(15), EVRMORE_TESTNET);
    const lots = fund(many, new Array<[bigint]>(100).fill([1n * EVR])).coins;
    expect(() => proposeSpend(request({ group: many, coins: lots, amount: 'all' }))).toThrow('fee-too-high');
  });

  it('wants an address of this chain, and enough of what is sent and of the coin for its fee', () => {
    const { coins } = fund(trio, [[2n * EVR], [5n * EVR, 'SATORI']]);
    const mainnet = pubkeyToP2pkhAddress(hexToBytes(pub(40)), EVRMORE_MAINNET);
    for (const to of [mainnet, 'nonsense', `${elsewhere}1`]) {
      expect(() => proposeSpend(request({ coins, to })), to).toThrow('invalid-address');
    }
    expect(() => proposeSpend(request({ coins, asset: 'SATORI', amount: 6n * EVR }))).toThrow('insufficient-asset');
    expect(() => proposeSpend(request({ coins, asset: 'OTHER' }))).toThrow('insufficient-asset');
    const assetOnly = fund(trio, [[5n * EVR, 'SATORI']]).coins;
    expect(() => proposeSpend(request({ coins: assetOnly, asset: 'SATORI' }))).toThrow('insufficient-evr-for-fee');
    // The coin of an asset payment is never its amount.
    expect(() => proposeSpend(request({ coins: assetOnly, amount: 1n * EVR }))).toThrow('insufficient-funds');
  });

  it('spends what the chain says is there, not what the server says', async () => {
    const { coins, previous } = fund(trio, [[3n * EVR], [7n * EVR, 'SATORI']]);
    const lying = {
      isConnected: () => true,
      request: async (method: string, params: unknown[]) =>
        method === 'blockchain.scripthash.listunspent'
          ? coins.map((c) => ({ tx_hash: c.txid, tx_pos: c.vout, height: 1, value: 1, asset: 'OTHER' }))
          : previous.get(params[0] as string),
    } as unknown as ElectrumClient;
    expect(await readP2shUtxos(lying, trio.script, EVRMORE_TESTNET)).toEqual(coins);
  });
});
