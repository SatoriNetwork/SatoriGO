// One Nostr relay (NIP-01) over a WebSocket. Each call opens a socket, does its one piece of work and closes
// it. The relay is a stranger: it may never answer, answer late, flood, or send junk. Whatever it does, both
// calls end within their `timeoutMs`, the connecting included, and neither throws.

import { readNote, type Note } from './note';

/** NIP-01: a note fits when every field given holds of it; of a list, one of them. */
export interface Filter {
  ids?: readonly string[];
  authors?: readonly string[];
  kinds?: readonly number[];
  since?: number;
  until?: number;
  limit?: number;
  /** `#p`, `#d`: the note has a tag of that name with one of these. */
  [tag: `#${string}`]: readonly string[] | undefined;
}

export interface CallOptions {
  timeoutMs: number;
}

export interface Answer {
  /** The relay said that was all (EOSE), or sent more than one call takes. */
  answered: boolean;
  /** Those that pass [readNote] and fit a filter asked, each once. */
  notes: Note[];
}

/** What a call heard of an answer, counted into what the caller hands in, a new one each call: for who reads on. */
export interface Heard {
  /** Events that came for the request, as they came, whatever they were worth. */
  events: number;
  /** The length of all that was heard. */
  size: number;
  /** The relay ended the answer itself (EOSE): it was not cut. */
  ended: boolean;
}

export interface AskOptions extends CallOptions {
  heard?: Heard;
  /** The most to hear, where that is less than one call takes. */
  most?: number;
  /** The notes of the same read that have passed [readNote], which is handed them. */
  passed?: Map<string, Note>;
}

export type Told = 'taken' | 'refused' | 'silent';

/** The most one [ask] takes from a relay. */
const MAX_EVENTS = 2000;
const MAX_HEARD = 8 * 1024 * 1024;
/** A socket carries one request, so its name never has to differ. */
const REQUEST = 'q';

/** One socket: `says` are sent when it opens, and every message goes to `heard`, until that says it has
 *  enough, the socket closes or the time is up. Then it is closed. */
function visit(url: string, timeoutMs: number, says: readonly unknown[], heard: (data: unknown) => boolean): Promise<void> {
  return new Promise((resolve) => {
    // A newer WebSocket takes http:// too: a relay is never there.
    if (!/^wss?:\/\//i.test(url)) return resolve();
    const deadline = performance.now() + timeoutMs;
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      return resolve();
    }
    const end = () => {
      clearTimeout(timer);
      socket.close();
      resolve();
    };
    const timer = setTimeout(end, timeoutMs);
    socket.onopen = () => says.forEach((message) => socket.send(JSON.stringify(message)));
    // The clock is read here too: messages can come faster than they are read, and hold the timer back.
    socket.onmessage = ({ data }) => {
      if (performance.now() >= deadline || heard(data)) end();
    };
    socket.onerror = end;
    socket.onclose = end;
  });
}

/** A message's parts; none for what is not a list, as every message of NIP-01 is. */
function partsOf(data: unknown): unknown[] {
  try {
    const message: unknown = JSON.parse(data as string);
    return Array.isArray(message) ? message : [];
  } catch {
    return [];
  }
}

function fits(filter: Filter, note: Note): boolean {
  const { ids, authors, kinds, since = 0, until = Infinity } = filter;
  if (ids && !ids.includes(note.id)) return false;
  if (authors && !authors.includes(note.pubkey)) return false;
  if (kinds && !kinds.includes(note.kind)) return false;
  if (note.created_at < since || note.created_at > until) return false;
  return Object.entries(filter).every(
    ([key, want]) =>
      !key.startsWith('#') || !want || note.tags.some(([name, value]) => name === key.slice(1) && (want as string[]).includes(value)),
  );
}

/** What the relay holds that fits any of the filters. One that does not answer in full gives what had
 *  verified by then, with `answered` false. */
export async function ask(url: string, filters: readonly Filter[], options: AskOptions): Promise<Answer> {
  const { timeoutMs, most = MAX_HEARD, heard = { events: 0, size: 0, ended: false }, passed } = options;
  const found = new Map<string, Note>();
  let cut = false;
  await visit(url, timeoutMs, [['REQ', REQUEST, ...filters]], (data) => {
    // A message is text; anything else a relay sends counts by its size.
    heard.size += typeof data === 'string' ? data.length : (data as Blob).size;
    if (heard.size > Math.min(most, MAX_HEARD)) return (cut = true);
    const [type, request, event] = partsOf(data);
    if (request !== REQUEST) return false;
    if (type === 'EVENT') {
      if (++heard.events > MAX_EVENTS) return (cut = true);
      const note = readNote(event, passed);
      if (note && filters.some((filter) => fits(filter, note))) found.set(note.id, note);
      return false;
    }
    if (type === 'EOSE') heard.ended = true;
    return type === 'EOSE' || type === 'CLOSED';
  });
  return { answered: heard.ended || cut, notes: [...found.values()] };
}

/** Writes the notes, and tells for each, by its id, what the relay said of it. */
export async function tell(url: string, notes: readonly Note[], { timeoutMs }: CallOptions): Promise<Map<string, Told>> {
  const told = new Map<string, Told>(notes.map((note) => [note.id, 'silent']));
  const waiting = new Set<unknown>(told.keys());
  if (!waiting.size) return told;
  await visit(url, timeoutMs, notes.map((note) => ['EVENT', note]), (data) => {
    const [type, id, ok, why] = partsOf(data);
    if (type !== 'OK' || typeof ok !== 'boolean' || !waiting.delete(id)) return false;
    // A relay that has the note already has taken it.
    const taken = ok || (typeof why === 'string' && why.startsWith('duplicate:'));
    told.set(id as string, taken ? 'taken' : 'refused');
    return waiting.size === 0;
  });
  return told;
}
