// The store's read path for a NEB account (docs/design/neb-engine.md sections
// 7 and 11). Like a Substrate or EVM account, one address is read
// statelessly through the gateway, so a refresh needs only the wallet's cached
// public address and a stateless RPC client.

import { useLiveStore } from './liveStore';
import {
  nebRpc,
  readNebAccount,
  decodeNebAddress,
  loadNebSends,
  settleNebSends,
  pendingNebSend,
} from '../services/chain/neb';
import type { NebRpc, NebSnapshot, NebSendRecord } from '../services/chain/neb';
import { GATEWAY_CLIENT_TOKEN, gatewayUrl } from '../services/gateway';
import type { LiveAssetBalance } from '../services/chain/electrumProvider';
import { NEB_CHAIN } from './nebChain';

let cachedRpc: NebRpc | null = null;

/** One RPC client for the wallet's one NEB node set. It carries no secret (the
 *  token is the public per-build client id), so caching it module-wide is safe. */
export function nebRpcClient(): NebRpc {
  if (!cachedRpc) {
    cachedRpc = nebRpc(gatewayUrl(), GATEWAY_CLIENT_TOKEN, NEB_CHAIN.defaultNodeSet);
  }
  return cachedRpc;
}

/** Tests only: drop the cached client so a fresh fake takes effect. */
export function resetNebRpcForTests(): void {
  cachedRpc = null;
}

export interface NebRefreshResult {
  /** null when the read did not complete. */
  snapshot: NebSnapshot | null;
  assets: LiveAssetBalance[];
  /** The earlier send that still blocks a new one, or null. */
  pendingSend: NebSendRecord | null;
  /** Why the read did not complete, in plain words, or null when it did. */
  error: string | null;
}

function assetRows(total: bigint): LiveAssetBalance[] {
  return [
    {
      name: NEB_CHAIN.nativeTicker,
      amountBase: total,
      scale: NEB_CHAIN.nativeDecimals,
      decimals: NEB_CHAIN.nativeDecimals,
      isNative: true,
    },
  ];
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

/** The wallet's lock data as hex, or null when it has no valid NEB address. */
export function nebLockHexOfWallet(walletId: string): string | null {
  const wallet = useLiveStore.getState().wallets.find((w) => w.id === walletId);
  const address = wallet?.address;
  if (!address) return null;
  try {
    return toHex(decodeNebAddress(address).lockData);
  } catch {
    return null;
  }
}

function offline(error: string): NebRefreshResult {
  return { snapshot: null, assets: assetRows(0n), pendingSend: null, error };
}

function describeError(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Could not reach the NEB network through the gateway.';
}

/**
 * Read the balance for the NEB wallet `walletId` and settle its send log.
 * Never throws: a failure answers snapshot null, a zero NEB row and `error`.
 * The caller keeps the last known state on an error result.
 */
export async function refreshNebWallet(walletId: string): Promise<NebRefreshResult> {
  const lockHex = nebLockHexOfWallet(walletId);
  if (!lockHex) return offline('No NEB address for this wallet.');
  try {
    const rpc = nebRpcClient();
    const snapshot = await readNebAccount(rpc, lockHex);

    const live = new Set<string>();
    for (const u of [...snapshot.spendable, ...snapshot.maturing]) live.add(`${u.txid}:${u.index}`);

    let records: NebSendRecord[];
    try {
      const mempool = new Set(await rpc.mempool());
      records = await settleNebSends(walletId, live, mempool);
    } catch {
      // Without the mempool a send cannot be judged confirmed or dropped, so
      // the log is left as it is: the block on Send stays.
      records = await loadNebSends(walletId);
    }

    return {
      snapshot,
      assets: assetRows(snapshot.spendableTotal + snapshot.maturingTotal),
      pendingSend: pendingNebSend(records),
      error: null,
    };
  } catch (err) {
    return offline(describeError(err));
  }
}
