// What our relays (strfry, under our rules) do with a note and with a filter, for the two that stand in for one:
// fakeNostrRelay.ts on a socket, fakeRelays.ts in memory. A real relay is asked for the same in
// services/nostr/relays.real.test.ts. It owes nothing to the code under test.

import { utf8ToBytes } from '@noble/hashes/utils';
import type { Note } from '../services/nostr/note';
import type { Filter } from '../services/nostr/relay';

const DELETION = 5;
const addressOf = (note: Note) => `${note.kind}:${note.pubkey}:${note.tags.find((tag) => tag[0] === 'd')?.[1] ?? ''}`;

function matches(filter: Filter, note: Note): boolean {
  return Object.entries(filter).every(([key, value]) => {
    if (key === 'since') return note.created_at >= (value as number);
    if (key === 'until') return note.created_at <= (value as number);
    const want = value as unknown[];
    if (key === 'ids') return want.includes(note.id);
    if (key === 'authors') return want.includes(note.pubkey);
    if (key === 'kinds') return want.includes(note.kind);
    return key[0] !== '#' || note.tags.some((tag) => tag[0] === key[1] && want.includes(tag[1]));
  });
}

export function relayStore() {
  let held: Note[] = [];
  // What a deletion named, remembered: ids, and names up to the deletion's time, each under its writer.
  const ids = new Set<string>();
  const names = new Map<string, number>();
  // Its clock is its own, and never runs back: the latest it was shown, as a test may set the phone's back.
  let clock = 0;
  const tick = () => (clock = Math.max(clock, Math.floor(Date.now() / 1000)));
  const deleted = (note: Note) => ids.has(`${note.pubkey}:${note.id}`) || note.created_at <= (names.get(addressOf(note)) ?? -1);

  return {
    /** Takes note of the time, as a relay's clock runs on whether or not it answers. */
    tick,
    get held() {
      return held;
    },
    /** Holds these, with no check at all. */
    set held(notes: Note[]) {
      held = [...notes];
    },
    /** Holds this in the place of what stood under its name, with no check at all. */
    stand(note: Note) {
      const at = held.findIndex((other) => addressOf(other) === addressOf(note));
      held = at < 0 ? [...held, note] : held.map((other, i) => (i === at ? note : other));
    },
    /** Its OK to a note that is signed right. */
    write(note: Note): [boolean, string] {
      const now = tick();
      const size = utf8ToBytes(JSON.stringify(note)).length;
      if (size > 65_536) return [false, `invalid: event too large: ${size}`];
      if (note.created_at > now + 900) return [false, 'invalid: created_at too late'];
      if (note.created_at < now - 94_608_000) return [false, 'invalid: created_at too early'];
      if (held.some((other) => other.id === note.id)) return [true, 'duplicate: have this event'];
      let old: Note | undefined;
      if (note.kind === DELETION) {
        const named = (letter: string) => note.tags.filter(([tag]) => tag === letter).map(([, value]) => value);
        if (named('a').some((name) => name.split(':')[1] !== note.pubkey)) return [false, "invalid: can't delete other user's events"];
        for (const id of named('e')) ids.add(`${note.pubkey}:${id}`);
        for (const name of named('a')) names.set(name, Math.max(note.created_at, names.get(name) ?? 0));
        held = held.filter((other) => other.kind === DELETION || !deleted(other));
      } else if (deleted(note)) {
        return [false, 'deleted: user requested deletion'];
      } else if (note.kind >= 30_000 && note.kind < 40_000) {
        old = held.find((other) => addressOf(other) === addressOf(note));
        if (old && (old.created_at > note.created_at || (old.created_at === note.created_at && old.id < note.id))) {
          return [false, 'replaced: have newer event'];
        }
      }
      held = old ? held.map((other) => (other === old ? note : other)) : [...held, note];
      return [true, ''];
    },
    /** What it gives: the newest first, 500 a filter at most, each note once. With `gives`, that many a filter,
     *  whatever is asked: a relay with a limit of its own. */
    answer(filters: readonly Filter[], gives?: number): Note[] {
      const newest = [...held].sort((a, b) => b.created_at - a.created_at);
      const found = filters.flatMap((filter) =>
        newest.filter((note) => matches(filter, note)).slice(0, gives ?? Math.min(filter.limit ?? 500, 500)),
      );
      return [...new Set(found)];
    },
    clear() {
      held = [];
      ids.clear();
      names.clear();
      clock = 0;
    },
  };
}
