// runCheck against stand-in servers: real raw transactions, the answers the
// readers ask for, and nothing from the network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { channelScript, timeoutOfDays, timeoutLength } from '../chain/channel';
import { claimSoonFrom } from '../chain/channelClock';
import { EVRMORE_MAINNET } from '../chain/chainParams';
import type { ElectrumClient } from '../chain/electrumTypes';
import { evmChainByKey } from '../chain/evm/chains';
import { EvmIndexerError } from '../chain/evm/indexer/etherscan';
import { createEvmRpcClient } from '../chain/evm/rpc';
import { addressToElectrumScripthash, addressToScript, privateKeyToDerived } from '../chain/keys';
import { p2shAddress, p2shOutputScript } from '../chain/p2sh';
import { encodeNebAddress } from '../chain/neb/address';
import { NebRpcError } from '../chain/neb/rpc';
import { scriptToZcashAddress } from '../chain/zcash/address';
import { parseZcashTx } from '../chain/zcash/tx';
import { signatureLetters } from '../nostr/groupNotes';
import { KIND, type Kind } from '../nostr/kinds';
import { nameOnRelays, sealNote, type Draft, type Note } from '../nostr/note';
import type { ProposalToPublish } from '../nostr/groupShapes';
import { fakeKeys, type FakeKey } from '../../test/fakeGroups';
import { fakeRelays, publish, readNotes } from '../../test/fakeRelays';
import { listingTwice } from '../../test/listingTwice';
import { hex, le, makeTx, Server } from './testing/electrum';
import { runCheck, type CheckState, type Servers } from './run';
import type { Watch, WatchAccount, WatchClaim } from './watch';
import type { Alert } from './words';

// The test config leaves this engine out; an EVM account needs it.
vi.mock('../chain/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../chain/engine')>()),
  loadEvmModules: async () => import('../chain/evm'),
}));

const addressOf = (n: number) => privateKeyToDerived(new Uint8Array(32).fill(n), EVRMORE_MAINNET).address;
const MAIN = addressOf(1);
const SECOND = addressOf(2);
const PAYER = addressOf(9);

const account = (extra: Partial<WatchAccount> = {}): WatchAccount => ({
  key: 'w1:mainnet',
  walletId: 'w1',
  walletName: 'Savings',
  kind: 'utxo',
  chain: 'mainnet',
  addresses: [MAIN, SECOND],
  ...extra,
});
const watchOf = (accounts: WatchAccount[], hideBalances = false): Watch => ({ v: 1, hideBalances, accounts });
const none = () => {
  throw new Error('not in this test');
};
const servers = (electrum: (a: WatchAccount) => ElectrumClient, extra: Partial<Servers> = {}): Servers => ({
  electrum,
  zcash: none,
  neb: none,
  tao: none,
  evm: async () => none(),
  node: async () => none(),
  notes: none,
  ...extra,
});

/** A phone: keeps the state as strings, as the shell does, and beside it what
 *  the open app wrote of each account it showed (`shown`), which no run changes. */
function phone(watch: Watch, from: Servers, shown: Record<string, string> = {}, kept: Record<string, string> = {}) {
  const read = (strings: Record<string, string>) => Object.fromEntries(Object.entries(strings).map(([k, v]) => [k, JSON.parse(v)]));
  return async (opts: { accountMs?: number } = {}) => {
    const told: Alert[] = [];
    const reported: string[] = [];
    const state = read(kept) as CheckState;
    await runCheck(watch, state, async (key, alerts, next, failed) => {
      kept[key] = JSON.stringify(next);
      if (failed) return;
      told.push(...alerts);
      reported.push(key);
    }, { servers: from, shown: read(shown), ...opts });
    return { told, reported, titles: told.map((a) => a.title), kept: read(kept) as CheckState };
  };
}

/** A payment from a stranger, whose own coin the server also has. */
const coin = (server: Server, to: string, value: bigint, height = 0, salt = 0) => {
  const theirs = makeTx([{ txid: 'ab'.repeat(32), vout: 0 }], [{ to: PAYER, value }], 1000 + salt);
  server.all.set(theirs.id, theirs);
  return server.add(makeTx([{ txid: theirs.id, vout: 0 }], [{ to, value }], salt), height);
};

describe('runCheck: Electrum chains', () => {
  it('tells money received, exactly, and never what was there before', async () => {
    const s = new Server();
    coin(s, MAIN, 5_00000000n, 900, 1);
    const run = phone(watchOf([account()]), servers(() => s.client()));
    expect((await run()).told).toEqual([]);
    const tx = coin(s, SECOND, 123_456_789_87654321n, 0, 2);
    const second = await run();
    expect(second.told).toEqual([
      { id: `w1:mainnet|${tx.id}:`, walletId: 'w1', title: 'Received 123456789.87654321 EVR', text: 'In Savings on Evrmore' },
    ]);
    s.chain.at(-1)!.height = 1001;
    s.tip = 1001;
    expect((await run()).told).toEqual([]);
  });

  it('says nothing of own change or of a move between own addresses', async () => {
    const s = new Server();
    const funds = coin(s, MAIN, 10_00000000n, 900, 1);
    const run = phone(watchOf([account()]), servers(() => s.client()));
    await run();
    const send = s.add(makeTx([{ txid: funds.id, vout: 0 }], [{ to: PAYER, value: 3_00000000n }, { to: MAIN, value: 6_99000000n }]));
    expect((await run()).told).toEqual([]);
    s.add(makeTx([{ txid: send.id, vout: 1 }], [{ to: SECOND, value: 6_98000000n }]));
    expect((await run()).told).toEqual([]);
  });

  it('money that came and moved on to another own address since the last look is told once', async () => {
    const s = new Server();
    const run = phone(watchOf([account()]), servers(() => s.client()));
    await run();
    const came = coin(s, MAIN, 10_00000000n, 0, 1);
    s.add(makeTx([{ txid: came.id, vout: 0 }], [{ to: SECOND, value: 9_99000000n }]));
    expect((await run()).titles).toEqual(['Received 10 EVR']);
  });

  it('tells money received in the same quarter hour as an own send', async () => {
    const s = new Server();
    const funds = coin(s, MAIN, 10_00000000n, 900, 1);
    const run = phone(watchOf([account()]), servers(() => s.client()));
    await run();
    s.add(makeTx([{ txid: funds.id, vout: 0 }], [{ to: PAYER, value: 3_00000000n }, { to: MAIN, value: 6_99000000n }]));
    coin(s, MAIN, 2_00000000n, 0, 2);
    expect((await run()).titles).toEqual(['Received 2 EVR']);
  });

  it('counts a coin listed twice once, where the list is all there is of a transaction', async () => {
    const s = new Server();
    s.listsCoins = true;
    coin(s, MAIN, 5_00000000n, 900, 1);
    const run = phone(watchOf([account()]), servers(() => listingTwice(s.client())));
    await run();
    // Of a kind this wallet cannot parse: what came is what the list still has of it.
    s.tip = 1001;
    coin(s, SECOND, 2_00000000n, 1001, 2).raw = '00';
    expect((await run()).titles).toEqual(['Received 2 EVR']);
  });

  it('leaves the amount out while balances are hidden', async () => {
    const s = new Server();
    const run = phone(watchOf([account()], true), servers(() => s.client()));
    await run();
    coin(s, MAIN, 7_00000000n);
    const { told } = await run();
    expect(told.map((a) => [a.title, a.text])).toEqual([['Money received', 'In Savings on Evrmore']]);
    expect(JSON.stringify(told)).not.toContain('7 ');
  });

  it("names only an asset the person chose: a stranger's words stay off the phone", async () => {
    const s = new Server();
    const run = phone(watchOf([account({ named: ['MINE'], hidden: ['GONE'] })]), servers(() => s.client()));
    await run();
    const give = (asset: string, salt: number) =>
      s.add(makeTx([{ txid: 'cd'.repeat(32), vout: salt }], [{ to: MAIN, asset, value: 2_00000000n }]));
    give('MINE', 1);
    give('SATORI', 2);
    give('VISIT.SCAM.COM', 3);
    give('GONE', 4);
    const { told } = await run();
    expect(told.map((a) => a.title).sort()).toEqual(['New asset received', 'Received 2 MINE', 'Received 2 SATORI']);
    expect(told.map((a) => a.title + a.text).join()).not.toContain('SCAM');
  });

  it('keeps ABC#a and ABC#A apart: what is chosen or hidden of one says nothing of the other', async () => {
    const s = new Server();
    const run = phone(watchOf([account({ named: ['ABC#a', 'ABC#b'], hidden: ['ABC#B'] })]), servers(() => s.client()));
    await run();
    ['ABC#a', 'ABC#A', 'ABC#b'].forEach((asset, i) =>
      s.add(makeTx([{ txid: 'cd'.repeat(32), vout: i + 1 }], [{ to: MAIN, asset, value: 1_00000000n }])),
    );
    const { told } = await run();
    expect(told.map((a) => a.title).sort()).toEqual(['New asset received', 'Received 1 ABC#a', 'Received 1 ABC#b']);
  });

  it("tells one 'New asset received' for an account in a run, however many strangers' assets came, and the same one if the run comes again", async () => {
    const s = new Server();
    const from = servers(() => s.client());
    const watch = watchOf([account({ named: ['MINE'] })]);
    const state: CheckState = {};
    await runCheck(watch, state, async (key, _, next) => void (state[key] = next), { servers: from });
    // 200 assets nobody asked for, in 40 transactions, and one the person chose.
    for (let i = 0; i < 40; i++) {
      const outs = Array.from({ length: 5 }, (_, j) => ({ to: MAIN, asset: `FREE${i}X${j}`, value: 1_00000000n }));
      s.add(makeTx([{ txid: 'cd'.repeat(32), vout: i }], outs));
    }
    s.add(makeTx([{ txid: 'ce'.repeat(32), vout: 0 }], [{ to: MAIN, asset: 'MINE', value: 2_00000000n }]));
    // The run comes twice with the state as it was: the phone was cut off before keeping it.
    const twice: Alert[][] = [];
    for (let i = 0; i < 2; i++) await runCheck(watch, state, async (_, alerts) => void twice.push(alerts), { servers: from });
    expect(twice[0].map((a) => a.title).sort()).toEqual(['New asset received', 'Received 2 MINE']);
    expect(twice[1]).toEqual(twice[0]);
    expect(twice[0].map((a) => a.id).every((id) => id.startsWith('w1:mainnet|'))).toBe(true);
  });

  it('a chain that is down or answers nonsense is not reported, loses nothing, and holds up no other', async () => {
    const good = new Server();
    const bad = new Server();
    const other = account({ key: 'w2:ravencoin-mainnet', walletId: 'w2', chain: 'ravencoin-mainnet', addresses: [MAIN] });
    const run = phone(watchOf([other, account()]), servers((a) => (a.chain === 'mainnet' ? good : bad).client()));
    expect((await run()).reported.sort()).toEqual(['w1:mainnet', 'w2:ravencoin-mainnet']);
    coin(good, MAIN, 1n, 0, 1);
    coin(bad, MAIN, 1n, 0, 2);
    bad.down = true;
    expect((await run()).reported).toEqual(['w1:mainnet']);
    bad.down = false;
    for (const broken of [
      { 'blockchain.headers.subscribe': {} },
      { 'blockchain.scripthash.get_history': 'nonsense' },
      { 'blockchain.scripthash.get_history': [{ tx_hash: 'x', height: 'y' }] },
    ]) {
      bad.broken = broken;
      expect((await run()).reported).toEqual(['w1:mainnet']);
    }
    bad.broken = {};
    expect((await run()).titles).toEqual(['Received 0.00000001 RVN']);
    expect((await run()).told).toEqual([]);
  });

  it('gives up on a slow server without waiting for it', async () => {
    const good = new Server();
    const never = { connect: () => new Promise(() => {}), close: () => {} } as unknown as ElectrumClient;
    const other = account({ key: 'w2:ravencoin-mainnet', chain: 'ravencoin-mainnet' });
    const run = phone(watchOf([other, account()]), servers((a) => (a.chain === 'mainnet' ? good.client() : never)));
    expect((await run({ accountMs: 200 })).reported).toEqual(['w1:mainnet']);
  });

  it('a payment sent again with a higher fee is the same payment', async () => {
    const s = new Server();
    const run = phone(watchOf([account()]), servers(() => s.client()));
    await run();
    const theirs = makeTx([{ txid: 'ab'.repeat(32), vout: 0 }], [{ to: PAYER, value: 5_00000000n }], 77);
    s.all.set(theirs.id, theirs);
    const pay = (change: bigint) => makeTx([{ txid: theirs.id, vout: 0 }], [{ to: MAIN, value: 1_00000000n }, { to: PAYER, value: change }]);
    s.add(pay(3_99000000n));
    expect((await run()).titles).toEqual(['Received 1 EVR']);
    s.chain = [];
    s.add(pay(3_90000000n));
    expect((await run()).told).toEqual([]);
  });

  it('a slow chain does not hold up another', async () => {
    const good = new Server();
    const never = { connect: () => new Promise(() => {}), close: () => {} } as unknown as ElectrumClient;
    const slow = account({ key: 'w2:ravencoin-mainnet', chain: 'ravencoin-mainnet' });
    const from = servers((a) => (a.chain === 'mainnet' ? good.client() : never));
    const at: Record<string, number> = {};
    const start = Date.now();
    await runCheck(watchOf([slow, account()]), {}, async (key) => void (at[key] = Date.now() - start), { servers: from, accountMs: 1500 });
    expect(at['w1:mainnet']).toBeLessThan(1000);
  });

  it('a transaction that cannot be fetched is asked again, and the rest are told', async () => {
    const s = new Server();
    const run = phone(watchOf([account()]), servers(() => s.client()));
    await run();
    const late = coin(s, MAIN, 1_00000000n, 1001, 1);
    coin(s, MAIN, 2_00000000n, 1001, 2);
    s.all.delete(late.id);
    expect((await run()).titles).toEqual(['Received 2 EVR']);
    s.all.set(late.id, late);
    s.tip = 9000;
    expect((await run()).titles).toEqual(['Received 1 EVR']);
  });

  it('a server that hands back other bytes than asked is not believed', async () => {
    const s = new Server();
    const run = phone(watchOf([account()]), servers(() => s.client()));
    await run();
    const tx = coin(s, MAIN, 1_00000000n, 0, 1);
    s.all.set(tx.id, { ...tx, raw: makeTx([{ txid: 'ee'.repeat(32), vout: 0 }], [{ to: MAIN, value: 99_00000000n }]).raw });
    expect((await run()).told).toEqual([]);
  });

  it('with one address refused by the server, a send from it is still not money received', async () => {
    const s = new Server();
    const funds = coin(s, SECOND, 10_00000000n, 900, 1);
    s.refuses.add(addressToElectrumScripthash(SECOND));
    const run = phone(watchOf([account()]), servers(() => s.client()));
    await run();
    s.add(makeTx([{ txid: funds.id, vout: 0 }], [{ to: PAYER, value: 3_00000000n }, { to: MAIN, value: 6_99000000n }]));
    coin(s, MAIN, 4_00000000n, 0, 2);
    expect((await run()).titles).toEqual(['Received 4 EVR']);
  });

  it('an address refused as too large does not hold the height of the account back', async () => {
    const s = new Server();
    s.refuses.add(addressToElectrumScripthash(SECOND));
    const run = phone(watchOf([account()]), servers(() => s.client()));
    await run();
    s.tip = 1100;
    expect((await run()).kept['w1:mainnet']).toMatchObject({ tip: 1100 });
  });

  it('a script that block rewards are paid to, its list failing or refused, is left out as an address is: the rest of the account is reported', async () => {
    const s = new Server();
    const script = addressToElectrumScripthash(SECOND);
    const run = phone(watchOf([account({ addresses: [MAIN], rewardScripthashes: [script] })]), servers(() => s.client()));
    await run();
    // Failing for now: what the script was paid meanwhile is told once it answers.
    s.fails.set(script, 'Electrum error: server busy - request timed out');
    coin(s, MAIN, 3_00000000n, 1001, 1);
    coin(s, SECOND, 5_00000000n, 1001, 2);
    s.tip = 1100;
    expect(await run()).toMatchObject({ reported: ['w1:mainnet'], titles: ['Received 3 EVR'] });
    s.fails.clear();
    expect((await run()).titles).toEqual(['Received 5 EVR']);
    // Refused, the list being too large: a move out of the script is still no money received.
    s.refuses.add(script);
    const reward = coin(s, SECOND, 10_00000000n, 1101, 3);
    s.add(makeTx([{ txid: reward.id, vout: 0 }], [{ to: MAIN, value: 9_99000000n }]));
    coin(s, MAIN, 4_00000000n, 0, 4);
    expect(await run()).toMatchObject({ reported: ['w1:mainnet'], titles: ['Received 4 EVR'] });
  });
});

describe('runCheck: what the open app showed', () => {
  const THIRD = addressOf(3);
  const spending = account({ key: 'w2:mainnet', walletId: 'w2', walletName: 'Spending', addresses: [THIRD] });

  it('tells nothing of money the open app showed, and still tells what came to a wallet it did not show', async () => {
    const s = new Server();
    const shown: Record<string, string> = {};
    const run = phone(watchOf([account(), spending]), servers(() => s.client()), shown);
    await run();
    const looked = coin(s, MAIN, 2_00000000n, 0, 1);
    coin(s, THIRD, 4_00000000n, 0, 2);
    // Both are in what the app fetched; only the first wallet was on the screen.
    shown['w1:mainnet'] = JSON.stringify({ txids: [looked.id] });
    expect((await run()).told.map((a) => [a.walletId, a.title])).toEqual([['w2', 'Received 4 EVR']]);
    for (const e of s.chain) e.height ||= 1001;
    s.tip = 1001;
    expect((await run()).told).toEqual([]);
  });

  it('a run and the open app at the same moment: nothing is told twice and nothing is swallowed', async () => {
    const s = new Server();
    const shown: Record<string, string> = {};
    const run = phone(watchOf([account()]), servers(() => s.client()), shown);
    await run();
    s.historyMs = 40;
    const during = async (write: () => void) => {
      const flying = run();
      await new Promise((r) => setTimeout(r, 10));
      write();
      return flying;
    };

    // The run already has its input when the person looks: it tells the payment,
    // and keeps its state after the app wrote what it showed.
    const first = coin(s, MAIN, 1_00000000n, 0, 1);
    const one = await during(() => (shown['w1:mainnet'] = JSON.stringify({ txids: [first.id] })));
    expect(one.titles).toEqual(['Received 1 EVR']);
    coin(s, SECOND, 2_00000000n, 0, 2);
    expect((await run()).titles).toEqual(['Received 2 EVR']);

    // The app shows a payment the run in flight was not given by its server.
    const unseenByRun = makeTx([{ txid: 'ef'.repeat(32), vout: 0 }], [{ to: MAIN, value: 3_00000000n }], 3);
    const two = await during(() => (shown['w1:mainnet'] = JSON.stringify({ txids: [first.id, unseenByRun.id] })));
    expect(two.told).toEqual([]);
    s.add(unseenByRun);
    coin(s, SECOND, 4_00000000n, 0, 4);
    expect((await run()).titles).toEqual(['Received 4 EVR']);
    expect((await run()).told).toEqual([]);
  });

  it('a shown that cannot be read stops no account from being read', async () => {
    const s = new Server();
    const shown: Record<string, string> = {};
    const run = phone(watchOf([account()]), servers(() => s.client()), shown);
    await run();
    coin(s, MAIN, 2_00000000n, 0, 1);
    shown['w1:mainnet'] = JSON.stringify({ txids: 7, block: 'x', balances: [{ asset: '', base: 'much' }] });
    expect((await run()).titles).toEqual(['Received 2 EVR']);
  });
});

describe('runCheck: a wallet with many addresses', () => {
  const many = Array.from({ length: 300 }, (_, i) => {
    const key = new Uint8Array(32).fill(7);
    key.set([i >> 8, i & 255]);
    return privateKeyToDerived(key, EVRMORE_MAINNET).address;
  });

  it('asks for the histories 20 together, and tells a payment to the last address', async () => {
    const s = new Server();
    const run = phone(watchOf([account({ addresses: many })]), servers(() => s.client()));
    await run();
    expect([s.asked, s.most, s.waves]).toEqual([300, 20, 15]);
    coin(s, many[299], 4_00000000n);
    expect((await run()).titles).toEqual(['Received 4 EVR']);
  });

  it('asks no more once the account is given up on', async () => {
    const s = new Server();
    s.historyMs = 40;
    const run = phone(watchOf([account({ addresses: many })]), servers(() => s.client()));
    expect((await run({ accountMs: 100 })).reported).toEqual([]);
    await new Promise((r) => setTimeout(r, 300));
    expect(s.asked).toBeLessThanOrEqual(80);
  });

  it.each([
    ['the server was too busy for', 'Electrum error: server busy - request timed out'],
    ['the server hangs up on, its list being too big', 'WebSocket closed with request pending'],
  ])('an address %s holds up no other, and its payment is told on a later run', async (_, failure) => {
    const s = new Server();
    const run = phone(watchOf([account()]), servers(() => s.client()));
    await run();
    coin(s, MAIN, 3n, 1001, 1);
    coin(s, SECOND, 5n, 1001, 2);
    s.tip = 1100;
    s.fails.set(addressToElectrumScripthash(SECOND), failure);
    expect((await run()).titles).toEqual(['Received 0.00000003 EVR']);
    s.fails.clear();
    expect((await run()).titles).toEqual(['Received 0.00000005 EVR']);
  });

  it('an account held back by an address that never answers tells nothing old of an address added to it later', async () => {
    const s = new Server();
    const watch = watchOf([account()]);
    const run = phone(watch, servers(() => s.client()));
    await run();
    s.fails.set(addressToElectrumScripthash(SECOND), 'WebSocket closed with request pending');
    const third = addressOf(3);
    coin(s, third, 5n, 1050, 1);
    for (const tip of [1100, 1200]) {
      s.tip = tip;
      expect((await run()).told).toEqual([]);
    }
    // The address joins the account: what it was paid before the last look was there before.
    coin(s, third, 7n, 1205, 2);
    s.tip = 1210;
    watch.accounts[0].addresses.push(third);
    expect((await run()).titles).toEqual(['Received 0.00000007 EVR']);
    expect((await run()).told).toEqual([]);
  });
});

describe('runCheck: a run has an end', () => {
  afterEach(() => vi.useRealTimers());
  const wallet = (n: number, chain = 'mainnet') => account({ key: `w${n}:${chain}`, walletId: `w${n}`, chain, addresses: [addressOf(n)] });

  it('ends in time for the phone, and the next run begins with what this one did not reach', async () => {
    vi.useFakeTimers();
    const s = new Server();
    s.historyMs = 80_000;
    const run = phone(watchOf([1, 2, 3, 4].map((n) => wallet(n))), servers(() => s.client()));
    const reported: string[] = [];
    for (let i = 0; i < 3; i++) {
      const start = Date.now();
      let took = Infinity;
      const going = run().then((r) => ((took = Date.now() - start), r));
      await vi.runAllTimersAsync();
      reported.push((await going).reported.map((key) => key[1]).join(''));
      expect(took).toBeLessThanOrEqual(270_000);
    }
    expect(reported).toEqual(['123', '412', '341']);
  });

  it('a server that never answers is waited for twice, not once for each of its accounts', async () => {
    const good = new Server();
    let connects = 0;
    const never = { connect: () => (connects++, new Promise(() => {})), close: () => {} } as unknown as ElectrumClient;
    const silent = [1, 2, 3, 4].map((n) => wallet(n, 'ravencoin-mainnet'));
    const run = phone(watchOf([...silent, account()]), servers((a) => (a.chain === 'mainnet' ? good.client() : never)));
    expect((await run({ accountMs: 200 })).reported).toEqual(['w1:mainnet']);
    expect(connects).toBe(2);
  });

  /** NEB accounts, one for each number, on a server that gives no answer about those in `down`. */
  const nebs = (numbers: number[], down: number[], pending: () => unknown[] = () => []) => {
    const asked: number[] = [];
    const neb = () =>
      ({
        history: async (lock: string) => {
          const n = parseInt(lock.slice(0, 2), 16);
          asked.push(n);
          if (down.includes(n)) throw new Error('500 for this address');
          return { tip: { height: 50 }, pending: pending(), entries: [], next: null };
        },
      }) as never;
    const accounts = numbers.map((n) =>
      account({ key: `n${n}:neb`, walletId: `n${n}`, kind: 'neb', chain: 'neb:mainnet', addresses: [encodeNebAddress(new Uint8Array(32).fill(n))] }),
    );
    return { asked, watch: watchOf(accounts), from: servers(() => none(), { neb }) };
  };

  it('an account whose own question always fails holds up no other: the next is read, and told', async () => {
    let pending: unknown[] = [];
    const { watch, from } = nebs([1, 2], [1], () => pending);
    const run = phone(watch, from);
    expect((await run()).reported).toEqual(['n2:neb']);
    pending = [{ txid: 'a'.repeat(64), height: null, time: 0, coinbase: false, received: 250_000_000n, sent: 0n, fee: null }];
    expect((await run()).titles).toEqual(['Received 2.5 NEB']);
  });

  it('two accounts that fail every time do not keep a third from being read: it goes first the next run, and is told', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const aQuarterHourPasses = () => vi.setSystemTime(Date.now() + 15 * 60_000);
    const down: number[] = [];
    let pending: unknown[] = [];
    const { watch, from } = nebs([1, 2, 3], down, () => pending);
    const run = phone(watch, from);
    await run();
    down.push(1, 2);
    pending = [{ txid: 'a'.repeat(64), height: null, time: 0, coinbase: false, received: 250_000_000n, sent: 0n, fee: null }];
    aQuarterHourPasses();
    expect((await run()).reported).toEqual([]);
    aQuarterHourPasses();
    expect((await run()).titles).toEqual(['Received 2.5 NEB']);
  });

  it('three accounts that never finish do not keep a fourth from being read: the next run begins with it', async () => {
    vi.useFakeTimers();
    const s = new Server();
    // Answers the first question, and no other.
    const endless = () => {
      const client = s.client();
      const request = (method: string) => (method === 'blockchain.headers.subscribe' ? client.request(method) : new Promise(() => {}));
      return { ...client, request } as unknown as ElectrumClient;
    };
    const run = phone(watchOf([1, 2, 3, 4].map((n) => wallet(n))), servers((a) => (a.walletId === 'w4' ? s.client() : endless())));
    const through = async () => {
      const going = run();
      await vi.runAllTimersAsync();
      return (await going).reported;
    };
    expect(await through()).toEqual([]);
    expect(await through()).toEqual(['w4:mainnet']);
  });

  it('only accounts with no answer in a row count: one answered begins the count again', async () => {
    const { asked, watch, from } = nebs([1, 2, 3, 4], [1, 3]);
    expect((await phone(watch, from)()).reported).toEqual(['n2:neb', 'n4:neb']);
    expect(asked).toEqual([1, 2, 3, 4]);
  });

  it('a shared wallet there was no need to ask about does not begin the count again', async () => {
    let connects = 0;
    const from = servers(() => none(), {
      node: async () => {
        connects++;
        throw new Error('down');
      },
    });
    const shared = [1, 2, 3, 4].map((n) => account({ key: `w${n}:safe`, walletId: `w${n}`, kind: 'safe', chain: 'base', addresses: [`0x${String(n).repeat(40)}`] }));
    // Safe's service was asked of the second just now: nothing is asked for it.
    const state: CheckState = { 'w1:safe': { at: 1 }, 'w2:safe': { at: 2, asked: Date.now() }, 'w3:safe': { at: 3 }, 'w4:safe': { at: 4 } };
    await runCheck(watchOf(shared), state, async () => {}, { servers: from });
    expect(connects).toBe(2);
  });

  it('an account that fails after its server answered does not stop the others of its chain', async () => {
    const s = new Server();
    s.fails.set(addressToElectrumScripthash(addressOf(1)), 'Electrum error: server busy - request timed out');
    const run = phone(watchOf([wallet(1), wallet(2)]), servers(() => s.client()));
    expect((await run()).reported).toEqual(['w2:mainnet']);
  });

  /** A new payment made of 100 of a stranger's coins, on an account with an
   *  address refused: every one of its inputs is looked at. Runs on fake time. */
  const paidInHundredCoins = async () => {
    vi.useFakeTimers();
    const s = new Server();
    s.refuses.add(addressToElectrumScripthash(SECOND));
    const run = phone(watchOf([account()]), servers(() => s.client()));
    const through = async () => {
      const going = run();
      await vi.runAllTimersAsync();
      return going;
    };
    await through();
    const theirs = Array.from({ length: 100 }, (_, i) => makeTx([{ txid: 'ab'.repeat(32), vout: 0 }], [{ to: PAYER, value: 1n }], 2000 + i));
    for (const tx of theirs) s.all.set(tx.id, tx);
    s.add(makeTx(theirs.map((tx) => ({ txid: tx.id, vout: 0 })), [{ to: MAIN, value: 100n }]));
    return { s, through };
  };

  it('a payment made of 100 coins is told in the run that finds it: its inputs are asked 20 together', async () => {
    const { s, through } = await paidInHundredCoins();
    s.txMs = 1000;
    expect(await through()).toMatchObject({ reported: ['w1:mainnet'], titles: ['Received 0.000001 EVR'] });
    expect(s.txMost).toBe(20);
  });

  it('a transaction with more inputs than the account has time to look at is left for the next run, and the account is reported', async () => {
    const { s, through } = await paidInHundredCoins();
    coin(s, MAIN, 2_00000000n, 0, 1);
    s.txMs = 20_000;
    expect(await through()).toMatchObject({ reported: ['w1:mainnet'], titles: ['Received 2 EVR'] });
    s.txMs = 0;
    expect((await through()).titles).toEqual(['Received 0.000001 EVR']);
  });
});

describe('runCheck: the other chains', () => {
  const EVM = '0x' + 'a'.repeat(40);
  const USDT = '0x' + 'b'.repeat(40);
  const word = (v: bigint) => `0x${v.toString(16).padStart(64, '0')}`;

  function evmNode() {
    const node = { block: 100n, native: 0n, usdt: 0n, down: false, listed: [] as unknown[], moves: [] as unknown[], asked: 0 };
    const source: Servers['evm'] = async () => ({
      chain: { displayName: 'Base', nativeTicker: 'ETH', nativeDecimals: 18, defaultTokens: [{ address: USDT, symbol: 'USDT', decimals: 6 }] },
      rpc: {
        batch: async (calls) => {
          if (node.down) throw new Error('down');
          return calls.map((c) => ({
            ok: true as const,
            result: c.method === 'eth_blockNumber' ? `0x${node.block.toString(16)}` : c.method === 'eth_getBalance' ? `0x${node.native.toString(16)}` : word(node.usdt),
          }));
        },
      },
      indexer: {
        listTransactions: async () => (node.asked++, node.listed as never),
        listTokenTransfers: async () => node.moves as never,
      },
    });
    return { node, source };
  }

  it('EVM: each listed payment once, with its token and amount; the list asked only when a balance moved', async () => {
    const { node, source } = evmNode();
    const watch = watchOf([account({ key: 'e:base', kind: 'evm', chain: 'base', addresses: [EVM] })]);
    const run = phone(watch, servers(() => none(), { evm: source }));
    await run();
    await run();
    expect(node.asked).toBe(0);
    node.block = 110n;
    node.native = 1_000000000000000001n;
    node.usdt = 2_500000n;
    node.listed = [{ hash: '0x1', from: PAYER, to: EVM, value: node.native, blockNumber: 105n, isError: false }];
    node.moves = [
      { hash: '0x2', from: PAYER, to: EVM, value: 2_500000n, blockNumber: 105n, contractAddress: USDT },
      { hash: '0x3', from: PAYER, to: EVM, value: 5n, blockNumber: 105n, contractAddress: '0x' + 'c'.repeat(40) },
    ];
    expect((await run()).titles).toEqual(['Received 1.000000000000000001 ETH', 'Received 2.5 USDT']);
    node.block = 111n;
    expect((await run()).told).toEqual([]);
    // Sent to itself: the balance moves by the fee and nothing was received.
    node.block = 120n;
    node.native -= 5n;
    node.listed = [{ hash: '0x4', from: EVM, to: EVM, value: 1_000000n, blockNumber: 115n, isError: false }];
    expect((await run()).told).toEqual([]);
  });

  it('EVM: a token the person removed stays untold, whatever case its name was kept in', async () => {
    const { node, source } = evmNode();
    const PASS = '0x' + 'c'.repeat(40);
    const extra = { tokens: [{ address: PASS, symbol: 'Pass#Gold', decimals: 6 }], hidden: ['PASS#GOLD'] };
    const watch = watchOf([account({ key: 'e:base', kind: 'evm', chain: 'base', addresses: [EVM], ...extra })]);
    const run = phone(watch, servers(() => none(), { evm: source }));
    await run();
    node.block = 110n;
    node.usdt = 2_500000n;
    node.moves = [USDT, PASS].map((contractAddress, i) => ({ hash: `0x${i + 1}`, from: PAYER, to: EVM, value: 2_500000n, blockNumber: 105n, contractAddress }));
    expect((await run()).titles).toEqual(['Received 2.5 USDT']);
  });

  it('EVM: what the person sent themselves is not money received: a swap either way, with a stranger paying beside it', async () => {
    const { node, source } = evmNode();
    const ROUTER = '0x' + 'd'.repeat(40);
    const watch = watchOf([account({ key: 'e:base', kind: 'evm', chain: 'base', addresses: [EVM] })]);
    const run = phone(watch, servers(() => none(), { evm: source }));
    node.native = 5_000000000000000000n;
    await run();
    // Coin swapped for a token: the token comes back in the transaction the person sent.
    node.block = 110n;
    node.native = 3_999000000000000000n;
    node.usdt = 2_500000n;
    node.listed = [{ hash: '0xA1', from: EVM, to: ROUTER, value: 1_000000000000000000n, blockNumber: 105n, isError: false }];
    node.moves = [{ hash: '0xa1', from: ROUTER, to: EVM, value: 2_500000n, blockNumber: 105n, contractAddress: USDT }];
    for (let i = 0; i < 4; i++) expect((await run()).told).toEqual([]);
    // A stranger pays the same token: told.
    node.block = 120n;
    node.usdt = 3_500000n;
    node.moves = [...node.moves, { hash: '0xa2', from: PAYER, to: EVM, value: 1_000000n, blockNumber: 115n, contractAddress: USDT }];
    expect((await run()).titles).toEqual(['Received 1 USDT']);
    // The token swapped back for coin, which arrives inside the contract: no list names it.
    node.block = 130n;
    node.usdt = 0n;
    node.native += 900000000000000000n;
    node.listed = [...node.listed, { hash: '0xa3', from: EVM, to: ROUTER, value: 0n, blockNumber: 125n, isError: false }];
    node.moves = [...node.moves, { hash: '0xa3', from: EVM, to: ROUTER, value: 3_500000n, blockNumber: 125n, contractAddress: USDT }];
    for (let i = 0; i < 4; i++) expect((await run()).told).toEqual([]);
    // Coin a stranger sends afterwards is told, listed or not.
    node.block = 140n;
    node.native += 7n;
    node.listed = [...node.listed, { hash: '0xa4', from: PAYER, to: EVM, value: 7n, blockNumber: 135n, isError: false }];
    expect((await run()).titles).toEqual(['Received 0.000000000000000007 ETH']);
    node.block = 150n;
    node.native += 9n;
    const later = [await run(), await run(), await run(), await run()].map((r) => r.titles);
    expect(later).toEqual([[], [], ['Received 0.000000000000000009 ETH'], []]);
  });

  const tAddress = scriptToZcashAddress(hexToBytes('76a914' + '11'.repeat(20) + '88ac'))!;

  it('Zcash: tells a mined payment once', async () => {
    const script = concatBytes(hexToBytes('76a914' + '11'.repeat(20) + '88ac'));
    const value = 3_00000000n;
    // A version 4 transaction: one foreign input, one output to the watch address.
    const raw =
      '0400008085202f89' + '01' + '22'.repeat(32) + '00000000' + '00' + 'ffffffff' + '01' + hex(le(value, 8)) + '19' + bytesToHex(script) +
      '00000000' + '00000000' + '0000000000000000' + '000000';
    let mined: { hex: string; height: number }[] = [];
    let height = 3_000_000;
    const zcash = () =>
      ({
        info: async () => ({ height }),
        txs: async (_a: string, start: number, end: number) => ({
          txs: mined.filter((t) => t.height >= start && t.height <= end),
          truncated: false,
          resumeFrom: null,
        }),
      }) as never;
    const watch = watchOf([account({ key: 'z:zec', kind: 'zcash', chain: 'zec:mainnet', addresses: [tAddress] })]);
    const run = phone(watch, servers(() => none(), { zcash }));
    await run();
    mined = [{ hex: raw, height: 3_000_003 }];
    height = 3_000_004;
    expect((await run()).titles).toEqual(['Received 3 ZEC']);
    height = 3_000_005;
    expect((await run()).told).toEqual([]);
  });

  it("Zcash: the own change of a send is not money received", async () => {
    const key = privateKeyToDerived(new Uint8Array(32).fill(3), EVRMORE_MAINNET);
    const keyHash = addressToScript(key.address).slice(3, 23);
    const script = concatBytes(hexToBytes('76a914'), keyHash, hexToBytes('88ac'));
    const mineT = scriptToZcashAddress(script)!;
    const scriptSig = concatBytes(Uint8Array.of(1, 0x30, key.publicKey.length), key.publicKey);
    const sapling = '00000000' + '00000000' + '0000000000000000' + '000000';
    const v4 = (prev: string, sig: Uint8Array, value: bigint) =>
      '0400008085202f89' + '01' + prev + '00000000' + hex([sig.length]) + bytesToHex(sig) + 'ffffffff' + '01' + hex(le(value, 8)) + '19' + bytesToHex(script) + sapling;
    const funding = v4('22'.repeat(32), new Uint8Array(), 5_00000000n);
    const fundingId = parseZcashTx(hexToBytes(funding));
    const send = v4(bytesToHex(hexToBytes(fundingId.txid).reverse()), scriptSig, 4_00000000n);
    let mined: { hex: string; height: number }[] = [];
    let height = 3_000_000;
    const zcash = () =>
      ({
        info: async () => ({ height }),
        txs: async (_a: string, start: number, end: number) => ({ txs: mined.filter((t) => t.height >= start && t.height <= end), truncated: false, resumeFrom: null }),
        tx: async (id: string) => (id === fundingId.txid ? { hex: funding, height: 2_000_000 } : null),
      }) as never;
    const watch = watchOf([account({ key: 'z:zec', kind: 'zcash', chain: 'zec:mainnet', addresses: [mineT] })]);
    const run = phone(watch, servers(() => none(), { zcash }));
    await run();
    mined = [{ hex: send, height: 3_000_003 }];
    height = 3_000_004;
    const { told, reported } = await run();
    expect(reported).toEqual(['z:zec']);
    expect(told).toEqual([]);
  });

  it('NEB: tells what came in and not the own send', async () => {
    const address = encodeNebAddress(new Uint8Array(32).fill(5));
    const entry = (n: string, received: bigint, sent: bigint) => ({ txid: n.repeat(64), height: null, time: 0, coinbase: false, received, sent, fee: null });
    let pending: unknown[] = [];
    const neb = () => ({ history: async () => ({ tip: { height: 50 }, pending, entries: [], next: null }) }) as never;
    const watch = watchOf([account({ key: 'n:neb', kind: 'neb', chain: 'neb:mainnet', addresses: [address] })]);
    const run = phone(watch, servers(() => none(), { neb }));
    await run();
    // 'c' is a row the indexer has not finished: what it spent is not known yet.
    pending = [entry('a', 250_000_000n, 0n), entry('b', 100n, 500n), { ...entry('c', 900n, 0n), complete: false }];
    expect((await run()).titles).toEqual(['Received 2.5 NEB']);
  });

  it('Bittensor: tells the rise', async () => {
    let free = 5_000000000n;
    let number = 10;
    const address = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
    const watch = watchOf([account({ key: 't:tao', kind: 'tao', chain: 'tao:mainnet', addresses: [address] })]);
    const run = phone(watch, servers(() => none(), { tao: fakeTao(() => ({ head: number, free })) }));
    await run();
    free = 6_500000000n;
    number = 20;
    expect((await run()).titles).toEqual(['Received 1.5 TAO']);
  });

  it('Bittensor: a balance the open app showed is not told, and handed to later runs again it brings no told rise back', async () => {
    let free = 5_000000000n;
    let number = 10;
    const address = '5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY';
    const watch = watchOf([account({ key: 't:tao', kind: 'tao', chain: 'tao:mainnet', addresses: [address] })]);
    const shown: Record<string, string> = {};
    const run = phone(watch, servers(() => none(), { tao: fakeTao(() => ({ head: number, free })) }), shown);
    await run();
    [free, number] = [6_500000000n, 20];
    shown['t:tao'] = JSON.stringify({ block: 20, balances: [{ asset: '', base: '6500000000' }] });
    expect((await run()).told).toEqual([]);
    // Money the app did not show: told once, by its own amount.
    [free, number] = [7_000000000n, 30];
    expect((await run()).titles).toEqual(['Received 0.5 TAO']);
    number = 40;
    expect((await run()).told).toEqual([]);
    [free, number] = [7_250000000n, 50];
    expect((await run()).titles).toEqual(['Received 0.25 TAO']);
  });
});

/** The three calls readTaoAccount makes. */
function fakeTao(now: () => { head: number; free: bigint }): Servers['tao'] {
  return () =>
    ({
      call: async (method: string) => {
        const { head, free } = now();
        if (method === 'chain_getFinalizedHead') return '0x' + '01'.repeat(32);
        if (method === 'chain_getHeader') return { number: `0x${head.toString(16)}` };
        // System.Account: four u32 counters, three u64 amounts, one u128 of flags.
        return `0x${'00000000'.repeat(4)}${hex(le(free, 8))}${hex(le(0n, 8))}${hex(le(0n, 8))}${hex(le(0n, 16))}`;
      },
    }) as never;
}

describe('runCheck: another member signed a shared wallet payment', () => {
  const A = fakeKeys('alerts alice', 2);
  const B = fakeKeys('alerts bob');
  const C = fakeKeys('alerts carol');
  const X = fakeKeys('alerts stranger');
  const [PAY, MORE] = ['11'.repeat(32), '22'.repeat(32)];
  const KEY = 'w1:mainnet:group';
  const SIGNED = 'A member signed a payment';

  beforeEach(() => fakeRelays.reset());

  /** The account as the open app would write it for wallet w1, written by hand. */
  const shared = (more: Partial<NonNullable<WatchAccount['group']>> = {}, extra: Partial<WatchAccount> = {}): WatchAccount => ({
    key: KEY,
    walletId: 'w1',
    walletName: 'Savings',
    kind: 'group',
    chain: 'mainnet',
    addresses: [],
    group: { myKeys: [A[0].hex], members: [B[0].hex, C[0].hex], ...more },
    ...extra,
  });
  const look = (account = shared()) => phone(watchOf([account]), servers(none, { notes: readNotes }));

  const post = (letters: readonly Draft[], from: FakeKey, at?: number) => publish(letters.map((l) => sealNote({ ...l, at }, from.privateKey)));
  /** `signer`'s phone signs `payment`: a note of it to every member, as the app writes it. */
  const signs = (signer: FakeKey, payment = PAY, members: readonly FakeKey[] = [A[0], B[0], C[0]], at?: number) =>
    post(
      signatureLetters(
        { id: payment, participantPubkeys: members.map((m) => m.hex), signatures: [{ [signer.hex]: 'signed' }] } as unknown as ProposalToPublish,
        signer.hex,
      ),
      signer,
      at,
    );
  /** A note of another kind that says something of `payment`, to me. */
  const other = (kind: Kind, from: FakeKey, payment = PAY) => post([{ kind, to: A[0].hex, name: payment, content: '{}' }], from);

  it('rule 1: a signature from another member, written to a key of this wallet, is told', async () => {
    const run = look();
    await run();
    await signs(B[0]);
    expect((await run()).titles).toEqual([SIGNED]);
  });

  it.each([
    ["a stranger's signature", () => signs(X[0], PAY, [A[0], B[0], C[0], X[0]])],
    ['a payment a member wrote', () => other(KIND.SHARED_PAYMENT, B[0])],
    ['a shared wallet a member wrote', () => other(KIND.SHARED_WALLET, B[0])],
    ["a member's no", () => other(KIND.SHARED_NO, B[0])],
    ["this wallet's own signature", () => signs(A[0])],
    ['a signature written to no key of this wallet', () => signs(B[0], PAY, [B[0], C[0]])],
  ])('rule 1: %s tells nothing', async (_name, write) => {
    const run = look();
    await run();
    await write();
    const { told, reported } = await run();
    expect(told).toEqual([]);
    expect(reported).toEqual([KEY]);
  });

  it('rule 2: the first look records what is there and tells nothing', async () => {
    await signs(B[0]);
    const run = look();
    const first = await run();
    expect(first.told).toEqual([]);
    expect(first.reported).toEqual([KEY]);
    expect((await run()).told).toEqual([]);
  });

  it("rule 2: a writer's signature written again tells nothing, its signature on another payment tells", async () => {
    const run = look();
    await run();
    const at = Math.floor(Date.now() / 1000) - 100;
    await signs(B[0], PAY, undefined, at);
    expect((await run()).titles).toEqual([SIGNED]);
    // Written anew: another note, under the same `d`.
    await signs(B[0], PAY, undefined, at + 50);
    expect((await run()).told).toEqual([]);
    await signs(B[0], MORE);
    expect((await run()).titles).toEqual([SIGNED]);
  });

  it("rule 2: a `d` is its writer's own: another writer's note under the same one tells", async () => {
    // The app's letters never share a `d`, being made with each writer's own key, but a note may carry any.
    const held: Note[] = [];
    const note = (writer: FakeKey) =>
      ({ kind: KIND.SHARED_SIGNATURE, pubkey: nameOnRelays(writer.hex), created_at: 1, tags: [['d', 'x']] }) as unknown as Note;
    const run = phone(watchOf([shared()]), servers(none, { notes: async () => ({ notes: held, whole: true }) }));
    held.push(note(B[0]));
    await run();
    held.push(note(C[0]));
    expect((await run()).titles).toEqual([SIGNED]);
  });

  it('rule 2b: one signing read as two notes, one to each of two keys of this wallet, is told once, and both are marked seen', async () => {
    const run = look(shared({ myKeys: [A[0].hex, A[1].hex] }));
    await run();
    await signs(B[0], PAY, [A[0], A[1], B[0]]);
    const first = await run();
    expect(first.titles).toEqual([SIGNED]);
    expect((first.kept[KEY] as { seen: string[] }).seen).toHaveLength(2);
    expect((await run()).told).toEqual([]);
  });

  it('rule 2b: one writer is told once a look however many payments it signed, and another writer is told too', async () => {
    const run = look();
    await run();
    await signs(B[0], PAY);
    await signs(B[0], MORE);
    await signs(C[0], PAY);
    const { told } = await run();
    expect(told.map((a) => a.title)).toEqual([SIGNED, SIGNED]);
    expect(new Set(told.map((a) => a.id)).size).toBe(2);
    expect((await run()).told).toEqual([]);
  });

  it('rule 3: the words say that another member signed, name the wallet, and a tap opens it', async () => {
    // Its name goes through the wallet's sanitiser, as everywhere.
    const run = look(shared({}, { walletName: 'Sav\u202eings\u0007' }));
    await run();
    await signs(B[0]);
    const { told } = await run();
    expect(told).toEqual([
      { id: expect.stringMatching(/^w1:mainnet:group\|[0-9a-f]{64}$/), walletId: 'w1', title: SIGNED, text: 'Open Shared wallets in Savings to see if it needs you.', to: 'groups' },
    ]);
    // Nothing that was read says the person's signature is wanted.
    expect(`${told[0].title} ${told[0].text}`).not.toMatch(/waiting for you|owner/i);
  });

  it.each([
    ['gives no answer', () => void (fakeRelays.down = true), () => void (fakeRelays.down = false)],
    ['never answers', () => void (fakeRelays.hold = new Promise(() => {})), () => void (fakeRelays.hold = Promise.resolve())],
  ])('rule 4: where no relay %s, nothing is told or marked seen and the money is still checked', async (_name, fail, mend) => {
    const s = new Server();
    const run = phone(watchOf([shared(), account()]), servers(() => s.client(), { notes: readNotes }));
    const before = (await run()).kept[KEY];
    await signs(B[0]);
    coin(s, MAIN, 2_00000000n);
    fail();
    const failed = await run({ accountMs: 300 });
    expect(failed.titles).toEqual(['Received 2 EVR']);
    expect(failed.reported).toEqual(['w1:mainnet']);
    expect(failed.kept[KEY]).toEqual({ ...before, tried: expect.any(Number) });
    mend();
    expect((await run()).titles).toEqual([SIGNED]);
  });
});

describe('runCheck: a payment channel that pays you was updated', () => {
  const A = fakeKeys('alerts alice');
  const B = fakeKeys('alerts bob');
  const C = fakeKeys('alerts carol');
  const X = fakeKeys('alerts stranger');
  const [ONE, TWO] = ['channel one', 'channel two'];
  const KEY = 'w1:mainnet:channel';
  const UPDATED = 'Payment channel updated';
  const NOW = Math.floor(Date.now() / 1000) - 1000;

  beforeEach(() => fakeRelays.reset());

  /** The account as the open app would write it for wallet w1, written by hand. */
  const paid = (more: Partial<NonNullable<WatchAccount['channel']>> = {}, extra: Partial<WatchAccount> = {}): WatchAccount => ({
    key: KEY,
    walletId: 'w1',
    walletName: 'Savings',
    kind: 'channel',
    chain: 'mainnet',
    addresses: [],
    channel: { myKey: A[0].hex, payers: [B[0].hex, C[0].hex], ...more },
    ...extra,
  });
  const look = (account = paid()) => phone(watchOf([account]), servers(none, { notes: readNotes }));

  /** `payer`'s phone writes what it says of a channel, as the app does: under the channel's address, to the one paid. */
  const pays = (payer: FakeKey, channel = ONE, at = NOW, to: FakeKey = A[0], kind: Kind = KIND.CHANNEL_PAYMENT) =>
    publish([sealNote({ kind, to: to.hex, name: channel, content: '{}', at }, payer.privateKey)]);

  it('rule 1: a note of a payer of this wallet, written to its key, is told', async () => {
    const run = look();
    await run();
    await pays(B[0]);
    expect((await run()).titles).toEqual([UPDATED]);
  });

  it.each([
    ["a stranger's note", () => pays(X[0])],
    ["this wallet's own note", () => pays(A[0])],
    ["a payer's note to another key", () => pays(B[0], ONE, NOW, C[0])],
    ["a payer's note of another kind", () => pays(B[0], ONE, NOW, A[0], KIND.SHARED_SIGNATURE)],
  ])('rule 1: %s tells nothing', async (_name, write) => {
    const run = look();
    await run();
    await write();
    const { told, reported } = await run();
    expect(told).toEqual([]);
    expect(reported).toEqual([KEY]);
  });

  it('rule 1: so is one that says that no more can be paid', async () => {
    const run = look();
    await run();
    await publish([sealNote({ kind: KIND.CHANNEL_PAYMENT, to: A[0].hex, name: ONE, content: JSON.stringify({ noMore: true }), at: NOW }, B[0].privateKey)]);
    expect((await run()).titles).toEqual([UPDATED]);
  });

  it('rule 2: the first look records what is there and tells nothing', async () => {
    await pays(B[0]);
    const run = look();
    const first = await run();
    expect(first.told).toEqual([]);
    expect(first.reported).toEqual([KEY]);
    expect((await run()).told).toEqual([]);
  });

  it('rule 2: a later note under the same name is told once, the same note again is not', async () => {
    const run = look();
    await run();
    await pays(B[0], ONE, NOW);
    expect((await run()).titles).toEqual([UPDATED]);
    expect((await run()).told).toEqual([]);
    await pays(B[0], ONE, NOW + 50);
    expect((await run()).titles).toEqual([UPDATED]);
    expect((await run()).told).toEqual([]);
  });

  it('rule 2: an earlier note, which a relay that is behind still gives, tells nothing', async () => {
    const held: Note[] = [];
    const note = (at: number) => sealNote({ kind: KIND.CHANNEL_PAYMENT, to: A[0].hex, name: ONE, content: '{}', at }, B[0].privateKey);
    const run = phone(watchOf([paid()]), servers(none, { notes: async () => ({ notes: held, whole: true }) }));
    await run();
    held.splice(0, 1, note(NOW + 50));
    expect((await run()).titles).toEqual([UPDATED]);
    // The relay with the newer one is gone: the one behind answers alone, with what was never read here.
    held.splice(0, 1, note(NOW));
    expect((await run()).told).toEqual([]);
    // One later than that, and still earlier than the latest seen: the latest is what counts, not the last read.
    held.splice(0, 1, note(NOW + 25));
    expect((await run()).told).toEqual([]);
  });

  it('rule 2: a later note of one channel is told beside another of the same payer with nothing new', async () => {
    const run = look();
    await run();
    await pays(B[0], ONE, NOW);
    await pays(B[0], TWO, NOW);
    await run();
    // The relays give the newest first, so the channel with nothing new is read after it.
    await pays(B[0], ONE, NOW + 50);
    expect((await run()).titles).toEqual([UPDATED]);
  });

  it('rule 2: what is kept of each note differs within its first 20 characters, by channel and by time', async () => {
    const run = look();
    await run();
    await pays(B[0], ONE, NOW);
    await run();
    await pays(B[0], ONE, NOW + 1);
    await pays(B[0], TWO, NOW + 1);
    const { kept } = await run();
    const seen = (kept[KEY] as { seen: string[] }).seen;
    expect(seen).toHaveLength(3);
    expect(new Set(seen.map((s) => s.slice(0, 20))).size).toBe(3);
    expect(seen.every((s) => s.length <= 20)).toBe(true);
  });

  it('rule 3: one look tells one notice for each writer, and marks the others seen', async () => {
    const run = look();
    await run();
    await pays(B[0], ONE);
    await pays(B[0], TWO);
    await pays(C[0], ONE);
    const { told, kept } = await run();
    expect(told.map((a) => a.title)).toEqual([UPDATED, UPDATED]);
    expect(new Set(told.map((a) => a.id)).size).toBe(2);
    expect((kept[KEY] as { seen: string[] }).seen).toHaveLength(3);
    expect((await run()).told).toEqual([]);
  });

  it.each([
    ['gives no answer', () => void (fakeRelays.down = true), () => void (fakeRelays.down = false)],
    ['never answers', () => void (fakeRelays.hold = new Promise(() => {})), () => void (fakeRelays.hold = Promise.resolve())],
  ])('rule 4: where no relay %s, nothing is told or marked seen and the money is still checked', async (_name, fail, mend) => {
    const s = new Server();
    const run = phone(watchOf([paid(), account()]), servers(() => s.client(), { notes: readNotes }));
    const before = (await run()).kept[KEY];
    await pays(B[0]);
    coin(s, MAIN, 2_00000000n);
    fail();
    const failed = await run({ accountMs: 300 });
    expect(failed.titles).toEqual(['Received 2 EVR']);
    expect(failed.reported).toEqual(['w1:mainnet']);
    expect(failed.kept[KEY]).toEqual({ ...before, tried: expect.any(Number) });
    mend();
    expect((await run()).titles).toEqual([UPDATED]);
  });

  it('rule 7: a later update of a channel takes the place of its notice, and each channel of each payer has its own', async () => {
    const run = look();
    await run();
    // One write and one look at a time: each is told.
    const told = async (payer: FakeKey, channel: string, at: number) => {
      await pays(payer, channel, at);
      const { titles, told: alerts } = await run();
      expect(titles).toEqual([UPDATED]);
      return alerts[0].id;
    };
    const first = await told(B[0], ONE, NOW);
    expect(await told(B[0], ONE, NOW + 50)).toBe(first);
    const other = await told(B[0], TWO, NOW + 60);
    const another = await told(C[0], ONE, NOW + 70);
    expect(new Set([first, other, another]).size).toBe(3);
  });

  it('rule 7: the words say the channel was updated, name the wallet and no amount, and a tap opens it', async () => {
    // Its name goes through the wallet's sanitiser, as everywhere.
    const run = look(paid({}, { walletName: 'Sav\u202eings\u0007' }));
    await run();
    await pays(B[0]);
    const { told } = await run();
    expect(told).toEqual([
      { id: expect.stringMatching(/^w1:mainnet:channel\|[0-9a-f]{10}$/), walletId: 'w1', title: UPDATED, text: 'Open Savings to see it.', to: 'channels' },
    ]);
    expect(`${told[0].title} ${told[0].text}`).not.toMatch(/receiv|EVR|\bpaid\b|\d/i);
  });
});

describe('runCheck: a payment channel that pays you, with money to claim before its lock ends', () => {
  const [A, B] = [fakeKeys('alerts claim alice')[0], fakeKeys('alerts claim bob')[0]];
  /** The phone's time when a test begins, and the chain's: its tip is then block 1000. */
  const START = 1_800_000_000;
  const DAY = 86_400;
  const [HOUR, MINUTE] = [3600, 60];
  const scriptOf = (timeout: number) => bytesToHex(channelScript({ senderPubkey: B.publicKey, receiverPubkey: A.publicKey, timeout }));
  const addressFor = (script: string) => p2shAddress(hexToBytes(script), EVRMORE_MAINNET);
  const lockOf = (days: number) => (timeoutLength(timeoutOfDays(days)) as { seconds: number }).seconds;

  beforeEach(() => {
    fakeRelays.reset();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START * 1000);
  });
  afterEach(() => vi.useRealTimers());

  /** A channel of 30 days (or a lock of so many blocks) with a coin in block 900, the server and the phone. */
  function channel({ timeout = timeoutOfDays(30), height = 900, claim = {} as Partial<WatchClaim>, name = 'Savings', s = new Server(), before = undefined as object | undefined } = {}) {
    const script = scriptOf(timeout);
    const address = addressFor(script);
    const lock = p2shOutputScript(hexToBytes(script));
    s.listsCoins = true;
    const fund = (at: number, value = 5_00000000n, salt = 0) => s.add(makeTx([{ txid: 'ab'.repeat(32), vout: salt }], [{ lock, value }], salt), at);
    const coin = fund(height);
    const account: WatchAccount = {
      key: `w1:mainnet:claim:${address}`,
      walletId: 'w1',
      walletName: name,
      kind: 'claim',
      chain: 'mainnet',
      addresses: [address],
      claim: { myKey: A.hex, payer: B.hex, script, spends: [], ...claim },
    };
    let asked: string[] = [];
    s.onAsk = (method) => asked.push(method);
    const run = phone(watchOf([account]), servers(() => s.client(), { notes: readNotes }), {}, before ? { [account.key]: JSON.stringify(before) } : {});
    const look = async () => {
      asked = [];
      const result = await run();
      return { ...result, asked };
    };
    /** The chain's clock (its tip's median time, to the minute before) and the phone's both come to `time`, seconds. */
    const at = (time: number) => {
      s.tip = Math.floor((time - s.genesis) / 60) + 5;
      vi.setSystemTime(time * 1000);
    };
    /** From when the list calls for a claim of a coin mined in `mined`: the lock counts from the median time of the block before it. */
    const soon = (mined = height, days = 30) => claimSoonFrom({ seconds: lockOf(days) }, s.timeOf(mined - 1 - 5) + lockOf(days));
    /** 3 days before the payer can take that coin back: from then its lock's last stretch runs. */
    const last = (mined = height, days = 30) => s.timeOf(mined - 1 - 5) + lockOf(days) - 3 * DAY;
    const pays = (at: number) => publish([sealNote({ kind: KIND.CHANNEL_PAYMENT, to: A.hex, name: address, content: '{}', at }, B.privateKey)]);
    return { s, lock, coin, fund, account, look, at, soon, last, pays, spends: [`${coin.id}:0`] };
  }
  const CHECK = 'Check a payment channel';
  const LAST = 'Last chance: check a channel';

  it('rule 1: told from when the list calls for a claim, by the chain clock, and not before', async () => {
    const c = channel();
    c.account.claim!.spends = c.spends;
    const F = c.soon();
    c.at(F - 2 * MINUTE);
    const before = await c.look();
    expect(before.told).toEqual([]);
    expect(before.reported).toEqual([c.account.key]);
    c.at(F + MINUTE);
    expect((await c.look()).titles).toEqual([CHECK]);
  });

  it('rule 1: a lock in blocks is counted in blocks, and until then only the tip is asked for once it was read', async () => {
    const c = channel({ timeout: 40_000 });
    c.account.claim!.spends = c.spends;
    const due = claimSoonFrom({ blocks: 40_000 }, 900 + 40_000 - 1);
    c.s.tip = due - 1;
    expect((await c.look()).told).toEqual([]);
    const quiet = await c.look();
    expect(quiet.reported).toEqual([]);
    expect(quiet.asked).not.toContain('blockchain.scripthash.listunspent');
    expect(quiet.asked).not.toContain('blockchain.transaction.get');
    c.s.tip = due;
    expect((await c.look()).titles).toEqual([CHECK]);
  });

  it('rule 3: one notice a channel, not one a run, and again when its payer writes of more after it', async () => {
    const c = channel();
    c.account.claim!.spends = c.spends;
    c.at(c.soon() + HOUR);
    expect((await c.look()).titles).toEqual([CHECK]);
    expect((await c.look()).told).toEqual([]);
    c.at(c.soon() + 2 * HOUR);
    await c.pays(c.soon() + 2 * HOUR);
    expect((await c.look()).titles).toEqual([CHECK]);
    expect((await c.look()).told).toEqual([]);
  });

  it("rule 3: one notice a channel where its payer's clock runs fast, too", async () => {
    const c = channel();
    c.at(c.soon() + HOUR);
    // Ten minutes ahead: a relay refuses a note much further ahead than that.
    await c.pays(c.soon() + HOUR + 10 * MINUTE);
    expect((await c.look()).titles).toEqual([CHECK]);
    expect((await c.look()).told).toEqual([]);
  });

  it('rule 3: told by the note alone, then the app takes that payment in: no more money, so no second notice', async () => {
    const c = channel();
    await c.pays(c.s.timeOf(950));
    c.at(c.soon() + HOUR);
    expect((await c.look()).titles).toEqual([CHECK]);
    c.account.claim!.spends = c.spends;
    expect((await c.look()).told).toEqual([]);
  });

  it('rule 3: told by the record while no relay answers: a note from before is no news when one does, a later one is', async () => {
    const c = channel();
    c.account.claim!.spends = c.spends;
    c.at(c.soon() + HOUR);
    fakeRelays.down = true;
    expect((await c.look()).titles).toEqual([CHECK]);
    fakeRelays.down = false;
    await c.pays(c.s.timeOf(950));
    expect((await c.look()).told).toEqual([]);
    await c.pays(c.soon() + HOUR + MINUTE);
    expect((await c.look()).titles).toEqual([CHECK]);
  });

  /** A channel of 30 days with a payment kept, told once of its claim. */
  async function toldOnce() {
    const c = channel();
    c.account.claim!.spends = c.spends;
    c.at(c.soon() + HOUR);
    expect((await c.look()).titles).toEqual([CHECK]);
    return c;
  }

  it('last stretch: one more notice once it is reached with money unclaimed, not before, in words of its own, and one that sounds', async () => {
    const c = await toldOnce();
    c.at(c.last() - 2 * MINUTE);
    expect((await c.look()).told).toEqual([]);
    c.at(c.last() + MINUTE);
    // Under the first one's id it would take that one's place without a sound, where it is still there.
    expect((await c.look()).told).toEqual([
      {
        id: `${c.account.key}|last`,
        walletId: 'w1',
        title: LAST,
        text: 'Its lock ends within days, or has ended. Open Savings and claim anything paid to you, before the payer takes it back.',
        to: 'channels',
      },
    ]);
  });

  it('last stretch: never a third, but again when the payer has written since', async () => {
    const c = await toldOnce();
    c.at(c.last() + MINUTE);
    expect((await c.look()).titles).toEqual([LAST]);
    for (const later of [HOUR, DAY, 5 * DAY]) {
      c.at(c.last() + later);
      expect((await c.look()).told).toEqual([]);
    }
    await c.pays(c.last() + 5 * DAY);
    expect((await c.look()).titles).toEqual([LAST]);
    expect((await c.look()).told).toEqual([]);
  });

  it('last stretch: its notice still comes after the payer wrote between the first and it', async () => {
    const c = await toldOnce();
    c.at(c.soon() + DAY);
    await c.pays(c.soon() + DAY);
    expect((await c.look()).titles).toEqual([CHECK]);
    c.at(c.last() + MINUTE);
    expect((await c.look()).titles).toEqual([LAST]);
    expect((await c.look()).told).toEqual([]);
  });

  it('last stretch: a channel first looked at inside it is told once', async () => {
    const c = channel();
    c.account.claim!.spends = c.spends;
    await c.pays(c.s.timeOf(950));
    c.at(c.last() + HOUR);
    expect((await c.look()).titles).toEqual([LAST]);
    expect((await c.look()).told).toEqual([]);
  });

  it('last stretch: claimed after the first notice, there is no second', async () => {
    const c = await toldOnce();
    // What is left stays on the channel, in a block of its own.
    c.s.add(makeTx([{ txid: c.coin.id, vout: 0 }], [{ lock: c.lock, value: 1_00000000n }], 7), 1100);
    c.at(c.last(1100) + HOUR);
    expect((await c.look()).told).toEqual([]);
  });

  it('last stretch: of a lock in blocks, the last 3 x 1440 of them', async () => {
    const c = channel({ timeout: 40_000 });
    c.account.claim!.spends = c.spends;
    const takeBack = 900 + 40_000 - 1;
    c.s.tip = claimSoonFrom({ blocks: 40_000 }, takeBack);
    expect((await c.look()).titles).toEqual([CHECK]);
    c.s.tip = takeBack - 3 * 1440 - 1;
    expect((await c.look()).told).toEqual([]);
    c.s.tip = takeBack - 3 * 1440;
    expect((await c.look()).titles).toEqual([LAST]);
  });

  it.each([
    ['is the last stretch: one notice', 4 * 4320, 0],
    ['is one block more: two', 4 * 4320 + 4, 1],
  ])('last stretch: a lock whose quarter %s', async (_name, blocks, more) => {
    const c = channel({ timeout: blocks });
    c.account.claim!.spends = c.spends;
    const due = claimSoonFrom({ blocks }, 900 + blocks - 1);
    c.s.tip = due;
    expect((await c.look()).titles).toEqual([CHECK]);
    c.s.tip = due + 1;
    expect((await c.look()).told).toHaveLength(more);
    c.s.tip = 900 + blocks + 100;
    expect((await c.look()).told).toEqual([]);
  });

  /** As the app before this one kept a channel it had told of. */
  const toldBefore = { kind: 'claim', from: START, told: START - DAY };

  it('last stretch: a channel told once by the app before is told once more in it, not twice', async () => {
    const c = channel({ before: toldBefore });
    c.account.claim!.spends = c.spends;
    c.at(c.last() - HOUR);
    expect((await c.look()).told).toEqual([]);
    c.at(c.last() + HOUR);
    expect((await c.look()).titles).toEqual([LAST]);
    expect((await c.look()).told).toEqual([]);
  });

  it('last stretch: a short lock told once by the app before was told in it, and is not told again', async () => {
    const c = channel({ timeout: 4 * 4320, before: toldBefore });
    c.account.claim!.spends = c.spends;
    c.s.tip = 900 + 4 * 4320 - 100;
    const { told, reported } = await c.look();
    expect(told).toEqual([]);
    expect(reported).toEqual([c.account.key]);
  });

  it.each([
    ['in time', timeoutOfDays(1)],
    ['in blocks', 1440],
  ])('a lock %s of 3 days or less, its coin in no block yet: due by now, and still nothing to claim', async (_name, timeout) => {
    const c = channel({ timeout, height: 0 });
    c.account.claim!.spends = c.spends;
    await c.pays(START);
    const { told, reported } = await c.look();
    expect(told).toEqual([]);
    expect(reported).toEqual([c.account.key]);
  });

  it('with no payment kept and none written of, there is nothing to tell', async () => {
    const c = channel();
    c.at(c.soon() + HOUR);
    const { told, reported } = await c.look();
    expect(told).toEqual([]);
    expect(reported).toEqual([c.account.key]);
  });

  it('a coin in no block yet is not due, whatever is written', async () => {
    const c = channel({ height: 0 });
    c.account.claim!.spends = c.spends;
    await c.pays(START);
    c.at(START + 29 * DAY);
    expect((await c.look()).told).toEqual([]);
  });

  it('claimed already: the coins of the payment are gone and nothing was written since what is left came', async () => {
    const c = channel();
    c.account.claim!.spends = c.spends;
    await c.pays(c.s.timeOf(950));
    // The claim: what is left stays on the channel, in a block of its own.
    c.s.add(makeTx([{ txid: c.coin.id, vout: 0 }], [{ lock: c.lock, value: 1_00000000n }], 7), 1100);
    c.at(c.soon(1100) + HOUR);
    expect((await c.look()).told).toEqual([]);
    // Paid again, out of what is left.
    await c.pays(c.soon(1100));
    expect((await c.look()).titles).toEqual([CHECK]);
  });

  it('every coin the kept payment spends must still be there: with one of them gone it cannot be claimed as it is', async () => {
    const c = channel();
    c.account.claim!.spends = [...c.spends, `${'cd'.repeat(32)}:0`];
    c.at(c.soon() + HOUR);
    expect((await c.look()).told).toEqual([]);
  });

  it('the oldest coin counts, for the end of the lock and for what was written since', async () => {
    const c = channel({ height: 500 });
    c.fund(900, 2_00000000n, 1);
    // Written after the first coin came and long before the second.
    await c.pays(c.s.timeOf(600));
    c.at(c.soon(500) + HOUR);
    expect((await c.look()).titles).toEqual([CHECK]);
  });

  it("a stranger's many coins on the channel, each its own transaction: still warned, and none of them is fetched", async () => {
    const c = channel();
    c.account.claim!.spends = c.spends;
    for (let salt = 1; salt <= 200; salt++) c.fund(salt % 2 ? 950 : 0, 1000n, salt);
    c.at(c.soon() + HOUR);
    const { titles, asked } = await c.look();
    expect(titles).toEqual([CHECK]);
    expect(asked).not.toContain('blockchain.transaction.get');
  });

  // The median time of the block before the coin of block 900 is that of block 894.
  it.each([
    ['less than an hour', -HOUR + 1, 1],
    ['more than an hour', -HOUR - 1, 0],
  ])("a payer's clock that is slow: a note %s older than the block before the coin", async (_name, off, notices) => {
    const c = channel();
    await c.pays(c.s.timeOf(894) + off);
    c.at(c.soon() + HOUR);
    expect((await c.look()).told).toHaveLength(notices);
  });

  it('paid before the funding was in a block: still warned', async () => {
    const c = channel();
    await c.pays(c.s.timeOf(900) - 30 * MINUTE);
    c.at(c.soon() + HOUR);
    expect((await c.look()).titles).toEqual([CHECK]);
  });

  it('far from the end nothing at all is asked of it, and never for more than a day', async () => {
    const c = channel();
    c.at(c.soon() - 10 * DAY);
    const first = await c.look();
    expect(first.reported).toEqual([c.account.key]);
    for (const later of [HOUR, DAY - MINUTE]) {
      c.at(c.soon() - 10 * DAY + later);
      const quiet = await c.look();
      expect(quiet.asked).toEqual([]);
      expect(quiet.reported).toEqual([]);
    }
    c.at(c.soon() - 9 * DAY);
    expect((await c.look()).reported).toEqual([c.account.key]);
  });

  it('a channel left unread, far from its end, holds no other channel of the chain up', async () => {
    const s = new Server();
    const far = channel({ s, timeout: timeoutOfDays(60) });
    const near = channel({ s });
    near.account.claim!.spends = near.spends;
    const run = phone(watchOf([far.account, near.account]), servers(() => s.client(), { notes: readNotes }));
    near.at(near.soon() - HOUR);
    expect((await run()).reported).toEqual([far.account.key, near.account.key]);
    near.at(near.soon() + HOUR);
    const { titles, reported } = await run();
    expect(reported).toEqual([near.account.key]);
    expect(titles).toEqual([CHECK]);
  });

  it('a phone clock set back does not keep it quiet', async () => {
    const c = channel();
    await c.look();
    vi.setSystemTime((START - 2 * DAY) * 1000);
    expect((await c.look()).reported).toEqual([c.account.key]);
  });

  it('a channel there was no need to ask about does not begin the count of those with no answer again', async () => {
    const c = channel();
    let connects = 0;
    const never = { connect: () => (connects++, new Promise(() => {})), close: () => {} } as unknown as ElectrumClient;
    const four = [1, 2, 3, 4].map((n) => ({ ...c.account, key: `w${n}:mainnet:claim` }));
    // The second was read a moment ago and its claim is far off: nothing is asked for it.
    const ago = (ms: number) => ({ at: START * 1000 - ms });
    const state: CheckState = { [four[0].key]: ago(3), [four[1].key]: { kind: 'claim', from: START + 100 * DAY, ...ago(2) }, [four[2].key]: ago(1), [four[3].key]: ago(0) };
    await runCheck(watchOf(four), state, async () => {}, { servers: servers(() => never), accountMs: 200 });
    expect(connects).toBe(2);
  });

  it('an empty answer, from a server behind or half up, and the money there again later: warned in time', async () => {
    const c = channel();
    c.account.claim!.spends = c.spends;
    c.at(c.soon() - HOUR);
    c.s.broken['blockchain.scripthash.listunspent'] = [];
    expect((await c.look()).told).toEqual([]);
    delete c.s.broken['blockchain.scripthash.listunspent'];
    c.at(c.soon() + DAY);
    expect((await c.look()).titles).toEqual([CHECK]);
  });

  it("rule 6: the words name the wallet and no amount, one notice by the channel's key, and a tap opens the channels", async () => {
    const c = channel({ name: 'Sav\u202eings\u0007' });
    c.account.claim!.spends = c.spends;
    c.at(c.soon() + HOUR);
    expect((await c.look()).told).toEqual([
      { id: c.account.key, walletId: 'w1', title: CHECK, text: 'Open Savings and claim anything paid to you, before the payer takes it back.', to: 'channels' },
    ]);
  });
});

describe('runCheck: the gateway asks it to slow down', () => {
  afterEach(() => vi.useRealTimers());
  const CHAINS = ['base', 'bsc', 'ethereum', 'epix', 'avalanche', 'robinhood'];
  const owner = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
  const wallets = (count: number, chains = CHAINS) =>
    chains.flatMap((chain) =>
      Array.from({ length: count }, (_, i) => account({ key: `w${i + 1}:${chain}`, walletId: `w${i + 1}`, kind: 'evm', chain, addresses: [owner(i + 1)] })),
    );

  /** The gateway's allowance, counted in calls: `burst` at once, then `rate` a second, by the test's own clock. A
   *  request past it is answered 429 and takes nothing. `status` answers for an account's question in its place. */
  function gateway({ burst = 150, rate = 25, status = (_owner: string): number | undefined => undefined } = {}) {
    const sent = { requests: 0, checks: 0, refused: 0 };
    let left = burst;
    let at = Date.now();
    const fetchImpl = (async (url: string, init: { body: string }) => {
      sent.requests++;
      const body = JSON.parse(init.body);
      const calls = [body].flat();
      await new Promise((done) => setTimeout(done, 150));
      const forced = Array.isArray(body) ? status(body[1].params[0]) : undefined;
      left = Math.min(burst, left + ((Date.now() - at) / 1000) * rate);
      at = Date.now();
      if (forced || left < calls.length) {
        if (!forced || forced === 429) sent.refused++;
        return new Response('{"error":"rate limited: slow down and retry"}', { status: forced ?? 429 });
      }
      left -= calls.length;
      const chainId = `0x${evmChainByKey(url.split('/')[4])!.chainId.toString(16)}`;
      const answers = calls.map((c) => {
        if (c.method === 'eth_chainId') sent.checks++;
        const result = c.method === 'eth_chainId' ? chainId : c.method === 'eth_call' ? `0x${'0'.repeat(64)}` : c.method === 'eth_blockNumber' ? '0x64' : '0x0';
        return { jsonrpc: '2.0', id: c.id, result };
      });
      return new Response(JSON.stringify(Array.isArray(body) ? answers : answers[0]));
    }) as unknown as typeof fetch;
    const evm: Servers['evm'] = async (key) => {
      const chain = evmChainByKey(key)!;
      return { chain, rpc: createEvmRpcClient(chain, { endpoints: [`https://gateway.test/evm/${key}/rpc`], fetchImpl }), indexer: null };
    };
    return { sent, from: servers(() => none(), { evm }) };
  }

  /** One look, to its end, and how long it took by the test's clock. */
  async function look(accounts: WatchAccount[], from: Servers) {
    const read: string[] = [];
    const failed: string[] = [];
    const start = Date.now();
    let took = Infinity;
    const going = runCheck(watchOf(accounts), {}, async (key, _alerts, _next, lost) => void (lost ? failed : read).push(key), { servers: from }).then(
      () => (took = Date.now() - start),
    );
    await vi.runAllTimersAsync();
    await going;
    return { read, failed, took };
  }

  it.each([21, 42])('a wallet of %i accounts on 6 chains is read whole in one look', async (count) => {
    vi.useFakeTimers();
    const { sent, from } = gateway();
    const { read, failed, took } = await look(wallets(count), from);
    expect(sent.refused).toBeGreaterThan(0);
    expect(new Set(read).size).toBe(count * CHAINS.length);
    expect(failed).toEqual([]);
    expect(took).toBeLessThan(270_000);
    // Each chain's node was checked once, not once for each account.
    expect(sent.checks).toBe(CHAINS.length);
  });

  it('an account refused for speed does not count towards the two silent ones that give a chain up', async () => {
    vi.useFakeTimers();
    let refusals = 3;
    // The first is never answered; the second is told to slow down, through the node client's own two tries.
    const { from } = gateway({ status: (who) => (who === owner(1) ? 500 : who === owner(2) && refusals-- > 0 ? 429 : undefined) });
    const { read } = await look(wallets(3, ['base']), from);
    expect(read).toEqual(['w3:base', 'w2:base']);
  });

  it('so is an account of another network that the gateway refuses: read later in the same look', async () => {
    vi.useFakeTimers();
    let refusals = 2;
    const history = async () => {
      if (refusals-- > 0) throw new NebRpcError('http', 'The NEB history is busy', { status: 429 });
      return { tip: { height: 50 }, pending: [], entries: [], next: null };
    };
    const accounts = [1, 2].map((n) =>
      account({ key: `n${n}:neb`, walletId: `n${n}`, kind: 'neb', chain: 'neb:mainnet', addresses: [encodeNebAddress(new Uint8Array(32).fill(n))] }),
    );
    const { read } = await look(accounts, servers(() => none(), { neb: () => ({ history }) as never }));
    expect(read).toEqual(['n1:neb', 'n2:neb']);
  });

  /** A wallet on Base that was paid since its first look, and whose lists of payments, the coin's and the tokens', each
   *  fail `times` over, refused for speed unless `reason` says otherwise. `asks` takes when the coin's was asked for. */
  async function paid(times: number, reason: EvmIndexerError['reason'] = 'rate-limited', asks: number[] = []) {
    const node = { block: 100n, native: 0n };
    let refusals = times;
    let tokenRefusals = times;
    const evm: Servers['evm'] = async () => ({
      chain: { displayName: 'Base', nativeTicker: 'ETH', nativeDecimals: 18 },
      rpc: {
        batch: async (calls) =>
          calls.map((c) => ({ ok: true as const, result: `0x${(c.method === 'eth_blockNumber' ? node.block : node.native).toString(16)}` })),
      },
      indexer: {
        listTransactions: async () => {
          asks.push(Date.now());
          if (refusals-- > 0) throw new EvmIndexerError(reason, 'the list was not given');
          return [{ hash: '0x1', from: PAYER, to: owner(1), value: 7n, blockNumber: 105n, isError: false }] as never;
        },
        listTokenTransfers: async () => {
          if (tokenRefusals-- > 0) throw new EvmIndexerError(reason, 'the list was not given');
          return [] as never;
        },
      },
    });
    const run = phone(watchOf(wallets(1, ['base'])), servers(() => none(), { evm }));
    await run();
    Object.assign(node, { block: 110n, native: 7n });
    return async (opts?: { accountMs?: number }) => {
      const going = run(opts);
      await vi.runAllTimersAsync();
      return (await going).titles;
    };
  }

  it('a payment whose list is refused for speed is still told by the look that finds it', async () => {
    vi.useFakeTimers();
    const asks: number[] = [];
    const next = await paid(1, 'rate-limited', asks);
    expect(await next()).toEqual(['Received 0.000000000000000007 ETH']);
    expect(asks[1] - asks[0]).toBe(2_000);
  });

  it.each([
    ['refused a second time', 2, 'rate-limited', undefined, 2],
    ['that is down', 1, 'unavailable', undefined, 1],
    ["refused when the account's time is nearly out", 1, 'rate-limited', 3_000, 1],
  ] as const)('a list %s is not asked again in that look: the rise waits', async (_list, times, reason, accountMs, asked) => {
    vi.useFakeTimers();
    const asks: number[] = [];
    const next = await paid(times, reason, asks);
    expect(await next({ accountMs })).toEqual([]);
    expect(asks).toHaveLength(asked);
  });

  it('a list that goes on refusing holds nothing up: the rise is told as a difference, as when it is down', async () => {
    vi.useFakeTimers();
    const next = await paid(Infinity);
    expect([await next(), await next(), await next()]).toEqual([[], [], ['Received 0.000000000000000007 ETH']]);
  });

  it('a refusal long after the first, with accounts read between them, gives nothing up: the look reads them all', async () => {
    vi.useFakeTimers();
    let question = 0;
    // The first and the fifth question are refused, and each answer takes 7 seconds.
    const history = async () => {
      if (++question === 1 || question === 5) throw new NebRpcError('http', 'The NEB history is busy', { status: 429 });
      await new Promise((done) => setTimeout(done, 7_000));
      return { tip: { height: 50 }, pending: [], entries: [], next: null };
    };
    const accounts = [1, 2, 3, 4, 5].map((n) =>
      account({ key: `n${n}:neb`, walletId: `n${n}`, kind: 'neb', chain: 'neb:mainnet', addresses: [encodeNebAddress(new Uint8Array(32).fill(n))] }),
    );
    const { read } = await look(accounts, servers(() => none(), { neb: () => ({ history }) as never }));
    expect(read).toEqual(['n2:neb', 'n3:neb', 'n4:neb', 'n1:neb', 'n5:neb']);
  });

  it.each([
    ['from the first question on', 0],
    ['once each chain was checked', CHAINS.length],
  ])('a gateway that refuses every time, %s, is given up after 20 seconds, not asked to the end of the run', async (_when, burst) => {
    vi.useFakeTimers();
    const { sent, from } = gateway({ burst, rate: 0 });
    const { read, failed, took } = await look(wallets(21), from);
    expect(read).toEqual([]);
    // Refused is not tried: each of them goes first again the next time.
    expect(failed).toEqual([]);
    expect(took).toBeGreaterThanOrEqual(20_000);
    expect(took).toBeLessThan(30_000);
    expect(sent.requests).toBeLessThan(150);
  });
});
