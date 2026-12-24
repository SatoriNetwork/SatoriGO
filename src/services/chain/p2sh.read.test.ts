// Reading the coins on a script address (p2sh.ts): what a transaction once read pays the address is kept for as
// long as the app runs, and the transactions of one read are asked for a few at a time.

import { describe, expect, it } from 'vitest';
import { concatBytes, hexToBytes } from '@noble/hashes/utils';
import { UNREADABLE_ASSET } from '../../test/fakeGroups';
import { EVRMORE_MAINNET } from './chainParams';
import type { ElectrumClient } from './electrumTypes';
import { p2shOutputScript, readP2shCoins } from './p2sh';
import { serializeSignedTx, unsignedTx } from './txBuilder';

const SCRIPT = Uint8Array.of(0x51);
const OTHER = Uint8Array.of(0x52);
const OURS = p2shOutputScript(SCRIPT);
const THEIRS = p2shOutputScript(OTHER);
let made = 0;

/** A transaction with these outputs. It is no other test's: what it spends is its own. */
function sending(...outputs: [Uint8Array, bigint][]) {
  const spends = { txid: (++made).toString(16).padStart(64, '0'), vout: 0 };
  return serializeSignedTx(unsignedTx([spends], outputs.map(([scriptPubKey, valueSats]) => ({ valueSats, scriptPubKey }))));
}
/** One that pays the script each of `values`. */
const paying = (...values: bigint[]) => sending(...values.map((value): [Uint8Array, bigint] => [OURS, value]));
type Paying = ReturnType<typeof paying>;
const many = (count: number) => Array.from({ length: count }, (_, i) => paying(BigInt(i + 1)));

/** A server that lists these outputs, each in block 1 unless said (0: in no block), and gives each transaction's
 *  bytes as `answer` says. */
function server(txs: Paying[], outputs: [Paying, number, number?][] = txs.map((tx) => [tx, 0])) {
  const raws = new Map(txs.map((tx) => [tx.txid, tx.rawHex]));
  const s = {
    /** The transactions asked for, as they were. */
    asked: [] as string[],
    /** The most that were out at once. */
    most: 0,
    answer: async (id: string): Promise<string> => raws.get(id)!,
    client: {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      request: async (method: string, params: unknown[]) => {
        if (method === 'blockchain.scripthash.listunspent') {
          // The amounts the server says are not believed.
          return outputs.map(([tx, vout, height = 1]) => ({ tx_hash: tx.txid, tx_pos: vout, height, value: 999 })) as never;
        }
        const id = params[0] as string;
        s.asked.push(id);
        out++;
        s.most = Math.max(s.most, out);
        try {
          return (await s.answer(id)) as never;
        } finally {
          out--;
        }
      },
    } as ElectrumClient,
  };
  let out = 0;
  return s;
}

const read = (s: ReturnType<typeof server>, script = SCRIPT) => readP2shCoins(s.client, script, EVRMORE_MAINNET);
const values = async (s: ReturnType<typeof server>) => (await read(s)).coins.map((c) => c.valueSats);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const ids = (txs: Paying[]) => txs.map((tx) => tx.txid);

describe('a transaction once read', () => {
  it('is not asked for again, by this server or another', async () => {
    const txs = [paying(5n), paying(7n)];
    const first = server(txs);
    expect(await values(first)).toEqual([5n, 7n]);
    expect(first.asked).toEqual(ids(txs));
    const again = server(txs);
    expect(await values(again)).toEqual([5n, 7n]);
    expect(again.asked).toEqual([]);
  });

  it('leaves a new coin to ask for its own alone', async () => {
    const [a, b, c] = many(3);
    await read(server([a, b]));
    const more = server([a, b, c]);
    expect(await values(more)).toEqual([1n, 2n, 3n]);
    expect(more.asked).toEqual([c.txid]);
  });

  it('is asked for once by two reads at once', async () => {
    const txs = [paying(5n)];
    const s = server(txs);
    s.answer = async () => (await wait(5), txs[0].rawHex);
    const both = await Promise.all([values(s), values(s)]);
    expect(both).toEqual([[5n], [5n]]);
    expect(s.asked).toEqual(ids(txs));
  });

  it('is not one that could not be fetched: that is asked for again', async () => {
    const txs = [paying(5n)];
    const s = server(txs);
    s.answer = async () => {
      throw new Error('no answer');
    };
    await expect(read(s)).rejects.toThrow('no answer');
    s.answer = async () => txs[0].rawHex;
    expect(await values(s)).toEqual([5n]);
    expect(s.asked).toEqual([txs[0].txid, txs[0].txid]);
  });

  it('is not one whose bytes are another: the read fails, and the right ones are read the next time', async () => {
    const txs = [paying(5n)];
    const s = server(txs);
    s.answer = async () => paying(500n).rawHex;
    await expect(read(s)).rejects.toThrow('input-verify-failed');
    s.answer = async () => txs[0].rawHex;
    expect(await values(s)).toEqual([5n]);
    expect(s.asked).toHaveLength(2);
  });
});

describe('a coin listed twice', () => {
  it.each([
    ['the block line first', [7, 0]],
    ['the waiting line first', [0, 7]],
  ])('is read once, with the height a lock counts from, %s', async (_, heights) => {
    const tx = paying(5n);
    const s = server([tx], heights.map((height): [Paying, number, number] => [tx, 0, height]));
    expect((await read(s)).coins).toEqual([expect.objectContaining({ valueSats: 5n, height: 7 })]);
  });
});

describe('the transactions of one read', () => {
  it('give the coins in the order the server listed them, whatever order the answers come in', async () => {
    const txs = many(4);
    const s = server(txs);
    // The last listed answers first.
    s.answer = async (id) => (await wait((4 - ids(txs).indexOf(id)) * 5), txs.find((tx) => tx.txid === id)!.rawHex);
    expect(await values(s)).toEqual([1n, 2n, 3n, 4n]);
  });

  it('are asked for four at a time', async () => {
    const txs = many(11);
    const s = server(txs);
    s.answer = async (id) => (await wait(2), txs.find((tx) => tx.txid === id)!.rawHex);
    expect(await values(s)).toHaveLength(11);
    expect(s.most).toBe(4);
    expect(s.asked).toEqual(ids(txs));
  });

  it('are the different ones: many outputs of one do not hold the others back', async () => {
    const one = paying(1n, 2n, 3n, 4n);
    const txs = [one, ...many(3)];
    const s = server(txs, [[one, 0], [one, 1], [one, 2], [one, 3], ...txs.slice(1).map((tx): [Paying, number] => [tx, 0])]);
    s.answer = async (id) => (await wait(5), txs.find((tx) => tx.txid === id)!.rawHex);
    const reading = values(s);
    await wait(1);
    expect(s.asked).toEqual(ids(txs));
    expect(await reading).toEqual([1n, 2n, 3n, 4n, 1n, 2n, 3n]);
  });

  it('fail the read when one of many cannot be fetched, and no more are asked for', async () => {
    const txs = many(10);
    const s = server(txs);
    s.answer = async (id) => {
      if (id === txs[2].txid) throw new Error('no answer');
      await wait(5);
      return txs.find((tx) => tx.txid === id)!.rawHex;
    };
    await expect(read(s)).rejects.toThrow('no answer');
    await wait(30);
    expect(s.asked).toEqual(ids(txs.slice(0, 4)));
  });
});

describe('what is kept of a transaction', () => {
  const coin = (tx: Paying, vout: number, valueSats: bigint, height?: number) => ({ txid: tx.txid, vout, valueSats, ...(height ? { height } : {}) });
  const out = (tx: Paying, ...vouts: number[]) => vouts.map((vout) => ({ txid: tx.txid, vout }));

  it.each([
    ['one after the other', false],
    ['at the same time', true],
  ])('is what it pays one address: each of two it pays has its own coins and never the other\'s, read %s', async (_, atOnce) => {
    const both = sending([OURS, 5n], [THEIRS, 7n], [OURS, 9n]);
    // Every output is listed for each, as by a server that lies.
    const listed: [Paying, number][] = [[both, 0], [both, 1], [both, 2]];
    const here = () => read(server([both], listed), SCRIPT);
    const there = () => read(server([both], listed), OTHER);
    const [a, b] = atOnce ? await Promise.all([here(), there()]) : [await here(), await there()];
    expect(a).toEqual({ coins: [coin(both, 0, 5n, 1), coin(both, 2, 9n, 1)], leftOut: out(both, 1) });
    expect(b).toEqual({ coins: [coin(both, 1, 7n, 1)], leftOut: out(both, 0, 2) });
  });

  it('leaves out the second time what it left out the first: not this address, not readable, or not there', async () => {
    const unreadable = concatBytes(OURS, hexToBytes(UNREADABLE_ASSET));
    const mixed = sending([OURS, 5n], [THEIRS, 7n], [unreadable, 0n]);
    const listed: [Paying, number][] = [[mixed, 0], [mixed, 1], [mixed, 2], [mixed, 9]];
    const wanted = { coins: [coin(mixed, 0, 5n, 1)], leftOut: out(mixed, 1, 2, 9) };
    expect(await read(server([mixed], listed))).toEqual(wanted);
    const again = server([mixed], listed);
    expect(await read(again)).toEqual(wanted);
    expect(again.asked).toEqual([]);
  });

  it('is whole for the next reader, whatever one does with what it got', async () => {
    const tx = paying(5n, 7n);
    const s = server([tx], [[tx, 0, 100], [tx, 1, 0]]);
    for (const got of (await read(s)).coins) Object.assign(got, { valueSats: 999n, assetName: 'NOT', vout: 9 });
    expect((await read(s)).coins).toEqual([coin(tx, 0, 5n, 100), coin(tx, 1, 7n)]);
  });
});
