// What the lists of shared wallets and payment channels lean on alike (store/writeAndFollow.ts), over storage in memory.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { changeStoredRows, readStoredRows, storedLists, writeQueue } from './writeAndFollow';

interface Row {
  name: string;
}
const every = () => true;
const read = (key: string) => readStoredRows<Row>(key, every);

let storage: MemoryStorageAdapter;
beforeEach(() => {
  storage = new MemoryStorageAdapter();
  setStorageForTests(storage);
});

describe('a stored list', () => {
  it('MONEY: that the phone cannot read is no empty one: a change to it fails and writes nothing, and what was stored is there whole once it can be read', async () => {
    const [key, rows] = ['channels:evrmore-mainnet:02aa', [{ name: 'one' }, { name: 'two' }]];
    await storage.set(key, rows);
    const set = vi.spyOn(storage, 'set');
    const refused = vi.spyOn(storage, 'get').mockRejectedValue(new Error('no answer'));
    await expect(changeStoredRows(writeQueue(), key, read, (kept) => [...kept, { name: 'three' }])).rejects.toThrow('no answer');
    expect(set).not.toHaveBeenCalled();
    refused.mockRestore();
    expect(await read(key)).toEqual(rows);
  });

  it('is found by its kind, not by one that begins like it, with the chain, the key and the rows that are its own', async () => {
    const lists = [
      { chainId: 'evrmore-mainnet', firstKey: '02aa', rows: [{ name: 'on Evrmore' }] },
      // The same words give the same key on both.
      { chainId: 'ravencoin-mainnet', firstKey: '02aa', rows: [{ name: 'on Ravencoin' }] },
      { chainId: 'ravencoin-mainnet', firstKey: '02bb', rows: [{ name: 'of another wallet' }, { name: 'and one more' }] },
    ];
    for (const { chainId, firstKey, rows } of lists) {
      await storage.set(`groupPayments:${chainId}:${firstKey}`, [{ name: 'a payment' }]);
      await storage.set(`groupList:${chainId}:${firstKey}`, rows);
    }
    expect(await storedLists<Row>('groupList', every)).toEqual(lists);
  });
});
