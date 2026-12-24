// The payment channels the old version of the app kept on the phone (services/magicRecords.ts), in this one's list
// (channels.ts): over the real wallet service, engine and reader of its records, with a chain and relays in memory. The
// records are written as the old version writes them.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({ current: null as unknown, wallets: [] as { name: string; address: string }[] }));
const old = vi.hoisted(() => ({ values: {} as Record<string, string>, unreadable: [] as string[], fail: false }));
vi.mock('./liveStore', () => ({ liveService: () => world.current, useLiveStore: { getState: () => ({ wallets: world.wallets }) } }));
vi.mock('../services/nostr/relays', () => import('../test/fakeRelays'));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativeMagicRecords: {
    read: async () => {
      if (old.fail) throw new Error('the phone cannot be asked');
      return { values: old.values, unreadable: old.unreadable };
    },
  },
}));

import { sha256 } from '@noble/hashes/sha256';
import { secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { channelScript, readChannelScript, signCommitment, timeoutOfDays, type Commitment } from '../services/chain/channel';
import { EVRMORE_MAINNET } from '../services/chain/chainParams';
import type { DerivedKey } from '../services/chain/keys';
import type { LiveWalletService } from '../services/chain/liveWallet';
import { p2shAddress, p2shOutputScript } from '../services/chain/p2sh';
import { resetUnansweredCoinSendsForTests } from '../services/chain/unansweredSend';
import { BROUGHT_COPIES } from '../services/magicRecords';
import { KIND } from '../services/nostr/kinds';
import { sealNote } from '../services/nostr/note';
import { setStorageForTests } from '../services/storage';
import { fakeChain, lockOfKey as lockOf, nameOf, ONE_PHRASE as MY_PHRASE, OTHER_PHRASE, TestStorage, walletsOn, type FakeChain } from '../test/fakeChannelWorld';
import { fakeRelays } from '../test/fakeRelays';
import { oldChannelRecord } from '../test/oldChannelRecord';
import { claim, fund, hideChannel, loadChannels, loadStrangers, pay, quoteClaim, quoteFund, quoteOpen, quotePay, quoteTakeBack, takeBack, type ChannelsLoaded, type ChannelView, type PayDraft } from './channels';

const COIN = 100_000_000n;
const DAY = 86_400;
const DAYS = 30;
const NET = EVRMORE_MAINNET;
const LIST = 'channels:evrmore_mainnet';
const NO_MORE = /^No more can be paid on this channel\./;
const money = (coin: bigint) => ({ coin, assets: {} });

const storage = new TestStorage();
let chain: FakeChain;
let me: LiveWalletService;
const walletOf = walletsOn(() => chain);
/** Someone else, with a key of their own. */
const THEM = (() => {
  const privateKey = sha256(new TextEncoder().encode('the other side of an old channel'));
  return { privateKey, publicKey: secp256k1.getPublicKey(privateKey, true) };
})();
type Key = Pick<DerivedKey, 'privateKey' | 'publicKey'>;

const hexOf = (key: Pick<Key, 'publicKey'>) => bytesToHex(key.publicKey);
const kept = async (who = me) => (await storage.get<Record<string, unknown>[]>(nameOf(who))) ?? [];
const sumOf = (coins: { value: bigint }[]) => coins.reduce((sum, coin) => sum + coin.value, 0n);
const countOf = async (who = me) => (await who.channelAccess()).keys.length;

type Loaded = Extract<ChannelsLoaded, { ok: true }>;
/** The list, as the screen asks for it: what the phone has, then what the chain and the relays say. */
async function look(who = me): Promise<Loaded> {
  world.current = who;
  await loadChannels(false);
  const loaded = await loadChannels();
  if (!loaded.ok) throw new Error(loaded.message);
  return loaded;
}

/** That look, and then the one at the channels others opened to this wallet, as the page takes them: all of them. */
async function lookAtAll(): Promise<ChannelView[]> {
  const own = await look();
  const others = await loadStrangers(true, { tip: own.tip });
  if (!others.ok) throw new Error(others.message);
  return [...own.channels, ...others.channels];
}

interface Made {
  script: Uint8Array;
  address: string;
  coins: { txid: string; vout: number; value: bigint; height: number }[];
}
const scriptOf = (payer: Key, paid: Key, days = DAYS) => channelScript({ senderPubkey: payer.publicKey, receiverPubkey: paid.publicKey, timeout: timeoutOfDays(days) });
/** A channel with these coins in it, each in a block of its own. */
function made(payer: Key, paid: Key, ...coins: bigint[]): Made {
  const script = scriptOf(payer, paid);
  const held = coins.map((coin) => {
    const given = chain.give(bytesToHex(p2shOutputScript(script)), coin, false);
    chain.mine();
    return given;
  });
  return { script, address: p2shAddress(script, NET), coins: held };
}
/** The payer's signed payment of so much in all, over these coins of the channel. */
const signed = ({ script, coins }: Made, payer: Key, coin: bigint, over = coins): Commitment =>
  signCommitment(
    { script, net: NET },
    { coins: over.map(({ txid, vout, value, height }) => ({ txid, vout, valueSats: value, height })), known: [], pay: money(coin), senderKey: payer.privateKey },
  ).commitment;

/** What the old version keeps of a channel, with its newest payment when there is one. */
const record = ({ script, coins }: Omit<Made, 'address'>, payment: Commitment | null = null, more: object = {}) =>
  oldChannelRecord(NET, { script, days: DAYS, coins, payment }, more);
const keeps = (...records: object[]) => (old.values = { [LIST]: JSON.stringify(Object.assign({}, ...records)) });
/** What a restored backup brought of another phone's. */
const broughtCopy = (...records: object[]) => storage.set(BROUGHT_COPIES, [{ [LIST]: JSON.stringify(Object.assign({}, ...records)) }]);
/** The payer's note of a payment, or of the script alone, as another phone gave it to the relays. */
const note = ({ script, address }: Made, payer: Key, payment?: Commitment, at?: number) =>
  sealNote(
    {
      kind: KIND.CHANNEL_PAYMENT,
      name: address,
      to: bytesToHex(readChannelScript(script)!.receiverPubkey),
      content: JSON.stringify({ v: 1, blockchain: 'evrmore_mainnet', script: bytesToHex(script), ...payment }),
      at,
    },
    payer.privateKey,
  );
/** The keys a payment is published under, every one there was. */
const published = () => fakeRelays.calls.flatMap((call) => ('publish' in call ? call.publish : []));
const lockEnds = () => {
  chain.mine(1, (DAYS + 1) * DAY);
  chain.mine(12);
};

beforeAll(async () => {
  setStorageForTests(storage);
  me = await walletOf(MY_PHRASE);
}, 60_000);

beforeEach(async () => {
  resetUnansweredCoinSendsForTests();
  chain = fakeChain();
  chain.mine();
  fakeRelays.reset();
  Object.assign(old, { values: {}, unreadable: [], fail: false });
  storage.failOn = null;
  for (const key of await storage.keys()) if (key.startsWith('channels:') || key === BROUGHT_COPIES) await storage.remove(key);
  world.wallets = [];
  me.allowBroadcast = false;
});

describe('a channel of the old version is on the list', () => {
  it('by its two keys and its lock, with what the chain has in it', async () => {
    const channel = made(me.deriveKey(0), THEM, 10n * COIN);
    keeps(record(channel));
    const { channels, unread, phoneNote } = await look();
    expect(channels).toMatchObject([
      { address: channel.address, role: 'payer', hidden: false, otherKey: hexOf(THEM), holds: money(10n * COIN), paid: money(0n), noMore: null },
    ]);
    expect(channels[0].lock).toEqual({ seconds: Math.ceil((DAYS * DAY) / 512) * 512 });
    expect({ unread, phoneNote }).toEqual({ unread: [], phoneNote: null });
    expect((await kept())[0].createdAt).toBe('2026-02-03T04:05:06.000');
  });

  it('from the phone alone, with the chain and the relays down, and said to be not fresh', async () => {
    const channel = made(me.deriveKey(0), THEM, 10n * COIN);
    keeps(record(channel));
    chain.down = true;
    fakeRelays.down = true;
    expect((await look()).channels).toMatchObject([{ address: channel.address, fresh: false }]);
  });

  it('with a lock in blocks too', async () => {
    const script = channelScript({ senderPubkey: me.deriveKey(0).publicKey, receiverPubkey: THEM.publicKey, timeout: 1440 });
    const channel = { script, address: p2shAddress(script, NET), coins: [] };
    keeps(record(channel, null, { timeoutBlocks: 1440, timeoutMinutes: null }));
    expect((await look()).channels).toMatchObject([{ address: channel.address, lock: { blocks: 1440 } }]);
  });

  it('MONEY: an address its keys and its lock do not give is told, never shown as a channel', async () => {
    const channel = made(me.deriveKey(0), THEM, 10n * COIN);
    const other = made(me.deriveKey(1), THEM, COIN);
    const lies = [{ [other.address]: record(channel)[channel.address] }, record(channel, null, { timeoutMinutes: 31 * 1440 }), record(channel, null, { timeoutMinutes: null }), record(channel, null, { senderPubkey: 'zz' })];
    for (const lie of lies) {
      keeps(lie);
      expect(await look()).toMatchObject({ channels: [], unread: [{ name: Object.keys(lie)[0], why: 'wrong' }] });
      expect(await kept()).toEqual([]);
    }
  });

  it('MONEY: whose it is comes from the script, whatever the record says its role is', async () => {
    const pays = made(me.deriveKey(0), THEM, COIN);
    const paid = made(THEM, me.deriveKey(0), COIN);
    keeps(record(pays, null, { myRole: 'receiver' }), record(paid, null, { myRole: 'sender' }));
    const { channels } = await look();
    expect(Object.fromEntries(channels.map((c) => [c.address, c.role]))).toEqual({ [pays.address]: 'payer', [paid.address]: 'receiver' });
  });

  it('MONEY: what is in it comes from the chain, whatever coins the record says', async () => {
    const channel = made(me.deriveKey(0), THEM, 3n * COIN);
    keeps(record(channel, null, { utxos: [{ txid: 'ab'.repeat(32), vout: 0, valueSats: 900 * 1e8, confirmedHeight: 1, symbol: 'SATORI' }] }));
    expect((await look()).channels).toMatchObject([{ holds: money(3n * COIN) }]);
    expect((await kept())[0].coins).toMatchObject([{ txid: channel.coins[0].txid, value: (3n * COIN).toString() }]);
  });

  it('only those of the network that is open', async () => {
    const channel = made(me.deriveKey(0), THEM, COIN);
    const [[address, one]] = Object.entries(record(channel));
    old.values = { 'channels:evrmore_testnet': JSON.stringify({ [address]: { ...one, blockchain: 'evrmore_testnet' } }), 'channels:ravencoin_mainnet': 'not JSON' };
    expect(await look()).toMatchObject({ channels: [], unread: [], phoneNote: null });
  });
});

describe('a payment of the old version', () => {
  it('MONEY: the one who is paid claims it with every relay down', async () => {
    const channel = made(THEM, me.deriveKey(0), 10n * COIN);
    keeps(record(channel, signed(channel, THEM, 4n * COIN), { myRole: 'receiver' }));
    fakeRelays.down = true;
    expect((await look()).channels).toMatchObject([{ role: 'receiver', paid: money(4n * COIN), canClaim: true }]);
    const quoted = await quoteClaim(channel.address);
    if (!quoted.ok) throw new Error(quoted.message);
    me.allowBroadcast = true;
    expect(await claim(quoted.draft)).toMatchObject({ ok: true });
    expect(sumOf(chain.unspent(lockOf(me.deriveKey(0))))).toBe(4n * COIN);
  });

  it('MONEY: paid to the key its Receive page gave out, one this wallet does not count yet: found, and claimed with that key', async () => {
    const mine = await walletOf(MY_PHRASE);
    const channel = made(THEM, mine.deriveKey(5), 10n * COIN);
    keeps(record(channel, signed(channel, THEM, 4n * COIN)));
    fakeRelays.down = true;
    expect(await countOf(mine)).toBe(1);
    expect(await look(mine)).toMatchObject({ unread: [], phoneNote: null, channels: [{ role: 'receiver', paid: money(4n * COIN), canClaim: true }] });
    expect(await countOf(mine)).toBe(6);
    expect((await kept(mine))[0].key).toBe(hexOf(mine.deriveKey(5)));
    const quoted = await quoteClaim(channel.address);
    if (!quoted.ok) throw new Error(quoted.message);
    mine.allowBroadcast = true;
    expect(await claim(quoted.draft)).toMatchObject({ ok: true });
    expect(sumOf(chain.unspent(lockOf(mine.deriveKey(5))))).toBe(4n * COIN);
  });

  it('MONEY: paid to such a key, more was paid since: the claim asks for it by that key, and brings it', async () => {
    const mine = await walletOf(MY_PHRASE);
    const channel = made(THEM, mine.deriveKey(5), 10n * COIN);
    keeps(record(channel, signed(channel, THEM, 4n * COIN)));
    await look(mine);
    fakeRelays.given([note(channel, THEM, signed(channel, THEM, 7n * COIN))]);
    fakeRelays.calls = [];
    const quoted = await quoteClaim(channel.address);
    if (!quoted.ok) throw new Error(quoted.message);
    expect(quoted.draft).toMatchObject({ paid: money(7n * COIN), note: null });
    expect(fakeRelays.calls).toContainEqual({ read: { kinds: [KIND.CHANNEL_PAYMENT], to: [hexOf(mine.deriveKey(5))], from: [hexOf(THEM)] } });
    mine.allowBroadcast = true;
    expect(await claim(quoted.draft)).toMatchObject({ ok: true });
    expect(sumOf(chain.unspent(lockOf(mine.deriveKey(5))))).toBe(7n * COIN);
  });

  it('MONEY: counts only as the engine reads it: one the payer did not sign pays nothing, and the signed one still counts when it comes', async () => {
    const channel = made(THEM, me.deriveKey(0), 10n * COIN);
    const good = signed(channel, THEM, 4n * COIN);
    keeps(record(channel, { ...good, senderSigs: [good.senderSigs[0].replace(/..$/, '01')] }));
    expect((await look()).channels).toMatchObject([{ paid: money(0n), canClaim: false }]);
    fakeRelays.given([note(channel, THEM, good)]);
    expect((await look()).channels).toMatchObject([{ paid: money(4n * COIN), canClaim: true }]);
  });

  it('MONEY: nor does the payer\'s, badly kept, stand in the way of the same payment signed', async () => {
    const mine = me.deriveKey(0);
    const channel = made(mine, THEM, 10n * COIN);
    const good = signed(channel, mine, 4n * COIN);
    keeps(record(channel, { ...good, senderSigs: [] }));
    fakeRelays.given([note(channel, mine, good)]);
    expect((await look()).channels).toMatchObject([{ paid: money(4n * COIN) }]);
  });

  it('on a channel of one coin is paid on top of: the next is larger', async () => {
    const mine = me.deriveKey(0);
    const channel = made(mine, THEM, 10n * COIN);
    keeps(record(channel, signed(channel, mine, 4n * COIN)));
    expect((await look()).channels).toMatchObject([{ paid: money(4n * COIN), noMore: null }]);
    const quoted = await quotePay(channel.address, money(COIN));
    if (!quoted.ok) throw new Error(quoted.message);
    expect(quoted.draft.total).toEqual(money(5n * COIN));
    me.allowBroadcast = true;
    expect(await pay(quoted.draft)).toMatchObject({ ok: true, published: true });
    expect((await look()).channels).toMatchObject([{ paid: money(5n * COIN), unpublished: false }]);
  });

  it('the payer made is told to the relays by the look that brings it: that the record has it is not that they do', async () => {
    const mine = me.deriveKey(0);
    const channel = made(mine, THEM, 10n * COIN);
    const payment = signed(channel, mine, 4n * COIN);
    keeps(record(channel, payment));
    fakeRelays.refusing = true;
    expect((await look()).channels).toMatchObject([{ unpublished: true }]);
    fakeRelays.refusing = false;
    expect((await look()).channels).toMatchObject([{ unpublished: false }]);
    expect(fakeRelays.notes()).toHaveLength(1);
    fakeRelays.calls = [];
    await look();
    expect(published()).toEqual([]);
  });

  it('MONEY: older than what the phone has takes nothing from it, on either side', async () => {
    const mine = me.deriveKey(0);
    const pays = made(mine, THEM, 10n * COIN);
    const paid = made(THEM, mine, 10n * COIN);
    fakeRelays.given([note(pays, mine, signed(pays, mine, 6n * COIN)), note(paid, THEM, signed(paid, THEM, 7n * COIN))]);
    await lookAtAll();
    fakeRelays.down = true;
    keeps(record(pays, signed(pays, mine, 2n * COIN)), record(paid, signed(paid, THEM, 3n * COIN)));
    const { channels } = await look();
    expect(Object.fromEntries(channels.map((c) => [c.address, c.paid.coin]))).toEqual({ [pays.address]: 6n * COIN, [paid.address]: 7n * COIN });
    const next = await quotePay(pays.address, money(COIN));
    expect(next.ok && next.draft.total).toEqual(money(7n * COIN));
  });

  it('MONEY: its channel is none of the strangers\' ones: a later payment at the relays is taken however many of those there are', async () => {
    const mine = me.deriveKey(0);
    const channel = made(THEM, mine, 10n * COIN);
    keeps(record(channel, signed(channel, THEM, 2n * COIN)));
    const flood = Array.from({ length: 51 }, (_, i) => {
      const privateKey = sha256(new TextEncoder().encode(`a stranger ${i}`));
      const theirs = { privateKey, publicKey: secp256k1.getPublicKey(privateKey, true) };
      const script = scriptOf(theirs, mine);
      return note({ script, address: p2shAddress(script, NET), coins: [] }, theirs, undefined, 1_800_000_000 + i);
    });
    fakeRelays.behind = [...flood, note(channel, THEM, signed(channel, THEM, 5n * COIN), 1_700_000_000)];
    const loaded = await look();
    expect(loaded.channels).toMatchObject([{ address: channel.address, paid: money(5n * COIN) }]);
    expect(await loadStrangers(true, { tip: loaded.tip })).toMatchObject({ channels: [], leftNote: expect.stringMatching(/\b1 more is not on this list/) });
    // Its payer is asked for by name too.
    expect(fakeRelays.calls).toContainEqual({ read: { kinds: [KIND.CHANNEL_PAYMENT], to: [hexOf(mine)], from: [hexOf(THEM)] } });
  });
});

describe('a channel a relay spoke of, and the old version kept', () => {
  it.each(['its record found by a later look', 'its record found by the same look'])('is the person\'s own: %s', async (which) => {
    const mine = me.deriveKey(0);
    const channel = made(THEM, mine, 10n * COIN);
    fakeRelays.behind = [note(channel, THEM, signed(channel, THEM, COIN))];
    const marks = async () => {
      const own = await look();
      const others = await loadStrangers(true, { tip: own.tip });
      return [...own.channels, ...(others.ok ? others.channels : [])].map((c) => c.unkept);
    };
    if (which.endsWith('a later look')) expect(await marks()).toEqual([true]);
    keeps(record(channel));
    // From the phone alone, too.
    world.current = me;
    expect(await loadChannels(false)).toMatchObject({ channels: [{ address: channel.address, unkept: false }] });
    expect(await marks()).toEqual([false]);
    // It lasts though the record is gone.
    old.values = {};
    expect(await marks()).toEqual([false]);
    expect((await kept())[0]).not.toHaveProperty('unkept');
  });
});

/** Channels the wallet pays into that take no further payment. */
const NO_MORE_CASES: [string, () => { channel: Made; payment: Commitment; more?: object }][] = [
  ['two coins, a payment over both', () => {
    const channel = made(me.deriveKey(0), THEM, 5n * COIN, 5n * COIN);
    return { channel, payment: signed(channel, me.deriveKey(0), COIN) };
  }],
  ['two coins, a payment over one', () => {
    const channel = made(me.deriveKey(0), THEM, 5n * COIN, 5n * COIN);
    return { channel, payment: signed(channel, me.deriveKey(0), COIN, channel.coins.slice(0, 1)) };
  }],
  ['one coin left of the two its payment was made over', () => {
    const channel = made(me.deriveKey(0), THEM, 5n * COIN, 5n * COIN);
    const payment = signed(channel, me.deriveKey(0), COIN);
    chain.unspent(bytesToHex(p2shOutputScript(channel.script)))[1].spent = true;
    return { channel: { ...channel, coins: channel.coins.slice(0, 1) }, payment };
  }],
  ['a payment that cannot be read', () => {
    const channel = made(me.deriveKey(0), THEM, 5n * COIN);
    return { channel, payment: { partialTxHex: '0200', senderSigs: [] } };
  }],
];

describe('MONEY: a channel of the old version that takes no more payments', () => {
  describe.each(NO_MORE_CASES)('%s', (_, make) => {
    it('says so, draws no payment, refuses one drawn by hand and signs nothing; what is in it is taken back after the lock', async () => {
      const { channel, payment } = make();
      keeps(record(channel, payment));
      const { channels: [view] } = await look();
      expect(view.noMore).toMatch(NO_MORE);
      expect(await quotePay(channel.address, money(COIN))).toMatchObject({ ok: false, message: expect.stringMatching(NO_MORE) });
      expect(await quoteFund(channel.address, money(COIN))).toMatchObject({ ok: false, message: expect.stringMatching(NO_MORE) });

      const before = await kept();
      fakeRelays.calls = [];
      const byHand: PayDraft = { chainId: NET.chainId, key: hexOf(me.deriveKey(0)), address: channel.address, add: money(COIN), total: money(2n * COIN), gives: money(2n * COIN), fee: 0n };
      me.allowBroadcast = true;
      expect(await pay(byHand)).toMatchObject({ ok: false, message: expect.stringMatching(NO_MORE) });
      expect((await kept())[0].commitments).toEqual(before[0].commitments);
      expect(published()).toEqual([]);

      expect(await quoteTakeBack(channel.address)).toMatchObject({ ok: false, message: 'The lock has not ended yet.' });
      lockEnds();
      const held = sumOf(chain.unspent(bytesToHex(p2shOutputScript(channel.script))));
      const quoted = await quoteTakeBack(channel.address);
      if (!quoted.ok) throw new Error(quoted.message);
      expect(quoted.draft.back).toEqual(money(held));
      me.allowBroadcast = true;
      expect(await takeBack(quoted.draft)).toMatchObject({ ok: true });
      expect(sumOf(chain.unspent(lockOf(me.deriveKey(0))))).toBe(held - quoted.draft.fee);
    });
  });

  it('also when the relays brought its payment first, or a backup its row', async () => {
    const [[, make]] = NO_MORE_CASES;
    const { channel, payment } = make();
    fakeRelays.given([note(channel, me.deriveKey(0), payment)]);
    // Before the phone could be asked for the record.
    old.fail = true;
    expect((await look()).channels).toMatchObject([{ paid: money(COIN) }]);
    old.fail = false;
    keeps(record(channel, payment));
    // From the phone alone, at once.
    const loaded = await loadChannels(false);
    expect(loaded.ok && loaded.channels[0].noMore).toMatch(NO_MORE);
    // And with the record gone, for good.
    old.values = {};
    expect((await look()).channels[0].noMore).toMatch(NO_MORE);
  });

  it('when only another copy of it has the second coin, or the payment', async () => {
    const mine = me.deriveKey(0);
    const channel = made(mine, THEM, 5n * COIN, 5n * COIN);
    const one = { ...channel, coins: channel.coins.slice(0, 1) };
    keeps(record(one, signed(one, mine, COIN)));
    await broughtCopy(record(channel));
    expect((await look()).channels[0].noMore).toMatch(NO_MORE);
  });

  it('and to open one again to them for as many days, which is the same channel, is refused; for other days it is another', async () => {
    const { channel, payment } = NO_MORE_CASES[0][1]();
    keeps(record(channel, payment));
    chain.give(lockOf(me.deriveKey(0)), 20n * COIN);
    await look();
    expect(await quoteOpen(hexOf(THEM), DAYS, money(COIN))).toMatchObject({ ok: false, message: expect.stringMatching(/Choose another number of days/) });
    expect(await quoteOpen(hexOf(THEM), DAYS + 1, money(COIN))).toMatchObject({ ok: true });
  });

  it('is not one with several coins and no payment yet, nor one that pays me', async () => {
    const mine = me.deriveKey(0);
    const pays = made(mine, THEM, 5n * COIN, 5n * COIN);
    const paid = made(THEM, mine, 5n * COIN, 5n * COIN);
    keeps(record(pays), record(paid, signed(paid, THEM, COIN)));
    const { channels } = await look();
    expect(channels.map((c) => c.noMore)).toEqual([null, null]);
    expect(await quotePay(pays.address, money(COIN))).toMatchObject({ ok: true });
    expect((await kept()).some((row) => row.noMore)).toBe(false);
  });
});

describe('MONEY: that a channel takes no more goes with its note, to another phone with the same words', () => {
  /** `payment`, or the script alone, said with the mark. */
  const marked = (channel: Made, payer: Key, payment?: Commitment, at?: number) => note(channel, payer, { ...payment, noMore: true } as unknown as Commitment, at);
  const twoCoins = () => {
    const channel = made(me.deriveKey(0), THEM, 5n * COIN, 5n * COIN);
    return { channel, payment: signed(channel, me.deriveKey(0), COIN) };
  };
  /** The next phone: the words alone, with no record, no list and no backup. */
  async function nextPhone() {
    old.values = {};
    await storage.remove(nameOf(me));
    return walletOf(MY_PHRASE);
  }

  it.each(NO_MORE_CASES)('%s: there too no more is paid or put in, and it is taken back after the lock', async (_, make) => {
    const { channel, payment } = make();
    keeps(record(channel, payment));
    await look();
    const b = await nextPhone();
    chain.give(lockOf(b.deriveKey(0)), 20n * COIN);
    expect((await look(b)).channels).toMatchObject([{ address: channel.address, role: 'payer', noMore: expect.stringMatching(NO_MORE) }]);
    const refused = { ok: false, message: expect.stringMatching(NO_MORE) };
    expect(await quotePay(channel.address, money(COIN))).toMatchObject(refused);
    expect(await quoteFund(channel.address, money(COIN))).toMatchObject(refused);
    expect(await quoteOpen(hexOf(THEM), DAYS, money(COIN))).toMatchObject({ ok: false, message: expect.stringMatching(/Choose another number of days/) });
    const [{ commitments }] = await kept(b);
    b.allowBroadcast = true;
    const byHand: PayDraft = { chainId: NET.chainId, key: hexOf(b.deriveKey(0)), address: channel.address, add: money(COIN), total: money(2n * COIN), gives: money(2n * COIN), fee: 0n };
    expect(await pay(byHand)).toMatchObject(refused);
    expect((await kept(b))[0].commitments).toEqual(commitments);

    // Lost by the relays, it is told again by that phone, and a third one hears it from there.
    fakeRelays.reset();
    await look(b);
    expect(published()).toHaveLength(1);
    const c = await nextPhone();
    expect((await look(c)).channels).toMatchObject([{ noMore: expect.stringMatching(NO_MORE) }]);

    lockEnds();
    const quoted = await quoteTakeBack(channel.address);
    if (!quoted.ok) throw new Error(quoted.message);
    c.allowBroadcast = true;
    expect(await takeBack(quoted.draft)).toMatchObject({ ok: true });
  });

  it('a note without it takes it from no channel that has it, and is told again with it, once', async () => {
    const { channel, payment } = twoCoins();
    keeps(record(channel, payment));
    fakeRelays.given([note(channel, me.deriveKey(0), payment)]);
    expect((await look()).channels).toMatchObject([{ noMore: expect.stringMatching(NO_MORE), unpublished: false }]);
    expect(published()).toHaveLength(1);
    fakeRelays.calls = [];
    expect((await look()).channels).toMatchObject([{ noMore: expect.stringMatching(NO_MORE) }]);
    expect(published()).toEqual([]);
    expect((await look(await nextPhone())).channels).toMatchObject([{ noMore: expect.stringMatching(NO_MORE) }]);
  });

  it('nor is the script told at every look beside a note whose place it does not take: one of a payment that cannot be read', async () => {
    const { channel, payment } = NO_MORE_CASES[3][1]();
    keeps(record(channel, payment));
    fakeRelays.given([note(channel, me.deriveKey(0), payment)]);
    expect((await look()).channels).toMatchObject([{ noMore: expect.stringMatching(NO_MORE) }]);
    expect(published()).toEqual([]);
  });

  it('heard first when a payment or money drawn before is sent: neither is, and nothing is signed', async () => {
    const { channel, payment } = twoCoins();
    chain.give(lockOf(me.deriveKey(0)), 20n * COIN);
    fakeRelays.given([note(channel, me.deriveKey(0), payment, 1_900_000_000)]);
    await look();
    const [drawn, more] = [await quotePay(channel.address, money(COIN)), await quoteFund(channel.address, money(COIN))];
    if (!drawn.ok || !more.ok) throw new Error('not drawn');
    const [{ commitments }] = await kept();
    fakeRelays.given([marked(channel, me.deriveKey(0), payment, 1_900_000_001)]);
    fakeRelays.calls = [];
    me.allowBroadcast = true;
    expect(await pay(drawn.draft)).toMatchObject({ ok: false, message: expect.stringMatching(NO_MORE) });
    expect((await kept())[0].commitments).toEqual(commitments);
    expect(published()).toEqual([]);
    me.allowBroadcast = true;
    expect(await fund(more.draft)).toMatchObject({ ok: false, message: expect.stringMatching(NO_MORE) });
    expect(chain.sent).toEqual([]);
  });

  it('is nothing to the one who is paid: no word, nothing kept, and the payment is claimed', async () => {
    const channel = made(THEM, me.deriveKey(0), 5n * COIN, 5n * COIN);
    fakeRelays.given([marked(channel, THEM, signed(channel, THEM, 2n * COIN))]);
    expect(await lookAtAll()).toMatchObject([{ role: 'receiver', noMore: null, paid: money(2n * COIN), canClaim: true }]);
    expect((await kept())[0]).not.toHaveProperty('noMore');
    expect(await quoteClaim(channel.address)).toMatchObject({ ok: true, draft: { paid: money(2n * COIN) } });
  });
});

describe('hidden', () => {
  it('in the old version: it comes in hidden, and new money or a new payment since shows it', async () => {
    const mine = me.deriveKey(0);
    const channel = made(THEM, mine, 5n * COIN);
    const first = signed(channel, THEM, COIN);
    keeps(record(channel, first, { hidden: true }));
    fakeRelays.given([note(channel, THEM, first)]);
    for (let i = 0; i < 2; i++) expect((await look()).channels).toMatchObject([{ hidden: true, paid: money(COIN) }]);
    fakeRelays.given([note(channel, THEM, signed(channel, THEM, 2n * COIN), 1_900_000_000)]);
    expect((await look()).channels).toMatchObject([{ hidden: false, paid: money(2n * COIN) }]);

    await storage.remove(nameOf(me));
    fakeRelays.reset();
    chain.give(bytesToHex(p2shOutputScript(channel.script)), COIN);
    expect((await look()).channels).toMatchObject([{ hidden: false }]);
  });

  it('in the old version, also when the relays bring it in the very look that finds its record', async () => {
    const channel = made(THEM, me.deriveKey(0), 5n * COIN);
    const payment = signed(channel, THEM, COIN);
    keeps(record(channel, payment, { hidden: true }));
    fakeRelays.given([note(channel, THEM, payment)]);
    world.current = me;
    expect(await loadChannels()).toMatchObject({ ok: true, channels: [{ hidden: true, paid: money(COIN) }] });
    expect((await kept())[0].createdAt).toBe('2026-02-03T04:05:06.000');
  });

  it('here: no record brings it back on the list, a new payment does', async () => {
    const mine = me.deriveKey(0);
    const channel = made(THEM, mine, 5n * COIN);
    keeps(record(channel, signed(channel, THEM, COIN)));
    await look();
    expect(await hideChannel(channel.address, true)).toEqual({ ok: true });
    expect((await look()).channels).toMatchObject([{ hidden: true }]);
    // Not another copy of it that has more either, which is there to claim all the same.
    await broughtCopy(record(channel, signed(channel, THEM, 2n * COIN)));
    expect((await look()).channels).toMatchObject([{ hidden: true, paid: money(2n * COIN) }]);
    fakeRelays.given([note(channel, THEM, signed(channel, THEM, 3n * COIN))]);
    expect((await look()).channels).toMatchObject([{ hidden: false, paid: money(3n * COIN) }]);
  });
});

describe('MONEY: two copies of one channel, from two phones', () => {
  it('the better payment in the second is the one that is claimed, with every relay down; the rest is the first\'s', async () => {
    const mine = me.deriveKey(0);
    const channel = made(THEM, mine, 10n * COIN);
    keeps(record(channel, signed(channel, THEM, 2n * COIN)));
    await broughtCopy(record(channel, signed(channel, THEM, 6n * COIN), { hidden: true, createdAt: '2025-01-01T00:00:00.000' }));
    fakeRelays.down = true;
    expect((await look()).channels).toMatchObject([{ hidden: false, paid: money(6n * COIN), canClaim: true }]);
    expect((await kept())[0].createdAt).toBe('2026-02-03T04:05:06.000');
    const quoted = await quoteClaim(channel.address);
    expect(quoted.ok && quoted.draft.paid).toEqual(money(6n * COIN));
  });

  it('nor is it lost where the first copy is the better, or does not give its address', async () => {
    const mine = me.deriveKey(0);
    const channel = made(THEM, mine, 10n * COIN);
    await broughtCopy(record(channel, signed(channel, THEM, 6n * COIN)));
    keeps(record(channel, signed(channel, THEM, 2n * COIN), { timeoutMinutes: 5 }));
    fakeRelays.down = true;
    expect(await look()).toMatchObject({ unread: [], channels: [{ paid: money(6n * COIN) }] });
  });

  it('hidden in the first, it stays so and keeps its date there, though the other alone has its coin and a payment', async () => {
    const channel = made(THEM, me.deriveKey(0), 10n * COIN);
    keeps(record({ ...channel, coins: [] }, null, { hidden: true, createdAt: '2025-01-01T00:00:00.000' }));
    await broughtCopy(record(channel, signed(channel, THEM, 6n * COIN)));
    expect((await look()).channels).toMatchObject([{ hidden: true, paid: money(6n * COIN) }]);
    expect((await kept())[0].createdAt).toBe('2025-01-01T00:00:00.000');
  });
});

describe('what is not on the list is said', () => {
  const OTHERS = 'Household money';
  let other: LiveWalletService;
  beforeEach(async () => {
    other = await walletOf(OTHER_PHRASE);
    world.wallets = [
      { name: 'Mine', address: me.deriveKey(0).address },
      { name: OTHERS, address: other.deriveKey(0).address },
    ];
  });

  it("another wallet's, with that wallet's name; and no more once its own list has it", async () => {
    const theirs = made(other.deriveKey(0), THEM, COIN);
    const later = made(THEM, other.deriveKey(30), COIN);
    keeps(record(theirs), record(later));
    const found = await look();
    expect(found).toMatchObject({ channels: [], phoneNote: null });
    expect(found.unread).toEqual([{ name: theirs.address, why: 'not-mine', wallet: OTHERS }, { name: later.address, why: 'not-mine' }]);
    expect(await kept()).toEqual([]);

    expect((await look(other)).channels.map((c) => c.address)).toEqual([theirs.address]);
    expect((await look()).unread.map((u) => u.name)).toEqual([later.address]);
    // A list on another chain is no word of this one's.
    await storage.set(nameOf(other).replace('mainnet', 'testnet'), await kept(other));
    await storage.remove(nameOf(other));
    expect((await look()).unread).toHaveLength(2);
  });

  it('MONEY: said again where the only list that kept it is of a wallet no longer on the phone', async () => {
    const theirs = made(other.deriveKey(0), THEM, COIN);
    keeps(record(theirs));
    await look(other);
    expect((await look()).unread).toEqual([]);
    world.wallets = world.wallets.filter((w) => w.name !== OTHERS);
    expect(await kept(other)).toHaveLength(1);
    expect((await look()).unread).toEqual([{ name: theirs.address, why: 'not-mine' }]);
  });

  it('not one the person hid there', async () => {
    keeps(record(made(other.deriveKey(0), THEM, COIN), null, { hidden: true }));
    expect((await look()).unread).toEqual([]);
  });

  it('where the keys could not be looked for: that, and none is called another wallet\'s', async () => {
    const mine = await walletOf(MY_PHRASE);
    keeps(record(made(THEM, mine.deriveKey(3), COIN)));
    storage.failOn = 'liveWallets';
    expect(await look(mine)).toMatchObject({ channels: [], unread: [], phoneNote: expect.stringMatching(/could not look for all your channels/) });
    storage.failOn = null;
    expect(await look(mine)).toMatchObject({ channels: [{ role: 'receiver' }], unread: [], phoneNote: null });
  });

  it('the phone that cannot be asked: a word, and the channels it has are there', async () => {
    const channel = made(me.deriveKey(0), THEM, COIN);
    keeps(record(channel));
    await look();
    old.fail = true;
    expect(await look()).toMatchObject({ phoneNote: expect.stringMatching(/could not be asked for what the old version kept/), channels: [{ address: channel.address }] });
  });

  it('MONEY: that, and that a channel the phone keeps is left out, each said', async () => {
    const mine = await walletOf(MY_PHRASE);
    const keepsOn = (index: number) => {
      const key = mine.deriveKey(index);
      const row = { script: bytesToHex(scriptOf(THEM, key)), key: hexOf(key), hidden: false, createdAt: new Date(0).toISOString(), commitments: [], coins: [] };
      return storage.set(nameOf(mine), [row]);
    };
    old.fail = true;
    // One that could not be looked for, and one that was, and is further on than the phone looks.
    await keepsOn(3);
    storage.failOn = 'liveWallets';
    expect((await look(mine)).phoneNote).toMatch(/^The phone could not be asked for what the old version kept\..* The phone could not look for all your channels/);
    storage.failOn = null;
    await keepsOn(25);
    expect((await look(mine)).phoneNote).toMatch(/^The phone could not be asked for what the old version kept\..* A payment channel of this wallet is on a later address/);
  });

  it('a list that cannot be read or opened, beside a good one, and a record with a field amiss', async () => {
    const good = made(me.deriveKey(0), THEM, COIN);
    await broughtCopy(record(good));
    old.values = { [LIST]: 'not JSON' };
    expect(await look()).toMatchObject({ channels: [{ address: good.address }], unread: [{ name: null, why: 'damaged' }] });
    Object.assign(old, { values: {}, unreadable: [LIST] });
    expect(await look()).toMatchObject({ channels: [{ address: good.address }], unread: [{ name: null, why: 'locked' }] });
    old.unreadable = [];
    const bad = made(me.deriveKey(1), THEM, COIN);
    keeps(record(bad, null, { senderPubkey: 7 }));
    expect(await look()).toMatchObject({ channels: [{ address: good.address }], unread: [{ name: bad.address, why: 'field' }] });
  });

  it('a kind the phone cannot say the chain of is said on this chain too', async () => {
    old.unreadable = ['channels'];
    expect(await look()).toMatchObject({ unread: [{ name: null, why: 'locked' }] });
  });

  it('nothing said to a person calls it anything but the old version', async () => {
    old.fail = true;
    const { phoneNote } = await look();
    expect(phoneNote).toMatch(/the old version/);
    expect(phoneNote).not.toMatch(/magic/i);
  });
});
