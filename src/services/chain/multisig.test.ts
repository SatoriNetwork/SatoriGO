import { describe, it, expect } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import * as secp256k1 from '@noble/secp256k1';
import {
  finalTransaction,
  groupRecord,
  joinSignatures,
  makeGroup,
  proposalIdOf,
  proposeSpend,
  readGroupRecord,
  reviewProposal,
  signProposal,
  spentCoins,
  type Group,
  type ProposalRecord,
  type SpendRequest,
} from './multisig';
import { EVRMORE_MAINNET, EVRMORE_TESTNET, RAVENCOIN_MAINNET, type ChainNetwork } from './chainParams';
import { hash160, pubkeyToP2pkhAddress } from './keys';
import { p2shAssetScript, p2shOutputScript, readP2shUtxos, txFromHex, type P2shUtxo } from './p2sh';
import type { ElectrumClient } from './electrumTypes';
import { legacySighash, serializeSignedTx, signDigest, txid, unsignedTx, type TxOut } from './txBuilder';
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

  it("made again from the keys and number of the old version's own record, has its address", () => {
    // Magic's createMultisig and toJson, run for keys made for this test, given to it as pub(0), pub(1), pub(2). A
    // phone that lost its copy has a shared wallet back by making it new: this is what makes that true.
    const old = JSON.parse(
      '{"e79bX6Z1LUntiDjq5UfvFacatkaUdsei5L":{"blockchain":"evrmore_mainnet","participantPubkeys":["02cbd37cf131c8299b97fd319fc5d5ac768d21b3f5efae1679d795b69b40eef39b","0310517d6319227c86743a4695240a5f90a1ad9bf62a5ad8bd47c0c80d84981024","035f26ba2320239b9113aeaf492744e053c1559c25f39af4e2f27014ca3d392cf0"],"threshold":2,"label":"Flat rent","utxos":[],"createdAt":"2026-12-23T09:29:01.873583","hidden":false}}',
    ) as Record<string, { participantPubkeys: string[]; threshold: number }>;
    const [[address, record]] = Object.entries(old);
    const group = makeGroup(2, [pub(1), pub(2), pub(0)], EVRMORE_MAINNET);
    expect(group.address).toBe(address);
    expect(group.pubkeys).toEqual(record.participantPubkeys);
    expect(record.threshold).toBe(2);
    // The old version put them in an order of its own, or no order is tested.
    expect(record.participantPubkeys).not.toEqual([pub(0), pub(1), pub(2)]);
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
const payments = () =>
  vectors.filter((v) => v.send).map((v) => {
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
    expect(payments()).toHaveLength(8);
    for (const p of payments()) {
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
    expect(await readP2shUtxos(lying, trio.script, EVRMORE_TESTNET)).toEqual(coins.map((c) => ({ ...c, height: 1 })));
  });
});

/** A record around any transaction at all, its id the right one for it. */
function recordOf(partialTxHex: string, group = trio, signatures?: Record<string, string>[]): ProposalRecord {
  const tx = txFromHex(partialTxHex);
  return {
    id: bytesToHex(sha256(sha256(hexToBytes(partialTxHex)))),
    p2shAddress: group.address,
    blockchain: 'evrmore_testnet',
    partialTxHex,
    proposerPubkey: group.pubkeys[0],
    description: null,
    signatures: signatures ?? tx.inputs.map(() => ({})),
    threshold: group.threshold,
    createdAt: NOW.toISOString(),
    rejectorPubkeys: [],
    participantPubkeys: group.pubkeys,
  };
}

/** A transaction spending all of `coins`, with whatever outputs are given. */
const spending = (coins: readonly P2shUtxo[], outputs: TxOut[]) => serializeSignedTx(unsignedTx(coins, outputs)).rawHex;
const lockOf = (h: string) => concatBytes(Uint8Array.of(0x76, 0xa9, 0x14), hash160(hexToBytes(h)), Uint8Array.of(0x88, 0xac));
const pay = (valueSats: bigint, to = pub(40)): TxOut => ({ valueSats, scriptPubKey: lockOf(to) });
const back = (valueSats: bigint): TxOut => ({ valueSats, scriptPubKey: p2shOutputScript(trio.script) });
const assetBack = (name: string, value: bigint): TxOut => ({
  valueSats: 0n,
  scriptPubKey: p2shAssetScript(trio.script, name, value, EVRMORE_TESTNET),
});

describe('what a person is shown (rules 2 and 3)', () => {
  it('is read from the transaction: to whom, how much, the change and the fee', () => {
    const { coins, previous } = fund(trio, [[10n * EVR], [5n * EVR, 'SATORI']]);
    const record = proposeSpend(request({ coins, asset: 'SATORI', amount: 2n * EVR }));
    // Whatever else the record says about amounts is not looked at.
    const lying = { ...record, threshold: 1, amount: 1, fee: 1, to: 'someone', participantPubkeys: [] };
    const review = reviewProposal(trio, lying, previous, EVRMORE_TESTNET);
    expect(review.outputs).toEqual([
      { address: elsewhere, valueSats: 2n * EVR, assetName: 'SATORI', change: false },
      { address: trio.address, valueSats: 10n * EVR - review.feeSats, change: true },
      { address: trio.address, valueSats: 3n * EVR, assetName: 'SATORI', change: true },
    ]);
    expect(review.inputs).toEqual([coins[1], coins[0]]);
    expect(review.feeSats).toBeGreaterThan(0n);
    expect(review.record.threshold).toBe(2);
    expect(review.record.participantPubkeys).toEqual(trio.pubkeys);
  });

  it("needs each input's own transaction, the one its id names", () => {
    const { coins, previous } = fund(trio, [[10n * EVR]]);
    const record = proposeSpend(request({ coins }));
    const [id] = previous.keys();
    // The same coin, said to hold less: the difference would go unseen to the fee.
    const smaller = [...fund(trio, [[2n * EVR]]).previous.values()][0];
    for (const given of [new Map<string, string>(), new Map([[id, smaller]])]) {
      expect(() => reviewProposal(trio, record, given, EVRMORE_TESTNET)).toThrow('input-verify-failed');
    }
  });

  it("spends only the group's own coins, each once", () => {
    const ours = fund(trio, [[10n * EVR]]);
    const theirs = fund(makeGroup(2, pubs(3, 10), EVRMORE_TESTNET), [[10n * EVR]]);
    const previous = new Map([...ours.previous, ...theirs.previous]);
    const foreign = recordOf(spending(theirs.coins, [pay(EVR)]));
    expect(() => reviewProposal(trio, foreign, previous, EVRMORE_TESTNET)).toThrow('input-verify-failed');
    const twice = recordOf(spending([ours.coins[0], ours.coins[0]], [pay(20n * EVR - 10_000_000n)]));
    expect(() => reviewProposal(trio, twice, previous, EVRMORE_TESTNET)).toThrow('unreadable');
    // An output that is not there.
    const none = recordOf(spending([{ ...ours.coins[0], vout: 7 }], [pay(EVR)]));
    expect(() => reviewProposal(trio, none, previous, EVRMORE_TESTNET)).toThrow('input-verify-failed');
  });

  it('takes no asset input that has coin on it too', () => {
    const outputs = [{ ...assetBack('SATORI', 5n * EVR), valueSats: 1000n }];
    const { rawHex, txid: id } = serializeSignedTx(unsignedTx([{ txid: 'ab'.repeat(32), vout: 0 }], outputs));
    const spent = recordOf(spending([{ txid: id, vout: 0, valueSats: 0n }], [assetBack('SATORI', 5n * EVR)]));
    expect(() => reviewProposal(trio, spent, new Map([[id, rawHex]]), EVRMORE_TESTNET)).toThrow('input-verify-failed');
  });

  it('cannot sign what it cannot read', () => {
    const { coins, previous } = fund(trio, [[10n * EVR], [5n * EVR, 'SATORI']]);
    const rest = back(9_990_000_00n);
    const asset = assetBack('SATORI', 5n * EVR);
    const ok = [rest, asset];
    expect(reviewProposal(trio, recordOf(spending(coins, ok)), previous, EVRMORE_TESTNET).feeSats).toBe(1_000_000n);

    const with_ = (scriptPubKey: Uint8Array, valueSats = 0n) => recordOf(spending(coins, [...ok, { valueSats, scriptPubKey }]));
    const lock = lockOf(pub(40));
    const transfer = asset.scriptPubKey;
    const strange: [string, ProposalRecord][] = [
      ['a note (OP_RETURN)', with_(Uint8Array.of(0x6a, 1, 1))],
      ['a bare key', with_(concatBytes(Uint8Array.of(33), hexToBytes(pub(40)), Uint8Array.of(0xac)), 1000n)],
      ['a witness program', with_(concatBytes(Uint8Array.of(0, 20), new Uint8Array(20)), 1000n)],
      ['bytes after an address', with_(concatBytes(lock, Uint8Array.of(0x75)), 1000n)],
      ['bytes after an asset', with_(concatBytes(transfer, Uint8Array.of(0)))],
      ['an address cut short', with_(lock.slice(0, 24), 1000n)],
      ['nothing', with_(new Uint8Array(0), 1000n)],
    ];
    // A new asset, its owner token and more of one are not transfers.
    for (const marker of ['q', 'o', 'r']) {
      const other = transfer.slice();
      other[other.indexOf(0x74, 23)] = marker.charCodeAt(0);
      strange.push([`an asset marked ${marker}`, with_(other)]);
    }
    // Coin carried on an asset output.
    strange.push(['coin on an asset output', recordOf(spending(coins, [rest, { ...asset, valueSats: 1000n }]))]);
    for (const [name, record] of strange) {
      expect(() => reviewProposal(trio, record, previous, EVRMORE_TESTNET), name).toThrow('unreadable');
    }
  });

  it('cannot sign another kind of transaction, or other bytes than a plain reading', () => {
    const { coins, previous } = fund(trio, [[10n * EVR]]);
    const plain = unsignedTx(coins, [back(9_990_000_00n)]);
    const hex = serializeSignedTx(plain).rawHex;
    const bad = [
      serializeSignedTx({ ...plain, version: 1 }).rawHex,
      serializeSignedTx({ ...plain, locktime: 500_000 }).rawHex,
      serializeSignedTx({ ...plain, inputs: [{ ...plain.inputs[0], sequence: 0 }] }).rawHex,
      // The number of inputs written the long way.
      `${hex.slice(0, 8)}fd0100${hex.slice(10)}`,
      `${hex}00`,
    ];
    for (const other of bad) {
      const record = { ...recordOf(hex), partialTxHex: other, id: bytesToHex(sha256(sha256(hexToBytes(other)))) };
      expect(() => reviewProposal(trio, record, previous, EVRMORE_TESTNET), other).toThrow('unreadable');
    }
    for (const partialTxHex of ['', 'zz', hex.toUpperCase(), 7, undefined]) {
      expect(() => reviewProposal(trio, { ...recordOf(hex), partialTxHex }, previous, EVRMORE_TESTNET)).toThrow('unreadable');
    }
  });

  it('refuses a payment that does not add up, or pays a fee no payment needs', () => {
    const { coins, previous } = fund(trio, [[10n * EVR], [5n * EVR, 'SATORI']]);
    const refused = (outputs: TxOut[], why: string) =>
      expect(() => reviewProposal(trio, recordOf(spending(coins, outputs)), previous, EVRMORE_TESTNET)).toThrow(why);
    const asset = assetBack('SATORI', 5n * EVR);
    refused([back(10n * EVR + 1n), asset], 'unbalanced');
    refused([back(9_990_000_00n)], 'unbalanced');
    refused([back(9_990_000_00n), assetBack('SATORI', 4n * EVR)], 'unbalanced');
    refused([back(9_990_000_00n), assetBack('SATORI', 6n * EVR)], 'unbalanced');
    refused([back(9_990_000_00n), asset, assetBack('OTHER', 1n)], 'unbalanced');
    // 0.1 EVR: far over the ceiling rate for a few hundred bytes, though under
    // the most a transaction may ever pay.
    refused([back(9_900_000_00n), asset], 'fee-too-high');
  });

  it('refuses a fee over the most any payment may pay, even at a rate that is allowed', () => {
    // 15 of 15 inputs are large: ten of them may pay 1.6 EVR at the ceiling rate.
    const many = makeGroup(15, pubs(15), EVRMORE_TESTNET);
    const { coins, previous } = fund(many, new Array<[bigint]>(10).fill([1n * EVR]));
    const change = (value: bigint) => recordOf(spending(coins, [{ valueSats: value, scriptPubKey: p2shOutputScript(many.script) }]), many);
    expect(reviewProposal(many, change(10n * EVR - 90_000_000n), previous, EVRMORE_TESTNET).feeSats).toBe(90_000_000n);
    expect(() => reviewProposal(many, change(10n * EVR - 120_000_000n), previous, EVRMORE_TESTNET)).toThrow('fee-too-high');
  });

  it("is of this group and this chain, under the id of its own bytes", () => {
    const { coins, previous } = fund(trio, [[10n * EVR]]);
    const record = proposeSpend(request({ coins }));
    const review = (over: object) => () => reviewProposal(trio, { ...record, ...over }, previous, EVRMORE_TESTNET);
    expect(review({ p2shAddress: makeGroup(2, pubs(3, 10), EVRMORE_TESTNET).address })).toThrow('wrong-group');
    expect(review({ blockchain: 'evrmore_mainnet' })).toThrow('wrong-group');
    expect(review({ id: '00'.repeat(32) })).toThrow('id-mismatch');
    expect(() => reviewProposal(trio, null, previous, EVRMORE_TESTNET)).toThrow('wrong-group');
  });
});

describe('signing what was reviewed (rule 4)', () => {
  const funded = fund(trio, [[10n * EVR]]);
  const record = proposeSpend(request({ coins: funded.coins }));
  const reviewed = () => reviewProposal(trio, record, funded.previous, EVRMORE_TESTNET);
  const mine = [0, 1, 2].map(key).find((k) => bytesToHex(secp256k1.getPublicKey(k, true)) === trio.pubkeys[0])!;

  it("signs as Magic does, and the review says who has", () => {
    for (const p of payments()) {
      let review = reviewProposal(p.group, proposeSpend(p.spend), p.previous, p.net);
      for (const signer of p.signers) review = signProposal(review, review.record, signer.privateKey);
      expect(review.record.signatures, p.name).toEqual(p.magic.signatures);
      expect(review.enough, p.name).toBe(true);
    }
  });

  it('signs nothing once the record holds other bytes, under the old id or a new one', () => {
    const other = proposeSpend(request({ coins: funded.coins, to: pubkeyToP2pkhAddress(hexToBytes(pub(41)), EVRMORE_TESTNET) }));
    for (const fresh of [other, { ...other, id: record.id }, { ...record, partialTxHex: 'ab' }, {}, null]) {
      expect(() => signProposal(reviewed(), fresh, mine)).toThrow('proposal-changed');
    }
    expect(signProposal(reviewed(), record, mine).signers).toEqual([trio.pubkeys[0]]);
  });

  it("signs for a member only, and leaves the review it was given alone", () => {
    const before = reviewed();
    expect(() => signProposal(before, record, key(9))).toThrow('not-a-member');
    signProposal(before, record, mine);
    expect(before.signers).toEqual([]);
    expect(before.record.signatures).toEqual([{}]);
  });
});

describe('who has signed (rule 5)', () => {
  const funded = fund(trio, [[6n * EVR], [6n * EVR]]);
  const record = proposeSpend(request({ coins: funded.coins, amount: 8n * EVR }));
  const keyAt = (i: number) =>
    [0, 1, 2].map(key).find((k) => bytesToHex(secp256k1.getPublicKey(k, true)) === trio.pubkeys[i])!;
  const tx = txFromHex(record.partialTxHex);
  /** `privateKey`'s signature over input i. */
  const sig = (i: number, privateKey: Uint8Array, hashType = 1) =>
    bytesToHex(signDigest(legacySighash(tx, i, trio.script, 1), privateKey, hashType));
  const review = (signatures: unknown) => reviewProposal(trio, { ...record, signatures }, funded.previous, EVRMORE_TESTNET);
  const [a, b, c] = trio.pubkeys;
  const by = (i: number, pubkey = trio.pubkeys[i]) => [{ [pubkey]: sig(0, keyAt(i)) }, { [pubkey]: sig(1, keyAt(i)) }];
  const both = (x: Record<string, string>[], y: Record<string, string>[]) => x.map((of, i) => ({ ...of, ...y[i] }));

  it('counts a signature that verifies, on every input, once for each member', () => {
    expect(tx.inputs).toHaveLength(2);
    expect(review(by(0))).toMatchObject({ signers: [a], enough: false });
    expect(review(both(by(2), by(0)))).toMatchObject({ signers: [a, c], enough: true });
    // The same member again, under the key written another way.
    expect(review(both(by(0), by(0, a.toUpperCase())))).toMatchObject({ signers: [a], enough: false });
    // A key written in capitals is the same member.
    expect(review(by(0, a.toUpperCase()))).toMatchObject({ signers: [a], record: { signatures: by(0) } });
    // Only one input.
    const half = review(both(by(0), [{ [b]: sig(0, keyAt(1)) }, {}]));
    expect(half).toMatchObject({ signers: [a], enough: false });
    expect(() => finalTransaction(half)).toThrow('not-enough-signatures');
  });

  it('counts no junk and no stranger, and drops them', () => {
    const stranger = pub(9);
    const junk: [string, unknown][] = [
      ['rubbish', [{ [b]: '30' }, { [b]: 'zz' }]],
      ['nothing', [{ [b]: '' }, { [b]: 7 }]],
      ["a's own signature under b's name", [{ [b]: sig(0, keyAt(0)) }, { [b]: sig(1, keyAt(0)) }]],
      ["the other input's", [{ [b]: sig(1, keyAt(1)) }, { [b]: sig(0, keyAt(1)) }]],
      ['another hash type', [{ [b]: sig(0, keyAt(1), 2) }, { [b]: sig(1, keyAt(1), 2) }]],
      ['a stranger', [{ [stranger]: sig(0, key(9)) }, { [stranger]: sig(1, key(9)) }]],
      ['a stranger under a name of the group', [{ [b]: sig(0, key(9)) }, { [b]: sig(1, key(9)) }]],
      ['not a list', { [b]: sig(0, keyAt(1)) }],
      ['not maps', [null, 'abc']],
      ['none', undefined],
    ];
    for (const [name, signatures] of junk) {
      const got = review(signatures);
      expect(got.signers, name).toEqual([]);
      expect(got.enough, name).toBe(false);
      expect(got.record.signatures, name).toEqual([{}, {}]);
    }
    const one = review(both(by(0), junk[2][1] as Record<string, string>[]));
    expect(one).toMatchObject({ signers: [a], enough: false });
    expect(one.record.signatures).toEqual(by(0));
  });

  it('does not let junk already there keep a real signature out', () => {
    const bad = review([{ [b]: '30' }, { [b]: '30' }]);
    const signed = signProposal(bad, { ...record, signatures: [{ [b]: '30' }, {}] }, keyAt(1));
    expect(signed.signers).toEqual([b]);
  });

  it('brings together two who signed at once, and nothing of another payment', () => {
    const start = review([{}, {}]);
    const first = signProposal(start, record, keyAt(0));
    const second = signProposal(start, record, keyAt(1));
    const joined = joinSignatures(first, second.record);
    expect(joined).toMatchObject({ signers: [a, b], enough: true });
    expect(finalTransaction(joined)).toEqual(finalTransaction(signProposal(first, second.record, keyAt(1))));
    const other = proposeSpend(request({ coins: funded.coins, amount: 7n * EVR }));
    expect(() => joinSignatures(first, other)).toThrow('proposal-changed');
    expect(() => joinSignatures(first, { ...other, id: record.id })).toThrow('proposal-changed');
    expect(joinSignatures(first, { ...record, signatures: [{ [b]: '30' }] }).signers).toEqual([a]);
  });

  it("finishes into Magic's final transaction, with no more signatures than it takes", () => {
    for (const p of payments()) {
      const sent = { ...proposeSpend(p.spend), signatures: p.magic.signatures };
      const got = reviewProposal(p.group, sent, p.previous, p.net);
      expect(got.enough, p.name).toBe(true);
      const final = finalTransaction(got);
      expect(final.rawHex, p.name).toBe(p.magic.finalHex);
      expect(final.txid).toBe(txid(p.magic.finalHex!));
    }
    const all = review(both(both(by(2), by(1)), by(0)));
    expect(all.signers).toEqual([a, b, c]);
    expect(finalTransaction(all)).toEqual(finalTransaction(review(both(by(1), by(0)))));
    expect(() => finalTransaction(review(by(0)))).toThrow('not-enough-signatures');
  });
});

describe('a payment known again on the chain', () => {
  it('has the id of its proposal whoever signed the one that was sent', () => {
    const { coins, previous } = fund(trio, [[5n * EVR]]);
    const record = proposeSpend(request({ coins, to: elsewhere, amount: EVR }));
    const reviewed = reviewProposal(trio, record, previous, EVRMORE_TESTNET);
    const by = (a: number, b: number) =>
      finalTransaction(signProposal(signProposal(reviewed, record, key(a)), record, key(b)));
    const [one, other] = [by(0, 1), by(1, 2)];
    expect(one.txid).not.toBe(other.txid);
    expect(proposalIdOf(one.rawHex)).toBe(record.id);
    expect(proposalIdOf(other.rawHex)).toBe(record.id);
    expect(proposalIdOf(record.partialTxHex)).toBe(record.id);
    expect(() => proposalIdOf('00')).toThrow('unreadable');
  });
});

describe('when a payment is dead (rule 6)', () => {
  const funded = fund(trio, [[6n * EVR], [6n * EVR]]);
  const record = proposeSpend(request({ coins: funded.coins, amount: 8n * EVR }));
  // What the relay or another member says about it changes nothing.
  const said = { ...record, rejectorPubkeys: trio.pubkeys, status: 'dead', spent: true };
  const review = reviewProposal(trio, said, funded.previous, EVRMORE_TESTNET);
  /** A server that lists these coins, or fails at `failing`. */
  const chain = (unspent: readonly P2shUtxo[], failing?: string) =>
    ({
      isConnected: () => true,
      request: async (method: string, params: unknown[]) => {
        if (failing && method.endsWith(failing)) throw new Error('timeout');
        if (method === 'blockchain.scripthash.listunspent') {
          return unspent.map((c) => ({ tx_hash: c.txid, tx_pos: c.vout, height: 1, value: 0 }));
        }
        return funded.previous.get(params[0] as string);
      },
    }) as unknown as ElectrumClient;

  it('is dead only when the chain no longer lists a coin it spends', async () => {
    expect(await spentCoins(chain(funded.coins), review)).toEqual([]);
    expect(await spentCoins(chain([funded.coins[1]]), review)).toEqual([funded.coins[0]]);
    expect(await spentCoins(chain([]), review)).toEqual(review.inputs);
  });

  it('is not said to be dead by a read that failed', async () => {
    // Coins no test above has read: a transaction once read is not fetched again.
    const unread = fund(trio, [[6n * EVR], [6n * EVR]]);
    const its = reviewProposal(trio, proposeSpend(request({ coins: unread.coins, amount: 8n * EVR })), unread.previous, EVRMORE_TESTNET);
    for (const method of ['listunspent', 'transaction.get']) {
      await expect(spentCoins(chain(unread.coins, method), its)).rejects.toThrow('timeout');
    }
  });
});
