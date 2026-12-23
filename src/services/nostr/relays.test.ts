import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { fakeNostrRelay, type FakeRelay } from '../../test/fakeNostrRelay';
import { NostrError } from './errors';
import { KIND, type Kind } from './kinds';
import { nameOnRelays, sealNote, type Note } from './note';
import type { Filter } from './relay';
import { publish, readNotes, type Query, type RelayOptions } from './relays';
import { waitingFrom } from './waiting';
import * as memory from '../../test/fakeRelays';
import { DELETION, deletionNote } from '../../test/deletionNote';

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
function byHand(d: string | null, { from = ALICE, kind = KIND.SHARED_PAYMENT as Kind, at = NOW - 100 } = {}): Note {
  const tags = [...(d === null ? [] : [['d', d]]), ['p', nameOf(BOB)]];
  const says = { pubkey: bytesToHex(schnorr.getPublicKey(from)), created_at: at, kind, tags, content: 'sealed' };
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

beforeEach(async () => {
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
  /** Every filter sent to a relay from here on. */
  function asked(): () => Filter[] {
    const send = vi.spyOn(WebSocket.prototype, 'send');
    return () => send.mock.calls.flatMap(([data]) => (JSON.parse(data as string) as [string, string, ...Filter[]]).slice(2) as Filter[]);
  }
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

