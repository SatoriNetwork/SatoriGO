// One run of the check: every account of the watch list is read, what is new is
// worked out, and each account is reported as soon as it is read. Chains are read
// side by side, so that one that is down or slow holds up no other. An account
// that could not be read is not reported: its state stays as it was.
//
// A multisig payment waiting for a signature and a channel payment that came in
// are each one more kind of account here, with its own reader and words.

import { loadEvmModules } from '../chain/engine';
import { createElectrumClient } from '../chain/electrumClient';
import type { ElectrumClient } from '../chain/electrumTypes';
import { nebRpc, type NebRpc } from '../chain/neb/rpc';
import { parseServerUrl, withGatewayBridge } from '../chain/network';
import { taoRpc, type TaoRpc } from '../chain/substrate/rpc';
import { zcashRpc, type ZcashRpc } from '../chain/zcash/rpc';
import { GATEWAY_CLIENT_TOKEN, gatewayUrl } from '../gateway';
import { loadEvmChainInfos } from '../../store/evmChains';
import { indexerFor } from '../../store/evmHistory';
import { TAO_CHAIN } from '../../store/taoChain';
import { readElectrum } from './read/electrum';
import { readEvm, type EvmSource } from './read/evm';
import { readNeb } from './read/neb';
import { readTao } from './read/tao';
import type { Read, ReadContext } from './read/types';
import { readZcash } from './read/zcash';
import { advance, type AccountState } from './rule';
import type { Watch, WatchAccount } from './watch';
import { alertsFor, type Alert } from './words';

/** What was already told or seen, one entry per account key. */
export type CheckState = Record<string, AccountState>;

export type Report = (accountKey: string, alerts: Alert[], accountState: AccountState) => Promise<void>;

/** The servers, as the open app reaches them. */
export interface Servers {
  electrum(account: WatchAccount): ElectrumClient;
  zcash(): ZcashRpc;
  neb(): NebRpc;
  tao(): TaoRpc;
  evm(chainKey: string): Promise<EvmSource>;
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

async function read(account: WatchAccount, state: AccountState | undefined, servers: Servers, ctx: ReadContext): Promise<Read> {
  switch (account.kind) {
    case 'utxo': {
      const client = servers.electrum(account);
      ctx.signal.addEventListener('abort', () => client.close());
      try {
        return await readElectrum(account, state, client, ctx);
      } finally {
        client.close();
      }
    }
    case 'zcash':
      return readZcash(account, state, servers.zcash(), ctx);
    case 'neb':
      return readNeb(account, state, servers.neb(), ctx);
    case 'tao':
      return readTao(account, servers.tao(), ctx);
    case 'evm':
      return readEvm(account, state, await servers.evm(account.chain));
  }
}

/** How long one account may take. */
const ACCOUNT_MS = 90_000;
/** Of that, what is kept to finish after the last detail asked for. */
const WIND_UP_MS = 25_000;

export async function runCheck(
  watch: Watch,
  state: CheckState,
  report: Report,
  opts: { servers?: Servers; accountMs?: number } = {},
): Promise<void> {
  const servers = opts.servers ?? liveServers;
  const budget = opts.accountMs ?? ACCOUNT_MS;

  const check = async (account: WatchAccount) => {
    const before = state[account.key];
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        read(account, before, servers, { deadline: Date.now() + budget - Math.min(WIND_UP_MS, budget / 3), signal: stop.signal }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('too slow')), budget);
        }),
      ]);
      const next = advance(before, answer.reading);
      await report(account.key, alertsFor(account, next.news, answer.words, watch.hideBalances), next.state);
    } catch {
      // Not reported: its state stays, and the next run reads it again.
    } finally {
      clearTimeout(timer);
      stop.abort();
    }
  };

  const chains = new Map<string, WatchAccount[]>();
  for (const a of watch.accounts) chains.set(`${a.kind}:${a.chain}`, [...(chains.get(`${a.kind}:${a.chain}`) ?? []), a]);
  await Promise.all(
    [...chains.values()].map(async (accounts) => {
      for (const account of accounts) await check(account);
    }),
  );
}
