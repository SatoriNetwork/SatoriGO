// Payment channels: how an amount, a key and a lock are worded on screen. Every figure worded here
// is one the store gave (store/channels.ts): nothing is added up or taken away on the way.

import { formatAmount } from '../../services/chain/amounts';
import type { Amounts } from '../../services/chain/channel';
import { displaySymbol } from '../../services/displaySymbol';
import type { ChannelView } from '../../store/channels';

const figure = (sats: bigint) => formatAmount(sats, 8, { grouping: true });

export const coinWords = (sats: bigint, ticker: string) => `${figure(sats)} ${ticker}`;

/** "3 EVR", "3 EVR and 5 SATORI"; `none` when there is nothing. */
export function amountWords(amounts: Amounts, ticker: string, none = 'Nothing'): string {
  const parts = amounts.coin > 0n ? [coinWords(amounts.coin, ticker)] : [];
  for (const [name, sats] of Object.entries(amounts.assets)) if (sats > 0n) parts.push(`${figure(sats)} ${displaySymbol(name)}`);
  return parts.length > 0 ? parts.join(' and ') : none;
}

/** A channel key by its two ends, for a row. */
export const shortKey = (key: string) => `${key.slice(0, 8)}…${key.slice(-6)}`;

const count = (n: number, one: string) => (n === 1 ? `1 ${one}` : `${n.toLocaleString()} ${one}s`);

/** How long a lock runs. */
export function lockWords(lock: ChannelView['lock']): string {
  if ('blocks' in lock) return count(lock.blocks, 'block');
  return lock.seconds >= 86_400 ? count(Math.round(lock.seconds / 86_400), 'day') : count(Math.max(1, Math.round(lock.seconds / 3600)), 'hour');
}

/** When the money that was not paid can go back to the one who put it in. */
export function backWords(view: Pick<ChannelView, 'lock' | 'takeBackFrom' | 'canTakeBack'>): string {
  if (view.canTakeBack) return 'Now: the lock has ended';
  if (view.takeBackFrom === null) return `${lockWords(view.lock)} after the money is in a block`;
  if ('blocks' in view.lock) return `From block ${view.takeBackFrom.toLocaleString()}`;
  return `From ${new Date(view.takeBackFrom * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' })}`;
}
