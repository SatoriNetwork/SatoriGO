// The channel on a real Evrmore node: every transaction here is built by this code and judged by a
// regtest with mainnet's standardness rules. Skipped unless EVR_CLI says how to reach one, its wallet
// holding coin, started with -regtest -txindex -addressindex -assetindex -acceptnonstdtxn=0:
//   EVR_CLI="/path/to/evrmore-cli -regtest -datadir=... -rpcport=..." npx vitest run channel.regtest
// It moves the node's clock forward (setmocktime), so give it a node of its own.
import { execFileSync } from 'node:child_process';
import { describe, it, expect, beforeAll } from 'vitest';
import * as secp256k1 from '@noble/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  bestCommitment,
  buildClaim,
  buildFunding,
  buildReclaim,
  channelScript,
  claimDeadline,
  keepCommitments,
  offered,
  readCommitment,
  signCommitment,
  timeoutOfDays,
  type Amounts,
  type Channel,
  type ChannelCoin,
  type Commitment,
} from './channel';
import { buildTransferAssetScriptFromHash160 } from './assetScript';
import { EVRMORE_TESTNET as NET } from './chainParams';
import type { ElectrumClient } from './electrumTypes';
import { hash160, p2pkhScript, pubkeyToAddress } from './keys';
import { p2shAddress, p2shOutputScript, p2shScriptSig, readP2shUtxos, signP2shInput, txFromHex } from './p2sh';
import { serializeSignedTx, signP2pkhInput, unsignedTx, type SignableUtxo, type TxOut } from './txBuilder';

const CLI = (process.env.EVR_CLI ?? '').split(' ').filter(Boolean);
const COIN = 100_000_000n;
const money = (coin: bigint, assets: Record<string, bigint> = {}): Amounts => ({ coin, assets });

function node<T = string>(...args: unknown[]): T {
  const out = execFileSync(CLI[0], [...CLI.slice(1), ...args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  try {
    return JSON.parse(out) as T;
  } catch {
    return out as T;
  }
}
const mine = (blocks = 1) => node('generatetoaddress', blocks, node('getnewaddress'));
const tip = () => node<{ blocks: number; mediantime: number }>('getblockchaininfo');

/** Sends it if the node's mempool takes it, and mines it; the node's reason if not. */
function send(rawHex: string): string {
  const [result] = node<{ allowed: boolean; 'reject-reason'?: string }[]>('testmempoolaccept', [rawHex]);
  if (!result.allowed) return result['reject-reason'] ?? 'refused';
  node('sendrawtransaction', rawHex);
  mine();
  return 'accepted';
}
const judge = (rawHex: string) => !!node<{ allowed: boolean }[]>('testmempoolaccept', [rawHex])[0].allowed;

interface Row {
  txid: string;
  outputIndex: number;
  satoshis: number;
  script: string;
  height: number;
}
const rows = (address: string, assetName?: string) =>
  node<Row[]>('getaddressutxos', { addresses: [address], ...(assetName ? { assetName } : {}) });

function person() {
  const key = secp256k1.utils.randomPrivateKey();
  const pub = secp256k1.getPublicKey(key, true);
  const address = pubkeyToAddress(pub, NET);
  const utxos = (assetName?: string): SignableUtxo[] =>
    rows(address, assetName).map((r) => ({
      txid: r.txid,
      vout: r.outputIndex,
      valueSats: assetName ? 0n : BigInt(r.satoshis),
      scriptPubKeyHex: r.script,
      privateKey: key,
      publicKey: pub,
    }));
  const holds = (assetName?: string) => rows(address, assetName).reduce((sum, r) => sum + BigInt(r.satoshis), 0n);
  const script = p2pkhScript(hash160(pub));
  return { key, pub, address, script, utxos, holds };
}
type Person = ReturnType<typeof person>;

function give(who: Person, coins: number) {
  node('sendtoaddress', who.address, coins);
  mine();
}
let issued = 0;
function giveAsset(who: Person, units: number): string {
  const name = `CHANNEL${tip().blocks}X${++issued}`;
  node('issue', name, units);
  mine();
  node('transfer', name, units, who.address);
  mine();
  return name;
}

function parties(timeout: number) {
  const sender = person();
  const receiver = person();
  const steps: Record<string, bigint> = {};
  const channel: Channel = {
    script: channelScript({ senderPubkey: sender.pub, receiverPubkey: receiver.pub, timeout }),
    net: NET,
    // The node issues an asset with no divisions: it moves in whole units.
    steps,
  };
  const address = p2shAddress(channel.script, NET);
  const assets: string[] = [];
  /** The channel's coins as the wallet reads them, each checked against its own transaction. */
  async function coins(): Promise<ChannelCoin[]> {
    const listed = [undefined, ...assets].flatMap((a) => rows(address, a));
    const client = {
      isConnected: () => true,
      request: async (method: string, params: string[]) =>
        method === 'blockchain.transaction.get'
          ? node('getrawtransaction', params[0])
          : listed.map((r) => ({ tx_hash: r.txid, tx_pos: r.outputIndex, height: r.height, value: r.satoshis })),
    } as unknown as ElectrumClient;
    const read = await readP2shUtxos(client, channel.script, NET);
    return read.map((c) => ({ ...c, height: listed.find((r) => r.txid === c.txid && r.outputIndex === c.vout)!.height }));
  }
  const open = (pay: Amounts) => {
    assets.push(...Object.keys(pay.assets).filter((a) => !assets.includes(a)));
    for (const name of assets) steps[name] = COIN;
    const own = [...sender.utxos(), ...Object.keys(pay.assets).flatMap((a) => sender.utxos(a))];
    return send(buildFunding(channel, { pay, own }).rawHex);
  };
  const sign = async (pay: Amounts, known: Commitment[] = []) =>
    signCommitment(channel, { coins: await coins(), known, pay, senderKey: sender.key });
  const incoming = async () => ({ coins: await coins(), address, receiverPubkey: receiver.pub });
  async function claim(commitment: Commitment) {
    const built = buildClaim(channel, {
      commitment,
      coins: await coins(),
      address,
      receiverKey: receiver.key,
      own: receiver.utxos(),
    });
    return { ...built, verdict: send(built.rawHex) };
  }
  const takeBack = async () =>
    buildReclaim(channel, { coins: await coins(), senderKey: sender.key, own: sender.utxos() }).rawHex;
  return { sender, receiver, channel, address, coins, open, sign, incoming, claim, takeBack };
}
type Parties = ReturnType<typeof parties>;

type Part = { own: SignableUtxo } | { coin: ChannelCoin; signature: string };
/** What the receiver can build from signatures held: any inputs and outputs, its own signature
 *  beside the payer's. */
function attempt({ channel, receiver }: Parties, parts: Part[], outputs: TxOut[]): string {
  const tx = unsignedTx(
    parts.map((p) => ('own' in p ? p.own : p.coin)),
    outputs,
  );
  parts.forEach((part, i) => {
    tx.inputs[i].scriptSig =
      'own' in part
        ? signP2pkhInput(tx, i, hexToBytes(part.own.scriptPubKeyHex), receiver.key, receiver.pub)
        : p2shScriptSig(
            [new Uint8Array(0), hexToBytes(part.signature), signP2shInput(tx, i, channel.script, receiver.key), Uint8Array.of(1)],
            channel.script,
          );
  });
  return serializeSignedTx(tx).rawHex;
}
const FEE = 2_000_000n;
const coinTo = (script: Uint8Array, valueSats: bigint): TxOut => ({ valueSats, scriptPubKey: script });

describe.skipIf(CLI.length === 0)('payment channel on a strict regtest', () => {
  beforeAll(() => {
    // The clock is moved below to pass a lock in time; never let it go backwards between runs.
    const last = node<{ time: number }>('getblock', node('getbestblockhash')).time;
    node('setmocktime', Math.max(last, Math.floor(Date.now() / 1000)) + 1);
    mine();
  });

  it('coins: open, pay, pay more, claim, pay again, take back after the lock and not before', async () => {
    const p = parties(10);
    give(p.sender, 50);
    expect(p.open(money(10n * COIN))).toBe('accepted');

    const first = await p.sign(money(1n * COIN));
    const second = await p.sign(money(3n * COIN), [first.commitment]);
    expect(await p.takeBack().then(send)).toContain('non-BIP68-final');

    let kept = keepCommitments(p.channel, [], first.commitment, await p.coins());
    kept = keepCommitments(p.channel, kept, second.commitment, await p.coins());
    const chosen = bestCommitment(p.channel, kept, await p.incoming())!;
    expect(chosen.commitment).toEqual(second.commitment);
    expect(chosen.read.confirmed).toBe(true);

    // More than offered: the signed output lowered by a coin.
    const offer = txFromHex(second.commitment.partialTxHex);
    const [held] = await p.coins();
    const greedy = attempt(
      p,
      [{ coin: held, signature: second.commitment.senderSigs[0] }],
      [coinTo(p2shOutputScript(p.channel.script), offer.outputs[0].valueSats - COIN), coinTo(p.receiver.script, 4n * COIN)],
    );
    expect(judge(greedy)).toBe(false);

    const claimed = await p.claim(second.commitment);
    expect(claimed.verdict).toBe('accepted');
    expect(p.receiver.holds()).toBe(3n * COIN);
    expect(claimed.read.paid.coin).toBe(3n * COIN);

    // What returned to the channel is a new coin: paid from again.
    const third = await p.sign(money(2n * COIN), [first.commitment, second.commitment]);
    expect((await p.claim(third.commitment)).verdict).toBe('accepted');
    expect(p.receiver.holds()).toBe(5n * COIN);

    const [left] = await p.coins();
    const deadline = claimDeadline(p.channel, [left.height!])!;
    mine(deadline - 1 - tip().blocks);
    expect(await p.takeBack().then(send)).toContain('non-BIP68-final');
    mine();
    const before = p.sender.holds();
    expect(await p.takeBack().then(send)).toBe('accepted');
    expect(p.sender.holds() - before).toBeGreaterThan(left.valueSats - FEE);
    expect(await p.coins()).toEqual([]);
  });

  it('a coin and an asset: the receiver gets no more than offered of either; a lock in time', async () => {
    const p = parties(timeoutOfDays(1));
    give(p.sender, 20);
    const name = giveAsset(p.sender, 1000);
    expect(p.open(money(1n * COIN, { [name]: 100n * COIN }))).toBe('accepted');

    const first = await p.sign(money(0n, { [name]: 10n * COIN }));
    const second = await p.sign(money(COIN / 2n, { [name]: 25n * COIN }), [first.commitment]);
    const [coinHeld, assetHeld] = (await p.coins()).sort((a) => (a.assetName ? 1 : -1));
    expect([coinHeld.assetName, assetHeld.assetName]).toEqual([undefined, name]);

    // The asset input alone, with the receiver's own coin standing at the coin's index.
    give(p.receiver, 3);
    const [own] = p.receiver.utxos();
    const offer = txFromHex(second.commitment.partialTxHex);
    const signature = second.commitment.senderSigs[1];
    const assetToMe = (amount: bigint): TxOut => ({
      valueSats: 0n,
      scriptPubKey: buildTransferAssetScriptFromHash160(hash160(p.receiver.pub), name, amount),
    });
    const parts: Part[] = [{ own }, { coin: assetHeld, signature }];
    const all = [coinTo(p.receiver.script, own.valueSats - offer.outputs[0].valueSats - FEE), offer.outputs[0], assetToMe(100n * COIN)];
    expect(judge(attempt(p, parts, all)), "the coin's output put at the asset's index").toBe(false);
    const asSigned = [coinTo(p.receiver.script, own.valueSats - FEE), offer.outputs[1], assetToMe(25n * COIN)];
    expect(judge(attempt(p, parts, asSigned)), 'as signed, for what was offered').toBe(true);
    const more = [coinTo(p.receiver.script, own.valueSats - FEE), offer.outputs[1], assetToMe(26n * COIN)];
    expect(judge(attempt(p, parts, more))).toBe(false);

    const claimed = await p.claim(second.commitment);
    expect(claimed.verdict).toBe('accepted');
    expect(p.receiver.holds(name)).toBe(25n * COIN);
    expect(p.receiver.holds()).toBe(3n * COIN + COIN / 2n);

    const left = await p.coins();
    const since = left.map((c) => node<{ mediantime: number }>('getblock', node('getblockhash', c.height! - 1)).mediantime);
    const deadline = claimDeadline(p.channel, since)!;
    // Six blocks at one time make it the median.
    node('setmocktime', deadline - 1);
    mine(6);
    expect(tip().mediantime).toBe(deadline - 1);
    expect(await p.takeBack().then(send)).toContain('non-BIP68-final');
    node('setmocktime', deadline);
    mine(6);
    expect(await p.takeBack().then(send)).toBe('accepted');
    expect(p.sender.holds(name)).toBe(975n * COIN);
  });

  it('two coins: two commitments mixed any way are worth no more than the last offer', async () => {
    const p = parties(timeoutOfDays(90));
    give(p.sender, 30);
    expect(p.open(money(10n * COIN))).toBe('accepted');
    expect(p.open(money(10n * COIN))).toBe('accepted');

    const first = await p.sign(money((85n * COIN) / 10n));
    const second = await p.sign(money(12n * COIN), [first.commitment]);
    const all = [first.commitment, second.commitment];
    const limit = offered(p.channel, all, await p.coins()).coin;
    expect(limit).toBeGreaterThanOrEqual(12n * COIN);
    expect(limit).toBeLessThan(12n * COIN + FEE);

    give(p.receiver, 25);
    const [own] = p.receiver.utxos();
    const coins = await p.coins();
    const at = (c: Commitment, i: number) => {
      const tx = txFromHex(c.partialTxHex);
      const coin = coins.find((x) => x.txid === tx.inputs[i].txid)!;
      return { part: { coin, signature: c.senderSigs[i] }, output: tx.outputs[i] };
    };
    /** Everything the chosen pairs leave over, taken: what the receiver ends up ahead. */
    const take = (parts: Part[], signed: TxOut[], channelIn: bigint) => {
      const out = signed.reduce((sum, o) => sum + o.valueSats, 0n);
      const rest = channelIn + own.valueSats - out - FEE;
      const mineSigned = signed
        .filter((o) => bytesToHex(o.scriptPubKey) === bytesToHex(p.receiver.script))
        .reduce((sum, o) => sum + o.valueSats, 0n);
      return { raw: attempt(p, parts, [...signed, coinTo(p.receiver.script, rest)]), gain: rest + mineSigned - own.valueSats };
    };
    let accepted = 0;
    for (const a of all) {
      for (const b of all) {
        const pairs = [at(a, 0), at(b, 1)];
        const channelIn = pairs.reduce((sum, x) => sum + x.part.coin.valueSats, 0n);
        const { raw, gain } = take([...pairs.map((x) => x.part), { own }], pairs.map((x) => x.output), channelIn);
        if (judge(raw)) {
          accepted++;
          expect(gain).toBeLessThanOrEqual(limit);
        }
        // One commitment's signature over the other's output.
        if (a !== b) {
          const crossed = take([pairs[0].part, pairs[1].part, { own }], [at(b, 0).output, pairs[1].output], channelIn);
          if (bytesToHex(at(b, 0).output.scriptPubKey) !== bytesToHex(pairs[0].output.scriptPubKey) || at(b, 0).output.valueSats !== pairs[0].output.valueSats) {
            expect(judge(crossed.raw)).toBe(false);
          }
        }
      }
    }
    expect(accepted).toBe(4);
    // Each input alone, the receiver's own coin at the other index.
    for (const i of [0, 1]) {
      const pair = at(second.commitment, i);
      const parts: Part[] = i === 0 ? [pair.part, { own }] : [{ own }, pair.part];
      const signed = i === 0 ? [pair.output] : [coinTo(p.receiver.script, 1000n), pair.output];
      const { raw, gain } = take(parts, signed, pair.part.coin.valueSats);
      expect(judge(raw)).toBe(true);
      expect(gain).toBeLessThanOrEqual(limit);
    }

    expect(await p.takeBack().then(send)).toContain('non-BIP68-final');
    const claimed = await p.claim(second.commitment);
    expect(claimed.verdict).toBe('accepted');
    expect(p.receiver.holds()).toBe(25n * COIN + 12n * COIN);
  });

  it("an asset alone: the receiver's coin pays the claim, the payer's the take-back", async () => {
    const p = parties(5);
    give(p.sender, 20);
    const name = giveAsset(p.sender, 500);
    expect(p.open(money(0n, { [name]: 100n * COIN }))).toBe('accepted');
    const first = await p.sign(money(0n, { [name]: 10n * COIN }));
    await expect(p.claim(first.commitment)).rejects.toThrow('need-coin');
    give(p.receiver, 1);
    const read = readCommitment(p.channel, { ...(await p.incoming()), commitment: first.commitment });
    expect(read.needsCoin).toBeGreaterThan(0n);
    expect((await p.claim(first.commitment)).verdict).toBe('accepted');
    expect(p.receiver.holds(name)).toBe(10n * COIN);
    expect(COIN - p.receiver.holds()).toBeLessThanOrEqual(read.needsCoin);

    mine(4);
    expect(await p.takeBack().then(send)).toBe('accepted');
    expect(p.sender.holds(name)).toBe(490n * COIN);
  });

  it('one asset funded twice and a coin: paid across both, and the whole of it', async () => {
    const p = parties(timeoutOfDays(30));
    give(p.sender, 20);
    const name = giveAsset(p.sender, 300);
    expect(p.open(money(1n * COIN, { [name]: 100n * COIN }))).toBe('accepted');
    expect(p.open(money(0n, { [name]: 100n * COIN }))).toBe('accepted');
    const first = await p.sign(money(0n, { [name]: 150n * COIN }));
    give(p.receiver, 1);
    expect((await p.claim(first.commitment)).verdict).toBe('accepted');
    expect(p.receiver.holds(name)).toBe(150n * COIN);
    // All that is left, of both.
    const coins = await p.coins();
    const coin = coins.filter((c) => !c.assetName).reduce((sum, c) => sum + c.valueSats, 0n);
    const second = await p.sign(money(coin - FEE, { [name]: 50n * COIN }), [first.commitment]);
    expect((await p.claim(second.commitment)).verdict).toBe('accepted');
    expect(p.receiver.holds(name)).toBe(200n * COIN);
  });
});
