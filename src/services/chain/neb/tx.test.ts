import { describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import fixture from './testing/mainnet-txs.json';
import {
  NEB_CHAIN_ID_HEX,
  NebTxError,
  isNebCoinbase,
  nebPaymentSize,
  nebSighash,
  nebTxid,
  nebVarint,
  parseNebTx,
  serializeNebTx,
} from './tx';

interface FixtureTx {
  txid: string;
  height: number;
  coinbase: boolean;
  size: number;
  fee: number;
  hex: string;
  spent: { txid: string; index: number; amount: number; lockType: number; lock: string }[];
  outputs: { index: number; amount: number; lockType: number; lock: string }[];
}
const txs = (fixture as { chainId: string; txs: FixtureTx[] }).txs;

describe('NEB transaction format against 35 main-network transactions', () => {
  it('the fixture is the one the design names', () => {
    expect(txs.length).toBe(35);
    expect((fixture as { chainId: string }).chainId).toBe(NEB_CHAIN_ID_HEX);
  });

  for (const f of txs) {
    it(`${f.txid.slice(0, 16)} parses, re-serialises byte for byte, and hashes to its txid`, () => {
      const raw = hexToBytes(f.hex);
      const tx = parseNebTx(raw);
      expect(bytesToHex(serializeNebTx(tx))).toBe(f.hex);
      expect(nebTxid(tx)).toBe(f.txid);
      expect(raw.length).toBe(f.size);
      expect(isNebCoinbase(tx)).toBe(f.coinbase);
      expect(tx.outputs.length).toBe(f.outputs.length);
      tx.outputs.forEach((o, i) => {
        expect(o.amount).toBe(BigInt(f.outputs[i].amount));
        expect(o.lockType).toBe(f.outputs[i].lockType);
        expect(bytesToHex(o.lockData)).toBe(f.outputs[i].lock);
      });
      if (!f.coinbase) {
        expect(tx.inputs.length).toBe(f.spent.length);
        // `spent` is NOT in input order for every fixture: match by outpoint.
        const outpoints = tx.inputs.map((input) => `${bytesToHex(input.prevTxid)}:${input.prevIndex}`);
        expect([...outpoints].sort()).toEqual(f.spent.map((s) => `${s.txid}:${s.index}`).sort());
        // A pure type 1 payment has exactly the size the fee estimate uses.
        if (f.spent.every((s) => s.lockType === 1)) expect(nebPaymentSize(tx.inputs.length, tx.outputs.length)).toBe(f.size);
      }
    });
  }
});

describe('varint', () => {
  it('is the shortest form', () => {
    expect(bytesToHex(nebVarint(0))).toBe('00');
    expect(bytesToHex(nebVarint(0xfc))).toBe('fc');
    expect(bytesToHex(nebVarint(0xfd))).toBe('fdfd00');
    expect(bytesToHex(nebVarint(0xffff))).toBe('fdffff');
    expect(bytesToHex(nebVarint(0x10000))).toBe('fe00000100');
  });
});

describe('parseNebTx refuses', () => {
  const good = txs.find((t) => !t.coinbase && t.spent.length === 1)!;

  it('a non-canonical varint (input count 1 written as fd0100)', () => {
    const bad = '01' + 'fd0100' + good.hex.slice(4);
    expect(() => parseNebTx(hexToBytes(bad))).toThrow(NebTxError);
    try {
      parseNebTx(hexToBytes(bad));
    } catch (err) {
      expect((err as NebTxError).code).toBe('varint');
    }
  });

  it('non-canonical fe and ff forms', () => {
    expect(() => parseNebTx(hexToBytes('01fe0100000000'))).toThrow(/non-canonical/);
    expect(() => parseNebTx(hexToBytes('01ff010000000000000000'))).toThrow(/non-canonical/);
  });

  it('trailing bytes', () => {
    try {
      parseNebTx(hexToBytes(good.hex + '00'));
      expect.unreachable();
    } catch (err) {
      expect((err as NebTxError).code).toBe('trailing');
    }
  });

  it('truncation at every length', () => {
    const raw = hexToBytes(good.hex);
    for (let n = 0; n < raw.length; n += 1) {
      expect(() => parseNebTx(raw.subarray(0, n))).toThrow(NebTxError);
    }
  });

  it('a version other than 1', () => {
    expect(() => parseNebTx(hexToBytes('02' + good.hex.slice(2)))).toThrow(/version/);
  });
});

describe('serializeNebTx refuses malformed fields', () => {
  const lock = new Uint8Array(32);
  it('short lock data, short txid, negative or oversized amounts', () => {
    const base = { version: 1, inputs: [{ prevTxid: new Uint8Array(32), prevIndex: 0, witness: new Uint8Array(0) }], outputs: [{ amount: 1n, lockType: 1, lockData: lock }] };
    expect(() => serializeNebTx(base)).not.toThrow();
    expect(() => serializeNebTx({ ...base, outputs: [{ amount: 1n, lockType: 1, lockData: new Uint8Array(31) }] })).toThrow(NebTxError);
    expect(() => serializeNebTx({ ...base, inputs: [{ prevTxid: new Uint8Array(31), prevIndex: 0, witness: new Uint8Array(0) }] })).toThrow(NebTxError);
    expect(() => serializeNebTx({ ...base, outputs: [{ amount: -1n, lockType: 1, lockData: lock }] })).toThrow(NebTxError);
    expect(() => serializeNebTx({ ...base, outputs: [{ amount: 1n << 64n, lockType: 1, lockData: lock }] })).toThrow(NebTxError);
  });
});

describe('sighash and size', () => {
  it('sighash commits to every field', () => {
    const c = hexToBytes(NEB_CHAIN_ID_HEX);
    const id = new Uint8Array(32).fill(7);
    const lock = new Uint8Array(32).fill(9);
    const h = bytesToHex(nebSighash(c, id, 0, 100n, 1, lock));
    expect(h).toHaveLength(64);
    expect(bytesToHex(nebSighash(c, id, 1, 100n, 1, lock))).not.toBe(h);
    expect(bytesToHex(nebSighash(c, id, 0, 101n, 1, lock))).not.toBe(h);
    expect(bytesToHex(nebSighash(c, id, 0, 100n, 2, lock))).not.toBe(h);
    expect(bytesToHex(nebSighash(new Uint8Array(32), id, 0, 100n, 1, lock))).not.toBe(h);
  });

  it('payment size: 1 in 1 out 177, 1 in 2 out 218, 2 in 2 out 351, varint step at 253 inputs', () => {
    expect(nebPaymentSize(1, 1)).toBe(177);
    expect(nebPaymentSize(1, 2)).toBe(218);
    expect(nebPaymentSize(2, 2)).toBe(351);
    expect(nebPaymentSize(253, 1) - nebPaymentSize(252, 1)).toBe(133 + 2);
    expect(nebPaymentSize(255, 1)).toBe(1 + 3 + 133 * 255 + 1 + 41);
  });
});
