// The relays (services/nostr/relays.ts) in memory, for vi.mock of that module: what is published is held as a relay
// holds it (relayRules.ts), and a read answers from it.

import { NostrError } from '../services/nostr/errors';
import { filtersOf, type Query } from '../services/nostr/filters';
import { DELETION } from './deletionNote';
import { readNote, type Note } from '../services/nostr/note';
import { ofAll, readFrom, type Ask } from '../services/nostr/pages';
import type { NotesRead } from '../services/nostr/relays';
import { relayStore } from './relayRules';

/** What the relays hold. */
const near = relayStore();
/** One that is behind. */
const far = relayStore();

export type RelayCall = { publish: Note[] } | { read: Query };

export const fakeRelays = {
  /** No relay answers. */
  down: false,
  /** Every relay says no to what is written. */
  refusing: false,
  /** A note dated after this is refused, as relays refuse one from the future. */
  latest: Infinity,
  /** Each answer waits for this. */
  hold: Promise.resolve() as Promise<unknown>,
  /** Each answer to what is written waits for this too. */
  holdWrites: Promise.resolve() as Promise<unknown>,
  calls: [] as RelayCall[],
  /** Called as a call arrives, before it is answered. */
  onCall: (() => undefined) as (call: RelayCall) => unknown,
  /** What another relay, one that is behind, still holds: a read gives these beside the others. It misses what the
   *  others take; a note they refuse, as older, it may take, and then the write resolves. */
  get behind(): Note[] {
    return far.held;
  },
  set behind(notes: Note[]) {
    far.held = notes;
  },
  /** The relay that holds the notes answers no read, and still hears what is written. The other one, which
   *  holds [behind], answers, and takes what is written too. A read is not whole then. */
  silent: false,
  /** The relay that holds the notes is heard for this many, the newest, and a read to the end has no room for more:
   *  it stops short there. */
  stopsAfter: undefined as number | undefined,
  notes: (): Note[] => near.held.filter((note) => note.kind !== DELETION),
  /** What another phone wrote: held as its newest, with no call of this one's. */
  given(notes: readonly Note[]) {
    notes.forEach(near.stand);
  },
  lose(note: Note) {
    near.held = near.held.filter((other) => other.id !== note.id);
  },
  reset() {
    near.clear();
    far.clear();
    Object.assign(fakeRelays, { down: false, refusing: false, latest: Infinity, hold: Promise.resolve(), holdWrites: Promise.resolve(), calls: [], silent: false, stopsAfter: undefined, onCall: () => undefined });
  },
};

async function arrives(call: RelayCall) {
  fakeRelays.calls.push(call);
  await fakeRelays.onCall(call);
  await fakeRelays.hold;
}

export async function publish(notes: readonly Note[]): Promise<void> {
  // With nothing to write, nobody is asked.
  if (!notes.length) {
    fakeRelays.calls.push({ publish: [] });
    return;
  }
  near.tick();
  far.tick();
  await arrives({ publish: [...notes] });
  await fakeRelays.holdWrites;
  if (fakeRelays.down) throw new NostrError('unreachable');
  if (fakeRelays.refusing || notes.some((note) => note.created_at > fakeRelays.latest)) throw new NostrError('refused');
  let refused = false;
  for (const note of notes) {
    const [here] = near.write(note);
    // The other's word counts when the first will not take the note, if it was given something to hold, and when it
    // is the one that answers. A deletion reaches it always.
    const counts = fakeRelays.silent || (!here && far.held.some((other) => other.kind !== DELETION));
    const [there] = counts || note.kind === DELETION ? far.write(note) : [false];
    if (!here && !there) refused = true;
  }
  if (refused) throw new NostrError('refused');
}

async function read(query: Query, toEnd: boolean): Promise<NotesRead> {
  const filters = filtersOf(query);
  // No list of keys has any in it: nobody is asked.
  if (!filters.length) {
    fakeRelays.calls.push({ read: query });
    return { notes: [], whole: true };
  }
  await arrives({ read: query });
  if (fakeRelays.down) throw new NostrError('unreachable');
  // One question to one of the two.
  const asks =
    (relay: typeof near): Ask =>
    async (filters) => {
      if (relay === near && fakeRelays.silent) return { answered: false, ended: false, events: 0, size: 0, notes: [] };
      const stops = relay === near ? fakeRelays.stopsAfter : undefined;
      const sent = relay.answer(filters).slice(0, stops);
      return { answered: true, ended: true, events: sent.length, size: stops === undefined ? 0 : Infinity, notes: sent.filter((note) => !!readNote(note)) };
    };
  const reads = (await Promise.all([near, far].map((relay) => readFrom(filters, asks(relay), toEnd)))).flat();
  const all = new Map(reads.flatMap((each) => each.notes).map((note) => [note.id, note]));
  return { notes: [...all.values()].sort((a, b) => b.created_at - a.created_at), ...ofAll(reads) };
}

export const readNotes = (query: Query) => read(query, false);
export const readAllNotes = (query: Query & { from: readonly string[] }) => read(query, true);
