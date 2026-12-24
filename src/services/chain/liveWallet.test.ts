import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  LiveWalletService,
  BroadcastGatedError,
  encodeSeedSecret,
  decodeSeedSecret,
} from './liveWallet';
import { MemoryStorageAdapter, setStorageForTests, getStorage } from '../storage';
import { ELECTRUM_METHODS } from './network';
import { ELECTRUM_NOT_CONNECTED } from './electrumClient';
import { resetUnansweredCoinSendsForTests } from './unansweredSend';
import { deriveAddress, mnemonicToSeed, decodeWif, addressToHash160, p2pkhScript, addressToScript } from './keys';
import {
  EVRMORE_MAINNET,
  RAVENCOIN_MAINNET,
  BITCOINGOLD_MAINNET,
  BITCOIN_MAINNET,
  BLOCKZERO_MAINNET,
  CHAIN_FEE_POLICIES,
} from './chainParams';
import { FEE_OPTION_TARGET_BLOCKS } from './feePolicy';
import { createVault } from './vault';
import { buildTransferAssetScriptFromHash160 } from './assetScript';
import { verifyMessage } from './message';
import type { ElectrumClient } from './electrumTypes';
import { listingTwice } from '../../test/listingTwice';
import { parseTx } from './verifyUtxo';
import { coherentUtxos, makePrevoutRaw } from '../../test/prevout';
import { txid as computeTxid, estimateTxBytes, estimateSpendVBytes } from './txBuilder';
import { base58check } from '@scure/base';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

/** The index-0 P2PKH scriptPubKey hex for VECTOR_MNEMONIC (owns the test UTXOs). */
async function vectorP2pkhScriptHex(index = 0): Promise<string> {
  const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
  const addr = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, index).address;
  return bytesToHex(p2pkhScript(addressToHash160(addr).hash));
}

/** The index-0 hash160 for VECTOR_MNEMONIC (owns the test asset UTXOs). */
async function vectorHash160(index = 0): Promise<Uint8Array> {
  const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
  const addr = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, index).address;
  return addressToHash160(addr).hash;
}

/** VECTOR_MNEMONIC index-0 P2PKH scriptPubKey hex; populated in beforeAll so the
 *  synchronous fakeClient default embeds the OWNING address's real script (which
 *  verifyInputAmounts now byte-checks for EVR inputs). */
let ANY_P2PKH = '';

const VECTOR_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
// A valid Evrmore address used as a send recipient (any valid E-address works).
const RECIPIENT = 'Ef4EiYqL2C8LN6Y8AcV1shGFv6MV8hHCgF';

/** The address the service MUST derive for VECTOR_MNEMONIC (no passphrase),
 *  computed independently via the keys module — proves service↔keys integration. */
async function expectedWalletAddress(): Promise<string> {
  const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
  return deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 0).address;
}

type Utxo = { tx_hash: string; tx_pos: number; height: number; value: number };

/** Minimal legacy raw-tx parser — just enough to read the outputs (count + value)
 *  of a produced transaction. Inputs use empty-then-signed scriptSigs of varint
 *  length; outputs are value(8) + varint(scriptLen) + script. */
function parseRawTx(rawHex: string): { outputs: { valueSats: bigint }[] } {
  const bytes = new Uint8Array((rawHex.match(/../g) as string[]).map((h) => parseInt(h, 16)));
  let off = 0;
  const readVarint = (): number => {
    const first = bytes[off++];
    if (first < 0xfd) return first;
    if (first === 0xfd) {
      const v = bytes[off] | (bytes[off + 1] << 8);
      off += 2;
      return v;
    }
    if (first === 0xfe) {
      const v = (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0;
      off += 4;
      return v;
    }
    throw new Error('64-bit varint not supported in test parser');
  };
  off += 4; // version
  const numInputs = readVarint();
  for (let i = 0; i < numInputs; i++) {
    off += 36; // outpoint (txid 32 + vout 4)
    const scriptLen = readVarint();
    off += scriptLen + 4; // scriptSig + sequence
  }
  const numOutputs = readVarint();
  const outputs: { valueSats: bigint }[] = [];
  for (let i = 0; i < numOutputs; i++) {
    let v = 0n;
    for (let b = 7; b >= 0; b--) v = (v << 8n) | BigInt(bytes[off + b]);
    off += 8;
    const scriptLen = readVarint();
    off += scriptLen;
    outputs.push({ valueSats: v });
  }
  return { outputs };
}

/** Turn caller ASSET UTXOs into coherent ones the REAL way: nValue=0 and the
 *  OP_EVR_ASSET transfer script (amount encoded in-script) for `assetName` at the
 *  owning `hash160`. Matches how a live asset prevout looks (verify-utxo-probe). */
function coherentAssetUtxos(
  utxos: Utxo[],
  raws: Map<string, string>,
  hash160: Uint8Array,
  assetName: string,
): Utxo[] {
  return utxos.map((u) => {
    const script = bytesToHex(
      buildTransferAssetScriptFromHash160(hash160, assetName, BigInt(u.value)),
    );
    const raw = makePrevoutRaw(u.tx_hash, u.tx_pos + 1, u.tx_pos, 0n, script);
    const id = computeTxid(raw);
    raws.set(id, raw);
    return { ...u, tx_hash: id };
  });
}

function fakeClient(
  utxos: Utxo[],
  p2pkhHex = ANY_P2PKH,
  // coin/kB the server's estimatefee answers with (0.001 = the historical 100
  // sat/byte fixture). Pass a function to script per-call answers or throws.
  feeCoinPerKb: number | (() => number) = 0.001,
): ElectrumClient & { broadcasted: string[] } {
  const broadcasted: string[] = [];
  const raws = new Map<string, string>();
  const coherent = coherentUtxos(utxos, raws, p2pkhHex);
  return {
    broadcasted,
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string, params: unknown[] = []) => {
      if (method === ELECTRUM_METHODS.estimateFee) {
        return (typeof feeCoinPerKb === 'function' ? feeCoinPerKb() : feeCoinPerKb) as never;
      }
      if (method === ELECTRUM_METHODS.listUnspent) {
        const asset = params[1];
        return (asset ? [] : coherent) as never;
      }
      if (method === ELECTRUM_METHODS.txGet) {
        const raw = raws.get(params[0] as string);
        if (!raw) throw new Error(`no prevout for ${String(params[0])}`);
        return raw as never;
      }
      if (method === ELECTRUM_METHODS.txBroadcast) {
        broadcasted.push(params[0] as string);
        return computeTxid(params[0] as string) as never;
      }
      throw new Error(`unexpected method ${method}`);
    },
  };
}

/** Fake client that also serves asset listunspent + asset.get_meta, for asset
 *  sends. Builds asset prevouts the REAL way (nValue=0, amount in the OP_EVR_ASSET
 *  script) for `assetName` owned by the VECTOR_MNEMONIC index-0 address. */
async function assetFakeClient(
  evrUtxos: Utxo[],
  assetUtxos: Utxo[],
  meta: { divisions: number; exists?: boolean },
  assetName: string,
): Promise<ElectrumClient & { broadcasted: string[] }> {
  const broadcasted: string[] = [];
  const raws = new Map<string, string>();
  const p2pkhHex = await vectorP2pkhScriptHex(0);
  const h160 = await vectorHash160(0);
  const coherentEvr = coherentUtxos(evrUtxos, raws, p2pkhHex);
  const coherentAsset = coherentAssetUtxos(assetUtxos, raws, h160, assetName.toUpperCase());
  return {
    broadcasted,
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string, params: unknown[] = []) => {
      if (method === ELECTRUM_METHODS.estimateFee) return 0.001 as never;
      if (method === ELECTRUM_METHODS.listUnspent) {
        return (params[1] ? coherentAsset : coherentEvr) as never;
      }
      if (method === ELECTRUM_METHODS.assetGetMeta) {
        if (meta.exists === false) return {} as never;
        return {
          sats_in_circulation: 103389600000000,
          divisions: meta.divisions,
          reissuable: true,
          has_ipfs: false,
        } as never;
      }
      if (method === ELECTRUM_METHODS.txGet) {
        const raw = raws.get(params[0] as string);
        if (!raw) throw new Error(`no prevout for ${String(params[0])}`);
        return raw as never;
      }
      if (method === ELECTRUM_METHODS.txBroadcast) {
        broadcasted.push(params[0] as string);
        return computeTxid(params[0] as string) as never;
      }
      throw new Error(`unexpected method ${method}`);
    },
  };
}

beforeAll(async () => {
  ANY_P2PKH = await vectorP2pkhScriptHex(0);
});

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
});

describe('LiveWalletService', () => {
  it('creates a wallet, returns a valid mnemonic, and re-unlocks it', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    expect(await svc.exists()).toBe(false);
    const { mnemonic } = await svc.create('pw-strong-1');
    expect(mnemonic.split(' ').length).toBe(12);
    expect(await svc.exists()).toBe(true);
    expect(svc.isUnlocked()).toBe(true);
    const addr = svc.getAddress(0);
    expect(addr.startsWith('E')).toBe(true);

    const svc2 = new LiveWalletService(fakeClient([]));
    expect(await svc2.unlock('pw-strong-1')).toBe(true);
    expect(svc2.getAddress(0)).toBe(addr);
  });

  it('derives the address the keys module derives for the same mnemonic', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    await svc.import(VECTOR_MNEMONIC, 'pw');
    expect(svc.getAddress(0)).toBe(await expectedWalletAddress());
  });

  it('rejects an invalid mnemonic and a wrong unlock password', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    await expect(svc.import('not a valid phrase at all', 'pw')).rejects.toThrow();
    await svc.import(VECTOR_MNEMONIC, 'right-pw');
    const svc2 = new LiveWalletService(fakeClient([]));
    expect(await svc2.unlock('wrong-pw')).toBe(false);
    expect(svc2.isUnlocked()).toBe(false);
  });

  it('a bitcoingold-mainnet wallet derives bcg1 segwit addresses and builds a WITNESS-signed send', async () => {
    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    const own = deriveAddress(seed, BITCOINGOLD_MAINNET, 0, 0, 0);
    // Native segwit: BIP84 purpose and a bech32 receive address, not base58.
    expect(own.path).toBe("m/84'/18888'/0'/0/0");
    expect(own.address.startsWith('bcg1')).toBe(true);

    // The wallet's own UTXOs pay to its P2WPKH script, so the builder must take
    // the BIP143 path for them. Using the P2PKH script here would be the bug.
    const ownScriptHex = bytesToHex(addressToScript(own.address));
    const client = fakeClient(
      [{ tx_hash: 'b'.repeat(64), tx_pos: 0, height: 14000, value: 500_000_000 }],
      ownScriptHex,
    );
    const svc = new LiveWalletService(client);
    await svc.import(VECTOR_MNEMONIC, 'pw', 'bitcoingold-mainnet', 'BTGS wallet');
    expect(svc.network()).toBe('bitcoingold-mainnet');
    expect(svc.getAddress(0)).toBe(own.address);

    // Send to another bech32 address on the same chain.
    const recipient = deriveAddress(seed, BITCOINGOLD_MAINNET, 0, 0, 1).address;
    expect(recipient.startsWith('bcg1')).toBe(true);
    const plan = await svc.buildEvrSend(recipient, 100_000_000n);

    // BIP144 marker+flag (0x00 0x01) sits right after the 4-byte version, so a
    // segwit-signed tx has '0001' at hex offset 8. Its absence would mean the
    // witness was dropped and the transaction is unspendable.
    expect(plan.built.rawHex.slice(8, 12)).toBe('0001');
    // txid is over the STRIPPED serialization, wtxid over the full one.
    expect(plan.built.wtxid).toBeDefined();
    expect(plan.built.txid).not.toBe(plan.built.wtxid);
    // Segwit discount: vsize must be below the raw byte count.
    expect(plan.built.virtualSize).toBeLessThan(plan.built.rawHex.length / 2);
    expect(plan.feeSats).toBeGreaterThan(0n);
    expect(client.broadcasted).toHaveLength(0);

    // A chain with no asset protocol must refuse to build an asset transfer
    // rather than emit a script its consensus cannot understand.
    await expect(svc.buildAssetSend(recipient, 'ANYTHING', 1n)).rejects.toThrow(
      'assets-not-supported',
    );

    // Cross-chain recipients stay rejected: an Evrmore address is not spendable here.
    const evrAddr = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 0).address;
    await expect(svc.buildEvrSend(evrAddr, 1_000n)).rejects.toThrow('unsupported-address-type');
  });

  it('a blockzero-mainnet wallet derives bz1q addresses at its own path and builds a WITNESS-signed send', async () => {
    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    const own = deriveAddress(seed, BLOCKZERO_MAINNET, 0, 0, 0);
    expect(own.path).toBe("m/84'/1112297306'/0'/0/0");
    expect(own.address.startsWith('bz1q')).toBe(true);

    const ownScriptHex = bytesToHex(addressToScript(own.address));
    const client = fakeClient(
      [{ tx_hash: 'c'.repeat(64), tx_pos: 0, height: 26000, value: 500_000_000 }],
      ownScriptHex,
    );
    const svc = new LiveWalletService(client);
    await svc.import(VECTOR_MNEMONIC, 'pw', 'blockzero-mainnet', 'BLOZ wallet');
    expect(svc.network()).toBe('blockzero-mainnet');
    expect(svc.getAddress(0)).toBe(own.address);

    const recipient = deriveAddress(seed, BLOCKZERO_MAINNET, 0, 0, 1).address;
    const plan = await svc.buildEvrSend(recipient, 100_000_000n);
    expect(plan.built.rawHex.slice(8, 12)).toBe('0001');
    expect(plan.built.txid).not.toBe(plan.built.wtxid);
    expect(plan.feeSats).toBeGreaterThan(0n);
    expect(client.broadcasted).toHaveLength(0);

    await expect(svc.buildAssetSend(recipient, 'ANYTHING', 1n)).rejects.toThrow('assets-not-supported');
    // A BitcoinGold address is not payable from Block Zero, and the reverse.
    const btgsAddr = deriveAddress(seed, BITCOINGOLD_MAINNET, 0, 0, 0).address;
    await expect(svc.buildEvrSend(btgsAddr, 1_000n)).rejects.toThrow('unsupported-address-type');
  });

  it('builds + signs a real EVR send from synthetic UTXOs (no broadcast)', async () => {
    const client = fakeClient([{ tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1900000, value: 100_000_000 }]);
    const svc = new LiveWalletService(client);
    await svc.import(VECTOR_MNEMONIC, 'pw');
    const plan = await svc.buildEvrSend(RECIPIENT, 40_000_000n);
    expect(plan.built.rawHex).toMatch(/^02000000/);
    expect(plan.built.txid).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.feeSats).toBeGreaterThan(0n);
    expect(client.broadcasted).toHaveLength(0);
  });

  it('Max send: estimateMaxEvr then buildEvrSend(maxSats) succeeds with NO change output', async () => {
    // The "Max" flow: estimate the sendable max (total − 1-output fee), fill that
    // amount, and build. Before the send-max fallback this always failed with
    // insufficient-funds because selectCoins budgeted for a change output.
    const total = 100_000_000n; // 1 EVR in a single UTXO
    const client = fakeClient([{ tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1900000, value: Number(total) }]);
    const svc = new LiveWalletService(client);
    await svc.import(VECTOR_MNEMONIC, 'pw');

    const est = await svc.estimateMaxEvr();
    expect(est.totalSats).toBe(total);
    expect(est.maxSats).toBe(total - est.feeSats);
    expect(est.maxSats).toBeGreaterThan(0n);

    const plan = await svc.buildEvrSend(RECIPIENT, est.maxSats);

    // The built tx spends the whole input into ONE recipient output — no change.
    const parsed = parseRawTx(plan.built.rawHex);
    expect(parsed.outputs.length).toBe(1);
    expect(parsed.outputs[0].valueSats).toBe(est.maxSats);

    // The realized fee equals the Max estimate, and in == out + fee.
    expect(plan.feeSats).toBe(est.feeSats);
    expect(est.maxSats + plan.feeSats).toBe(total);
    expect(client.broadcasted).toHaveLength(0);
  });

  it('counts a coin listed twice once: Max is what the wallet has, and names each coin once', async () => {
    const coins = [70_000_000, 30_000_000].map((value, i) => ({ tx_hash: String(i + 1).repeat(64), tx_pos: 0, height: 1900000, value }));
    const svc = new LiveWalletService(listingTwice(fakeClient(coins)));
    await svc.import(VECTOR_MNEMONIC, 'pw');

    const est = await svc.estimateMaxEvr();
    expect(est.totalSats).toBe(100_000_000n);
    const plan = await svc.buildEvrSend(RECIPIENT, est.maxSats);
    const spent = parseTx(plan.built.rawHex).inputs.map((input) => `${input.txid}:${input.vout}`);
    expect(spent).toHaveLength(2);
    expect(new Set(spent).size).toBe(2);
    expect(est.maxSats + plan.feeSats).toBe(100_000_000n);
  });

  it('counts an asset coin listed twice once: all of it is sent with each coin named once', async () => {
    const amounts = [7_00000000, 3_00000000];
    const coins = amounts.map((value, i) => ({ tx_hash: String(i + 1).repeat(64), tx_pos: 0, height: 1900000, value }));
    const fee = [{ tx_hash: 'f'.repeat(64), tx_pos: 0, height: 1900000, value: 500_000_000 }];
    const svc = new LiveWalletService(listingTwice(await assetFakeClient(fee, coins, { divisions: 8 }, 'SATORI')));
    await svc.import(VECTOR_MNEMONIC, 'pw');

    const plan = await svc.buildAssetSend(RECIPIENT, 'SATORI', 10_00000000n);
    const spent = parseTx(plan.built.rawHex).inputs.map((input) => `${input.txid}:${input.vout}`);
    // The two of the asset and the one of EVR that pays the fee.
    expect(spent).toHaveLength(3);
    expect(new Set(spent).size).toBe(3);
  });

  it('caps the fee against a hostile Electrum estimatefee (prevents a drain)', async () => {
    // A malicious/MITM'd server returns an absurd estimatefee (EVR/kB) trying to
    // make the fee eat the whole 10 EVR balance. The rate cap must bound the real
    // fee to the EVR policy ceiling and return the change to us — not absorb it.
    const raws = new Map<string, string>();
    const utxos = coherentUtxos(
      [{ tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1, value: 1_000_000_000 }], // 10 EVR (honest)
      raws,
      await vectorP2pkhScriptHex(0),
    );
    const hostile: ElectrumClient = {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      request: async (method: string, params: unknown[] = []) => {
        if (method === ELECTRUM_METHODS.estimateFee) return 100000 as never; // 100000 EVR/kB (insane)
        if (method === ELECTRUM_METHODS.listUnspent) {
          return (params[1] ? [] : utxos) as never;
        }
        if (method === ELECTRUM_METHODS.txGet) {
          const raw = raws.get(params[0] as string);
          if (!raw) throw new Error(`no prevout for ${String(params[0])}`);
          return raw as never;
        }
        throw new Error(`unexpected ${method}`);
      },
    };
    const svc = new LiveWalletService(hostile);
    await svc.import(VECTOR_MNEMONIC, 'pw');
    const plan = await svc.buildEvrSend(RECIPIENT, 100_000_000n); // send 1 EVR
    // The fee is EXACTLY the EVR policy ceiling (10_000 sat/byte, measured-data
    // headroom over the 1000 relay floor) × the 1-in/2-out tx size — ~0.023 EVR,
    // NOT the ~9 EVR the hostile rate asked for. Change came back to us.
    const evrCeiling = CHAIN_FEE_POLICIES['evrmore-mainnet'].ceilingSatPerByte;
    expect(plan.feeSats).toBe(evrCeiling * BigInt(estimateTxBytes(1, 2)));
    expect(plan.feeSats).toBeLessThan(10_000_000n); // < 0.1 EVR, vs the 10 EVR balance
  });

  it('rejects an EVR amount of 0 or less', async () => {
    const svc = new LiveWalletService(fakeClient([{ tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1, value: 100_000_000 }]));
    await svc.import(VECTOR_MNEMONIC, 'pw');
    await expect(svc.buildEvrSend(RECIPIENT, 0n)).rejects.toThrow('invalid-amount');
    await expect(svc.buildEvrSend(RECIPIENT, -5n)).rejects.toThrow('invalid-amount');
  });

  it('enforces the broadcast gate', async () => {
    const client = fakeClient([{ tx_hash: 'b'.repeat(64), tx_pos: 1, height: 1900000, value: 100_000_000 }]);
    const svc = new LiveWalletService(client);
    await svc.import(VECTOR_MNEMONIC, 'pw');
    const plan = await svc.buildEvrSend(RECIPIENT, 10_000_000n);

    await expect(svc.broadcast(plan.built.rawHex)).rejects.toBeInstanceOf(BroadcastGatedError);
    expect(client.broadcasted).toHaveLength(0);

    svc.allowBroadcast = true;
    const txid = await svc.broadcast(plan.built.rawHex);
    expect(txid).toBe(plan.built.txid);
    expect(client.broadcasted).toEqual([plan.built.rawHex]);
  });

  describe('broadcast outcome verification', () => {
    // A send left unanswered is held for its wallet: never from one test into the next.
    beforeEach(() => resetUnansweredCoinSendsForTests());

    // Arbitrary but well-formed hex; broadcast() only hashes it locally (txid)
    // and hands it to the server — its transactional validity is irrelevant here.
    const RAW_HEX = '0200000001' + 'ab'.repeat(60);
    const EXPECTED_TXID = computeTxid(RAW_HEX);
    /** What a press is told when no server said what became of its bytes: the words Base has. */
    const NOT_KNOWN_YET =
      'Evrmore did not answer, so it is not known yet whether this was sent. Press again to check. It cannot be sent twice.';

    /** A minimal ElectrumClient whose txBroadcast/txGet behaviour is fully
     *  scripted, so each test can exercise a specific outcome path without
     *  needing a real wallet/UTXO set (broadcast() never touches those). */
    function outcomeClient(opts: {
      broadcastError?: Error;
      /** What the server ANSWERS on a successful broadcast. Omit for an honest
       *  server (the txid it computed from the bytes we sent it). */
      broadcastAnswer?: unknown;
      /** How many leading txGet calls throw "not found" before it succeeds.
       *  Omit to always throw (never confirms). */
      txGetSucceedsOnCall?: number;
    }): ElectrumClient & { broadcastCalls: string[]; txGetCalls: string[] } {
      const broadcastCalls: string[] = [];
      const txGetCalls: string[] = [];
      return {
        broadcastCalls,
        txGetCalls,
        connect: async () => {},
        isConnected: () => true,
        endpoint: () => 'wss://fake',
        close: () => {},
        request: async (method: string, params: unknown[] = []) => {
          if (method === ELECTRUM_METHODS.txBroadcast) {
            broadcastCalls.push(params[0] as string);
            if (opts.broadcastError) throw opts.broadcastError;
            if ('broadcastAnswer' in opts) return opts.broadcastAnswer as never;
            return computeTxid(params[0] as string) as never;
          }
          if (method === ELECTRUM_METHODS.txGet) {
            txGetCalls.push(params[0] as string);
            const succeedsOn = opts.txGetSucceedsOnCall;
            if (succeedsOn !== undefined && txGetCalls.length >= succeedsOn) {
              return '02000000...' as never; // raw hex; broadcast() only cares that this resolved
            }
            throw new Error('Electrum error: no such transaction (code 2)');
          }
          throw new Error(`unexpected method ${method}`);
        },
      };
    }

    it('(a) success path is unchanged: no polling on a clean broadcast', async () => {
      const client = outcomeClient({});
      const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1, 1, 1] });
      svc.allowBroadcast = true;
      const txid = await svc.broadcast(RAW_HEX);
      expect(txid).toBe(EXPECTED_TXID);
      expect(client.broadcastCalls).toEqual([RAW_HEX]);
      expect(client.txGetCalls).toHaveLength(0); // no outcome check needed
    });

    it('(b) a clean code-1 rejection is rethrown immediately, with NO polling', async () => {
      const rejection = new Error(
        'Electrum error: the transaction was rejected by network rules.\n\ndust output (code 1)',
      );
      const client = outcomeClient({ broadcastError: rejection });
      const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1, 1, 1] });
      svc.allowBroadcast = true;
      await expect(svc.broadcast(RAW_HEX)).rejects.toBe(rejection);
      expect(client.txGetCalls).toHaveLength(0); // definitively "not sent" — never polls
    });

    it('(c) a -32603 crash followed by transaction.get finding the tx resolves with the txid', async () => {
      const crash = new Error('Electrum error: internal server error (code -32603)');
      // Confirms on the 2nd poll attempt: not found once, then found.
      const client = outcomeClient({ broadcastError: crash, txGetSucceedsOnCall: 2 });
      const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1, 1, 1, 1] });
      svc.allowBroadcast = true;
      const txid = await svc.broadcast(RAW_HEX);
      // The send actually worked — resolves with success, not an error.
      expect(txid).toBe(EXPECTED_TXID);
      expect(client.txGetCalls.length).toBeGreaterThanOrEqual(2);
    });

    it('(d) a -32603 crash whose tx never appears is not known yet after the attempts, never "not sent"', async () => {
      const crash = new Error('Electrum error: internal server error (code -32603)');
      // txGetSucceedsOnCall omitted: transaction.get always throws "not found".
      const client = outcomeClient({ broadcastError: crash });
      const delays = [1, 1, 1, 1, 1, 1, 1, 1]; // 8 attempts, matching the production count
      const svc = new LiveWalletService(client, { broadcastPollDelaysMs: delays });
      svc.allowBroadcast = true;
      await expect(svc.broadcast(RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
      expect(client.txGetCalls).toHaveLength(delays.length);
    });

    it('(e) the poll looks up the LOCALLY computed txid, never one from the server', async () => {
      const crash = new Error('Electrum error: internal server error (code -32603)');
      const client = outcomeClient({ broadcastError: crash, txGetSucceedsOnCall: 1 });
      const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
      svc.allowBroadcast = true;
      await svc.broadcast(RAW_HEX);
      expect(client.txGetCalls).toEqual([EXPECTED_TXID]);
      expect(EXPECTED_TXID).toBe(computeTxid(RAW_HEX)); // sanity: matches the raw hex's real hash
    });

    it('a timeout/connection-drop style error is also treated as UNKNOWN (polls, then confirms)', async () => {
      const dropped = new Error('WebSocket closed with request pending');
      const client = outcomeClient({ broadcastError: dropped, txGetSucceedsOnCall: 1 });
      const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
      svc.allowBroadcast = true;
      const txid = await svc.broadcast(RAW_HEX);
      expect(txid).toBe(EXPECTED_TXID);
    });

    // The server's ANSWER is not evidence either. A hostile (or buggy) server
    // can swallow the transaction and reply with a plausible-looking txid; the
    // user would then see a "sent" transaction and an id that is not theirs.
    // The answer is therefore only ever a shortcut for "no check needed" — it
    // is never what gets returned.
    describe('the answer must name the transaction we signed', () => {
      /** A well-formed txid that is NOT ours: the local one with its first two
       *  characters swapped for a value they cannot already be. */
      const OTHER_TXID = (EXPECTED_TXID[0] === 'a' ? 'b' : 'a') + EXPECTED_TXID.slice(1);

      it('(f) an honest answer returns the local txid with NO polling', async () => {
        const client = outcomeClient({});
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1, 1, 1] });
        svc.allowBroadcast = true;
        expect(await svc.broadcast(RAW_HEX)).toBe(EXPECTED_TXID);
        expect(client.txGetCalls).toHaveLength(0);
      });

      it('(g) an honest answer in a different case, or padded, is still a match', async () => {
        const client = outcomeClient({ broadcastAnswer: `  ${EXPECTED_TXID.toUpperCase()}\n` });
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1, 1, 1] });
        svc.allowBroadcast = true;
        expect(await svc.broadcast(RAW_HEX)).toBe(EXPECTED_TXID);
        expect(client.txGetCalls).toHaveLength(0);
      });

      it('(h) a DIFFERENT txid is checked on chain, and the LOCAL txid is what comes back', async () => {
        const client = outcomeClient({ broadcastAnswer: OTHER_TXID, txGetSucceedsOnCall: 1 });
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1, 1, 1] });
        svc.allowBroadcast = true;
        const txid = await svc.broadcast(RAW_HEX);
        expect(txid).toBe(EXPECTED_TXID);
        expect(txid).not.toBe(OTHER_TXID);
        // It looked up OUR transaction, never the one the server named.
        expect(client.txGetCalls).toEqual([EXPECTED_TXID]);
      });

      it('(i) a DIFFERENT txid whose tx never appears is not known yet', async () => {
        const delays = [1, 1, 1];
        const client = outcomeClient({ broadcastAnswer: OTHER_TXID });
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: delays });
        svc.allowBroadcast = true;
        await expect(svc.broadcast(RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
        expect(client.txGetCalls).toHaveLength(delays.length);
      });

      it('(j) an answer that is not a txid at all is a mismatch too', async () => {
        for (const answer of ['ok', '', 'success', EXPECTED_TXID.slice(0, 63), 42, null]) {
          const client = outcomeClient({ broadcastAnswer: answer, txGetSucceedsOnCall: 1 });
          const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
          svc.allowBroadcast = true;
          expect(await svc.broadcast(RAW_HEX)).toBe(EXPECTED_TXID);
          expect(client.txGetCalls).toEqual([EXPECTED_TXID]);
        }
      });
    });

    // The same press may never pay twice. After a send whose fate is not known, the next one first
    // hands the SAME bytes over again and asks for their txid; nothing new goes out before that.
    describe('a send whose answer was lost', () => {
      /** The next plan: other coins, so other bytes and another txid. */
      const RAW_HEX_2 = '0200000001' + 'cd'.repeat(60);
      const TXID_2 = computeTxid(RAW_HEX_2);

      const DIED = new Error('Electrum error: internal server error (code -32603)');
      const NO_REPLY = new Error('request timeout after 15000ms (blockchain.transaction.broadcast)');
      const NO_NETWORK = new Error(ELECTRUM_NOT_CONNECTED);
      const NOT_FOUND = new Error('Electrum error: no such transaction (code 2)');
      const rejected = (why: string) =>
        new Error(`Electrum error: the transaction was rejected by network rules.\n\n${why}\n[${RAW_HEX}] (code 1)`);
      const IN_MEMPOOL = rejected('txn-already-in-mempool');
      const IN_CHAIN = rejected('Transaction already in block chain');
      const REFUSED = rejected('bad-txns-inputs-missingorspent');

      const LAST_WENT = 'Your last transaction on Evrmore was sent. Check Activity before you send another.';
      const LAST_NOT_KNOWN =
        'It is not known yet whether your last transaction on Evrmore was sent. Nothing else can be sent from this account until it is. Try again in a moment.';

      /** A server scripted call by call. `handOvers`: what each hand-over of bytes answers in turn
       *  (null, or past the end: taken; a string: taken, it says, under that txid). `lookUps`: what each lookup of a txid answers in turn (null:
       *  found; past the end: the last one again). */
      function lostClient(
        handOvers: Array<Error | string | null>,
        lookUps: Array<Error | null>,
      ): ElectrumClient & { broadcastCalls: string[]; txGetCalls: string[]; used: boolean } {
        const broadcastCalls: string[] = [];
        const txGetCalls: string[] = [];
        const client = {
          broadcastCalls,
          txGetCalls,
          /** While true, every address asked about has history. */
          used: false,
          connect: async () => {},
          isConnected: () => true,
          endpoint: () => 'wss://fake',
          close: () => {},
          request: async (method: string, params: unknown[] = []) => {
            if (method === ELECTRUM_METHODS.txBroadcast) {
              const answer = handOvers[broadcastCalls.length] ?? null;
              broadcastCalls.push(params[0] as string);
              if (answer instanceof Error) throw answer;
              return (answer ?? computeTxid(params[0] as string)) as never;
            }
            if (method === ELECTRUM_METHODS.txGet) {
              const answer = lookUps[Math.min(txGetCalls.length, lookUps.length - 1)] ?? null;
              txGetCalls.push(params[0] as string);
              if (answer) throw answer;
              return '02000000...' as never;
            }
            if (method === ELECTRUM_METHODS.getHistory) return (client.used ? [{ tx_hash: 'ab'.repeat(32), height: 1 }] : []) as never;
            throw new Error(`unexpected method ${method}`);
          },
        };
        return client;
      }

      /** One press of Send: armed, then broadcast. */
      const press = (svc: LiveWalletService, rawHex: string) => {
        svc.allowBroadcast = true;
        return svc.broadcast(rawHex);
      };

      for (const [where, already] of [['mempool', IN_MEMPOOL], ['block chain', IN_CHAIN]] as const) {
        it(`the server takes it and dies, then says "already in ${where}": the same press succeeds with that one txid`, async () => {
          const client = lostClient([DIED, already], [NOT_FOUND]);
          const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1, 1] });
          await expect(press(svc, RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
          expect(await press(svc, RAW_HEX)).toBe(EXPECTED_TXID);
          expect(client.broadcastCalls).toEqual([RAW_HEX, RAW_HEX]);
          // Its fate is known: the next send goes as any other.
          expect(await press(svc, RAW_HEX_2)).toBe(TXID_2);
          expect(client.broadcastCalls).toEqual([RAW_HEX, RAW_HEX, RAW_HEX_2]);
        });
      }

      it('a first hand-over answered "already in mempool" is out, not refused', async () => {
        const svc = new LiveWalletService(lostClient([IN_MEMPOOL], [NOT_FOUND]), { broadcastPollDelaysMs: [1] });
        expect(await press(svc, RAW_HEX)).toBe(EXPECTED_TXID);
      });

      it('"already in the mempool" said of another transaction (an asset name taken) is a refusal of this one', async () => {
        const taken = rejected('Asset with this name is already in the mempool');
        const client = lostClient([taken], [NOT_FOUND]);
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
        await expect(press(svc, RAW_HEX)).rejects.toBe(taken);
        expect(client.txGetCalls).toHaveLength(0);
      });

      it('the network gone through the whole poll is never "not sent", and nothing new goes out while it is gone', async () => {
        const client = lostClient([NO_REPLY, NO_NETWORK, NO_NETWORK], [NO_NETWORK]);
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1, 1, 1] });
        await expect(press(svc, RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
        // Pressed again with the network still gone: still not known, in the same words.
        await expect(press(svc, RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
        // Another payment: refused with why, and its bytes never leave.
        await expect(press(svc, RAW_HEX_2)).rejects.toThrow(LAST_NOT_KNOWN);
        expect(client.broadcastCalls).toEqual([RAW_HEX, RAW_HEX, RAW_HEX]);
      });

      it('the same payment asked again on a new plan (the first one\'s coins gone from the list) is told once that the last one went, never called sent', async () => {
        // The second hand-over of the first bytes is refused (their coins are spent, by them), and the
        // lookup knows their txid: out.
        const client = lostClient([DIED, REFUSED], [NOT_FOUND, null]);
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
        await expect(press(svc, RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
        // Other bytes are another press, whoever they pay: it may be a second payment, meant as one.
        await expect(press(svc, RAW_HEX_2)).rejects.toThrow(LAST_WENT);
        expect(client.broadcastCalls).toEqual([RAW_HEX, RAW_HEX]);
        // Told once. Pressed again, it is the person's choice and goes.
        expect(await press(svc, RAW_HEX_2)).toBe(TXID_2);
        expect(client.broadcastCalls).toEqual([RAW_HEX, RAW_HEX, RAW_HEX_2]);
      });

      it('refused, and the lookup answers with an error that is not "no such transaction": not known, never "not sent"', async () => {
        const client = lostClient([DIED, REFUSED], [NOT_FOUND, DIED]);
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
        await expect(press(svc, RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
        await expect(press(svc, RAW_HEX_2)).rejects.toThrow(LAST_NOT_KNOWN);
        expect(client.broadcastCalls).toEqual([RAW_HEX, RAW_HEX]);
      });

      it('refused by a server that answered, with no trace of its txid: dropped, and the new one goes', async () => {
        const client = lostClient([DIED, REFUSED], [NOT_FOUND]);
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
        await expect(press(svc, RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
        expect(await press(svc, RAW_HEX_2)).toBe(TXID_2);
        expect(client.broadcastCalls).toEqual([RAW_HEX, RAW_HEX, RAW_HEX_2]);
      });

      it('refused, but the lookup could not ask: not dropped, and nothing new goes out', async () => {
        const client = lostClient([DIED, REFUSED], [NOT_FOUND, NO_NETWORK]);
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
        await expect(press(svc, RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
        await expect(press(svc, RAW_HEX_2)).rejects.toThrow(LAST_NOT_KNOWN);
        expect(client.broadcastCalls).toEqual([RAW_HEX, RAW_HEX]);
      });

      it('the second hand-over dies as the first did, and the lookup knows no such txid: not known, never "not sent"', async () => {
        // No refusal, so "no trace" is no answer: the bytes may be on their way from either hand-over.
        const client = lostClient([DIED, DIED], [NOT_FOUND]);
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
        await expect(press(svc, RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
        await expect(press(svc, RAW_HEX_2)).rejects.toThrow(LAST_NOT_KNOWN);
        expect(client.broadcastCalls).toEqual([RAW_HEX, RAW_HEX]);
      });

      it('the second hand-over is answered with another txid than ours: not sent on its word, the lookup decides', async () => {
        const client = lostClient([DIED, TXID_2, TXID_2], [NOT_FOUND, NOT_FOUND, null]);
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
        await expect(press(svc, RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
        // The lookup knows no such txid: the server's word is not taken for "sent".
        await expect(press(svc, RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
        // The lookup finds it: out, under OUR txid.
        expect(await press(svc, RAW_HEX)).toBe(EXPECTED_TXID);
        expect(client.txGetCalls).toEqual([EXPECTED_TXID, EXPECTED_TXID, EXPECTED_TXID]);
      });

      it('refused outright stays a plain refusal: nothing is held, and those bytes are not handed over again', async () => {
        const client = lostClient([REFUSED], [NOT_FOUND]);
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
        await expect(press(svc, RAW_HEX)).rejects.toBe(REFUSED);
        expect(client.txGetCalls).toHaveLength(0);
        expect(await press(svc, RAW_HEX_2)).toBe(TXID_2);
        expect(client.broadcastCalls).toEqual([RAW_HEX, RAW_HEX_2]);
      });

      it('the next account of the same words is not held up', async () => {
        const client = lostClient([DIED], [NOT_FOUND]);
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
        await svc.import(VECTOR_MNEMONIC, 'pw');
        await expect(press(svc, RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
        // The first account has history, so the next one may be added: it becomes the open one.
        client.used = true;
        expect((await svc.addUtxoAccount()).account).toBe(1);
        client.used = false;
        expect(await press(svc, RAW_HEX_2)).toBe(TXID_2);
        expect(client.broadcastCalls).toEqual([RAW_HEX, RAW_HEX_2]);
      });

      it('the same words on another chain are not held up', async () => {
        const client = lostClient([DIED], [NOT_FOUND]);
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
        await svc.import(VECTOR_MNEMONIC, 'pw');
        await expect(press(svc, RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
        await svc.import(VECTOR_MNEMONIC, 'pw', 'bitcoin-mainnet');
        expect(await press(svc, RAW_HEX_2)).toBe(TXID_2);
        expect(client.broadcastCalls).toEqual([RAW_HEX, RAW_HEX_2]);
      });

      it('another wallet is not held up', async () => {
        const client = lostClient([DIED], [NOT_FOUND]);
        const svc = new LiveWalletService(client, { broadcastPollDelaysMs: [1] });
        await expect(press(svc, RAW_HEX)).rejects.toThrow(NOT_KNOWN_YET);
        // Another wallet becomes the open one: its send owes the first wallet's nothing.
        await svc.import(VECTOR_MNEMONIC, 'pw');
        expect(await press(svc, RAW_HEX_2)).toBe(TXID_2);
        expect(client.broadcastCalls).toEqual([RAW_HEX, RAW_HEX_2]);
      });
    });
  });

  it('throws insufficient-funds when there are no UTXOs', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    await svc.import(VECTOR_MNEMONIC, 'pw');
    await expect(svc.buildEvrSend(RECIPIENT, 5_000_000n)).rejects.toThrow('insufficient-funds');
  });

  it('builds + signs an asset (SATORIEVR) transfer with asset change and an EVR fee', async () => {
    const evrUtxos = [{ tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1900000, value: 100_000_000 }];
    // 500 SATORIEVR held (× 1e8 base units); send 100, expect 400 asset change.
    const assetUtxos = [{ tx_hash: 'c'.repeat(64), tx_pos: 1, height: 1900000, value: 50_000_000_000 }];
    const client = await assetFakeClient(evrUtxos, assetUtxos, { divisions: 8 }, 'SATORIEVR');
    const svc = new LiveWalletService(client);
    await svc.import(VECTOR_MNEMONIC, 'pw');

    const plan = await svc.buildAssetSend(RECIPIENT, 'SATORIEVR', 10_000_000_000n); // 100 SATORIEVR
    expect(plan.assetName).toBe('SATORIEVR');
    expect(plan.assetDecimals).toBe(8);
    expect(plan.built.rawHex).toMatch(/^02000000/);
    expect(plan.built.txid).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.feeSats).toBeGreaterThan(0n);
    // The asset transfer marker "evrt" (hex 65767274) must appear in the tx.
    expect(plan.built.rawHex).toContain('65767274');
    expect(client.broadcasted).toHaveLength(0);
  });

  it('rejects an asset send when the server OVER-REPORTS the asset UTXO amount (anti-drain)', async () => {
    // The wallet needs 100 SATORIEVR. The server LIES that a single UTXO holds 100
    // (10_000_000_000 base units), but the authentic prevout's OP_EVR_ASSET script
    // encodes only 10 (1_000_000_000). Coin selection would trust the lie, under-
    // fund the send, and (post-broadcast) the tx would be invalid / lose value —
    // the asset-script binding must catch the amount mismatch and abort.
    const evrUtxos = [{ tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1900000, value: 100_000_000 }];
    const raws = new Map<string, string>();
    const p2pkhHex = await vectorP2pkhScriptHex(0);
    const h160 = await vectorHash160(0);
    const coherentEvr = coherentUtxos(evrUtxos, raws, p2pkhHex);
    // REAL prevout encodes only 10 units in its script.
    const realAsset = coherentAssetUtxos(
      [{ tx_hash: 'c'.repeat(64), tx_pos: 1, height: 1900000, value: 1_000_000_000 }],
      raws,
      h160,
      'SATORIEVR',
    )[0];
    const client: ElectrumClient = {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      request: async (method: string, params: unknown[] = []) => {
        if (method === ELECTRUM_METHODS.estimateFee) return 0.001 as never;
        if (method === ELECTRUM_METHODS.assetGetMeta) {
          return { sats_in_circulation: 1e14, divisions: 8, reissuable: true, has_ipfs: false } as never;
        }
        if (method === ELECTRUM_METHODS.listUnspent) {
          // Asset query: LIE that this outpoint holds 100 units (10_000_000_000).
          if (params[1]) {
            return [{ ...realAsset, value: 10_000_000_000 }] as never;
          }
          return coherentEvr as never;
        }
        if (method === ELECTRUM_METHODS.txGet) {
          const raw = raws.get(params[0] as string);
          if (!raw) throw new Error(`no prevout for ${String(params[0])}`);
          return raw as never;
        }
        throw new Error(`unexpected ${method}`);
      },
    };
    const svc = new LiveWalletService(client);
    await svc.import(VECTOR_MNEMONIC, 'pw');
    await expect(svc.buildAssetSend(RECIPIENT, 'SATORIEVR', 10_000_000_000n)).rejects.toThrow(
      'input-value-mismatch',
    );
  });

  it('rejects an asset amount finer than the asset divisions', async () => {
    const evrUtxos = [{ tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1900000, value: 100_000_000 }];
    const assetUtxos = [{ tx_hash: 'c'.repeat(64), tx_pos: 1, height: 1900000, value: 500_000_000 }];
    const client = await assetFakeClient(evrUtxos, assetUtxos, { divisions: 0 }, 'CHUPPA_CHUB'); // whole units only
    const svc = new LiveWalletService(client);
    await svc.import(VECTOR_MNEMONIC, 'pw');
    // 1.5 units of a 0-division asset = 150000000 base units, not a multiple of 1e8.
    await expect(svc.buildAssetSend(RECIPIENT, 'CHUPPA_CHUB', 150_000_000n)).rejects.toThrow('invalid-amount-precision');
  });

  it('rejects sending an asset that does not exist on-chain', async () => {
    const client = await assetFakeClient([], [], { divisions: 8, exists: false }, 'NOPE');
    const svc = new LiveWalletService(client);
    await svc.import(VECTOR_MNEMONIC, 'pw');
    await expect(svc.buildAssetSend(RECIPIENT, 'NOPE', 100_000_000n)).rejects.toThrow('unknown-asset');
  });

  it('verifyPassword accepts the correct password and rejects a wrong one', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    await svc.import(VECTOR_MNEMONIC, 'pw-correct-123');
    expect(await svc.verifyPassword('pw-correct-123')).toBe(true);
    expect(await svc.verifyPassword('pw-wrong')).toBe(false);
  });

  it('imports a private key (WIF) as a single-address pk-wallet matching the source address', async () => {
    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    const derived = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 0);
    const svc = new LiveWalletService(fakeClient([]));
    await svc.importPrivateKey(derived.wif, 'pw-strong');
    expect(svc.getAddress(0)).toBe(derived.address);
    // A pk-wallet has exactly ONE address — index is ignored.
    expect(svc.getAddress(7)).toBe(derived.address);
    const list = await svc.listWallets();
    expect(list[0].kind).toBe('pk');
    expect(list[0].address).toBe(derived.address);
  });

  it('pk-wallet reveals its private key (WIF) but has no recovery phrase', async () => {
    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    const derived = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 0);
    const svc = new LiveWalletService(fakeClient([]));
    await svc.importPrivateKey(derived.wif, 'pw-strong');
    expect(await svc.revealMnemonic('pw-strong')).toBeNull(); // no seed phrase
    expect(await svc.revealPrivateKeyWif('pw-strong')).toBe(derived.wif);
    expect(await svc.revealPrivateKeyWif('wrong')).toBeNull();
  });

  it('rejects an invalid private key on import', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    await expect(svc.importPrivateKey('not-a-real-key', 'pw-strong')).rejects.toThrow();
  });

  it('creates a passwordless wallet: unlocks, verifies and reveals without a password', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    await svc.create(''); // empty password => passwordless
    const list = await svc.listWallets();
    expect(list[0].passwordless).toBe(true);
    expect(await svc.verifyPassword('literally anything')).toBe(true);
    // Re-open in a fresh service: a passwordless wallet unlocks with no password.
    const svc2 = new LiveWalletService(fakeClient([]));
    expect(await svc2.unlock('')).toBe(true);
    expect(svc2.getAddress(0).startsWith('E')).toBe(true);
    expect((await svc2.revealMnemonic('')) ?? '').toMatch(/\w+ \w+/);
  });

  it('can add a password to a passwordless wallet (and then it is required)', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    await svc.create('');
    expect((await svc.listWallets())[0].passwordless).toBe(true);
    expect(await svc.changePassword('', 'now-secured-1')).toBe(true);
    expect((await svc.listWallets())[0].passwordless).toBe(false);
    const svc2 = new LiveWalletService(fakeClient([]));
    expect(await svc2.unlock('now-secured-1')).toBe(true);
    const svc3 = new LiveWalletService(fakeClient([]));
    expect(await svc3.unlock('')).toBe(false);
  });

  it('adds receive addresses (persisted) and lists them; pk wallets stay single-address', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    await svc.import(VECTOR_MNEMONIC, 'pw');
    expect((await svc.listAddresses()).length).toBe(1);
    const added = await svc.addReceiveAddress();
    expect(added.index).toBe(1);
    const list = await svc.listAddresses();
    expect(list.length).toBe(2);
    expect(list[0].address).not.toBe(list[1].address);
    // Matches direct derivation at index 1.
    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    expect(list[1].address).toBe(deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 1).address);

    // The count persists across a fresh service + unlock.
    const svc2 = new LiveWalletService(fakeClient([]));
    expect(await svc2.unlock('pw')).toBe(true);
    expect((await svc2.listAddresses()).length).toBe(2);

    // pk wallets are single-address by construction.
    const derived = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 0);
    const svcPk = new LiveWalletService(fakeClient([]));
    await svcPk.importPrivateKey(derived.wif, 'pw');
    expect((await svcPk.listAddresses()).length).toBe(1);
    await expect(svcPk.addReceiveAddress()).rejects.toThrow('single-address-wallet');
  });

  it('buildEvrSend spends a UTXO sitting on a discovered CHANGE-chain address', async () => {
    // A seed used in a Core-style wallet: 0.6 on receive 0 and 0.6 of change on
    // internal address 0 (m/44'/coin'/0'/1/0). A 1.0 send needs BOTH, so the
    // change key must be gathered and must sign its own input.
    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    const addr0 = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 0).address;
    const change0 = deriveAddress(seed, EVRMORE_MAINNET, 0, 1, 0).address;
    const { addressToElectrumScripthash } = await import('./keys');
    const raws = new Map<string, string>();
    const p2pkh0 = bytesToHex(p2pkhScript(addressToHash160(addr0).hash));
    const p2pkhC = bytesToHex(p2pkhScript(addressToHash160(change0).hash));
    const u0 = coherentUtxos([{ tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1, value: 60_000_000 }], raws, p2pkh0)[0];
    const uC = coherentUtxos([{ tx_hash: 'c'.repeat(64), tx_pos: 0, height: 1, value: 60_000_000 }], raws, p2pkhC)[0];
    const shChange = addressToElectrumScripthash(change0);
    const utxosBySh: Record<string, Utxo[]> = {
      [addressToElectrumScripthash(addr0)]: [u0],
      [shChange]: [uC],
    };
    const client: ElectrumClient = {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      request: async (method: string, params: unknown[] = []) => {
        if (method === ELECTRUM_METHODS.estimateFee) return 0.001 as never;
        if (method === ELECTRUM_METHODS.getHistory) {
          return (params[0] === shChange ? [{ tx_hash: 'c'.repeat(64), height: 1 }] : []) as never;
        }
        if (method === ELECTRUM_METHODS.listUnspent) {
          return (params[1] ? [] : utxosBySh[params[0] as string] ?? []) as never;
        }
        if (method === ELECTRUM_METHODS.txGet) {
          const raw = raws.get(params[0] as string);
          if (!raw) throw new Error(`no prevout for ${String(params[0])}`);
          return raw as never;
        }
        throw new Error(`unexpected ${method}`);
      },
    };
    const svc = new LiveWalletService(client);
    await svc.import(VECTOR_MNEMONIC, 'pw');

    // Before discovery the change coin is invisible: 1.0 cannot be built.
    await expect(svc.buildEvrSend(RECIPIENT, 100_000_000n)).rejects.toThrow('insufficient-funds');

    const scan = await svc.discoverUsedAddresses();
    expect(scan.changeCountAfter).toBe(1);

    const plan = await svc.buildEvrSend(RECIPIENT, 100_000_000n);
    const reverseHex = (h: string) => (h.match(/../g) as string[]).reverse().join('');
    expect(plan.built.rawHex).toContain(reverseHex(u0.tx_hash));
    expect(plan.built.rawHex).toContain(reverseHex(uC.tx_hash));
    // Change of THIS send still returns to the primary receive address.
    expect(plan.built.rawHex).toContain(p2pkh0);
  });

  it('buildEvrSend spends UTXOs gathered across ALL derived addresses', async () => {
    // Two addresses, each with 0.6 EVR. A 1.0 EVR send needs BOTH (either alone
    // is insufficient), proving multi-address gathering + per-UTXO key signing.
    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    const addr0 = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 0).address;
    const addr1 = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 1).address;
    const { addressToElectrumScripthash } = await import('./keys');
    // Coherent prevouts (distinct seeds -> distinct real txids) so both inputs
    // pass verifyInputAmounts and their (reversed) txids appear in the raw tx.
    const raws = new Map<string, string>();
    const p2pkh0 = bytesToHex(p2pkhScript(addressToHash160(addr0).hash));
    const p2pkh1 = bytesToHex(p2pkhScript(addressToHash160(addr1).hash));
    const u0 = coherentUtxos([{ tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1, value: 60_000_000 }], raws, p2pkh0)[0];
    const u1 = coherentUtxos([{ tx_hash: 'b'.repeat(64), tx_pos: 0, height: 1, value: 60_000_000 }], raws, p2pkh1)[0];
    const utxosBySh: Record<string, Utxo[]> = {
      [addressToElectrumScripthash(addr0)]: [u0],
      [addressToElectrumScripthash(addr1)]: [u1],
    };
    const client: ElectrumClient = {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      request: async (method: string, params: unknown[] = []) => {
        if (method === ELECTRUM_METHODS.estimateFee) return 0.001 as never;
        if (method === ELECTRUM_METHODS.listUnspent) {
          return (params[1] ? [] : utxosBySh[params[0] as string] ?? []) as never;
        }
        if (method === ELECTRUM_METHODS.txGet) {
          const raw = raws.get(params[0] as string);
          if (!raw) throw new Error(`no prevout for ${String(params[0])}`);
          return raw as never;
        }
        throw new Error(`unexpected ${method}`);
      },
    };
    const svc = new LiveWalletService(client);
    await svc.import(VECTOR_MNEMONIC, 'pw');
    await svc.addReceiveAddress();

    const plan = await svc.buildEvrSend(RECIPIENT, 100_000_000n); // 1.0 EVR
    expect(plan.built.rawHex).toMatch(/^02000000/);
    expect(plan.feeSats).toBeGreaterThan(0n);
    // Both outpoints must be inputs. Outpoint txids are serialized byte-reversed,
    // so assert each input txid's reversed hex appears in the raw tx.
    const reverseHex = (h: string) => (h.match(/../g) as string[]).reverse().join('');
    expect(plan.built.rawHex).toContain(reverseHex(u0.tx_hash));
    expect(plan.built.rawHex).toContain(reverseHex(u1.tx_hash));
  });

  it('rejects a P2SH recipient on a chain other than Evrmore', async () => {
    const b58c = base58check(sha256);
    // A valid-checksum Ravencoin P2SH address ('r…'): isValidAddress accepts it, but
    // Send pays no script address there, so it MUST be rejected up front.
    const p2shPayload = new Uint8Array(21);
    p2shPayload[0] = RAVENCOIN_MAINNET.scriptHash & 0xff;
    p2shPayload.set(new Uint8Array(20).fill(0x11), 1);
    const p2shAddress = b58c.encode(p2shPayload);

    const svc = new LiveWalletService(
      fakeClient([{ tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1, value: 100_000_000 }]),
    );
    await svc.import(VECTOR_MNEMONIC, 'pw', 'ravencoin-mainnet');
    await expect(svc.buildEvrSend(p2shAddress, 10_000_000n)).rejects.toThrow('unsupported-address-type');
  });

  it('rejects a send when the server UNDER-REPORTS a UTXO value (anti-drain)', async () => {
    // Real prevout is worth 2 EVR, but listunspent LIES that it is 1 EVR. Without
    // verification the wallet would emit tiny change and burn ~1 EVR to fees; the
    // trustless prevout check must catch the mismatch and abort.
    // Real prevout carries the OWNING address's P2PKH script (so the script check
    // passes and the VALUE lie is what trips the guard) worth 2 EVR.
    const raw = makePrevoutRaw('a'.repeat(64), 1, 0, 200_000_000n, await vectorP2pkhScriptHex(0));
    const id = computeTxid(raw);
    const client: ElectrumClient = {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      request: async (method: string, params: unknown[] = []) => {
        if (method === ELECTRUM_METHODS.estimateFee) return 0.001 as never;
        if (method === ELECTRUM_METHODS.listUnspent) {
          return (params[1]
            ? []
            : [{ tx_hash: id, tx_pos: 0, height: 1, value: 100_000_000 }]) as never; // LIE: 1 EVR
        }
        if (method === ELECTRUM_METHODS.txGet) return raw as never;
        throw new Error(`unexpected ${method}`);
      },
    };
    const svc = new LiveWalletService(client);
    await svc.import(VECTOR_MNEMONIC, 'pw');
    await expect(svc.buildEvrSend(RECIPIENT, 50_000_000n)).rejects.toThrow('input-value-mismatch');
  });

  it('lock() clears the seed and blocks derivation', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    await svc.import(VECTOR_MNEMONIC, 'pw');
    expect(svc.isUnlocked()).toBe(true);
    svc.lock();
    expect(svc.isUnlocked()).toBe(false);
    expect(() => svc.getAddress(0)).toThrow('locked');
  });

  it('supports multiple wallets: list, switch, and per-wallet addresses', async () => {
    const svc = new LiveWalletService(fakeClient([]));

    // Wallet 1: freshly generated (random address).
    await svc.create('pw-one');
    const id1 = svc.activeWalletId();
    const addr1 = svc.getAddress(0);
    expect(id1).not.toBe(null);

    // Wallet 2: imported vector mnemonic, given an explicit name; becomes active.
    await svc.import(VECTOR_MNEMONIC, 'pw-two', 'mainnet', 'Savings');
    const id2 = svc.activeWalletId();
    const addr2 = svc.getAddress(0);

    expect(id2).not.toBe(id1);
    expect(addr2).not.toBe(addr1);
    expect(addr2).toBe(await expectedWalletAddress());

    const list = await svc.listWallets();
    expect(list).toHaveLength(2);
    expect(list.filter((w) => w.active)).toHaveLength(1);
    expect(list.find((w) => w.id === id2)?.active).toBe(true);
    expect(list.find((w) => w.id === id2)?.name).toBe('Savings');
    expect(list.find((w) => w.id === id1)?.name).toBe('Wallet 1');
    // No secret material ever leaks through the summary (only public metadata).
    // `origin` ('generated' here) records where the phrase came from, which is
    // public: it says nothing about the words themselves. `seedId` is a hash of
    // a public key: not a secret either (seedId.ts).
    expect(Object.keys(list[0]).sort()).toEqual(
      ['active', 'address', 'createdAt', 'family', 'id', 'kind', 'name', 'network', 'origin', 'passwordless', 'seedId'].sort(),
    );
    expect(list[0].origin).toBe('generated');
    expect(list.find((w) => w.id === id2)?.origin).toBe('imported');
    // `family` is resolved, never absent, and a UTXO summary carries no evmChainKey.
    expect(list[0].family).toBe('utxo');
    expect(list[0]).not.toHaveProperty('vault');

    // Switching locks the newly-active wallet; it needs its OWN password.
    await svc.switchWallet(id1!);
    expect(svc.isUnlocked()).toBe(false);
    expect(svc.activeWalletId()).toBe(id1);
    expect(await svc.unlock('pw-two')).toBe(false); // wallet 2's password is wrong here
    expect(await svc.unlock('pw-one')).toBe(true);
    expect(svc.getAddress(0)).toBe(addr1);

    // Switch back to wallet 2 and unlock with its password.
    await svc.switchWallet(id2!);
    expect(svc.isUnlocked()).toBe(false);
    expect(await svc.unlock('pw-two')).toBe(true);
    expect(svc.getAddress(0)).toBe(addr2);
  });

  it('migrates a legacy single-wallet key into the multi-wallet store', async () => {
    // Seed the OLD `liveWallet` key directly, built via the real vault path.
    const vault = await createVault(VECTOR_MNEMONIC, 'legacy-pw');
    await getStorage().set('liveWallet', { version: 1, network: 'mainnet', vault, createdAt: 4242 });

    const svc = new LiveWalletService(fakeClient([]));
    expect(await svc.exists()).toBe(true); // first access triggers migration

    const list = await svc.listWallets();
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('Wallet 1');
    expect(list[0].active).toBe(true);
    expect(list[0].createdAt).toBe(4242);

    // The migrated wallet unlocks with its legacy password and keeps its address.
    expect(await svc.unlock('legacy-pw')).toBe(true);
    expect(svc.getAddress(0)).toBe(await expectedWalletAddress());

    // The new multi-wallet key now exists; the legacy key is left in place.
    expect(await getStorage().get('liveWallets')).toBeDefined();
    expect(await getStorage().get('liveWallet')).toBeDefined();
  });

  it('removeWallet promotes another active wallet; removing the last leaves none', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    await svc.create('pw-a');
    const idA = svc.activeWalletId()!;
    await svc.create('pw-b');
    const idB = svc.activeWalletId()!;
    expect(idB).not.toBe(idA);
    expect(await svc.listWallets()).toHaveLength(2);

    // Removing the active wallet (B) promotes A and clears the seed.
    await svc.removeWallet(idB);
    expect(svc.isUnlocked()).toBe(false);
    const afterOne = await svc.listWallets();
    expect(afterOne).toHaveLength(1);
    expect(afterOne[0].id).toBe(idA);
    expect(afterOne[0].active).toBe(true);
    expect(svc.activeWalletId()).toBe(idA);

    // Removing the last wallet leaves exists() false and no active id.
    await svc.removeWallet(idA);
    expect(await svc.exists()).toBe(false);
    expect(svc.activeWalletId()).toBe(null);
  });

  it('renameWallet updates the name and ignores blank names', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    await svc.create('pw');
    const id = svc.activeWalletId()!;
    await svc.renameWallet(id, '  Main Wallet  ');
    expect((await svc.listWallets())[0].name).toBe('Main Wallet');
    await svc.renameWallet(id, '   ');
    expect((await svc.listWallets())[0].name).toBe('Main Wallet'); // unchanged
  });

  it('reveals the mnemonic and private-key WIF only for the correct password', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    await svc.import(VECTOR_MNEMONIC, 'reveal-pw');

    // Mnemonic reveal is exact for the right password, null for a wrong one.
    expect(await svc.revealMnemonic('reveal-pw')).toBe(VECTOR_MNEMONIC);
    expect(await svc.revealMnemonic('nope')).toBe(null);

    // Private-key reveal returns a WIF that decodes to a 32-byte key and matches
    // what the keys module derives independently.
    const wif = await svc.revealPrivateKeyWif('reveal-pw', 0);
    expect(wif).not.toBe(null);
    const { privateKey } = decodeWif(wif!);
    expect(privateKey).toHaveLength(32);
    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    expect(wif).toBe(deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 0).wif);

    expect(await svc.revealPrivateKeyWif('wrong', 0)).toBe(null);

    // Revealing must not disturb the active in-memory seed.
    expect(svc.isUnlocked()).toBe(true);
    expect(svc.getAddress(0)).toBe(await expectedWalletAddress());
  });

  it('reset() removes every wallet and both storage keys', async () => {
    const svc = new LiveWalletService(fakeClient([]));
    await svc.create('pw-1');
    await svc.create('pw-2');
    expect(await svc.listWallets()).toHaveLength(2);

    await svc.reset();
    expect(await svc.exists()).toBe(false);
    expect(svc.activeWalletId()).toBe(null);
    expect(await getStorage().get('liveWallets')).toBeUndefined();
  });

  it("a 'ravencoin-mainnet' wallet round-trips from storage and derives R-addresses; a 'mainnet' wallet stays Evrmore", async () => {
    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    const expectedRvn = deriveAddress(seed, RAVENCOIN_MAINNET, 0, 0, 0).address;
    const expectedEvr = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 0).address;

    // Import the SAME mnemonic once as Evrmore ('mainnet') and once as Ravencoin.
    const svc = new LiveWalletService(fakeClient([]));
    await svc.import(VECTOR_MNEMONIC, 'pw', 'mainnet', 'EVR wallet');
    const evrId = svc.activeWalletId();
    await svc.import(VECTOR_MNEMONIC, 'pw', 'ravencoin-mainnet', 'RVN wallet');
    const rvnId = svc.activeWalletId();

    // Active wallet is now the RVN one: net follows the wallet.
    expect(svc.network()).toBe('ravencoin-mainnet');
    expect(svc.getAddress(0)).toBe(expectedRvn);
    expect(expectedRvn[0]).toBe('R');

    // listWallets reports the canonical stored ids (no rewrite of legacy 'mainnet').
    const list = await svc.listWallets();
    expect(list.find((w) => w.id === rvnId)!.network).toBe('ravencoin-mainnet');
    expect(list.find((w) => w.id === evrId)!.network).toBe('mainnet');
    expect(list.find((w) => w.id === rvnId)!.address).toBe(expectedRvn);
    expect(list.find((w) => w.id === evrId)!.address).toBe(expectedEvr);

    // Round-trip through storage: a FRESH service instance reads the persisted
    // store, makes the active chain follow the active (RVN) wallet on load, and
    // after unlock derives the R-address.
    const svc2 = new LiveWalletService(fakeClient([]));
    expect(await svc2.exists()).toBe(true);
    expect(svc2.network()).toBe('ravencoin-mainnet'); // set on loadStore, before unlock
    expect(await svc2.unlock('pw')).toBe(true);
    expect(svc2.getAddress(0)).toBe(expectedRvn);

    // signMessage on the active RVN wallet uses the Raven magic end-to-end: the
    // signature verifies to the R-address under RAVENCOIN_MAINNET.
    const { address, signature } = svc2.signMessage('login-rvn');
    expect(address).toBe(expectedRvn);
    expect(verifyMessage(address, 'login-rvn', signature, RAVENCOIN_MAINNET)).toBe(true);
    expect(verifyMessage(address, 'login-rvn', signature, EVRMORE_MAINNET)).toBe(false);

    // Switch back to the Evrmore wallet: the active chain follows it, E-address.
    await svc2.switchWallet(evrId!);
    expect(svc2.network()).toBe('mainnet');
    expect(await svc2.unlock('pw')).toBe(true);
    expect(svc2.getAddress(0)).toBe(expectedEvr);
    expect(expectedEvr[0]).toBe('E');
  });

  /** Invert the wallet's conversion: sat/byte -> the coin/kB a server would send. */
  const satPerByteToCoinPerKb = (satPerByte: number) => (satPerByte * 1000) / 1e8;

  describe('per-chain fee policy (build path)', () => {
    const TEN_EVR_UTXO: Utxo = { tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1, value: 1_000_000_000 };

    it('EVR: the measured 1626.74 estimate is no longer clamped to the 1000 relay floor (old global-cap bug)', async () => {
      const client = fakeClient(
        [TEN_EVR_UTXO],
        ANY_P2PKH,
        satPerByteToCoinPerKb(1626.74), // exactly what the EVR server was measured to answer (2026-08-14)
      );
      const svc = new LiveWalletService(client);
      await svc.import(VECTOR_MNEMONIC, 'pw');
      const plan = await svc.buildEvrSend(RECIPIENT, 100_000_000n);
      // ceil(1626.74) = 1627 sat/byte SURVIVES the clamp. Under the old global
      // 1000 sat/byte ceiling this was pinned to exactly EVR's measured relay
      // floor — zero headroom: any relay-floor rise would have made every
      // built tx silently unrelayable.
      expect(plan.feeSats).toBe(1627n * BigInt(estimateTxBytes(1, 2)));
    });

    it('falls back to the CHAIN default when estimatefee errors (relayable, unlike the old global 10)', async () => {
      const client = fakeClient([TEN_EVR_UTXO], ANY_P2PKH, () => {
        throw new Error('estimatefee down');
      });
      const svc = new LiveWalletService(client);
      await svc.import(VECTOR_MNEMONIC, 'pw');
      const plan = await svc.buildEvrSend(RECIPIENT, 100_000_000n);
      const evr = CHAIN_FEE_POLICIES['evrmore-mainnet'];
      // The old global default (10 sat/byte) sat BELOW Evrmore's measured 1000
      // relay floor: an offline-server fallback that could never relay. The
      // per-chain default is pinned at/above the floor by feePolicy.test.ts.
      expect(plan.feeSats).toBe(evr.defaultSatPerByte * BigInt(estimateTxBytes(1, 2)));
    });

    it("a -1 'no estimate available' answer also degrades to the chain default", async () => {
      const client = fakeClient([TEN_EVR_UTXO], ANY_P2PKH, -1);
      const svc = new LiveWalletService(client);
      await svc.import(VECTOR_MNEMONIC, 'pw');
      const plan = await svc.buildEvrSend(RECIPIENT, 100_000_000n);
      expect(plan.feeSats).toBe(
        CHAIN_FEE_POLICIES['evrmore-mainnet'].defaultSatPerByte * BigInt(estimateTxBytes(1, 2)),
      );
    });

    it('the UI fee override is honoured but ALWAYS re-clamped into the chain band', async () => {
      const svc = new LiveWalletService(fakeClient([TEN_EVR_UTXO]));
      await svc.import(VECTOR_MNEMONIC, 'pw');
      const bytes = BigInt(estimateTxBytes(1, 2));
      const evr = CHAIN_FEE_POLICIES['evrmore-mainnet'];

      // An in-band pick from estimateFeeOptions() applies as-is.
      const chosen = await svc.buildEvrSend(RECIPIENT, 100_000_000n, { feeRateSatPerByte: 2000n });
      expect(chosen.feeSats).toBe(2000n * bytes);

      // An under-floor value is raised to the relay floor — the tx must relay.
      const low = await svc.buildEvrSend(RECIPIENT, 100_000_000n, { feeRateSatPerByte: 10n });
      expect(low.feeSats).toBe(evr.floorSatPerByte * bytes);

      // A hostile/poisoned store value is ceiling-clamped — anti-drain holds
      // even against our own UI layer.
      const high = await svc.buildEvrSend(RECIPIENT, 100_000_000n, { feeRateSatPerByte: 10n ** 12n });
      expect(high.feeSats).toBe(evr.ceilingSatPerByte * bytes);
    });

    it('estimateMaxEvr honours (and clamps) the override too', async () => {
      const total = 1_000_000_000n;
      const svc = new LiveWalletService(fakeClient([{ ...TEN_EVR_UTXO, value: Number(total) }]));
      await svc.import(VECTOR_MNEMONIC, 'pw');
      const est = await svc.estimateMaxEvr({ feeRateSatPerByte: 3000n });
      expect(est.feeSats).toBe(3000n * BigInt(estimateTxBytes(1, 1)));
      expect(est.maxSats).toBe(total - est.feeSats);
    });

    // On a Max send the fee IS the remainder, so sizing every input as legacy
    // p2pkh (148 vB) does not leave a safety margin, it burns the difference to
    // miners. A segwit input really costs about 68 vB, so Max must be sized from
    // the actual utxos. Regression guard for that overpay.
    it('estimateMaxEvr sizes a SEGWIT wallet by witness vbytes, not legacy bytes', async () => {
      const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
      const own = deriveAddress(seed, BITCOINGOLD_MAINNET, 0, 0, 0);
      const ownScriptHex = bytesToHex(addressToScript(own.address));
      const total = 500_000_000n;
      const utxos = [
        { tx_hash: 'b'.repeat(64), tx_pos: 0, height: 14000, value: Number(total) / 2 },
        { tx_hash: 'c'.repeat(64), tx_pos: 0, height: 14001, value: Number(total) / 2 },
      ];
      const svc = new LiveWalletService(fakeClient(utxos, ownScriptHex));
      await svc.import(VECTOR_MNEMONIC, 'pw', 'bitcoingold-mainnet');

      const rate = 5n;
      const est = await svc.estimateMaxEvr({ feeRateSatPerByte: rate });

      // Sized from the real scripts, which the service already holds.
      const signable = utxos.map(() => ({ scriptPubKeyHex: ownScriptHex }));
      const expected = rate * BigInt(estimateSpendVBytes(signable as never, 1));
      expect(est.feeSats).toBe(expected);
      // And strictly cheaper than pricing the same inputs as legacy ones.
      expect(est.feeSats).toBeLessThan(rate * BigInt(estimateTxBytes(utxos.length, 1)));
      expect(est.maxSats).toBe(total - est.feeSats);
    });
  });

  describe('estimateFeeOptions', () => {
    /** A client that ONLY answers estimatefee, per the scripted handler — the
     *  method touches nothing else, so any other call is a hard failure. */
    function feeOnlyClient(handler: (targetBlocks: number) => number): ElectrumClient {
      return {
        connect: async () => {},
        isConnected: () => true,
        endpoint: () => 'wss://fake',
        close: () => {},
        request: async (method: string, params: unknown[] = []) => {
          if (method === ELECTRUM_METHODS.estimateFee) return handler(params[0] as number) as never;
          throw new Error(`unexpected method ${method}`);
        },
      };
    }

    it('EVR: flat measured answers -> differentiated=false (no fake fast/normal/slow)', async () => {
      // Measured 2026-08-14: the EVR server answers 1626.74 for EVERY target.
      const svc = new LiveWalletService(feeOnlyClient(() => satPerByteToCoinPerKb(1626.74)));
      await svc.import(VECTOR_MNEMONIC, 'pw');
      const est = await svc.estimateFeeOptions();
      expect(est.chainId).toBe('evrmore-mainnet');
      expect(est.differentiated).toBe(false);
      expect(est.options.map((o) => o.satPerByte)).toEqual([1627n, 1627n, 1627n]);
      expect(est.options.map((o) => o.targetBlocks)).toEqual([...FEE_OPTION_TARGET_BLOCKS]);
      const evr = CHAIN_FEE_POLICIES['evrmore-mainnet'];
      expect(est.floorSatPerByte).toBe(evr.floorSatPerByte);
      expect(est.ceilingSatPerByte).toBe(evr.ceilingSatPerByte);
      expect(est.defaultSatPerByte).toBe(evr.defaultSatPerByte);
    });

    it('BTC: a real curve is reported as differentiated, fast -> slow', async () => {
      // Congested-Bitcoin shape (the measured curve × 100, so it survives
      // integer sat/byte conversion; see the collapse test below for today's
      // actual sub-1 numbers).
      const byTarget: Record<number, number> = {
        2: satPerByteToCoinPerKb(100),
        6: satPerByteToCoinPerKb(47),
        25: satPerByteToCoinPerKb(35),
      };
      const svc = new LiveWalletService(feeOnlyClient((t) => byTarget[t]));
      await svc.import(VECTOR_MNEMONIC, 'pw', 'bitcoin-mainnet');
      const est = await svc.estimateFeeOptions();
      expect(est.chainId).toBe('bitcoin-mainnet');
      expect(est.differentiated).toBe(true);
      expect(est.options.map((o) => o.satPerByte)).toEqual([100n, 47n, 35n]);
      expect(est.options.every((o) => o.estimated)).toBe(true);
    });

    it("the sub-1 part of Bitcoin's measured curve collapses to 1 sat/byte — honestly not differentiated", async () => {
      // Measured 2026-08-14: 0.72 (3blk) / 0.47 (6blk) / 0.35 (25blk). All of
      // them ceil to the 1 sat/byte integer minimum, so the wallet's EFFECTIVE
      // rates are identical: offering "fast 1 / normal 1 / slow 1" would be a
      // fake choice, and differentiated is computed from final rates.
      const byTarget: Record<number, number> = {
        2: satPerByteToCoinPerKb(0.72),
        6: satPerByteToCoinPerKb(0.47),
        25: satPerByteToCoinPerKb(0.35),
      };
      const svc = new LiveWalletService(feeOnlyClient((t) => byTarget[t]));
      await svc.import(VECTOR_MNEMONIC, 'pw', 'bitcoin-mainnet');
      const est = await svc.estimateFeeOptions();
      expect(est.options.map((o) => o.satPerByte)).toEqual([1n, 1n, 1n]);
      expect(est.differentiated).toBe(false);
    });

    it('never throws: -1 answers and thrown errors degrade per-target to the chain default', async () => {
      const svc = new LiveWalletService(
        feeOnlyClient((t) => {
          if (t === 2) return satPerByteToCoinPerKb(100);
          if (t === 6) return -1; // Electrum's "no estimate available"
          throw new Error('server crashed');
        }),
      );
      await svc.import(VECTOR_MNEMONIC, 'pw', 'bitcoin-mainnet');
      const est = await svc.estimateFeeOptions();
      const btc = CHAIN_FEE_POLICIES['bitcoin-mainnet'];
      expect(est.options.map((o) => o.satPerByte)).toEqual([100n, btc.defaultSatPerByte, btc.defaultSatPerByte]);
      expect(est.options.map((o) => o.estimated)).toEqual([true, false, false]);
      // 100 vs the padded defaults DO differ, but the difference is our
      // fallback, not the server's curve — it must not be sold as a choice.
      expect(est.differentiated).toBe(false);
    });

    it('clamps a hostile 10^9 coin/kB to the ACTIVE chain ceiling — per chain, not one global number', async () => {
      const hostile = () => 1e9; // 10^14 sat/byte before the clamp
      const svcBtc = new LiveWalletService(feeOnlyClient(hostile));
      await svcBtc.import(VECTOR_MNEMONIC, 'pw', 'bitcoin-mainnet');
      const btcEst = await svcBtc.estimateFeeOptions();
      expect(btcEst.options.map((o) => o.satPerByte)).toEqual([500n, 500n, 500n]);
      expect(btcEst.differentiated).toBe(false); // flattened by the ceiling — no real choice

      const svcEvr = new LiveWalletService(feeOnlyClient(hostile));
      await svcEvr.import(VECTOR_MNEMONIC, 'pw', 'mainnet');
      const evrEst = await svcEvr.estimateFeeOptions();
      expect(evrEst.options.map((o) => o.satPerByte)).toEqual([10_000n, 10_000n, 10_000n]);
    });
  });
});

// ---------------------------------------------------------------------------
// BIP39 passphrase ("25th word"). The point of these tests is the UPGRADE
// GUARANTEE: adding this must not touch a single wallet that already exists.
// ---------------------------------------------------------------------------

describe('BIP39 passphrase', () => {
  /** Published BIP39 test vector: the abandon-about phrase with passphrase
   *  "TREZOR" derives a DIFFERENT wallet. Expected value cross-checked against
   *  the BIP84 vector rather than against our own code. */
  const TREZOR_PASSPHRASE = 'TREZOR';

  describe('vault payload format', () => {
    it('stores the BARE mnemonic when there is no passphrase (byte-identical to older builds)', () => {
      // This is the whole backward-compatibility guarantee: no passphrase means
      // the payload an older build wrote, and would still write, unchanged.
      expect(encodeSeedSecret(VECTOR_MNEMONIC, '')).toBe(VECTOR_MNEMONIC);
    });

    it('reads a legacy bare-mnemonic vault as having no passphrase', () => {
      expect(decodeSeedSecret(VECTOR_MNEMONIC)).toEqual({
        mnemonic: VECTOR_MNEMONIC,
        passphrase: '',
      });
    });

    it('round-trips a passphrase without corrupting either half', () => {
      const encoded = encodeSeedSecret(VECTOR_MNEMONIC, 'p a s s"phrase');
      expect(encoded.startsWith('{')).toBe(true);
      expect(decodeSeedSecret(encoded)).toEqual({
        mnemonic: VECTOR_MNEMONIC,
        passphrase: 'p a s s"phrase',
      });
    });

    it('degrades to a bare mnemonic on a malformed payload instead of throwing', () => {
      // Throwing here would lock a user out of their own wallet at unlock time.
      expect(decodeSeedSecret('{not json')).toEqual({ mnemonic: '{not json', passphrase: '' });
      expect(decodeSeedSecret('{"v":99,"mnemonic":"x"}')).toEqual({
        mnemonic: '{"v":99,"mnemonic":"x"}',
        passphrase: '',
      });
    });
  });

  it('an EXISTING wallet (no passphrase) derives exactly the address it always did', async () => {
    setStorageForTests(new MemoryStorageAdapter());
    const svc = new LiveWalletService(fakeClient([]));
    await svc.import(VECTOR_MNEMONIC, 'pw');
    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    expect(svc.getAddress(0)).toBe(deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 0).address);
  });

  it('a passphrase produces a DIFFERENT wallet, and unlock reproduces it', async () => {
    setStorageForTests(new MemoryStorageAdapter());
    const svc = new LiveWalletService(fakeClient([]));
    await svc.import(VECTOR_MNEMONIC, 'pw', 'mainnet', 'With passphrase', TREZOR_PASSPHRASE);

    const withPass = await mnemonicToSeed(VECTOR_MNEMONIC, TREZOR_PASSPHRASE);
    const without = await mnemonicToSeed(VECTOR_MNEMONIC);
    const expected = deriveAddress(withPass, EVRMORE_MAINNET, 0, 0, 0).address;
    expect(svc.getAddress(0)).toBe(expected);
    expect(expected).not.toBe(deriveAddress(without, EVRMORE_MAINNET, 0, 0, 0).address);

    // The passphrase survives lock/unlock, otherwise the wallet would silently
    // become a different (empty) one on the next session.
    svc.lock();
    expect(await svc.unlock('pw')).toBe(true);
    expect(svc.getAddress(0)).toBe(expected);
  });

  it('revealMnemonic returns the WORDS ONLY, never the stored envelope', async () => {
    setStorageForTests(new MemoryStorageAdapter());
    const svc = new LiveWalletService(fakeClient([]));
    await svc.import(VECTOR_MNEMONIC, 'pw', 'mainnet', undefined, TREZOR_PASSPHRASE);
    const revealed = await svc.revealMnemonic('pw');
    expect(revealed).toBe(VECTOR_MNEMONIC);
    expect(revealed).not.toContain('{');
  });

  it('revealSeedSecret returns both halves, so a re-import can stay the same wallet', async () => {
    setStorageForTests(new MemoryStorageAdapter());
    const svc = new LiveWalletService(fakeClient([]));
    await svc.import(VECTOR_MNEMONIC, 'pw', 'mainnet', undefined, TREZOR_PASSPHRASE);
    expect(await svc.revealSeedSecret('pw')).toEqual({
      mnemonic: VECTOR_MNEMONIC,
      passphrase: TREZOR_PASSPHRASE,
    });
    expect(await svc.revealSeedSecret('wrong-pw')).toBeNull();
  });

  it('re-importing onto another chain WITH the revealed passphrase keeps the same key', async () => {
    // This is the enableChain path. Dropping the passphrase here would create a
    // plausible-looking wallet at an address the user does not control funds on.
    setStorageForTests(new MemoryStorageAdapter());
    const svc = new LiveWalletService(fakeClient([]));
    await svc.import(VECTOR_MNEMONIC, 'pw', 'mainnet', undefined, TREZOR_PASSPHRASE);
    const revealed = (await svc.revealSeedSecret('pw'))!;

    await svc.import(revealed.mnemonic, 'pw', 'bitcoin-mainnet', undefined, revealed.passphrase);
    const seed = await mnemonicToSeed(VECTOR_MNEMONIC, TREZOR_PASSPHRASE);
    expect(svc.getAddress(0)).toBe(deriveAddress(seed, BITCOIN_MAINNET, 0, 0, 0).address);
    // And it is NOT the passphrase-less Bitcoin wallet.
    const plain = await mnemonicToSeed(VECTOR_MNEMONIC);
    expect(svc.getAddress(0)).not.toBe(deriveAddress(plain, BITCOIN_MAINNET, 0, 0, 0).address);
  });
});
