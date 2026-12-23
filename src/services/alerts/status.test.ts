// On the Electrum chains a run fetches only what is new: the status the server
// gives of an address says whether its list changed since it was last read.
// Against the stand-in server, which counts the lists asked of it.
import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { EVRMORE_MAINNET } from '../chain/chainParams';
import type { ElectrumClient } from '../chain/electrumTypes';
import { addressToElectrumScripthash, privateKeyToDerived } from '../chain/keys';
import { statusOf } from './read/electrum';
import { advance, sameList, type AccountState, type PaymentsReading, type ReadTx } from './rule';
import { runCheck, type CheckState, type Servers } from './run';
import { makeTx, Server } from './testing/electrum';
import type { WatchAccount } from './watch';

const addressOf = (n: number) => privateKeyToDerived(new Uint8Array(32).fill(n), EVRMORE_MAINNET).address;
const MAIN = addressOf(1);
const SECOND = addressOf(2);
const PAYER = addressOf(9);
const SUBSCRIBE = 'blockchain.scripthash.subscribe';
const KEY = 'w1:mainnet';
const account: WatchAccount = { key: KEY, walletId: 'w1', walletName: 'Savings', kind: 'utxo', chain: 'mainnet', addresses: [MAIN, SECOND] };

/** A phone over one stand-in server: it keeps the state as strings, as the shell
 *  does. A run gives what it told and how many lists it asked the server for. */
function phone(s: Server, watched: WatchAccount = account, client = () => s.client()) {
  const kept: Record<string, string> = {};
  const none = () => {
    throw new Error('not in this test');
  };
  const servers: Servers = { electrum: client, zcash: none, neb: none, tao: none, evm: async () => none(), node: async () => none(), proposals: none };
  const run = async () => {
    const titles: string[] = [];
    const before = s.asked;
    const state = Object.fromEntries(Object.entries(kept).map(([k, v]) => [k, JSON.parse(v)])) as CheckState;
    await runCheck({ v: 1, hideBalances: false, accounts: [watched] }, state, async (key, alerts, next) => {
      titles.push(...alerts.map((a) => a.title));
      kept[key] = JSON.stringify(next);
    }, { servers });
    return { titles, lists: s.asked - before };
  };
  return { run, kept };
}

/** A payment from a stranger, whose own coin the server also has. */
const coin = (server: Server, to: string, value: bigint, height = 0, salt = 0) => {
  const theirs = makeTx([{ txid: 'ab'.repeat(32), vout: 0 }], [{ to: PAYER, value }], 1000 + salt);
  server.all.set(theirs.id, theirs);
  return server.add(makeTx([{ txid: theirs.id, vout: 0 }], [{ to, value }], salt), height);
};

describe('Electrum: a run asks only for the lists that changed', () => {
  it('an address whose status is the one kept is not asked for its list', async () => {
    const s = new Server();
    coin(s, MAIN, 5_00000000n, 900, 1);
    const { run, kept } = phone(s);
    expect(await run()).toEqual({ titles: [], lists: 2 });
    s.tip = 1001;
    expect(await run()).toEqual({ titles: [], lists: 0 });
    expect(s.statuses).toBe(4);
    // Reported all the same: the height it was read at is kept.
    expect((JSON.parse(kept[KEY]) as { tip: number }).tip).toBe(1001);
  });

  it('a payment that lands between the status and the list is told with the list, which is not read again for it', async () => {
    const s = new Server();
    const { run } = phone(s);
    await run();
    coin(s, MAIN, 1_00000000n, 0, 1);
    // The second question about MAIN in this run finds one more payment there.
    let questions = 0;
    s.onAsk = (_, params) => {
      if (params[0] === addressToElectrumScripthash(MAIN) && ++questions === 2) coin(s, MAIN, 2_00000000n, 0, 2);
    };
    const told = await run();
    expect({ ...told, titles: told.titles.sort() }).toEqual({ titles: ['Received 1 EVR', 'Received 2 EVR'], lists: 1 });
    expect(await run()).toEqual({ titles: [], lists: 0 });
  });

  it('the status kept is the one of the list that was read: a status from a server that has a payment, beside a list from one that has not yet, leaves the payment for the next run', async () => {
    // One connection lost in the middle of a run and made again: the status
    // came from one server, the list from another that is a moment behind.
    const ahead = new Server();
    const behind = new Server();
    const two = (): ElectrumClient => {
      const [a, b] = [ahead.client(), behind.client()];
      return { ...b, request: (method: string, params?: unknown[]) => (method === SUBSCRIBE ? a : b).request(method, params) } as ElectrumClient;
    };
    const { run } = phone(behind, account, two);
    await run();
    coin(ahead, MAIN, 1_00000000n, 0, 1);
    expect(await run()).toEqual({ titles: [], lists: 1 });
    coin(behind, MAIN, 1_00000000n, 0, 1);
    expect(await run()).toEqual({ titles: ['Received 1 EVR'], lists: 1 });
    expect(await run()).toEqual({ titles: [], lists: 0 });
  });

  it('a script that block rewards are paid to is asked for its list only when its status changed', async () => {
    const s = new Server();
    const { run, kept } = phone(s, { ...account, addresses: [MAIN], rewardScripthashes: [addressToElectrumScripthash(SECOND)] });
    expect(await run()).toEqual({ titles: [], lists: 2 });
    s.tip = 1001;
    expect(await run()).toEqual({ titles: [], lists: 0 });
    // Reported, with no list of the script to read.
    expect((JSON.parse(kept[KEY]) as { tip: number }).tip).toBe(1001);
    coin(s, SECOND, 2_00000000n, 0, 1);
    expect(await run()).toEqual({ titles: ['Received 2 EVR'], lists: 1 });
    expect(await run()).toEqual({ titles: [], lists: 0 });
  });

  it('an address whose status changed is asked for its list, it alone, and its payment is told once', async () => {
    const s = new Server();
    coin(s, MAIN, 5_00000000n, 900, 1);
    const { run } = phone(s);
    await run();
    const paid = coin(s, SECOND, 2_00000000n, 0, 2);
    expect(await run()).toEqual({ titles: ['Received 2 EVR'], lists: 1 });
    expect(await run()).toEqual({ titles: [], lists: 0 });
    // Mined: the list changed again, and holds the payment already told.
    s.chain.find((e) => e.tx === paid)!.height = 1001;
    s.tip = 1001;
    expect(await run()).toEqual({ titles: [], lists: 1 });
    expect(await run()).toEqual({ titles: [], lists: 0 });
  });

  it('no status is kept beside a payment that could not be read: its list is read again and the payment told', async () => {
    const s = new Server();
    const { run } = phone(s);
    await run();
    const late = coin(s, MAIN, 1_00000000n, 1001, 1);
    s.all.delete(late.id);
    s.tip = 1001;
    expect(await run()).toEqual({ titles: [], lists: 1 });
    s.all.set(late.id, late);
    expect(await run()).toEqual({ titles: ['Received 1 EVR'], lists: 1 });
    expect(await run()).toEqual({ titles: [], lists: 0 });
  });

  it('an address that could not be read keeps no status and is read again; one read whole beside it keeps its own', async () => {
    const s = new Server();
    const { run } = phone(s);
    await run();
    coin(s, MAIN, 3n, 1001, 1);
    coin(s, SECOND, 5n, 1001, 2);
    s.tip = 1100;
    s.fails.set(addressToElectrumScripthash(SECOND), 'Electrum error: server busy - request timed out');
    expect((await run()).titles).toEqual(['Received 0.00000003 EVR']);
    s.fails.clear();
    expect(await run()).toEqual({ titles: ['Received 0.00000005 EVR'], lists: 1 });
    expect(await run()).toEqual({ titles: [], lists: 0 });
  });

  it('an account that was not reported keeps what it had: the next run reads what changed and tells it', async () => {
    const s = new Server();
    const { run } = phone(s);
    await run();
    coin(s, MAIN, 1_00000000n, 0, 1);
    s.down = true;
    expect(await run()).toEqual({ titles: [], lists: 0 });
    s.down = false;
    expect(await run()).toEqual({ titles: ['Received 1 EVR'], lists: 1 });
  });

  it('a state kept before there were statuses: every list is read once more, nothing old is told, what came since is', async () => {
    const s = new Server();
    coin(s, MAIN, 5_00000000n, 900, 1);
    const { run, kept } = phone(s);
    await run();
    const old = JSON.parse(kept[KEY]) as { status?: Record<string, string | null> };
    expect(Object.keys(old.status ?? {}).sort()).toEqual([MAIN, SECOND].sort());
    delete old.status;
    kept[KEY] = JSON.stringify(old);
    coin(s, SECOND, 2_00000000n, 0, 2);
    expect(await run()).toEqual({ titles: ['Received 2 EVR'], lists: 2 });
    expect(await run()).toEqual({ titles: [], lists: 0 });
  });

  it.each([
    ['answers the question with an error', (s: Server) => void (s.noStatus = 'Electrum error: unknown method')],
    ['answers it with what is no status', (s: Server) => void (s.broken[SUBSCRIBE] = 5)],
  ])('a server that %s is asked for every list, as before', async (_, breakIt) => {
    const s = new Server();
    breakIt(s);
    const { run } = phone(s);
    expect(await run()).toEqual({ titles: [], lists: 2 });
    coin(s, MAIN, 1_00000000n, 0, 1);
    expect(await run()).toEqual({ titles: ['Received 1 EVR'], lists: 2 });
    expect(await run()).toEqual({ titles: [], lists: 2 });
  });

  it('a move between own addresses that reaches the server between two questions of one run is no money received', async () => {
    const s = new Server();
    const funds = coin(s, MAIN, 10_00000000n, 900, 1);
    const { run } = phone(s);
    await run();
    // MAIN has said that nothing changed when the move comes in; SECOND, asked next, lists it.
    s.onAsk = (method, params) => {
      if (method !== SUBSCRIBE || params[0] !== addressToElectrumScripthash(SECOND)) return;
      s.onAsk = undefined;
      s.add(makeTx([{ txid: funds.id, vout: 0 }], [{ to: SECOND, value: 9_99000000n }]));
    };
    expect(await run()).toEqual({ titles: [], lists: 1 });
    expect(await run()).toEqual({ titles: [], lists: 1 });
  });
});

describe('the status of a list', () => {
  it('is the protocol\'s own: the hash of every "id:height:" in the order given, the heights as given, and none for no list', () => {
    const [a, b, c] = ['cd', 'ab', 'ef'].map((x) => x.repeat(32));
    const list = [{ tx_hash: a, height: 7 }, { tx_hash: b, height: 0 }, { tx_hash: c, height: -1 }];
    expect(statusOf(list)).toBe(bytesToHex(sha256(utf8ToBytes(`${a}:7:${b}:0:${c}:-1:`))));
    expect(statusOf([])).toBeNull();
  });
});

describe('the rule: what is kept beside a status', () => {
  const A = 'addr-a';
  const B = 'addr-b';
  const status = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
  const id = (n: number) => n.toString(16).padStart(8, '0').repeat(8);
  const tx = (n: number, height: number, under: string, gains: ReadTx['gains'] = [{ asset: '', base: 100n, decimals: 8 }]): ReadTx => ({
    id: id(n),
    height,
    addresses: [under],
    gains,
  });
  const read = (tip: number, txs: ReadTx[], more: Partial<PaymentsReading>): PaymentsReading => ({ kind: 'payments', tip, addresses: [], txs, ...more });
  /** Through JSON, as it is kept between runs. */
  const kept = (s: AccountState) => JSON.parse(JSON.stringify(s)) as Extract<AccountState, { kind: 'payments' }>;
  const firstLook = () => kept(advance(undefined, read(1000, [tx(1, 995, A)], { addresses: [A, B], status: { [A]: status(1), [B]: null } })).state);

  it('a list is the same only by the status kept for that very address', () => {
    const state = firstLook();
    expect(state.status).toEqual({ [A]: status(1), [B]: null });
    expect(sameList(state, A, status(1))).toBe(true);
    expect(sameList(state, B, null)).toBe(true);
    expect(sameList(state, A, status(2))).toBe(false);
    expect(sameList(state, A, null)).toBe(false);
    expect(sameList(state, B, status(1))).toBe(false);
    expect(sameList(state, A, undefined)).toBe(false);
    expect(sameList(state, 'addr-c', null)).toBe(false);
    expect(sameList(state, 'addr-c', undefined)).toBe(false);
    expect(sameList({ ...state, status: undefined }, A, status(1))).toBe(false);
    expect(sameList(undefined, A, undefined)).toBe(false);
  });

  it('a list read whole takes its new status, one not read again keeps its own, an address no longer watched has none', () => {
    const next = kept(advance(firstLook(), read(1001, [tx(1, 995, A), tx(2, 1001, A)], { addresses: [A], status: { [A]: status(2) }, same: [B] })).state);
    expect(next.status).toEqual({ [A]: status(2), [B]: null });
    expect(kept(advance(next, read(1002, [], { same: [A] })).state).status).toEqual({ [A]: status(2) });
  });

  it('a list with a payment whose amount could not be worked out keeps no status; one read whole in the same run takes its new one, one not read again keeps its own', () => {
    const C = 'addr-c';
    const txs = [tx(1, 995, A), { ...tx(2, 1001, A), gains: undefined }, tx(3, 1001, C)];
    const next = advance(firstLook(), read(1001, txs, { addresses: [A, C], status: { [A]: status(2), [C]: status(3) }, same: [B] }));
    expect(kept(next.state).status).toEqual({ [B]: null, [C]: status(3) });
    expect(kept(next.state).tip).toBe(1000);
  });

  it('a payment still to be read holds back the status of every address it is listed under', () => {
    const both = { ...tx(2, 1001, A), addresses: [A, B], gains: undefined };
    const next = advance(firstLook(), read(1001, [tx(1, 995, A), both], { addresses: [A, B], status: { [A]: status(2), [B]: status(3) } }));
    expect(kept(next.state).status ?? {}).toEqual({});
  });

  it('with another address unread, on a first look or a later one, a list read whole keeps its status and the unread one has none', () => {
    const first = advance(undefined, read(1000, [tx(1, 995, A)], { addresses: [A], status: { [A]: status(1) }, unread: true }));
    expect(kept(first.state).status).toEqual({ [A]: status(1) });
    const later = advance(kept(first.state), read(1001, [tx(1, 995, A), tx(2, 1001, A)], { addresses: [A], status: { [A]: status(2) }, unread: true }));
    expect(kept(later.state).status).toEqual({ [A]: status(2) });
  });

  it('payments listed under an address not read again stay known, however many: when its list is read later none is told again', () => {
    const many = Array.from({ length: 2001 }, (_, i) => tx(10 + i, 500, B));
    const first = kept(advance(undefined, read(1000, [tx(1, 995, A), ...many], { addresses: [A, B], status: { [A]: status(1), [B]: status(2) } })).state);
    const quiet = kept(advance(first, read(1000, [], { same: [A, B] })).state);
    const later = advance(quiet, read(1001, [tx(1, 995, A), tx(5000, 1001, A)], { addresses: [A], status: { [A]: status(3) }, same: [B] }));
    expect(later.news.map((n) => n.ref)).toEqual([`${id(5000)}:`]);
  });

  it('the inputs remembered of payments told are cut to the newest 2000 all the same', () => {
    const input = (n: number) => `i${id(n).slice(0, 20)}:0`;
    const state = { ...firstLook(), seen: [...Array.from({ length: 2500 }, (_, i) => input(i)), id(1).slice(0, 20)] };
    const next = kept(advance(state, read(1001, [], { same: [A, B] })).state);
    const inputs = next.seen.filter((k) => k.startsWith('i'));
    expect([inputs.length, inputs[0], inputs[1999]]).toEqual([2000, input(500), input(2499)]);
    expect(next.seen).toContain(id(1).slice(0, 20));
  });
});
