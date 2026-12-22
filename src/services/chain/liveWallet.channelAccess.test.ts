// What a payment channel is made with: the wallet's own server, chain, keys and plain coins, and
// none of it while the wallet is locked.
import { beforeEach, describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import { LiveWalletService } from './liveWallet';
import { MemoryStorageAdapter, setStorageForTests } from '../storage';
import { ELECTRUM_METHODS } from './network';
import { addressToHash160, p2pkhScript } from './keys';
import type { ElectrumClient } from './electrumTypes';
import { coherentUtxos } from '../../test/prevout';

// BIP39's own test vector.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));

describe('what a channel is made with', () => {
  it('is this wallet: its server, its chain, its first key first, and its plain coins when asked', async () => {
    const raws = new Map<string, string>();
    let listed: object[] = [];
    const asked: string[] = [];
    const client: ElectrumClient = {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      request: async (method: string, params: unknown[] = []) => {
        asked.push(method);
        if (method === ELECTRUM_METHODS.listUnspent) return listed as never;
        if (method === ELECTRUM_METHODS.txGet) return raws.get(params[0] as string) as never;
        throw new Error(`unexpected method ${method}`);
      },
    };
    const service = new LiveWalletService(client);
    await service.import(PHRASE, 'pw');
    const first = service.deriveKey(0);
    const script = bytesToHex(p2pkhScript(addressToHash160(first.address).hash));
    const [coin] = coherentUtxos([{ tx_hash: 'a'.repeat(64), tx_pos: 0, height: 10, value: 100_000_000 }], raws, script);

    asked.length = 0;
    const access = await service.channelAccess();
    expect(access.client).toBe(client);
    expect(access.net.chainId).toBe('evrmore-mainnet');
    expect(bytesToHex(access.keys[0].publicKey)).toBe(bytesToHex(first.publicKey));
    // No coin is asked for until it is wanted.
    expect(asked).not.toContain(ELECTRUM_METHODS.listUnspent);

    listed = [coin];
    const coins = await access.coins();
    const mine = coins.filter((c) => bytesToHex(c.publicKey) === bytesToHex(first.publicKey));
    expect(mine).toEqual([
      { txid: coin.tx_hash, vout: 0, valueSats: 100_000_000n, scriptPubKeyHex: script, privateKey: first.privateKey, publicKey: first.publicKey },
    ]);

    service.lock();
    await expect(service.channelAccess()).rejects.toThrow();
  });
});
