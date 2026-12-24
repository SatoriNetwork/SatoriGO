// The notes of payment channels and of shared wallet signatures opened since the app started, by what each is of (a
// channel's address, a payment's id), so that a screen which draws that thing can say which of them the person has
// seen (screens/live/useSeenNews.ts). Public fields alone are kept. Nothing here may fail a screen's read: what
// cannot be noted is not noted, and is told.

import { txFromHex } from '../chain/p2sh';
import type { Note } from './note';

export interface Heard {
  writer: string;
  d: string;
  /** Seconds, by its writer's clock. */
  at: number;
  /** A channel's payment, where the note has one, and the coins it spends (`txid:vout`). */
  payment?: string;
  spends: string[];
  /** Its place among all that was heard. */
  nth: number;
}

const things = new Map<string, Map<string, Heard>>();
let count = 0;

export function hear(thing: string, { pubkey, tags, created_at }: Note, partialTxHex?: string): void {
  try {
    const d = tags.find(([name]) => name === 'd')?.[1] ?? '';
    const spends = partialTxHex ? txFromHex(partialTxHex).inputs.map((c) => `${c.txid}:${c.vout}`) : [];
    const notes = things.get(thing) ?? new Map<string, Heard>();
    const key = `${pubkey}:${d}:${created_at}`;
    if (!notes.has(key)) things.set(thing, notes.set(key, { writer: pubkey, d, at: created_at, payment: partialTxHex, spends, nth: ++count }));
  } catch {
    // A payment that cannot be read: no screen counts it.
  }
}

/** A member's signature note, by the payment its sealed words name. */
export function hearSignature(note: Note, content: string): void {
  try {
    const { id } = JSON.parse(content) as { id?: unknown };
    if (typeof id === 'string') hear(id, note);
  } catch {
    // Says nothing of a payment.
  }
}

export const heardOf = (thing: string): Heard[] => [...(things.get(thing)?.values() ?? [])];

const figures = new WeakMap<object, { upTo: number; coins: Set<string>; payments: Set<string> }>();

/** Marks `view` as worked out now, with these coins, from a row that holds these payments. */
export function counted<T extends object>(coins: readonly { txid: string; vout: number }[], view: T, held: readonly { partialTxHex: string }[] = []): T {
  figures.set(view, { upTo: count, coins: new Set(coins.map((c) => `${c.txid}:${c.vout}`)), payments: new Set(held.map((c) => c.partialTxHex)) });
  return view;
}

/** Of what was heard of `thing`, what `view`'s figures take in. A payment: one their row holds, with every coin it
 *  spends among those counted. Being heard is not enough, as a read for another channel hears it too and writes it
 *  nowhere. A note with no payment: one heard before they were worked out. */
export function heardIn(view: object, thing: string): Heard[] {
  const of = figures.get(view);
  if (!of) return [];
  return heardOf(thing).filter((n) => (n.payment === undefined ? n.nth <= of.upTo : of.payments.has(n.payment) && n.spends.every((coin) => of.coins.has(coin))));
}
