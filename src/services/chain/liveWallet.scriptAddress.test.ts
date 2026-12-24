// The wallet's own Send to the address of a script, a shared wallet's: paid on Evrmore alone, into the
// lock the shared wallet reads, the change back to the sender's own ordinary address.
import { beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';
import { base58check, bech32 } from '@scure/base';
import * as secp256k1 from '@noble/secp256k1';
import { ASSET_SATS, buildTransferAssetScriptFromHash160 } from './assetScript';
import {
  BITCOIN_BLAKE2B_MAINNET,
  BITCOIN_MAINNET,
  BITCOINGOLD_MAINNET,
  BLOCKZERO_MAINNET,
  DOGECOIN_MAINNET,
  EVRMORE_MAINNET,
  EVRMORE_TESTNET,
  LITECOIN_MAINNET,
  NEOXA_MAINNET,
  RAVENCOIN_MAINNET,
  supportsAssets,
  WOJAKCOIN_MAINNET,
  XFER_MAINNET,
  type ChainNetwork,
} from './chainParams';
import type { ElectrumClient } from './electrumTypes';
import { addressToHash160, deriveAddress, mnemonicToSeed, p2pkhScript } from './keys';
import { LiveWalletService, type LiveNetworkId } from './liveWallet';
import { makeGroup } from './multisig';
import { ELECTRUM_METHODS } from './network';
import { canPay, p2shAssetScript, p2shOutputScript } from './p2sh';
import { txid as computeTxid } from './txBuilder';
import { parseTxOutputs } from './verifyUtxo';
import { MemoryStorageAdapter, setStorageForTests } from '../storage';
import { coherentUtxos, makePrevoutRaw } from '../../test/prevout';

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const COIN = { tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1900000, value: 1_000_000_000 };
const HELD = 10n * ASSET_SATS;

beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));

const scriptAddress = (net: ChainNetwork) =>
  base58check(sha256).encode(concatBytes(Uint8Array.of(net.scriptHash), new Uint8Array(20).fill(0x11)));

const sharedWallet = (net: ChainNetwork) =>
  makeGroup(2, [1, 2, 3].map((n) => bytesToHex(secp256k1.getPublicKey(new Uint8Array(32).fill(n), true))), net);

/** A wallet of one plain coin and, on a chain with assets, ten of GIFT that have moved before. */
async function wallet(network: LiveNetworkId, net: ChainNetwork) {
  const own = await deriveAddress(await mnemonicToSeed(PHRASE), net, 0, 0, 0);
  const ownHash = addressToHash160(own.address).hash;
  const ownScript = bytesToHex(p2pkhScript(ownHash));
  const raws = new Map<string, string>();
  const [coin] = coherentUtxos([COIN], raws, ownScript);
  const assetRaw = makePrevoutRaw(
    'c'.repeat(64),
    1,
    0,
    0n,
    bytesToHex(buildTransferAssetScriptFromHash160(ownHash, 'GIFT', HELD, net.assetMarkerPrefix ?? 'evr')),
  );
  const asset = { tx_hash: computeTxid(assetRaw), tx_pos: 0, height: 1900000, value: Number(HELD) };
  raws.set(asset.tx_hash, assetRaw);
  /** What the servers were asked, in order. */
  const asked: string[] = [];
  const client: ElectrumClient = {
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string, params: unknown[] = []) => {
      asked.push(method);
      if (method === ELECTRUM_METHODS.estimateFee) return 0.01 as never;
      if (method === ELECTRUM_METHODS.assetGetMeta) {
        return { sats_in_circulation: Number(HELD), divisions: 0, reissuable: true, has_ipfs: false } as never;
      }
      if (method === ELECTRUM_METHODS.listUnspent) return (params[1] ? [asset] : [coin]) as never;
      if (method === ELECTRUM_METHODS.txGet) return raws.get(params[0] as string) as never;
      throw new Error(`unexpected method ${method}`);
    },
  };
  const service = new LiveWalletService(client);
  await service.import(PHRASE, 'pw', network);
  return { service, ownHash, ownScript, asked };
}

describe.each([
  ['mainnet', EVRMORE_MAINNET],
  ['testnet', EVRMORE_TESTNET],
] as const)('Send to a shared wallet on Evrmore %s', (network, net) => {
  const group = sharedWallet(net);
  const lock = bytesToHex(p2shOutputScript(group.script));

  it('pays coin into the lock the shared wallet reads, the change to the sender', async () => {
    const { service, ownScript } = await wallet(network, net);
    const plan = await service.buildEvrSend(group.address, 100_000_000n);
    expect(parseTxOutputs(plan.built.rawHex)).toEqual([
      { nValue: 100_000_000n, scriptHex: lock },
      { nValue: BigInt(COIN.value) - 100_000_000n - plan.feeSats, scriptHex: ownScript },
    ]);
    expect(plan).toMatchObject({ toAddress: group.address, amountSats: 100_000_000n });
  });

  it('pays all of the coin, as Max fills it in', async () => {
    const { service } = await wallet(network, net);
    const { maxSats, feeSats } = await service.estimateMaxEvr();
    const plan = await service.buildEvrSend(group.address, maxSats);
    expect(parseTxOutputs(plan.built.rawHex)).toEqual([{ nValue: maxSats, scriptHex: lock }]);
    expect(plan.feeSats).toBe(feeSats);
  });

  it('pays an asset into the script the shared wallet reads it under, what is left to the sender', async () => {
    const { service, ownHash, ownScript } = await wallet(network, net);
    const plan = await service.buildAssetSend(group.address, 'GIFT', 3n * ASSET_SATS);
    expect(parseTxOutputs(plan.built.rawHex)).toEqual([
      { nValue: 0n, scriptHex: bytesToHex(p2shAssetScript(group.script, 'GIFT', 3n * ASSET_SATS, net)) },
      { nValue: 0n, scriptHex: bytesToHex(buildTransferAssetScriptFromHash160(ownHash, 'GIFT', 7n * ASSET_SATS)) },
      { nValue: BigInt(COIN.value) - plan.feeSats, scriptHex: ownScript },
    ]);
    expect(plan).toMatchObject({ toAddress: group.address, amountSats: 3n * ASSET_SATS, assetName: 'GIFT' });
  });
});

describe("a script's address anywhere else", () => {
  it('is paid on Evrmore, main and test, and on no other chain', () => {
    const chains = [
      EVRMORE_MAINNET,
      EVRMORE_TESTNET,
      RAVENCOIN_MAINNET,
      NEOXA_MAINNET,
      XFER_MAINNET,
      BITCOIN_MAINNET,
      BITCOIN_BLAKE2B_MAINNET,
      BITCOINGOLD_MAINNET,
      LITECOIN_MAINNET,
      DOGECOIN_MAINNET,
      WOJAKCOIN_MAINNET,
      BLOCKZERO_MAINNET,
    ].filter((net) => net.scriptHash >= 0 && net.scriptHash <= 0xff);
    expect(chains.filter((net) => canPay(scriptAddress(net), net)).map((net) => net.chainId)).toEqual([
      'evrmore-mainnet',
      'evrmore-testnet',
    ]);
  });

  it.each([
    ['ravencoin-mainnet', RAVENCOIN_MAINNET],
    ['dogecoin-mainnet', DOGECOIN_MAINNET],
  ] as const)('%s refuses one of its own, the coin and an asset', async (network, net) => {
    const { service } = await wallet(network, net);
    await expect(service.buildEvrSend(scriptAddress(net), 100_000_000n)).rejects.toThrow('unsupported-address-type');
    if (supportsAssets(net)) {
      await expect(service.buildAssetSend(scriptAddress(net), 'GIFT', ASSET_SATS)).rejects.toThrow('unsupported-address-type');
    }
  });

  it("is refused by Evrmore when it is another chain's, the coin and an asset", async () => {
    const { service } = await wallet('mainnet', EVRMORE_MAINNET);
    for (const other of [EVRMORE_TESTNET, RAVENCOIN_MAINNET, BITCOIN_MAINNET]) {
      await expect(service.buildEvrSend(scriptAddress(other), 100_000_000n)).rejects.toThrow('unsupported-address-type');
      await expect(service.buildAssetSend(scriptAddress(other), 'GIFT', ASSET_SATS)).rejects.toThrow('unsupported-address-type');
    }
  });
});

describe('an asset on a chain that has assets and segwit both, as none has today', () => {
  it.each([
    ['mainnet', EVRMORE_MAINNET],
    ['ravencoin-mainnet', RAVENCOIN_MAINNET],
  ] as const)('is not sent to a segwit address of its own (%s with one made up), and no server is asked', async (network, net) => {
    const { service, asked } = await wallet(network, net);
    const address = bech32.encode('made', [0, ...bech32.toWords(new Uint8Array(20).fill(0x11))]);
    net.bech32Hrp = 'made';
    try {
      expect(canPay(address, net)).toBe(true); // the coin may be
      asked.length = 0;
      await expect(service.buildAssetSend(address, 'GIFT', ASSET_SATS)).rejects.toThrow('unsupported-address-type');
      expect(asked).toEqual([]);
    } finally {
      delete net.bech32Hrp;
    }
  });
});
