// Shared wallets on Evrmore (multisig, M of N): where their screens are offered, what is wrong with the keys typed
// for a new one, and the words for what one holds. The list is store/groupList.ts; the screens are LiveGroups.tsx
// (the list), LiveGroup.tsx (one) and LiveNewGroup.tsx (making one).

import { reachesRelay } from '#platform-native';
import { formatAmount } from '../../../services/chain/amounts';
import { networkFor, type ChainId } from '../../../services/chain/chainParams';
import { isPubkey, MAX_GROUP_KEYS } from '../../../services/chain/multisig';
import type { GroupBalance } from '../../../store/groupList';
import { activeChainTarget, activeFamily } from '../../../store/liveStore';

/** The chains these shared wallets are on. */
export const GROUP_CHAINS: readonly ChainId[] = ['evrmore-mainnet', 'evrmore-testnet'];

/**
 * The chain on screen when its shared wallets are offered here, else null. Only on an Evrmore wallet, and only
 * where the relay that keeps them answers, which is the Android app (the tools page's own rule, chainTools.ts).
 */
export function groupsChain(): ChainId | null {
  if (!reachesRelay) return null;
  if (activeFamily() !== 'utxo') return null;
  const { chainId } = networkFor(activeChainTarget() as ChainId);
  return GROUP_CHAINS.includes(chainId) ? chainId : null;
}

// ---------------------------------------------------------------------------
// The keys of a new one
// ---------------------------------------------------------------------------

const NOT_A_KEY =
  'This is not a key. A key is 66 characters long: 02 or 03, then 64 numbers and letters from a to f. Ask its owner to copy it again.';
const TWICE = 'This key is already one of them. Each member gives a key of their own.';
export const TOO_MANY = `A shared wallet has at most ${MAX_GROUP_KEYS} members. With one more the network could never pay out of it, and money sent to it would be stuck for good.`;

/** The keys in what was typed or pasted: one, or several parted by spaces, commas or lines. A one-line field drops
 *  the line ends of what is pasted into it, so keys that run on with nothing between them are parted too. */
export function keysIn(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((key) => key.toLowerCase())
    .filter(Boolean)
    .flatMap((key) => (/^(?:0[23][0-9a-f]{64}){2,}$/.test(key) ? key.match(/.{66}/g)! : [key]));
}

/** Why `key` cannot join `keys`, in words for the person; null when it can. */
export function keyProblem(key: string, keys: readonly string[]): string | null {
  if (!isPubkey(key)) return NOT_A_KEY;
  if (keys.includes(key.toLowerCase())) return TWICE;
  return null;
}

/** Why `added` more keys cannot join, when they would make `members`, more than there can be; else null. */
export function tooManyProblem(members: number, added: number): string | null {
  if (members <= MAX_GROUP_KEYS) return null;
  return added === 1
    ? `This key would make ${members} members. ${TOO_MANY}`
    : `These ${added} keys would make ${members} members. ${TOO_MANY} None was added.`;
}

/** What stops `keys`, of which `mustSign` sign every payment, from making a shared wallet; null when they can. */
export function groupProblem(mustSign: number, keys: readonly string[]): string | null {
  if (keys.length < 2) return 'Add the key of at least one other member.';
  if (keys.length > MAX_GROUP_KEYS) return TOO_MANY;
  if (mustSign > keys.length) {
    return `${mustSign} must sign, but there are only ${keys.length} keys. Add a key, or choose a smaller number.`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const amount = (sats: bigint) => formatAmount(sats, 8, { grouping: true });

/** What a shared wallet holds, in a line. Not known is said, never shown as nothing. */
export function holdsWords(balance: GroupBalance | null, loading: boolean): string {
  if (!balance) return loading ? 'Reading what it holds…' : 'What it holds could not be read just now.';
  const assets = Object.entries(balance.assets).sort(([a], [b]) => a.localeCompare(b));
  return [`${amount(balance.coin)} EVR`, ...assets.map(([name, sats]) => `${amount(sats)} ${name}`)].join(', ');
}

/** How many amounts on its address were left out of what it holds, or null when none were. */
export function leftOutWords(balance: GroupBalance | null): string | null {
  const count = balance?.leftOut.length ?? 0;
  if (!count) return null;
  return count === 1
    ? '1 amount paid into it cannot be read by this app. It is not counted, and cannot be spent from here.'
    : `${count} amounts paid into it cannot be read by this app. They are not counted, and cannot be spent from here.`;
}

/** The ends of an address: enough to tell one shared wallet from another, and not enough to pay into. */
export const addressEnds = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

/** What one of the person's own is called: its name, or the ends of its address where it has none. */
export const nameOf = (row: { name: string | null; address: string }) => row.name ?? `Shared wallet ${addressEnds(row.address)}`;

export const mustSignWords = (threshold: number, members: number) => `${threshold} of ${members} must sign`;

export const NEVER_PAY =
  'Never pay into this shared wallet. It has 16 members, one more than the network can ever pay out for: money sent to it is stuck for good.';
export const NOT_TOLD =
  'The other members do not see it yet: the Satori server could not be told. It is kept on this phone, and told again the next time you open your shared wallets.';
export const NOT_KEPT =
  'This shared wallet is not on your list. Somebody made it with your key in it, which anyone who has your key can do. Keep it only if you know who made it. Until you keep it, it has no address to receive at.';
