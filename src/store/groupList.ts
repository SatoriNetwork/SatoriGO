// The list of a person's shared wallets on Evrmore (multisig, M of N): found, made and kept. The payments of one
// are not here.
//
// A shared wallet is found in three places: what this phone keeps, what Magic kept (services/magicRecords.ts), and
// the relays (services/nostr/groupRelay.ts), asked once an open with every key of this wallet. Whatever names one, it counts only as the engine
// reads it with this wallet's keys (chain/multisig.ts readGroupRecord): its address and script are the engine's
// answer, never the record's own words.
//
// Anyone can make one with a key of mine in it. So one the relays alone name is listed apart, as one somebody
// added me to, and gives no address to receive at until the person keeps it. All the relays name are read and held
// in memory; they are drawn a page at a time with their count, and none is written to the phone until the person
// keeps, names or hides it. No chain is read for one that is not the person's own.
//
// A row on the phone is never deleted, only hidden. A new one is on the phone before the relays are told; relays
// that do not take it leave it usable, marked as not yet seen by the others. At each open the relays answer, what
// is mine and shown and they do not name is told them again: they lose notes, or never had one Magic's server
// kept. That is done last, once the list and its balances are drawn. A name and "hidden" stay on the phone.
//
// Nothing is asked of anyone until open(): the first question tells the relays this wallet's public keys, and a
// key is used only to sign or open a note, never kept.

import { create } from 'zustand';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { getStorage } from '../services/storage';
import type { ChainId, ChainNetwork } from '../services/chain/chainParams';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import {
  groupRecord,
  isPubkey,
  makeGroup,
  readGroupRecord,
  relayChain,
  type Group,
  type GroupRecord,
  type ReadGroup,
} from '../services/chain/multisig';
import { pubkeyToAddress } from '../services/chain/keys';
import { readP2shCoins, sumCoins, type CoinSums, type P2shCoins } from '../services/chain/p2sh';
import { groupsFor, publishGroup, type Mine } from '../services/nostr/groupRelay';
import { readMagicRecords, type MagicUnread } from '../services/magicRecords';
import { liveService, useLiveStore } from './liveStore';
import { writeQueue } from './writeAndFollow';

/** How many of those somebody added me to are drawn at first, and by each more(). */
export const GROUP_PAGE = 50;
const READ_AT_ONCE = 4;
/** The most characters of a name a person gives one. */
export const MAX_NAME = 40;

/** What the list needs of the open wallet: its server, its chain and its keys, the first one first. */
export interface GroupAccess {
  client: ElectrumClient;
  net: ChainNetwork;
  keys: readonly Mine[];
  /** Every key of the wallet, once it covers those of `named` that its next addresses have; null when it has none
   *  of them. Rejects when the wallet is locked or no longer the open one. */
  reach(named: readonly string[]): Promise<readonly Mine[] | null>;
}

export interface GroupBalance extends CoinSums {
  /** Outputs on the address that this wallet cannot read: not counted above, and not to be spent from here. */
  leftOut: P2shCoins['leftOut'];
}

export interface GroupRow {
  address: string;
  name: string | null;
  threshold: number;
  /** Lowercase hex, in the script's order. */
  pubkeys: string[];
  /** Those of `pubkeys` that are this wallet's. */
  myKeys: string[];
  /** Made here, found in Magic's records, or kept. Else somebody added me to it. */
  mine: boolean;
  hidden: boolean;
  /** 16 keys: what is paid into it can never be spent. */
  unpayable: boolean;
  /** Where to receive; null unless it is mine and can be spent from. */
  receiveAt: string | null;
  /** The relays do not have it yet, so the other members do not see it. */
  unpublished: boolean;
  /** null: not known. Not read yet while `loading`, could not be read after. */
  balance: GroupBalance | null;
  /** What the payments are made with; null when `unpayable`. */
  group: Group | null;
}

/** One of Magic's that is not on the list. `not-mine`: sound, with no key of this wallet in it, nor of its next
 *  addresses. `wrong`: its keys do not give its address. The rest are MagicUnread's own; a null name is Magic's
 *  whole list. `name` is the record's address; `label` is what the person called it in Magic, there for `not-mine`
 *  and `wrong` when they gave one. `wallet`, for `not-mine`: the name of the wallet of this phone that one of its
 *  keys is the first of, when there is one. */
export interface MagicGroupUnread {
  name: string | null;
  why: MagicUnread['why'] | 'not-mine' | 'wrong';
  label?: string;
  wallet?: string;
}

type Result<T = object> = ({ ok: true } & T) | { ok: false; message: string };

interface GroupListView {
  chainId: ChainId | null;
  loading: boolean;
  /** This wallet's first public key: what the others need to make a shared wallet with me. */
  myKey: string | null;
  /** Mine, shown. */
  rows: GroupRow[];
  /** Those somebody added me to: the first of `addedCount`, more() draws the next page. */
  added: GroupRow[];
  addedCount: number;
  /** Hidden, mine or not. */
  hidden: GroupRow[];
  /** null until the relays were asked this time. `unreachable`: none answered, so the lists are the phone's own,
   *  and are not all there may be. */
  relay: null | 'ok' | 'unreachable';
  magicUnread: MagicGroupUnread[];
  /** The phone could not be asked for Magic's records. */
  magicFailed: boolean;
  problem: string | null;
}

interface GroupListState extends GroupListView {
  /** `access` is the open wallet's. Call it again when the wallet or its network changes. */
  open(access?: () => Promise<GroupAccess>): Promise<void>;
  refresh(): Promise<void>;
  close(): void;
  /** Draw the next page of `added`. */
  more(): Promise<void>;
  /** Make one somebody added me to my own. */
  keep(address: string): Promise<void>;
  rename(address: string, name: string): Promise<void>;
  hide(address: string): Promise<void>;
  show(address: string): Promise<void>;
  /** What a later read of one of them found it holds (store/groupPayments.ts): shown from then on. */
  holdsNow(address: string, balance: GroupBalance): void;
  /** `pubkeys`: every member's, one of mine among them. `published` false: kept and usable, the relays not told yet. */
  make(threshold: number, pubkeys: readonly string[], name: string): Promise<Result<{ address: string; published: boolean }>>;
}

const EMPTY: GroupListView = {
  chainId: null,
  loading: false,
  myKey: null,
  rows: [],
  added: [],
  addedCount: 0,
  hidden: [],
  relay: null,
  magicUnread: [],
  magicFailed: false,
  problem: null,
};

// ---------------------------------------------------------------------------
// What this phone keeps
// ---------------------------------------------------------------------------

export interface Kept {
  /** As it is, or would be, on the relays. Read by the engine at every draw. */
  record: GroupRecord;
  /** Where it was first found. One from the relays is mine only once `kept`. */
  from: 'here' | 'magic' | 'relay';
  kept?: boolean;
  name?: string;
  hidden?: boolean;
  /** Made here and not on the relays yet. */
  unpublished?: boolean;
}

/** Made here, found in Magic's records, or kept. Else somebody added me to it. */
export const isMine = (row: Kept) => row.from !== 'relay' || !!row.kept;

/** One list a wallet and chain. A wallet is known by its first public key: the same words brought in again find
 *  the same rows. */
// A backup carries these rows: their key has its line in services/chain/backupRecords.ts.
const listKey = (chainId: string, firstKey: string) => `groupList:${chainId}:${firstKey}`;

/** Every list the phone keeps, of any wallet and chain, for a reader with no wallet open (services/alerts). */
export async function keptLists(): Promise<{ chainId: string; firstKey: string; rows: Kept[] }[]> {
  const lists = (await getStorage().keys()).flatMap((key) => {
    const [head, chainId, firstKey] = key.split(':');
    return head === 'groupList' && firstKey ? [{ key, chainId, firstKey }] : [];
  });
  return Promise.all(lists.map(async ({ key, chainId, firstKey }) => ({ chainId, firstKey, rows: await readList(key) })));
}

const inTurn = writeQueue();

async function readList(key: string): Promise<Kept[]> {
  const rows = await getStorage().get<Kept[]>(key);
  return Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object' && typeof r.record?.p2shAddress === 'string') : [];
}

function changeRows(key: string, change: (rows: Kept[]) => Kept[]): Promise<void> {
  return inTurn(async () => {
    const next = change(await readList(key));
    if (next.length) await getStorage().set(key, next);
  });
}

const at = (rows: Kept[], address: string) => rows.find((r) => r.record.p2shAddress === address);

/** Put `row` in the list in place of the one with its address, or at its end. */
function put(rows: Kept[], row: Kept): Kept[] {
  const was = at(rows, row.record.p2shAddress);
  return was ? rows.map((r) => (r === was ? row : r)) : [...rows, row];
}

const named = (name: string | undefined | null) => name?.trim().slice(0, MAX_NAME) || undefined;

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/** The list that is open: where its rows are, and what they are read with. */
interface Open {
  key: string;
  net: ChainNetwork;
  client: ElectrumClient;
  myKeys: string[];
}

/** Bumped by open(), refresh() and close(): an answer for a list that has gone changes nothing. */
let turn = 0;
let asked: (() => Promise<GroupAccess>) | null = null;
let opened: Open | null = null;
/** What the relays named this time and the engine read, by address. */
const finds = new Map<string, { record: GroupRecord; read: ReadGroup }>();
/** What the chain said of each this time, by address. */
const balances = new Map<string, GroupBalance>();
let pages = 1;

function forget() {
  opened = null;
  finds.clear();
  balances.clear();
  pages = 1;
}

const addressOf = (read: ReadGroup) => (read.kind === 'group' ? read.group.address : read.address);

function rowOf(read: ReadGroup, kept: Kept, myKeys: readonly string[]): GroupRow {
  const group = read.kind === 'group' ? read.group : null;
  const { address, threshold, pubkeys } = read.kind === 'group' ? read.group : read;
  const mine = isMine(kept);
  return {
    address,
    name: kept.name ?? null,
    threshold,
    pubkeys,
    myKeys: pubkeys.filter((key) => myKeys.includes(key)),
    mine,
    hidden: !!kept.hidden,
    unpayable: !group,
    receiveAt: mine && group ? address : null,
    unpublished: !!kept.unpublished,
    balance: balances.get(address) ?? null,
    group,
  };
}

export const walletAccess = (): Promise<GroupAccess> => liveService().channelAccess();

/** The open wallet's public keys, the first one first. Throws for one that has none, or is not Evrmore's. */
export function publicKeysOf({ net, keys }: GroupAccess): string[] {
  relayChain(net);
  if (!keys.length) throw new Error('no keys');
  return keys.map((key) => bytesToHex(key.publicKey));
}

export const NO_WALLET = 'Switch to an Evrmore wallet of yours first.';
const BAD_KEYS = 'These keys cannot make a shared wallet. It takes 2 to 15 different public keys, and no more signers than keys.';
const NOT_MINE = 'One of the keys must be yours.';
const NOT_KEPT = 'It could not be kept on this phone, so it was not made.';

export const useGroupList = create<GroupListState>((set, get) => {
  /** The lists, from what is kept, what the relays named and what the chain said this time. */
  async function draw(mine: number) {
    const list = opened;
    if (!list) return;
    const kept = await readList(list.key);
    if (turn !== mine) return;
    const rows: GroupRow[] = [];
    const added: GroupRow[] = [];
    const hidden: GroupRow[] = [];
    const onPhone = new Set<string>();
    for (const k of kept) {
      // One the engine refuses is not shown, and stays where it is.
      const read = readGroupRecord(k.record, list.myKeys, list.net);
      if (!read) continue;
      const row = rowOf(read, k, list.myKeys);
      onPhone.add(row.address);
      (row.hidden ? hidden : row.mine ? rows : added).push(row);
    }
    const fresh = [...finds.values()].filter((f) => !onPhone.has(addressOf(f.read)));
    const addedCount = added.length + fresh.length;
    const most = pages * GROUP_PAGE;
    for (const f of fresh) {
      if (added.length >= most) break;
      added.push(rowOf(f.read, { record: f.record, from: 'relay' }, list.myKeys));
    }
    set({ rows, added: added.slice(0, most), addedCount, hidden });
  }

  /** What the chain holds for each of `rows` that is mine and has a script. */
  async function readBalances(list: Open, mine: number, rows: readonly GroupRow[]) {
    const queue = rows.flatMap((r) => (r.mine && r.group ? [r.group] : []));
    if (!queue.length) return;
    const next = async (): Promise<void> => {
      const group = queue.shift();
      if (!group || turn !== mine) return;
      try {
        const { coins, leftOut } = await readP2shCoins(list.client, group.script, list.net);
        if (turn === mine) balances.set(group.address, { ...sumCoins(coins), leftOut });
      } catch {
        // Not known, which is not nothing.
        if (turn === mine) balances.delete(group.address);
      }
      return next();
    };
    await Promise.all(Array.from({ length: READ_AT_ONCE }, next));
    await draw(mine);
  }

  /** For Magic's that are not the open wallet's: the wallet of this phone a key is of, and what the others keep
   *  already. From what is stored and listed in the open, so that no wallet is unlocked and no relay asked. */
  async function otherWallets(list: Open) {
    const { wallets } = useLiveStore.getState();
    // The chain is in the address: a key's address on this one is no wallet's of another, and no address another
    // chain's list keeps is one of this chain.
    const walletOf = (key: string) => {
      const address = pubkeyToAddress(hexToBytes(key), list.net);
      return wallets.find((w) => w.address === address);
    };
    // A list that cannot be read silences nothing. Nor does one of a wallet that is gone from the phone.
    const lists = await keptLists().catch(() => []);
    const kept = new Set(
      lists
        .filter((l) => l.firstKey !== list.myKeys[0] && isPubkey(l.firstKey) && walletOf(l.firstKey))
        .flatMap((l) => l.rows.map((r) => r.record.p2shAddress)),
    );
    return { walletOf, kept };
  }

  /** Magic gave out the key of the first address nothing was paid to, one this wallet does not count as its own
   *  yet: what names one makes it so. For Magic's records and the rows that are mine alone: with one only found,
   *  anyone could make this wallet grow. False: it could not be looked for. */
  async function reachKeys(list: Open, access: GroupAccess, records: readonly GroupRecord[]): Promise<boolean> {
    const strange = records.filter((r) => !readGroupRecord(r, list.myKeys, list.net) && readGroupRecord(r, r.participantPubkeys, list.net));
    if (!strange.length) return true;
    try {
      const keys = await access.reach(strange.flatMap((r) => r.participantPubkeys.map((key) => key.toLowerCase())));
      if (keys) {
        access.keys = keys;
        list.myKeys = publicKeysOf(access);
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Magic's shared wallets of this chain, onto the phone. Its name and "hidden" come over with one the first
   *  time it is written; after that the phone's own stand. */
  async function takeMagic(list: Open, access: GroupAccess, mine: number) {
    const magic = await readMagicRecords().catch(() => null);
    const records = (magic?.multisigs ?? [])
      .filter((m) => m.chainId === list.net.chainId)
      .map((m) => ({
        ...m,
        record: {
          blockchain: relayChain(list.net),
          p2shAddress: m.address,
          threshold: m.threshold,
          participantPubkeys: m.participantPubkeys,
          proposerPubkey: '',
          createdAt: m.createdAt,
        } as GroupRecord,
      }));
    // The rows too: a backup may bring one of mine to a wallet that has fewer addresses here than where it was made.
    const own = (await readList(list.key)).filter(isMine);
    const looked = await reachKeys(list, access, [...own, ...records].map((r) => r.record));
    if (!magic) {
      if (turn === mine) set({ magicFailed: true });
      return;
    }
    const others = await otherWallets(list);
    if (turn !== mine) return;
    const unread: MagicGroupUnread[] = magic.unread
      .filter((u) => u.kind === 'multisig' && u.chainId === list.net.chainId)
      .map(({ name, why }) => ({ name, why }));
    const theirs: Kept[] = [];
    for (const { record, ...m } of records) {
      // Magic keeps none: the first of my keys in it, as Magic names one when it makes a group.
      record.proposerPubkey = m.participantPubkeys.find((key) => list.myKeys.includes(key.toLowerCase())) ?? '';
      if (readGroupRecord(record, list.myKeys, list.net)) {
        theirs.push({ record, from: 'magic', name: named(m.label), hidden: m.hidden || undefined });
      } else if (!readGroupRecord(record, m.participantPubkeys, list.net)) {
        unread.push({ name: m.address, why: 'wrong', label: named(m.label) });
      } else if (looked && !m.hidden && !others.kept.has(m.address)) {
        // Not one the person hid, and not one another wallet's list has: there it is found already.
        const wallet = m.participantPubkeys.map(others.walletOf).find(Boolean)?.name;
        unread.push({ name: m.address, why: 'not-mine', label: named(m.label), wallet });
      }
    }
    let written = true;
    if (theirs.length) {
      await changeRows(list.key, (rows) => {
        let next = rows;
        for (const row of theirs) {
          const was = at(next, row.record.p2shAddress);
          if (!was) next = [...next, row];
          else if (was.from === 'relay') next = put(next, { ...was, from: 'magic' });
        }
        return next;
      }).catch(() => (written = false));
    }
    if (turn === mine) set({ magicUnread: unread, magicFailed: !written || !looked });
  }

  /** Give the relays a group of mine with the keys `by` gives, or with none when they name it already; true once
   *  they have it and the phone knows. */
  async function tell(list: Open, record: GroupRecord, by?: () => Promise<readonly Mine[]>): Promise<boolean> {
    try {
      if (by) await publishGroup(record, await by());
      await changeRows(list.key, (rows) => rows.map((r) => (r.record.p2shAddress === record.p2shAddress ? { ...r, unpublished: undefined } : r)));
      return true;
    } catch {
      return false;
    }
  }

  async function load(mine: number) {
    set({ loading: true, problem: null });
    let list: Open;
    // For this load's own calls: no key is kept past it.
    let access: GroupAccess;
    try {
      access = await asked!();
      const { client, net } = access;
      if (turn !== mine) return;
      const myKeys = publicKeysOf(access);
      list = { key: listKey(net.chainId, myKeys[0]), net, client, myKeys };
    } catch {
      // Locked, not a wallet of this kind, or not Evrmore.
      if (turn !== mine) return;
      forget();
      set({ ...EMPTY, problem: NO_WALLET });
      return;
    }
    if (opened && opened.key !== list.key) {
      forget();
      set({ ...EMPTY, loading: true });
    }
    opened = list;
    set({ chainId: list.net.chainId, myKey: list.myKeys[0] });
    await draw(mine);

    await takeMagic(list, access, mine);
    if (turn !== mine) return;
    await draw(mine);

    // One question, for all my keys.
    let relay: GroupListView['relay'] = 'ok';
    let answer: GroupRecord[] = [];
    try {
      answer = await groupsFor(access.keys);
    } catch {
      relay = 'unreachable';
    }
    if (turn !== mine) return;
    if (relay === 'ok') {
      finds.clear();
      for (const record of answer) {
        const read = readGroupRecord(record, list.myKeys, list.net);
        if (read) finds.set(addressOf(read), { record, read });
      }
    }
    set({ relay });
    await draw(mine);
    if (turn !== mine) return;

    await readBalances(list, mine, get().rows);
    if (turn !== mine) return;
    set({ loading: false });
    // Last, so that a relay slow to take what it is told holds nothing back.
    if (relay === 'ok') await tellAgain(list, mine, access.keys);
  }

  /** What is mine and the relays did not name is told them; what they name is seen by the others. */
  async function tellAgain(list: Open, mine: number, keys: readonly Mine[]) {
    for (const k of await readList(list.key)) {
      if (turn !== mine) return;
      const read = readGroupRecord(k.record, list.myKeys, list.net);
      if (!read) continue;
      const onRelays = finds.has(addressOf(read));
      if (onRelays ? k.unpublished : isMine(k) && !k.hidden) await tell(list, k.record, onRelays ? undefined : async () => keys);
    }
    await draw(mine);
  }

  /** Change the row of `address` on the phone. One the relays named, and the phone does not have, is written. */
  async function change(address: string, how: (row: Kept) => Kept) {
    const list = opened;
    if (!list) return;
    const find = finds.get(address);
    await changeRows(list.key, (rows) => {
      const was = at(rows, address) ?? (find ? { record: find.record, from: 'relay' as const } : undefined);
      return was ? put(rows, how(was)) : rows;
    });
    if (opened !== list) return;
    await draw(turn);
    await readBalances(list, turn, get().rows.filter((r) => r.address === address && !r.balance));
  }

  return {
    ...EMPTY,

    async open(access = walletAccess) {
      const mine = ++turn;
      asked = access;
      forget();
      set({ ...EMPTY });
      await load(mine);
    },

    async refresh() {
      if (asked) await load(++turn);
    },

    close() {
      turn++;
      asked = null;
      forget();
      set({ ...EMPTY });
    },

    async more() {
      pages++;
      await draw(turn);
    },

    keep: (address) => change(address, (row) => ({ ...row, kept: true })),
    rename: (address, name) => change(address, (row) => ({ ...row, name: named(name) })),
    hide: (address) => change(address, (row) => ({ ...row, hidden: true })),
    show: (address) => change(address, (row) => ({ ...row, hidden: undefined })),

    holdsNow(address, balance) {
      if (!opened) return;
      balances.set(address, balance);
      void draw(turn);
    },

    async make(threshold, pubkeys, name) {
      const list = opened;
      if (!list) return { ok: false, message: NO_WALLET };
      const keys = pubkeys.map((key) => key.trim().toLowerCase());
      const proposer = keys.find((key) => list.myKeys.includes(key));
      if (!proposer) return { ok: false, message: NOT_MINE };
      let group: Group;
      try {
        group = makeGroup(threshold, keys, list.net);
      } catch {
        return { ok: false, message: BAD_KEYS };
      }
      // On the phone before anyone is told. One already here stays as it is, and is mine.
      let row: Kept = { record: groupRecord(group, proposer, new Date(), list.net), from: 'here', name: named(name), unpublished: true };
      try {
        await changeRows(list.key, (rows) => {
          const was = at(rows, group.address);
          if (was) row = { ...was, from: 'here', name: named(name) ?? was.name, hidden: undefined };
          return put(rows, row);
        });
      } catch {
        return { ok: false, message: NOT_KEPT };
      }
      const published = !row.unpublished || (await tell(list, row.record, async () => (await asked!()).keys));
      if (opened === list) {
        await draw(turn);
        await readBalances(list, turn, get().rows.filter((r) => r.address === group.address));
      }
      return { ok: true, address: group.address, published };
    },
  };
});
