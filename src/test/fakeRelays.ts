// The relays (services/nostr/relays.ts) in memory, for vi.mock of that module: what is published is held as a relay
// holds it, and a read answers from it.

import { NostrError } from '../services/nostr/errors';
import { DELETION, KINDS } from '../services/nostr/kinds';
import { nameOnRelays, readNote, type Note } from '../services/nostr/note';
import type { Query } from '../services/nostr/relays';
import { waitingFrom, type Waiting } from '../services/nostr/waiting';

const tag = (note: Note, name: string) => note.tags.find((t) => t[0] === name)?.[1];
/** What a note stands under, written as NIP-09 names it. */
const under = (note: Note) => `${note.kind}:${note.pubkey}:${tag(note, 'd')}`;

const held = new Map<string, Note>();

export const fakeRelays = {
  /** No relay answers. */
  down: false,
  /** Every relay says no to what is written. */
  refusing: false,
  /** A note dated after this is refused, as relays refuse one from the future. */
  latest: Infinity,
  /** Each answer waits for this. */
  hold: Promise.resolve() as Promise<unknown>,
  calls: [] as ({ publish: Note[] } | { read: Query })[],
  /** What another relay, one that is behind, still holds: a read gives these beside the others. */
  behind: [] as Note[],
  notes: (): Note[] => [...held.values()],
  lose(note: Note) {
    if (held.get(under(note))?.id === note.id) held.delete(under(note));
  },
  reset() {
    held.clear();
    Object.assign(fakeRelays, { down: false, refusing: false, latest: Infinity, hold: Promise.resolve(), calls: [], behind: [] });
  },
};

/** NIP-09: its writer's own, by id or by what they stand under. */
function takeBack(deletion: Note) {
  for (const [at, note] of held) {
    if (note.pubkey !== deletion.pubkey) continue;
    const named = deletion.tags.some(([t, v]) => (t === 'e' && v === note.id) || (t === 'a' && v === at && note.created_at <= deletion.created_at));
    if (named) held.delete(at);
  }
}

export async function publish(notes: readonly Note[]): Promise<void> {
  fakeRelays.calls.push({ publish: [...notes] });
  await fakeRelays.hold;
  if (fakeRelays.down) throw new NostrError('unreachable');
  if (fakeRelays.refusing || notes.some((note) => note.created_at > fakeRelays.latest)) throw new NostrError('refused');
  let older = false;
  for (const note of notes) {
    if (note.kind === DELETION) {
      takeBack(note);
      continue;
    }
    const was = held.get(under(note));
    if (was && was.created_at > note.created_at) older = true;
    // Of two of one time, the lower id stays (NIP-01).
    else if (!was || was.created_at < note.created_at || note.id < was.id) held.set(under(note), note);
  }
  if (older) throw new NostrError('refused', 'a newer note is held');
}

export async function readNotes(query: Query): Promise<Note[]> {
  if (!query.to && !query.from) throw new Error('a read names who the notes are to, or who wrote them');
  fakeRelays.calls.push({ read: query });
  await fakeRelays.hold;
  if (fakeRelays.down) throw new NostrError('unreachable');
  const kinds: readonly number[] = query.kinds;
  const to = query.to?.map(nameOnRelays);
  const from = query.from?.map(nameOnRelays);
  const all = new Map([...fakeRelays.notes(), ...fakeRelays.behind].map((n) => [n.id, n]));
  return [...all.values()]
    .filter((n) => kinds.includes(n.kind) && (!to || to.includes(tag(n, 'p') ?? '')) && (!from || from.includes(n.pubkey)) && !!readNote(n))
    .sort((a, b) => b.created_at - a.created_at);
}

export async function waitingFor(keys: readonly string[]): Promise<Waiting[]> {
  return waitingFrom(await readNotes({ kinds: KINDS, to: keys }), keys);
}
