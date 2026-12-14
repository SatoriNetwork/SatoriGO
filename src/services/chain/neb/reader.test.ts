import { describe, expect, it } from 'vitest';
import type { NebUtxo } from './builder';
import { readNebAccount, splitNebUtxos } from './reader';
import { NebRpcError, type NebInfo, type NebLockState, type NebRpc } from './rpc';

const hex64 = (n: number) => n.toString(16).padStart(64, '0');
const LOCK = 'c3'.repeat(32);

function utxo(n: number, over: Partial<NebUtxo> = {}): NebUtxo {
  return { txid: hex64(n), index: 0, amount: BigInt(n) * 1_000n, lockType: 1, height: 1_000, coinbase: false, ...over };
}

const INFO: NebInfo = {
  network: 'mainnet',
  chainId: 'da2f5af7bb4c5e2bcc8d558b2f4f01d4c88557a943e6cff9cd035638fe9439ae',
  blocks: 2_000,
  bestBlockHash: hex64(1),
  version: '1.2.0',
  keylocks: false,
};

function fakeRpc(utxos: NebUtxo[], over: Partial<NebRpc> = {}): NebRpc & { seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    info: async () => {
      seen.push('info');
      return INFO;
    },
    utxos: async (lock) => {
      seen.push(`utxos:${lock}`);
      return utxos;
    },
    lockState: async (lock): Promise<NebLockState> => {
      seen.push(`lock:${lock}`);
      return { state: 'open' };
    },
    mempool: async () => [],
    send: async () => {
      throw new Error('the reader never sends');
    },
    history: async () => {
      throw new Error('the reader never reads history');
    },
    ...over,
  };
}

describe('neb/reader: splitNebUtxos (§7)', () => {
  it('a coinbase output is spendable at exactly 100 confirmations, maturing at 99', () => {
    const tip = 2_000;
    const at100 = utxo(1, { coinbase: true, height: tip - 99 }); // tip - height + 1 = 100
    const at99 = utxo(2, { coinbase: true, height: tip - 98 }); // 99
    const { spendable, maturing } = splitNebUtxos([at100, at99], tip);
    expect(spendable).toEqual([at100]);
    expect(maturing).toEqual([at99]);
  });

  it('a non-coinbase output is spendable at any height, even above the tip', () => {
    const { spendable, maturing } = splitNebUtxos([utxo(1, { height: 2_000 }), utxo(2, { height: 2_001 })], 2_000);
    expect(spendable).toHaveLength(2);
    expect(maturing).toHaveLength(0);
  });

  it('a coinbase above the tip is maturing; a lock type other than 1 is in neither list', () => {
    const { spendable, maturing } = splitNebUtxos([utxo(1, { coinbase: true, height: 2_005 }), utxo(2, { lockType: 3 })], 2_000);
    expect(spendable).toHaveLength(0);
    expect(maturing.map((u) => u.txid)).toEqual([hex64(1)]);
  });
});

describe('neb/reader: readNebAccount', () => {
  it('reads tip, outputs and lock state, and sums both lists as bigint', async () => {
    const rpc = fakeRpc([utxo(1), utxo(2, { coinbase: true, height: 1_950 }), utxo(3, { coinbase: true, height: 1_901 })]);
    const snap = await readNebAccount(rpc, LOCK);
    expect(rpc.seen.sort()).toEqual(['info', `lock:${LOCK}`, `utxos:${LOCK}`]);
    expect(snap.info).toBe(INFO);
    expect(snap.lock).toEqual({ state: 'open' });
    expect(snap.spendable.map((u) => u.txid)).toEqual([hex64(1), hex64(3)]);
    expect(snap.maturing.map((u) => u.txid)).toEqual([hex64(2)]);
    expect(snap.spendableTotal).toBe(4_000n);
    expect(snap.maturingTotal).toBe(2_000n);
  });

  it('an empty lock reads as zero', async () => {
    const snap = await readNebAccount(fakeRpc([]), LOCK);
    expect(snap.spendableTotal).toBe(0n);
    expect(snap.maturingTotal).toBe(0n);
  });

  it('any failed read rejects: no partial snapshot', async () => {
    const err = new NebRpcError('shape', 'The NEB node is on another chain, refused.');
    const rpc = fakeRpc([utxo(1)], {
      info: async () => {
        throw err;
      },
    });
    await expect(readNebAccount(rpc, LOCK)).rejects.toBe(err);
  });
});
