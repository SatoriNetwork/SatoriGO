// The Electrum stand-in over a real node (nodeElectrum.ts) answers as the real server does: what waits in the
// mempool is counted, coin and asset, and a refusal by the node comes in the words the wallet reads. Skipped
// unless EVR_CLI says how to reach a node (regtestNode.ts), its wallet holding coin.
import { hexToBytes } from '@noble/hashes/utils';
import { describe, expect, it } from 'vitest';
import { scriptToElectrumScripthash } from '../services/chain/keys';
import { ELECTRUM_METHODS as ASK } from '../services/chain/network';
import { isCleanBroadcastRejection, saysAlreadyOut, saysNoSuchTransaction } from '../services/chain/unansweredSend';
import { nodeElectrum } from './nodeElectrum';
import { CLI, mine, node, tip } from './regtestNode';

const EVR = 100_000_000;
const error = (asked: Promise<unknown>) => asked.then(() => null, (err: unknown) => err as Error);

describe.skipIf(CLI.length === 0)('an Electrum server answered by a node', () => {
  it('counts what waits, coin and asset, as it counts what is in a block', { timeout: 120_000 }, async () => {
    const server = nodeElectrum();
    const ask = <T>(method: string, ...params: unknown[]) => server.client.request<T>(method, params);
    const address = node('getnewaddress');
    const lock = hexToBytes(node<{ scriptPubKey: string }>('validateaddress', address).scriptPubKey);
    const at = scriptToElectrumScripthash(lock);
    const name = `STANDIN${tip().blocks}`;
    node('issue', name, 10);
    mine();

    await expect(ask(ASK.listUnspent, at, true)).rejects.toThrow(/not watched here/);
    server.watch(lock);
    expect(await ask(ASK.listUnspent, at, true)).toEqual([]);
    expect(await ask(ASK.getHistory, at)).toEqual([]);

    // An asset and a coin on their way.
    const [assetTx] = node<string[]>('transfer', name, 5, address);
    const coinTx = node('sendtoaddress', address, 3);
    const coin = { tx_hash: coinTx, tx_pos: expect.any(Number), height: 0, asset: null, value: 3 * EVR };
    const asset = { tx_hash: assetTx, tx_pos: expect.any(Number), height: 0, asset: name, value: 5 * EVR };
    const all = await ask<unknown[]>(ASK.listUnspent, at, true);
    expect(all).toHaveLength(2);
    expect(all).toEqual(expect.arrayContaining([coin, asset]));
    expect(await ask(ASK.listUnspent, at)).toEqual([coin]);
    expect(await ask(ASK.listUnspent, at, false)).toEqual([coin]);
    expect(await ask(ASK.listUnspent, at, name)).toEqual([asset]);
    const coming = await ask<{ tx_hash: string; height: number }[]>(ASK.getHistory, at);
    expect(coming.map((h) => h.tx_hash).sort()).toEqual([assetTx, coinTx].sort());
    expect(coming.every((h) => h.height <= 0)).toBe(true);

    // The same two in a block: its height, the same amounts.
    mine();
    const height = tip().blocks;
    expect(await ask(ASK.listUnspent, at)).toEqual([{ ...coin, height }]);
    expect(await ask(ASK.listUnspent, at, name)).toEqual([{ ...asset, height }]);
    const inBlock = await ask<unknown[]>(ASK.getHistory, at);
    expect(inBlock).toHaveLength(2);
    expect(inBlock).toEqual(expect.arrayContaining([{ tx_hash: assetTx, height }, { tx_hash: coinTx, height }]));

    // A waiting transaction spends the coin and pays part of it back: the coin is gone, the part is there.
    const [{ tx_pos }] = await ask<{ tx_pos: number }[]>(ASK.listUnspent, at);
    const spend = (txid: string, vout: number, back: number) => {
      const raw = node('createrawtransaction', [{ txid, vout }], { [address]: back });
      return node<{ hex: string }>('signrawtransaction', raw).hex;
    };
    const first = spend(coinTx, tx_pos, 2.99);
    const firstTx = await ask<string>(ASK.txBroadcast, first);
    expect(await ask(ASK.txGet, firstTx)).toBe(first);
    expect(await ask(ASK.listUnspent, at)).toEqual([{ tx_hash: firstTx, tx_pos: 0, height: 0, asset: null, value: 2.99 * EVR }]);
    // One that spends what waits is at -1, as the server says it.
    const second = spend(firstTx, 0, 2.98);
    const secondTx = await ask<string>(ASK.txBroadcast, second);
    expect(await ask(ASK.listUnspent, at)).toEqual([{ tx_hash: secondTx, tx_pos: 0, height: 0, asset: null, value: 2.98 * EVR }]);
    expect((await ask<unknown[]>(ASK.getHistory, at)).slice(2)).toEqual(
      expect.arrayContaining([{ tx_hash: firstTx, height: 0 }, { tx_hash: secondTx, height: -1 }]),
    );

    // The asset spent by a waiting transaction: its output is listed no more, and the transaction is in the history.
    const [moved] = node<string[]>('transferfromaddress', name, address, 2, node('getnewaddress'));
    const left = await ask<{ tx_hash: string }[]>(ASK.listUnspent, at, name);
    expect(left.filter((u) => u.tx_hash === assetTx)).toEqual([]);
    expect((await ask<{ tx_hash: string }[]>(ASK.getHistory, at)).map((h) => h.tx_hash)).toContain(moved);

    // The node's refusals, in the server's words.
    const unknown = await error(ask(ASK.txGet, 'ab'.repeat(32)));
    expect(unknown?.message).toBe(
      "Electrum error: daemon error: DaemonError({'code': -5, 'message': 'No such mempool or blockchain transaction. Use gettransaction for wallet transactions.'}) (code 2)",
    );
    expect(saysNoSuchTransaction(unknown)).toBe(true);
    const twice = await error(ask(ASK.txBroadcast, spend(coinTx, tx_pos, 2.5)));
    expect(twice?.message).toMatch(/^Electrum error: the transaction was rejected by network rules\.\n\n/);
    expect(isCleanBroadcastRejection(twice)).toBe(true);
    // One sent again while it waits is taken again; once in a block it is refused as out already.
    expect(await ask(ASK.txBroadcast, second)).toBe(secondTx);
    mine();
    expect(saysAlreadyOut(await error(ask(ASK.txBroadcast, second)))).toBe(true);

    // The tip, and what is known of an asset.
    const head = await ask<{ hex: string; height: number }>(ASK.headersSubscribe);
    expect(head.height).toBe(tip().blocks);
    expect(await ask('blockchain.block.header', head.height)).toBe(head.hex);
    expect(await ask(ASK.assetGetMeta, name)).toEqual({ sats_in_circulation: 10 * EVR, divisions: 0, reissuable: 1, has_ipfs: 0 });
    expect(await ask(ASK.assetGetMeta, `${name}X`)).toEqual({});
  });
});
