// The list of shared wallets (Safe) on one network, adding one by its address and making a new one. One shared
// wallet's own payments are store/safePayments.ts.
//
// Safe's service only names addresses: each is read from the chain (evm/safeChain.ts), and is shown only when the
// chain says this account is an owner. Even then it is not the person's own: anyone can make one that names them. A
// row is theirs (`added`) once they added it by its address, made it here or kept it. The service is asked when the
// list opens and when the person asks again, never on a timer. What this phone found, was given or made is kept, so
// the list stands when the service does not.
//
// A new one is kept, with what was asked, its transaction and when it was sent, before the node is waited for: an app
// closed meanwhile finds it again, and knows how long it has been.
//
// Everything EVM is reached through loadEvmModules() (the build flag). The type-only imports are erased at compile time.

import { create } from 'zustand';
import { loadEvmModules } from '../services/chain/engine';
import { getStorage } from '../services/storage';
import type { SafeState } from '../services/chain/evm/safeChain';
import { evmProviderFor } from './evmBalances';
import { planEvmCall, type EvmCallPlan } from './evmCall';
import { loadEvmChainInfos, evmExplorerTxUrl, type EvmChainInfo } from './evmChains';
import { broadcastEvmPlan, EvmSendError } from './evmSend';
import { followEvmBroadcast, liveEvmNonces, liveService } from './liveStore';
import { safeSigner, sameAddress } from './safePayments';

/** Between two looks for a new wallet's receipt, and how long they go on. */
const FOLLOW_EVERY_MS = 3_000;
const FOLLOW_FOR_MS = 5 * 60_000;
/** Shared wallets read from the network at once. */
const READ_AT_ONCE = 4;
const MAX_NAME = 40;

/** What a person should know before relying on one. */
export type SafeWarning = 'too-old' | 'module' | 'guard' | 'handler';

export interface SafeRow {
  address: string;
  name: string | null;
  /** The person added it by its address, made it here or kept it. False: only Safe's service named it. */
  added: boolean;
  /** The account is one of its owners, as the chain last said. */
  owner: boolean;
  threshold: number;
  owners: number;
  /** False when the network did not answer for it now: what is said is from before. */
  checked: boolean;
  warnings: SafeWarning[];
}

/** What is at a typed address, before it is put on the list. */
export interface SafeFound {
  chainKey: string;
  address: string;
  owner: boolean;
  ownerList: string[];
  threshold: number;
  warnings: SafeWarning[];
  /** It is on the person's own list already. */
  listed: boolean;
}

/** What the confirm step of a new shared wallet is drawn from and what is sent. */
export interface NewSafeQuote {
  chainKey: string;
  account: string;
  owners: string[];
  threshold: number;
  /** Where the factory will make it. Not to be paid into before it is read back. */
  address: string;
  plan: EvmCallPlan;
}

export type MakingKind = 'pending' | 'made' | 'wrong' | 'failed';

/** A new shared wallet sent from this phone, until the person has seen how it ended. */
export interface Making {
  chainKey: string;
  network: string;
  txid: string;
  explorerUrl: string;
  /** Where it is, as the chain made it and it was read back. Null until then: nothing is to be paid into before. */
  address: string | null;
  name: string | null;
  kind: MakingKind;
  /** Still pending FOLLOW_FOR_MS after it was sent: looked at again only on a refresh. */
  late: boolean;
}

type Result<T = object> = ({ ok: true } & T) | { ok: false; message: string };

interface SafeListView {
  chainKey: string | null;
  chain: EvmChainInfo | null;
  loading: boolean;
  rows: SafeRow[];
  /** Why Safe's service did not give its list. */
  note: string | null;
  /** The service holds more than it gave, or gave rows that cannot be read. */
  partial: boolean;
  /** Named by the service and not read from the network, so not shown. */
  unchecked: number;
  problem: string | null;
  making: Making[];
}

interface SafeListState extends SafeListView {
  open(chainKey: string): Promise<void>;
  refresh(): Promise<void>;
  close(): void;
  /** False for what is not an address, and for one whose mixed capitals do not add up: a typo. */
  isAddress(text: string): boolean;
  check(text: string): Promise<Result<{ found: SafeFound }>>;
  add(found: SafeFound, name: string): Promise<void>;
  /** Make one that only the service named the person's own. */
  keep(address: string): Promise<void>;
  rename(address: string, name: string): Promise<void>;
  /** Stop showing it. The wallet and what it holds are untouched. */
  remove(address: string): Promise<void>;
  quote(owners: readonly string[], threshold: number): Promise<Result<{ quote: NewSafeQuote }>>;
  /** `note` says so when the node did not answer and it may or may not be on its way. */
  make(quote: NewSafeQuote, name: string): Promise<Result<{ note: string | null }>>;
  dismiss(txid: string): Promise<void>;
}

const EMPTY: SafeListView = {
  chainKey: null,
  chain: null,
  loading: false,
  rows: [],
  note: null,
  partial: false,
  unchecked: 0,
  problem: null,
  making: [],
};

// ---------------------------------------------------------------------------
// What this phone keeps
// ---------------------------------------------------------------------------

export interface Kept {
  address: string;
  name?: string;
  /** Added by address, made here or kept: shown whichever account is open. One only found is shown to its owners. */
  added?: boolean;
  /** Taken off the list, and stays off though the service still names it. */
  hidden?: boolean;
  /** As the chain last said. */
  owners: string[];
  threshold: number;
}

export interface Pending {
  chainKey: string;
  txid: string;
  /** Where the factory said it would be; once `done` is 'made', where it was read back. */
  address: string;
  owners: string[];
  threshold: number;
  name?: string;
  /** When it was sent, in ms. One kept before this was written has none, and is taken as late. */
  at?: number;
  /** How it ended, once it has. */
  done?: Exclude<MakingKind, 'pending'>;
}

// A backup carries these rows: each key has its line in services/chain/backupRecords.ts.
const listKey = (chainKey: string) => `safeList:${chainKey}`;
const PENDING_KEY = 'safeNew';

// One write after another: each reads what the one before wrote.
let writing: Promise<unknown> = Promise.resolve();

async function readRows<T>(key: string): Promise<T[]> {
  const rows = await getStorage().get<T[]>(key);
  return Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
}

function changeRows<T>(key: string, change: (rows: T[]) => T[]): Promise<void> {
  const done = writing.then(async () => {
    const next = change(await readRows<T>(key));
    if (next.length) await getStorage().set(key, next);
    else await getStorage().remove(key);
  });
  writing = done.catch(() => undefined);
  return done;
}

const readList = async (chainKey: string) =>
  (await readRows<Kept>(listKey(chainKey))).filter((k) => typeof k.address === 'string' && Array.isArray(k.owners));

/** Put `row` in the list in place of the one with its address, or at its end. */
function put(rows: Kept[], row: Kept): Kept[] {
  const at = rows.findIndex((r) => sameAddress(r.address, row.address));
  return at < 0 ? [...rows, row] : rows.map((r, i) => (i === at ? row : r));
}

const named = (name: string | undefined) => name?.trim().slice(0, MAX_NAME) || undefined;

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/** Bumped by open() and close(): an answer for a list that has gone changes nothing. */
let turn = 0;
/** What the chain said of each this time, by lower-case address. */
const reads = new Map<string, SafeState>();
const following = new Set<string>();
/** The engine, once the list has loaded it, for what is checked at a tap. */
let loaded: Awaited<ReturnType<typeof loadEvmModules>> = null;

function warningsOf(safe: SafeState): SafeWarning[] {
  const out: SafeWarning[] = [];
  if (!safe.version) out.push('too-old');
  if (safe.modules.length) out.push('module');
  if (safe.guard) out.push('guard');
  if (safe.foreignHandler) out.push('handler');
  return out;
}

const among = (owners: readonly string[], account: string | null) => !!account && owners.some((o) => sameAddress(o, account));

async function engine(chainKey: string) {
  const evm = await loadEvmModules();
  const provider = await evmProviderFor(chainKey);
  if (!evm || !provider || provider.chain.key !== chainKey) throw new Error('This build of Satori GO cannot reach that network.');
  return { evm, provider, rpc: provider.rpc };
}

const NO_ACCOUNT = 'Switch to an Ethereum-type account of yours first.';
const UNREAD = 'It could not be read from the network. Check your connection and try again.';
const NOT_HERE = 'Shared wallets are not on this network.';
const UNKEPT = 'The list could not be read whole: this phone could not keep or read what it holds. Refresh to try again.';
const UNANSWERED =
  'The network did not answer when it was sent, so it is not known yet whether it went. It is looked for here. If it never arrives, nothing was made and no fee was paid.';
const PROBLEMS = {
  owner: 'One of the owners is not an address that can own it.',
  duplicate: 'An owner is on the list twice.',
  threshold: 'Choose how many must sign: at least 1, and no more than the number of owners.',
};

/** Said of 0x and 40 letters and numbers whose capitals do not add up. */
export const ADDRESS_TYPO = 'That address has a typo: its capital letters do not add up. Copy it again.';

const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : String(err));

export const useSafeList = create<SafeListState>((set, get) => {
  /** The rows, from what is kept and what the chain said this time. */
  async function draw(mine: number) {
    const { chainKey } = get();
    if (!chainKey) return;
    const account = safeSigner();
    const kept = await readList(chainKey);
    if (turn !== mine) return;
    const rows = kept
      .filter((k) => !k.hidden && (k.added || among(k.owners, account)))
      .map((k): SafeRow => {
        const read = reads.get(k.address.toLowerCase());
        const owners = read?.owners ?? k.owners;
        return {
          address: k.address,
          name: k.name ?? null,
          added: !!k.added,
          owner: among(owners, account),
          threshold: read?.threshold ?? k.threshold,
          owners: owners.length,
          checked: !!read,
          warnings: read ? warningsOf(read) : [],
        };
      });
    set({ rows });
  }

  /** Whatever fails, loading ends and the person is told. */
  async function load(chainKey: string, mine: number) {
    set({ loading: true, problem: null });
    try {
      await gather(chainKey, mine);
    } catch {
      if (turn === mine) set({ problem: UNKEPT });
    }
    if (turn === mine) set({ loading: false });
  }

  async function gather(chainKey: string, mine: number) {
    const chain = (await loadEvmChainInfos()).find((c) => c.key === chainKey) ?? null;
    const evm = await loadEvmModules();
    loaded = evm;
    if (turn !== mine) return;
    if (!chain || !evm || !evm.SAFE_CHAINS[chainKey]) {
      set({ problem: NOT_HERE });
      return;
    }
    set({ chain });
    await draw(mine);
    for (const p of await readRows<Pending>(PENDING_KEY)) follow(p, mine);

    const account = safeSigner();
    const answer = account ? await evm.safesOwnedBy(chainKey, account) : null;
    const theirs = answer?.ok ? answer.safes : [];
    if (turn !== mine) return;
    set({
      note: answer && !answer.ok ? answer.message : null,
      partial: !!answer?.ok && (answer.more || answer.leftOut > 0),
    });

    const kept = await readList(chainKey);
    const wanted = new Map<string, string>();
    for (const k of kept) if (!k.hidden && (k.added || among(k.owners, account))) wanted.set(k.address.toLowerCase(), k.address);
    for (const a of theirs) {
      if (!kept.some((k) => k.hidden && sameAddress(k.address, a))) wanted.set(a.toLowerCase(), a);
    }

    const queue = [...wanted.values()];
    const found: SafeState[] = [];
    let unchecked = 0;
    const next = async (): Promise<void> => {
      const address = queue.shift();
      if (address === undefined || turn !== mine) return;
      try {
        const { rpc } = await engine(chainKey);
        const read = await evm.readSafe(rpc, address);
        // Nothing, or no Safe, at an address the service named: not shown. One already kept stays as it was.
        if (typeof read !== 'string') found.push(read);
      } catch {
        if (!kept.some((k) => sameAddress(k.address, address))) unchecked++;
      }
      return next();
    };
    await Promise.all(Array.from({ length: READ_AT_ONCE }, next));
    if (turn !== mine) return;

    // Only what answered now: one the network was silent for is drawn as it was kept, and not as checked.
    for (const asked of wanted.keys()) reads.delete(asked);
    for (const safe of found) reads.set(safe.address.toLowerCase(), safe);
    await changeRows<Kept>(listKey(chainKey), (rows) =>
      found.reduce((list, safe) => {
        const was = list.find((k) => sameAddress(k.address, safe.address));
        // Only found, and no longer this account's: forgotten. It may be another account's here: then kept.
        if (!was?.added && !among(safe.owners, account)) {
          return was && !among(was.owners, account) ? list : list.filter((k) => k !== was);
        }
        return put(list, { ...was, address: safe.address, owners: safe.owners, threshold: safe.threshold });
      }, rows),
    );
    await draw(mine);
    if (turn === mine) set({ unchecked });
  }

  /** `madeAt` is the address read back from the chain, of one that is made. */
  function show(p: Pending, mine: number, kind: MakingKind, late: boolean, chain: EvmChainInfo, madeAt: string | null = null) {
    if (turn !== mine) return;
    const row: Making = {
      chainKey: p.chainKey,
      network: chain.displayName,
      txid: p.txid,
      explorerUrl: evmExplorerTxUrl(chain, p.txid),
      address: madeAt,
      name: p.name ?? null,
      kind,
      late,
    };
    set((s) => ({ making: [...s.making.filter((m) => m.txid !== p.txid), row] }));
  }

  /** Watch a new one until the chain has said how it ended. */
  function follow(p: Pending, mine: number) {
    if (following.has(p.txid)) return;
    following.add(p.txid);
    // From when it was sent, not from when the list began to look: the list goes with every lock of the wallet.
    const overdue = () => Date.now() - (p.at ?? 0) >= FOLLOW_FOR_MS;
    const look = async () => {
      const chain = (await loadEvmChainInfos()).find((c) => c.key === p.chainKey);
      if (!chain || turn !== mine || !following.has(p.txid)) return;
      if (p.done) {
        show(p, mine, p.done, false, chain, p.done === 'made' ? p.address : null);
        return;
      }
      // Told as it was kept before the node is asked: a late one is late at once, however slow the node.
      if (!get().making.some((m) => m.txid === p.txid)) show(p, mine, 'pending', overdue(), chain);
      let outcome: { kind: MakingKind; safe?: SafeState } = { kind: 'pending' };
      try {
        const { evm, rpc } = await engine(p.chainKey);
        outcome = await evm.newSafeOutcome(rpc, p.txid, p.owners, p.threshold);
      } catch {
        // An unreachable node is no reason to stop looking.
      }
      if (turn !== mine || !following.has(p.txid)) return;
      const { kind, safe } = outcome;
      const late = kind === 'pending' && overdue();
      if (kind === 'pending') {
        show(p, mine, kind, late, chain);
        // Late: no more looks by itself, and a refresh follows it again.
        if (late) following.delete(p.txid);
        else setTimeout(() => void look(), FOLLOW_EVERY_MS);
        return;
      }
      if (kind === 'made' && safe) {
        // Made here, so shown to every account. The list may have it already, from the service.
        await changeRows<Kept>(listKey(p.chainKey), (rows) => {
          const was = rows.find((k) => sameAddress(k.address, safe.address));
          const name = was?.name ?? p.name;
          return put(rows, { ...was, address: safe.address, name, added: true, owners: safe.owners, threshold: safe.threshold });
        });
        if (get().chainKey === p.chainKey) {
          reads.set(safe.address.toLowerCase(), safe);
          await draw(mine);
        }
      }
      const madeAt = kind === 'made' && safe ? safe.address : null;
      await changeRows<Pending>(PENDING_KEY, (rows) =>
        rows.map((r) => (r.txid === p.txid ? { ...r, done: kind, ...(madeAt ? { address: madeAt } : {}) } : r)),
      );
      show(p, mine, kind, false, chain, madeAt);
    };
    void look();
  }

  function start(chainKey: string | null) {
    turn++;
    reads.clear();
    following.clear();
    set({ ...EMPTY, chainKey });
    return turn;
  }

  return {
    ...EMPTY,

    async open(chainKey) {
      await load(chainKey, start(chainKey));
    },

    async refresh() {
      const { chainKey, loading } = get();
      if (chainKey && !loading) await load(chainKey, turn);
    },

    close() {
      start(null);
    },

    isAddress: (text) => !!loaded?.isEvmAddress(text),

    async check(text) {
      const { chainKey, chain } = get();
      const evm = await loadEvmModules();
      if (!chainKey || !chain || !evm) return { ok: false, message: NOT_HERE };
      let address = text.trim();
      // Safe's own app copies an address with its network's short name before it.
      const prefixed = /^([a-z0-9-]+):(0x[0-9a-fA-F]{40})$/i.exec(address);
      if (prefixed) {
        if (prefixed[1].toLowerCase() !== evm.SAFE_CHAINS[chainKey].service) {
          return { ok: false, message: `This address is written for another network, not ${chain.displayName}. Switch the wallet to that network first.` };
        }
        address = prefixed[2];
      }
      if (!evm.isEvmAddress(address)) {
        const shaped = /^0x[0-9a-fA-F]{40}$/.test(address);
        return { ok: false, message: shaped ? ADDRESS_TYPO : 'That is not an address. It is 0x followed by 40 letters and numbers: copy it again.' };
      }
      try {
        const { rpc } = await engine(chainKey);
        const read = await evm.readSafe(rpc, address);
        if (read === 'no-contract') {
          return { ok: false, message: `There is nothing at this address on ${chain.displayName}. If it is on another network, switch to that network first.` };
        }
        if (read === 'not-a-safe') return { ok: false, message: 'What is at this address is not a shared wallet this app knows.' };
        reads.set(read.address.toLowerCase(), read);
        return {
          ok: true,
          found: {
            chainKey,
            address: read.address,
            owner: among(read.owners, safeSigner()),
            ownerList: read.owners,
            threshold: read.threshold,
            warnings: warningsOf(read),
            listed: get().rows.some((r) => r.added && sameAddress(r.address, read.address)),
          },
        };
      } catch {
        return { ok: false, message: UNREAD };
      }
    },

    async add(found, name) {
      const mine = turn;
      await changeRows<Kept>(listKey(found.chainKey), (rows) => {
        const was = rows.find((k) => sameAddress(k.address, found.address));
        return put(rows, {
          address: found.address,
          name: named(name) ?? was?.name,
          added: true,
          owners: found.ownerList,
          threshold: found.threshold,
        });
      });
      await draw(mine);
    },

    async keep(address) {
      const { chainKey } = get();
      if (!chainKey) return;
      await changeRows<Kept>(listKey(chainKey), (rows) =>
        rows.map((k) => (sameAddress(k.address, address) ? { ...k, added: true } : k)),
      );
      await draw(turn);
    },

    async rename(address, name) {
      const { chainKey } = get();
      if (!chainKey) return;
      await changeRows<Kept>(listKey(chainKey), (rows) =>
        rows.map((k) => (sameAddress(k.address, address) ? { ...k, name: named(name) } : k)),
      );
      await draw(turn);
    },

    async remove(address) {
      const { chainKey } = get();
      if (!chainKey) return;
      await changeRows<Kept>(listKey(chainKey), (rows) =>
        rows.map((k) => (sameAddress(k.address, address) ? { ...k, hidden: true } : k)),
      );
      await draw(turn);
    },

    async quote(owners, threshold) {
      const { chainKey, chain } = get();
      const account = safeSigner();
      if (!chainKey || !chain) return { ok: false, message: NOT_HERE };
      if (!account) return { ok: false, message: NO_ACCOUNT };
      if (!owners.length) return { ok: false, message: 'Add at least one owner.' };
      try {
        const { evm, rpc, provider } = await engine(chainKey);
        const bad = owners.find((o) => !evm.isEvmAddress(o));
        if (bad !== undefined) {
          return { ok: false, message: `This owner is not an address, or has a typo in its capital letters: ${bad}. Take it off and copy it again.` };
        }
        const list = owners.map((o) => evm.normalizeEvmAddress(o));
        const problem = evm.newSafeProblem(list, threshold);
        if (problem) return { ok: false, message: PROBLEMS[problem] };
        const call = evm.newSafeCall(chainKey, list, threshold);
        const address = await evm.predictNewSafe(rpc, account, call);
        const balance = BigInt(await rpc.call<string>('eth_getBalance', [account, 'latest']));
        const plan = await planEvmCall({
          provider,
          chain,
          from: account,
          nativeBalanceBase: balance,
          input: { to: call.to, data: call.data, value: call.value, description: 'Make a shared wallet' },
        });
        return { ok: true, quote: { chainKey, account, owners: list, threshold, address, plan } };
      } catch (err) {
        return { ok: false, message: messageOf(err) };
      }
    },

    async make(quote, name) {
      const account = safeSigner();
      if (!account || !sameAddress(account, quote.account)) {
        return { ok: false, message: 'The account changed since this was drawn. Check it again.' };
      }
      if (quote.plan.capRefusal) return { ok: false, message: quote.plan.capRefusal };
      const mine = turn;
      const record: Pending = {
        chainKey: quote.chainKey,
        txid: '',
        address: quote.address,
        owners: quote.owners,
        threshold: quote.threshold,
        name: named(name),
      };
      let kept: Promise<unknown> = Promise.resolve();
      try {
        const { evm, provider } = await engine(quote.chainKey);
        const sent = await broadcastEvmPlan({
          provider,
          plan: quote.plan,
          nonces: liveEvmNonces(evm),
          sign: (request) => {
            const signed = liveService().signEvmTransaction(request);
            record.txid = signed.hash;
            record.at = Date.now();
            // Written before the node is given the bytes: closed from here on, the app still finds it.
            kept = changeRows<Pending>(PENDING_KEY, (rows) => [...rows, { ...record }]).catch(() => undefined);
            return signed;
          },
          // The person pressed the button on a priced call: that is the arming act.
          allowBroadcast: true,
        });
        // Nothing was signed now: it is the very transaction of an earlier press whose answer was lost, and it went.
        if (!record.txid) {
          record.txid = sent.txid;
          kept = changeRows<Pending>(PENDING_KEY, (rows) => {
            const was = rows.find((r) => r.txid === sent.txid);
            // Timed from that press.
            record.at = was ? was.at : Date.now();
            return was ? rows : [...rows, { ...record }];
          });
        }
      } catch (err) {
        await kept;
        // Signed and not plainly refused: it may be on its way, so it is followed.
        const refused = err instanceof EvmSendError && err.code === 'broadcast-failed';
        if (record.txid && !refused) {
          follow(record, mine);
          // The send path's own words for this speak of pressing its button again, which is not on the list.
          return { ok: true, note: err instanceof EvmSendError && err.code === 'maybe-sent' ? UNANSWERED : messageOf(err) };
        }
        if (record.txid) await changeRows<Pending>(PENDING_KEY, (rows) => rows.filter((r) => r.txid !== record.txid));
        return { ok: false, message: messageOf(err) };
      }
      await kept;
      followEvmBroadcast(quote.chainKey, record.txid);
      follow(record, mine);
      return { ok: true, note: null };
    },

    async dismiss(txid) {
      following.delete(txid);
      await changeRows<Pending>(PENDING_KEY, (rows) => rows.filter((r) => r.txid !== txid));
      set((s) => ({ making: s.making.filter((m) => m.txid !== txid) }));
    },
  };
});
