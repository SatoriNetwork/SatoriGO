// The plan a review shows before an asset is made: what it pays, what it lacks,
// and what it refuses to build.
import { beforeEach, describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import { LiveWalletService } from './liveWallet';
import { MemoryStorageAdapter, setStorageForTests } from '../storage';
import { ELECTRUM_METHODS } from './network';
import { deriveAddress, mnemonicToSeed, addressToHash160, p2pkhScript } from './keys';
import { EVRMORE_MAINNET } from './chainParams';
import { ASSET_SATS, EVRMORE_ISSUE, ipfsBytes } from './assetIssue';
import { NotEnoughCoinError, type IssueRequest } from './assetIssuePlan';
import { decodeAssetScript } from './assetScript';
import { parseTxOutputs } from './verifyUtxo';
import type { ElectrumClient } from './electrumTypes';
import { coherentUtxos } from '../../test/prevout';

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const EVR = 100_000_000;
const IPFS = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';

const NEW: IssueRequest = {
  type: 'new', name: 'NEWTHING', amountSats: 1000n * ASSET_SATS, units: 2, reissuable: true, ipfsText: '',
};

beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));

async function ownAddress() {
  return deriveAddress(await mnemonicToSeed(PHRASE), EVRMORE_MAINNET, 0, 0, 0).address;
}

/** A wallet holding plain coins of these values (in sats). `claim` changes what
 *  the server says a coin holds, without changing what the chain holds. */
async function walletWith(
  values: number[],
  opts: { claim?: (value: number) => number; meta?: unknown; coinPerKb?: number } = {},
) {
  const own = await ownAddress();
  const coinScript = bytesToHex(p2pkhScript(addressToHash160(own).hash));
  const raws = new Map<string, string>();
  const coins = coherentUtxos(
    values.map((value, i) => ({ tx_hash: (i + 1).toString(16).padStart(64, '0'), tx_pos: 0, height: 1900000, value })),
    raws,
    coinScript,
  ).map((c) => ({ ...c, value: opts.claim ? opts.claim(c.value) : c.value }));
  const asked: Array<{ method: string; params: unknown[] }> = [];
  const client: ElectrumClient = {
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string, params: unknown[] = []) => {
      asked.push({ method, params });
      if (method === ELECTRUM_METHODS.estimateFee) return (opts.coinPerKb ?? 0.01) as never;
      if (method === ELECTRUM_METHODS.assetGetMeta) return (opts.meta ?? {}) as never;
      if (method === ELECTRUM_METHODS.listUnspent) return coins as never;
      if (method === ELECTRUM_METHODS.txGet) return raws.get(params[0] as string) as never;
      throw new Error(`unexpected method ${method}`);
    },
  };
  const service = new LiveWalletService(client);
  await service.import(PHRASE, 'pw');
  return { service, own, coinScript, asked, total: BigInt(values.reduce((a, b) => a + b, 0)) };
}

describe('the plan for a new asset', () => {
  it('destroys 500 EVR at the chain\'s own address, and the asset and its owner token go to the wallet', async () => {
    const { service, own, coinScript, total } = await walletWith([400 * EVR, 300 * EVR]);
    const plan = await service.buildIssue(NEW);
    const outputs = parseTxOutputs(plan.built.rawHex);
    const burnScript = bytesToHex(p2pkhScript(addressToHash160(EVRMORE_ISSUE.burn.root.address).hash));

    expect(plan.burnSats).toBe(500n * ASSET_SATS);
    expect(outputs.filter((o) => o.scriptHex === burnScript).map((o) => o.nValue)).toEqual([500n * ASSET_SATS]);
    expect(outputs[0]).toEqual({ nValue: total - plan.burnSats - plan.feeSats, scriptHex: coinScript });
    const made = outputs.slice(2).map((o) => decodeAssetScript(o.scriptHex, 'evr'));
    expect(made.map((m) => [m?.transfer.name, m?.transfer.amount])).toEqual([
      ['NEWTHING!', ASSET_SATS],
      ['NEWTHING', 1000n * ASSET_SATS],
    ]);
    expect(made.every((m) => m && bytesToHex(m.p2pkhHash160) === bytesToHex(addressToHash160(own).hash))).toBe(true);
    expect(plan.to).toBe(own);
    // The fee shown is the fee paid, and it clears the relay floor of 1000 a byte.
    expect(plan.feeSats).toBe(plan.built.feeSats);
    expect(plan.feeSats).toBeGreaterThanOrEqual(1000n * BigInt(plan.built.rawHex.length / 2));
    expect(plan.feeSats).toBeLessThan(ASSET_SATS);
  });

  it('says how much coin is missing when the wallet cannot pay the burn and the fee', async () => {
    const { service } = await walletWith([100 * EVR, 20 * EVR]);
    const short = await service.buildIssue(NEW).catch((e) => e);
    expect(short).toBeInstanceOf(NotEnoughCoinError);
    expect(short.burnSats).toBe(500n * ASSET_SATS);
    expect(short.haveSats).toBe(120n * ASSET_SATS);
    expect(short.feeSats).toBeGreaterThan(0n);
    expect(short.missingSats).toBe(380n * ASSET_SATS + short.feeSats);
  });

  it('is short when the coin covers the burn and not the fee', async () => {
    const { service } = await walletWith([500 * EVR]);
    const short = await service.buildIssue(NEW).catch((e) => e);
    expect(short).toBeInstanceOf(NotEnoughCoinError);
    expect(short.missingSats).toBe(short.feeSats);
  });

  it('spends no more coins than the burn and the fee need, the largest first', async () => {
    const { service, coinScript } = await walletWith([50 * EVR, 400 * EVR, 200 * EVR, 300 * EVR]);
    const plan = await service.buildIssue(NEW);
    // 400 and 300 pay it: the other two stay where they are.
    expect(parseTxOutputs(plan.built.rawHex)[0]).toEqual({
      nValue: 700n * ASSET_SATS - plan.burnSats - plan.feeSats,
      scriptHex: coinScript,
    });
  });

  it('builds nothing when the fee would be over what the chain allows for one transaction', async () => {
    // Small coins at the highest rate the wallet takes from a server: 72 of them are needed, over 1 EVR of fee.
    const { service } = await walletWith(Array.from({ length: 80 }, () => 7 * EVR), { coinPerKb: 1 });
    await expect(service.buildIssue(NEW)).rejects.toThrow('fee-too-high');
  });

  it('refuses an IPFS text the chain cannot store, and never makes the asset without it', async () => {
    const { service } = await walletWith([700 * EVR]);
    for (const ipfsText of ['bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi', 'hello', 'Qm123']) {
      await expect(service.buildIssue({ ...NEW, ipfsText })).rejects.toThrow('ipfs-unreadable');
    }
  });

  it('carries an IPFS hash it can read', async () => {
    const { service } = await walletWith([700 * EVR]);
    const plan = await service.buildIssue({ ...NEW, ipfsText: ` ${IPFS} ` });
    const asset = parseTxOutputs(plan.built.rawHex)[3].scriptHex;
    // 2 decimals, can be changed, has IPFS text, then its 34 bytes.
    expect(asset).toContain(`020101${bytesToHex(ipfsBytes(IPFS)!)}75`);
  });

  it('builds nothing on what a server claims a coin holds', async () => {
    const { service } = await walletWith([100 * EVR], { claim: (value) => value * 7 });
    await expect(service.buildIssue(NEW)).rejects.toThrow('input-value-mismatch');
  });

  it('builds nothing on a chain that has no assets to make', async () => {
    const { service } = await walletWith([700 * EVR]);
    await service.import(PHRASE, 'pw', 'bitcoin-mainnet');
    await expect(service.buildIssue(NEW)).rejects.toThrow();
  });
});

describe('whether a name is free', () => {
  it('asks the server for the name exactly as typed, every time', async () => {
    const { service, asked } = await walletWith([]);
    expect(await service.assetOnChain('NEWTHING#Tag-1')).toBeNull();
    expect(await service.assetOnChain('NEWTHING#Tag-1')).toBeNull();
    expect(asked.filter((a) => a.method === ELECTRUM_METHODS.assetGetMeta).map((a) => a.params)).toEqual([
      ['NEWTHING#Tag-1'],
      ['NEWTHING#Tag-1'],
    ]);
  });

  it('reads a taken name as taken', async () => {
    const { service } = await walletWith([], { meta: { sats_in_circulation: 5 * EVR, divisions: 3, reissuable: 1, has_ipfs: 0 } });
    expect(await service.assetOnChain('TAKEN')).toEqual({ units: 3, reissuable: true, hasIpfs: false });
  });

  it('takes an answer it cannot read as no answer, not as a free name', async () => {
    for (const meta of ['oops', [1]]) {
      const { service } = await walletWith([], { meta });
      await expect(service.assetOnChain('NEWTHING')).rejects.toThrow('asset-lookup-failed');
    }
  });
});
