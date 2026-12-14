import { describe, it, expect, vi, beforeEach } from 'vitest';

const hoisted = vi.hoisted(() => ({
  wallets: [] as Array<{ id: string; address?: string }>,
  readNebAccount: vi.fn(),
  loadNebSends: vi.fn(),
  settleNebSends: vi.fn(),
  nebRpc: vi.fn(),
  rpc: { mempool: vi.fn() },
}));

vi.mock('./liveStore', () => ({ useLiveStore: { getState: () => ({ wallets: hoisted.wallets }) } }));
vi.mock('../services/gateway', () => ({ GATEWAY_CLIENT_TOKEN: 'tok', gatewayUrl: () => 'https://gw.example' }));
vi.mock('../services/chain/neb', () => ({
  nebRpc: hoisted.nebRpc,
  readNebAccount: hoisted.readNebAccount,
  loadNebSends: hoisted.loadNebSends,
  settleNebSends: hoisted.settleNebSends,
  pendingNebSend: (records: Array<{ status: string }>) => records.find((r) => r.status === 'pending') ?? null,
  decodeNebAddress: (a: string) => {
    if (!a.startsWith('neb1')) throw new Error('bad');
    return { lockType: 1, lockData: new Uint8Array(32).fill(0xab) };
  },
}));

import { refreshNebWallet, nebRpcClient, resetNebRpcForTests } from './nebBalances';

const LOCK_HEX = 'ab'.repeat(32);
const utxo = (txid: string, index: number, amount: bigint, coinbase = false) => ({ txid, index, amount, lockType: 1, height: 10, coinbase });
const snapshot = () => ({
  info: {},
  spendable: [utxo('aa', 0, 500n)],
  maturing: [utxo('bb', 1, 70n, true)],
  spendableTotal: 500n,
  maturingTotal: 70n,
  lock: { state: 'open' },
});

beforeEach(() => {
  hoisted.wallets = [{ id: 'w1', address: 'neb1abc' }];
  hoisted.readNebAccount.mockReset();
  hoisted.loadNebSends.mockReset();
  hoisted.settleNebSends.mockReset();
  hoisted.rpc.mempool.mockReset();
  hoisted.nebRpc.mockReset();
  hoisted.nebRpc.mockReturnValue(hoisted.rpc);
  resetNebRpcForTests();
});

describe('nebRpcClient', () => {
  it('builds one client from the gateway url/token/main and caches it', () => {
    expect(nebRpcClient()).toBe(nebRpcClient());
    expect(hoisted.nebRpc).toHaveBeenCalledTimes(1);
    expect(hoisted.nebRpc).toHaveBeenCalledWith('https://gw.example', 'tok', 'main');
  });
});

describe('refreshNebWallet', () => {
  it('reads by lock hex, settles the log and sums spendable plus maturing', async () => {
    hoisted.readNebAccount.mockResolvedValue(snapshot());
    hoisted.rpc.mempool.mockResolvedValue(['tx1']);
    hoisted.settleNebSends.mockResolvedValue([]);
    const r = await refreshNebWallet('w1');
    expect(hoisted.readNebAccount).toHaveBeenCalledWith(hoisted.rpc, LOCK_HEX);
    expect(r.error).toBeNull();
    expect(r.snapshot?.spendableTotal).toBe(500n);
    expect(r.assets).toEqual([{ name: 'NEB', amountBase: 570n, scale: 8, decimals: 8, isNative: true }]);
    expect(r.pendingSend).toBeNull();
  });

  it('settles with the live outpoints and the mempool set, and returns the pending send', async () => {
    hoisted.readNebAccount.mockResolvedValue(snapshot());
    hoisted.rpc.mempool.mockResolvedValue(['tx1', 'tx2']);
    const pending = { txid: 'tx1', status: 'pending', spent: ['aa:0'] };
    hoisted.settleNebSends.mockResolvedValue([pending]);
    const r = await refreshNebWallet('w1');
    const [walletId, live, mempool] = hoisted.settleNebSends.mock.calls[0];
    expect(walletId).toBe('w1');
    expect([...live].sort()).toEqual(['aa:0', 'bb:1']);
    expect([...mempool].sort()).toEqual(['tx1', 'tx2']);
    expect(r.pendingSend).toBe(pending);
  });

  it('leaves the log alone (loads it) when the mempool cannot be read', async () => {
    hoisted.readNebAccount.mockResolvedValue(snapshot());
    hoisted.rpc.mempool.mockRejectedValue(new Error('down'));
    hoisted.loadNebSends.mockResolvedValue([{ txid: 't', status: 'pending', spent: [] }]);
    const r = await refreshNebWallet('w1');
    expect(hoisted.settleNebSends).not.toHaveBeenCalled();
    expect(r.pendingSend?.txid).toBe('t');
    expect(r.error).toBeNull();
  });

  it('goes offline with a zero row and a plain error when the read fails', async () => {
    hoisted.readNebAccount.mockRejectedValue(new Error('gateway unreachable'));
    const r = await refreshNebWallet('w1');
    expect(r.snapshot).toBeNull();
    expect(r.error).toBe('gateway unreachable');
    expect(r.assets).toEqual([{ name: 'NEB', amountBase: 0n, scale: 8, decimals: 8, isNative: true }]);
    expect(r.pendingSend).toBeNull();
  });

  it('reports no address for an unknown wallet or an address that does not decode', async () => {
    expect((await refreshNebWallet('missing')).error).toMatch(/no neb address/i);
    hoisted.wallets = [{ id: 'w1', address: 'bogus' }];
    expect((await refreshNebWallet('w1')).error).toMatch(/no neb address/i);
    expect(hoisted.readNebAccount).not.toHaveBeenCalled();
  });
});
