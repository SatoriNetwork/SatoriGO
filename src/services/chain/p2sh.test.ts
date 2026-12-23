import { describe, it, expect } from 'vitest';
import * as secp256k1 from '@noble/secp256k1';
import { concatBytes, hexToBytes, bytesToHex } from '@noble/hashes/utils';
import {
  SIGHASH_ALL,
  SIGHASH_SINGLE_ANYONECANPAY as PAYER,
  SIGNATURE_PLACEHOLDER,
  p2shAddress,
  p2shAssetScript,
  p2shOutputScript,
  p2shScriptSig,
  readP2shCoins,
  readP2shOutput,
  readP2shUtxos,
  signP2shInput,
  signedBytes,
  txFromHex,
  verifyP2shSignature,
} from './p2sh';
import { derEncodeSignature, legacySighash, pushData, serializeSignedTx, unsignedTx, type TxOut } from './txBuilder';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from './chainParams';
import type { ElectrumClient } from './electrumTypes';
import { p2pkhScript, scriptToElectrumScripthash } from './keys';
// What Magic's own Dart code (wallet_utils) gives for keys of 32 bytes of 0x11,
// 0x22 and 0x33: a 2 of 3 group, a payment channel, a 15 of 15 group, and a two
// input transaction signed over each.
import magic from './testdata/p2sh.magic.json';
import { UNREADABLE_ASSET } from '../../test/fakeGroups';

const KEYS = ['11', '22', '33'].map((b) => hexToBytes(b.repeat(32)));
const PUBS = magic.pubkeys.map(hexToBytes);
const EMPTY = new Uint8Array(0);
const NAMES = ['group', 'channel', 'big'] as const;
const group = hexToBytes(magic.group.script);
const big = hexToBytes(magic.big.script);
const channel = hexToBytes(magic.channel.script);
const signatureOf = (key: string, at: number) =>
  hexToBytes((magic.signed as Record<string, { signatures: string[] }>)[key].signatures[at]);

// The transaction Magic built: version 2, the second input's sequence set.
const INPUTS = [
  { txid: 'a1'.repeat(32), vout: 0 },
  { txid: 'b2'.repeat(32), vout: 3, sequence: 4194304 + 15188 },
];
const outputs = (): TxOut[] => [
  { valueSats: 500_000_000n, scriptPubKey: hexToBytes(magic.group.lock) },
  { valueSats: 0n, scriptPubKey: hexToBytes(magic.group.assetScript) },
];

describe("what Magic's code gives for the same inputs", () => {
  it('output script, address on both chains, and the asset output', () => {
    for (const name of NAMES) {
      const script = hexToBytes(magic[name].script);
      expect(bytesToHex(p2shOutputScript(script))).toBe(magic[name].lock);
      expect(p2shAddress(script, EVRMORE_MAINNET)).toBe(magic[name].address);
      expect(p2shAddress(script, RAVENCOIN_MAINNET)).toBe(magic[name].ravencoinAddress);
      expect(bytesToHex(p2shAssetScript(script, 'SATORI', 250_000_000n, EVRMORE_MAINNET))).toBe(
        magic[name].assetScript,
      );
    }
  });

  it('the unsigned transaction: version 2, and each sequence as given', () => {
    const tx = unsignedTx(INPUTS, outputs());
    expect(tx.version).toBe(2);
    expect(tx.inputs.map((i) => i.sequence)).toEqual([0xffffffff, 4194304 + 15188]);
    expect(serializeSignedTx(tx).rawHex).toBe(magic.unsignedHex);
    expect(serializeSignedTx(txFromHex(magic.unsignedHex)).rawHex).toBe(magic.unsignedHex);
  });

  it('sighash and signature, 0x01 and 0x83, on every input', () => {
    const tx = txFromHex(magic.unsignedHex);
    for (const name of NAMES) {
      const script = hexToBytes(magic[name].script);
      for (const type of [SIGHASH_ALL, PAYER]) {
        for (const index of [0, 1]) {
          const theirs = (magic.signed as Record<string, { sighash: string; signatures: string[] }>)[
            `${name}/${index}/${type}`
          ];
          expect(bytesToHex(legacySighash(tx, index, script, type))).toBe(theirs.sighash);
          KEYS.forEach((key, k) => {
            const ours = signP2shInput(tx, index, script, key, type);
            expect(bytesToHex(ours)).toBe(theirs.signatures[k]);
            expect(verifyP2shSignature(tx, index, script, ours, PUBS[k], type)).toBe(true);
          });
        }
      }
    }
  });

  it('the input scripts, the 15 of 15 one too long for a one byte push', () => {
    const [a, b] = [signatureOf('group/0/1', 0), signatureOf('group/0/1', 1)];
    expect(bytesToHex(p2shScriptSig([EMPTY, a, b], group))).toBe(magic.groupScriptSig);
    expect(bytesToHex(p2shScriptSig([EMPTY, ...new Array<Uint8Array>(15).fill(a)], big))).toBe(magic.bigScriptSig);
    expect(bytesToHex(p2shScriptSig([EMPTY, a, b, Uint8Array.of(1)], channel))).toBe(magic.claimScriptSig);
    expect(bytesToHex(p2shScriptSig([a, EMPTY], channel))).toBe(magic.reclaimScriptSig);
  });
});

describe('what is refused', () => {
  it('a script too long ever to be spent', () => {
    // 2 of 16, which Magic allows: OP_2, sixteen pushed keys, OP_16, OP_CHECKMULTISIG.
    const sixteen = concatBytes(
      Uint8Array.of(0x52),
      ...Array.from({ length: 16 }, (_, i) => pushData(secp256k1.getPublicKey(new Uint8Array(32).fill(i + 1), true))),
      Uint8Array.of(0x60, 0xae),
    );
    expect(sixteen).toHaveLength(547);
    for (const over of [sixteen, new Uint8Array(521).fill(0x61)]) {
      expect(() => p2shOutputScript(over)).toThrow('script-too-large');
      expect(() => p2shAddress(over, EVRMORE_MAINNET)).toThrow('script-too-large');
      expect(() => p2shAssetScript(over, 'SATORI', 1n, EVRMORE_MAINNET)).toThrow('script-too-large');
    }
    expect(() => p2shOutputScript(new Uint8Array(520).fill(0x61))).not.toThrow();
  });

  it('an asset at a script address on Ravencoin, where it would be lost', () => {
    expect(() => p2shAssetScript(group, 'SATORI', 1n, RAVENCOIN_MAINNET)).toThrow('assets-not-supported');
  });

  it('SINGLE with no output at the index, and a hash type nobody here signs', () => {
    const tx = unsignedTx(INPUTS, outputs().slice(0, 1));
    expect(() => signP2shInput(tx, 1, group, KEYS[0], PAYER)).toThrow('no output');
    expect(() => signP2shInput(tx, 0, group, KEYS[0], PAYER)).not.toThrow();
    for (const type of [0x02, 0x03, 0x81]) {
      expect(() => signP2shInput(tx, 0, group, KEYS[0], type)).toThrow('unsupported hash type');
    }
    expect(() => signP2shInput(tx, 2, group, KEYS[0])).toThrow('no input');
  });

  it("a signature that is not that key's over that input, or not in the relayed form", () => {
    const tx = unsignedTx(INPUTS, outputs());
    const good = signP2shInput(tx, 0, group, KEYS[0]);
    const check = (signature: Uint8Array, on = tx, type = SIGHASH_ALL, key = PUBS[0], index = 0) =>
      verifyP2shSignature(on, index, group, signature, key, type);
    expect(check(good)).toBe(true);
    expect(check(good, tx, SIGHASH_ALL, PUBS[1])).toBe(false);
    expect(check(good, tx, SIGHASH_ALL, PUBS[0], 1)).toBe(false);
    expect(check(good, tx, PAYER)).toBe(false);
    const changed = unsignedTx(INPUTS, outputs());
    changed.outputs[0].valueSats += 1n;
    expect(check(good, changed)).toBe(false);
    // The right digest under another type byte.
    for (const byte of [2, PAYER]) {
      expect(check(concatBytes(good.slice(0, -1), Uint8Array.of(byte)))).toBe(false);
    }
    // Signed for another type and relabelled.
    expect(check(concatBytes(signP2shInput(tx, 0, group, KEYS[0], PAYER).slice(0, -1), Uint8Array.of(1)))).toBe(false);
    // The same signature with S on the high side.
    const sig = secp256k1.sign(legacySighash(tx, 0, group), KEYS[0]);
    const high = derEncodeSignature(sig.r, secp256k1.CURVE.n - sig.s);
    expect(check(concatBytes(high, Uint8Array.of(1)))).toBe(false);
    // R padded with a zero it does not need, or a byte after the end.
    const rLength = good[3];
    const padded = concatBytes(
      Uint8Array.of(0x30, good[1] + 1, 0x02, rLength + 1, 0),
      good.slice(4),
    );
    expect(check(padded)).toBe(false);
    expect(check(concatBytes(good.slice(0, -1), Uint8Array.of(0, 1)))).toBe(false);
    expect(check(Uint8Array.of(1))).toBe(false);
    expect(check(EMPTY)).toBe(false);
  });
});

describe('size and fee', () => {
  it('counts each input at the longest its signatures get', () => {
    for (const [script, signers] of [
      [group, 2],
      [big, 15],
    ] as const) {
      const tx = unsignedTx(INPUTS, outputs());
      const scriptSig = (signature: Uint8Array) =>
        p2shScriptSig([EMPTY, ...new Array<Uint8Array>(signers).fill(signature)], script);
      const planned = signedBytes(tx, tx.inputs.map(() => scriptSig(SIGNATURE_PLACEHOLDER)));
      tx.inputs.forEach((input, i) => (input.scriptSig = scriptSig(signP2shInput(tx, i, script, KEYS[0]))));
      const real = serializeSignedTx(tx).virtualSize;
      expect(real).toBeLessThanOrEqual(planned);
      expect(planned - real).toBeLessThanOrEqual(2 * signers * INPUTS.length);
    }
  });

  it('wants one scriptSig for every input', () => {
    expect(() => signedBytes(unsignedTx(INPUTS, outputs()), [EMPTY])).toThrow('one scriptSig per input');
  });
});

describe('reading a transaction someone sent', () => {
  it('keeps the input scripts and the locktime', () => {
    const tx = unsignedTx(INPUTS, outputs());
    tx.inputs[1].scriptSig = p2shScriptSig([EMPTY], group);
    const sent = serializeSignedTx({ ...tx, locktime: 7 }).rawHex;
    const read = txFromHex(sent);
    expect(read.locktime).toBe(7);
    expect(serializeSignedTx(read).rawHex).toBe(sent);
  });

  it('refuses bytes that are not one', () => {
    expect(() => txFromHex(magic.unsignedHex.slice(0, -2))).toThrow('malformed-tx');
    expect(() => txFromHex(`${magic.unsignedHex}00`)).toThrow('malformed-tx');
    // A witness form: neither chain has one, and it would be dropped unread.
    const tx = unsignedTx(INPUTS, outputs());
    tx.inputs[0].witness = [Uint8Array.of(1)];
    expect(() => txFromHex(serializeSignedTx(tx).rawHex)).toThrow('malformed-tx');
  });
});

describe('what is on the address', () => {
  const owner = () =>
    concatBytes(
      p2shOutputScript(group),
      // OP_EVR_ASSET, 12 bytes: "evro", the name "SATORI!", OP_DROP.
      hexToBytes('c00c6576726f075341544f52492175'),
    );
  const funding = (scripts: TxOut[]) => serializeSignedTx(unsignedTx([{ txid: 'c3'.repeat(32), vout: 0 }], scripts));
  const prev = funding([
    { valueSats: 123_000_000n, scriptPubKey: p2shOutputScript(group) },
    { valueSats: 0n, scriptPubKey: p2shAssetScript(group, 'SATORI', 250_000_000n, EVRMORE_MAINNET) },
    { valueSats: 0n, scriptPubKey: owner() },
    { valueSats: 1n, scriptPubKey: p2pkhScript(new Uint8Array(20)) },
    { valueSats: 1n, scriptPubKey: p2shOutputScript(channel) },
  ]);

  function server(vouts: number[], raw = prev.rawHex, height: unknown = 1, id = prev.txid) {
    const asked: unknown[][] = [];
    const client = {
      isConnected: () => true,
      request: async (method: string, params: unknown[]) => {
        if (method === 'blockchain.transaction.get') return raw;
        asked.push(params);
        // The server's own value is a lie here: the chain's bytes are what count.
        return vouts.map((tx_pos) => ({ tx_hash: id, tx_pos, height, value: 999 }));
      },
    } as unknown as ElectrumClient;
    return { client, asked };
  }

  it('coins, an asset and an owner token, each amount from its own transaction', async () => {
    const { client, asked } = server([0, 1, 2], prev.rawHex, 812);
    expect(await readP2shUtxos(client, group, EVRMORE_MAINNET)).toEqual([
      { txid: prev.txid, vout: 0, valueSats: 123_000_000n, height: 812 },
      { txid: prev.txid, vout: 1, valueSats: 250_000_000n, assetName: 'SATORI', height: 812 },
      { txid: prev.txid, vout: 2, valueSats: 100_000_000n, assetName: 'SATORI!', height: 812 },
    ]);
    expect(asked).toEqual([[scriptToElectrumScripthash(p2shOutputScript(group)), true]]);
  });

  it('a coin has the height of its block, and none until it is in one', async () => {
    const at = async (height: unknown) => (await readP2shUtxos(server([0], prev.rawHex, height).client, group, EVRMORE_MAINNET))[0];
    expect((await at(1)).height).toBe(1);
    // In the mempool (0), there with a parent that is (-1), or not a height at all.
    for (const height of [0, -1, 1.5, '7', null, 2 ** 53]) {
      expect(await at(height)).toEqual({ txid: prev.txid, vout: 0, valueSats: 123_000_000n });
    }
  });

  it('coins alone on Ravencoin', async () => {
    const coins = server([0]);
    expect(await readP2shUtxos(coins.client, group, RAVENCOIN_MAINNET)).toHaveLength(1);
    expect(coins.asked).toEqual([[scriptToElectrumScripthash(p2shOutputScript(group))]]);
    // What says "asset" means nothing there: left out, beside the coin.
    expect(await readP2shCoins(server([0, 1]).client, group, RAVENCOIN_MAINNET)).toEqual({
      coins: [{ txid: prev.txid, vout: 0, valueSats: 123_000_000n, height: 1 }],
      leftOut: [{ txid: prev.txid, vout: 1 }],
    });
  });

  it('an output this wallet cannot read is left out and named, and the rest is read', async () => {
    // Anyone can send one, so one may not stop the address from being read.
    const sent = funding([
      { valueSats: 123_000_000n, scriptPubKey: p2shOutputScript(group) },
      { valueSats: 0n, scriptPubKey: concatBytes(p2shOutputScript(group), hexToBytes(UNREADABLE_ASSET)) },
      { valueSats: 0n, scriptPubKey: p2shAssetScript(group, 'SATORI', 250_000_000n, EVRMORE_MAINNET) },
    ]);
    const read = [
      { txid: sent.txid, vout: 0, valueSats: 123_000_000n, height: 7 },
      { txid: sent.txid, vout: 2, valueSats: 250_000_000n, assetName: 'SATORI', height: 7 },
    ];
    const at = () => server([0, 1, 2], sent.rawHex, 7, sent.txid).client;
    expect(await readP2shUtxos(at(), group, EVRMORE_MAINNET)).toEqual(read);
    expect(await readP2shCoins(at(), group, EVRMORE_MAINNET)).toEqual({ coins: read, leftOut: [{ txid: sent.txid, vout: 1 }] });
  });

  it('an asset whose marker sits one byte later is read, as the node reads it', async () => {
    // Evrmore's main chain, 533ff7b3caab0e5dfe161fdb56afe42902219d805da417e644dd4c6652804ebd output 3: 0.04 SATORI.
    const real = 'c0141365767274065341544f524900093d000000000075';
    const sent = funding([{ valueSats: 0n, scriptPubKey: concatBytes(p2shOutputScript(group), hexToBytes(real)) }]);
    const held = { txid: sent.txid, vout: 0, valueSats: 4_000_000n, assetName: 'SATORI' };
    expect(await readP2shCoins(server([0], sent.rawHex, 7, sent.txid).client, group, EVRMORE_MAINNET)).toEqual({
      coins: [{ ...held, height: 7 }],
      leftOut: [],
    });
    expect(readP2shOutput(sent.rawHex, sent.txid, 0, group, EVRMORE_MAINNET)).toEqual(held);
    // Ravencoin reads no asset at a script address, however it is written.
    expect((await readP2shCoins(server([0], sent.rawHex, 7, sent.txid).client, group, RAVENCOIN_MAINNET)).coins).toEqual([]);
  });

  it('so is one that does not pay this address, one with a coin value beside an asset, and one that is not there', async () => {
    const mixed = funding([{ valueSats: 5n, scriptPubKey: p2shAssetScript(group, 'SATORI', 250_000_000n, EVRMORE_MAINNET) }]);
    expect(await readP2shCoins(server([0], mixed.rawHex, 1, mixed.txid).client, group, EVRMORE_MAINNET)).toEqual({
      coins: [],
      leftOut: [{ txid: mixed.txid, vout: 0 }],
    });
    expect(await readP2shCoins(server([0, 3, 4, 9]).client, group, EVRMORE_MAINNET)).toEqual({
      coins: [{ txid: prev.txid, vout: 0, valueSats: 123_000_000n, height: 1 }],
      leftOut: [3, 4, 9].map((vout) => ({ txid: prev.txid, vout })),
    });
    expect(await readP2shUtxos(server([3, 4, 9]).client, group, EVRMORE_MAINNET)).toEqual([]);
  });

  it('the one output asked for is read, or refused when it cannot be read or does not pay the address', () => {
    expect(readP2shOutput(prev.rawHex, prev.txid, 0, group, EVRMORE_MAINNET)).toEqual({ txid: prev.txid, vout: 0, valueSats: 123_000_000n });
    const sent = funding([{ valueSats: 0n, scriptPubKey: concatBytes(p2shOutputScript(group), hexToBytes(UNREADABLE_ASSET)) }]);
    expect(() => readP2shOutput(sent.rawHex, sent.txid, 0, group, EVRMORE_MAINNET)).toThrow('input-verify-failed');
    // An ordinary address, another script address, and an output that is not there.
    for (const vout of [3, 4, 9]) {
      expect(() => readP2shOutput(prev.rawHex, prev.txid, vout, group, EVRMORE_MAINNET), String(vout)).toThrow('input-verify-failed');
    }
  });

  it('what cannot be fetched fails the read: the list, a transaction, or bytes that are not that transaction', async () => {
    // Read by no test above: a transaction once read is not fetched again.
    const unread = funding([{ valueSats: 998n, scriptPubKey: p2shOutputScript(group) }]);
    const failing = (method: string) =>
      ({
        isConnected: () => true,
        request: async (asked: string) => {
          if (asked === method) throw new Error('no answer');
          return asked === 'blockchain.transaction.get' ? unread.rawHex : [{ tx_hash: unread.txid, tx_pos: 0, height: 1, value: 1 }];
        },
      }) as unknown as ElectrumClient;
    await expect(readP2shCoins(failing('blockchain.scripthash.listunspent'), group, EVRMORE_MAINNET)).rejects.toThrow('no answer');
    await expect(readP2shCoins(failing('blockchain.transaction.get'), group, EVRMORE_MAINNET)).rejects.toThrow('no answer');
    await expect(readP2shUtxos(failing('blockchain.transaction.get'), group, EVRMORE_MAINNET)).rejects.toThrow('no answer');
    const other = funding([{ valueSats: 999n, scriptPubKey: p2shOutputScript(group) }]);
    const lied = server([0], other.rawHex, 1, unread.txid);
    await expect(readP2shCoins(lied.client, group, EVRMORE_MAINNET)).rejects.toThrow('input-verify-failed');
    await expect(readP2shUtxos(lied.client, group, EVRMORE_MAINNET)).rejects.toThrow('input-verify-failed');
  });
});
