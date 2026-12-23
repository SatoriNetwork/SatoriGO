// An asset output with its marker in the second of the two places the node looks, spent by the
// wallet's own send on a real Evrmore node with mainnet's standardness rules. Skipped unless EVR_CLI
// says how to reach one (src/test/regtestNode.ts), its wallet holding coin.
import { describe, it, expect } from 'vitest';
import * as secp256k1 from '@noble/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { ASSET_SATS, buildTransferAssetScript } from './assetScript';
import { EVRMORE_TESTNET as NET } from './chainParams';
import type { ElectrumClient } from './electrumTypes';
import { addressToElectrumScripthash, pubkeyToAddress } from './keys';
import { LiveWalletService } from './liveWallet';
import { ELECTRUM_METHODS } from './network';
import { MemoryStorageAdapter, setStorageForTests } from '../storage';
import { CLI, mine, node, rows, send, tip } from '../../test/regtestNode';

const byte = (n: number) => n.toString(16).padStart(2, '0');
const fresh = () => {
  const key = secp256k1.utils.randomPrivateKey();
  return { key, address: pubkeyToAddress(secp256k1.getPublicKey(key, true), NET) };
};
const held = (address: string, name: string) => rows(address, name).reduce((sum, r) => sum + BigInt(r.satoshis), 0n);

/** The wallet's server, every answer the node's own. */
function nodeAsServer(address: string): ElectrumClient {
  const scripthash = addressToElectrumScripthash(address);
  return {
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'regtest',
    close: () => {},
    request: async (method: string, params: unknown[] = []) => {
      if (method === ELECTRUM_METHODS.estimateFee) return node<number>('estimatefee', params[0]) as never;
      if (method === ELECTRUM_METHODS.txGet) return node('getrawtransaction', params[0]) as never;
      if (method === ELECTRUM_METHODS.assetGetMeta) {
        const data = node<{ amount: number; units: number; reissuable: number; has_ipfs: number }>('getassetdata', params[0]);
        return {
          sats_in_circulation: data.amount * Number(ASSET_SATS),
          divisions: data.units,
          reissuable: !!data.reissuable,
          has_ipfs: !!data.has_ipfs,
        } as never;
      }
      if (method === ELECTRUM_METHODS.listUnspent) {
        const listed = params[0] === scripthash ? rows(address, params[1] as string | undefined) : [];
        return listed.map((r) => ({ tx_hash: r.txid, tx_pos: r.outputIndex, height: r.height, value: r.satoshis })) as never;
      }
      throw new Error(`unexpected method ${method}`);
    },
  };
}

describe.skipIf(CLI.length === 0)('an asset whose marker is in the second place, on a strict regtest', () => {
  it('is spent by the wallet, and the node takes the send', async () => {
    const holder = fresh();
    const receiver = fresh();
    const name = `SECONDPLACE${tip().blocks}`;
    node('issue', name, 10);
    mine();
    node('sendtoaddress', holder.address, 1);
    mine();

    // The node's own transfer of all ten to the holder, its script then rewritten from
    // `c0 <n> evrt...` to `c0 <n+1> <n> evrt...`, the script's own length one more.
    const asset = node<Record<string, { outpoints: { txid: string; vout: number }[] }>>('listmyassets', name, true)[name].outpoints[0];
    const coin = node<{ txid: string; vout: number; amount: number }[]>('listunspent').find((u) => u.amount > 1)!;
    const raw = node(
      'createrawtransaction',
      [asset, coin].map(({ txid, vout }) => ({ txid, vout })),
      { [node('getnewaddress')]: Number((coin.amount - 0.01).toFixed(8)), [holder.address]: { transfer: { [name]: 10 } } },
    );
    const plain = bytesToHex(buildTransferAssetScript(holder.address, name, 10n * ASSET_SATS));
    const lock = plain.slice(0, 50);
    const count = parseInt(plain.slice(52, 54), 16);
    const second = `${lock}c0${byte(count + 1)}${byte(count)}${plain.slice(54)}`;
    expect(raw).toContain(byte(plain.length / 2) + plain);
    const signed = node<{ hex: string; complete: boolean }>(
      'signrawtransaction',
      raw.replace(byte(plain.length / 2) + plain, byte(second.length / 2) + second),
    );
    expect(signed.complete).toBe(true);
    expect(send(signed.hex)).toBe('accepted');
    expect(rows(holder.address, name).map((r) => [r.script, BigInt(r.satoshis)])).toEqual([[second, 10n * ASSET_SATS]]);

    setStorageForTests(new MemoryStorageAdapter());
    const wallet = new LiveWalletService(nodeAsServer(holder.address));
    await wallet.importPrivateKey(bytesToHex(holder.key), 'pw', 'testnet');
    const plan = await wallet.buildAssetSend(receiver.address, name, 4n * ASSET_SATS);

    expect(send(plan.built.rawHex)).toBe('accepted');
    expect(held(receiver.address, name)).toBe(4n * ASSET_SATS);
    expect(held(holder.address, name)).toBe(6n * ASSET_SATS);
  });
});
