// The plan a review shows before an asset is made or changed: what it pays, what
// it lacks, and what it refuses to build.
import { beforeEach, describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { base58 } from '@scure/base';
import { LiveWalletService } from './liveWallet';
import { MemoryStorageAdapter, setStorageForTests } from '../storage';
import { ELECTRUM_METHODS, PUBLIC_ELECTRUM_SERVERS } from './network';
import { deriveAddress, mnemonicToSeed, addressToHash160, addressToElectrumScripthash, p2pkhScript } from './keys';
import { EVRMORE_MAINNET } from './chainParams';
import { ASSET_SATS, EVRMORE_ISSUE, ipfsBytes, issueOutputs, type Issue } from './assetIssue';
import {
  assetOnChain, AssetLockedError, changesNothing, NoOwnerTokenError, NotInABlockError, NothingToChangeError, NotEnoughCoinError, whyNotNow, type AssetOnChain,
  type IssueRequest,
} from './assetIssuePlan';
import { IssueProblemError } from './assetIssue';
import type { ReadIssue } from './multisigIssue';
import { buildTransferAssetScript, decodeAssetScript } from './assetScript';
import { WssElectrumClient } from './electrumClient';
import { signOwnOutputs, txid as computeTxid, type SignableUtxo } from './txBuilder';
import { parseTx, parseTxOutputs } from './verifyUtxo';
import type { ElectrumClient } from './electrumTypes';
import { coherentUtxos, makePrevoutRaw } from '../../test/prevout';
import { answeredChain } from '../../test/electrumChain';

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

  it('is byte for byte what it was before a plan could also change an asset', async () => {
    const { service } = await walletWith([400 * EVR, 300 * EVR]);
    const plan = await service.buildIssue(NEW);
    expect(plan.built.rawHex).toBe([
      '0200000002f90df5d04d4912b0fb769ce12a12aca5586d9b61e1b1559cc8b5954d823ac337000000006b483045022100bebd',
      '3557c99a20e339498d3daff4bd41b18733220fa64881bd761f77a0f3d23902200f81ce50f07e91509749d2824cbc79902f38',
      'ec3d1d75f31bd2971b7ea801d2dd012103460d3d06ac110eb4880751b9406b869339ad845bfffcf3fdf167438f15f650fdff',
      'ffffff5574e0ae7ede98057bbd42459c5ac9463f0b7bd06be5ee1a518b7769d3f79522000000006b483045022100d6d1e844',
      'efe194702db87479ddf412fc2904c501223ae07b137c6ae5c7e191cc02205346c0c660bda1248c778faef3ab016c39c5633b',
      'd6034afb8e5dc8c81f456107012103460d3d06ac110eb4880751b9406b869339ad845bfffcf3fdf167438f15f650fdffffff',
      'ff04c05510a8040000001976a91430d45f1e2c0d24c8340bd0b634ce89c5b0e579b388ac00743ba40b0000001976a9149fce',
      '23b5eab1ad3c1d6892ccb7f7c9247454df9888ac00000000000000002a76a91430d45f1e2c0d24c8340bd0b634ce89c5b0e5',
      '79b388acc00e6576726f094e45575448494e47217500000000000000003476a91430d45f1e2c0d24c8340bd0b634ce89c5b0',
      'e579b388acc01865767271084e45575448494e4700e87648170000000201007500000000',
    ].join(''));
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
    expect(await service.assetOnChain('TAKEN')).toEqual({ units: 3, reissuable: true, supplySats: 5n * ASSET_SATS });
  });

  it('takes an answer it cannot read as no answer, not as a free name', async () => {
    for (const meta of ['oops', [1]]) {
      const { service } = await walletWith([], { meta });
      await expect(service.assetOnChain('NEWTHING')).rejects.toThrow('asset-lookup-failed');
    }
  });
});

// ---------------------------------------------------------------------------
// Changing an asset and making one under it: each spends the owner token of the
// asset above, and sends it back.
// ---------------------------------------------------------------------------

/** An owner token the server lists for one of the wallet's two addresses. */
interface Held {
  name: string;
  at: 0 | 1;
  /** It has moved since it was made, so it sits in a transfer's script. */
  sent?: boolean;
  /** What the chain really holds there, when that is not what the server says. */
  onChain?: string;
}

const STRANGER = 'Ef4EiYqL2C8LN6Y8AcV1shGFv6MV8hHCgF';
const scriptOf = (address: string) => bytesToHex(p2pkhScript(addressToHash160(address).hash));
const tokenBack = (name: string, to: string) => bytesToHex(buildTransferAssetScript(to, name, ASSET_SATS));

/** The script a token sits in until it moves: the owner output of what made it. */
function madeTokenScript(token: string, to: string): string {
  const made: Issue = { type: 'new', name: token.slice(0, -1), amountSats: ASSET_SATS, units: 0, reissuable: true };
  const scripts = issueOutputs(EVRMORE_ISSUE, made, { to, changeAddress: to, changeSats: 0n }).map((o) => bytesToHex(o.scriptPubKey));
  // Burn, (the parent's token back,) the new token, the new asset.
  return scripts.at(-2)!;
}

/** What the server answers about ABC unless a test says otherwise. */
const ABC = { sats_in_circulation: 1000 * EVR, divisions: 2, reissuable: true, has_ipfs: false };

async function holderOf(
  held: Held[],
  opts: {
    coins?: number[];
    meta?: object;
    /** Listed beside every token asked for, as the server does while something is unconfirmed. */
    also?: object[];
    via?: (server: ElectrumClient) => Promise<ElectrumClient>;
  } = {},
) {
  const seed = await mnemonicToSeed(PHRASE);
  const keys = [0, 1].map((i) => deriveAddress(seed, EVRMORE_MAINNET, 0, 0, i));
  const [first, second] = keys.map((k) => k.address);
  const raws = new Map<string, string>();
  const spendable = new Map<string, SignableUtxo>();
  const signable = (txid: string, vout: number, valueSats: bigint, scriptPubKeyHex: string, at: 0 | 1) =>
    spendable.set(`${txid}:${vout}`, {
      txid, vout, valueSats, scriptPubKeyHex, privateKey: keys[at].privateKey, publicKey: keys[at].publicKey,
    });

  const coins = coherentUtxos(
    (opts.coins ?? [700 * EVR]).map((value, i) => ({ tx_hash: (i + 1).toString(16).padStart(64, '0'), tx_pos: 0, height: 1900000, value })),
    raws,
    scriptOf(first),
  );
  for (const c of coins) signable(c.tx_hash, c.tx_pos, BigInt(c.value), scriptOf(first), 0);

  const tokens = held.map((t, i) => {
    const address = keys[t.at].address;
    const script = t.onChain ?? (t.sent ? tokenBack(t.name, address) : madeTokenScript(t.name, address));
    const raw = makePrevoutRaw((i + 100).toString(16).padStart(64, '0'), 1, 0, 0n, script);
    const txid = computeTxid(raw);
    raws.set(txid, raw);
    signable(txid, 0, ASSET_SATS, script, t.at);
    return {
      scripthash: addressToElectrumScripthash(address),
      utxo: { tx_hash: txid, tx_pos: 0, height: 1900000, value: EVR, asset: t.name },
    };
  });

  const asked: Array<{ method: string; params: unknown[] }> = [];
  const server: ElectrumClient = {
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string, params: unknown[] = []) => {
      asked.push({ method, params });
      if (method === ELECTRUM_METHODS.estimateFee) return 0.01 as never;
      if (method === ELECTRUM_METHODS.assetGetMeta) return (opts.meta ?? ABC) as never;
      if (method === ELECTRUM_METHODS.txGet) return raws.get(params[0] as string) as never;
      if (method === ELECTRUM_METHODS.listUnspent) {
        const [scripthash, asset] = params;
        if (asset === undefined) return (scripthash === addressToElectrumScripthash(first) ? coins : []) as never;
        const mine = tokens.filter((t) => t.scripthash === scripthash && t.utxo.asset === asset).map((t) => t.utxo);
        return [...(opts.also ?? []), ...mine] as never;
      }
      throw new Error(`unexpected method ${method}`);
    },
  };
  const service = new LiveWalletService(opts.via ? await opts.via(server) : server);
  await service.import(PHRASE, 'pw');
  await service.addReceiveAddress();

  /** The same transaction signed over exactly what the chain holds for each input, each by its own key. */
  const signedOverTheChain = (rawHex: string) => signOwnOutputs(
    parseTx(rawHex).inputs.map((i) => spendable.get(`${i.txid}:${i.vout}`)!),
    parseTxOutputs(rawHex).map((o) => ({ valueSats: o.nValue, scriptPubKey: hexToBytes(o.scriptHex) })),
    0n,
  ).rawHex;
  return { service, first, second, asked, tokens, signedOverTheChain };
}

const spent = (rawHex: string) => parseTx(rawHex).inputs.map((i) => i.txid);
const burnedAt = (rawHex: string, address: string) =>
  parseTxOutputs(rawHex).filter((o) => o.scriptHex === scriptOf(address)).map((o) => o.nValue);
/** Nothing was checked for signing, and so nothing was signed. */
const fetched = (asked: Array<{ method: string }>) => asked.filter((a) => a.method === ELECTRUM_METHODS.txGet);

const under = (name: string): IssueRequest => name.includes('#')
  ? { type: 'new', name, amountSats: ASSET_SATS, units: 0, reissuable: false, ipfsText: '' }
  : { ...NEW, name };
const MORE: IssueRequest = { type: 'reissue', name: 'ABC', amountSats: 5n * ASSET_SATS, units: 2, reissuable: true, ipfsText: '' };

describe('the owner token an issue spends', () => {
  it.each([
    ['ABC/SUB', 'ABC!', 100n, EVRMORE_ISSUE.burn.sub.address],
    ['ABC#tag', 'ABC!', 5n, EVRMORE_ISSUE.burn.unique.address],
    ['ABC/SUB#tag', 'ABC/SUB!', 5n, EVRMORE_ISSUE.burn.unique.address],
  ])('making %s spends %s, burns what that kind costs and sends the token back', async (name, token, evr, burn) => {
    const { service, first, tokens, signedOverTheChain } = await holderOf([{ name: token, at: 0 }]);
    const { built, burnSats, to } = await service.buildIssue(under(name));
    expect(spent(built.rawHex)[0]).toBe(tokens[0].utxo.tx_hash);
    expect(burnSats).toBe(evr * ASSET_SATS);
    expect(burnedAt(built.rawHex, burn)).toEqual([evr * ASSET_SATS]);
    expect(parseTxOutputs(built.rawHex)[2]).toEqual({ nValue: 0n, scriptHex: tokenBack(token, first) });
    expect(decodeAssetScript(parseTxOutputs(built.rawHex).at(-1)!.scriptHex)?.transfer.name).toBe(name);
    expect(to).toBe(first);
    expect(built.rawHex).toBe(signedOverTheChain(built.rawHex));
  });

  it('is found on the wallet\'s second address, signed with that key, and comes back to the first', async () => {
    const { service, first, second, tokens, signedOverTheChain } = await holderOf([{ name: 'ABC!', at: 1 }]);
    const { built } = await service.buildIssue(MORE);
    expect(second).not.toBe(first);
    expect(spent(built.rawHex)[0]).toBe(tokens[0].utxo.tx_hash);
    expect(parseTxOutputs(built.rawHex)[2].scriptHex).toBe(tokenBack('ABC!', first));
    expect(built.rawHex).toBe(signedOverTheChain(built.rawHex));
  });

  it.each([['just made', false], ['sent once', true]])('is signed over the script the chain has: one %s', async (_, sent) => {
    const { service, tokens, signedOverTheChain } = await holderOf([{ name: 'ABC!', at: 0, sent }]);
    const { built } = await service.buildIssue(MORE);
    expect(spent(built.rawHex)[0]).toBe(tokens[0].utxo.tx_hash);
    expect(built.rawHex).toBe(signedOverTheChain(built.rawHex));
  });

  it('is picked out of what the server lists with it, coin and other assets', async () => {
    const { service, tokens } = await holderOf([{ name: 'ABC!', at: 0 }], {
      also: [
        { tx_hash: 'd'.repeat(64), tx_pos: 0, height: 0, value: 20_000 * EVR, asset: null },
        { tx_hash: 'e'.repeat(64), tx_pos: 0, height: 0, value: EVR, asset: 'ABC' },
      ],
    });
    const { built } = await service.buildIssue(MORE);
    expect(spent(built.rawHex)[0]).toBe(tokens[0].utxo.tx_hash);
  });

  it.each([
    ['none at all', [] as Held[]],
    ['only that of another asset', [{ name: 'XYZ!', at: 0 }] as Held[]],
  ])('is asked for by name when the wallet holds %s, and nothing is signed', async (_, held) => {
    // Short of coin too: the missing token is what gets said.
    const { service, asked } = await holderOf(held, { coins: [EVR] });
    const refused = await service.buildIssue(under('ABC/SUB')).catch((e) => e);
    expect(refused).toBeInstanceOf(NoOwnerTokenError);
    expect(refused.token).toBe('ABC!');
    expect(fetched(asked)).toEqual([]);
  });

  it.each([
    ['another name', (own: string) => tokenBack('XYZ!', own)],
    ['another key', () => tokenBack('ABC!', STRANGER)],
  ])('is refused when what the chain holds there is a token of %s', async (_, script) => {
    const own = await ownAddress();
    const { service } = await holderOf([{ name: 'ABC!', at: 0, onChain: script(own) }]);
    await expect(service.buildIssue(MORE)).rejects.toThrow('input-verify-failed');
  });

  it('has its input counted in the fee', async () => {
    const { service } = await holderOf([{ name: 'ABC!', at: 0 }]);
    const { built, feeSats } = await service.buildIssue(MORE);
    expect(spent(built.rawHex)).toHaveLength(2);
    // The relay floor of 1000 a byte, over the transaction as it is.
    expect(feeSats).toBeGreaterThanOrEqual(1000n * BigInt(built.rawHex.length / 2));
    expect(feeSats).toBe(built.feeSats);
  });
});

describe('the plan for more of an asset', () => {
  const tail = (rawHex: string) => parseTxOutputs(rawHex).at(-1)!.scriptHex;

  it('is made on what the chain says when it is planned, and burns 100 EVR', async () => {
    const { service, first, asked } = await holderOf([{ name: 'ABC!', at: 0 }]);
    const { built, issue, burnSats } = await service.buildIssue(MORE);
    expect(asked.filter((a) => a.method === ELECTRUM_METHODS.assetGetMeta).map((a) => a.params)).toEqual([['ABC']]);
    expect(issue).toEqual({
      type: 'reissue', name: 'ABC', addSats: 5n * ASSET_SATS, units: 2, oldUnits: 2, supplySats: 1000n * ASSET_SATS, reissuable: true,
    });
    expect(burnSats).toBe(100n * ASSET_SATS);
    expect(burnedAt(built.rawHex, EVRMORE_ISSUE.burn.reissue.address)).toEqual([100n * ASSET_SATS]);
    expect(tail(built.rawHex)).toBe(
      bytesToHex(issueOutputs(EVRMORE_ISSUE, issue, { to: first, changeAddress: first, changeSats: 0n }).at(-1)!.scriptPubKey),
    );
    expect(decodeAssetScript(tail(built.rawHex))?.transfer).toEqual({ kind: 'reissue', name: 'ABC', amount: 5n * ASSET_SATS });
    // 0xff, "decimals as they are", then: can still be changed.
    expect(tail(built.rawHex).endsWith('ff0175')).toBe(true);
  });

  it('writes the decimal places only when they are added, and never takes any away', async () => {
    const { service } = await holderOf([{ name: 'ABC!', at: 0 }]);
    const plan = await service.buildIssue({ ...MORE, units: 4, reissuable: false });
    expect(tail(plan.built.rawHex).endsWith('040075')).toBe(true);
    await expect(service.buildIssue({ ...MORE, units: 1 })).rejects.toThrow('Decimal places can only be added.');
  });

  it('can add nothing and only change the IPFS text, and keeps the present one when none is typed', async () => {
    const { service } = await holderOf([{ name: 'ABC!', at: 0 }], { meta: { ...ABC, has_ipfs: true } });
    const changed = await service.buildIssue({ ...MORE, amountSats: 0n, ipfsText: IPFS });
    expect(tail(changed.built.rawHex).endsWith(`0000000000000000ff01${bytesToHex(ipfsBytes(IPFS)!)}75`)).toBe(true);
    const kept = await service.buildIssue({ ...MORE, amountSats: 0n, reissuable: false });
    expect(tail(kept.built.rawHex).endsWith('0000000000000000ff0075')).toBe(true);
    expect(kept.issue.ipfs).toBeUndefined();
    await expect(service.buildIssue({ ...MORE, ipfsText: 'hello' })).rejects.toThrow('ipfs-unreadable');
  });

  it.each([
    ['nothing typed', ABC, {}],
    ['only the IPFS hash it has', { ...ABC, has_ipfs: true, ipfs: IPFS }, { ipfsText: IPFS }],
    ['the decimal places it has had since the screen read it', { ...ABC, divisions: 4 }, { units: 4 }],
  ])('is refused where it would change nothing: %s', async (_, meta, over) => {
    const { service, asked } = await holderOf([{ name: 'ABC!', at: 0 }], { meta });
    const refused = await service.buildIssue({ ...MORE, amountSats: 0n, ...over }).catch((e) => e);
    expect(refused).toBeInstanceOf(NothingToChangeError);
    expect(fetched(asked)).toEqual([]);
  });

  it('is refused for a locked asset, and nothing is signed', async () => {
    const { service, asked } = await holderOf([{ name: 'ABC!', at: 0 }], { meta: { ...ABC, reissuable: false } });
    const refused = await service.buildIssue(MORE).catch((e) => e);
    expect(refused).toBeInstanceOf(AssetLockedError);
    expect(refused.asset).toBe('ABC');
    expect(fetched(asked)).toEqual([]);
  });

  // Height -1 is the server's word for "from my mempool". Such a count is what will be, or, for some seconds
  // after the block, the block's change counted twice.
  it('is refused while the server reads the asset from its mempool, and nothing is signed', async () => {
    const meta = { ...ABC, source: { height: -1 } };
    const { service, asked } = await holderOf([{ name: 'ABC!', at: 0 }], { meta });
    const refused = await service.buildIssue(MORE).catch((e) => e);
    expect(refused).toBeInstanceOf(NotInABlockError);
    expect(refused.asset).toBe('ABC');
    expect(fetched(asked)).toEqual([]);
  });

  it('knows a read from the mempool by its source height, and a read from blocks by any other', async () => {
    const read = (source?: { height: number }) =>
      assetOnChain({ request: async () => ({ ...ABC, ...(source ? { source } : {}) }) } as unknown as ElectrumClient, 'ABC');
    expect((await read({ height: -1 }))?.pending).toBe(true);
    expect((await read({ height: 1900000 }))?.pending).toBeUndefined();
    expect((await read())?.pending).toBeUndefined();
  });

  it('is refused for a name the chain does not know', async () => {
    const { service, asked } = await holderOf([{ name: 'ABC!', at: 0 }], { meta: {} });
    await expect(service.buildIssue(MORE)).rejects.toThrow('unknown-asset');
    expect(fetched(asked)).toEqual([]);
  });

  it.each([
    ['no decimal places', { ...ABC, divisions: undefined }],
    ['more decimal places than an asset has', { ...ABC, divisions: 9 }],
    ['half a decimal place', { ...ABC, divisions: 1.5 }],
    ['decimal places below none', { ...ABC, divisions: -1 }],
    ['no supply', { ...ABC, sats_in_circulation: undefined }],
    ['a supply below nothing', { ...ABC, sats_in_circulation: -1 }],
    ['a supply already rounded', { ...ABC, sats_in_circulation: 2 ** 60 }],
  ])('is not made on an answer with %s', async (_, meta) => {
    const { service } = await holderOf([{ name: 'ABC!', at: 0 }], { meta });
    await expect(service.buildIssue(MORE)).rejects.toThrow('asset-lookup-failed');
  });

  it('counts a supply above 2^53 in its smallest unit exactly', async () => {
    // One smallest unit short of all there can be. As a number it reads as all of it.
    const meta = '{"sats_in_circulation": 2099999999999999999, "divisions": 8, "reissuable": true, "has_ipfs": false}';
    const { service } = await holderOf([{ name: 'ABC!', at: 0 }], {
      via: (server) => overTheWire(server, { [ELECTRUM_METHODS.assetGetMeta]: meta }),
    });
    const { issue } = await service.buildIssue({ ...MORE, amountSats: 1n, units: 8 });
    expect(issue.type === 'reissue' && issue.supplySats).toBe(2_099_999_999_999_999_999n);
    await expect(service.buildIssue({ ...MORE, amountSats: 2n, units: 8 })).rejects.toThrow('The most there can be');
  });
});

describe('whether a change would change anything', () => {
  const OTHER_IPFS = 'QmT5NvUtoM5nWFfrQdVrFtvGfKFmG7AHE8P34isapyhCxX';
  const TXID = 'ab'.repeat(32);
  const now = { units: 2, reissuable: true, ipfs: IPFS, supplySats: 1000n * ASSET_SATS };
  const bare = { units: 2, reissuable: true, supplySats: 1000n * ASSET_SATS };
  /** The server writes a transaction id as it writes a hash: its 34 bytes in base 58. */
  const withTxid = { ...now, ipfs: base58.encode(ipfsBytes(TXID)!) };
  const asIs: IssueRequest = { ...MORE, amountSats: 0n };

  it.each([
    ['nothing is typed', now, {}],
    ['the IPFS hash it has is typed again', now, { ipfsText: ` ${IPFS} ` }],
    ['the transaction id it has is typed again, in capitals', withTxid, { ipfsText: TXID.toUpperCase() }],
  ])('would not where %s', (_, chain, over) => {
    expect(changesNothing({ ...asIs, ...over }, chain)).toBe(true);
  });

  it.each([
    ['one more is made', now, { amountSats: 1n }],
    ['decimal places are added', now, { units: 3 }],
    ['it is locked', now, { reissuable: false }],
    ['another IPFS hash is typed', now, { ipfsText: OTHER_IPFS }],
    ['a first IPFS hash is typed', bare, { ipfsText: IPFS }],
    ['text that cannot be stored is typed, which is refused as that', now, { ipfsText: 'hello' }],
  ])('would where %s', (_, chain, over) => {
    expect(changesNothing({ ...asIs, ...over }, chain)).toBe(false);
  });

  it('reads the IPFS text the asset has along with the rest', async () => {
    const { service } = await holderOf([], { meta: { ...ABC, has_ipfs: true, ipfs: IPFS } });
    expect((await service.assetOnChain('ABC'))?.ipfs).toBe(IPFS);
  });
});

// The bytes of a shared wallet's proposal say what is asked, not what the asset is today.
describe('why what a proposal asks cannot happen as the chain stands', () => {
  const today: AssetOnChain = { units: 2, reissuable: true, supplySats: 1000n * ASSET_SATS };
  const made: ReadIssue = { type: 'new', name: 'ABC', amountSats: ASSET_SATS, units: 0, reissuable: true };
  /** More of ABC, its decimal places left as they are. */
  const more: ReadIssue = { type: 'reissue', name: 'ABC', addSats: 5n * ASSET_SATS, units: null, reissuable: true };
  const why = (issue: ReadIssue, now: AssetOnChain | null) => whyNotNow(EVRMORE_ISSUE, issue, now);

  it('is nothing for a name that is free, and that it is taken for one that is not', () => {
    expect(why(made, null)).toBeNull();
    expect(why(made, today)?.message).toBe('name-taken');
    expect(why(made, { ...today, pending: true })?.message).toBe('name-taken');
  });

  it('takes no answer of an asset to be changed for no answer, not for a free name', () => {
    expect(why(more, null)?.message).toBe('unknown-asset');
  });

  it('is that a change is in no block yet, or that the asset is fixed for good', () => {
    expect(why(more, { ...today, pending: true })).toBeInstanceOf(NotInABlockError);
    expect(why(more, { ...today, reissuable: false })).toBeInstanceOf(AssetLockedError);
  });

  it.each<[string, Partial<AssetOnChain>, Partial<ReadIssue>]>([
    ['nothing is asked', {}, { addSats: 0n }],
    ['the places asked are those it has', {}, { addSats: 0n, units: 2 }],
    ['the IPFS text asked is the one it has', { ipfs: IPFS }, { addSats: 0n, ipfs: ipfsBytes(IPFS)! }],
  ])('is that it would change nothing where %s', (_, now, asked) => {
    expect(why({ ...more, ...asked } as ReadIssue, { ...today, ...now })).toBeInstanceOf(NothingToChangeError);
  });

  it.each<[string, Partial<AssetOnChain>, Partial<ReadIssue>]>([
    ['one more of the smallest is made', {}, { addSats: ASSET_SATS / 100n }],
    ['it is only locked', {}, { addSats: 0n, reissuable: false }],
    ['only places are added', {}, { addSats: 0n, units: 3 }],
    ['only a first IPFS text is given', {}, { addSats: 0n, ipfs: ipfsBytes(IPFS)! }],
    ['the supply comes to exactly the most there can be', { supplySats: 2_099_999_999_500_000_000n }, {}],
  ])('is nothing where %s', (_, now, asked) => {
    expect(why({ ...more, ...asked } as ReadIssue, { ...today, ...now })).toBeNull();
  });

  it.each<[string, Partial<AssetOnChain>, Partial<ReadIssue>, string]>([
    ['the places would go down', { units: 4 }, { units: 2 }, 'Decimal places can only be added.'],
    ['the amount is finer than the places it keeps', { units: 0 }, { addSats: ASSET_SATS / 2n }, 'The amount has more decimal places than the asset.'],
    // The node holds the amount to what the asset has today, whatever places are added with it.
    ['the amount is finer than the places it has today', { units: 0 }, { addSats: ASSET_SATS / 2n, units: 2 }, 'The amount has more decimal places than the asset.'],
    ['the supply would pass the most there can be', { supplySats: 2_099_999_999_500_000_001n }, {}, 'The most there can be is 21,000,000,000.'],
  ])('is the rule, in words, where %s', (_, now, asked, words) => {
    const refused = why({ ...more, ...asked } as ReadIssue, { ...today, ...now });
    expect(refused).toBeInstanceOf(IssueProblemError);
    expect(refused?.message).toBe(words);
  });
});

/** The same server reached through the wallet's real client, where a reply's text
 *  becomes numbers. What `raw` holds is sent word for word. */
async function overTheWire(server: ElectrumClient, raw: Record<string, string>): Promise<ElectrumClient> {
  class Wire {
    static OPEN = 1;
    readyState = 1;
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    constructor() {
      queueMicrotask(() => this.onopen?.());
    }
    send(line: string) {
      if (answeredChain(line, (data) => this.onmessage?.({ data }))) return;
      const { id, method, params } = JSON.parse(line) as { id: number; method: string; params: unknown[] };
      void (async () => {
        const result = method === ELECTRUM_METHODS.version
          ? '["ElectrumX","1.4"]'
          : raw[method] ?? JSON.stringify(await server.request(method, params));
        this.onmessage?.({ data: `{"jsonrpc": "2.0", "id": ${id}, "result": ${result}}` });
      })();
    }
    close() {}
  }
  const client = new WssElectrumClient(PUBLIC_ELECTRUM_SERVERS, { WebSocketImpl: Wire as unknown as typeof WebSocket });
  await client.connect();
  return client;
}
