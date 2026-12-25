// One run of the check: every account of the watch list is read, what is new is
// worked out, and each account is reported as soon as it is read. Chains are read
// side by side, so that one that is down or slow holds up no other. An account
// that could not be read is told nothing: its state stays as it was, with when it
// was tried. One refused for speed is asked again later in the same run. A run has
// an end: what it did not reach is where the next one begins.
//
// A shared wallet's payments are one more kind of account here, with its own
// reader and words, and the payment channels that pay a wallet another. A
// multisig one is told from the Nostr relays: that another member signed. So
// is a channel: that its payer wrote of it. On an EVM
// chain, which payments wait comes from Safe's service, which is asked of one
// shared wallet only every few hours.
//
// A channel that pays a wallet is one more account beside: whether its money is
// to be claimed before the lock ends. Far from that end it is read once a day.

import { loadEvmModules } from '../chain/engine';
import { createElectrumClient } from '../chain/electrumClient';
import type { ElectrumClient } from '../chain/electrumTypes';
import type { EvmRpcClient } from '../chain/evm/rpc';
import { nebRpc, type NebRpc } from '../chain/neb/rpc';
import { parseServerUrl, withGatewayBridge } from '../chain/network';
import { taoRpc, type TaoRpc } from '../chain/substrate/rpc';
import { zcashRpc, type ZcashRpc } from '../chain/zcash/rpc';
import { GATEWAY_CLIENT_TOKEN, gatewayUrl } from '../gateway';
import { readNotes } from '../nostr/relays';
import { loadEvmChainInfos } from '../../store/evmChains';
import { indexerFor } from '../../store/evmHistory';
import { TAO_CHAIN } from '../../store/taoChain';
import { readChannel } from './read/channel';
import { readClaim } from './read/claim';
import { readElectrum } from './read/electrum';
import { readEvm, type EvmSource } from './read/evm';
import { readGroup } from './read/group';
import { readNeb } from './read/neb';
import { readSafeWallet, type SafeList } from './read/safe';
import { readTao } from './read/tao';
import type { Read, ReadContext } from './read/types';
import { readZcash } from './read/zcash';
import { advance, markSeen, type AccountState, type Shown } from './rule';
import type { Watch, WatchAccount } from './watch';
import { alertsFor, type Alert } from './words';

/** An account's state as it is kept: with when it was last read, when it was
 *  last tried and not read, and for a shared wallet on an EVM chain when Safe's
 *  service was last asked. One that has had no first look holds these alone. */
export type Kept = (AccountState | { kind?: never }) & { at?: number; tried?: number; asked?: number };

/** What was already told or seen, one entry per account key. */
export type CheckState = Record<string, Kept>;

/** `failed`: the account could not be read. There is nothing to tell, and its state is only kept. */
export type Report = (accountKey: string, alerts: Alert[], accountState: Kept, failed?: boolean) => Promise<void>;

/** The servers, as the open app reaches them. */
export interface Servers {
  electrum(account: Pick<WatchAccount, 'chain' | 'servers'>): ElectrumClient;
  zcash(): ZcashRpc;
  neb(): NebRpc;
  tao(): TaoRpc;
  evm(chainKey: string): Promise<EvmSource>;
  /** An EVM chain's node, for a shared wallet there. Safe's service is asked as
   *  the screen asks it. */
  node(chainKey: string): Promise<EvmRpcClient>;
  /** The Nostr relays' notes. */
  notes: typeof readNotes;
}

/** The EVM engine and a chain's node, as the open app reaches it. */
async function evmNode(chainKey: string) {
  const evm = await loadEvmModules();
  const chain = evm?.evmChainByKey(chainKey);
  if (!evm || !chain) throw new Error('this build has no such EVM chain');
  return { evm, chain, rpc: evm.createEvmRpcClient(chain, { endpoints: evm.evmRpcEndpoints(chain) }) };
}

export const liveServers: Servers = {
  electrum(account) {
    // The person's own servers where they made a list, as the open app does.
    const own = (account.servers ?? []).map(parseServerUrl).filter((e) => e !== null);
    return createElectrumClient(own.length ? withGatewayBridge(own, account.chain) : undefined, {
      chainId: account.chain,
      connectTimeoutMs: 10_000,
      requestTimeoutMs: 20_000,
    });
  },
  zcash: () => zcashRpc(gatewayUrl(), GATEWAY_CLIENT_TOKEN),
  neb: () => nebRpc(gatewayUrl(), GATEWAY_CLIENT_TOKEN),
  tao: () => taoRpc(gatewayUrl(), GATEWAY_CLIENT_TOKEN, TAO_CHAIN.defaultNodeSet),
  notes: readNotes,
  async evm(chainKey) {
    const { evm, chain, rpc } = await evmNode(chainKey);
    const info = (await loadEvmChainInfos()).find((c) => c.key === chainKey);
    if (!info) throw new Error('this build has no such EVM chain');
    return { chain, rpc, indexer: indexerFor(evm, info) };
  },
  node: async (chainKey) => (await evmNode(chainKey)).rpc,
};

/** An Electrum account's read: its connection ends with it, or when it is given up on. */
async function withElectrum<T>(account: WatchAccount, servers: Servers, ctx: ReadContext, read: (client: ElectrumClient) => Promise<T>): Promise<T> {
  const client = servers.electrum(account);
  ctx.signal.addEventListener('abort', () => client.close());
  try {
    return await read(client);
  } finally {
    client.close();
  }
}

async function read(
  account: WatchAccount,
  state: AccountState | undefined,
  servers: Servers,
  ctx: ReadContext,
  ask: (send: () => Promise<SafeList>) => Promise<SafeList>,
  lastRead: number | undefined,
): Promise<Read | null> {
  switch (account.kind) {
    case 'utxo':
      return withElectrum(account, servers, ctx, (client) => readElectrum(account, state, client, ctx));
    case 'group':
      return readGroup(account, state, servers.notes, ctx);
    case 'channel':
      return readChannel(account, state, servers.notes, ctx);
    case 'claim':
      return withElectrum(account, servers, ctx, (client) => readClaim(account, state, lastRead, client, servers.notes, ctx));
    case 'zcash':
      return readZcash(account, state, servers.zcash(), ctx);
    case 'neb':
      return readNeb(account, state, servers.neb(), ctx);
    case 'tao':
      return readTao(account, servers.tao(), ctx);
    case 'evm':
      return readEvm(account, state, await servers.evm(account.chain), ctx);
    case 'safe':
      return readSafeWallet(account, state, await servers.node(account.chain), ask, ctx);
  }
}

/** How long one account may take. */
const ACCOUNT_MS = 90_000;
/** Of that, what is kept to finish after the last detail asked for. */
const WIND_UP_MS = 25_000;
/** How long a whole run may take. The shell closes the page five minutes after
 *  it began, and the page has to open first. */
const RUN_MS = 270_000;
/** How often Safe's service is asked of one shared wallet. It takes 5,000 asks
 *  in 30 days from one internet address, the app's screen's among them. */
const SAFE_EVERY_MS = 3 * 60 * 60_000;
/** From one question to Safe's service to the next, at the least: it takes 2 a second from one internet address. */
const SAFE_GAP_MS = 500;
/** From a refusal for speed to the chain's next question. */
const SLOWED_MS = 2_000;
/** After this long of refusals with no account read, a run asks no more. */
const REFUSING_MS = 20_000;

/** The gateway's "slow down" (HTTP 429), which is not a server's silence. */
function tooFast(err: unknown): boolean {
  const e = err as { status?: number; message?: string } | undefined;
  return e?.status === 429 || !!e?.message?.includes('HTTP 429');
}

/** A chain's client is made once in a run, so its node is checked once, not again for each account. */
function once<T>(make: (chainKey: string) => Promise<T>): (chainKey: string) => Promise<T> {
  const made = new Map<string, T>();
  return async (chainKey) => {
    const one = made.get(chainKey) ?? (await make(chainKey));
    made.set(chainKey, one);
    return one;
  };
}

/** The shared wallet of an account, however many wallets here own it. */
const sharedBy = (a: WatchAccount) => `${a.chain}:${a.addresses[0].toLowerCase()}`;

export async function runCheck(
  watch: Watch,
  state: CheckState,
  report: Report,
  opts: { shown?: Record<string, Shown>; servers?: Servers; accountMs?: number; runMs?: number } = {},
): Promise<void> {
  const from = opts.servers ?? liveServers;
  const servers: Servers = { ...from, evm: once((c) => from.evm(c)), node: once((c) => from.node(c)) };
  const end = Date.now() + (opts.runMs ?? RUN_MS);
  const accountMs = opts.accountMs ?? ACCOUNT_MS;
  // Safe's answers of this run, by shared wallet: its owners here share one ask.
  const asks = new Map<string, { at: number; answer: Promise<SafeList> }>();
  // The chains are read at once, their questions to Safe go one by one: this is done when the next may be sent.
  let line: Promise<unknown> = Promise.resolve();

  /** A shared wallet asked of too lately to ask again. */
  const askedLately = (account: WatchAccount) =>
    !asks.has(sharedBy(account)) &&
    watch.accounts.some((a) => {
      if (a.kind !== 'safe' || sharedBy(a) !== sharedBy(account)) return false;
      const ago = Date.now() - (state[a.key]?.asked ?? 0);
      return ago >= 0 && ago < SAFE_EVERY_MS;
    });

  /** Reads one account and reports it, but for one there was no need to look at. False when its server gave no first
   *  answer, 'slow' when it was refused for speed, nothing when there was nothing to ask it. */
  const check = async (account: WatchAccount, budget: number): Promise<boolean | 'slow' | undefined> => {
    // Left as it is until Safe may be asked, and holds no other account up.
    if (account.kind === 'safe' && askedLately(account)) return;
    // What the open app showed of the account is seen before anything is worked out.
    const kept = state[account.key];
    const before = markSeen(kept?.kind ? kept : undefined, opts.shown?.[account.key]);
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let answered = false;
    const first = async <T>(asked: Promise<T>) => {
      const answer = await asked;
      answered = true;
      return answer;
    };
    /** When Safe's service was asked for this account. */
    let asked: number | undefined;
    const ask = (send: () => Promise<SafeList>) =>
      new Promise<SafeList>((resolve, reject) => {
        line = line.then(async () => {
          // Given up on, waiting or before: nothing is sent, as nothing would keep that it asked.
          if (stop.signal.aborted) return reject(new Error('given up'));
          let one = asks.get(sharedBy(account));
          let gap: Promise<unknown> | undefined;
          if (!one) {
            gap = new Promise((done) => setTimeout(done, SAFE_GAP_MS));
            asks.set(sharedBy(account), (one = { at: Date.now(), answer: send() }));
          }
          asked = one.at;
          resolve(one.answer);
          // The next waits for the answer too, and one refused or failed holds it up no longer.
          await Promise.allSettled([one.answer, gap]);
        });
      });
    try {
      const answer = await Promise.race([
        read(account, before, servers, { deadline: Date.now() + budget - Math.min(WIND_UP_MS, budget / 3), signal: stop.signal, first }, ask, kept?.at),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('too slow')), budget);
        }),
      ]);
      // Left as it was kept, and holds no other account up.
      if (!answer) return answered || undefined;
      const next = advance(before, answer.reading);
      await report(account.key, alertsFor(account, next.news, answer.words, watch.hideBalances), { ...next.state, at: Date.now(), asked });
    } catch (err) {
      // Not read: its state stays, and that it was tried is kept, so that the chain's
      // others go before it. Not where the run's end cut its time short, or it was
      // refused for speed: that one still goes first. That Safe was asked is kept in any case.
      const slow = tooFast(err);
      const whole = budget === accountMs && !slow;
      if (whole || asked !== undefined) {
        const next = { ...kept, ...before, asked: asked ?? kept?.asked, ...(whole && { tried: Date.now() }) };
        await report(account.key, [], next, true).catch(() => {});
      }
      if (slow) return 'slow';
    } finally {
      clearTimeout(timer);
      stop.abort();
    }
    return answered;
  };

  // The account tried longest ago first, read or not, one never tried before all:
  // where a run ends before a chain's last account, the next run begins with it,
  // and one that fails every time does not stay in front.
  const age = (a: WatchAccount) => (state[a.key] ? Math.max(state[a.key].at ?? 0, state[a.key].tried ?? 0) : -1);
  const chains = new Map<string, WatchAccount[]>();
  for (const a of [...watch.accounts].sort((a, b) => age(a) - age(b))) {
    chains.set(`${a.kind}:${a.chain}`, [...(chains.get(`${a.kind}:${a.chain}`) ?? []), a]);
  }
  /** Since when the run has been refused for speed with no account read, on any chain. */
  let refused: number | undefined;
  await Promise.all(
    [...chains.values()].map(async (accounts) => {
      /** How many accounts asked one after another got no answer. */
      let silent = 0;
      // One refused for speed is put at the end of this line, and is come to again.
      for (const account of accounts) {
        const left = end - Date.now();
        if (left <= 0) return;
        const answered = await check(account, Math.min(accountMs, left));
        if (answered === 'slow') {
          refused ??= Date.now();
          if (Date.now() - refused >= REFUSING_MS) return;
          accounts.push(account);
          await new Promise((done) => setTimeout(done, Math.min(SLOWED_MS, end - Date.now())));
          continue;
        }
        if (answered) refused = undefined;
        if (answered !== undefined) silent = answered ? 0 : silent + 1;
        // One account's own question may fail every time, so one is not enough to
        // give the server up. After two it is not waited for again this run.
        if (silent === 2) return;
      }
    }),
  );
}
