// One run of the check: every account of the watch list is read, what is new is
// worked out, and each account is reported as soon as it is read. Chains are read
// side by side, so that one that is down or slow holds up no other. An account
// that could not be read is not reported: its state stays as it was. A run has an
// end: what it did not reach is where the next one begins.
//
// A shared wallet's payments that wait for a signature are one more kind of
// account here, with its own reader and words; a channel payment that came in
// would be another.

import { loadEvmModules } from '../chain/engine';
import { createElectrumClient } from '../chain/electrumClient';
import type { ElectrumClient } from '../chain/electrumTypes';
import { nebRpc, type NebRpc } from '../chain/neb/rpc';
import { parseServerUrl, withGatewayBridge } from '../chain/network';
import { proposalsFor, type RelayProposal } from '../chain/satoriRelay';
import { taoRpc, type TaoRpc } from '../chain/substrate/rpc';
import { zcashRpc, type ZcashRpc } from '../chain/zcash/rpc';
import { GATEWAY_CLIENT_TOKEN, gatewayUrl } from '../gateway';
import { loadEvmChainInfos } from '../../store/evmChains';
import { indexerFor } from '../../store/evmHistory';
import { TAO_CHAIN } from '../../store/taoChain';
import { readElectrum } from './read/electrum';
import { readEvm, type EvmSource } from './read/evm';
import { readGroup } from './read/group';
import { readNeb } from './read/neb';
import { readTao } from './read/tao';
import type { Read, ReadContext } from './read/types';
import { readZcash } from './read/zcash';
import { advance, markSeen, type AccountState, type Shown } from './rule';
import type { Watch, WatchAccount } from './watch';
import { alertsFor, type Alert } from './words';

/** An account's state as it is kept: with when it was last read. */
export type Kept = AccountState & { at?: number };

/** What was already told or seen, one entry per account key. */
export type CheckState = Record<string, Kept>;

export type Report = (accountKey: string, alerts: Alert[], accountState: Kept) => Promise<void>;

/** The servers, as the open app reaches them. */
export interface Servers {
  electrum(account: WatchAccount): ElectrumClient;
  zcash(): ZcashRpc;
  neb(): NebRpc;
  tao(): TaoRpc;
  evm(chainKey: string): Promise<EvmSource>;
  /** The relay's shared wallet payments that name these public keys. */
  proposals(pubkeys: string[]): Promise<RelayProposal[]>;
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
  proposals: proposalsFor,
  async evm(chainKey) {
    const evm = await loadEvmModules();
    const chain = evm?.evmChainByKey(chainKey);
    const info = (await loadEvmChainInfos()).find((c) => c.key === chainKey);
    if (!evm || !chain || !info) throw new Error('this build has no such EVM chain');
    return {
      chain,
      rpc: evm.createEvmRpcClient(chain, { endpoints: evm.evmRpcEndpoints(chain) }),
      indexer: indexerFor(evm, info),
    };
  },
};

/** An Electrum account's read: its connection ends with it, or when it is given up on. */
async function withElectrum(account: WatchAccount, servers: Servers, ctx: ReadContext, read: (client: ElectrumClient) => Promise<Read>): Promise<Read> {
  const client = servers.electrum(account);
  ctx.signal.addEventListener('abort', () => client.close());
  try {
    return await read(client);
  } finally {
    client.close();
  }
}

async function read(account: WatchAccount, state: AccountState | undefined, servers: Servers, ctx: ReadContext): Promise<Read> {
  switch (account.kind) {
    case 'utxo':
      return withElectrum(account, servers, ctx, (client) => readElectrum(account, state, client, ctx));
    case 'group':
      return withElectrum(account, servers, ctx, (client) => readGroup(account, state, client, servers.proposals, ctx));
    case 'zcash':
      return readZcash(account, state, servers.zcash(), ctx);
    case 'neb':
      return readNeb(account, state, servers.neb(), ctx);
    case 'tao':
      return readTao(account, servers.tao(), ctx);
    case 'evm':
      return readEvm(account, state, await servers.evm(account.chain), ctx);
  }
}

/** How long one account may take. */
const ACCOUNT_MS = 90_000;
/** Of that, what is kept to finish after the last detail asked for. */
const WIND_UP_MS = 25_000;
/** How long a whole run may take. The shell closes the page five minutes after
 *  it began, and the page has to open first. */
const RUN_MS = 270_000;

export async function runCheck(
  watch: Watch,
  state: CheckState,
  report: Report,
  opts: { shown?: Record<string, Shown>; servers?: Servers; accountMs?: number; runMs?: number } = {},
): Promise<void> {
  const servers = opts.servers ?? liveServers;
  const end = Date.now() + (opts.runMs ?? RUN_MS);

  /** Reads one account and reports it. False when its server gave no first answer. */
  const check = async (account: WatchAccount, budget: number): Promise<boolean> => {
    // What the open app showed of the account is seen before anything is worked out.
    const before = markSeen(state[account.key], opts.shown?.[account.key]);
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let answered = false;
    const first = async <T>(asked: Promise<T>) => {
      const answer = await asked;
      answered = true;
      return answer;
    };
    try {
      const answer = await Promise.race([
        read(account, before, servers, { deadline: Date.now() + budget - Math.min(WIND_UP_MS, budget / 3), signal: stop.signal, first }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('too slow')), budget);
        }),
      ]);
      const next = advance(before, answer.reading);
      await report(account.key, alertsFor(account, next.news, answer.words, watch.hideBalances), { ...next.state, at: Date.now() });
    } catch {
      // Not reported: its state stays, and the next run reads it again.
    } finally {
      clearTimeout(timer);
      stop.abort();
    }
    return answered;
  };

  // The account read longest ago first, one never read before all: where a run
  // ends before a chain's last account, the next run begins with it.
  const age = (a: WatchAccount) => (state[a.key] ? (state[a.key].at ?? 0) : -1);
  const chains = new Map<string, WatchAccount[]>();
  for (const a of [...watch.accounts].sort((a, b) => age(a) - age(b))) {
    chains.set(`${a.kind}:${a.chain}`, [...(chains.get(`${a.kind}:${a.chain}`) ?? []), a]);
  }
  await Promise.all(
    [...chains.values()].map(async (accounts) => {
      for (const account of accounts) {
        const left = end - Date.now();
        if (left <= 0) return;
        // A server that gave one account no answer is not waited for again this run.
        if (!(await check(account, Math.min(opts.accountMs ?? ACCOUNT_MS, left)))) return;
      }
    }),
  );
}
