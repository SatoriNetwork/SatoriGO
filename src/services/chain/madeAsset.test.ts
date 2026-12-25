// A transaction of the wallet's own that made an asset, or more of one, says so: the asset made, and the coin
// destroyed for it. It used to read as the asset "Received" from the burn address, with the coin nowhere.

import { sha256 } from '@noble/hashes/sha256';
import { base58check } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { mergeTransactions } from '../../store/liveStore';
import { EVRMORE_ISSUE, EVRMORE_TESTNET_ISSUE, RAVENCOIN_ISSUE } from './assetIssue';
import { BITCOINGOLD_MAINNET, EVRMORE_MAINNET, EVRMORE_TESTNET, RAVENCOIN_MAINNET, type EvrmoreNetwork } from './chainParams';
import { ElectrumWalletDataProvider, type LiveTransaction } from './electrumProvider';
import type { ElectrumClient } from './electrumTypes';

const address = (seed: number, version = 0x21) =>
  base58check(sha256).encode(Uint8Array.from([version, ...new Array<number>(20).fill(seed)]));
const OURS = address(0xab);
const SECOND = address(0xac);
const THEIRS = address(0xcd);
const SHARED = address(0xee, 0x5c);
const TXID = 'f1'.repeat(32);
const PREV = 'f2'.repeat(32);
const BURN = EVRMORE_ISSUE.burn;

type Out = { to: string; value: number; asset?: { name: string; amount: number } };
const coin = (to: string, value: number): Out => ({ to, value });
const asset = (to: string, name: string, amount: number): Out => ({ to, value: 0, asset: { name, amount } });

/** One transaction that spends all of `held` into `paid`, as each address of `ours` reads it, put together as the
 *  wallet puts its addresses together. */
async function rows(held: Out[], paid: Out[], ours = [OURS], network: EvrmoreNetwork = EVRMORE_MAINNET): Promise<LiveTransaction[]> {
  const tx = (txid: string, outs: Out[], vin: unknown[]) => ({
    txid,
    time: 1_700_000_000,
    vin,
    vout: outs.map((o, n) => ({ value: o.value, n, scriptPubKey: { address: o.to, addresses: [o.to], asset: o.asset } })),
  });
  const txs: Record<string, unknown> = {
    [TXID]: tx(TXID, paid, held.map((_, vout) => ({ txid: PREV, vout }))),
    [PREV]: tx(PREV, held, []),
  };
  const client: ElectrumClient = {
    connect: async () => {},
    close: () => {},
    isConnected: () => true,
    endpoint: () => null,
    request: async <T>(_method: string, params?: unknown[]) => txs[String(params?.[0])] as T,
  };
  const provider = new ElectrumWalletDataProvider(client, { network });
  const lists = await Promise.all(
    ours.map(async (a) => {
      const row = await provider.classifyTxHash(a, TXID, 100);
      return row ? [row] : [];
    }),
  );
  return mergeTransactions(lists);
}

const made = (name: string, amount: number, destroyedNative: number) => ({
  asset: name,
  direction: 'in',
  amount,
  destroyedNative,
  feeEvr: 0.00339,
});

// The outputs in the order the node asks for (assetIssue.ts): change, burn, the token that goes back, what is made.
describe('a transaction that made an asset', () => {
  it.each([
    [
      'a main asset',
      [coin(OURS, 600)],
      [coin(OURS, 99.99661), coin(BURN.root.address, 500), asset(OURS, 'WALKNINE!', 1), asset(OURS, 'WALKNINE', 100)],
      made('WALKNINE', 100, 500),
    ],
    [
      // Its owner token is one as well: the row is of what was made.
      'a main asset of one',
      [coin(OURS, 600)],
      [coin(OURS, 99.99661), coin(BURN.root.address, 500), asset(OURS, 'ONLYONE!', 1), asset(OURS, 'ONLYONE', 1)],
      made('ONLYONE', 1, 500),
    ],
    [
      'a sub asset',
      [coin(OURS, 200), asset(OURS, 'WALKNINE!', 1)],
      [coin(OURS, 99.99661), coin(BURN.sub.address, 100), asset(OURS, 'WALKNINE!', 1), asset(OURS, 'WALKNINE/TEN!', 1), asset(OURS, 'WALKNINE/TEN', 1000)],
      made('WALKNINE/TEN', 1000, 100),
    ],
    [
      'a unique asset',
      [coin(OURS, 10), asset(OURS, 'WALKNINE!', 1)],
      [coin(OURS, 4.99661), coin(BURN.unique.address, 5), asset(OURS, 'WALKNINE!', 1), asset(OURS, 'WALKNINE#one', 1)],
      made('WALKNINE#one', 1, 5),
    ],
    [
      'more of an asset',
      [coin(OURS, 200), asset(OURS, 'WALKNINE!', 1)],
      [coin(OURS, 99.99661), coin(BURN.reissue.address, 100), asset(OURS, 'WALKNINE!', 1), asset(OURS, 'WALKNINE', 50)],
      made('WALKNINE', 50, 100),
    ],
  ])('says %s was made, and what was destroyed for it', async (_what, held, paid, want) => {
    const found = await rows(held, paid);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject(want);
  });

  it('says so on the test network, whose burn addresses are its own', async () => {
    const ours = address(0xab, 111);
    const [found] = await rows(
      [coin(ours, 600)],
      [coin(ours, 99.99661), coin(EVRMORE_TESTNET_ISSUE.burn.root.address, 500), asset(ours, 'WALKNINE!', 1), asset(ours, 'WALKNINE', 100)],
      [ours],
      EVRMORE_TESTNET,
    );
    expect(found).toMatchObject(made('WALKNINE', 100, 500));
  });

  it('is a payment of coin, as before, when a change made no more of it', async () => {
    const [found] = await rows(
      [coin(OURS, 200), asset(OURS, 'WALKNINE!', 1)],
      [coin(OURS, 99.99661), coin(BURN.reissue.address, 100), asset(OURS, 'WALKNINE!', 1), asset(OURS, 'WALKNINE', 0)],
    );
    expect(found).toMatchObject({ asset: 'EVR', direction: 'out', amount: 100.00339, feeEvr: 0.00339 });
    expect(found.destroyedNative).toBeUndefined();
  });
});

describe('a making by a wallet of two addresses', () => {
  // What is made goes to the first address; the coin and the owner token may sit at another.
  it.each([
    [
      'a main asset, paid from the other address',
      [coin(SECOND, 600)],
      [coin(OURS, 99.99661), coin(BURN.root.address, 500), asset(OURS, 'WALKNINE!', 1), asset(OURS, 'WALKNINE', 100)],
      made('WALKNINE', 100, 500),
    ],
    [
      'a main asset, paid from both: the coin destroyed is counted once',
      [coin(OURS, 300), coin(SECOND, 300)],
      [coin(OURS, 99.99661), coin(BURN.root.address, 500), asset(OURS, 'WALKNINE!', 1), asset(OURS, 'WALKNINE', 100)],
      made('WALKNINE', 100, 500),
    ],
    [
      'a unique asset, the owner token at the other address',
      [coin(SECOND, 10), asset(SECOND, 'WALKNINE!', 1)],
      [coin(OURS, 4.99661), coin(BURN.unique.address, 5), asset(OURS, 'WALKNINE!', 1), asset(OURS, 'WALKNINE#one', 1)],
      made('WALKNINE#one', 1, 5),
    ],
    [
      'more of an asset, the owner token at the other address',
      [coin(SECOND, 200), asset(SECOND, 'WALKNINE!', 1)],
      [coin(OURS, 99.99661), coin(BURN.reissue.address, 100), asset(OURS, 'WALKNINE!', 1), asset(OURS, 'WALKNINE', 50)],
      made('WALKNINE', 50, 100),
    ],
    [
      'a main asset of one, paid from the other address',
      [coin(SECOND, 600)],
      [coin(OURS, 99.99661), coin(BURN.root.address, 500), asset(OURS, 'ONLYONE!', 1), asset(OURS, 'ONLYONE', 1)],
      made('ONLYONE', 1, 500),
    ],
    [
      'one more of an asset, the owner token at the other address',
      [coin(SECOND, 200), asset(SECOND, 'WALKNINE!', 1)],
      [coin(OURS, 99.99661), coin(BURN.reissue.address, 100), asset(OURS, 'WALKNINE!', 1), asset(OURS, 'WALKNINE', 1)],
      made('WALKNINE', 1, 100),
    ],
  ])('says %s', async (_what, held, paid, want) => {
    const found = await rows(held, paid, [OURS, SECOND]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject(want);
  });

  // Activity and a coin's own list show one row a transaction, under one asset: the 500 are on it and nowhere else.
  it('has the coin destroyed once, on the row of the asset: no row of coin sent beside it', async () => {
    const found = await rows(
      [coin(SECOND, 600)],
      [coin(OURS, 99.99661), coin(BURN.root.address, 500), asset(OURS, 'WALKNINE!', 1), asset(OURS, 'WALKNINE', 100)],
      [OURS, SECOND],
    );
    expect(found.map((t) => [t.asset, t.direction, t.amount, t.destroyedNative])).toEqual([['WALKNINE', 'in', 100, 500]]);
  });
});

describe('what is no making of this wallet reads as before', () => {
  it('a row an older build kept, which says nothing destroyed', () => {
    const kept: LiveTransaction = {
      txid: TXID,
      asset: 'WALKNINE',
      direction: 'in',
      amount: 100,
      feeEvr: 0.00339,
      receivedNative: 0, spentNative: 600,
      totalOutNative: 599.99661,
      status: 'confirmed',
      blockHeight: 100,
      timestamp: 1_700_000_000_000,
      counterparty: BURN.root.address,
    };
    expect(mergeTransactions([[kept]])).toEqual([kept]);
  });

  // Somebody else's, or a shared wallet's: "From" is the first output that is not ours, so the maker's change, and
  // the burn address where there is none. Of one only, the row names the owner token, as it did.
  it.each([
    ['with the maker\'s change', [coin(SHARED, 99.99661)], 600, 100, 'GIFT', SHARED],
    ['with no change, so from the burn address', [], 500.00339, 100, 'GIFT', BURN.root.address],
    ['of one', [coin(SHARED, 99.99661)], 600, 1, 'GIFT!', SHARED],
  ])('an asset another wallet made and sent here, %s: Received, to the letter', async (_what, change, held, amount, name, from) => {
    const found = await rows(
      [coin(SHARED, held)],
      [...change, coin(BURN.root.address, 500), asset(OURS, 'GIFT!', 1), asset(OURS, 'GIFT', amount)],
    );
    expect(found).toStrictEqual([
      {
        txid: TXID,
        asset: name,
        direction: 'in',
        amount,
        feeEvr: 0,
        receivedNative: 0, spentNative: 0,
        totalOutNative: change.length ? 599.99661 : 500,
        status: 'confirmed',
        blockHeight: 100,
        timestamp: 1_700_000_000_000,
        counterparty: from,
      },
    ]);
  });

  // The owner token alone comes to one address while the other pays: it is not what was made.
  it('a change that made no more, by a wallet of two addresses with the owner token at the other one', async () => {
    const [found] = await rows(
      [coin(SECOND, 200), asset(SECOND, 'WALKNINE!', 1)],
      [coin(OURS, 99.99661), coin(BURN.reissue.address, 100), asset(OURS, 'WALKNINE!', 1), asset(OURS, 'WALKNINE', 0)],
      [OURS, SECOND],
    );
    expect(found.destroyedNative).toBeUndefined();
    expect(found).not.toHaveProperty('made');
  });

  it('an asset that came for coin of ours with nothing destroyed', async () => {
    const [found] = await rows(
      [coin(OURS, 10), asset(THEIRS, 'GIFT', 5)],
      [asset(OURS, 'GIFT', 5), coin(THEIRS, 9.99)],
    );
    expect(found).toMatchObject({ asset: 'GIFT', direction: 'in', amount: 5 });
    expect(found.destroyedNative).toBeUndefined();
  });

  it.each([
    ['Evrmore', EVRMORE_MAINNET],
    ['Ravencoin', RAVENCOIN_MAINNET],
  ])('an ordinary payment of an asset on %s', async (_what, network) => {
    const [found] = await rows(
      [coin(OURS, 1), asset(OURS, 'WALKNINE', 10)],
      [asset(THEIRS, 'WALKNINE', 3), asset(OURS, 'WALKNINE', 7), coin(OURS, 0.99)],
      [OURS],
      network,
    );
    expect(found).toMatchObject({ asset: 'WALKNINE', direction: 'out', amount: 3, feeEvr: 0.01, counterparty: THEIRS });
    expect(found.destroyedNative).toBeUndefined();
  });

  it('on Ravencoin, a payment to a burn address of Evrmore', async () => {
    const [found] = await rows([coin(OURS, 600)], [coin(OURS, 99), coin(BURN.root.address, 500)], [OURS], RAVENCOIN_MAINNET);
    expect(found).toMatchObject({ asset: 'RVN', direction: 'out', amount: 501 });
    expect(found.destroyedNative).toBeUndefined();
  });

  it('on a chain with no assets, a payment to a burn address of Evrmore or Ravencoin', async () => {
    const [found] = await rows(
      [coin(OURS, 1100)],
      [coin(OURS, 99), coin(BURN.root.address, 500), coin(RAVENCOIN_ISSUE.burn.root.address, 500)],
      [OURS],
      BITCOINGOLD_MAINNET,
    );
    expect(found).toMatchObject({ direction: 'out', amount: 1001 });
    expect(found.destroyedNative).toBeUndefined();
  });
});

describe("Ravencoin's own burn", () => {
  it('is said too, for an asset made with these keys', async () => {
    const [found] = await rows(
      [coin(OURS, 600)],
      [coin(OURS, 99.99661), coin(RAVENCOIN_ISSUE.burn.root.address, 500), asset(OURS, 'WALKNINE!', 1), asset(OURS, 'WALKNINE', 100)],
      [OURS],
      RAVENCOIN_MAINNET,
    );
    expect(found).toMatchObject(made('WALKNINE', 100, 500));
  });
});
