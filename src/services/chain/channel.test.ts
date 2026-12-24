import { afterEach, describe, it, expect, vi } from 'vitest';
import * as secp256k1 from '@noble/secp256k1';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import {
  CHANNEL_FEE_RATE,
  NotEnoughError,
  assetStep,
  bestCommitment,
  buildClaim,
  buildFunding,
  buildReclaim,
  passesAfterAsset,
  sigChecks,
  channelScript,
  checkSignatures,
  claimDeadline,
  keepCommitments,
  maturedCoins,
  nextReclaim,
  offered,
  quoteCommitment,
  readChannelScript,
  readCommitment,
  signCommitment,
  signedByPayer,
  timeoutLength,
  timeoutOfDays,
  timeoutOfMinutes,
  type Amounts,
  type Channel,
  type ChannelCoin,
  type Commitment,
} from './channel';
import { buildTransferAssetScriptFromHash160 } from './assetScript';
import { EVRMORE_MAINNET, EVRMORE_TESTNET, RAVENCOIN_MAINNET } from './chainParams';
import { hash160, p2pkhScript } from './keys';
import {
  SIGHASH_SINGLE_ANYONECANPAY as PAYER,
  p2shAddress,
  p2shAssetScript,
  p2shOutputScript,
  signP2shInput,
  txFromHex,
  verifyP2shSignature,
} from './p2sh';
import * as p2sh from './p2sh';
import { serializeSignedTx, unsignedTx, type SignableUtxo, type Tx, type TxOut } from './txBuilder';
// What Magic's own Dart code gives for the same inputs, with keys made for this.
import magic from './testdata/channel.magic.json';

const COIN = 100_000_000n;
/** One whose coins the node passes on after an asset of the channel, or one whose it does not. */
const newKey = (passes = true) => {
  for (;;) {
    const key = secp256k1.utils.randomPrivateKey();
    const pub = secp256k1.getPublicKey(key, true);
    if (passesAfterAsset(pub) === passes) return { key, pub };
  }
};
const sender = newKey();
const receiver = newKey();
const stranger = newKey();

const channel: Channel = {
  script: channelScript({ senderPubkey: sender.pub, receiverPubkey: receiver.pub, timeout: timeoutOfDays(90) }),
  net: EVRMORE_MAINNET,
  // Each moves in single sats, as an asset of 8 divisions does; WHOLE has none.
  steps: { SATORI: 1n, OTHER: 1n, MINE: 1n, WHOLE: COIN },
};
const address = p2shAddress(channel.script, channel.net);
const mine = p2pkhScript(hash160(receiver.pub));
const theirs = p2pkhScript(hash160(sender.pub));
const lock = p2shOutputScript(channel.script);

let serial = 0;
const coin = (valueSats: bigint, assetName?: string, height = 10): ChannelCoin => ({
  txid: (++serial).toString(16).padStart(64, '0'),
  vout: 0,
  valueSats,
  height,
  ...(assetName ? { assetName } : {}),
});
const money = (coinSats: bigint, assets: Record<string, bigint> = {}): Amounts => ({ coin: coinSats, assets });
const pay = (amounts: Amounts, coins: ChannelCoin[], known: Commitment[] = []) =>
  signCommitment(channel, { coins, known, pay: amounts, senderKey: sender.key });
const read = (commitment: Commitment, coins: ChannelCoin[]) =>
  readCommitment(channel, { commitment, coins, address, receiverPubkey: receiver.pub });
const best = (kept: Commitment[], coins: ChannelCoin[]) =>
  bestCommitment(channel, kept, { coins, address, receiverPubkey: receiver.pub });
const txOf = (c: Commitment) => txFromHex(c.partialTxHex);

/** A commitment of any shape, signed by `key`: what another program, or a hostile payer, could send. */
function handmade(inputs: ChannelCoin[], outputs: TxOut[], change: (tx: Tx) => void = () => {}, key = sender.key): Commitment {
  const tx = unsignedTx(inputs, outputs);
  change(tx);
  const senderSigs = inputs.map((_, i) =>
    i < outputs.length ? bytesToHex(signP2shInput(tx, i, channel.script, key, PAYER)) : '00',
  );
  return { partialTxHex: serializeSignedTx(tx).rawHex, senderSigs };
}
const back = (valueSats: bigint): TxOut => ({ valueSats, scriptPubKey: lock });
const to = (scriptPubKey: Uint8Array, valueSats: bigint): TxOut => ({ valueSats, scriptPubKey });
const assetBack = (amount: bigint, name = 'SATORI'): TxOut => to(p2shAssetScript(channel.script, name, amount, EVRMORE_MAINNET), 0n);
const assetMine = (amount: bigint, name = 'SATORI'): TxOut => to(buildTransferAssetScriptFromHash160(hash160(receiver.pub), name, amount), 0n);

/** What each input gives: its value less what its output returns of the same. */
function gives(c: Commitment, coins: ChannelCoin[]): Map<string, bigint> {
  const tx = txOf(c);
  return new Map(
    tx.inputs.map((input, i) => {
      const spent = coins.find((x) => x.txid === input.txid)!;
      const out = tx.outputs[i];
      const returned = spent.assetName
        ? bytesToHex(out.scriptPubKey).startsWith(bytesToHex(lock)) && out.scriptPubKey.length > lock.length
          ? BigInt(`0x${bytesToHex(out.scriptPubKey.slice(-9, -1).reverse())}`)
          : 0n
        : bytesToHex(out.scriptPubKey) === bytesToHex(lock)
          ? out.valueSats
          : 0n;
      return [input.txid, spent.valueSats - returned];
    }),
  );
}

describe("the same inputs as Magic's own code", () => {
  const nets = { evrmore: EVRMORE_MAINNET, 'evrmore-test': EVRMORE_TESTNET, ravencoin: RAVENCOIN_MAINNET };
  const vectors = magic as unknown as Record<
    string,
    {
      in: {
        chain: keyof typeof nets;
        senderKey: string;
        receiverKey: string;
        timeoutMinutes?: number;
        timeoutBlocks?: number;
        utxos?: { txid: string; vout: number; valueSats: number; symbol?: string }[];
        pay?: { coin: number; assets?: Record<string, number> };
      };
      out: {
        redeemScript: string;
        p2shAddress: string;
        commitment?: { partialTxHex: string; senderSigs: string[]; fee: number; actualEvrPay: number };
        claim?: { hex: string };
      };
    }
  >;

  it.each(Object.keys(vectors))('%s: script, address, commitment, signatures and claim', (name) => {
    const { in: given, out } = vectors[name];
    const keys = [given.senderKey, given.receiverKey].map(hexToBytes);
    const [senderPubkey, receiverPubkey] = keys.map((k) => secp256k1.getPublicKey(k, true));
    const timeout = given.timeoutBlocks ?? timeoutOfDays(given.timeoutMinutes! / 1440);
    const steps = Object.fromEntries((given.utxos ?? []).flatMap((u) => (u.symbol ? [[u.symbol, 1n]] : [])));
    const theirChannel = { script: channelScript({ senderPubkey, receiverPubkey, timeout }), net: nets[given.chain], steps };
    expect(bytesToHex(theirChannel.script)).toBe(out.redeemScript);
    expect(p2shAddress(theirChannel.script, theirChannel.net)).toBe(out.p2shAddress);
    expect(readChannelScript(theirChannel.script)).toEqual({ senderPubkey, receiverPubkey, timeout });
    if (!given.pay) return;

    const coins = given.utxos!.map((u) => ({
      txid: u.txid,
      vout: u.vout,
      valueSats: BigInt(u.valueSats),
      ...(u.symbol ? { assetName: u.symbol } : {}),
    }));
    const assets = Object.fromEntries(Object.entries(given.pay.assets ?? {}).map(([n, v]) => [n, BigInt(v)]));
    // Asked to send all it holds, Magic takes its fee out of the payment.
    const asked = out.commitment!.actualEvrPay || given.pay.coin;
    const signed = signCommitment(theirChannel, { coins, known: [], pay: money(BigInt(asked), assets), senderKey: keys[0] });
    expect(signed.commitment.partialTxHex).toBe(out.commitment!.partialTxHex);
    expect(signed.commitment.senderSigs).toEqual(out.commitment!.senderSigs);
    expect(signed.fee).toBe(BigInt(out.commitment!.fee));

    if (!out.claim) return;
    const claim = buildClaim(theirChannel, {
      commitment: signed.commitment,
      coins,
      address: out.p2shAddress,
      receiverKey: keys[1],
    });
    expect(claim.rawHex).toBe(out.claim.hex);
    expect(claim.read.paid).toEqual(signed.paid);
  });
});

describe('a lock given in minutes', () => {
  it('is, for whole days, the one given in days', () => {
    for (const days of [1, 7, 30, 90, 388]) expect(timeoutOfMinutes(days * 1440)).toBe(timeoutOfDays(days));
  });

  it('is so many times 512 seconds, never short of the minutes', () => {
    expect([1, 8, 9, 60].map((minutes) => timeoutOfMinutes(minutes) & 0xffff)).toEqual([1, 1, 2, 8]);
    // The most the script can say, and what it says read back as minutes gives the same lock.
    expect(timeoutOfMinutes(559_232) & 0xffff).toBe(0xffff);
    for (const units of [1, 2, 675, 0xffff]) {
      const length = timeoutLength(0x400000 | units);
      expect(timeoutOfMinutes(Math.floor(('seconds' in length ? length.seconds : 0) / 60))).toBe(0x400000 | units);
    }
  });

  it('is none for no minutes, for more than the script can say, and for what is no number', () => {
    for (const minutes of [0, -5, 559_233, NaN, Infinity]) expect(() => timeoutOfMinutes(minutes)).toThrow('bad-timeout');
    for (const days of [0, -1, 1.5, 389, NaN]) expect(() => timeoutOfDays(days)).toThrow('bad-timeout');
  });
});

describe('reading a script back', () => {
  it('takes only a channel script, byte for byte', () => {
    expect(readChannelScript(channel.script)?.timeout).toBe(timeoutOfDays(90));
    // Every byte that is not a key's or the lock's number.
    for (const at of [0, 1, 2, 36, 70, 71, 72, 73, 77, 78, 79, channel.script.length - 2, channel.script.length - 1]) {
      const changed = channel.script.slice();
      changed[at] ^= 1;
      expect(readChannelScript(changed), `byte ${at}`).toBeNull();
    }
    expect(readChannelScript(concatBytes(channel.script, Uint8Array.of(0x75)))).toBeNull();
    expect(readChannelScript(channel.script.slice(0, -1))).toBeNull();
    expect(readChannelScript(new Uint8Array(0))).toBeNull();
    // The take-back branch must be the payer's own key, not a third one.
    const third = channel.script.slice();
    third.set(stranger.pub, channel.script.length - 35);
    expect(readChannelScript(third)).toBeNull();
  });

  it('refuses keys and locks money could not leave again', () => {
    const terms = { senderPubkey: sender.pub, receiverPubkey: receiver.pub, timeout: 10 };
    expect(() => channelScript({ ...terms, receiverPubkey: new Uint8Array(33) })).toThrow('bad-key');
    expect(() => channelScript({ ...terms, receiverPubkey: receiver.pub.slice(1) })).toThrow('bad-key');
    expect(() => channelScript({ ...terms, receiverPubkey: sender.pub })).toThrow('bad-key');
    for (const timeout of [0, -1, 65536, 0x400000, 0x410000, 0x80000001, 1.5]) {
      expect(() => channelScript({ ...terms, timeout }), String(timeout)).toThrow('bad-timeout');
    }
    expect(() => timeoutOfDays(0)).toThrow('bad-timeout');
    expect(() => timeoutOfDays(389)).toThrow('bad-timeout');
    expect(timeoutLength(timeoutOfDays(1))).toEqual({ seconds: 169 * 512 });
    expect(timeoutLength(20)).toEqual({ blocks: 20 });
  });
});

describe('rule 1: no SINGLE signature without an output at its index', () => {
  it('is refused to sign, and no commitment made here has more inputs than outputs', () => {
    const tx = unsignedTx([coin(COIN), coin(COIN)], [back(COIN)]);
    expect(() => signP2shInput(tx, 1, channel.script, sender.key, PAYER)).toThrow('no output');

    // Every way of taking inputs whole, one payment for several of them.
    const coins = [coin(COIN), coin(COIN), coin(COIN), coin(5n * COIN, 'SATORI'), coin(5n * COIN, 'SATORI')];
    for (const amounts of [
      money(1000n),
      money(2n * COIN),
      money(3n * COIN - 2_000_000n),
      money(0n, { SATORI: 10n * COIN }),
      money(COIN, { SATORI: 7n * COIN }),
    ]) {
      const signed = pay(amounts, coins);
      const made = txOf(signed.commitment);
      expect(made.outputs.length).toBeGreaterThanOrEqual(made.inputs.length);
      expect(read(signed.commitment, coins).paid).toEqual(signed.paid);
    }
  });

  it('a commitment with an input that has none is not paid', () => {
    const coins = [coin(COIN), coin(COIN)];
    const short = handmade(coins, [to(mine, COIN)]);
    expect(() => read(short, coins)).toThrow('no-output-for-input');
  });
});

describe('rule 2: a newer commitment that pays less never replaces a better one', () => {
  it('not for an entry that does not verify', () => {
    const coins = [coin(10n * COIN)];
    const less = pay(money(COIN), coins).commitment;
    const more = pay(money(3n * COIN), coins).commitment;
    const spoiled = { ...more, senderSigs: less.senderSigs };
    expect(keepCommitments(channel, [spoiled], less, coins)).toContainEqual(less);
  });

  const coins = [coin(10n * COIN)];
  const more = pay(money(3n * COIN), coins).commitment;
  const less = pay(money(COIN), coins).commitment;

  it('whichever came last', () => {
    for (const [first, then] of [
      [more, less],
      [less, more],
    ]) {
      const kept = keepCommitments(channel, keepCommitments(channel, [], first, coins), then, coins);
      expect(best(kept, coins)!.commitment).toEqual(more);
      expect(kept).toEqual([more]);
    }
    expect(best([less, more], coins)!.commitment).toEqual(more);
    expect(best([more, less], coins)!.commitment).toEqual(more);
  });

  it('nor one that pays more coin but less of an asset', () => {
    const held = [coin(10n * COIN), coin(100n * COIN, 'SATORI')];
    const asset = pay(money(0n, { SATORI: 50n * COIN }), held).commitment;
    const coinOnly = pay(money(5n * COIN), held).commitment;
    const kept = keepCommitments(channel, [asset], coinOnly, held);
    expect(best(kept, held)!.commitment).toEqual(asset);
    // Neither covers the other, so both stay.
    expect(kept).toEqual([coinOnly, asset]);
  });

  it('but more of an asset wins though its claim costs a few sats more', () => {
    const held = [coin(100n * COIN, 'SATORI'), coin(100n * COIN, 'SATORI')];
    const first = pay(money(0n, { SATORI: 10n * COIN }), held);
    const then = pay(money(0n, { SATORI: 150n * COIN }), held, [first.commitment]);
    expect(read(then.commitment, held).paid.coin).toBeLessThan(0n);
    const kept = keepCommitments(channel, [first.commitment], then.commitment, held);
    expect(best(kept, held)!.commitment).toEqual(then.commitment);
  });
});

describe('rule 3: nothing is paid before its signatures are checked', () => {
  const coins = [coin(10n * COIN), coin(10n * COIN)];
  const good = pay(money(12n * COIN), coins).commitment;
  const flip = (sig: string) => `${sig.slice(0, 20)}${sig[20] === 'a' ? 'b' : 'a'}${sig.slice(21)}`;

  it('each input has the payer signature over its own output', () => {
    expect(read(good, coins).paid.coin).toBe(12n * COIN);
    const outputs = txOf(good).outputs;
    const bad: Commitment[] = [
      { ...good, senderSigs: [good.senderSigs[0], flip(good.senderSigs[1])] },
      { ...good, senderSigs: [good.senderSigs[1], good.senderSigs[0]] },
      { ...good, senderSigs: [good.senderSigs[0]] },
      { ...good, senderSigs: [...good.senderSigs, good.senderSigs[0]] },
      { ...good, senderSigs: [good.senderSigs[0], ''] },
      handmade(coins, outputs, () => {}, stranger.key),
      // The amount of a signed output raised after signing.
      {
        ...good,
        partialTxHex: (() => {
          const tx = txOf(good);
          tx.outputs[1].valueSats += 1n;
          return serializeSignedTx(tx).rawHex;
        })(),
      },
    ];
    for (const commitment of bad) {
      expect(() => read(commitment, coins)).toThrow('bad-signature');
      expect(() => keepCommitments(channel, [], commitment, coins)).toThrow('bad-signature');
      expect(best([commitment], coins)).toBeNull();
      expect(() =>
        buildClaim(channel, { commitment, coins, address, receiverKey: receiver.key }),
      ).toThrow('bad-signature');
    }
  });

  it("a forged one binds the payer's next payment to nothing", () => {
    const forged = handmade(coins, [back(1000n), back(1000n)], () => {}, stranger.key);
    expect(offered(channel, [forged], coins).coin).toBe(0n);
    expect(pay(money(COIN), coins, [forged]).paid.coin).toBe(COIN);
  });
});

describe('MONEY: the signatures of a payment are checked once, and what was found holds for that payment alone', () => {
  const checks = vi.spyOn(p2sh, 'verifyP2shSignature');
  const checked = () => {
    const count = checks.mock.calls.length;
    checks.mockClear();
    return count;
  };
  afterEach(() => void checked());
  const three = () => [coin(COIN), coin(2n * COIN), coin(3n * COIN)];
  /** The same with one byte another, `at` so many from the front. */
  const withByte = (hex: string, at: number) => `${hex.slice(0, 2 * at)}${(parseInt(hex.slice(2 * at, 2 * at + 2), 16) ^ 1).toString(16).padStart(2, '0')}${hex.slice(2 * at + 2)}`;

  it('whoever asks: each reading of it, and of what it stands for', () => {
    const coins = three();
    const { commitment } = pay(money(COIN), coins);
    checked();
    expect(read(commitment, coins).paid).toEqual(money(COIN));
    expect(checked()).toBe(3);
    read({ ...commitment, senderSigs: [...commitment.senderSigs] }, coins);
    expect(keepCommitments(channel, [], commitment, coins)).toEqual([commitment]);
    best([commitment], coins);
    expect(checked()).toBe(0);
  });

  it('one byte another in a signature or in the transaction, two signatures the other way round, or under another script: checked, and refused', () => {
    const coins = three();
    const { commitment } = pay(money(COIN), coins);
    read(commitment, coins);
    const { partialTxHex, senderSigs } = commitment;
    const [a, b, c] = senderSigs;
    checked();
    for (const at of [5, 20, 40, 60]) {
      expect(() => read({ partialTxHex, senderSigs: [a, b, withByte(c, at)] }, coins)).toThrow('bad-signature');
      expect(checked()).toBe(3);
    }
    expect(() => read({ partialTxHex, senderSigs: [b, a, c] }, coins)).toThrow('bad-signature');
    expect(checked()).toBe(1);
    // The first output's amount, after the version, the inputs and the count of outputs.
    expect(() => read({ partialTxHex: withByte(partialTxHex, 4 + 1 + 3 * 41 + 1), senderSigs }, coins)).toThrow('bad-signature');
    expect(checked()).toBe(1);
    const other = channelScript({ senderPubkey: sender.pub, receiverPubkey: receiver.pub, timeout: timeoutOfDays(60) });
    expect(signedByPayer(other, commitment)).toBe(false);
    expect(checked()).toBe(1);
    // What was refused is no other payment's either.
    expect(signedByPayer(channel.script, commitment)).toBe(true);
    expect(signedByPayer(other, commitment)).toBe(false);
    expect(checked()).toBe(0);
  });

  it('ahead of who asks: a turn before each, and none is left then; one that is not signed is still refused', async () => {
    const coins = three();
    const { commitment } = pay(money(COIN), coins);
    const bad = { ...commitment, senderSigs: [...commitment.senderSigs.slice(0, 2), withByte(commitment.senderSigs[2], 20)] };
    checked();
    for (const each of [commitment, bad]) {
      let turns = 0;
      const before: number[] = [];
      await checkSignatures(channel, each, async () => {
        turns++;
        before.push(checks.mock.calls.length);
      });
      expect([turns, ...before]).toEqual([3, 0, 1, 2]);
      expect(checked()).toBe(3);
      await checkSignatures(channel, each, async () => void turns++);
      expect(turns).toBe(3);
    }
    expect(read(commitment, coins).paid).toEqual(money(COIN));
    expect(() => keepCommitments(channel, [], bad, coins)).toThrow('bad-signature');
    expect(checked()).toBe(0);
  });

  it('nothing is found of one that was left halfway, nor of one in no form a claim takes', async () => {
    const coins = three();
    const { commitment } = pay(money(COIN), coins);
    const bad = { ...commitment, senderSigs: [...commitment.senderSigs.slice(0, 2), withByte(commitment.senderSigs[2], 20)] };
    checked();
    let turns = 0;
    const leaves = async () => {
      if (++turns === 3) throw new Error('left');
    };
    await expect(checkSignatures(channel, bad, leaves)).rejects.toThrow('left');
    expect(checked()).toBe(2);
    expect(() => read(bad, coins)).toThrow('bad-signature');
    expect(checked()).toBe(3);
    for (const partialTxHex of ['', 'zz', commitment.partialTxHex.slice(0, -2)]) await checkSignatures(channel, { ...commitment, partialTxHex }, async () => {});
    await checkSignatures(channel, { ...commitment, senderSigs: commitment.senderSigs.slice(1) }, async () => {});
    expect(checked()).toBe(0);
  });
});

describe("rule 4: the claim deadline is the oldest coin's", () => {
  it('the earliest of the coins, counted from when each was confirmed', () => {
    const length = (timeoutOfDays(90) & 0xffff) * 512;
    expect(claimDeadline(channel, [2_000_000, 1_000_000, 3_000_000])).toBe(1_000_000 + length);
    expect(claimDeadline(channel, [])).toBeNull();
    const blocks = { ...channel, script: channelScript({ senderPubkey: sender.pub, receiverPubkey: receiver.pub, timeout: 20 }) };
    expect(claimDeadline(blocks, [500, 400])).toBe(419);
  });

  it('and only coins past it can be taken back', () => {
    const length = (timeoutOfDays(90) & 0xffff) * 512;
    const coins = [{ since: 1000 }, { since: 5000 }, {}];
    expect(maturedCoins(channel, coins, 1000 + length - 1)).toEqual([]);
    expect(maturedCoins(channel, coins, 1000 + length)).toEqual([{ since: 1000 }]);
    expect(maturedCoins(channel, coins, 5000 + length)).toEqual([{ since: 1000 }, { since: 5000 }]);
  });
});

describe('rule 5: what an input gives never goes down', () => {
  it('payment after payment, coins and an asset', () => {
    const coins = [coin(10n * COIN), coin(10n * COIN), coin(100n * COIN, 'SATORI'), coin(100n * COIN, 'SATORI')];
    const known: Commitment[] = [];
    const high = new Map<string, bigint>();
    for (const amounts of [
      money(8n * COIN, { SATORI: 90n * COIN }),
      money(12n * COIN, { SATORI: 110n * COIN }),
      money(2n * COIN),
      money(0n, { SATORI: 150n * COIN }),
      money(15n * COIN, { SATORI: 1n * COIN }),
      money(19n * COIN, { SATORI: 200n * COIN }),
    ]) {
      const signed = pay(amounts, coins, known);
      known.unshift(signed.commitment);
      for (const [txid, give] of gives(signed.commitment, coins)) {
        expect(give).toBeGreaterThanOrEqual(high.get(txid) ?? 0n);
        high.set(txid, give);
      }
      // So the best of every pair of any commitments is no more than what the last one offers.
      const last = read(signed.commitment, coins).gives;
      expect(offered(channel, known, coins)).toEqual(last);
      expect(signed.paid.coin).toBeGreaterThanOrEqual(amounts.coin);
    }
  });

  it('asked for less than was already given, it pays what was given', () => {
    const coins = [coin(10n * COIN)];
    const first = pay(money(5n * COIN), coins);
    const then = pay(money(COIN), coins, [first.commitment]);
    expect(then.paid.coin).toBeGreaterThanOrEqual(5n * COIN);
    expect(then.commitment.partialTxHex).toBe(first.commitment.partialTxHex);
  });

  it('counts what each pair gives, however the commitment is laid out', () => {
    const coins = [coin(10n * COIN), coin(10n * COIN)];
    // The second input's own output returns nothing to the channel, so all of it is offered.
    const other = handmade(coins, [back(19n * COIN - 2_000_000n), to(mine, COIN)]);
    expect(offered(channel, [other], coins).coin).toBe(10n * COIN);
    const next = pay(money(COIN), coins, [other]);
    expect(gives(next.commitment, coins).get(coins[1].txid)).toBe(10n * COIN);
    expect(offered(channel, [next.commitment, other], coins).coin).toBe(10n * COIN);
  });

  it('counts only coins still there', () => {
    const coins = [coin(10n * COIN), coin(10n * COIN)];
    const first = pay(money(15n * COIN), coins);
    expect(offered(channel, [first.commitment], [coins[1]]).coin).toBeLessThan(6n * COIN);
    // Back again, so is what it gave.
    expect(offered(channel, [first.commitment], coins).coin).toBe(read(first.commitment, coins).gives.coin);
  });
});

describe('rule 6: values and spentness from the chain, and nothing good dropped on one answer', () => {
  const coins = [coin(10n * COIN), coin(10n * COIN)];
  const good = pay(money(12n * COIN), coins).commitment;
  const older = pay(money(COIN), [coins[0]]).commitment;

  it('a coin called spent hides the commitment for now only', () => {
    let kept = keepCommitments(channel, [], good, coins);
    // The server now says the second coin is spent, and an older offer arrives again.
    expect(best(kept, [coins[0]])).toBeNull();
    kept = keepCommitments(channel, kept, older, coins);
    expect(best(kept, [coins[0]])!.commitment).toEqual(older);
    expect(kept).toContainEqual(good);
    expect(best(kept, coins)!.commitment).toEqual(good);
  });

  it('a commitment on a coin never read is not paid, and not dropped', () => {
    expect(() => read(good, [coins[0]])).toThrow('input-not-unspent');
    expect(keepCommitments(channel, [good], older, [coins[0]])).toContainEqual(good);
    expect(keepCommitments(channel, [older], good, [coins[0]])).toContainEqual(good);
  });

  it("what it pays follows the coins' own values", () => {
    const smaller = coins.map((c) => ({ ...c, valueSats: COIN }));
    expect(() => read(good, smaller)).toThrow('costs-me');
    // No signature covers an input's value: it is the chain's to say.
    const bigger = coins.map((c) => ({ ...c, valueSats: 30n * COIN }));
    expect(read(good, bigger).paid.coin).toBeGreaterThan(40n * COIN);
  });

  it('says whether the coins are confirmed', () => {
    expect(read(good, coins).confirmed).toBe(true);
    expect(read(good, [coins[0], { ...coins[1], height: 0 }]).confirmed).toBe(false);
    expect(read(good, [coins[0], { ...coins[1], height: undefined }]).confirmed).toBe(false);
  });
});

describe('rule 7: paid only when the channel is ours, signed, and the claim one a node takes', () => {
  const coins = [coin(10n * COIN)];
  const good = pay(money(COIN), coins).commitment;

  it('our key is the receiver and the address is the script', () => {
    const incoming = { commitment: good, coins, address, receiverPubkey: receiver.pub };
    expect(() => readCommitment(channel, { ...incoming, receiverPubkey: stranger.pub })).toThrow('not-my-channel');
    expect(() => readCommitment(channel, { ...incoming, receiverPubkey: sender.pub })).toThrow('not-my-channel');
    const elsewhere = p2shAddress(Uint8Array.of(0x51), EVRMORE_MAINNET);
    expect(() => readCommitment(channel, { ...incoming, address: elsewhere })).toThrow('not-my-channel');
    expect(() => readCommitment({ script: Uint8Array.of(0x51), net: EVRMORE_MAINNET }, incoming)).toThrow('not-a-channel');
  });

  it('no locktime or sequence that holds the claim back', () => {
    const outputs = [back(8n * COIN), to(mine, COIN)];
    expect(read(handmade(coins, outputs), coins).paid.coin).toBeGreaterThan(COIN);
    for (const change of [
      (tx: Tx) => (tx.locktime = 500_000_000),
      (tx: Tx) => (tx.inputs[0].sequence = 0x40ffff),
      (tx: Tx) => (tx.inputs[0].sequence = 0xfffffffe),
      (tx: Tx) => (tx.version = 1),
    ]) {
      expect(() => read(handmade(coins, outputs, change), coins)).toThrow('unreadable');
    }
    expect(() => read(handmade([coins[0], coins[0]], [back(COIN), back(COIN)]), coins)).toThrow('unreadable');
    expect(() => read({ partialTxHex: 'zz', senderSigs: ['00'] }, coins)).toThrow('unreadable');
  });

  it('no dust: a signed output of nothing, or of a few sats', () => {
    const two = [coin(COIN), coin(COIN)];
    for (const valueSats of [0n, 545n]) {
      const padded = handmade(two, [to(mine, COIN), back(valueSats)]);
      expect(() => read(padded, two)).toThrow('dust');
    }
    expect(read(handmade(two, [to(mine, COIN), back(546n)]), two).paid.coin).toBeGreaterThan(0n);
  });

  it('a dust return nothing signs is left out of the claim', () => {
    const offer = handmade(coins, [back(8n * COIN), to(mine, 2n * COIN - 1_000_000n), back(100n)]);
    const claim = buildClaim(channel, { commitment: offer, coins, address, receiverKey: receiver.key });
    const values = txFromHex(claim.rawHex).outputs.map((o) => o.valueSats);
    expect(values).toHaveLength(2);
    expect(values.every((v) => v >= 546n)).toBe(true);
  });

  it('no output of a form no node relays, and no asset the channel does not hold', () => {
    const held = [coin(10n * COIN), coin(100n * COIN, 'SATORI')];
    const nothing = to(Uint8Array.of(0x6a), 0n);
    expect(() => read(handmade(held, [back(9n * COIN), nothing]), held)).toThrow('unknown-output');
    const withCoin = { ...assetBack(100n * COIN), valueSats: 1000n };
    expect(() => read(handmade(held, [back(9n * COIN), withCoin]), held)).toThrow('unknown-output');
    const trailing = to(concatBytes(assetBack(100n * COIN).scriptPubKey, Uint8Array.of(0x75)), 0n);
    expect(() => read(handmade(held, [back(9n * COIN), trailing]), held)).toThrow('unknown-output');
    expect(() => read(handmade(held, [back(9n * COIN), assetBack(101n * COIN)]), held)).toThrow('costs-me');
    expect(() => read(handmade(held, [back(9n * COIN), assetBack(100n * COIN, 'OTHER')]), held)).toThrow('costs-me');
  });

  it('none that wants the receiver to fund what goes back', () => {
    expect(() => read(handmade(coins, [back(11n * COIN)]), coins)).toThrow('costs-me');
  });

  it('nor one too big to relay', () => {
    const many = Array.from({ length: 400 }, () => coin(COIN));
    const big = handmade(many, many.map(() => back(COIN)));
    expect(() => read(big, many)).toThrow('too-big');
  });

  it("a fee too small for a node is made up from the payment, else from the receiver's coin", () => {
    // 1000 sats of fee on a claim of some 400 bytes.
    const thin = handmade(coins, [back(8n * COIN), to(mine, 2n * COIN - 1000n)]);
    const paid = read(thin, coins).paid.coin;
    expect(paid).toBeLessThan(2n * COIN - 400_000n);
    expect(paid).toBeGreaterThan(2n * COIN - 600_000n);
    const claim = buildClaim(channel, { commitment: thin, coins, address, receiverKey: receiver.key });
    expect(claim.fee).toBeGreaterThanOrEqual(BigInt(claim.rawHex.length / 2) * CHANNEL_FEE_RATE);
  });
});

/** A plain coin, or an asset, of `key`'s own address. */
const own = (valueSats: bigint, who = receiver, script = p2pkhScript(hash160(who.pub))): SignableUtxo => ({
  ...coin(valueSats),
  scriptPubKeyHex: bytesToHex(script),
  privateKey: who.key,
  publicKey: who.pub,
});

describe('the claim', () => {
  const held = [coin(100n * COIN, 'SATORI')];
  const assetOnly = pay(money(0n, { SATORI: 10n * COIN }), held).commitment;
  const claimOf = (commitment: Commitment, coins: ChannelCoin[], added: SignableUtxo[] = []) =>
    buildClaim(channel, { commitment, coins, address, receiverKey: receiver.key, own: added });

  it("carries both signatures on every channel input, and the receiver's coin where the channel has none", () => {
    const { needsCoin, paid } = read(assetOnly, held);
    expect(needsCoin).toBeGreaterThan(0n);
    expect(paid).toEqual(money(-needsCoin, { SATORI: 10n * COIN }));
    expect(() => claimOf(assetOnly, held)).toThrow('need-coin');
    expect(() => claimOf(assetOnly, held, [own(1000n)])).toThrow('need-coin');
    // What it takes is said with it, and is always more than there is: many small coins cost more to spend than they bring.
    const short = (added: SignableUtxo[]) => {
      try {
        claimOf(assetOnly, held, added);
      } catch (e) {
        if (e instanceof NotEnoughError) return e.short;
      }
      throw new Error('there was enough');
    };
    expect(short([])).toEqual({ needs: 0n, fee: needsCoin, have: 0n });
    expect(short([own(1000n)])).toEqual({ needs: 0n, fee: needsCoin, have: 1000n });
    const many = short(Array.from({ length: 6 }, () => own(needsCoin / 5n)));
    expect(many.have).toBeGreaterThan(needsCoin);
    expect(many.fee).toBeGreaterThan(many.have);

    const claim = claimOf(assetOnly, held, [own(COIN)]);
    const tx = txFromHex(claim.rawHex);
    const offer = txOf(assetOnly);
    expect(tx.outputs.slice(0, 2)).toEqual(offer.outputs);
    expect(tx.outputs[2]).toEqual(to(mine, COIN - claim.fee));
    const [, pushSender, sig] = [0, 1, tx.inputs[0].scriptSig.slice(2, 2 + tx.inputs[0].scriptSig[1])] as const;
    expect([pushSender, bytesToHex(sig)]).toEqual([1, assetOnly.senderSigs[0]]);
    const after = 2 + sig.length;
    const receiverSig = tx.inputs[0].scriptSig.slice(after + 1, after + 1 + tx.inputs[0].scriptSig[after]);
    expect(verifyP2shSignature(tx, 0, channel.script, receiverSig, receiver.pub)).toBe(true);
  });

  it('keeps the outputs as signed for a lock in blocks too, whose script is shorter', () => {
    const terms = { senderPubkey: sender.pub, receiverPubkey: receiver.pub, timeout: 10 };
    const short = { ...channel, script: channelScript(terms) };
    const coins = Array.from({ length: 4 }, () => coin(COIN));
    const signed = signCommitment(short, { coins, known: [], pay: money((35n * COIN) / 10n), senderKey: sender.key });
    const claim = buildClaim(short, {
      commitment: signed.commitment,
      coins,
      address: p2shAddress(short.script, short.net),
      receiverKey: receiver.key,
    });
    expect(txFromHex(claim.rawHex).outputs).toEqual(txOf(signed.commitment).outputs);
    expect(claim.read.paid).toEqual(signed.paid);
  });

  describe("the receiver's coin, which comes after an asset of the channel", () => {
    const refused = newKey(false);
    const coinsOf = (claim: { rawHex: string }) => txFromHex(claim.rawHex).inputs.slice(1).map((input) => input.txid);

    it('is of a key the node passes on there, though another holds more', () => {
      const [large, good] = [own(5n * COIN, refused), own(COIN)];
      expect(coinsOf(claimOf(assetOnly, held, [large, good]))).toEqual([good.txid]);
    });

    it('is none when all there is lies under keys it does not: that is said, and not that there is too little', () => {
      expect(() => claimOf(assetOnly, held, [own(5n * COIN, refused)])).toThrow('need-other-coin');
      expect(() => claimOf(assetOnly, held, [own(5n * COIN, refused), own(1000n)])).toThrow('need-other-coin');
      expect(() => claimOf(assetOnly, held, [own(1000n, refused)])).toThrow('need-coin');
    });

    it('is of any key when the payment spends no asset', () => {
      const coins = [coin(COIN)];
      const thin = handmade(coins, [to(mine, COIN - 1000n)]);
      const [large, good] = [own(5n * COIN, refused), own(COIN)];
      expect(coinsOf(claimOf(thin, coins, [large, good]))).toEqual([large.txid]);
    });

    it.each([
      ['02c569af1c776bc6db668d850645b65fd12b425fa33e8a659b065d92fc5af1f0be', 20, false],
      ['03ec68c6add9138ebf0fef9153995380ab79e520f48cf47cc98f13825ef438db2b', 1, true],
      // Their 20 stand behind the opcode of an asset, where a node reads no further.
      ['03bea684c07cb1a7838d7bafd08e86f36a419f90cdd502b8318172c1de5e2dc280', 0, true],
      ['03139ba1c0bda200ae7e8e0e15be082e7ae3238f70512e4ffaddda9271d54f8bc5', 0, true],
      // Its 20 stand in what a push carries.
      ['03a9bd28cb9b7977d07e4fa980d1cab8e0f80e0d63aff72c7e5f9e86cd535be42d', 0, true],
    ])('a node counts in the key %s %i signature checks', (key, count, passes) => {
      expect(sigChecks(hexToBytes(key))).toBe(count);
      expect(passesAfterAsset(hexToBytes(key))).toBe(passes);
    });
  });

  it('will not spend an asset of the receiver as a fee coin', () => {
    const asset = own(5n * COIN, receiver, buildTransferAssetScriptFromHash160(hash160(receiver.pub), 'MINE', COIN));
    expect(() => claimOf(assetOnly, held, [asset])).toThrow('bad-coin');
  });

  it('keeps what goes back to the channel wherever it stands, signed or not', () => {
    const coins = [coin(COIN), coin(100n * COIN, 'SATORI')];
    // The asset's remainder is third, past the two inputs.
    const { fee } = pay(money(0n, { SATORI: 10n * COIN }), coins);
    const offer = handmade(coins, [back(COIN - fee), assetMine(10n * COIN), assetBack(90n * COIN)]);
    const tx = txFromHex(claimOf(offer, coins).rawHex);
    expect(tx.outputs).toEqual(txOf(offer).outputs);
    // Even when the claim has to be rebuilt.
    const thin = handmade(coins, [back(COIN - 1000n), assetMine(10n * COIN), assetBack(90n * COIN)]);
    const rebuilt = txFromHex(claimOf(thin, coins, [own(COIN)]).rawHex);
    expect(rebuilt.outputs.slice(0, 3)).toEqual(txOf(thin).outputs);
  });

  it('takes to the receiver what was given and put in no output', () => {
    const coins = [coin(10n * COIN)];
    const offer = handmade(coins, [back(6n * COIN)]);
    const claim = claimOf(offer, coins);
    expect(txFromHex(claim.rawHex).outputs).toEqual([back(6n * COIN), to(mine, 4n * COIN - claim.fee)]);
    expect(claim.read.paid.coin).toBeLessThanOrEqual(4n * COIN - claim.fee);
    expect(claim.read.paid.coin).toBeGreaterThan(4n * COIN - 1_000_000n);
  });
});

describe('a payment that cannot be made', () => {
  const coins = [coin(COIN), coin(100n * COIN, 'SATORI')];
  it.each([
    ['nothing-to-pay', money(0n)],
    ['nothing-to-pay', money(-1n)],
    ['too-small', money(545n)],
    ['not-enough', money(COIN)],
    ['not-enough', money(0n, { SATORI: 101n * COIN })],
    ['not-enough', money(0n, { OTHER: 1n })],
  ])('%s', (why, amounts) => {
    expect(() => pay(amounts, coins)).toThrow(why);
  });

  it('nor with another key, a coin listed twice, or no coin', () => {
    expect(() => signCommitment(channel, { coins, known: [], pay: money(1000n), senderKey: receiver.key })).toThrow(
      'not-my-channel',
    );
    expect(() => pay(money(1000n), [coins[0], coins[0]])).toThrow('not-enough');
    expect(() => pay(money(1000n), [])).toThrow('not-enough');
    const ravencoin = { ...channel, net: RAVENCOIN_MAINNET };
    expect(() =>
      signCommitment(ravencoin, { coins, known: [], pay: money(0n, { SATORI: 1n }), senderKey: sender.key }),
    ).toThrow('assets-not-supported');
  });

  it('a fee the channel cannot cover falls to the receiver, when only an asset is paid', () => {
    const poor = [coin(100_000n), coin(100n * COIN, 'SATORI')];
    const signed = pay(money(0n, { SATORI: COIN }), poor);
    expect(read(signed.commitment, poor).needsCoin).toBeGreaterThan(0n);
    // And when the whole asset goes, its own payment stands at the coin's index.
    const all = [coin(100_000n), coin(60n * COIN, 'SATORI'), coin(40n * COIN, 'SATORI')];
    expect(() => pay(money(0n, { SATORI: 100n * COIN }), all)).toThrow('cannot-lay-out');
    const one = [coin(100_000n), coin(60n * COIN, 'SATORI')];
    const taken = pay(money(0n, { SATORI: 40n * COIN }), one);
    expect(read(taken.commitment, one).paid.assets).toEqual({ SATORI: 40n * COIN });
  });

  it('a remainder too small for the chain goes to the receiver', () => {
    const one = [coin(COIN)];
    const fee = pay(money(1000n), one).fee;
    const signed = pay(money(COIN - fee - 100n), one);
    expect(signed.paid.coin).toBeGreaterThanOrEqual(COIN - fee - 100n);
    expect(txOf(signed.commitment).outputs.every((o) => o.valueSats >= 546n)).toBe(true);
    expect(gives(signed.commitment, one).get(one[0].txid)).toBe(COIN);
  });
});

describe('asked for nearly all of it', () => {
  const one = [coin(3n * COIN)];
  const all = pay(money(3n * COIN - 385_000n), one);

  it('gives the whole coin, less the fee of a claim with no return', () => {
    expect(all.paid.coin).toBe(3n * COIN - 385_000n);
    expect(txOf(all.commitment).outputs).toHaveLength(1);
    // A little less than all, where a return could not carry its own fee.
    const near = pay(money(3n * COIN - 400_000n), one);
    expect(near.paid.coin).toBe(3n * COIN - 385_000n);
    expect(() => pay(money(3n * COIN - 384_999n), one)).toThrow('not-enough');
  });
});

describe('more than there is: how much was asked, the fee where it was worked out, and how much there is', () => {
  const short = (work: () => unknown) => {
    try {
      work();
    } catch (e) {
      if (e instanceof NotEnoughError) return { message: e.message, ...e.short };
      throw e;
    }
    throw new Error('there was enough');
  };
  const ownCoin = own(2n * COIN);

  it('of a funding: the coin with the fee it was sized with, an asset by its name', () => {
    const { needs, fee, have, asset, message } = short(() => buildFunding(channel, { pay: money(3n * COIN), own: [ownCoin] }));
    expect({ needs, have, asset, message }).toEqual({ needs: 3n * COIN, have: 2n * COIN, asset: undefined, message: 'not-enough' });
    // With so much and no more it goes through: the figure is no guess.
    const enough = buildFunding(channel, { pay: money(3n * COIN), own: [{ ...ownCoin, valueSats: 3n * COIN + fee! }] });
    expect(enough.fee).toBe(fee);
    expect(() => buildFunding(channel, { pay: money(3n * COIN), own: [{ ...ownCoin, valueSats: 3n * COIN + fee! - 1n }] })).toThrow('not-enough');
    expect(short(() => buildFunding(channel, { pay: money(0n, { SATORI: 5n * COIN }), own: [ownCoin] }))).toEqual({
      message: 'not-enough', asset: 'SATORI', needs: 5n * COIN, have: 0n,
    });
  });

  it('of a payment: with no fee where it is more than the channel holds, with it where only the fee is short', () => {
    const coin = { txid: 'ab'.repeat(32), vout: 0, valueSats: 10n * COIN, height: 5 };
    const asset = { txid: 'cd'.repeat(32), vout: 1, valueSats: 7n * COIN, height: 5, assetName: 'SATORI' };
    const ask = (pay: ReturnType<typeof money>, coins: ChannelCoin[] = [coin]) => () => quoteCommitment(channel, { coins, known: [], pay });
    expect(short(ask(money(11n * COIN)))).toEqual({ message: 'not-enough', asset: undefined, needs: 11n * COIN, have: 10n * COIN });
    expect(short(ask(money(COIN, { SATORI: 1n })))).toEqual({ message: 'not-enough', asset: 'SATORI', needs: 1n, have: 0n });
    const { fee, ...rest } = short(ask(money(10n * COIN)));
    expect(rest).toEqual({ message: 'not-enough', needs: 10n * COIN, have: 10n * COIN });
    expect(ask(money(10n * COIN - fee!))().paid.coin).toBe(10n * COIN - fee!);
    expect(ask(money(10n * COIN - fee! + 1n))).toThrow('not-enough');
    // What there is of an asset beside it is no coin.
    expect(short(ask(money(10n * COIN), [coin, asset])).have).toBe(10n * COIN);
  });
});

describe('what a payment will give, before it is signed', () => {
  const a = coin(10n * COIN);
  const b = coin(5n * COIN);
  const satori = coin(100n * COIN, 'SATORI');
  const first = pay(money(COIN), [a]);
  // Another program's layout: the second input is signed over a payment, so all of it is given.
  const exposed = handmade([a, b], [back(14n * COIN - 2_000_000n), to(mine, COIN)]);
  const cases: [Amounts, ChannelCoin[], Commitment[]][] = [
    [money(COIN), [a], []],
    [money(3n * COIN), [a], [first.commitment]],
    [money(COIN / 2n), [a], [first.commitment]],
    [money(12n * COIN), [a, b], [first.commitment]],
    [money(10n * COIN - 400_000n), [a], []],
    [money(COIN, { SATORI: 40n * COIN }), [a, satori], []],
    [money(0n, { SATORI: 40n * COIN }), [satori], []],
    [money(COIN), [a, b], [exposed]],
  ];

  it('is what signing it pays and takes for the fee, with no key', () => {
    for (const [amounts, coins, known] of cases) {
      const signed = pay(amounts, coins, known);
      expect(quoteCommitment(channel, { coins, known, pay: amounts })).toEqual({ paid: signed.paid, fee: signed.fee, partialTxHex: signed.commitment.partialTxHex });
    }
    // The one that gives far more than asked is among them.
    expect(quoteCommitment(channel, { coins: [a, b], known: [exposed], pay: money(COIN) }).paid.coin).toBeGreaterThan(4n * COIN);
  });

  it('refuses what signing refuses', () => {
    const quote = (amounts: Amounts, coins: ChannelCoin[]) => () => quoteCommitment(channel, { coins, known: [], pay: amounts });
    expect(quote(money(11n * COIN), [a])).toThrow('not-enough');
    expect(quote(money(0n), [a])).toThrow('nothing-to-pay');
    expect(quote(money(545n), [a])).toThrow('too-small');
    expect(quote(money(COIN), [a, a])).toThrow('not-enough');
    expect(quote(money(COIN), [])).toThrow('not-enough');
  });
});

describe("an asset moves only in its own steps", () => {
  // No divisions: it moves in whole units.
  const whole = () => [coin(3n * COIN), coin(10n * COIN, 'WHOLE')];
  const wholeBack = (amount: bigint) => assetBack(amount, 'WHOLE');
  const wholeMine = (amount: bigint) => assetMine(amount, 'WHOLE');

  it('a payment of a fraction is not laid out, signed or quoted', () => {
    const coins = whole();
    expect(() => pay(money(0n, { WHOLE: COIN / 2n }), coins)).toThrow('bad-amount');
    expect(() => pay(money(0n, { WHOLE: 3n * COIN + 1n }), coins)).toThrow('bad-amount');
    expect(() => quoteCommitment(channel, { coins, known: [], pay: money(0n, { WHOLE: COIN / 2n }) })).toThrow('bad-amount');
    expect(pay(money(0n, { WHOLE: 3n * COIN }), coins).paid.assets).toEqual({ WHOLE: 3n * COIN });
  });

  it('one that pays or returns a fraction pays nothing, and takes no good one\'s place', () => {
    const coins = whole();
    const good = pay(money(0n, { WHOLE: 3n * COIN }), coins).commitment;
    const fee = 3n * COIN - txOf(good).outputs[0].valueSats;
    const fraction = handmade(coins, [back(3n * COIN - fee), wholeBack(5n * COIN + COIN / 2n), wholeMine(4n * COIN + COIN / 2n)]);
    expect(() => read(fraction, coins)).toThrow('bad-amount');
    expect(best([fraction], coins)).toBeNull();
    // It says it pays more, and it is the newer: the good one stays and is the one claimed.
    const kept = keepCommitments(channel, [good], fraction, coins);
    expect(kept).toContainEqual(good);
    expect(best(kept, coins)!.commitment).toEqual(good);
    expect(() => buildClaim(channel, { commitment: fraction, coins, address, receiverKey: receiver.key })).toThrow('bad-amount');
  });

  it('an asset whose step is not known is not paid in at all', () => {
    const blind: Channel = { script: channel.script, net: channel.net };
    const coins = [coin(3n * COIN), coin(10n * COIN, 'SATORI')];
    const signed = pay(money(0n, { SATORI: COIN }), coins);
    expect(() => signCommitment(blind, { coins, known: [], pay: money(0n, { SATORI: COIN }), senderKey: sender.key })).toThrow('bad-amount');
    expect(() => readCommitment(blind, { commitment: signed.commitment, coins, address, receiverPubkey: receiver.pub })).toThrow('bad-amount');
    // The coin alone needs none.
    expect(signCommitment(blind, { coins: [coins[0]], known: [], pay: money(COIN), senderKey: sender.key }).paid.coin).toBe(COIN);
  });

  it('funding sends no fraction either', () => {
    const coinOwn = own(3n * COIN, sender);
    const assetOwn = own(0n, sender, buildTransferAssetScriptFromHash160(hash160(sender.pub), 'WHOLE', 5n * COIN));
    expect(() => buildFunding(channel, { pay: money(0n, { WHOLE: COIN / 2n }), own: [coinOwn, assetOwn] })).toThrow('bad-amount');
    expect(buildFunding(channel, { pay: money(0n, { WHOLE: 2n * COIN }), own: [coinOwn, assetOwn] }).fee).toBeGreaterThan(0n);
  });

  it('the step is ten to the divisions left of eight', () => {
    expect([0, 2, 8].map(assetStep)).toEqual([COIN, 1_000_000n, 1n]);
    expect(() => assetStep(9)).toThrow('bad-amount');
  });
});

describe('taking the money back', () => {
  const coins = [coin(COIN), coin(100n * COIN, 'SATORI')];

  it("to the payer's own address, each channel input under the script's lock", () => {
    const tx = txFromHex(buildReclaim(channel, { coins, senderKey: sender.key }).rawHex);
    expect(tx.version).toBe(2);
    expect(tx.inputs.map((i) => i.sequence)).toEqual([timeoutOfDays(90), timeoutOfDays(90)]);
    expect(tx.outputs[0].scriptPubKey).toEqual(buildTransferAssetScriptFromHash160(hash160(sender.pub), 'SATORI', 100n * COIN));
    expect(tx.outputs[1].scriptPubKey).toEqual(theirs);
    const { scriptSig } = tx.inputs[0];
    const signature = scriptSig.slice(1, 1 + scriptSig[0]);
    expect(verifyP2shSignature(tx, 0, channel.script, signature, sender.pub)).toBe(true);
    // OP_0 takes the lock's branch.
    expect(scriptSig[1 + scriptSig[0]]).toBe(0);
  });

  it('with a coin of the payer, before the asset, for the fee when the channel has none', () => {
    const asset = [coins[1]];
    expect(() => buildReclaim(channel, { coins: asset, senderKey: sender.key })).toThrow('need-coin');
    const built = buildReclaim(channel, { coins: asset, senderKey: sender.key, own: [own(COIN, sender)] });
    const tx = txFromHex(built.rawHex);
    expect(tx.inputs.map((i) => i.sequence)).toEqual([0xffffffff, timeoutOfDays(90)]);
    const { scriptSig } = tx.inputs[1];
    expect(verifyP2shSignature(tx, 1, channel.script, scriptSig.slice(1, 1 + scriptSig[0]), sender.pub)).toBe(true);
    expect(tx.outputs[1]).toEqual(to(theirs, COIN - built.fee));
  });

  describe('MONEY: what the next one takes, as anyone can send to the address', () => {
    const feeOf = (...of: ChannelCoin[]) => nextReclaim(channel, of).fee;
    /** What one more coin of the channel costs to spend. */
    const each = feeOf(coin(COIN), coin(COIN)) - feeOf(coin(COIN));
    const many = (count: number, valueSats: bigint, height: number, asset?: string) => Array.from({ length: count }, () => coin(valueSats, asset, height));
    const built = (of: readonly ChannelCoin[], own_: SignableUtxo[] = []) => buildReclaim(channel, { coins: of, senderKey: sender.key, own: own_ });
    const bytes = (tx: { rawHex: string }) => tx.rawHex.length / 2;

    it('a plain coin worth less than its own input costs stays behind, and one worth just that does not', () => {
      const [put, less, just] = [coin(COIN), coin(each - 1n), coin(each)];
      expect(nextReclaim(channel, [less, put, just])).toMatchObject({ coins: [put, just], more: false });
      // The cost is that of the transaction itself.
      expect(built([put, just]).fee - built([put]).fee).toBe(each);
      expect(built([put, just]).fee).toBe(feeOf(put, just));
    });

    it('an asset is taken whatever its amount, among such coins and alone', () => {
      const [put, asset] = [coin(COIN), coin(1n, 'SATORI')];
      expect(nextReclaim(channel, [coin(1000n), asset, put, coin(1000n)]).coins).toEqual([put, asset]);
      expect(nextReclaim(channel, [coin(1000n), asset]).coins).toEqual([asset]);
    });

    it('none is taken where less than an output of it would arrive', () => {
      expect(nextReclaim(channel, [])).toEqual({ coins: [], fee: 0n, more: false });
      expect(nextReclaim(channel, [coin(1000n), coin(each - 1n)]).coins).toEqual([]);
      const costs = feeOf(coin(COIN));
      expect(nextReclaim(channel, [coin(costs + 545n)]).coins).toEqual([]);
      const [enough] = [coin(costs + 546n)];
      expect(nextReclaim(channel, [enough]).coins).toEqual([enough]);
      expect(txFromHex(built([enough]).rawHex).outputs).toEqual([to(theirs, 546n)]);
    });

    it.each([
      ['later', 11],
      ['in the same block', 10],
    ])('450 small ones sent %s: two take-backs, the money that was put in in the first, each as a node relays it', (_, height) => {
      const put = coin(10n * COIN);
      const all = [...many(450, 1_000_000n, height), put];
      const first = nextReclaim(channel, all);
      expect(first).toMatchObject({ more: true });
      expect(first.coins).toContain(put);
      const rest = all.filter((c) => !first.coins.includes(c));
      const second = nextReclaim(channel, rest);
      expect(second.more).toBe(false);
      expect(new Set([...first.coins, ...second.coins])).toEqual(new Set(all));
      // A node refuses one of 100,000 bytes. As full as it can be: one more would be too many.
      expect(bytes(built(first.coins))).toBeLessThan(100_000);
      expect(BigInt(99_999) * CHANNEL_FEE_RATE - first.fee).toBeLessThan(each);
      expect(() => built(all)).toThrow('too-big');
    }, 60_000);

    it("with coins of the wallet for the fee, they have their room in it", () => {
      const assets = many(450, 1n, 10, 'SATORI');
      const own_ = Array.from({ length: 6 }, () => own(COIN / 4n, sender));
      const { coins: taken } = nextReclaim(channel, assets, own_.length);
      expect(taken.length).toBeLessThan(nextReclaim(channel, assets).coins.length);
      const tx = built(taken, own_);
      expect(bytes(tx)).toBeLessThan(100_000);
      expect(txFromHex(tx.rawHex).inputs.length).toBeGreaterThan(taken.length);
    }, 60_000);

    /** Coins whose take-back is counted at just so many bytes: plain ones to come near, and one of each of ten assets,
     *  whose output is as long as its name, from 3 letters to 30, a byte a letter. */
    function sized(size: number): ChannelCoin[] {
      const assets = (more: number) =>
        Array.from({ length: 10 }, (_, i) => coin(1n, 'ABCDEFGHIJ'[i].repeat(3 + Math.max(0, Math.min(27, more - 27 * i))), 10));
      // Past 252 inputs, so their count is written as long as that of the whole set.
      const near = many(300, COIN, 10);
      const per = Number(each / CHANNEL_FEE_RATE);
      const short = size - Number(nextReclaim(channel, [...assets(0), ...near]).fee / CHANNEL_FEE_RATE);
      return [...assets(short % per), ...near, ...many(Math.floor(short / per), COIN, 10)];
    }

    it('MONEY: a take-back of 99,999 bytes is built, and one of a byte more never is', () => {
      expect(built(sized(99_999)).fee).toBe(99_999n * CHANNEL_FEE_RATE);
      expect(() => built(sized(100_000))).toThrow('too-big');
    }, 60_000);

    it('MONEY: the next one takes all of 99,999 bytes, and of a byte more leaves a coin for the one after', () => {
      const [full, over] = [sized(99_999), sized(100_000)];
      expect(nextReclaim(channel, full)).toMatchObject({ fee: 99_999n * CHANNEL_FEE_RATE, more: false });
      expect(nextReclaim(channel, full).coins).toHaveLength(full.length);
      expect(nextReclaim(channel, over).coins).toHaveLength(over.length - 1);
    });

    it('older ones that bring nothing do not keep the money that was put in after them, nor is more promised that would not be offered', () => {
      const put = coin(10n * COIN);
      expect(nextReclaim(channel, [...many(500, each, 5), put]).coins).toContain(put);
      const full = nextReclaim(channel, many(450, 1_000_000n, 11)).coins;
      expect(nextReclaim(channel, [...full, coin(each, undefined, 12)])).toMatchObject({ coins: full, more: false });
    });
  });

  it("is the payer's alone", () => {
    expect(() => buildReclaim(channel, { coins, senderKey: receiver.key })).toThrow('not-my-channel');
  });
});

describe('funding', () => {
  const coinOwn = own(3n * COIN, sender);
  const assetOwn = own(0n, sender, buildTransferAssetScriptFromHash160(hash160(sender.pub), 'SATORI', 500n * COIN));

  it('pays the channel its coin and asset, the change back to the payer', () => {
    const built = buildFunding(channel, { pay: money(COIN, { SATORI: 100n * COIN }), own: [coinOwn, assetOwn] });
    const tx = txFromHex(built.rawHex);
    expect(tx.outputs).toEqual([
      back(COIN),
      assetBack(100n * COIN),
      to(buildTransferAssetScriptFromHash160(hash160(sender.pub), 'SATORI', 400n * COIN), 0n),
      to(theirs, 2n * COIN - built.fee),
    ]);
    expect(built.fee).toBeGreaterThanOrEqual(BigInt(built.rawHex.length / 2) * CHANNEL_FEE_RATE);
  });

  it('refuses what the coins do not cover, or a coin that is not plain or an asset', () => {
    expect(() => buildFunding(channel, { pay: money(3n * COIN), own: [coinOwn] })).toThrow('not-enough');
    expect(() => buildFunding(channel, { pay: money(0n, { SATORI: 501n * COIN }), own: [coinOwn, assetOwn] })).toThrow(
      'not-enough',
    );
    expect(() => buildFunding(channel, { pay: money(545n), own: [coinOwn] })).toThrow('too-small');
    expect(() => buildFunding(channel, { pay: money(0n), own: [coinOwn] })).toThrow('nothing-to-pay');
    const odd = own(COIN, sender, p2shOutputScript(channel.script));
    expect(() => buildFunding(channel, { pay: money(COIN / 2n), own: [odd] })).toThrow('bad-coin');
  });
});
