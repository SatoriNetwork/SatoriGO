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
import type { SatoriEvrKey } from '../services/chain/satoriEvrKeys';
import { decoded, readTogether } from './evmReads';

export interface SatoriAllotment extends SatoriEvrKey {
  /** The airdrop still to claim there. Null when not answered, as each part below. */
  claimableBase: bigint | null;
  /** SATORI lying there: claimed or received, and not moved. */
  heldBase: bigint | null;
  /** 'something' as soon as one amount is known to be more than 0; 'nothing' only when both
   *  were answered, and are 0. */
  outcome: 'something' | 'nothing' | 'unanswered';
}

export interface SatoriAllotments {
  /** The ordinary account this was read for. */
  mainAddress: string;
  /** One for each address, none for an imported key. */
  places: SatoriAllotment[];
  /** How many of them the last read had no answer for, in whole or in part. An amount read before
   *  stays in `places` all the same. */
  unread: number;
  /** SatoriEvrKeys.unscanned, of the read `places` went by. */
  unscanned: readonly string[];
  /** Date.now() of the last answers. */
  readAt: number;
}

/** Addresses in one request, two reads each: about 45 KB. A node may refuse a request over
 *  100 KB, and where one gateway answers for the chain nobody else is asked. */
const ADDRESSES_A_REQUEST = 50;
/** The waits before each ask of what is still owed an answer. After them it is the next refresh's. */
const ASKS_AFTER_MS: readonly number[] = [0, 2_000, 8_000];

/** Whether a part of it was not answered. */
export const notRead = (p: SatoriAllotment): boolean => p.claimableBase === null || p.heldBase === null;

function allotment(key: SatoriEvrKey, claimableBase: bigint | null, heldBase: bigint | null): SatoriAllotment {
  const outcome =
    (claimableBase ?? 0n) > 0n || (heldBase ?? 0n) > 0n
      ? 'something'
      : claimableBase === null || heldBase === null
        ? 'unanswered'
        : 'nothing';
  return { path: key.path, address: key.address, claimableBase, heldBase, outcome };
}

/** A read as the screen keeps it. Where it has no answer, an amount read before in this session stays;
 *  a 0 does not, since what was not answered is never "nothing". Any answer replaces what was there. */
export function withKnown(
  mainAddress: string,
  read: readonly SatoriAllotment[],
  before: SatoriAllotments | null,
  unscanned: readonly string[],
): SatoriAllotments {
  const known = new Map(before?.mainAddress === mainAddress ? before.places.map((p) => [p.path, p]) : []);
  const places = read.map((now) => {
    const was = known.get(now.path);
    return allotment(now, now.claimableBase ?? (was?.claimableBase || null), now.heldBase ?? (was?.heldBase || null));
  });
  return { mainAddress, places, unread: read.filter(notRead).length, unscanned, readAt: Date.now() };
}

/** One ask about `keys`, fifty to a request. A node out of reach ends it there. */
export async function askSatoriAllotments(provider: EvmWalletDataProvider, keys: readonly SatoriEvrKey[]): Promise<Map<string, SatoriAllotment>> {
  const answered = new Map<string, SatoriAllotment>();
  const evm = await loadEvmModules();
  if (!evm) return answered;
  for (let from = 0; from < keys.length; from += ADDRESSES_A_REQUEST) {
    const some = keys.slice(from, from + ADDRESSES_A_REQUEST);
    const reads = some.flatMap(({ address }) => [
      { to: evm.SATORI_REWARD_CONTRACTS.airdrop, data: evm.encodeClaimableAirdrop(address) },
      { to: SATORI_BASE_TOKEN, data: evm.encodeBalanceOf(address) },
    ]);
    let answers: Array<string | null> | null;
    try {
      answers = await readTogether(evm, (calls) => provider.rpc.batch(calls), reads);
    } catch {
      break;
    }
    some.forEach((key, i) => {
      const [claimable, held] = [0, 1].map((part) => decoded(answers?.[i * 2 + part], evm.decodeUint256));
      answered.set(key.path, allotment(key, claimable, held));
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
  let places = keys.map((key) => allotment(key, null, null));
  for (const wait of ASKS_AFTER_MS) {
    if (wait > 0) {
      if (!places.some(notRead)) return;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    if (left()) return;
    const answered = await askSatoriAllotments(provider, places.filter(notRead));
    if (left()) return;
    places = places.map((place) => answered.get(place.path) ?? place);
    tell(places);
  }
}
