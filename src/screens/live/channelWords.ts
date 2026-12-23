// Payment channels: how an amount, a key and a lock are worded on screen, and how a typed amount is
// read. Every figure worded here is one the store gave (store/channels.ts): nothing is added up or
// taken away on the way.

import { formatAmount, readAmount, type ReadAmount } from '../../services/chain/amounts';
import type { Amounts, Short } from '../../services/chain/channel';
import { displaySymbol } from '../../services/displaySymbol';
import type { ChannelView } from '../../store/channels';

const figure = (sats: bigint) => formatAmount(sats, 8, { grouping: true });

export const coinWords = (sats: bigint, ticker: string) => `${figure(sats)} ${ticker}`;

export const isNothing = (amounts: Amounts) => amounts.coin <= 0n && Object.values(amounts.assets).every((sats) => sats <= 0n);

/** "3 EVR", "3 EVR and 5 SATORI"; `none` when there is nothing. */
export function amountWords(amounts: Amounts, ticker: string, none = 'Nothing'): string {
  const parts = amounts.coin > 0n ? [coinWords(amounts.coin, ticker)] : [];
  for (const [name, sats] of Object.entries(amounts.assets)) if (sats > 0n) parts.push(`${figure(sats)} ${displaySymbol(name)}`);
  return parts.length > 0 ? parts.join(' and ') : none;
}

/** That there is not enough, with how much: of the wallet's own, for what goes into a channel, or of what is left to pay
 *  in one. */
export function shortWords({ asset, needs, fee, have }: Short, ticker: string, of: 'wallet' | 'channel'): string {
  const name = asset === undefined ? ticker : displaySymbol(asset);
  const so = (sats: bigint) => `${figure(sats)} ${name}`;
  let needed = so(needs);
  if (of === 'channel') {
    if (fee !== undefined) needed = `${so(needs + fee)}: ${needed} to pay and ${so(fee)} held back for the fee of closing`;
    return `Not enough ${name}. This needs ${needed}. ${so(have)} is left to pay.`;
  }
  if (fee !== undefined) {
    needed = needs > 0n ? `${so(needs + fee)}: ${needed} for the channel and a network fee of ${so(fee)}` : `${so(fee)} for the network fee`;
  } else if (asset === undefined) needed += ' and a network fee';
  return `Not enough ${name}. This needs ${needed}. You have ${so(have)}.`;
}

/** The amount typed to pay, in the chain's smallest unit; or why it is none. */
export function payAmount(text: string): ReadAmount {
  const read = readAmount(text, 8);
  return read.sats === 0n ? { problem: 'Enter a valid amount greater than 0.' } : read;
}

/** So much of the coin, or of an asset when one is named. */
export const amountOf = (sats: bigint, asset: string): Amounts => (asset === '' ? { coin: sats, assets: {} } : { coin: 0n, assets: { [asset]: sats } });

/** A public key by its two ends, for a row. */
export const shortKey = (key: string) => `${key.slice(0, 8)}…${key.slice(-6)}`;

const count = (n: number, one: string) => (n === 1 ? `1 ${one}` : `${n.toLocaleString()} ${one}s`);

/** How long a lock runs. */
export function lockWords(lock: ChannelView['lock']): string {
  if ('blocks' in lock) return count(lock.blocks, 'block');
  return lock.seconds >= 86_400 ? count(Math.round(lock.seconds / 86_400), 'day') : count(Math.max(1, Math.round(lock.seconds / 3600)), 'hour');
}

/** The day, or the block, the payer can first take money back; null until the money is in a block. */
export function backDay({ lock, takeBackFrom }: Pick<ChannelView, 'lock' | 'takeBackFrom'>): string | null {
  if (takeBackFrom === null) return null;
  if ('blocks' in lock) return `block ${takeBackFrom.toLocaleString()}`;
  return new Date(takeBackFrom * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

/** That no more can be paid, in the store's words, and from when the money can be taken back. */
export function noMoreWords(view: Pick<ChannelView, 'noMore' | 'lock' | 'takeBackFrom' | 'lockEnded' | 'canTakeBack'>): string {
  const day = backDay(view);
  if (view.canTakeBack) return `${view.noMore} Its lock has ended: you can take the money back now.`;
  return day === null || view.lockEnded ? `${view.noMore}` : `${view.noMore} You can take the money back from ${day}.`;
}

/** Said to the one who is paid, wherever there is a payment to claim and its money is in no block. */
export const UNCONFIRMED = 'The money behind this payment is in no block yet. Until it is, they could still take it away.';

/** When the money that was not paid can go back to the one who put it in. */
export function backWords(view: Pick<ChannelView, 'role' | 'lock' | 'takeBackFrom' | 'lockEnded' | 'canTakeBack'>): string {
  if (view.role === 'payer' && view.lockEnded && !view.canTakeBack) return 'Nothing now: less than the fee';
  if (view.lockEnded) return 'Now: the lock has ended';
  const day = backDay(view);
  return day === null ? `${lockWords(view.lock)} after the money is in a block` : `From ${day}`;
}
