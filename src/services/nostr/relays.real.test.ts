// The layer on two real relays (test/realRelays.ts, which says how they are run). What these tests hold of a relay,
// the two that stand in for one keep too (test/relayRules.ts).
import { describe, it, expect } from 'vitest';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { RELAYS } from '../../test/realRelays';
import { NostrError } from './errors';
import { KIND, type Kind } from './kinds';
import { MAX_NOTE_BYTES, nameOnRelays, sealNote, type Note } from './note';
import { ask } from './relay';
import { publish, readAllNotes, readNotes, type Query } from './relays';
import { waitingFrom } from './waiting';
import { DELETION, deletionNote } from '../../test/deletionNote';
import { openNote } from '../../test/openNote';

const KINDS: readonly Kind[] = Object.values(KIND);

const key = () => secp256k1.utils.randomPrivateKey();
const publicKey = (secret: Uint8Array) => bytesToHex(secp256k1.getPublicKey(secret, true));
const nameOf = (secret: Uint8Array) => nameOnRelays(publicKey(secret));
const now = () => Math.floor(Date.now() / 1000);

/** Room for a busy machine. */
const WAIT = 30_000;
/** Well under [WAIT], well over what a busy machine takes. */
const SOON = 15_000;
const through = (relays: readonly string[], timeoutMs = WAIT) => ({ relays, timeoutMs });
const [A, B] = RELAYS;
const BOTH = through([A, B]);

/** publish resolves as soon as one relay has a note: told to each by itself, each has it when this returns. */
const toEach = (notes: readonly Note[]) => Promise.all([A, B].map((url) => publish(notes, through([url]))));
/** What each relay gives by itself. */
const each = (query: Query) => Promise.all([A, B].map(async (url) => (await readNotes(query, through([url]))).notes));

async function failure(call: Promise<unknown>): Promise<string> {
  const error = await call.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  return error instanceof NostrError ? error.kind : `not a NostrError: ${String(error)}`;
}
async function timed<T>(call: () => Promise<T>): Promise<[T, number]> {
  const start = performance.now();
  return [await call(), performance.now() - start];
}

function letter(record: string, from: Uint8Array, to: Uint8Array, at = now() - 100, kind: Kind = KIND.SHARED_PAYMENT): Note {
  return sealNote({ kind, name: record, to: publicKey(to), content: record, at }, from);
}
/** A note signed by hand, for what note.ts gives no say in. */
function byHand(from: Uint8Array, kind: number, tags: string[][], content = 'sealed', at = now() - 100): Note {
  const pubkey = bytesToHex(schnorr.getPublicKey(from));
  const id = bytesToHex(sha256(utf8ToBytes(JSON.stringify([0, pubkey, at, kind, tags, content]))));
  return { id, pubkey, created_at: at, kind, tags, content, sig: bytesToHex(schnorr.sign(id, from)) };
}
const ids = (notes: readonly Note[]) => notes.map((note) => note.id);
const dOf = (note: Note) => note.tags.find(([name]) => name === 'd')![1];
const to = (...readers: Uint8Array[]): Query => ({ kinds: [KIND.SHARED_PAYMENT], to: readers.map(publicKey) });

describe.skipIf(RELAYS.length < 2)('on two real relays', () => {
  it('a. a sealed note on both is read by `to` and by `from`, once, and opens to the same text', async () => {
    const [alice, bob] = [key(), key()];
    const note = sealNote({ kind: KIND.SHARED_PAYMENT, name: 'one', to: publicKey(bob), content: 'what alice says' }, alice);
    await publish([note], BOTH);
    // Told again to each: a relay that has it says so, and that counts as taken.
    await toEach([note]);
    const byWriter = { kinds: [KIND.SHARED_PAYMENT], from: [publicKey(alice)] };
    for (const query of [to(bob), byWriter, { ...byWriter, to: [publicKey(bob)] }]) {
      expect(await each(query)).toStrictEqual([[note], [note]]);
      expect(await readNotes(query, BOTH)).toStrictEqual({ notes: [note], whole: true });
    }
    const [read] = (await readNotes(to(bob), BOTH)).notes;
    expect([openNote(read, bob), openNote(read, alice)]).toEqual(['what alice says', 'what alice says']);
  });

  it('b. a newer note of a name takes its place: the older told again is refused, and the newer still comes', async () => {
    const [alice, bob] = [key(), key()];
    const [old, fresh] = [letter('one', alice, bob, now() - 100), letter('one', alice, bob, now() - 50)];
    await toEach([old]);
    await toEach([fresh]);
    expect(await each(to(bob))).toStrictEqual([[fresh], [fresh]]);
    expect(await failure(publish([old], BOTH))).toBe('refused');
    expect(await each(to(bob))).toStrictEqual([[fresh], [fresh]]);
  });

  it('b. of two written in one second, the one of the lower id stays and the other is refused', async () => {
    const [alice, bob] = [key(), key()];
    const at = now() - 100;
    // Sealed twice, one text makes two notes: each seal has its own random nonce.
    const [low, high] = [letter('one', alice, bob, at), letter('one', alice, bob, at)].sort((x, y) => (x.id < y.id ? -1 : 1));
    await toEach([high]);
    await toEach([low]);
    expect(await failure(publish([high], BOTH))).toBe('refused');
    expect(await each(to(bob))).toStrictEqual([[low], [low]]);
  });

  it('c. a payment, a signature and a no of one writer under one `d` all stay, and wait as three', async () => {
    const [alice, bob] = [key(), key()];
    const d = bytesToHex(randomBytes(32));
    const at = now() - 100;
    const notes = [KIND.SHARED_PAYMENT, KIND.SHARED_SIGNATURE, KIND.SHARED_NO].map((kind, i) =>
      byHand(alice, kind, [['d', d], ['p', nameOf(bob)]], 'sealed', at - i),
    );
    await toEach(notes);
    const all = { kinds: KINDS, to: [publicKey(bob)] };
    expect(await each(all)).toStrictEqual([notes, notes]);
    expect(waitingFrom((await readNotes(all, BOTH)).notes, all.to)).toStrictEqual(
      notes.map((note) => ({ kind: note.kind, writer: nameOf(alice), at: note.created_at, d })),
    );
  });

  it("d. its writer's deletion takes a note away on both, and no other key's does", async () => {
    const [alice, bob, carol] = [key(), key(), key()];
    const note = letter('one', alice, bob);
    await toEach([note]);
    // By its id another's deletion is taken and does nothing; by the name it stands under, it is refused.
    await toEach([byHand(carol, DELETION, [['e', note.id]], '')]);
    const byName = byHand(carol, DELETION, [['a', `${note.kind}:${note.pubkey}:${dOf(note)}`]], '');
    expect(await failure(publish([byName], BOTH))).toBe('refused');
    expect(await each(to(bob))).toStrictEqual([[note], [note]]);

    await toEach([deletionNote([note], alice)]);
    expect(await each(to(bob))).toStrictEqual([[], []]);
    expect(await readNotes(to(bob), BOTH)).toStrictEqual({ notes: [], whole: true });
  });

  it('d. after a deletion a newer note of the name is taken; the same one, or one no newer, is refused', async () => {
    const [alice, bob] = [key(), key()];
    const note = letter('one', alice, bob);
    await toEach([note]);
    const deletion = deletionNote([note], alice);
    await toEach([deletion]);
    // The relay's words for both: "deleted: user requested deletion".
    expect(await failure(publish([note], BOTH))).toBe('refused');
    expect(await failure(publish([letter('one', alice, bob, deletion.created_at)], BOTH))).toBe('refused');
    expect(await each(to(bob))).toStrictEqual([[], []]);
    const newer = letter('one', alice, bob, deletion.created_at + 1);
    await toEach([newer]);
    expect(await each(to(bob))).toStrictEqual([[newer], [newer]]);
  });

  it('d. a deletion takes an older one too, on a relay that is behind, though its writer never named it', async () => {
    const [alice, bob] = [key(), key()];
    // Both dated ahead of this clock, as a writer's own may be: the deletion is dated no earlier than what it names.
    const [old, fresh] = [letter('one', alice, bob, now() + 300), letter('one', alice, bob, now() + 600)];
    await publish([old], through([A]));
    await publish([fresh], through([B]));
    await toEach([deletionNote([fresh], alice)]);
    expect(await each(to(bob))).toStrictEqual([[], []]);
  });

  it('e. the longest text a note is made of is taken, and the relay counts a note as we do', async () => {
    const [alice, bob] = [key(), key()];
    const seal = (length: number) =>
      sealNote({ kind: KIND.SHARED_PAYMENT, name: 'long', to: publicKey(bob), content: 'x'.repeat(length) }, alice);
    const made = (length: number) => {
      try {
        seal(length);
        return true;
      } catch {
        return false;
      }
    };
    let [most, over] = [1, MAX_NOTE_BYTES];
    while (over - most > 1) {
      const middle = Math.floor((most + over) / 2);
      if (made(middle)) most = middle;
      else over = middle;
    }
    await toEach([seal(most)]);
    for (const notes of await each(to(bob))) expect(openNote(notes[0], bob)).toBe('x'.repeat(most));

    // Padding leaves that note well under the limit, so the limit itself is tried with one made by hand.
    const sized = (bytes: number) => {
      const tags = [['d', `of ${bytes}`], ['p', nameOf(bob)]];
      const empty = utf8ToBytes(JSON.stringify(byHand(alice, KIND.SHARED_NO, tags, ''))).length;
      return byHand(alice, KIND.SHARED_NO, tags, 'x'.repeat(bytes - empty));
    };
    await toEach([sized(MAX_NOTE_BYTES)]);
    expect(await failure(publish([sized(MAX_NOTE_BYTES + 1)], BOTH))).toBe('refused');
  });

  it('f. dated 14 minutes ahead or two years back it is taken; 16 minutes ahead, or three years back, refused', async () => {
    const [alice, bob] = [key(), key()];
    const soon = letter('14 minutes', alice, bob, now() + 14 * 60);
    const old = letter('two years', alice, bob, now() - 2 * 365 * 86_400);
    await toEach([soon, old]);
    expect(await failure(publish([letter('16 minutes', alice, bob, now() + 16 * 60)], BOTH))).toBe('refused');
    expect(await failure(publish([letter('long ago', alice, bob, now() - 3 * 366 * 86_400)], BOTH))).toBe('refused');
    expect(await each(to(bob))).toStrictEqual([[soon, old], [soon, old]]);
  });

  it('g. a read of 600 keys is answered for all of them', async () => {
    const alice = key();
    const readers = Array.from({ length: 600 }, key);
    const at = now() - 100;
    // The first and last of each half of a read that is asked in two.
    const notes = [0, 499, 500, 599].map((i, n) => letter('one', alice, readers[i], at - n));
    await toEach(notes);
    expect(await each(to(...readers))).toStrictEqual([notes, notes]);
    // Both lists long: the largest request there is, 500 keys of each.
    const writers = [alice, ...Array.from({ length: 599 }, key)].map(publicKey);
    expect(await readNotes({ ...to(...readers), from: writers }, BOTH)).toStrictEqual({ notes, whole: true });
  });

  it('g. of 501 notes to one key the newest 500 come, and the oldest only when its writer is named', async () => {
    const [alice, bob, carol] = [key(), key(), key()];
    const start = now() - 1000;
    const oldest = letter('the oldest', carol, bob, start);
    const rest = Array.from({ length: 500 }, (_, i) => letter(`record ${i}`, alice, bob, start + 1 + i));
    await toEach([oldest, ...rest]);
    const newestFirst = ids([...rest].reverse());
    for (const notes of await each(to(bob))) expect(ids(notes)).toEqual(newestFirst);
    expect(await each({ ...to(bob), from: [publicKey(carol)] })).toStrictEqual([[oldest], [oldest]]);
  }, 120_000);

  it('k. by name one comes, and not another of the same writer, nor another writer’s under that name, first or second', async () => {
    const [alice, bob, carol] = [key(), key(), key()];
    const [one, two, own] = [letter('one', alice, bob), letter('two', alice, bob), letter('own', carol, bob)];
    // A relay keeps a note by its first `d` and finds it by any: these all stand, each newer than what is asked for.
    const under = Array.from({ length: 20 }, (_, i) =>
      byHand(carol, KIND.SHARED_PAYMENT, [['d', `fresh ${i}`], ['d', dOf(one)], ['p', nameOf(bob)]], 'sealed', now() - 50 + i),
    );
    await toEach([one, two, own, ...under]);
    const named = [{ from: publicKey(carol), d: dOf(own) }, { from: publicKey(alice), d: dOf(one) }];
    for (const notes of await each({ ...to(bob), named })) expect(ids(notes).sort()).toEqual(ids([one, own]).sort());
    expect((await readNotes({ ...to(bob), named }, BOTH)).whole).toBe(true);
    // The writers in one list and the names in another: what that would give.
    const [url] = RELAYS;
    const together = { kinds: [KIND.SHARED_PAYMENT], '#p': [nameOf(bob)], authors: [nameOf(alice), nameOf(carol)], '#d': [dOf(one), dOf(own)], limit: 2 };
    expect(ids((await ask(url, [together], { timeoutMs: WAIT })).notes)).not.toContain(one.id);
  });

  it('h. beside a relay at a dead address, what is written and read still gets through, in time', async () => {
    // An address kept for documentation: nothing ever answers there.
    const dead = 'ws://192.0.2.1';
    const [alice, bob] = [key(), key()];
    const [old, fresh] = [letter('one', alice, bob, now() - 100), letter('one', alice, bob, now() - 50)];
    // The older on one relay, the newer on the other, as when each was down once.
    const [, first] = await timed(() => publish([old], through([dead, A])));
    const [, second] = await timed(() => publish([fresh], through([dead, B])));
    expect(Math.max(first, second)).toBeLessThan(SOON);

    const [read, took] = await timed(() => readNotes(to(bob), through([dead, A, B], 5000)));
    expect(read).toStrictEqual({ notes: [fresh, old], whole: false });
    expect(took).toBeLessThan(SOON);
    expect(waitingFrom(read.notes, [publicKey(bob)])).toStrictEqual([
      { kind: KIND.SHARED_PAYMENT, writer: nameOf(alice), at: fresh.created_at, d: dOf(fresh) },
    ]);
  });

  it('i. who asks for all gets 1,200 notes, whole, by the readers and by the writers alone', async () => {
    const [alice, carol, bob, dan] = [key(), key(), key(), key()];
    const kinds = [KIND.SHARED_PAYMENT, KIND.SHARED_SIGNATURE];
    const notes = Array.from({ length: 1200 }, (_, i) =>
      letter(`record ${i}`, i % 2 ? carol : alice, i % 3 ? bob : dan, now() - 1000 - Math.floor(i / 3), kinds[i % 5 ? 0 : 1]),
    );
    await toEach(notes);
    const from = [alice, carol].map(publicKey);
    // A relay looks the two up in different ways, and each must give the newest first.
    for (const query of [{ kinds, from, to: [bob, dan].map(publicKey) }, { kinds, from }]) {
      for (const url of [A, B]) {
        const read = await readAllNotes(query, through([url]));
        expect(read.whole).toBe(true);
        expect(ids(read.notes).sort()).toEqual(ids(notes).sort());
      }
      expect((await readNotes(query, BOTH)).whole).toBe(false);
    }
  }, 180_000);

  it('j. of more notes of one second than one answer holds, the older are read all the same, and it is not whole', async () => {
    const [alice, bob] = [key(), key()];
    const at = now() - 500;
    const crowd = Array.from({ length: 600 }, (_, i) => letter(`one second ${i}`, alice, bob, at));
    const older = Array.from({ length: 20 }, (_, i) => letter(`older ${i}`, alice, bob, at - 10 - i));
    await toEach([...crowd, ...older]);
    const read = await readAllNotes({ ...to(bob), from: [publicKey(alice)] }, through([A]));
    expect([read.notes.length, read.whole]).toEqual([520, false]);
    expect(ids(read.notes)).toEqual(expect.arrayContaining(ids(older)));
  }, 180_000);
});
