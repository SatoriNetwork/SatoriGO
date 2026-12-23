// What lies on the Base address of each Evrmore address of the open account's words: the
// airdrop it can still claim, and the SATORI already there. The addresses come from
// LiveWalletService.satoriEvrKeyAddresses. Reads only; the store holds the answer in
// `satoriRewards.allotments`.
//
// WHAT WAS NOT ANSWERED IS NEVER "NOTHING": a part with no answer is null, not 0, its address
// is 'unanswered' while no SATORI is known to be there, and it is asked again.

import { loadEvmModules } from '../services/chain/engine';
import { SATORI_BASE_TOKEN } from '../services/assetNotes';
import type { EvmWalletDataProvider } from '../services/chain/evm/evmProvider';
import type { SatoriLock } from '../services/chain/evm/satoriRewards';
import type { SatoriEvrKey } from '../services/chain/satoriEvrKeys';
import { chainClock, decoded, readTogether } from './evmReads';

type EvmMods = NonNullable<Awaited<ReturnType<typeof loadEvmModules>>>;

export interface SatoriAllotment extends SatoriEvrKey {
  /** The airdrop still to claim there. Null when not answered, as each part below. */
  claimableBase: bigint | null;
  /** SATORI lying there: claimed or received, and not moved. */
  heldBase: bigint | null;
  /** The token's transfer lock. It covers all of `heldBase` or none of it. */
  lock: SatoriLock | null;
  /** 'something' as soon as one amount is known to be more than 0; 'nothing' only when both
   *  were answered, and are 0. */
  outcome: 'something' | 'nothing' | 'unanswered';
}

export interface SatoriAllotments {
  /** The ordinary account this was read for. */
  mainAddress: string;
  /** One for each address, none for an imported key. */
  places: SatoriAllotment[];
  /** Date.now() of the last answers. */
  readAt: number;
}

/** Addresses in one request, three reads each: about 65 KB. A node may refuse a request over
 *  100 KB, and where one gateway answers for the chain nobody else is asked. */
const ADDRESSES_A_REQUEST = 50;
/** The waits before each ask of what is still owed an answer. After them it is the next refresh's. */
const ASKS_AFTER_MS: readonly number[] = [0, 2_000, 8_000];

/** The lock that `lockedUntil` is by the chain's clock, or null when either was not answered. */
export const satoriLockAt = (evm: EvmMods, lockedUntil: bigint | null, chainTime: bigint | null): SatoriLock | null =>
  lockedUntil === null || chainTime === null ? null : evm.satoriLockOf(lockedUntil, Number(chainTime) * 1000);

/** Whether a part of it was not answered. */
export const notRead = (p: SatoriAllotment): boolean => p.claimableBase === null || p.heldBase === null || p.lock === null;

function allotment(
  key: SatoriEvrKey,
  claimableBase: bigint | null,
  heldBase: bigint | null,
  lock: SatoriLock | null,
): SatoriAllotment {
  const outcome =
    (claimableBase ?? 0n) > 0n || (heldBase ?? 0n) > 0n
      ? 'something'
      : claimableBase === null || heldBase === null
        ? 'unanswered'
        : 'nothing';
  return { path: key.path, address: key.address, claimableBase, heldBase, lock, outcome };
}

/** One ask about `keys`, fifty to a request. A node out of reach ends it there. */
async function ask(provider: EvmWalletDataProvider, keys: readonly SatoriEvrKey[]): Promise<Map<string, SatoriAllotment>> {
  const answered = new Map<string, SatoriAllotment>();
  const evm = await loadEvmModules();
  if (!evm) return answered;
  for (let from = 0; from < keys.length; from += ADDRESSES_A_REQUEST) {
    const some = keys.slice(from, from + ADDRESSES_A_REQUEST);
    const reads = some.flatMap(({ address }) => [
      { to: evm.SATORI_REWARD_CONTRACTS.airdrop, data: evm.encodeClaimableAirdrop(address) },
      { to: SATORI_BASE_TOKEN, data: evm.encodeBalanceOf(address) },
      { to: SATORI_BASE_TOKEN, data: evm.encodeTransferLockedUntil(address) },
    ]);
    let answers: Array<string | null> | null;
    try {
      answers = await readTogether(evm, (calls) => provider.rpc.batch(calls), [...reads, chainClock(evm)]);
    } catch {
      break;
    }
    const chainTime = decoded(answers?.[reads.length], evm.decodeUint256);
    some.forEach((key, i) => {
      const [claimable, held, until] = [0, 1, 2].map((part) => decoded(answers?.[i * 3 + part], evm.decodeUint256));
      answered.set(key.path, allotment(key, claimable, held, satoriLockAt(evm, until, chainTime)));
    });
  }
  return answered;
}

/**
 * Ask about every key, then again about those still owed an answer. `tell` has the whole list
 * after each ask, so one slow address holds up no other. Ends as soon as `left` says the answer
 * is no longer wanted.
 */
export async function readSatoriAllotments(
  provider: EvmWalletDataProvider,
  keys: readonly SatoriEvrKey[],
  left: () => boolean,
  tell: (places: SatoriAllotment[]) => void,
): Promise<void> {
  let places = keys.map((key) => allotment(key, null, null, null));
  for (const wait of ASKS_AFTER_MS) {
    if (wait > 0) {
      if (!places.some(notRead)) return;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    if (left()) return;
    const answered = await ask(provider, places.filter(notRead));
    if (left()) return;
    places = places.map((place) => answered.get(place.path) ?? place);
    tell(places);
  }
}
