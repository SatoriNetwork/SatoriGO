// Several relays, written to and read from as one. Each is a stranger: it may be down, never answer,
// answer late, flood, or serve junk. Only notes that verify come out of a read, and every call ends.

import { NostrError } from './errors';
import { KINDS, type Kind } from './kinds';
import { nameOnRelays, type Note } from './note';
import { ask, tell, type Filter } from './relay';

/** Ours. Used with the network's own list, and alone when Central does not answer. */
export const BUILT_IN_RELAYS: readonly string[] = ['wss://relay.satorinet.io', 'wss://nostr.satorinet.io'];

const CENTRAL_RELAYS = 'https://network.satorinet.io/api/v1/peer/relays';
const CENTRAL_TIMEOUT_MS = 5000;
const CENTRAL_KEPT_MS = 10 * 60_000;
const MAX_RELAYS = 8;
/** A ws:// relay the network lists, and the wss:// address of that same relay: a phone opens no ws://. */
const FRONTS: Readonly<Record<string, string>> = { 'ws://satorian.satorinet.io:7777': 'wss://relay.satorinet.io' };
const TIMEOUT_MS = 6000;
/** The most keys one filter names, and the most notes it asks for. */
const PART = 500;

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
  /** How long a relay has to answer before it is left behind. */
  timeoutMs?: number;
}

const used = async ({ relays, timeoutMs = TIMEOUT_MS }: RelayOptions = {}) => ({ urls: relays ?? (await relayList()), timeoutMs });

/** Writes notes to every relay at once. Resolves as soon as each note was taken by at least one: the
 *  slow ones are not waited for, and their writes go on until their time is up. Else throws a
 *  NostrError: `refused` when some relay said no to a note that none took (one that has a newer note
 *  under the same name says no too), `unreachable` when none said a word on it. */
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

/** Which notes: of these kinds, to any of `to`, from any of `from` (both given: both hold). At least
 *  one of the two is given. Keys are 66 or 64 hex. Anyone can write to anyone: name in `from` the
 *  writers that are known, so that a stranger's notes cannot crowd theirs out. */
export interface Query {
  kinds: readonly Kind[];
  to?: readonly string[];
  from?: readonly string[];
}

/** The keys' names on the relays, at most [PART] to a list; no list at all for no keys. */
function inParts(keys: readonly string[]): string[][] {
  const names = [...new Set(keys.map(nameOnRelays))];
  return Array.from({ length: Math.ceil(names.length / PART) }, (_, i) => names.slice(i * PART, (i + 1) * PART));
}

/** One filter a request; none when a list given is empty, which no note fits. */
function filtersOf({ kinds, to, from }: Query): Filter[] {
  if (!to && !from) throw new Error('a read names who the notes are to, or who wrote them');
  return (to ? inParts(to) : [undefined]).flatMap((readers) =>
    (from ? inParts(from) : [undefined]).map((writers) => ({
      kinds,
      limit: PART,
      ...(readers && { '#p': readers }),
      ...(writers && { authors: writers }),
    })),
  );
}

/** Every note that verifies, from every relay that answered in its time, one per id, newest first.
 *  Not only the newest of one writer under one `d`: a relay that is behind gives an older one beside
 *  it, and which counts is for its reader to judge. Throws `unreachable` when no relay answered at
 *  all: an empty list means a relay answered, not that the note never was (a relay loses notes, or
 *  never had them). */
export async function readNotes(query: Query, options?: RelayOptions): Promise<Note[]> {
  const filters = filtersOf(query);
  if (!filters.length) return [];
  const { urls, timeoutMs } = await used(options);
  const answers = await Promise.all(urls.flatMap((url) => filters.map((filter) => ask(url, [filter], { timeoutMs }))));
  const notes = new Map(answers.flatMap((answer) => answer.notes).map((note) => [note.id, note]));
  // Notes that came from a relay that never said that was all are given too.
  if (!notes.size && !answers.some((answer) => answer.answered)) throw new NostrError('unreachable');
  return [...notes.values()].sort((a, b) => b.created_at - a.created_at);
}

/** A note that waits for a key, without what it says. */
export interface Waiting {
  kind: Kind;
  /** Who wrote it: 64 hex, as [nameOnRelays] gives a script's key. */
  writer: string;
  /** Seconds. */
  at: number;
}

/** What waits for these keys (66 or 64 hex), read by public key alone, with no secret: for the page
 *  that only says that something waits. One thing is told once, by its newest note: of one kind, from
 *  one writer, under one `d`. What these keys wrote themselves does not wait. Throws as [readNotes]. */
export async function waitingFor(keys: readonly string[], options?: RelayOptions): Promise<Waiting[]> {
  const mine = new Set(keys.map(nameOnRelays));
  const notes = await readNotes({ kinds: KINDS, to: keys }, options);
  const things = new Map<string, Waiting>();
  // Newest first: the first of a thing is the one told.
  for (const { kind, pubkey, created_at, tags } of notes) {
    const thing = `${kind}:${pubkey}:${tags.find(([name]) => name === 'd')?.[1]}`;
    if (!mine.has(pubkey) && !things.has(thing)) things.set(thing, { kind: kind as Kind, writer: pubkey, at: created_at });
  }
  return [...things.values()];
}
