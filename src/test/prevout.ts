// Served prevouts whose txid is the real hash of the bytes served, so a send
// passes verifyInputAmounts in a test.

import { txid as computeTxid } from '../services/chain/txBuilder';

/** 8-byte little-endian hex of a sats amount. */
function u64le(n: bigint): string {
  let s = '';
  for (let i = 0n; i < 8n; i++) s += Number((n >> (8n * i)) & 0xffn).toString(16).padStart(2, '0');
  return s;
}

/** One raw-tx output as hex: 8-byte nValue + varint scriptLen + scriptPubKey. */
function outputHex(valueSats: bigint, scriptHex: string): string {
  const bytes = scriptHex.length / 2;
  return u64le(valueSats) + bytes.toString(16).padStart(2, '0') + scriptHex;
}

/**
 * A minimal VALID legacy raw tx: 1 (null) input whose prevout hash is `seedHash`
 * (so distinct seeds => distinct txids), then `count` outputs. The output at
 * `valueAt` carries `valueSats` under `scriptHex`; every other output is a 0-value
 * OP_TRUE. Its double-sha256 txid backs a coherent prevout that verifyInputAmounts
 * can fetch, hash, AND now script-check.
 *
 * REAL SHAPE: for an EVR UTXO pass the owning address's P2PKH scriptPubKey (that
 * is what the wallet reconstructs as SignableUtxo.scriptPubKeyHex). For an ASSET
 * UTXO pass valueSats=0 and the OP_EVR_ASSET transfer script (the asset amount
 * lives INSIDE the script; on-chain nValue is 0 — proven live in
 * scripts/verify-utxo-probe.ts).
 */
export function makePrevoutRaw(
  seedHash: string,
  count: number,
  valueAt: number,
  valueSats: bigint,
  scriptHex: string,
): string {
  const seed = /^[0-9a-f]{64}$/i.test(seedHash) ? seedHash : '00'.repeat(32);
  let hex = '02000000' + '01' + seed + '00000000' + '00' + 'ffffffff';
  hex += count.toString(16).padStart(2, '0'); // vout count (varint; count < 253)
  for (let i = 0; i < count; i++) {
    hex += i === valueAt ? outputHex(valueSats, scriptHex) : outputHex(0n, '51');
  }
  return hex + '00000000'; // nLockTime
}

/** Turn caller native-coin UTXOs into coherent ones (real txid = hash of a served
 *  prevout), embedding `p2pkhHex` as the value output's real scriptPubKey and
 *  registering each raw hex in `raws` for blockchain.transaction.get. */
export function coherentUtxos<U extends { tx_hash: string; tx_pos: number; value: number }>(
  utxos: U[],
  raws: Map<string, string>,
  p2pkhHex: string,
): U[] {
  return utxos.map((u) => {
    const raw = makePrevoutRaw(u.tx_hash, u.tx_pos + 1, u.tx_pos, BigInt(u.value), p2pkhHex);
    const id = computeTxid(raw);
    raws.set(id, raw);
    return { ...u, tx_hash: id };
  });
}
