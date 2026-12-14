// Reference implementation of the NEB transaction format, written from
// spec/node.md (github.com/SilasEigen/neb, tag v1.2.0) and checked against
// transactions read from the main network. The wallet engine in
// src/services/chain/neb/ starts from this file.
//
//   node scripts/research/neb.mjs <fixtures.jsonl>
//
// A fixture line: { node: { txid, height, coinbase, size, hex },
//                   index: { fee, inputs: [{ txid, index, amount, lock, locktype }], outputs: [...] } }

import fs from 'node:fs';
import { blake3 } from '@noble/hashes/blake3';
import { sha512 } from '@noble/hashes/sha2';
import { hmac } from '@noble/hashes/hmac';
import { ed25519 } from '@noble/curves/ed25519';
import { bech32m } from '@scure/base';
import { mnemonicToSeedSync } from '@scure/bip39';

export const CHAIN_ID = 'da2f5af7bb4c5e2bcc8d558b2f4f01d4c88557a943e6cff9cd035638fe9439ae';
const enc = new TextEncoder();
const hex = (b) => Buffer.from(b).toString('hex');
const bin = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
const u64 = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return b; };
/** H("tag", parts...): BLAKE3 over the ASCII tag then the parts, no separator. */
export const H = (tag, ...parts) => blake3(cat(enc.encode(tag), ...parts));

export function varint(n) {
  if (n < 0xfd) return Uint8Array.of(n);
  if (n <= 0xffff) return Uint8Array.of(0xfd, n & 0xff, n >> 8);
  if (n <= 0xffffffff) return cat(Uint8Array.of(0xfe), u32(n));
  return cat(Uint8Array.of(0xff), u64(n));
}

/** Parse a transaction. Throws on a non-canonical varint or bytes left over. */
export function parseTx(raw) {
  let o = 0;
  const need = (n) => { if (o + n > raw.length) throw new Error('truncated'); };
  const take = (n) => { need(n); const s = raw.subarray(o, o + n); o += n; return s; };
  const readVarint = () => {
    const first = take(1)[0];
    if (first < 0xfd) return first;
    const dv = (n) => new DataView(take(n).slice().buffer);
    if (first === 0xfd) { const v = dv(2).getUint16(0, true); if (v < 0xfd) throw new Error('non-canonical varint'); return v; }
    if (first === 0xfe) { const v = dv(4).getUint32(0, true); if (v <= 0xffff) throw new Error('non-canonical varint'); return v; }
    const v = dv(8).getBigUint64(0, true); if (v <= 0xffffffffn) throw new Error('non-canonical varint'); return Number(v);
  };
  const version = take(1)[0];
  const nIn = readVarint();
  const inputs = [];
  for (let i = 0; i < nIn; i += 1) {
    const prevTxid = take(32).slice();
    const prevIndex = new DataView(take(4).slice().buffer).getUint32(0, true);
    const witness = take(readVarint()).slice();
    inputs.push({ prevTxid, prevIndex, witness });
  }
  const nOut = readVarint();
  const outputs = [];
  for (let i = 0; i < nOut; i += 1) {
    const amount = new DataView(take(8).slice().buffer).getBigUint64(0, true);
    const lockType = take(1)[0];
    const lockData = take(32).slice();
    outputs.push({ amount, lockType, lockData });
  }
  if (o !== raw.length) throw new Error('bytes left over');
  return { version, inputs, outputs };
}

export function serializeTx(tx, withWitness = true) {
  const parts = [Uint8Array.of(tx.version), varint(tx.inputs.length)];
  for (const i of tx.inputs) {
    parts.push(i.prevTxid, u32(i.prevIndex));
    if (withWitness) parts.push(varint(i.witness.length), i.witness);
  }
  parts.push(varint(tx.outputs.length));
  for (const out of tx.outputs) parts.push(u64(out.amount), Uint8Array.of(out.lockType), out.lockData);
  return cat(...parts);
}

export const isCoinbase = (tx) => tx.inputs.length === 1 && tx.inputs[0].prevIndex === 0xffffffff && tx.inputs[0].prevTxid.every((b) => b === 0);
/** txid: without the witnesses; a coinbase commits to its witness as well. */
export const txid = (tx) => H('txid', serializeTx(tx, isCoinbase(tx)));
export const sighash = (chainId, id, inputIndex, amount, lockType, lockData) =>
  H('sighash', chainId, id, u32(inputIndex), u64(amount), Uint8Array.of(lockType), lockData);

export const lockOfPubkey = (pub) => blake3(pub);
export const addressOfLock = (lockData) => bech32m.encode('neb', bech32m.toWords(lockData), 90);
export const addressOfKeyLock = (lockData) => bech32m.encode('neb', bech32m.toWords(cat(Uint8Array.of(3), lockData)), 90);
/** { lockType, lockData } of an address: 32 bytes = type 1; 0x03 || 32 bytes = type 3. */
export function decodeAddress(address) {
  const { prefix, words } = bech32m.decode(address, 90);
  if (prefix !== 'neb') throw new Error('prefix');
  const data = bech32m.fromWords(words);
  if (data.length === 32) return { lockType: 1, lockData: Uint8Array.from(data) };
  if (data.length === 33 && data[0] === 3) return { lockType: 3, lockData: Uint8Array.from(data.subarray(1)) };
  throw new Error('length');
}

/** SLIP-0010 Ed25519 (hardened only). Returns the 32-byte key = the Ed25519 seed. */
export function slip10Ed25519(seed, path) {
  let I = hmac(sha512, enc.encode('ed25519 seed'), seed);
  let key = I.subarray(0, 32), chain = I.subarray(32);
  for (const index of path) {
    const data = cat(Uint8Array.of(0), key, u32BE((index | 0x80000000) >>> 0));
    I = hmac(sha512, chain, data);
    key = I.subarray(0, 32); chain = I.subarray(32);
  }
  return key.slice();
}
const u32BE = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, false); return b; };
export const NEB_COIN_TYPE = 5129538;   // 0x4E4542, "NEB" in ASCII (the SLIP-44 convention WAN and WAVES use); not registered
export const nebPath = (account) => [44, NEB_COIN_TYPE, account, 0, 0];

/** Build and sign a payment from type 1 outputs of one key. */
export function buildTx({ secret, utxos, to, amount, fee, chainId = bin(CHAIN_ID) }) {
  const pub = ed25519.getPublicKey(secret);
  const myLock = lockOfPubkey(pub);
  const total = utxos.reduce((a, u) => a + u.amount, 0n);
  const change = total - amount - fee;
  if (change < 0n) throw new Error('insufficient');
  const outputs = [{ amount, lockType: to.lockType, lockData: to.lockData }];
  if (change > 0n) outputs.push({ amount: change, lockType: 1, lockData: myLock });
  const tx = { version: 1, inputs: utxos.map((u) => ({ prevTxid: bin(u.txid), prevIndex: u.index, witness: new Uint8Array(0) })), outputs };
  const id = txid(tx);
  tx.inputs.forEach((input, i) => {
    const sig = ed25519.sign(sighash(chainId, id, i, utxos[i].amount, 1, myLock), secret);
    input.witness = cat(pub, sig);
  });
  return { tx, txid: hex(id), raw: serializeTx(tx) };
}

// ------------------------------------------------------------------ check ---
if (process.argv[1] && process.argv[1].endsWith('neb.mjs')) {
  let pass = 0, fail = 0;
  const ok = (name, cond, extra = '') => { if (cond) pass += 1; else { fail += 1; console.log('  FAIL  ' + name + (extra ? '  <- ' + extra : '')); } };
  const chainId = bin(CHAIN_ID);
  const lines = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  let sigs = 0, multisig = 0, ordinary = 0, coinbases = 0;
  for (const { node, index } of lines) {
    const raw = bin(node.hex);
    const tx = parseTx(raw);
    ok(`${node.txid} re-serialises to the same bytes`, hex(serializeTx(tx)) === node.hex);
    ok(`${node.txid} txid`, hex(txid(tx)) === node.txid, hex(txid(tx)));
    ok(`${node.txid} size`, raw.length === node.size);
    ok(`${node.txid} coinbase flag`, isCoinbase(tx) === node.coinbase);
    ok(`${node.txid} outputs equal the node's`, tx.outputs.length === index.outputs.length && tx.outputs.every((o, i) => Number(o.amount) === index.outputs[i].amount && hex(o.lockData) === index.outputs[i].lock && o.lockType === index.outputs[i].locktype));
    if (node.coinbase) { coinbases += 1; continue; }
    ordinary += 1;
    const id = bin(node.txid);
    tx.inputs.forEach((input, i) => {
      const prev = index.inputs.find((p) => p.txid === hex(input.prevTxid) && p.index === input.prevIndex);
      if (!prev) { ok(`${node.txid} input ${i} is known to the index`, false); return; }
      const msg = sighash(chainId, id, i, BigInt(prev.amount), prev.locktype, bin(prev.lock));
      if (prev.locktype === 1) {
        const pub = input.witness.subarray(0, 32), sig = input.witness.subarray(32);
        ok(`${node.txid} input ${i}: 96-byte witness`, input.witness.length === 96);
        ok(`${node.txid} input ${i}: BLAKE3(pubkey) is the lock`, hex(lockOfPubkey(pub)) === prev.lock);
        ok(`${node.txid} input ${i}: the signature verifies for our sighash`, ed25519.verify(sig, msg, pub, { zip215: false }));
        sigs += 1;
      } else if (prev.locktype === 2) {
        const m = input.witness[0], n = input.witness[1];
        const keys = []; for (let k = 0; k < n; k += 1) keys.push(input.witness.subarray(2 + 32 * k, 34 + 32 * k));
        ok(`${node.txid} input ${i}: multisig lock data`, hex(H('multisig', Uint8Array.of(m), Uint8Array.of(n), ...keys)) === prev.lock);
        let o = 2 + 32 * n, good = true;
        for (let s = 0; s < m; s += 1) { const ki = input.witness[o]; good = good && ed25519.verify(input.witness.subarray(o + 1, o + 65), msg, keys[ki], { zip215: false }); o += 65; }
        ok(`${node.txid} input ${i}: ${m} multisig signatures verify`, good && o === input.witness.length);
        multisig += 1;
      }
    });
    const inSum = index.inputs.reduce((a, p) => a + BigInt(p.amount), 0n), outSum = tx.outputs.reduce((a, o) => a + o.amount, 0n);
    ok(`${node.txid} fee`, Number(inSum - outSum) === index.fee);
  }
  console.log(`${lines.length} transactions (${coinbases} coinbase, ${ordinary} ordinary): ${sigs} single-key signatures and ${multisig} multisig inputs verified`);

  // Addresses.
  const lock = bin('f496567d2c1ac9c5da605992210eb6785e1e2476110bf78ea1cc58c55eef196b');
  const a1 = addressOfLock(lock), a3 = addressOfKeyLock(lock);
  ok('type 1 address: neb1, 62 characters, round trip', a1.startsWith('neb1') && a1.length === 62 && hex(decodeAddress(a1).lockData) === hex(lock) && decodeAddress(a1).lockType === 1, a1);
  ok('type 3 address: neb1q, 63 characters, round trip', a3.startsWith('neb1q') && a3.length === 63 && decodeAddress(a3).lockType === 3 && hex(decodeAddress(a3).lockData) === hex(lock), a3);
  console.log('  type 1 ' + a1 + '\n  type 3 ' + a3);

  // SLIP-0010 Ed25519, test vector 1 of the SLIP (seed 000102...0f).
  const s = bin('000102030405060708090a0b0c0d0e0f');
  ok('SLIP-0010 m', hex(slip10Ed25519(s, [])) === '2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7');
  ok("SLIP-0010 m/0'", hex(slip10Ed25519(s, [0])) === '68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3');
  ok("SLIP-0010 m/0'/1'/2'/2'/1000000000'", hex(slip10Ed25519(s, [0, 1, 2, 2, 1000000000])) === '8f94d394a8e8fd6b1bc2f3f49f5c47e385281d5c17e65324b0f62483e37e8793');
  ok('its public key', hex(ed25519.getPublicKey(slip10Ed25519(s, [0, 1, 2, 2, 1000000000]))) === '3c24da049451555d51a7014a37337aa4e12d41e485abccfa46b47dfb2af54b7a');

  // The public test phrase -> account 0 and 1.
  const seed = mnemonicToSeedSync('test test test test test test test test test test test junk');
  for (const account of [0, 1]) {
    const secret = slip10Ed25519(seed, nebPath(account));
    console.log(`  test phrase account ${account}: secret ${hex(secret)} address ${addressOfLock(lockOfPubkey(ed25519.getPublicKey(secret)))}`);
  }
  // Build, then read back with the same checks a node makes.
  const secret = slip10Ed25519(seed, nebPath(0));
  const built = buildTx({ secret, utxos: [{ txid: 'aa'.repeat(32), index: 0, amount: 500000000n }, { txid: 'bb'.repeat(32), index: 7, amount: 100000000n }], to: decodeAddress(a1), amount: 250000000n, fee: 10000n });
  const back = parseTx(built.raw);
  ok('a built payment: 2 inputs, 2 outputs, 351 bytes (218 + 133 for the second input)', back.inputs.length === 2 && back.outputs.length === 2 && built.raw.length === 351, String(built.raw.length));
  ok('its change is total - amount - fee to our own lock', back.outputs[1].amount === 349990000n);
  ok('its signatures verify', back.inputs.every((input, i) => ed25519.verify(input.witness.subarray(32), sighash(chainId, bin(built.txid), i, [500000000n, 100000000n][i], 1, lockOfPubkey(input.witness.subarray(0, 32))), input.witness.subarray(0, 32), { zip215: false })));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
