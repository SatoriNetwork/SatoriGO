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
  /** What another relay, one that is behind, still holds: a read gives these beside the others. */
  behind: [] as Note[],
  /** The relay that holds the notes answers no read, and still hears what is written. The other one, which
   *  holds [behind], answers, and takes what is written too. */
  silent: false,
  notes: (): Note[] => [...held.values()],
  /** What another phone wrote: held as its newest, with no call of this one's. */
  given(notes: readonly Note[]) {
    for (const note of notes) held.set(under(note), note);
  },
  lose(note: Note) {
    if (held.get(under(note))?.id === note.id) held.delete(under(note));
  },
  reset() {
    held.clear();
    Object.assign(fakeRelays, { down: false, refusing: false, latest: Infinity, hold: Promise.resolve(), holdWrites: Promise.resolve(), calls: [], behind: [], silent: false, onCall: () => undefined });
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

/** Whether the other relay, the one that answers while the first is silent, takes it. */
function otherTakes(note: Note): boolean {
  const was = fakeRelays.behind.find((n) => under(n) === under(note));
  if (!fakeRelays.silent || (was && was.created_at >= note.created_at)) return false;
  fakeRelays.behind = [...fakeRelays.behind.filter((n) => n !== was), note];
  return true;
}

async function arrives(call: RelayCall) {
  fakeRelays.calls.push(call);
  await fakeRelays.onCall(call);
  await fakeRelays.hold;
}

export async function publish(notes: readonly Note[]): Promise<void> {
  await arrives({ publish: [...notes] });
  await fakeRelays.holdWrites;
  if (fakeRelays.down) throw new NostrError('unreachable');
  if (fakeRelays.refusing || notes.some((note) => note.created_at > fakeRelays.latest)) throw new NostrError('refused');
  let older = false;
  for (const note of notes) {
    if (note.kind === DELETION) {
      takeBack(note);
      continue;
    }
    const other = otherTakes(note);
    const was = held.get(under(note));
    if (was && was.created_at > note.created_at) older ||= !other;
    // Of two of one time, the lower id stays (NIP-01).
    else if (!was || was.created_at < note.created_at || note.id < was.id) held.set(under(note), note);
  }
  if (older) throw new NostrError('refused', 'a newer note is held');
}

export async function readNotes(query: Query): Promise<Note[]> {
  if (!query.to && !query.from) throw new Error('a read names who the notes are to, or who wrote them');
  await arrives({ read: query });
  if (fakeRelays.down) throw new NostrError('unreachable');
  const kinds: readonly number[] = query.kinds;
  const to = query.to?.map(nameOnRelays);
  const from = query.from?.map(nameOnRelays);
  const all = new Map([...(fakeRelays.silent ? [] : fakeRelays.notes()), ...fakeRelays.behind].map((n) => [n.id, n]));
  return [...all.values()]
    .filter((n) => kinds.includes(n.kind) && (!to || to.includes(tag(n, 'p') ?? '')) && (!from || from.includes(n.pubkey)) && !!readNote(n))
    .sort((a, b) => b.created_at - a.created_at);
}

export async function waitingFor(keys: readonly string[]): Promise<Waiting[]> {
  return waitingFrom(await readNotes({ kinds: KINDS, to: keys }), keys);
}
