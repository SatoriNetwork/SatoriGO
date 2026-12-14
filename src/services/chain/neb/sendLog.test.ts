import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../../storage';
import {
  NEB_SEND_CAP,
  NEB_SEND_PENDING_MS,
  deleteNebSends,
  loadNebSends,
  nebSendsKey,
  pendingNebSend,
  recordNebSend,
  settleNebSends,
  type NebSendRecord,
} from './sendLog';

const W = 'wallet-neb-1';
const TO = 'neb1c08rqkk8lz739r325lq86ua65znxhjewarqv0zmapvcvs5ef0ltqjs33c5';
const hex64 = (n: number) => n.toString(16).padStart(64, '0');
const T0 = 1_765_700_000_000;

function rec(n: number, over: Partial<NebSendRecord> = {}): NebSendRecord {
  return {
    txid: hex64(n),
    to: TO,
    amount: String(100_000 * n),
    fee: '10000',
    spent: [`${hex64(1000 + n)}:0`, `${hex64(2000 + n)}:1`],
    at: T0 + n,
    status: 'pending',
    ...over,
  };
}

beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));

describe('neb/sendLog: storage', () => {
  it('stores under neb:sends:<walletId> and round-trips', async () => {
    expect(nebSendsKey(W)).toBe(`neb:sends:${W}`);
    expect(() => nebSendsKey('')).toThrow();
    await recordNebSend(W, rec(1));
    expect(await getStorage().get(`neb:sends:${W}`)).toEqual([rec(1)]);
    expect(await loadNebSends(W)).toEqual([rec(1)]);
    expect(await loadNebSends('other')).toEqual([]);
  });

  it('writes only the public record fields, whatever the caller passes', async () => {
    const withSecret = { ...rec(1), secret: 'aa'.repeat(32), account: { secret: new Uint8Array(32) } } as unknown as NebSendRecord;
    await recordNebSend(W, withSecret);
    const stored = (await getStorage().get<Record<string, unknown>[]>(nebSendsKey(W)))!;
    expect(Object.keys(stored[0]).sort()).toEqual(['amount', 'at', 'fee', 'spent', 'status', 'to', 'txid']);
    expect(JSON.stringify(stored)).not.toContain('aa'.repeat(32));
  });

  it('refuses a malformed record, and drops unreadable stored rows', async () => {
    for (const bad of [rec(1, { txid: 'x' }), rec(1, { amount: '1.5' }), rec(1, { spent: [] }), rec(1, { spent: ['nope'] }), rec(1, { to: 'bc1q...' })]) {
      await expect(recordNebSend(W, bad)).rejects.toThrow(/not valid/);
    }
    await getStorage().set(nebSendsKey(W), [rec(2), { txid: 'junk' }, 7, { ...rec(3), status: 'weird' }]);
    expect((await loadNebSends(W)).map((r) => r.txid)).toEqual([hex64(2)]);
    await getStorage().set(nebSendsKey(W), 'not a list');
    expect(await loadNebSends(W)).toEqual([]);
  });

  it('newest first, one per txid (a re-record replaces), capped at 100', async () => {
    for (let i = 1; i <= NEB_SEND_CAP + 5; i++) await recordNebSend(W, rec(i));
    let all = await loadNebSends(W);
    expect(all).toHaveLength(NEB_SEND_CAP);
    expect(all[0].txid).toBe(hex64(NEB_SEND_CAP + 5));
    expect(all[all.length - 1].txid).toBe(hex64(6));
    all = await recordNebSend(W, rec(NEB_SEND_CAP + 5, { status: 'confirmed' }));
    expect(all).toHaveLength(NEB_SEND_CAP);
    expect(all.filter((r) => r.txid === hex64(NEB_SEND_CAP + 5))).toEqual([rec(NEB_SEND_CAP + 5, { status: 'confirmed' })]);
  });

  it('two concurrent records both land (serialised read-modify-write)', async () => {
    await Promise.all([recordNebSend(W, rec(1)), recordNebSend(W, rec(2)), settleNebSends(W, new Set(), new Set(), T0), recordNebSend(W, rec(3))]);
    const all = await loadNebSends(W);
    expect(all.map((r) => r.txid).sort()).toEqual([hex64(1), hex64(2), hex64(3)]);
  });

  it('a failing write does not wedge the queue', async () => {
    await expect(recordNebSend(W, rec(1, { txid: 'bad' }))).rejects.toThrow();
    await recordNebSend(W, rec(2));
    expect((await loadNebSends(W)).map((r) => r.txid)).toEqual([hex64(2)]);
  });

  it('delete removes the key, after a write in flight', async () => {
    const p = recordNebSend(W, rec(1));
    await deleteNebSends(W);
    await p;
    expect(await getStorage().get(nebSendsKey(W))).toBeUndefined();
    expect(await loadNebSends(W)).toEqual([]);
  });
});

describe('neb/sendLog: settle state machine', () => {
  it('stays pending while its outpoints are live and it is young or in the mempool', async () => {
    const r = rec(1);
    await recordNebSend(W, r);
    const live = new Set(r.spent);
    expect((await settleNebSends(W, live, new Set(), r.at + 1_000))[0].status).toBe('pending');
    // Old, but still in the mempool.
    expect((await settleNebSends(W, live, new Set([r.txid]), r.at + NEB_SEND_PENDING_MS + 1))[0].status).toBe('pending');
    // Exactly at the limit is not "older than".
    expect((await settleNebSends(W, live, new Set(), r.at + NEB_SEND_PENDING_MS))[0].status).toBe('pending');
  });

  it('confirmed when none of its spent outpoints is live (even when young)', async () => {
    const r = rec(1);
    await recordNebSend(W, r);
    const out = await settleNebSends(W, new Set([`${hex64(999)}:0`]), new Set(), r.at + 5);
    expect(out[0].status).toBe('confirmed');
    expect((await loadNebSends(W))[0].status).toBe('confirmed');
  });

  it('dropped when older than the limit, not in the mempool, outpoints still live', async () => {
    const r = rec(1);
    await recordNebSend(W, r);
    const out = await settleNebSends(W, new Set([r.spent[0]]), new Set([hex64(55)]), r.at + NEB_SEND_PENDING_MS + 1);
    expect(out[0].status).toBe('dropped');
    expect((await loadNebSends(W))[0].status).toBe('dropped');
  });

  it('only pending records move; settled ones stay as they are', async () => {
    await recordNebSend(W, rec(1, { status: 'dropped' }));
    await recordNebSend(W, rec(2, { status: 'confirmed' }));
    const out = await settleNebSends(W, new Set([...rec(1).spent, ...rec(2).spent]), new Set(), T0);
    expect(out.map((r) => r.status)).toEqual(['confirmed', 'dropped']);
  });

  it('does not write when nothing changed', async () => {
    const r = rec(1);
    await recordNebSend(W, r);
    const storage = getStorage();
    let writes = 0;
    const orig = storage.set.bind(storage);
    storage.set = async (k, v) => {
      writes++;
      return orig(k, v);
    };
    await settleNebSends(W, new Set(r.spent), new Set(), r.at + 1);
    expect(writes).toBe(0);
  });
});

describe('neb/sendLog: pendingNebSend', () => {
  it('the newest pending record, or null', () => {
    expect(pendingNebSend([])).toBeNull();
    expect(pendingNebSend([rec(1, { status: 'confirmed' }), rec(2, { status: 'dropped' })])).toBeNull();
    expect(pendingNebSend([rec(1), rec(3, { status: 'confirmed' }), rec(2)])?.txid).toBe(hex64(2));
  });
});
