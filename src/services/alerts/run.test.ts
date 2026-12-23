// runCheck against stand-in servers: real raw transactions, the answers the
// readers ask for, and nothing from the network.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';
import { EVRMORE_MAINNET } from '../chain/chainParams';
import type { ElectrumClient } from '../chain/electrumTypes';
import { addressToElectrumScripthash, addressToScript, privateKeyToDerived, pubkeyToP2pkhAddress } from '../chain/keys';
import {
  finalTransaction,
  makeGroup,
  proposeSpend,
  reviewProposal,
  signProposal,
  type Group,
  type ProposalRecord,
  type Review,
  type SpendRequest,
} from '../chain/multisig';
import { encodeNebAddress } from '../chain/neb/address';
import { readP2shUtxos } from '../chain/p2sh';
import { proposalsFor } from '../chain/satoriRelay';
import { scriptToZcashAddress } from '../chain/zcash/address';
import { parseZcashTx } from '../chain/zcash/tx';
import { fakeKeys, type FakeKey } from '../../test/fakeGroups';
import { fakeProposalRelay, fakeSpendingChain, type FakeProposalRelay, type FakeSpendingChain } from '../../test/fakeGroupPayments';
import { spentBy } from './read/electrum';
import { hex, le, makeTx, Server } from './testing/electrum';
import { runCheck, type CheckState, type Servers } from './run';
import type { Watch, WatchAccount } from './watch';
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
  proposals: none,
  ...extra,
});

/** A phone: keeps the state as strings, as the shell does, and beside it what
 *  the open app wrote of each account it showed (`shown`), which no run changes. */
function phone(watch: Watch, from: Servers, shown: Record<string, string> = {}) {
  const kept: Record<string, string> = {};
  const read = (strings: Record<string, string>) => Object.fromEntries(Object.entries(strings).map(([k, v]) => [k, JSON.parse(v)]));
  return async (opts: { accountMs?: number } = {}) => {
    const told: Alert[] = [];
    const reported: string[] = [];
    const state = read(kept) as CheckState;
    await runCheck(watch, state, async (key, alerts, next) => {
      told.push(...alerts);
      reported.push(key);
      kept[key] = JSON.stringify(next);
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
  it('reads the inputs of a transaction', () => {
    const from = [{ txid: '12'.repeat(32), vout: 3 }, { txid: '34'.repeat(32), vout: 70000 }];
    expect(spentBy(makeTx(from, [{ to: MAIN, value: 1n }]).raw)).toEqual(from);
  });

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

  it('a server that never answers is waited for once, not once for each of its accounts', async () => {
    const good = new Server();
    let connects = 0;
    const never = { connect: () => (connects++, new Promise(() => {})), close: () => {} } as unknown as ElectrumClient;
    const silent = [1, 2, 3, 4].map((n) => wallet(n, 'ravencoin-mainnet'));
    const run = phone(watchOf([...silent, account()]), servers((a) => (a.chain === 'mainnet' ? good.client() : never)));
    expect((await run({ accountMs: 200 })).reported).toEqual(['w1:mainnet']);
    expect(connects).toBe(1);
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

describe('runCheck: a shared wallet payment that waits for a signature', () => {
  const NET = EVRMORE_MAINNET;
  const EVR = 100_000_000n;
  const A = fakeKeys('alerts alice', 2);
  const B = fakeKeys('alerts bob');
  const C = fakeKeys('alerts carol');
  const X = fakeKeys('alerts stranger');
  /** 2 of 3 and 3 of 3, with one key of mine; and one with two keys of mine. */
  const two = makeGroup(2, [A[0].hex, B[0].hex, C[0].hex], NET);
  const three = makeGroup(3, [A[0].hex, B[0].hex, C[0].hex], NET);
  const both = makeGroup(2, [A[0].hex, A[1].hex, B[0].hex], NET);
  const WAITS = 'A payment is waiting for your signature';

  let chain: FakeSpendingChain;
  let relay: FakeProposalRelay;
  afterEach(() => vi.unstubAllGlobals());

  /** The account as the open app would write it for wallet w1, written by hand. */
  const shared = (of: Group = two, more: Partial<NonNullable<WatchAccount['group']>> = {}): WatchAccount => ({
    key: `w1:mainnet:${of.address}`,
    walletId: 'w1',
    walletName: 'Savings',
    kind: 'group',
    chain: 'mainnet',
    addresses: [of.address],
    group: { threshold: of.threshold, pubkeys: of.pubkeys, myKeys: of.pubkeys.filter((k) => A.some((a) => a.hex === k)), name: 'Family', ...more },
  });

  function start(...accounts: WatchAccount[]) {
    chain = fakeSpendingChain();
    relay = fakeProposalRelay();
    vi.stubGlobal('fetch', relay.fetch);
    for (const of of [two, three, both]) chain.pay(of.script, 9n * EVR);
    return phone(watchOf(accounts), servers(() => chain.client, { proposals: proposalsFor }));
  }

  const read = (of: Group, record: ProposalRecord) => reviewProposal(of, record, new Map(chain.raws), NET);

  /** What a member's phone makes: a payment from `of`, signed by `signers`. */
  async function payment(signers: FakeKey[], of: Group = two, over: Partial<SpendRequest> = {}): Promise<Review> {
    const record = proposeSpend({
      group: of,
      coins: await readP2shUtxos(chain.client, of.script, NET),
      to: pubkeyToP2pkhAddress(X[0].publicKey, NET),
      amount: EVR,
      satPerByte: 1100n,
      proposerPubkey: (signers[0] ?? B[0]).hex,
      createdAt: new Date('2026-05-06T07:08:09Z'),
      net: NET,
      ...over,
    });
    let review = read(of, record);
    for (const s of signers) review = signProposal(review, review.record, s.privateKey);
    chain.calls.length = 0;
    return review;
  }
  /** Another member's phone gave the relay this one. */
  const onRelay = async (signers: FakeKey[] = [B[0]], of: Group = two, over: Partial<SpendRequest> = {}) =>
    relay.post((await payment(signers, of, over)).record);

  it('is told once, by its id, and what already waits at the first look is not told', async () => {
    const run = start(shared());
    await onRelay();
    const first = await run();
    expect(first.told).toEqual([]);
    expect(first.reported).toEqual([`w1:mainnet:${two.address}`]);
    const next = await onRelay([B[0]], two, { amount: 2n * EVR });
    expect((await run()).told).toEqual([{ id: `w1:mainnet:${two.address}|${next.id}`, walletId: 'w1', title: WAITS, text: 'In Family on Evrmore' }]);
    chain.calls.length = 0;
    expect((await run()).told).toEqual([]);
    // One already told or seen is not read again: nothing is asked of the chain for it.
    expect(chain.calls).toEqual([]);
  });

  it('names the wallet where the shared wallet has no name, and puts no amount or address in the words', async () => {
    const run = start(shared(two, { name: undefined }));
    await run();
    await onRelay();
    expect((await run()).told.map((a) => [a.title, a.text])).toEqual([[WAITS, 'In Savings on Evrmore']]);
  });

  it("shows a name only through the wallet's sanitiser", async () => {
    const run = start(shared(two, { name: 'Fam\u202eily\u0007' }));
    await run();
    await onRelay();
    expect((await run()).told.map((a) => a.text)).toEqual(['In Family on Evrmore']);
  });

  it('is told while one key of mine has neither signed it nor said no, whatever the other did', async () => {
    const run = start(shared(both));
    await run();
    const p = await payment([B[0]], both);
    relay.post({ ...p.record, rejectorPubkeys: [A[0].hex] });
    expect((await run()).told.map((a) => a.title)).toEqual([WAITS]);
  });

  it('that nobody had signed is told once another member signs it', async () => {
    const run = start(shared());
    await run();
    const p = await payment([]);
    relay.post(p.record);
    expect((await run()).told).toEqual([]);
    relay.post(signProposal(p, p.record, B[0].privateKey).record);
    expect((await run()).titles).toEqual([WAITS]);
  });

  // Each is one that would be told but for the one thing its name says.
  const quiet: [string, Group, () => Promise<unknown>][] = [
    ['I signed', three, () => onRelay([B[0], A[0]], three)],
    ['I said no to', three, async () => relay.post({ ...(await payment([B[0]], three)).record, rejectorPubkeys: [A[0].hex] })],
    ['has all the signatures it needs', two, () => onRelay([B[0], C[0]])],
    ['nobody signed, which anyone can post', two, () => onRelay([])],
    ['only my own other key signed', both, () => onRelay([A[0]], both)],
    [
      'carries, under a member, a signature of another payment',
      two,
      async () => {
        const signed = await payment([B[0]]);
        relay.post({ ...(await payment([], two, { amount: 2n * EVR })).record, signatures: signed.record.signatures });
      },
    ],
    ['has an id that is not that of what it pays', two, async () => relay.post({ ...(await payment([B[0]])).record, id: 'f'.repeat(64) })],
    [
      'spends coins already spent',
      three,
      async () => {
        await onRelay([B[0]], three);
        const all = await payment([A[0], B[0], C[0]], three, { amount: 'all' });
        chain.accept(finalTransaction(all).rawHex);
      },
    ],
    [
      'is of a shared wallet the watch does not name',
      two,
      async () => {
        const other = makeGroup(2, [A[0].hex, B[0].hex, X[0].hex], NET);
        chain.pay(other.script, 9n * EVR);
        await onRelay([B[0]], other);
      },
    ],
  ];

  it.each(quiet)('is not told when it %s', async (_name, of, arrange) => {
    const run = start(shared(of));
    await run();
    await arrange();
    const { told, reported } = await run();
    expect(told).toEqual([]);
    expect(reported).toHaveLength(1);
  });

  it('is not told where only this phone knows it was signed here, or said no to', async () => {
    const account = shared(three);
    const run = start(account);
    await run();
    const p = await onRelay([B[0]], three);
    account.group!.answered = { [p.id]: [A[0].hex] };
    expect((await run()).told).toEqual([]);
  });

  it('is not told when the open app showed it', async () => {
    const shown: Record<string, string> = {};
    start(shared());
    const run = phone(watchOf([shared()]), servers(() => chain.client, { proposals: proposalsFor }), shown);
    await run();
    const p = await onRelay();
    shown[`w1:mainnet:${two.address}`] = JSON.stringify({ txids: [p.id] });
    expect((await run()).told).toEqual([]);
  });

  /** A money account of the same wallet on the same chain, beside the shared one. */
  function withMoney() {
    const s = new Server();
    start(shared());
    const run = phone(
      watchOf([shared(), account()]),
      servers((a) => (a.kind === 'group' ? chain.client : s.client()), { proposals: proposalsFor }),
    );
    return { s, run };
  }

  it.each([
    ['the relay gives no answer', () => void (relay.fault = 'down'), () => void (relay.fault = null)],
    ['the relay refuses', () => void (relay.fault = 503), () => void (relay.fault = null)],
    ['the server gives no answer', () => void (chain.down = true), () => void (chain.down = false)],
  ])('where %s, nothing is told or marked, the money is still checked, and it is asked again', async (_name, fail, mend) => {
    const { s, run } = withMoney();
    const before = (await run()).kept[`w1:mainnet:${two.address}`];
    await onRelay();
    coin(s, MAIN, 2_00000000n);
    fail();
    const failed = await run();
    expect(failed.titles).toEqual(['Received 2 EVR']);
    expect(failed.reported).toEqual(['w1:mainnet']);
    expect(failed.kept[`w1:mainnet:${two.address}`]).toEqual(before);
    mend();
    expect((await run()).titles).toEqual([WAITS]);
  });

  it('a relay that never answers does not keep the money waiting', async () => {
    const { s, run } = withMoney();
    await run();
    coin(s, MAIN, 2_00000000n);
    relay.hold = new Promise(() => {});
    const { titles, reported } = await run({ accountMs: 300 });
    expect(titles).toEqual(['Received 2 EVR']);
    expect(reported).toEqual(['w1:mainnet']);
  });
});
