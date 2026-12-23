import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { fakeNostrRelay, type FakeRelay, type Manners } from '../../test/fakeNostrRelay';
import { KIND, type Kind } from './kinds';
import { nameOnRelays, sealNote, type Note } from './note';
import { ask, tell, type Filter } from './relay';

// The real readNote, counted, and slow when a test says so: a relay can send faster than notes are checked.
// The time it takes is put on the clock and not spent, so nothing hangs on how fast the machine is.
const slow = vi.hoisted(() => ({ ms: 0, spent: 0, read: 0 }));
vi.mock('./note', async (importOriginal) => {
  const real = await importOriginal<typeof import('./note')>();
  const readNote: typeof real.readNote = (...args) => {
    slow.read++;
    slow.spent += slow.ms;
    return real.readNote(...args);
  };
  return { ...real, readNote };
});

const testSecret = (who: string) => sha256(utf8ToBytes(`relay test key of ${who}`));
const ALICE = testSecret('alice');
const BOB = testSecret('bob');
const CAROL = testSecret('carol');
const publicKey = (secret: Uint8Array) => bytesToHex(secp256k1.getPublicKey(secret, true));
const nameOf = (secret: Uint8Array) => nameOnRelays(publicKey(secret));

const NOW = Math.floor(Date.now() / 1000);
function letter(record: string, { from = ALICE, to = BOB, kind = KIND.SHARED_PAYMENT as Kind, at = NOW - 100 } = {}): Note {
  return sealNote({ kind, name: record, to: publicKey(to), content: record, at }, from);
}
const FOR_BOB: Filter = { '#p': [nameOf(BOB)] };
const FOR_CAROL: Filter = { '#p': [nameOf(CAROL)] };

/** For a call that waits its time out, with nothing that has to arrive first. */
const SHORT = { timeoutMs: 400 };
/** For a call that waits its time out after something has to arrive: room for a busy machine. */
const ENOUGH = { timeoutMs: 1500 };
/** For a call that has no reason to. */
const LONG = { timeoutMs: 20_000 };

const ids = (notes: readonly Note[]) => notes.map((note) => note.id).sort();
async function timed<T>(call: () => Promise<T>): Promise<[T, number]> {
  const start = performance.now();
  return [await call(), performance.now() - start];
}

let relay: FakeRelay;
beforeEach(async () => {
  Object.assign(slow, { ms: 0, spent: 0, read: 0 });
  relay = await fakeNostrRelay();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await relay.close();
});

describe('1. a note written', () => {
  it('is taken, and read back the same', async () => {
    const one = letter('one');
    const two = letter('two');
    expect(Object.fromEntries(await tell(relay.url, [one, two], LONG))).toEqual({ [one.id]: 'taken', [two.id]: 'taken' });
    const got = await ask(relay.url, [FOR_BOB], LONG);
    expect(got.answered).toBe(true);
    expect(ids(got.notes)).toEqual(ids([one, two]));
    expect(got.notes.find((note) => note.id === one.id)).toStrictEqual(one);
  });

  it('comes out like any other when it is dated an hour ahead', async () => {
    const ahead = letter('ahead', { at: NOW + 3600 });
    // Ours take none so far ahead: this one holds it all the same, as a stranger's might.
    relay.put(ahead);
    expect((await ask(relay.url, [FOR_BOB], LONG)).notes).toStrictEqual([ahead]);
  });

  it('opens no socket when there is none', async () => {
    expect((await tell(relay.url, [], LONG)).size).toBe(0);
    expect(relay.visits()).toBe(0);
  });
});

describe('2. a relay that does not answer', () => {
  const note = () => letter('unheard');

  it.each<[string, Manners]>([
    ['hears and says nothing', { silent: true }],
    ['takes the connection and never finishes the handshake', { noHandshake: true }],
  ])(
    'that %s: both calls end at their time, unanswered and silent',
    async (_, manners) => {
      Object.assign(relay.manners, manners);
      const written = note();
      const [asked, askedFor] = await timed(() => ask(relay.url, [FOR_BOB], SHORT));
      const [told, toldFor] = await timed(() => tell(relay.url, [written], SHORT));
      expect(asked).toEqual({ answered: false, notes: [] });
      expect([...told]).toEqual([[written.id, 'silent']]);
      for (const ms of [askedFor, toldFor]) {
        expect(ms).toBeGreaterThan(350);
        expect(ms).toBeLessThan(3000);
      }
    },
    5000,
  );

  it('that is not there: unanswered and silent', async () => {
    const gone = await fakeNostrRelay();
    await gone.close();
    const written = note();
    expect(await ask(gone.url, [FOR_BOB], SHORT)).toEqual({ answered: false, notes: [] });
    expect([...(await tell(gone.url, [written], SHORT))]).toEqual([[written.id, 'silent']]);
  });

  it.each([
    ['nothing', () => ''],
    ['a bare host', () => relay.url.slice('ws://'.length)],
    ['an http address, though a socket would take it', () => relay.url.replace('ws:', 'http:')],
    ['ws:// and no host', () => 'ws://'],
    ['a fragment', () => `${relay.url}/#x`],
  ])('at an address that is %s: unanswered and silent at once, and nothing thrown', async (_, url) => {
    const written = note();
    const [both, ms] = await timed(() => Promise.all([ask(url(), [FOR_BOB], LONG), tell(url(), [written], LONG)]));
    expect(both[0]).toEqual({ answered: false, notes: [] });
    expect([...both[1]]).toEqual([[written.id, 'silent']]);
    expect(ms).toBeLessThan(2000);
    expect(relay.visits()).toBe(0);
  });

  it('is answered when it is late but in time, and not when it is later', async () => {
    const held = note();
    relay.put(held);
    relay.manners.delayMs = 100;
    expect(await ask(relay.url, [FOR_BOB], LONG)).toEqual({ answered: true, notes: [held] });
    relay.manners.delayMs = 3000;
    expect(await ask(relay.url, [FOR_BOB], SHORT)).toEqual({ answered: false, notes: [] });
  });

  it('beyond its notes, with no EOSE: what verified still comes out at the time', async () => {
    const held = note();
    relay.put(held);
    relay.manners.ending = 'nothing';
    expect(await ask(relay.url, [FOR_BOB], ENOUGH)).toEqual({ answered: false, notes: [held] });
  });
});

describe('3. a flood', () => {
  const JUNK_EVENT = { id: 'not a note' };

  it('with no end stops at the limit, soon, with what verified', async () => {
    const good = letter('good');
    relay.put(good);
    relay.manners.flood = JUNK_EVENT;
    const [got, ms] = await timed(() => ask(relay.url, [FOR_BOB], LONG));
    expect(got).toEqual({ answered: true, notes: [good] });
    expect(ms).toBeLessThan(5000);
  });

  it('is looked at for 2,000 events and no more', async () => {
    const good = letter('good');
    relay.manners.slips = [...Array<unknown>(1999).fill(JUNK_EVENT), good];
    expect(await ask(relay.url, [FOR_BOB], LONG)).toEqual({ answered: true, notes: [good] });
    relay.manners.slips = [...Array<unknown>(2000).fill(JUNK_EVENT), good];
    expect(await ask(relay.url, [FOR_BOB], LONG)).toEqual({ answered: true, notes: [] });
  });

  it('is heard for 8 MB of messages and no more', async () => {
    const good = letter('good');
    const megabyte = { content: 'x'.repeat(1024 * 1024) };
    relay.manners.slips = [...Array<unknown>(7).fill(megabyte), good];
    expect(await ask(relay.url, [FOR_BOB], LONG)).toEqual({ answered: true, notes: [good] });
    relay.manners.slips = [...Array<unknown>(8).fill(megabyte), good];
    expect(await ask(relay.url, [FOR_BOB], LONG)).toEqual({ answered: true, notes: [] });
  });

  it('that is slow to check still ends at the time', async () => {
    const good = letter('good');
    relay.put(good);
    relay.manners.flood = JUNK_EVENT;
    // Messages that come faster than they are read hold the timer back, so the clock is read as each
    // arrives too. Here each takes a second of it: the time is up at the twentieth, long before the timer
    // or the 2,000 events end the call.
    const now = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => now() + slow.spent);
    slow.ms = 1000;
    expect(await ask(relay.url, [FOR_BOB], LONG)).toEqual({ answered: false, notes: [good] });
    expect(slow.read).toBeLessThanOrEqual(20);
  });
});

describe('4. what comes out of an answer', () => {
  /** A note rightly signed and over the size limit: note.ts makes none. */
  function tooBig(): Note {
    const note = { ...letter('big'), content: 'x'.repeat(66_000) };
    const says = [0, note.pubkey, note.created_at, note.kind, note.tags, note.content];
    const id = bytesToHex(sha256(utf8ToBytes(JSON.stringify(says))));
    return { ...note, id, sig: bytesToHex(schnorr.sign(id, ALICE)) };
  }

  it('is the good notes, without a wrong signature or one over the size beside them', async () => {
    const good = [letter('good'), letter('better')];
    relay.put(...good);
    relay.manners.slips = [{ ...letter('forged'), sig: letter('another').sig }, tooBig(), 'not an event', null];
    const got = await ask(relay.url, [FOR_BOB], LONG);
    expect(got.answered).toBe(true);
    expect(ids(got.notes)).toEqual(ids(good));
  });

  it('is untouched by junk, and so is a write', async () => {
    const good = letter('good');
    const elsewhere = letter('elsewhere');
    relay.put(good);
    relay.manners.junk = [
      'not json',
      '{"0":"EOSE"}',
      '5',
      'null',
      '"EOSE"',
      '[]',
      '["EVENT"]',
      '["OK"]',
      '["NOTICE","slow down"]',
      '["AUTH","a challenge"]',
      '["EOSE","another"]',
      '["CLOSED","another",""]',
      JSON.stringify(['EVENT', 'another', elsewhere]),
      new Uint8Array([1, 2, 3]),
      '['.repeat(100_000) + ']'.repeat(100_000),
    ];
    expect(await ask(relay.url, [FOR_BOB], LONG)).toEqual({ answered: true, notes: [good] });
    const written = letter('written');
    expect([...(await tell(relay.url, [written], LONG))]).toEqual([[written.id, 'taken']]);
  });

  const asked = letter('asked');
  it.each<[string, Filter, Note]>([
    ['another id', { ids: [asked.id] }, letter('other')],
    ['another writer', { authors: [nameOf(ALICE)] }, letter('other', { from: CAROL })],
    ['another kind', { kinds: [KIND.SHARED_PAYMENT] }, letter('other', { kind: KIND.SHARED_NO })],
    ['to another', { '#p': [nameOf(BOB)] }, letter('other', { to: CAROL })],
    ['another record', { '#d': [asked.tags[0][1]] }, letter('other')],
    ['a second too old', { since: asked.created_at }, letter('other', { at: asked.created_at - 1 })],
    ['a second too new', { until: asked.created_at }, letter('other', { at: asked.created_at + 1 })],
  ])('never holds what was not asked: %s', async (_, filter, other) => {
    relay.put(asked);
    relay.manners.slips = [other];
    expect((await ask(relay.url, [filter], LONG)).notes).toStrictEqual([asked]);
  });

  it('asks nothing of a field a filter leaves undefined', async () => {
    const note = letter('one');
    relay.put(note);
    const filter: Filter = { authors: [nameOf(ALICE)], '#p': undefined, ids: undefined };
    expect(await ask(relay.url, [filter], LONG)).toEqual({ answered: true, notes: [note] });
  });

  it('holds what fits any one of the filters, once', async () => {
    const forBob = letter('one');
    const forCarol = letter('two', { to: CAROL });
    relay.put(forBob, forCarol);
    relay.manners.slips = [forBob, letter('three', { to: ALICE })];
    const got = await ask(relay.url, [FOR_BOB, FOR_CAROL], LONG);
    expect(ids(got.notes)).toEqual(ids([forBob, forCarol]));
  });
});

describe('5. a write the relay does not take', () => {
  it('is refused', async () => {
    const note = letter('unwanted');
    relay.manners.refuses = 'blocked: not on the list';
    expect([...(await tell(relay.url, [note], LONG))]).toEqual([[note.id, 'refused']]);
  });

  it('is taken when the relay only has it already, however it says so', async () => {
    const note = letter('twice');
    await tell(relay.url, [note], LONG);
    expect([...(await tell(relay.url, [note], LONG))]).toEqual([[note.id, 'taken']]);
    relay.manners.refuses = 'duplicate: have this event';
    expect([...(await tell(relay.url, [note], LONG))]).toEqual([[note.id, 'taken']]);
  });

  it('is told note by note: an older version refused beside a new record taken', async () => {
    relay.put(letter('record', { at: NOW - 10 }));
    const older = letter('record', { at: NOW - 20 });
    const fresh = letter('fresh');
    expect(Object.fromEntries(await tell(relay.url, [older, fresh], LONG))).toEqual({ [older.id]: 'refused', [fresh.id]: 'taken' });
  });

  it('is not spoken for by an OK for another note, or one that says neither yes nor no', async () => {
    const note = letter('unwanted');
    relay.manners.refuses = 'blocked: no';
    relay.manners.junk = [JSON.stringify(['OK', 'f'.repeat(64), true, '']), JSON.stringify(['OK', note.id, 'yes', ''])];
    expect([...(await tell(relay.url, [note], LONG))]).toEqual([[note.id, 'refused']]);
  });
});

describe('6. CLOSED, and a socket closed halfway', () => {
  it.each(['closed', 'hang-up'] as const)('%s: what verified before stands, unanswered, at once', async (ending) => {
    const good = letter('good');
    relay.put(good);
    relay.manners.ending = ending;
    const [got, ms] = await timed(() => ask(relay.url, [FOR_BOB], LONG));
    expect(got).toEqual({ answered: false, notes: [good] });
    expect(ms).toBeLessThan(2000);
  });

  it('a socket closed at once: unanswered and silent, at once', async () => {
    const note = letter('unheard');
    relay.manners.closesAtOnce = true;
    const [both, ms] = await timed(() => Promise.all([ask(relay.url, [FOR_BOB], LONG), tell(relay.url, [note], LONG)]));
    expect(both[0]).toEqual({ answered: false, notes: [] });
    expect([...both[1]]).toEqual([[note.id, 'silent']]);
    expect(ms).toBeLessThan(2000);
  });
});

describe('7. no socket stays open after a call', () => {
  it.each<[string, Manners]>([
    ['answers', {}],
    ['says nothing', { silent: true }],
    ['never finishes the handshake', { noHandshake: true }],
    ['floods', { flood: {} }],
    ['says CLOSED', { ending: 'closed' }],
    ['never says EOSE', { ending: 'nothing' }],
    ['refuses', { refuses: 'blocked: no' }],
  ])('to a relay that %s', async (_, manners) => {
    Object.assign(relay.manners, manners);
    await Promise.all([ask(relay.url, [FOR_BOB], ENOUGH), tell(relay.url, [letter('a note')], ENOUGH)]);
    expect(relay.visits()).toBe(2);
    await expect.poll(relay.open).toBe(0);
  });
});

describe('8. two calls at once on one relay', () => {
  it('each get their own notes and their own answers', async () => {
    const forBob = letter('for bob');
    const forCarol = letter('for carol', { to: CAROL });
    relay.put(forBob, forCarol);
    relay.manners.delayMs = 100;
    const [bob, carol] = await Promise.all([ask(relay.url, [FOR_BOB], LONG), ask(relay.url, [FOR_CAROL], LONG)]);
    expect([bob.notes, carol.notes]).toStrictEqual([[forBob], [forCarol]]);
    const [one, two] = [letter('one'), letter('two')];
    const [first, second] = await Promise.all([tell(relay.url, [one], LONG), tell(relay.url, [two], LONG)]);
    expect([[...first], [...second]]).toEqual([[[one.id, 'taken']], [[two.id, 'taken']]]);
  });
});
