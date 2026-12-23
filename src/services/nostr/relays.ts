// Several relays, written to and read from as one. Each is a stranger: it may be down, never answer,
// answer late, flood, or serve junk. Only notes that verify come out of a read, and every call ends.

import { NostrError } from './errors';
import { filtersOf, type Query } from './filters';
import type { Note } from './note';
import { ofAll, readFrom, type Ask } from './pages';
import { ask, tell } from './relay';

/** Ours. Used with the network's own list, and alone when Central does not answer. */
export const BUILT_IN_RELAYS: readonly string[] = ['wss://relay.satorinet.io', 'wss://nostr.satorinet.io'];

const CENTRAL_RELAYS = 'https://network.satorinet.io/api/v1/peer/relays';
const CENTRAL_TIMEOUT_MS = 5000;
const CENTRAL_KEPT_MS = 10 * 60_000;
const MAX_RELAYS = 8;
/** A ws:// relay the network lists, and the wss:// address of that same relay: a phone opens no ws://. */
const FRONTS: Readonly<Record<string, string>> = { 'ws://satorian.satorinet.io:7777': 'wss://relay.satorinet.io' };
const TIMEOUT_MS = 6000;

/** The wss:// address a phone opens for a listed relay, each written one way; none for one it cannot open. */
function openable(listed: unknown): string | undefined {
  try {
    const url = new URL(listed as string);
    const address = url.pathname === '/' && !url.search ? url.origin : url.href;
    return url.protocol === 'wss:' ? address : FRONTS[address];
  } catch {
    return undefined;
  }
}

async function centralRelays(): Promise<string[]> {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), CENTRAL_TIMEOUT_MS);
  try {
    const response = await fetch(CENTRAL_RELAYS, { signal: late.signal });
    if (!response.ok) return [];
    const list = (await response.json()) as ({ relay_url?: unknown } | null)[];
    return list.flatMap((relay) => openable(relay?.relay_url) ?? []);
  } catch {
    // Down, slow or junk: ours alone.
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** What Central last said, and when it was asked. */
let central: { at: number; relays: Promise<string[]> } | undefined;

/** Ours and the network's own list (Central's), only those a phone can open. Never throws. */
export async function relayList(): Promise<string[]> {
  if (!central || performance.now() - central.at >= CENTRAL_KEPT_MS) central = { at: performance.now(), relays: centralRelays() };
  return [...new Set([...BUILT_IN_RELAYS, ...(await central.relays)])].slice(0, MAX_RELAYS);
}

export interface RelayOptions {
  /** In place of [relayList]. */
  relays?: readonly string[];
  /** How long a relay has to answer a question before it is left behind. */
  timeoutMs?: number;
}

const used = async ({ relays, timeoutMs = TIMEOUT_MS }: RelayOptions = {}) => ({ urls: relays ?? (await relayList()), timeoutMs });

/** Writes notes to every relay at once. Resolves as soon as each note was taken by at least one: the
 *  slow ones are not waited for, and their writes go on until their time is up. Else throws a
 *  NostrError: `refused` when some relay said no to a note that none took, `unreachable` when none
 *  said a word on it. A relay says no to one dated over 15 minutes ahead, to one older than what it
 *  holds under that name (of two of one second the lower id is the newer, so a thing written again
 *  within a second may be refused), and to one a deletion took back (NIP-09). */
export async function publish(notes: readonly Note[], options?: RelayOptions): Promise<void> {
  const { urls, timeoutMs } = await used(options);
  const untaken = new Set(notes.map((note) => note.id));
  const refused = new Set<string>();
  await new Promise<void>((resolve, reject) => {
    const writes = urls.map(async (url) => {
      for (const [id, told] of await tell(url, notes, { timeoutMs })) {
        if (told === 'taken') untaken.delete(id);
        if (told === 'refused') refused.add(id);
      }
      if (!untaken.size) resolve();
    });
    void Promise.all(writes).then(() => {
      if (!untaken.size) return resolve();
      reject(new NostrError([...untaken].some((id) => refused.has(id)) ? 'refused' : 'unreachable'));
    });
  });
}

export interface NotesRead {
  /** Every note that verifies, one per id, newest first. */
  notes: Note[];
  /** Every relay asked gave all it holds for every part of the question, as far as that can be told (pages.ts). False:
   *  one did not answer, or its answer was cut, and it may hold more. A note written anew while the pages of a read to
   *  the end come in may be missed till the next read. */
  whole: boolean;
  /** Some relay's one answer was full (500 notes, 8 MB or 2,000 events): it holds more than it gave, or may. Left out
   *  when none was, and of a read to the end. */
  cut?: true;
}

/** One question to one relay. */
const asks =
  (url: string, timeoutMs: number, passed: Map<string, Note>): Ask =>
  async (filter, ms = timeoutMs, most) => {
    const heard = { events: 0, size: 0, ended: false };
    const answer = await ask(url, [filter], { timeoutMs: Math.min(timeoutMs, ms), most, heard, passed });
    return { ...answer, ...heard };
  };

/** The notes of every relay that answered in its time, and whether that is all.
 *  Not only the newest of one writer under one `d`: a relay that is behind gives an older one beside
 *  it, and which counts is for its reader to judge. Throws `unreachable` when no relay answered at
 *  all: an empty list means a relay answered, not that the note never was (a relay loses notes, or
 *  never had them). */
async function read(query: Query, toEnd: boolean, options?: RelayOptions): Promise<NotesRead> {
  const filters = filtersOf(query);
  if (!filters.length) return { notes: [], whole: true };
  const { urls, timeoutMs } = await used(options);
  // One for all the relays and all their pages, and for this read alone: a note is checked once in it.
  const passed = new Map<string, Note>();
  const reads = (await Promise.all(urls.map((url) => readFrom(filters, asks(url, timeoutMs, passed), toEnd)))).flat();
  const notes = new Map(reads.flatMap((each) => each.notes).map((note) => [note.id, note]));
  // Notes that came from a relay that never said that was all are given too.
  if (!notes.size && !reads.some((each) => each.answered)) throw new NostrError('unreachable');
  return { notes: [...notes.values()].sort((a, b) => b.created_at - a.created_at), ...ofAll(reads) };
}

/** One answer a relay to each part of the question: the newest it holds, which is what a look for news wants. */
export const readNotes = (query: Query, options?: RelayOptions): Promise<NotesRead> => read(query, false, options);

/** All the relays hold, page by page. The writers are named: of what anyone can write there is no end. */
export const readAllNotes = (query: Query & { from: readonly string[] }, options?: RelayOptions): Promise<NotesRead> =>
  read(query, true, options);

export type { Query };
