// How one relay's answers make a read: one answer to a filter, or page by page to the end. In a file of its own so
// that the relays in memory, which tests put in place of relays.ts, read by the same.

import type { Note } from './note';
import type { Answer, Filter, Heard } from './relay';

/** The most one relay is given for a read to the end, for all its filters: a writer who writes without end holds
 *  neither the screen nor the phone. */
const MOST_MS = 60_000;
const MOST_HEARD = 32 * 1024 * 1024;

export type Page = Answer & Heard;

/** Asks a relay one question, once, in no more time and hearing no more than given. */
export type Ask = (filters: readonly Filter[], ms?: number, most?: number) => Promise<Page>;

interface Read {
  notes: Note[];
  answered: boolean;
  /** That is all the relay holds for the filter. */
  whole: boolean;
  /** The answer was full: the relay holds more than it gave, or may. Only a read of one answer says so. */
  cut?: boolean;
}

interface Left {
  until: number;
  heard: number;
}

/** One answer. It is full when it has as many events as were asked for, or more than one call takes (answered, with no
 *  word that it is all): the newest of more, it may be. */
async function readOne(filter: Filter, ask: Ask): Promise<Read> {
  const { notes, answered, ended, events } = await ask([filter]);
  const cut = events >= (filter.limit ?? Infinity) || (answered && !ended);
  return { notes, answered, whole: ended && !cut, cut };
}

/** One answer to filters that name a note each (filters.ts). Each asks for one, all that a relay holds of a name: so it is
 *  whole when the relay ended it, however many their writers wrote. */
async function readNamed(filters: readonly Filter[], ask: Ask): Promise<Read> {
  const { notes, answered, ended } = await ask(filters);
  return { notes, answered, whole: ended };
}

/** What the reads of all the relays say of the whole. A relay that did not answer is no `cut`. */
export const ofAll = (reads: readonly Read[]): { whole: boolean; cut?: true } => ({
  whole: reads.every((each) => each.whole),
  ...(reads.some((each) => each.cut) && { cut: true }),
});

/**
 * All a relay holds for a filter. A relay gives so many notes to a question and no more, some fewer than are asked
 * for, so it is asked again and again, each time for what is no newer than the oldest note had, till an answer brings
 * nothing new. That second is asked for again, and what was had is dropped. This leans on NIP-01: with a limit the
 * newest come first.
 *
 * An answer that brings nothing new is the end when the relay ended it (EOSE) with fewer events than its largest. With
 * as many, that second may hold more than one answer does: the relay is asked once from the second before, and what
 * comes then is read on, though no longer as the whole. Nothing there, and it was the end, unless the second filled all
 * that was asked for. A relay with a limit of its own under ours, whose oldest second holds more than that, would
 * look complete: no question tells the two apart.
 */
async function readAll(filter: Filter, ask: Ask, left: Left): Promise<Read> {
  const found = new Map<string, Note>();
  const read = (whole: boolean) => ({ notes: [...found.values()], answered, whole });
  let answered = false;
  let until: number | undefined;
  let largest = 0;
  // The last question was from the second before the oldest note had.
  let stepped = false;
  // That second had filled all that was asked for.
  let full = false;
  // Nothing was passed over.
  let all = true;
  for (;;) {
    const ms = left.until - performance.now();
    if (ms <= 0 || left.heard <= 0) return read(false);
    const got = await ask([until === undefined ? filter : { ...filter, until }], ms, left.heard);
    left.heard -= got.size;
    answered ||= got.answered;
    const had = found.size;
    got.notes.forEach((note) => found.set(note.id, note));
    if (found.size > had) {
      // Older ones behind a second that was full: what else that second holds was passed over.
      if (stepped) all = false;
      stepped = false;
      largest = Math.max(largest, got.events);
      until = Math.min(...got.notes.map((note) => note.created_at));
    } else if (!got.ended) {
      return read(false);
    } else if (!got.events) {
      return read(all && !full);
    } else if (stepped || until === undefined) {
      // Events, and none of them a note: what is behind them is not to be had.
      return read(false);
    } else if (got.events < largest) {
      return read(all);
    } else {
      full = got.events >= (filter.limit ?? Infinity);
      stepped = true;
      until -= 1;
    }
  }
}

/** What one relay gives for the filters of a query: one answer to each, or all it holds; one to all that name a note. */
export function readFrom(filters: readonly Filter[], ask: Ask, toEnd: boolean): Promise<Read[]> {
  if (filters.some((filter) => filter['#d'])) return Promise.all([readNamed(filters, ask)]);
  const left = { until: performance.now() + MOST_MS, heard: MOST_HEARD };
  return Promise.all(filters.map((filter) => (toEnd ? readAll(filter, ask, left) : readOne(filter, ask))));
}
