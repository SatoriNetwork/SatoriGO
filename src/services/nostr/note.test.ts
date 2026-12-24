import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { NostrError } from './errors';
import { KIND } from './kinds';
import { MAX_NOTE_BYTES, nameOnRelays, noteOpener, readNote, recordName, sealNote, sharedKeys, type Draft, type Note } from './note';
import { conversationKey } from './seal';
import { DELETION, deletionNote } from '../../test/deletionNote';
import { openNote } from '../../test/openNote';

// The real hash, watched: a note over the size limit is turned away before anything is hashed.
vi.mock('@noble/hashes/sha256', async (importOriginal) => {
  const real = await importOriginal<typeof import('@noble/hashes/sha256')>();
  return { ...real, sha256: Object.assign(vi.fn(real.sha256), real.sha256) };
});

const testSecret = (who: string) => sha256(utf8ToBytes(`nostr note test key of ${who}`));
const ALICE = testSecret('alice');
const BOB = testSecret('bob');
const CAROL = testSecret('carol');
/** As a script carries it: 33 bytes. */
const publicKey = (secret: Uint8Array) => bytesToHex(secp256k1.getPublicKey(secret, true));
const nameOf = (secret: Uint8Array) => publicKey(secret).slice(2);

/** Seconds: what the phone's clock says in every test. */
const NOW = 1_800_000_000;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW * 1000);
});
afterEach(() => {
  vi.useRealTimers();
});

/** A note signed as NIP-01 says, written out here so that it owes nothing to note.ts, with any fields, right
 *  or wrong: its id and signature are right for what it holds, so only the check under test can refuse it. */
function forged(fields: Record<string, unknown> = {}, secret = ALICE) {
  const note = {
    pubkey: nameOf(secret),
    created_at: NOW,
    kind: KIND.CHANNEL_PAYMENT,
    tags: [['d', 'a record'], ['p', nameOf(BOB)]],
    content: 'sealed',
    ...fields,
  };
  const id = bytesToHex(sha256(utf8ToBytes(JSON.stringify([0, note.pubkey, note.created_at, note.kind, note.tags, note.content]))));
  return { ...note, id, sig: bytesToHex(schnorr.sign(id, secret)) } as Note;
}

const draft: Draft = { kind: KIND.SHARED_SIGNATURE, name: 'payment 7f3a', to: publicKey(BOB), content: 'two of three have signed' };
const thrown = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('nothing was thrown');
};

describe('a key’s name on the relays', () => {
  const name = nameOf(ALICE);

  it.each([
    ['02 and the x', `02${name}`],
    ['03 and the x', `03${name}`],
    ['the x alone', name],
    ['capitals', `02${name}`.toUpperCase()],
    ['an x that starts like a prefix', `02${'ab'.repeat(31)}`],
  ])('is 64 small hex, from %s', (_, key) => {
    expect(nameOnRelays(key)).toBe(key.toLowerCase().slice(-64));
  });

  it.each([
    ['nothing', ''],
    ['one letter short', name.slice(1)],
    ['one letter more', `${name}0`],
    ['a first byte that is no script key’s', `04${name}`],
    ['65 bytes', `04${name}${name}`],
    ['not hex', `${name.slice(2)}zz`],
    ['0x in front', `0x${name}`],
    ['a space after', `${name} `],
  ])('throws on %s', (_, key) => {
    expect(() => nameOnRelays(key)).toThrow(/public key/);
  });
});

describe('a note from a relay: its id and its signature', () => {
  const good = () => forged();

  it('passes as it was signed, with its seven fields and no other', () => {
    const note = good();
    expect(readNote({ ...note, relay: 'wss://one', seen: true })).toStrictEqual(note);
  });

  it.each([
    ['content', { content: 'another' }],
    ['tag', { tags: [['d', 'a record'], ['p', nameOf(CAROL)]] }],
    ['time', { created_at: NOW - 1 }],
    ['kind', { kind: KIND.SHARED_NO }],
    ['writer', { pubkey: nameOf(CAROL) }],
    ['id', { id: '0'.repeat(64) }],
  ])('is null with a changed %s', (_, change) => {
    expect(readNote({ ...good(), ...change })).toBeNull();
  });

  it('is null with an id that is not its hash, though its writer signed that id', () => {
    const id = 'ab'.repeat(32);
    expect(readNote({ ...good(), id, sig: bytesToHex(schnorr.sign(id, ALICE)) })).toBeNull();
  });

  it('is null with another’s signature of its id', () => {
    const note = good();
    expect(readNote({ ...note, sig: bytesToHex(schnorr.sign(note.id, BOB)) })).toBeNull();
  });
});

describe('a note from a relay: its shape', () => {
  it.each([
    ['content that is a number', { content: 5 }],
    ['a kind that is text', { kind: '34620' }],
    ['a kind that is a fraction', { kind: 1.5 }],
    ['a time that is text', { created_at: String(NOW) }],
    ['a time that is a fraction', { created_at: NOW + 0.5 }],
    ['a time below 0', { created_at: -1 }],
    ['tags that are no list', { tags: 'p' }],
    ['a tag that is no list', { tags: ['p'] }],
    ['a number in a tag', { tags: [['p', 5]] }],
    ['a list in a tag', { tags: [['p', ['x']]] }],
    ['a writer in capitals', { pubkey: nameOf(ALICE).toUpperCase() }],
  ])('is null, though rightly signed, with %s', (_, fields) => {
    expect(readNote(forged(fields))).toBeNull();
  });

  it('is null with its signature in capitals', () => {
    const note = forged();
    expect(readNote({ ...note, sig: note.sig.toUpperCase() })).toBeNull();
  });
});

describe('a note from a relay: its size', () => {
  const bytesOf = (note: Note) => utf8ToBytes(JSON.stringify(note)).length;
  /** A signed note of `bytes` bytes as JSON, nearly all of its content in letters of two bytes. */
  function noteOf(bytes: number): Note {
    const free = bytes - bytesOf(forged({ content: '' }));
    return forged({ content: 'é'.repeat(Math.floor(free / 2)) + 'a'.repeat(free % 2) });
  }

  it('passes at exactly the limit', () => {
    const note = noteOf(MAX_NOTE_BYTES);
    expect(bytesOf(note)).toBe(MAX_NOTE_BYTES);
    expect(readNote(note)).toStrictEqual(note);
  });

  it('is null one byte over, with nothing hashed or verified', () => {
    const note = noteOf(MAX_NOTE_BYTES + 1);
    expect(bytesOf(note)).toBe(MAX_NOTE_BYTES + 1);
    const verify = vi.spyOn(schnorr, 'verify');
    onTestFinished(() => verify.mockRestore());
    vi.mocked(sha256).mockClear();
    expect(readNote(note)).toBeNull();
    expect(sha256).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
  });
});

describe('a note from a relay: its time', () => {
  it('passes an hour ahead of this phone, whose clock may be the one that is wrong', () => {
    expect(readNote(forged({ created_at: NOW + 3600 }))).not.toBeNull();
  });
});

describe('junk from a relay', () => {
  let deep: unknown = [];
  for (let i = 0; i < 100_000; i++) deep = [deep];
  const fields = ['id', 'pubkey', 'created_at', 'kind', 'tags', 'content', 'sig'] as const;

  it.each<[string, () => unknown]>([
    ['null', () => null],
    ['undefined', () => undefined],
    ['a number', () => 5],
    ['text', () => 'note'],
    ['true', () => true],
    ['an empty list', () => []],
    ['a list with a note in it', () => [forged()]],
    ['an empty object', () => ({})],
    ['a list 100,000 deep', () => deep],
    ['a field that throws when read', () => Object.defineProperty({ ...forged() }, 'id', { get: () => JSON.parse('{') })],
  ])('is null and nothing is thrown: %s', (_, value) => {
    expect(readNote(value())).toBeNull();
  });

  it.each(fields)('is null and nothing is thrown: no %s, or 100,000 lists deep in it', (field) => {
    const note: Record<string, unknown> = { ...forged() };
    expect(readNote({ ...note, [field]: deep })).toBeNull();
    delete note[field];
    expect(readNote(note)).toBeNull();
  });
});

describe('sealing a note', () => {
  it('makes one that reads, tagged with its record and its reader and nothing else', () => {
    const note = sealNote(draft, ALICE);
    expect(readNote(note)).toStrictEqual(note);
    const d = bytesToHex(hmac(sha256, conversationKey(ALICE, publicKey(BOB)), utf8ToBytes(`d:${draft.kind}:${draft.name}`)));
    expect(note.tags).toEqual([['d', d], ['p', nameOf(BOB)]]);
    expect([note.pubkey, note.kind, note.created_at]).toEqual([nameOf(ALICE), draft.kind, NOW]);
  });

  it('is the same to a reader named by the x alone, or in capitals', () => {
    const tags = sealNote(draft, ALICE).tags;
    expect(sealNote({ ...draft, to: nameOf(BOB) }, ALICE).tags).toEqual(tags);
    expect(sealNote({ ...draft, to: publicKey(BOB).toUpperCase() }, ALICE).tags).toEqual(tags);
  });

  it('leaves nothing of the text, the name or a 33-byte key in the clear', () => {
    const said = { ...draft, name: 'the channel to the roofer', content: 'five SATORI for the roof' };
    const json = JSON.stringify(sealNote(said, ALICE));
    for (const hidden of [said.content, said.name, publicKey(BOB), publicKey(ALICE)]) expect(json).not.toContain(hidden);
  });

  it('takes a text of 40,960 bytes, and says too-large for a longer one', () => {
    const note = sealNote({ ...draft, content: 'a'.repeat(40_960) }, ALICE);
    expect(readNote(note)).toStrictEqual(note);
    for (const length of [40_961, 65_535, 65_536, 200_000]) {
      const error = thrown(() => sealNote({ ...draft, content: 'a'.repeat(length) }, ALICE));
      expect(error, `${length} bytes`).toBeInstanceOf(NostrError);
      expect((error as NostrError).kind).toBe('too-large');
    }
  });
});

describe('the record a note is of (its d tag)', () => {
  const d = (change: Partial<Draft> = {}, writer = ALICE) => sealNote({ ...draft, ...change }, writer).tags[0][1];

  it('is the same when the same record is written again', () => {
    expect(d({ content: 'all three have signed', at: NOW + 5 })).toBe(d());
  });

  it.each([
    ['kind', { kind: KIND.SHARED_NO }],
    ['name', { name: 'payment 9c1e' }],
    ['reader', { to: publicKey(CAROL) }],
  ])('differs by %s', (_, change) => {
    expect(d(change)).not.toBe(d());
  });

  it('differs by writer', () => {
    expect(d({}, CAROL)).not.toBe(d());
  });

  it('the one a note is to works out its name, and by kind', () => {
    const { kind, name, to } = draft;
    // It is to BOB, by a key of either length.
    expect(to).toBe(publicKey(BOB));
    for (const writer of [publicKey(ALICE), nameOf(ALICE)]) {
      expect(recordName(sharedKeys(BOB)(writer), kind, name)).toBe(d());
      expect(recordName(sharedKeys(BOB)(writer), KIND.SHARED_NO, name)).toBe(d({ kind: KIND.SHARED_NO }));
    }
    expect(recordName(sharedKeys(CAROL)(publicKey(ALICE)), kind, name)).not.toBe(d());
  });
});

describe('the time of a note being sealed', () => {
  it.each([
    ['in the past', NOW - 86_400],
    ['an hour ahead', NOW + 3600],
    ['the first second there is', 0],
  ])('is the one given, to the second: %s', (_, at) => {
    const note = sealNote({ ...draft, at }, ALICE);
    expect(note.created_at).toBe(at);
    expect(readNote(note)).toStrictEqual(note);
  });

  it('is now when none is given', () => {
    vi.setSystemTime(NOW * 1000 + 999);
    expect(sealNote(draft, ALICE).created_at).toBe(NOW);
  });

  it.each([NOW + 0.5, NaN, Infinity, -1])('signs nothing when given %s', (at) => {
    const sign = vi.spyOn(schnorr, 'sign');
    onTestFinished(() => sign.mockRestore());
    expect(() => sealNote({ ...draft, at }, ALICE)).toThrow(/whole number of seconds/);
    expect(sign).not.toHaveBeenCalled();
  });
});

describe('opening a note', () => {
  const sealed = () => sealNote(draft, ALICE);

  it('gives the one it is to and its writer the same words', () => {
    const note = sealed();
    expect([openNote(note, BOB), openNote(note, ALICE)]).toEqual([draft.content, draft.content]);
  });

  it('gives a writer the copy sealed to itself, and the reader of the other nothing', () => {
    const copy = sealNote({ ...draft, to: publicKey(ALICE) }, ALICE);
    expect(openNote(copy, ALICE)).toBe(draft.content);
    expect(openNote(copy, BOB)).toBeNull();
  });

  it('gives a third key nothing', () => {
    expect(openNote(sealed(), CAROL)).toBeNull();
  });

  it('does not open for a third key its writer turns it to and signs again', () => {
    const note = sealed();
    const turned = forged({ ...note, tags: [note.tags[0], ['p', nameOf(CAROL)]] });
    expect(readNote(turned)).not.toBeNull();
    expect(openNote(turned, CAROL)).toBeNull();
  });

  it('gives nothing for a note to two, or to none', () => {
    const note = sealed();
    const two = forged({ ...note, tags: [...note.tags, ['p', nameOf(CAROL)]] });
    const none = forged({ ...note, tags: [note.tags[0]] });
    expect([openNote(two, BOB), openNote(none, ALICE), openNote(none, BOB)]).toEqual([null, null, null]);
  });

  it('gives nothing, and throws nothing, for content that does not open', () => {
    expect(openNote(forged({ content: 'junk' }), BOB)).toBeNull();
    expect(openNote(forged({ tags: [['p', 'junk']] }), ALICE)).toBeNull();
  });
});

describe('a note checked once in a read: what has passed is kept by the hand that reads', () => {
  function checks() {
    const spy = vi.spyOn(schnorr, 'verify');
    onTestFinished(() => spy.mockRestore());
    return spy;
  }
  const badly = (note: Note) => ({ ...note, sig: '0'.repeat(128) });

  it('has its signature checked once, however many times it is given', () => {
    const note = forged();
    const passed = new Map<string, Note>();
    const verify = checks();
    expect([readNote({ ...note }, passed), readNote({ ...note }, passed), readNote({ ...note }, passed)]).toEqual([note, note, note]);
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it('is checked each time by a hand that keeps nothing', () => {
    const note = forged();
    const verify = checks();
    readNote(note);
    readNote(note);
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('is not taken on another text under a passed id: an id counts only once it is the hash', () => {
    const note = forged();
    const passed = new Map<string, Note>();
    readNote(note, passed);
    for (const other of [{ content: 'other' }, { created_at: NOW + 1 }, { pubkey: nameOf(CAROL) }, { tags: [['p', nameOf(CAROL)]] }]) {
      expect(readNote({ ...note, ...other }, passed)).toBeNull();
    }
  });

  it('comes back as it first passed, whatever signature it comes with later', () => {
    const [first, again] = [forged(), forged()];
    expect([again.id, again.sig === first.sig]).toEqual([first.id, false]);
    const passed = new Map<string, Note>();
    const kept = readNote(first, passed);
    expect(readNote(again, passed)).toBe(kept);
    expect(readNote(badly(first), passed)).toBe(kept);
    expect(kept!.sig).toBe(first.sig);
  });

  it('is not remembered when its signature fails: the same id signed right passes after', () => {
    const note = forged();
    const passed = new Map<string, Note>();
    expect(readNote(badly(note), passed)).toBeNull();
    expect(readNote(badly(note), passed)).toBeNull();
    expect(readNote(note, passed)).toEqual(note);
  });
});

describe('opening many notes with one key', () => {
  /** The keys two of them share, as they are worked out from here on. */
  function shared() {
    const spy = vi.spyOn(secp256k1, 'getSharedSecret');
    onTestFinished(() => spy.mockRestore());
    return spy;
  }
  const from = (writer: Uint8Array, to: Uint8Array, content: string) => sealNote({ ...draft, to: publicKey(to), content }, writer);

  it('works out one key for each other it meets, and its own name once', () => {
    const notes = Array.from({ length: 100 }, (_, i) => from(i % 2 ? CAROL : ALICE, BOB, `note ${i}`));
    const keys = shared();
    const names = vi.spyOn(schnorr, 'getPublicKey');
    onTestFinished(() => names.mockRestore());
    const open = noteOpener(BOB);
    expect(notes.map(open)).toEqual(notes.map((_, i) => `note ${i}`));
    expect([keys.mock.calls.length, names.mock.calls.length]).toEqual([2, 1]);
  });

  it('opens what I wrote and what is written to me in the same go', () => {
    const open = noteOpener(BOB);
    expect([from(ALICE, BOB, 'to me'), from(BOB, CAROL, 'by me'), from(BOB, ALICE, 'back')].map(open)).toEqual(['to me', 'by me', 'back']);
  });

  it('keeps two of our keys apart: each opens its own and not the other’s', () => {
    const notes = [from(BOB, ALICE, 'for alice'), from(BOB, CAROL, 'for carol')];
    expect([notes.map(noteOpener(ALICE)), notes.map(noteOpener(CAROL))]).toEqual([
      ['for alice', null],
      [null, 'for carol'],
    ]);
  });

  it('gives null for a text that does not open, and opens the next of the same writer', () => {
    const good = from(ALICE, BOB, 'the next one');
    const bad = forged({ tags: good.tags, content: 'junk' });
    const noName = forged({ tags: [['p', 'junk']] });
    expect([bad, good].map(noteOpener(BOB))).toEqual([null, 'the next one']);
    expect([noName, from(ALICE, BOB, 'after it')].map(noteOpener(ALICE))).toEqual([null, 'after it']);
  });

  it('keeps nothing for the next: another one works the key out again', () => {
    const note = from(ALICE, BOB, 'once more');
    const keys = shared();
    expect([noteOpener(BOB)(note), noteOpener(BOB)(note)]).toEqual(['once more', 'once more']);
    expect(keys).toHaveBeenCalledTimes(2);
  });
});

describe('taking notes back', () => {
  it('names each note by its record and its id, in a note that says nothing else', () => {
    const one = sealNote(draft, ALICE);
    const two = sealNote({ ...draft, kind: KIND.SHARED_NO }, ALICE);
    const back = deletionNote([one, two], ALICE);
    expect(readNote(back)).toStrictEqual(back);
    expect([back.kind, back.pubkey, back.created_at, back.content]).toEqual([DELETION, nameOf(ALICE), NOW, '']);
    expect(back.tags).toEqual([
      ['a', `${KIND.SHARED_SIGNATURE}:${nameOf(ALICE)}:${one.tags[0][1]}`],
      ['e', one.id],
      ['a', `${KIND.SHARED_NO}:${nameOf(ALICE)}:${two.tags[0][1]}`],
      ['e', two.id],
    ]);
  });

  it('is no earlier than what it takes back, or a relay would keep that', () => {
    const ahead = sealNote({ ...draft, at: NOW + 3600 }, ALICE);
    expect(deletionNote([sealNote(draft, ALICE), ahead], ALICE).created_at).toBe(NOW + 3600);
  });

  it('throws on another’s note, alone or among one’s own, and signs nothing', () => {
    const mine = sealNote(draft, ALICE);
    const theirs = sealNote({ ...draft, to: publicKey(ALICE) }, BOB);
    const sign = vi.spyOn(schnorr, 'sign');
    onTestFinished(() => sign.mockRestore());
    expect(() => deletionNote([theirs], ALICE)).toThrow(/writer/);
    expect(() => deletionNote([mine, theirs], ALICE)).toThrow(/writer/);
    expect(sign).not.toHaveBeenCalled();
  });
});
