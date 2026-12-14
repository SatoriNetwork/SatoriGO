import { describe, it, expect, vi, beforeEach } from 'vitest';

const hoisted = vi.hoisted(() => ({ history: vi.fn(), lockHex: 'ab'.repeat(32) as string | null }));

vi.mock('./nebBalances', () => ({
  nebRpcClient: () => ({ history: hoisted.history }),
  nebLockHexOfWallet: () => hoisted.lockHex,
}));
vi.mock('../services/chain/neb', () => ({
  formatNeb: (base: bigint) => {
    const s = base.toString().padStart(9, '0');
    const frac = s.slice(-8).replace(/0+$/, '');
    return frac ? `${s.slice(0, -8)}.${frac}` : s.slice(0, -8);
  },
  nebAddressOfLockHex: (lock: string, type: number) => (type === 2 ? null : `neb1:${lock.slice(0, 4)}`),
}));

import { refreshNebHistory, NEB_HISTORY_CATCHING_UP, NEB_HISTORY_UNAVAILABLE } from './nebHistory';

const OWN = 'ab'.repeat(32);
const page = (over: Record<string, unknown>) => ({ tip: {}, pending: [], entries: [], next: null, total: 0, ...over });
const entry = (over: Record<string, unknown>) => ({ txid: 't', height: 100, time: 1_700_000_000, coinbase: false, received: 0n, sent: 0n, fee: null, ...over });

beforeEach(() => {
  hoisted.history.mockReset();
  hoisted.lockHex = OWN;
});

describe('refreshNebHistory', () => {
  it('asks for 100 entries by the wallet lock', async () => {
    hoisted.history.mockResolvedValue(page({}));
    await refreshNebHistory('w1');
    expect(hoisted.history).toHaveBeenCalledWith(OWN, { limit: 100 });
  });

  it('maps a send: amount = sent - received - fee, counterparty = first recipient that is not us', async () => {
    hoisted.history.mockResolvedValue(
      page({
        entries: [
          entry({
            txid: 's1',
            sent: 300_000_000n,
            received: 99_990_000n,
            fee: 10_000n,
            to: { list: [{ lock: OWN, lockType: 1, amount: 99_990_000n }, { lock: 'cd'.repeat(32), lockType: 1, amount: 200_000_000n }], more: 0 },
          }),
        ],
      }),
    );
    const { rows, error } = await refreshNebHistory('w1');
    expect(error).toBeNull();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      txid: 's1',
      asset: 'NEB',
      direction: 'out',
      amount: 2,
      feeEvr: 0.0001,
      status: 'confirmed',
      blockHeight: 100,
      counterparty: 'neb1:cdcd',
      timestamp: 1_700_000_000_000,
    });
  });

  it('maps a receive: amount = received, counterparty = first from', async () => {
    hoisted.history.mockResolvedValue(
      page({ entries: [entry({ received: 150_000_000n, from: { list: [{ lock: 'ef'.repeat(32), lockType: 1, amount: 1n }], more: 0 } })] }),
    );
    const { rows } = await refreshNebHistory('w1');
    expect(rows[0]).toMatchObject({ direction: 'in', amount: 1.5, feeEvr: 0, counterparty: 'neb1:efef' });
  });

  it('a coinbase receive has no counterparty', async () => {
    hoisted.history.mockResolvedValue(page({ entries: [entry({ coinbase: true, received: 5_000_000_000n })] }));
    const { rows } = await refreshNebHistory('w1');
    expect(rows[0]).toMatchObject({ direction: 'in', amount: 50, counterparty: '' });
  });

  it('a multisig recipient (no address) gives an empty counterparty', async () => {
    hoisted.history.mockResolvedValue(
      page({ entries: [entry({ sent: 200n, fee: 10n, to: { list: [{ lock: 'cd'.repeat(32), lockType: 2, amount: 190n }], more: 0 } })] }),
    );
    const { rows } = await refreshNebHistory('w1');
    expect(rows[0].counterparty).toBe('');
  });

  it('lists pending entries first, as pending with no block height', async () => {
    hoisted.history.mockResolvedValue(
      page({
        pending: [entry({ txid: 'p1', height: null, received: 10n })],
        entries: [entry({ txid: 'c1', received: 20n })],
      }),
    );
    const { rows } = await refreshNebHistory('w1');
    expect(rows.map((r) => r.txid)).toEqual(['p1', 'c1']);
    expect(rows[0].status).toBe('pending');
    expect(rows[0].blockHeight).toBeUndefined();
    expect(rows[1].status).toBe('confirmed');
  });

  it('503 says the history is catching up, with no rows', async () => {
    hoisted.history.mockRejectedValue(Object.assign(new Error('x'), { status: 503 }));
    expect(await refreshNebHistory('w1')).toEqual({ rows: [], error: NEB_HISTORY_CATCHING_UP });
    expect(NEB_HISTORY_CATCHING_UP).toBe('History is catching up. Your balance is up to date.');
  });

  it('502 and any other failure say it is unavailable', async () => {
    hoisted.history.mockRejectedValue(Object.assign(new Error('x'), { status: 502 }));
    expect(await refreshNebHistory('w1')).toEqual({ rows: [], error: NEB_HISTORY_UNAVAILABLE });
    hoisted.history.mockRejectedValue(new Error('boom'));
    expect((await refreshNebHistory('w1')).error).toBe('History is unavailable right now. Your balance is up to date.');
  });

  it('answers unavailable (never throws) when the wallet has no address', async () => {
    hoisted.lockHex = null;
    expect(await refreshNebHistory('w1')).toEqual({ rows: [], error: NEB_HISTORY_UNAVAILABLE });
  });
});
