// An asset that has not moved since it was made sits in the script that made it
// (issue, owner or reissue), not in a transfer's. The node checks a spend's
// signature against that script, so that is what has to be signed.
import { beforeEach, describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { LiveWalletService } from './liveWallet';
import { MemoryStorageAdapter, setStorageForTests } from '../storage';
import { ELECTRUM_METHODS } from './network';
import { deriveAddress, mnemonicToSeed, addressToHash160, p2pkhScript } from './keys';
import { EVRMORE_MAINNET } from './chainParams';
import { buildTransferAssetScriptFromHash160 } from './assetScript';
import { ASSET_SATS, EVRMORE_ISSUE, issueOutputs, type Issue } from './assetIssue';
import { signOwnOutputs, txid as computeTxid, type SignableUtxo } from './txBuilder';
import { parseTxOutputs } from './verifyUtxo';
import type { ElectrumClient } from './electrumTypes';
import { coherentUtxos, makePrevoutRaw } from '../../test/prevout';

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const RECIPIENT = 'Ef4EiYqL2C8LN6Y8AcV1shGFv6MV8hHCgF';
const COIN = { tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1900000, value: 100_000_000 };

beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));

async function ownKey() {
  return deriveAddress(await mnemonicToSeed(PHRASE), EVRMORE_MAINNET, 0, 0, 0);
}

/** The script the chain holds for what `issue` made under `name`, paid to `to`. */
function madeScript(issue: Issue, to: string, name: string): string {
  const scripts = issueOutputs(EVRMORE_ISSUE, issue, { to, changeAddress: to, changeSats: 0n })
    .map((o) => bytesToHex(o.scriptPubKey));
  const nameHex = bytesToHex(new TextEncoder().encode(name));
  const lengthHex = name.length.toString(16).padStart(2, '0');
  const found = scripts.filter((s) => s.startsWith('76a914') && s.includes(lengthHex + nameHex));
  expect(found).toHaveLength(1);
  return found[0];
}

/** A wallet holding one plain coin and `amount` of `name` under `script`. */
async function walletHolding(script: string, amount: bigint, alsoListed: object[] = []) {
  const key = await ownKey();
  const coinScript = bytesToHex(p2pkhScript(addressToHash160(key.address).hash));
  const raws = new Map<string, string>();
  const [coin] = coherentUtxos([COIN], raws, coinScript);
  const assetRaw = makePrevoutRaw('c'.repeat(64), 1, 0, 0n, script);
  const asset = { tx_hash: computeTxid(assetRaw), tx_pos: 0, height: 1900000, value: Number(amount) };
  raws.set(asset.tx_hash, assetRaw);

  /** Every asset name the server was asked about. */
  const asked: string[] = [];
  const client: ElectrumClient = {
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string, params: unknown[] = []) => {
      const named = params[method === ELECTRUM_METHODS.assetGetMeta ? 0 : 1];
      if (typeof named === 'string') asked.push(named);
      if (method === ELECTRUM_METHODS.getBalance) return { confirmed: Number(amount), unconfirmed: 0 } as never;
      if (method === ELECTRUM_METHODS.estimateFee) return 0.001 as never;
      if (method === ELECTRUM_METHODS.assetGetMeta) {
        return { sats_in_circulation: Number(amount), divisions: 0, reissuable: true, has_ipfs: false } as never;
      }
      if (method === ELECTRUM_METHODS.listUnspent) return (params[1] ? [asset, ...alsoListed] : [coin]) as never;
      if (method === ELECTRUM_METHODS.txGet) return raws.get(params[0] as string) as never;
      throw new Error(`unexpected method ${method}`);
    },
  };
  const service = new LiveWalletService(client);
  await service.import(PHRASE, 'pw');

  const signable = (txid: string, vout: number, valueSats: bigint, scriptPubKeyHex: string): SignableUtxo => ({
    txid, vout, valueSats, scriptPubKeyHex, privateKey: key.privateKey, publicKey: key.publicKey,
  });
  /** The same transaction signed over exactly what the chain holds for each input. */
  const signedOverTheChain = (rawHex: string) => signOwnOutputs(
    [signable(asset.tx_hash, 0, amount, script), signable(coin.tx_hash, coin.tx_pos, BigInt(coin.value), coinScript)],
    parseTxOutputs(rawHex).map((o) => ({ valueSats: o.nValue, scriptPubKey: hexToBytes(o.scriptHex) })),
    0n,
  ).rawHex;
  return { service, signedOverTheChain, asked };
}

const FRESH: Issue = {
  type: 'new', name: 'NEWTHING', amountSats: 5n * ASSET_SATS, units: 0, reissuable: true,
};
const MORE: Issue = {
  type: 'reissue', name: 'NEWTHING', addSats: 5n * ASSET_SATS, oldUnits: 0, units: 0, reissuable: true,
  supplySats: 5n * ASSET_SATS,
};

describe('sending an asset that has not moved since it was made', () => {
  it.each([
    ['a new asset', FRESH, 'NEWTHING', 5n * ASSET_SATS],
    ['its owner token', FRESH, 'NEWTHING!', ASSET_SATS],
    ['what was issued afterwards', MORE, 'NEWTHING', 5n * ASSET_SATS],
  ])('signs %s over the script the chain has', async (_, issue, name, amount) => {
    const script = madeScript(issue, (await ownKey()).address, name);
    const { service, signedOverTheChain } = await walletHolding(script, amount);
    const plan = await service.buildAssetSend(RECIPIENT, name, amount);
    expect(plan.built.rawHex).toBe(signedOverTheChain(plan.built.rawHex));
  });
});

// Asked for one asset, the server answers with the address's other unconfirmed
// outputs too: coin, and other assets.
describe('what else the server lists when asked for one asset', () => {
  it.each([
    ['unconfirmed coin', { tx_hash: 'd'.repeat(64), tx_pos: 0, height: 0, value: 20_000_000_000, asset: null }],
    ['another asset', { tx_hash: 'e'.repeat(64), tx_pos: 0, height: 0, value: 500_000_000, asset: 'NEWTHING' }],
  ])('leaves %s out of the send', async (_, stray) => {
    const script = madeScript(FRESH, (await ownKey()).address, 'NEWTHING!');
    const { service, signedOverTheChain } = await walletHolding(script, ASSET_SATS, [stray]);
    const plan = await service.buildAssetSend(RECIPIENT, 'NEWTHING!', ASSET_SATS);
    expect(plan.built.rawHex).toBe(signedOverTheChain(plan.built.rawHex));
  });
});

describe('a unique asset, its tag in small letters', () => {
  async function holdingIt() {
    const own = addressToHash160((await ownKey()).address).hash;
    return walletHolding(bytesToHex(buildTransferAssetScriptFromHash160(own, 'ABC#Tag7a', ASSET_SATS)), ASSET_SATS);
  }

  it('is looked for on the wallet\'s addresses by that name', async () => {
    const { service, asked } = await holdingIt();
    expect(await service.keysHoldingAsset('abc#Tag7a')).toHaveLength(1);
    expect(asked).toEqual(['ABC#Tag7a']);
  });

  it('is sent by that name', async () => {
    const { service, asked, signedOverTheChain } = await holdingIt();
    const plan = await service.buildAssetSend(RECIPIENT, 'abc#Tag7a', ASSET_SATS);
    expect([...new Set(asked)]).toEqual(['ABC#Tag7a']);
    expect(plan.built.rawHex).toContain(bytesToHex(new TextEncoder().encode('ABC#Tag7a')));
    expect(plan.built.rawHex).toBe(signedOverTheChain(plan.built.rawHex));
  });
});
