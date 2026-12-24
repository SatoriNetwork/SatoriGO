import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { fakeNostrRelay, type FakeRelay } from '../../test/fakeNostrRelay';
import { NostrError } from './errors';
import { KIND, type Kind } from './kinds';
import { nameOnRelays, sealNote, type Note } from './note';
import { readFrom, type Ask } from './pages';
import type { Filter } from './relay';
import { publish, readAllNotes, readNotes, type Query, type RelayOptions } from './relays';
import { waitingFrom } from './waiting';
import * as memory from '../../test/fakeRelays';
import { DELETION, deletionNote } from '../../test/deletionNote';
import { junkNote } from '../../test/fakeGroups';

// The real readNote, slow when a test says so, as on a slow phone. The time it takes is put on the clock and not
// spent, so nothing hangs on how fast the machine is.
const slow = vi.hoisted(() => ({ ms: 0, spent: 0 }));
vi.mock('./note', async (importOriginal) => {
  const real = await importOriginal<typeof import('./note')>();
  const readNote: typeof real.readNote = (...args) => {
    slow.spent += slow.ms;
    return real.readNote(...args);
  };
  return { ...real, readNote };
});

const testSecret = (who: string) => sha256(utf8ToBytes(`relays test key of ${who}`));
const ALICE = testSecret('alice');
const BOB = testSecret('bob');
const CAROL = testSecret('carol');
const publicKey = (secret: Uint8Array) => bytesToHex(secp256k1.getPublicKey(secret, true));
const nameOf = (secret: Uint8Array) => nameOnRelays(publicKey(secret));

const NOW = Math.floor(Date.now() / 1000);
function letter(record: string, { from = ALICE, to = BOB, kind = KIND.SHARED_PAYMENT as Kind, at = NOW - 100 } = {}): Note {
  return sealNote({ kind, name: record, to: publicKey(to), content: record, at }, from);
}
/** A note signed by hand: its `d` is the one asked for, or none at all, which [sealNote] gives no say in. */
function byHand(d: string | null, { from = ALICE, kind = KIND.SHARED_PAYMENT as Kind, at = NOW - 100, content = 'sealed' } = {}): Note {
  const tags = [...(d === null ? [] : [['d', d]]), ['p', nameOf(BOB)]];
  const says = { pubkey: bytesToHex(schnorr.getPublicKey(from)), created_at: at, kind, tags, content };
  const id = bytesToHex(sha256(utf8ToBytes(JSON.stringify([0, says.pubkey, at, kind, says.tags, says.content]))));
  return { id, ...says, sig: bytesToHex(schnorr.sign(id, from)) };
}
const TO_BOB = { kinds: [KIND.SHARED_PAYMENT], to: [publicKey(BOB)] };
const dOf = (note: Note) => note.tags.find(([name]) => name === 'd')![1];

/** For a call that waits its time out, with answers that have to arrive first: room for a busy machine. */
const WAITS = 3000;
/** For a call that has no reason to wait its time out. */
const LONG = 30_000;
/** Well under [LONG], well over what a busy machine takes. */
const SOON = 15_000;

const ids = (notes: readonly Note[]) => notes.map((note) => note.id);
async function timed<T>(call: () => Promise<T>): Promise<[T, number]> {
  const start = performance.now();
  return [await call(), performance.now() - start];
}
async function failure(call: Promise<unknown>): Promise<string> {
  const error = await call.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  return error instanceof NostrError ? error.kind : `not a NostrError: ${String(error)}`;
}

let a: FakeRelay;
let b: FakeRelay;
let c: FakeRelay;
/** An address nothing listens on. */
let down: string;
const through = (timeoutMs: number, ...relays: (FakeRelay | string)[]): RelayOptions => ({
  relays: relays.map((relay) => (typeof relay === 'string' ? relay : relay.url)),
  timeoutMs,
});

/** Every filter sent to a relay from here on. */
function asked(): () => Filter[] {
  const send = vi.spyOn(WebSocket.prototype, 'send');
  return () => send.mock.calls.flatMap(([data]) => (JSON.parse(data as string) as [string, string, ...Filter[]]).slice(2) as Filter[]);
}

beforeEach(async () => {
  Object.assign(slow, { ms: 0, spent: 0 });
  [a, b, c] = await Promise.all([fakeNostrRelay(), fakeNostrRelay(), fakeNostrRelay()]);
  const gone = await fakeNostrRelay();
  down = gone.url;
  await gone.close();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([a.close(), b.close(), c.close()]);
});

describe('1. one relay alive of three, one down and one that never answers', () => {
  beforeEach(() => {
    b.manners.silent = true;
  });

  it('a write resolves without waiting for the silent one, whose write goes on until its time is up', async () => {
    const note = letter('one');
    const [, took] = await timed(() => publish([note], through(LONG, down, b, c)));
    expect(took).toBeLessThan(SOON);
    expect(c.held()).toStrictEqual([note]);
    expect(b.open()).toBe(1);
  });

  it('a read gives what that one holds, is not whole, and ends at the time limit', async () => {
    const notes = [letter('one', { at: NOW - 50 }), letter('two', { at: NOW - 60 })];
    c.put(...notes);
    const [got, took] = await timed(() => readNotes(TO_BOB, through(WAITS, down, b, c)));
    expect(got).toStrictEqual({ notes, whole: false });
    expect(took).toBeLessThan(SOON);
  });

  it('a relay that is only slow still gets the note', async () => {
    b.manners.silent = false;
    b.manners.delayMs = 1500;
    const note = letter('one');
    await publish([note], through(LONG, b, c));
    expect(b.held()).toStrictEqual([]);
    await vi.waitFor(() => expect(b.held()).toStrictEqual([note]), { timeout: SOON });
  });

  it('notes that came from a relay that never says that was all are read', async () => {
    const note = letter('one');
    a.manners.ending = 'nothing';
    a.put(note);
    expect(await readNotes(TO_BOB, through(WAITS, a, down))).toStrictEqual({ notes: [note], whole: false });
  });
});

describe('2. no relay', () => {
  it('that is up: neither a write nor a read', async () => {
    expect(await failure(publish([letter('one')], through(WAITS, down)))).toBe('unreachable');
    expect(await failure(readNotes(TO_BOB, through(WAITS, down)))).toBe('unreachable');
  });

  it('that answers: neither a write nor a read', async () => {
    a.manners.silent = b.manners.silent = true;
    expect(await failure(publish([letter('one')], through(400, a, b, down)))).toBe('unreachable');
    expect(await failure(readNotes(TO_BOB, through(400, a, b, down)))).toBe('unreachable');
  });

  it('at all, in the list given: the same', async () => {
    expect(await failure(publish([letter('one')], through(WAITS)))).toBe('unreachable');
    expect(await failure(readNotes(TO_BOB, through(WAITS)))).toBe('unreachable');
  });

  it('but one alive with nothing: an empty list', async () => {
    b.manners.silent = true;
    expect(await readNotes(TO_BOB, through(WAITS, down, b, c))).toStrictEqual({ notes: [], whole: false });
  });
});

describe('3. relays that say no', () => {
  it('all of them: refused', async () => {
    a.manners.refuses = b.manners.refuses = 'blocked: no';
    expect(await failure(publish([letter('one')], through(WAITS, a, b)))).toBe('refused');
  });

  it('beside one that is down or mute: refused, not unreachable', async () => {
    a.manners.refuses = 'blocked: no';
    b.manners.silent = true;
    expect(await failure(publish([letter('one')], through(WAITS, a, b, down)))).toBe('refused');
  });

  it('beside one that takes it: written', async () => {
    a.manners.refuses = b.manners.refuses = 'blocked: no';
    const note = letter('one');
    await publish([note], through(LONG, a, b, c));
    expect(c.held()).toStrictEqual([note]);
  });

  it('each note must be taken by one, whichever one', async () => {
    const [one, two] = [letter('one'), letter('two')];
    a.put(letter('one', { at: NOW }));
    b.put(letter('two', { at: NOW }));
    await publish([one, two], through(LONG, a, b));
  });

  it('a note none takes is refused, though others were taken', async () => {
    a.put(letter('two', { at: NOW }));
    b.put(letter('two', { at: NOW }));
    expect(await failure(publish([letter('one'), letter('two')], through(WAITS, a, b)))).toBe('refused');
  });
});

describe('4. relays that do not hold the same', () => {
  const old = letter('one', { at: NOW - 200 });
  const fresh = letter('one', { at: NOW - 100 });
  beforeEach(() => {
    a.put(old);
    b.put(fresh);
    c.put(fresh);
  });

  it('a read gives both, each once, the newer first, and is whole', async () => {
    expect(await readNotes(TO_BOB, through(LONG, a, b, c))).toStrictEqual({ notes: [fresh, old], whole: true });
  });

  it('nor is it whole without the one that has the newer, and what the other holds is given', async () => {
    b.manners.silent = true;
    expect(await readNotes(TO_BOB, through(WAITS, a, b))).toStrictEqual({ notes: [old], whole: false });
  });

  it('nor when one of them sends notes and never says that was all, and the other does', async () => {
    a.manners.ending = 'nothing';
    expect(await readNotes(TO_BOB, through(WAITS, a, b))).toStrictEqual({ notes: [fresh, old], whole: false });
  });

  it('what waits is named once, by the newer time', async () => {
    expect(waitingFrom((await readNotes(TO_BOB, through(LONG, a, b, c))).notes, TO_BOB.to)).toStrictEqual([
      { kind: KIND.SHARED_PAYMENT, writer: nameOf(ALICE), at: NOW - 100, d: dOf(fresh) },
    ]);
  });
});

describe('5. things under one `d`', () => {
  const D = 'f'.repeat(64);
  const E = 'e'.repeat(64);
  const ALL = { kinds: [KIND.SHARED_PAYMENT, KIND.SHARED_SIGNATURE, KIND.SHARED_NO], to: [publicKey(BOB)] };
  const named = async () =>
    waitingFrom((await readNotes(ALL, through(LONG, a, b, c))).notes, ALL.to).map(({ kind, writer, at, d }) => `${kind} ${writer} ${NOW - at} ${d}`).sort();

  it('a payment, a signature and a no of one writer are three', async () => {
    a.put(byHand(D, { at: NOW - 1 }));
    b.put(byHand(D, { kind: KIND.SHARED_SIGNATURE, at: NOW - 2 }));
    c.put(byHand(D, { kind: KIND.SHARED_NO, at: NOW - 3 }));
    expect(await named()).toEqual(
      [`${KIND.SHARED_PAYMENT} ${nameOf(ALICE)} 1 ${D}`, `${KIND.SHARED_SIGNATURE} ${nameOf(ALICE)} 2 ${D}`, `${KIND.SHARED_NO} ${nameOf(ALICE)} 3 ${D}`].sort(),
    );
  });

  it('two writers are two, and one writer under two names is two', async () => {
    a.put(byHand(D, { at: NOW - 1 }), byHand(D, { from: CAROL, at: NOW - 2 }), byHand(E, { at: NOW - 3 }));
    expect(await named()).toEqual(
      [`${KIND.SHARED_PAYMENT} ${nameOf(ALICE)} 1 ${D}`, `${KIND.SHARED_PAYMENT} ${nameOf(CAROL)} 2 ${D}`, `${KIND.SHARED_PAYMENT} ${nameOf(ALICE)} 3 ${E}`].sort(),
    );
  });

  it('a note with no `d` tag has an empty one', async () => {
    a.put(byHand(null, { at: NOW - 1 }));
    expect(waitingFrom((await readNotes(TO_BOB, through(LONG, a))).notes, TO_BOB.to)).toStrictEqual([
      { kind: KIND.SHARED_PAYMENT, writer: nameOf(ALICE), at: NOW - 1, d: '' },
    ]);
  });
});

describe('6. what is asked', () => {
  const others = Array.from({ length: 598 }, (_, i) => bytesToHex(sha256(utf8ToBytes(`key ${i}`))));

  it('600 keys it is to: in parts of 500, and all the answers put together', async () => {
    const first = letter('first', { at: NOW - 1 });
    const last = letter('last', { to: CAROL, at: NOW - 2 });
    a.put(first, last);
    const filters = asked();
    const got = await readNotes({ kinds: [KIND.SHARED_PAYMENT], to: [publicKey(BOB), ...others, publicKey(CAROL)] }, through(LONG, a));
    expect(got).toStrictEqual({ notes: [first, last], whole: true });
    expect(filters().map((filter) => [filter['#p']?.length, filter.limit, filter.authors])).toEqual([
      [500, 500, undefined],
      [100, 500, undefined],
    ]);
  });

  it('and is not whole when one relay leaves one of the parts unanswered, whichever others are answered', async () => {
    const first = letter('first');
    a.put(first);
    b.put(first, letter('last', { to: CAROL }));
    b.manners.deafTo = nameOf(CAROL);
    const got = await readNotes({ kinds: [KIND.SHARED_PAYMENT], to: [publicKey(BOB), ...others, publicKey(CAROL)] }, through(WAITS, a, b));
    expect(got).toStrictEqual({ notes: [first], whole: false });
  });

  it('600 writers: in parts, each still asking who it is to', async () => {
    const first = letter('first', { at: NOW - 1 });
    const last = letter('last', { from: CAROL, at: NOW - 2 });
    a.put(first, last, letter('to carol', { to: CAROL }));
    const filters = asked();
    const got = await readNotes({ ...TO_BOB, from: [publicKey(ALICE), ...others, publicKey(CAROL)] }, through(LONG, a));
    expect(got).toStrictEqual({ notes: [first, last], whole: true });
    expect(filters().map((filter) => [filter['#p']?.length, filter.authors?.length])).toEqual([
      [1, 500],
      [1, 100],
    ]);
  });

  it('only notes of the kinds named', async () => {
    const payment = letter('one', { kind: KIND.CHANNEL_PAYMENT });
    a.put(payment, letter('two'));
    expect(await readNotes({ kinds: [KIND.CHANNEL_PAYMENT], from: [publicKey(ALICE)] }, through(LONG, a))).toStrictEqual({ notes: [payment], whole: true });
  });

  it('with neither who it is to nor who wrote it, nothing: it throws', async () => {
    await expect(readNotes({ kinds: [KIND.SHARED_PAYMENT] }, through(LONG, a))).rejects.toThrow('a read names');
    expect(a.visits()).toBe(0);
  });

  it('by name: only the notes of those names, of those writers, in one question and one of each', async () => {
    const [one, two, three] = [letter('one'), letter('two', { from: CAROL }), letter('three')];
    const late = { at: NOW - 1 };
    a.put(one, two, three, byHand(dOf(one), { from: CAROL, ...late }), byHand(dOf(two), late));
    const filters = asked();
    const named = [{ from: publicKey(ALICE), d: dOf(one) }, { from: nameOf(CAROL), d: dOf(two) }];
    const got = await readNotes({ ...TO_BOB, named }, through(LONG, a));
    expect(ids(got.notes).sort()).toEqual(ids([one, two]).sort());
    expect(got.whole).toBe(true);
    expect(filters()).toEqual(
      [[ALICE, one], [CAROL, two]].map(([from, note]) => ({
        kinds: [KIND.SHARED_PAYMENT],
        limit: 1,
        '#p': [nameOf(BOB)],
        authors: [nameOf(from as Uint8Array)],
        '#d': [dOf(note as Note)],
      })),
    );
    expect(a.visits()).toBe(1);
  });

  it('by name: whole when every relay ended its answer, and not when one refuses the question', async () => {
    const one = letter('one');
    a.put(one);
    const query = { ...TO_BOB, named: [{ from: publicKey(ALICE), d: dOf(one) }] };
    expect(await readNotes(query, through(LONG, a, b))).toStrictEqual({ notes: [one], whole: true });
    b.manners.ending = 'closed';
    expect(await readNotes(query, through(LONG, a, b))).toStrictEqual({ notes: [one], whole: false });
  });

  it('by name: a writer who puts many under its own name leaves the others their answer, and the question whole', async () => {
    const one = letter('one');
    a.put(one);
    const writers = Array.from({ length: 5 }, (_, i) => publicKey(testSecret(`writer ${i}`)));
    // Together more than one call takes. A relay keeps each by its first name and finds it by the second.
    for (const [w, writer] of writers.entries())
      a.put(...Array.from({ length: 500 }, (_, i) => junkNote(writer, publicKey(BOB), [`fresh ${i}`, `own ${w}`], NOW + i, KIND.SHARED_PAYMENT)));
    const named = [...writers.map((from, w) => ({ from, d: `own ${w}` })), { from: publicKey(ALICE), d: dOf(one) }];
    expect(await readNotes({ ...TO_BOB, named }, through(LONG, a))).toStrictEqual({ notes: [one], whole: true });
  });

  it('an empty list of names asks no relay', async () => {
    a.put(letter('one'));
    expect(await readNotes({ ...TO_BOB, named: [] }, through(LONG, a))).toStrictEqual({ notes: [], whole: true });
    expect(a.visits()).toBe(0);
  });

  it('a list of no keys asks no relay and gives nothing', async () => {
    a.put(letter('one'));
    expect(await readNotes({ ...TO_BOB, to: [] }, through(LONG, a))).toStrictEqual({ notes: [], whole: true });
    expect(await readNotes({ ...TO_BOB, from: [] }, through(LONG, a))).toStrictEqual({ notes: [], whole: true });
    expect(a.visits()).toBe(0);
  });
});

describe('7. a relay that floods, beside a good one', () => {
  it('takes nothing from the good one, and the read ends in its time', async () => {
    const notes = Array.from({ length: 20 }, (_, i) => letter(`record ${i}`, { at: NOW - i }));
    a.manners.flood = letter('not asked for', { to: CAROL });
    b.put(...notes);
    const [got, took] = await timed(() => readNotes(TO_BOB, through(WAITS, a, b)));
    expect(ids(got.notes)).toEqual(ids(notes));
    expect(took).toBeLessThan(SOON);
  });
});

describe('8. what waits', () => {
  it('is told by kind, writer and time, never by what it says, and never what these keys wrote', async () => {
    const asked = letter('asked of bob', { at: NOW - 1 });
    a.put(
      asked,
      letter('bob keeps his own', { from: BOB, to: BOB }),
      letter('bob asks carol', { from: BOB, to: CAROL }),
      letter('not for them', { to: ALICE }),
    );
    const mine = [publicKey(BOB), publicKey(CAROL)];
    expect(waitingFrom((await readNotes({ ...TO_BOB, to: mine }, through(LONG, a))).notes, mine)).toStrictEqual([
      { kind: KIND.SHARED_PAYMENT, writer: nameOf(ALICE), at: NOW - 1, d: dOf(asked) },
    ]);
  });
});

describe('9. the list of relays', () => {
  const OURS = ['wss://relay.satorinet.io', 'wss://nostr.satorinet.io'];
  const SATORIAN = 'ws://satorian.satorinet.io:7777';
  const answer = (body: string, status = 200) => vi.fn(async () => new Response(body, { status }));
  const lists = (...urls: string[]) => answer(JSON.stringify(urls.map((relay_url) => ({ relay_url }))));
  /** The module anew, so that nothing is kept of what Central said before, with `fetch` as given. */
  async function fresh(fetch: typeof globalThis.fetch) {
    vi.stubGlobal('fetch', fetch);
    vi.resetModules();
    return import('./relays');
  }
  const listOf = async (fetch: typeof globalThis.fetch) => (await fresh(fetch)).relayList();
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('is ours when Central is down', async () => {
    expect(await listOf(vi.fn(async () => Promise.reject(new TypeError('fetch failed'))))).toEqual(OURS);
  });

  it.each([
    ['not JSON', answer('<html>')],
    ['not a list', answer('{"relays":[]}')],
    ['null', answer('null')],
    ['a list of junk', answer('[1,null,"wss://x.example",{"relay_url":5},{"relay_url":"https://x.example"},{"relay_url":"nonsense"}]')],
    ['a list under an error status', answer('[{"relay_url":"wss://x.example"}]', 500)],
  ])('is ours when Central sends %s', async (_, fetch) => {
    expect(await listOf(fetch)).toEqual(OURS);
  });

  it('has ours first, then what Central lists that a phone can open, each once', async () => {
    const urls = [SATORIAN, 'WSS://Nostr.Satorinet.io/', 'wss://x.example/', 'wss://X.example', 'ws://other.example:7777', 'wss://y.example/nostr'];
    const got = await listOf(answer(JSON.stringify([null, ...urls.map((relay_url) => ({ relay_url }))])));
    expect(got).toEqual([...OURS, 'wss://x.example', 'wss://y.example/nostr']);
  });

  it('reaches a ws:// relay by its wss:// front, and one with none not at all', async () => {
    const relays = await fresh(lists(SATORIAN, 'ws://other.example:7777'));
    // Its front is one of ours: without ours, it is the front that brings it.
    (relays.BUILT_IN_RELAYS as string[]).length = 0;
    expect(await relays.relayList()).toEqual(['wss://relay.satorinet.io']);
  });

  it('is 8 at most', async () => {
    const many = Array.from({ length: 20 }, (_, i) => `wss://r${i}.example`);
    expect(await listOf(lists(...many))).toEqual([...OURS, ...many.slice(0, 6)]);
  });

  it('asks Central once in ten minutes', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const fetch = lists('wss://x.example');
    const { relayList } = await fresh(fetch);
    await Promise.all([relayList(), relayList()]);
    clock.mockReturnValue(1000 + 599_999);
    expect(await relayList()).toEqual([...OURS, 'wss://x.example']);
    expect(fetch).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(1000 + 600_000);
    await relayList();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('waits 5 seconds for Central at most', async () => {
    const { relayList } = await fresh(
      vi.fn(
        (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
      ),
    );
    vi.useFakeTimers();
    let got: string[] | undefined;
    void relayList().then((list) => (got = list));
    await vi.advanceTimersByTimeAsync(4999);
    expect(got).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toEqual(OURS);
  });

  it('is where a call goes that is told nothing, and 6 seconds is what a relay gets', async () => {
    const relays = await fresh(vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    (relays.BUILT_IN_RELAYS as string[]).splice(0, 2, a.url);
    const note = letter('one');
    await relays.publish([note]);
    expect(a.held()).toStrictEqual([note]);
    a.manners.silent = true;
    const [kind, took] = await timed(() => relays.readNotes(TO_BOB).catch((error: NostrError) => error.kind));
    expect(kind).toBe('unreachable');
    expect(took).toBeGreaterThan(5900);
    expect(took).toBeLessThan(SOON);
  });
});

describe('10. the relays in memory, which other tests put in place of these', () => {
  beforeEach(() => memory.fakeRelays.reset());

  it('tell a thing given twice once, by the newer time, with its `d`', async () => {
    const newer = letter('one', { at: NOW - 100 });
    await memory.publish([letter('one', { at: NOW - 200 })]);
    memory.fakeRelays.behind.push(newer);
    expect(waitingFrom((await memory.readNotes(TO_BOB)).notes, TO_BOB.to)).toStrictEqual([
      { kind: KIND.SHARED_PAYMENT, writer: nameOf(ALICE), at: NOW - 100, d: dOf(newer) },
    ]);
  });

  it('throw when none answers, and wait when held', async () => {
    memory.fakeRelays.down = true;
    expect(await failure(memory.readNotes(TO_BOB))).toBe('unreachable');
    memory.fakeRelays.down = false;
    let release = () => {};
    memory.fakeRelays.hold = new Promise<void>((resolve) => (release = resolve));
    let got: unknown;
    const reading = memory.readNotes(TO_BOB).then((read) => (got = read));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(got).toBeUndefined();
    release();
    await reading;
    expect(got).toStrictEqual({ notes: [], whole: true });
  });

  it('give a read that is whole, and one that is not while the relay that holds the notes is silent', async () => {
    const note = letter('one');
    await memory.publish([note]);
    expect(await memory.readNotes(TO_BOB)).toStrictEqual({ notes: [note], whole: true });
    memory.fakeRelays.silent = true;
    expect(await memory.readNotes(TO_BOB)).toStrictEqual({ notes: [], whole: false });
  });

  it('throw on a read that names neither who it is to nor who wrote it', async () => {
    await expect(memory.readNotes({ kinds: [KIND.SHARED_PAYMENT] })).rejects.toThrow('a read names');
  });
});

// What relays.real.test.ts holds of a real relay, held of the two that stand in for one.
describe.each([
  {
    fake: 'the relay of its own, through the layer',
    write: (notes: readonly Note[]) => publish(notes, through(LONG, a)),
    read: async (query: Query) => (await readNotes(query, through(LONG, a))).notes,
  },
  { fake: 'the relays in memory', write: memory.publish, read: async (query: Query) => (await memory.readNotes(query)).notes },
])('11. $fake does as a real one', ({ write, read }) => {
  beforeEach(() => memory.fakeRelays.reset());
  const signed = (from: Uint8Array, tags: string[][]): Note => {
    const pubkey = bytesToHex(schnorr.getPublicKey(from));
    const id = bytesToHex(sha256(utf8ToBytes(JSON.stringify([0, pubkey, NOW, DELETION, tags, '']))));
    return { id, pubkey, created_at: NOW, kind: DELETION, tags, content: '', sig: bytesToHex(schnorr.sign(id, from)) };
  };

  it('takes one dated two years back, and nothing dated 16 minutes ahead or three years back', async () => {
    // From this moment, not from when the file was loaded: a relay counts its 15 minutes from its own now.
    const now = Math.floor(Date.now() / 1000);
    const soon = letter('soon', { at: now + 14 * 60 });
    const old = letter('old', { at: now - 2 * 365 * 86_400 });
    await write([soon, old]);
    expect(await failure(write([letter('later', { at: now + 16 * 60 })]))).toBe('refused');
    expect(await failure(write([letter('long ago', { at: now - 3 * 366 * 86_400 })]))).toBe('refused');
    expect(await read(TO_BOB)).toStrictEqual([soon, old]);
  });

  it('of two of one second keeps the lower id and refuses the other', async () => {
    const [low, high] = [letter('one'), letter('one')].sort((x, y) => (x.id < y.id ? -1 : 1));
    await write([high]);
    await write([low]);
    await write([low]);
    expect(await failure(write([high]))).toBe('refused');
    expect(await read(TO_BOB)).toStrictEqual([low]);
  });

  it('remembers a deletion: neither what it named nor an older one of the name is taken again', async () => {
    const note = letter('one');
    await write([note]);
    const deletion = deletionNote([note], ALICE);
    await write([deletion]);
    expect(await failure(write([note]))).toBe('refused');
    expect(await failure(write([letter('one', { at: deletion.created_at })]))).toBe('refused');
    const newer = letter('one', { at: deletion.created_at + 1 });
    await write([newer]);
    expect(await read(TO_BOB)).toStrictEqual([newer]);
  });

  it('takes no note over 65,536 bytes', async () => {
    const tags = [['d', 'long'], ['p', nameOf(BOB)]];
    const pubkey = bytesToHex(schnorr.getPublicKey(ALICE));
    const content = 'x'.repeat(66_000);
    const id = bytesToHex(sha256(utf8ToBytes(JSON.stringify([0, pubkey, NOW, KIND.SHARED_PAYMENT, tags, content]))));
    const long = { id, pubkey, created_at: NOW, kind: KIND.SHARED_PAYMENT, tags, content, sig: bytesToHex(schnorr.sign(id, ALICE)) };
    expect(await failure(write([long]))).toBe('refused');
  });

  it('takes nothing a deletion by id named before the note came', async () => {
    const note = letter('one');
    await write([signed(ALICE, [['e', note.id]])]);
    expect(await failure(write([note]))).toBe('refused');
    await write([letter('one', { at: NOW - 200 })]);
  });

  it("lets no other key delete: by id it does nothing, by name it is refused", async () => {
    const note = letter('one');
    await write([note]);
    await write([signed(CAROL, [['e', note.id]])]);
    expect(await failure(write([signed(CAROL, [['a', `${note.kind}:${note.pubkey}:${dOf(note)}`]])]))).toBe('refused');
    expect(await read(TO_BOB)).toStrictEqual([note]);
  });

  it('gives the newest 500 a filter, and asks of 500 keys a filter', async () => {
    const rest = Array.from({ length: 500 }, (_, i) => letter(`record ${i}`, { at: NOW - 500 + i }));
    const oldest = letter('the oldest', { from: CAROL, at: NOW - 600 });
    const hers = letter('to carol', { to: CAROL, at: NOW - 700 });
    await write([oldest, hers, ...rest]);
    expect(ids(await read(TO_BOB))).toStrictEqual(ids([...rest].reverse()));
    expect(await read({ ...TO_BOB, from: [publicKey(CAROL)] })).toStrictEqual([oldest]);
    // Carol's name is the 501st asked, so in a filter of its own, with its own 500.
    const readers = [publicKey(BOB), ...Array.from({ length: 499 }, (_, i) => publicKey(testSecret(`nobody ${i}`))), publicKey(CAROL)];
    const got = await read({ ...TO_BOB, to: readers });
    expect(got).toHaveLength(501);
    expect(got.at(-1)).toStrictEqual(hers);
  }, 120_000);
});

describe('12. the relays in memory', () => {
  beforeEach(() => memory.fakeRelays.reset());

  it('ask nobody for nothing, as the real calls do, though none would answer', async () => {
    memory.fakeRelays.down = true;
    await memory.publish([]);
    await publish([], through(WAITS, down));
    for (const query of [{ ...TO_BOB, to: [] }, { ...TO_BOB, from: [] }]) {
      expect(await memory.readNotes(query)).toStrictEqual({ notes: [], whole: true });
      expect(await readNotes(query, through(WAITS, down))).toStrictEqual({ notes: [], whole: true });
    }
  });

  it('take an older note when one that is behind takes it, as one of several real relays would', async () => {
    const [older, old, fresh] = [letter('one', { at: NOW - 300 }), letter('one', { at: NOW - 200 }), letter('one', { at: NOW - 100 })];
    await memory.publish([fresh]);
    memory.fakeRelays.behind = [older];
    await memory.publish([old]);
    expect(await memory.readNotes(TO_BOB)).toStrictEqual({ notes: [fresh, old], whole: true });
    // Neither takes what is older than it holds.
    expect(await failure(memory.publish([older]))).toBe('refused');
    // A deletion reaches both.
    await memory.publish([deletionNote([fresh, old], ALICE)]);
    expect(await memory.readNotes(TO_BOB)).toStrictEqual({ notes: [], whole: true });
  });
});


/** Payments to Bob by the two writers who are asked about, newest first, three to a second, so that every page's
 *  edge falls inside one. Signed once for the file: a signature costs time. */
let signed: Note[] | undefined;
const history = (count = 1200) =>
  (signed ??= Array.from({ length: 1200 }, (_, i) => byHand(`history ${i}`, { from: i % 2 ? CAROL : ALICE, at: NOW - 1000 - Math.floor(i / 3) }))).slice(0, count);
/** `count` notes of one second. */
const oneSecond = (count: number, at = NOW - 500) => Array.from({ length: count }, (_, i) => byHand(`one second ${i}`, { at }));
/** Notes near as large as one may be, by the two writers in turn, each a second older than the one before. */
let big: Note[] | undefined;
const large = (count = 600) =>
  (big ??= Array.from({ length: 600 }, (_, i) => byHand(`large ${i}`, { from: i % 2 ? CAROL : ALICE, at: NOW - 1000 - i, content: 'x'.repeat(60_000) }))).slice(0, count);
const FROM = { ...TO_BOB, from: [publicKey(ALICE), publicKey(CAROL)] };
const sorted = (notes: readonly Note[]) => ids(notes).sort();
const JUNK = { id: 'not a note' };
const junk = (count: number) => Array<unknown>(count).fill(JUNK);

/** A slow phone: each note checked takes this long, on the clock that the calls read. */
function slowly(ms: number) {
  const now = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => now() + slow.spent);
  slow.ms = ms;
}

describe('13. who asks for all gets what is more than a relay gives to one question', () => {
  it('1,200 of known writers: all, whole, each question from the oldest note of the page before', async () => {
    a.put(...history());
    const filters = asked();
    const got = await readAllNotes(FROM, through(LONG, a));
    expect(got.whole).toBe(true);
    expect(sorted(got.notes)).toEqual(sorted(history()));
    const [first, ...then] = filters();
    expect(first.until).toBeUndefined();
    expect(then).toStrictEqual([499, 997, 1199].map((oldest) => ({ ...first, until: history()[oldest].created_at })));
  });

  it('500 exactly: all, whole, in two questions', async () => {
    a.put(...history(500));
    const got = await readAllNotes(FROM, through(LONG, a));
    expect([got.notes.length, got.whole, a.visits()]).toEqual([500, true, 2]);
  });

  it('a relay that gives 7 a question: all, whole', async () => {
    a.put(...history(100));
    a.manners.gives = 7;
    const got = await readAllNotes(FROM, through(LONG, a));
    expect(got.whole).toBe(true);
    expect(sorted(got.notes)).toEqual(sorted(history(100)));
  });

  it.each([
    [500, 1200],
    [7, 100],
  ])('with the other relay down, on one that gives %i: all come, and it is not whole', async (gives, count) => {
    a.put(...history(count));
    a.manners.gives = gives;
    const got = await readAllNotes(FROM, through(LONG, a, down));
    expect(got.whole).toBe(false);
    expect(sorted(got.notes)).toEqual(sorted(history(count)));
  });

  it.each<[string, number, () => Note[]]>([
    ['one note in all', 3, () => history(1)],
    ['two of one second', 3, () => history(2)],
    ['none', 1, () => []],
  ])('%s: whole, in %i questions at the most', async (_, most, notes) => {
    a.put(...notes());
    const got = await readAllNotes(FROM, through(LONG, a));
    expect([sorted(got.notes), got.whole]).toEqual([sorted(notes()), true]);
    expect(a.visits()).toBeLessThanOrEqual(most);
  });

  it.each([
    [500, 600],
    [7, 10],
  ])('more of one second than a relay that gives %i holds in one answer: the older come, not whole', async (gives, count) => {
    const older = history(20);
    a.put(...oneSecond(count), ...older);
    a.manners.gives = gives;
    const got = await readAllNotes(FROM, through(LONG, a));
    expect(got.whole).toBe(false);
    expect(got.notes).toHaveLength(gives + older.length);
    expect(ids(got.notes)).toEqual(expect.arrayContaining(ids(older)));
  });

  it('behind two such seconds, what is older than both comes too', async () => {
    const older = history(20);
    a.put(...oneSecond(10), ...oneSecond(10, NOW - 700), ...older);
    a.manners.gives = 7;
    const got = await readAllNotes(FROM, through(LONG, a));
    expect([got.notes.length, got.whole]).toEqual([7 + 7 + older.length, false]);
  });

  it('600 of one second and nothing older: not whole, and it ends', async () => {
    a.put(...oneSecond(600));
    const got = await readAllNotes(FROM, through(LONG, a));
    expect([got.notes.length, got.whole, a.visits()]).toEqual([500, false, 3]);
  });

  it('a relay silent after the first page: that page is given, not whole, in time', async () => {
    a.put(...history(600));
    a.manners.deafTo = '"until"';
    const [got, took] = await timed(() => readAllNotes(FROM, through(8000, a)));
    expect(got.whole).toBe(false);
    expect(sorted(got.notes)).toEqual(sorted(history(500)));
    expect(a.visits()).toBe(2);
    expect(took).toBeLessThan(16_000);
  });

  it('a relay silent when asked from the second before: what came is given, not whole', async () => {
    const note = history(1);
    a.put(...note);
    a.manners.deafTo = `"until":${note[0].created_at - 1}`;
    expect(await readAllNotes(FROM, through(WAITS, a))).toStrictEqual({ notes: note, whole: false });
  });

  it('a page cut at 8 MB goes on, whole at the end', async () => {
    const notes = large(150);
    a.put(...notes);
    const got = await readAllNotes(FROM, through(LONG, a));
    expect(got.whole).toBe(true);
    expect(sorted(got.notes)).toEqual(sorted(notes));
  });

  it('a page cut at 2,000 events goes on, whole at the end', async () => {
    a.put(...history(100));
    a.manners.slips = junk(1950);
    const got = await readAllNotes(FROM, through(LONG, a));
    expect(got.whole).toBe(true);
    expect(sorted(got.notes)).toEqual(sorted(history(100)));
  });

  it('a page whose time ran out while its notes were checked goes on, whole at the end', async () => {
    a.put(...history(100));
    slowly(100);
    // Time for some 30 notes a page, on that clock.
    const got = await readAllNotes(FROM, through(3000, a));
    expect(got.whole).toBe(true);
    expect(sorted(got.notes)).toEqual(sorted(history(100)));
    expect(a.visits()).toBeGreaterThan(3);
  });

  it('more to give than 60 seconds take: it ends there, not whole', async () => {
    a.put(...history(200));
    slowly(1000);
    const got = await readAllNotes(FROM, through(7000, a));
    expect(got.whole).toBe(false);
    expect(got.notes.length).toBeGreaterThan(20);
    expect(got.notes.length).toBeLessThanOrEqual(60);
    // Eight questions of 7 seconds each, one with the 4 that are left, and no more.
    expect(a.visits()).toBeLessThanOrEqual(9);
    expect(slow.spent).toBeLessThanOrEqual(61_000);
  });

  it('its 60 seconds over between two answers: it is asked nothing more, and what came is not said to be all', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const note = letter('one');
    const given: (number | undefined)[] = [];
    // The first answer takes all of the time.
    const ask: Ask = async (_, ms) => {
      given.push(ms);
      clock.mockReturnValue(1000 + 60_000);
      return { notes: [note], answered: true, ended: true, events: 1, size: 100 };
    };
    const reads = await readFrom([{ kinds: [KIND.SHARED_PAYMENT] }], ask, true);
    expect(given).toEqual([60_000]);
    expect(reads).toEqual([{ notes: [note], answered: true, whole: false }]);
  });

  it('more to give than 32 MB: it ends there, not whole', async () => {
    a.put(...large());
    // 6 MB an answer: five, then one cut at what is left.
    a.manners.gives = 100;
    const got = await readAllNotes(FROM, through(LONG, a));
    expect(got.whole).toBe(false);
    expect(got.notes.length).toBeGreaterThan(500);
    expect(got.notes.length).toBeLessThan((32 * 1024 * 1024) / 60_000);
    expect(a.visits()).toBeLessThanOrEqual(6);
  });

  it('the 32 MB are one relay\'s for all the parts of a question', async () => {
    a.put(...large());
    // 501 writers, so two parts, and 18 MB to each.
    const others = Array.from({ length: 499 }, (_, i) => bytesToHex(sha256(utf8ToBytes(`key ${i}`))));
    const got = await readAllNotes({ ...FROM, from: [publicKey(ALICE), ...others, publicKey(CAROL)] }, through(LONG, a));
    expect(got.whole).toBe(false);
    expect(got.notes.length).toBeLessThan(600);
  });

  it('a relay that gives the same page whatever is asked: it ends, not whole', async () => {
    a.manners.slips = history(500);
    const got = await readAllNotes(FROM, through(LONG, a));
    expect([got.notes.length, got.whole, a.visits()]).toEqual([500, false, 3]);
  });

  it('an answer cut with nothing new in it: over, not whole', async () => {
    const note = letter('one');
    a.manners.slips = [note, ...junk(2000)];
    expect(await readAllNotes(FROM, through(LONG, a))).toStrictEqual({ notes: [note], whole: false });
    expect(a.visits()).toBe(2);
  });

  it('events that are no note and nothing else: not whole', async () => {
    a.manners.slips = junk(3);
    expect(await readAllNotes(FROM, through(LONG, a))).toStrictEqual({ notes: [], whole: false });
    expect(a.visits()).toBe(1);
  });

  it('of two relays one is stuck and one gives all: not whole', async () => {
    const note = letter('one');
    a.manners.slips = junk(500);
    b.put(note);
    expect(await readAllNotes(FROM, through(LONG, a, b))).toStrictEqual({ notes: [note], whole: false });
  });

  it('a relay that answers none of it: unreachable', async () => {
    a.manners.silent = true;
    expect(await failure(readAllNotes(FROM, through(400, a, down)))).toBe('unreachable');
  });

  it('the relays in memory give them all too', async () => {
    memory.fakeRelays.reset();
    memory.fakeRelays.given(history(600));
    const got = await memory.readAllNotes(FROM);
    expect(got.whole).toBe(true);
    expect(sorted(got.notes)).toEqual(sorted(history(600)));
    memory.fakeRelays.silent = true;
    expect(await memory.readAllNotes(FROM)).toStrictEqual({ notes: [], whole: false });
  });
});

describe('14. a read of one answer', () => {
  it.each<[string, Query]>([
    ['the writers named', FROM],
    ['no writer named', TO_BOB],
  ])('asks one question, and with %s is not whole at 500', async (_, query) => {
    a.put(...history(600));
    const got = await readNotes(query, through(LONG, a));
    expect([got.notes.length, got.whole, a.visits()]).toEqual([500, false, 1]);
  });

  it('is whole under 500', async () => {
    a.put(...history(499));
    expect((await readNotes(FROM, through(LONG, a))).whole).toBe(true);
    expect(a.visits()).toBe(1);
  });

  it('counts the events as they come, whatever they are worth', async () => {
    a.put(...history(499));
    a.manners.slips = junk(1);
    const got = await readNotes(FROM, through(LONG, a));
    expect([got.notes.length, got.whole]).toEqual([499, false]);
  });

  it('is not whole when cut at 8 MB, nor at 2,000 events, and asks no more', async () => {
    a.put(...large(150));
    // Fewer events than were asked for, so the size alone says this answer was cut.
    const heavy = await readNotes(FROM, through(LONG, a));
    expect([heavy.whole, heavy.cut]).toEqual([false, true]);
    const note = letter('one');
    b.manners.slips = [...junk(2000), note];
    expect(await readNotes(TO_BOB, through(LONG, b))).toStrictEqual({ notes: [], whole: false, cut: true });
    expect([a.visits(), b.visits()]).toEqual([1, 1]);
  });

  it('the relays in memory say the same', async () => {
    memory.fakeRelays.reset();
    memory.fakeRelays.given(history(600));
    const got = await memory.readNotes(FROM);
    expect([got.notes.length, got.whole, got.cut]).toEqual([500, false, true]);
    expect((await memory.readAllNotes(FROM)).cut).toBeUndefined();
  });

  it('says an answer was cut where it was full, and never of a read to the end', async () => {
    a.put(...history(600));
    expect((await readNotes(FROM, through(LONG, a))).cut).toBe(true);
    expect((await readAllNotes(FROM, through(LONG, a))).cut).toBeUndefined();
  });

  it('a relay that does not answer is not one that was cut, and beside a cut one both are told of', async () => {
    a.put(...history(3));
    b.manners.silent = true;
    const got = await readNotes(FROM, through(WAITS, a, b));
    expect([got.notes.length, got.whole, 'cut' in got]).toEqual([3, false, false]);
    a.put(...history(600).slice(3));
    expect((await readNotes(FROM, through(WAITS, a, b))).cut).toBe(true);
  });

  it('an answer that stops short of 500 with no word that it is all is not called cut', async () => {
    a.put(...history(3));
    a.manners.ending = 'nothing';
    const got = await readNotes(FROM, through(WAITS, a));
    expect([got.notes.length, got.whole, 'cut' in got]).toEqual([3, false, false]);
  });
});

describe('15. a note is checked once in a read, though two relays give it', () => {
  /** Signatures checked from here on. */
  const checks = () => vi.spyOn(schnorr, 'verify');
  /** After the first relay has been heard. */
  const LATER = 500;

  it('two relays, the same 50 notes: 50 checks and 50 notes, and the next read checks them again', async () => {
    const notes = history(50);
    a.put(...notes);
    b.put(...notes);
    const verify = checks();
    const got = await readNotes(TO_BOB, through(LONG, a, b));
    expect([got.notes.length, got.whole, verify.mock.calls.length]).toEqual([50, true, 50]);
    await readNotes(TO_BOB, through(LONG, a, b));
    expect(verify).toHaveBeenCalledTimes(100);
  });

  it('one check a note over all the pages of a read to the end', async () => {
    const notes = history(600);
    a.put(...notes);
    b.put(...notes);
    const verify = checks();
    const got = await readAllNotes(FROM, through(LONG, a, b));
    expect([got.notes.length, got.whole, verify.mock.calls.length]).toEqual([600, true, 600]);
  });

  it('a passed id on other text from the second relay is out, and the first stays', async () => {
    const note = byHand('one');
    a.put(note);
    b.put({ ...note, content: 'other' });
    b.manners.delayMs = LATER;
    expect((await readNotes(TO_BOB, through(LONG, a, b))).notes).toStrictEqual([note]);
  });

  it.each([
    ['another good one', () => byHand('one').sig],
    ['a bad one', () => '0'.repeat(128)],
  ])('a passed note given again with another signature, %s, comes back with the first', async (_, sig) => {
    const note = byHand('one');
    const again = { ...note, sig: sig() };
    expect(again.sig).not.toBe(note.sig);
    a.put(note);
    b.put(again);
    b.manners.delayMs = LATER;
    expect((await readNotes(TO_BOB, through(LONG, a, b))).notes).toStrictEqual([note]);
  });

  it('a bad signature first does not keep the other relay’s good one out', async () => {
    const note = byHand('one');
    a.put({ ...note, sig: '0'.repeat(128) });
    b.put(note);
    b.manners.delayMs = LATER;
    const verify = checks();
    expect((await readNotes(TO_BOB, through(LONG, a, b))).notes).toStrictEqual([note]);
    expect(verify).toHaveBeenCalledTimes(2);
  });
});
