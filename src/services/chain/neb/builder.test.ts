import { describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import fixture from './testing/mainnet-txs.json';
import { decodeNebAddress, encodeNebAddress } from './address';
import { NebBuildError, buildNebTx, selectNebInputs, sortNebUtxos, verifyNebTx, type NebUtxo } from './builder';
import { NEB_MAX_INPUTS, nebFeeForSize } from './fees';
import { nebAccountFromSecret, zeroNebAccount } from './keys';
import { NEB_CHAIN_ID_HEX, nebPaymentSize, parseNebTx, serializeNebTx } from './tx';

interface FixtureTx {
  txid: string;
  coinbase: boolean;
  fee: number;
  hex: string;
  spent: { txid: string; index: number; amount: number; lockType: number; lock: string }[];
}
const txs = (fixture as { txs: FixtureTx[] }).txs;

/** The fixture's `spent` list is not always in input order: reorder it by matching each input's outpoint. */
function spentInInputOrder(f: FixtureTx): { amount: bigint; lockType: number; lockData: Uint8Array }[] {
  const tx = parseNebTx(hexToBytes(f.hex));
  return tx.inputs.map((input) => {
    const prev = f.spent.find((s) => s.txid === bytesToHex(input.prevTxid) && s.index === input.prevIndex);
    if (!prev) throw new Error(`fixture ${f.txid}: input ${bytesToHex(input.prevTxid)}:${input.prevIndex} has no spent output`);
    return { amount: BigInt(prev.amount), lockType: prev.lockType, lockData: hexToBytes(prev.lock) };
  });
}

// Account 0 of the public test phrase (see keys.test.ts).
const SECRET = '839085dfcdf252086922a5dbe65b67705f7c298905e85e8a2e4c626db6f5e451';
const account = () => nebAccountFromSecret(hexToBytes(SECRET));
const RECIPIENT = decodeNebAddress('neb17jt9vlfvrtyutknqtxfzzr4k0p0pufrkzy9l0r4pe3vv2hh0r94szgtx22');

function utxo(n: number, amount: bigint, extra: Partial<NebUtxo> = {}): NebUtxo {
  return { txid: n.toString(16).padStart(64, '0'), index: 0, amount, lockType: 1, height: 100, coinbase: false, ...extra };
}
function many(count: number, amount: bigint): NebUtxo[] {
  return Array.from({ length: count }, (_, i) => utxo(i + 1, amount));
}
function codeOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    expect(err).toBeInstanceOf(NebBuildError);
    return (err as NebBuildError).code;
  }
}
const spentOf = (built: { inputs: NebUtxo[] }) => {
  const lock = account().lockData;
  return built.inputs.map((u) => ({ amount: u.amount, lockType: 1, lockData: lock }));
};

describe('verifyNebTx on main-network transactions', () => {
  const single = txs.filter((t) => !t.coinbase && t.spent.every((s) => s.lockType === 1));
  const multisig = txs.filter((t) => !t.coinbase && t.spent.some((s) => s.lockType !== 1));
  const coinbase = txs.filter((t) => t.coinbase);

  it('the fixture has all three kinds', () => {
    expect(single.length + multisig.length + coinbase.length).toBe(35);
    expect(single.length).toBeGreaterThan(20);
    expect(multisig.length).toBeGreaterThan(0);
    expect(coinbase.length).toBeGreaterThan(0);
  });

  for (const f of single) {
    it(`${f.txid.slice(0, 16)}: every signature, txid and fee`, () => {
      const spent = spentInInputOrder(f);
      const r = verifyNebTx(f.hex, spent);
      expect(r.txid).toBe(f.txid);
      expect(r.fee).toBe(BigInt(f.fee));
    });
  }

  it('refuses (does not skip) multisig inputs, cleanly; those transactions still round-trip', () => {
    for (const f of multisig) {
      const spent = spentInInputOrder(f);
      expect(() => verifyNebTx(f.hex, spent)).toThrow(/lock type 2/);
      expect(codeOf(() => verifyNebTx(f.hex, spent))).toBe('self-check');
      expect(bytesToHex(serializeNebTx(parseNebTx(hexToBytes(f.hex))))).toBe(f.hex);
    }
  });

  it('refuses a coinbase', () => {
    for (const f of coinbase) expect(codeOf(() => verifyNebTx(f.hex, [{ amount: 1n, lockType: 1, lockData: new Uint8Array(32) }]))).toBe('self-check');
  });

  it('refuses a wrong spent amount, a wrong chain id, and a spent list of the wrong length', () => {
    const f = single[0];
    const spent = spentInInputOrder(f);
    expect(() => verifyNebTx(f.hex, spent.map((s, i) => (i === 0 ? { ...s, amount: s.amount + 1n } : s)))).toThrow(/signature/);
    expect(() => verifyNebTx(f.hex, spent, '00'.repeat(32))).toThrow(/signature/);
    expect(() => verifyNebTx(f.hex, [...spent, spent[0]])).toThrow(NebBuildError);
    expect(() => verifyNebTx(f.hex, spent.map((s) => ({ ...s, lockData: new Uint8Array(32) })))).toThrow(/does not own/);
    expect(() => verifyNebTx(f.hex.toUpperCase(), spent)).toThrow(NebBuildError);
    expect(() => verifyNebTx(f.hex + '00', spent)).toThrow(NebBuildError);
  });
});

describe('selectNebInputs', () => {
  it('largest first, ties by txid then index', () => {
    const a = utxo(2, 5n, { index: 1 });
    const b = utxo(2, 5n, { index: 0 });
    const c = utxo(1, 5n, { index: 9 });
    const d = utxo(9, 7n);
    expect(sortNebUtxos([a, b, c, d])).toEqual([d, c, b, a]);
  });

  it('one input, change back, fee 10,000', () => {
    const s = selectNebInputs([utxo(1, 100_000n), utxo(2, 1_000_000_000n)], 250_000_000n, false);
    expect(s.inputs.map((u) => u.amount)).toEqual([1_000_000_000n]);
    expect(s.fee).toBe(10_000n);
    expect(s.change).toBe(1_000_000_000n - 250_000_000n - 10_000n);
    expect(s.amount).toBe(250_000_000n);
  });

  it('change of 999 is folded into the fee, 1,000 is kept', () => {
    const amount = 1_000_000n;
    const folded = selectNebInputs([utxo(1, amount + 10_000n + 999n)], amount, false);
    expect(folded.change).toBe(0n);
    expect(folded.fee).toBe(10_999n);
    const kept = selectNebInputs([utxo(1, amount + 10_000n + 1_000n)], amount, false);
    expect(kept.change).toBe(1_000n);
    expect(kept.fee).toBe(10_000n);
  });

  it('exact amount + fee with one output, and one base unit short is insufficient', () => {
    const amount = 1_000_000n;
    const exact = selectNebInputs([utxo(1, amount + 10_000n)], amount, false);
    expect(exact.fee).toBe(10_000n);
    expect(exact.change).toBe(0n);
    expect(codeOf(() => selectNebInputs([utxo(1, amount + 9_999n)], amount, false))).toBe('insufficient');
  });

  it('the fee follows the size once it passes 10,000 bytes (74 vs 75 inputs)', () => {
    expect(nebPaymentSize(74, 2)).toBe(9_927);
    expect(nebPaymentSize(75, 2)).toBe(10_060);
    const per = 1_000_000n;
    const a74 = selectNebInputs(many(74, per), 74n * per - 10_000n - 1_000n, false);
    expect(a74.inputs.length).toBe(74);
    expect(a74.fee).toBe(10_000n);
    expect(a74.change).toBe(1_000n);
    const a75 = selectNebInputs(many(75, per), 75n * per - 10_060n - 1_000n, false);
    expect(a75.inputs.length).toBe(75);
    expect(a75.fee).toBe(10_060n);
    expect(a75.change).toBe(1_000n);
  });

  it('refuses amounts below 522 and at or below zero', () => {
    expect(codeOf(() => selectNebInputs([utxo(1, 10n ** 9n)], 521n, false))).toBe('dust');
    expect(selectNebInputs([utxo(1, 10n ** 9n)], 522n, false).amount).toBe(522n);
    expect(codeOf(() => selectNebInputs([utxo(1, 10n ** 9n)], 0n, false))).toBe('amount');
    expect(codeOf(() => selectNebInputs([utxo(1, 10n ** 9n)], -5n, false))).toBe('amount');
  });

  it('refuses a utxo of another lock type, a duplicate, or a bad amount', () => {
    expect(codeOf(() => selectNebInputs([utxo(1, 10n ** 9n, { lockType: 2 })], 10_000n, false))).toBe('self-check');
    expect(codeOf(() => selectNebInputs([utxo(1, 10n ** 9n, { lockType: 3 })], 10_000n, false))).toBe('self-check');
    expect(codeOf(() => selectNebInputs([utxo(1, 10n ** 9n), utxo(1, 10n ** 9n)], 10_000n, false))).toBe('self-check');
    expect(codeOf(() => selectNebInputs([utxo(1, 0n)], 10_000n, false))).toBe('self-check');
    expect(codeOf(() => selectNebInputs([utxo(1, 5 as unknown as bigint)], 10_000n, false))).toBe('self-check');
    expect(codeOf(() => selectNebInputs([{ ...utxo(1, 10n ** 9n), txid: 'AB'.repeat(32) }], 10_000n, false))).toBe('self-check');
  });

  it('sweep: everything, one output, no change; nothing or too little is refused', () => {
    const s = selectNebInputs([utxo(1, 300_000n), utxo(2, 200_000n)], 0n, true);
    expect(s.inputs.length).toBe(2);
    expect(s.fee).toBe(nebFeeForSize(nebPaymentSize(2, 1)));
    expect(s.amount).toBe(500_000n - 10_000n);
    expect(s.change).toBe(0n);
    expect(codeOf(() => selectNebInputs([], 0n, true))).toBe('insufficient');
    expect(codeOf(() => selectNebInputs([utxo(1, 10_000n)], 0n, true))).toBe('insufficient');
    expect(codeOf(() => selectNebInputs([utxo(1, 10_521n)], 0n, true))).toBe('dust');
    expect(selectNebInputs([utxo(1, 10_522n)], 0n, true).amount).toBe(522n);
  });

  it('sweep of more than 255 utxos takes the 255 largest', () => {
    const utxos = [...many(250, 1_000_000n), ...Array.from({ length: 50 }, (_, i) => utxo(1000 + i, 2_000_000n))];
    const s = selectNebInputs(utxos, 0n, true);
    expect(s.inputs.length).toBe(NEB_MAX_INPUTS);
    expect(s.inputs.filter((u) => u.amount === 2_000_000n).length).toBe(50);
    expect(s.amount).toBe(50n * 2_000_000n + 205n * 1_000_000n - nebFeeForSize(nebPaymentSize(255, 1)));
  });
});

describe('buildNebTx', () => {
  it('builds, signs and verifies a payment: payment first, change second to our own lock', () => {
    const acc = account();
    const built = buildNebTx({ account: acc, utxos: [utxo(0xaa, 500_000_000n), utxo(0xbb, 100_000_000n, { index: 7 })], to: RECIPIENT, amount: 250_000_000n, sweep: false });
    expect(built.sizeBytes).toBe(218);
    expect(built.hex.length).toBe(436);
    expect(built.fee).toBe(10_000n);
    expect(built.change).toBe(249_990_000n);
    expect(built.amount).toBe(250_000_000n);
    const tx = parseNebTx(hexToBytes(built.hex));
    expect(tx.outputs[0].amount).toBe(250_000_000n);
    expect(bytesToHex(tx.outputs[0].lockData)).toBe(bytesToHex(RECIPIENT.lockData));
    expect(tx.outputs[1].lockType).toBe(1);
    expect(bytesToHex(tx.outputs[1].lockData)).toBe(acc.lockHex);
    expect(verifyNebTx(built.hex, spentOf(built))).toEqual({ txid: built.txid, fee: 10_000n });
    // Deterministic (RFC 8032 signatures).
    expect(buildNebTx({ account: acc, utxos: [utxo(0xaa, 500_000_000n), utxo(0xbb, 100_000_000n, { index: 7 })], to: RECIPIENT, amount: 250_000_000n, sweep: false }).hex).toBe(built.hex);
  });

  it('pays a type 3 address', () => {
    const to = decodeNebAddress('neb1q0d2gtdmjzd8vpk9pnn0zxvx49s7lynyexvudsph0y0ntx79skqdkpkl0vk');
    const built = buildNebTx({ account: account(), utxos: [utxo(1, 10n ** 9n)], to, amount: 10n ** 8n, sweep: false });
    const tx = parseNebTx(hexToBytes(built.hex));
    expect(tx.outputs[0].lockType).toBe(3);
    expect(encodeNebAddress(tx.outputs[0].lockData, 3)).toBe('neb1q0d2gtdmjzd8vpk9pnn0zxvx49s7lynyexvudsph0y0ntx79skqdkpkl0vk');
  });

  it('folds change of 999 (one output) and keeps 1,000 (two outputs)', () => {
    const amount = 1_000_000n;
    const folded = buildNebTx({ account: account(), utxos: [utxo(1, amount + 10_999n)], to: RECIPIENT, amount, sweep: false });
    expect(parseNebTx(hexToBytes(folded.hex)).outputs.length).toBe(1);
    expect(folded.fee).toBe(10_999n);
    expect(folded.sizeBytes).toBe(177);
    const kept = buildNebTx({ account: account(), utxos: [utxo(1, amount + 11_000n)], to: RECIPIENT, amount, sweep: false });
    expect(parseNebTx(hexToBytes(kept.hex)).outputs.length).toBe(2);
    expect(kept.change).toBe(1_000n);
  });

  it('255 inputs build; needing 256 is too-many-inputs', () => {
    const per = 100_000n;
    const fee255 = nebFeeForSize(nebPaymentSize(255, 2));
    expect(fee255).toBe(34_002n);
    const amount = 255n * per - fee255 - 1_000n;
    const built = buildNebTx({ account: account(), utxos: many(300, per), to: RECIPIENT, amount, sweep: false });
    expect(built.inputs.length).toBe(255);
    expect(built.sizeBytes).toBe(nebPaymentSize(255, 2));
    expect(built.fee).toBe(fee255);
    expect(built.change).toBe(1_000n);
    expect(codeOf(() => buildNebTx({ account: account(), utxos: many(256, per), to: RECIPIENT, amount: 255n * per, sweep: false }))).toBe('too-many-inputs');
    // Not enough even with every coin: insufficient, not too-many.
    expect(codeOf(() => buildNebTx({ account: account(), utxos: many(256, per), to: RECIPIENT, amount: 256n * per, sweep: false }))).toBe('insufficient');
  });

  it('sweep: one output of total - fee, no change', () => {
    const built = buildNebTx({ account: account(), utxos: many(3, 1_000_000n), to: RECIPIENT, amount: 0n, sweep: true });
    const tx = parseNebTx(hexToBytes(built.hex));
    expect(tx.inputs.length).toBe(3);
    expect(tx.outputs.length).toBe(1);
    expect(built.change).toBe(0n);
    expect(built.fee).toBe(10_000n);
    expect(tx.outputs[0].amount).toBe(3_000_000n - 10_000n);
  });

  it('refuses a lock type 2 utxo, a bad recipient, a zeroed account and a mismatched account', () => {
    expect(codeOf(() => buildNebTx({ account: account(), utxos: [utxo(1, 10n ** 9n, { lockType: 2 })], to: RECIPIENT, amount: 10n ** 6n, sweep: false }))).toBe('self-check');
    expect(codeOf(() => buildNebTx({ account: account(), utxos: [utxo(1, 10n ** 9n)], to: { lockType: 2 as 1, lockData: new Uint8Array(32) }, amount: 10n ** 6n, sweep: false }))).toBe('recipient');
    expect(codeOf(() => buildNebTx({ account: account(), utxos: [utxo(1, 10n ** 9n)], to: { lockType: 1, lockData: new Uint8Array(31) }, amount: 10n ** 6n, sweep: false }))).toBe('recipient');
    expect(codeOf(() => buildNebTx({ account: account(), utxos: [utxo(1, 10n ** 9n)], to: RECIPIENT, amount: 0n, sweep: false }))).toBe('amount');
    const zeroed = account();
    zeroNebAccount(zeroed);
    expect(codeOf(() => buildNebTx({ account: zeroed, utxos: [utxo(1, 10n ** 9n)], to: RECIPIENT, amount: 10n ** 6n, sweep: false }))).toBe('self-check');
    const other = nebAccountFromSecret(new Uint8Array(32).fill(1));
    const mixed = { ...account(), lockData: other.lockData, lockHex: other.lockHex };
    expect(codeOf(() => buildNebTx({ account: mixed, utxos: [utxo(1, 10n ** 9n)], to: RECIPIENT, amount: 10n ** 6n, sweep: false }))).toBe('self-check');
    expect(codeOf(() => buildNebTx({ account: account(), utxos: [utxo(1, 10n ** 9n)], to: RECIPIENT, amount: 10n ** 6n, sweep: false, chainIdHex: 'xyz' }))).toBe('self-check');
  });

  it('signs for the chain id it is given (default NEB main)', () => {
    const args = { account: account(), utxos: [utxo(1, 10n ** 9n)], to: RECIPIENT, amount: 10n ** 6n, sweep: false };
    const main = buildNebTx(args);
    expect(buildNebTx({ ...args, chainIdHex: NEB_CHAIN_ID_HEX }).hex).toBe(main.hex);
    const other = buildNebTx({ ...args, chainIdHex: '11'.repeat(32) });
    expect(other.txid).toBe(main.txid);
    expect(other.hex).not.toBe(main.hex);
    expect(() => verifyNebTx(other.hex, spentOf(other))).toThrow(/signature/);
  });
});

describe('verifyNebTx refuses tampering with a built transaction', () => {
  const built = buildNebTx({ account: account(), utxos: [utxo(1, 10n ** 9n), utxo(2, 10n ** 8n)], to: RECIPIENT, amount: 1_050_000_000n, sweep: false });

  it('the untouched transaction verifies', () => {
    expect(built.inputs.length).toBe(2);
    expect(verifyNebTx(built.hex, spentOf(built)).txid).toBe(built.txid);
  });

  it('a flipped signature bit', () => {
    const raw = hexToBytes(built.hex);
    // First input's witness: 1 version + 1 n_in + 32 txid + 4 index + 1 len + 32 pubkey, then the signature.
    raw[1 + 1 + 32 + 4 + 1 + 32 + 10] ^= 0x01;
    expect(() => verifyNebTx(bytesToHex(raw), spentOf(built))).toThrow(/signature/);
  });

  it('a changed output amount (changes the txid, so every signature fails)', () => {
    const tx = parseNebTx(hexToBytes(built.hex));
    tx.outputs[0].amount += 1n;
    const tampered = bytesToHex(serializeNebTx(tx));
    expect(() => verifyNebTx(tampered, spentOf(built))).toThrow(/signature/);
  });

  it('a redirected payment', () => {
    const tx = parseNebTx(hexToBytes(built.hex));
    tx.outputs[0].lockData = new Uint8Array(32).fill(0x42);
    expect(() => verifyNebTx(bytesToHex(serializeNebTx(tx)), spentOf(built))).toThrow(/signature/);
  });

  it('a swapped witness public key', () => {
    const tx = parseNebTx(hexToBytes(built.hex));
    const other = nebAccountFromSecret(new Uint8Array(32).fill(1));
    tx.inputs[0].witness.set(other.publicKey, 0);
    expect(() => verifyNebTx(bytesToHex(serializeNebTx(tx)), spentOf(built))).toThrow(/does not own/);
  });

  it('outputs above inputs', () => {
    const spent = spentOf(built).map((s) => ({ ...s, amount: 1n }));
    expect(() => verifyNebTx(built.hex, spent)).toThrow(NebBuildError);
  });
});
