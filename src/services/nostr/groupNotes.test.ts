// What the notes of a shared wallet and of its payments say (groupNotes.ts). Nothing is sealed or sent: a letter is
// read back as the note it would become, written by whichever member the test says. The keys are made here.

import { describe, expect, it } from 'vitest';
import { EVRMORE_MAINNET } from '../chain/chainParams';
import { makeGroup, proposalIdOf } from '../chain/multisig';
import { p2shOutputScript } from '../chain/p2sh';
import { serializeSignedTx, unsignedTx } from '../chain/txBuilder';
import { fakeKey, recordOf, type FakeKey } from '../../test/fakeGroups';
import { noLetters, paymentLetters, paymentsFrom, signatureLetters, walletLetters, walletsFrom, type Opened } from './groupNotes';
import type { ProposalToPublish } from './groupShapes';
import type { GroupRecord } from '../chain/multisig';
import { KIND } from './kinds';
import type { Draft } from './note';

const ANN = fakeKey('ann');
const BOB = fakeKey('bob');
const CAT = fakeKey('cat');
const EVE = fakeKey('eve');

const WALLET: GroupRecord = recordOf(2, [ANN.hex, BOB.hex, CAT.hex], ANN.hex);
const MEMBERS = WALLET.participantPubkeys;

/** A payment from WALLET of two inputs, signed by Ann and Bob. */
function payment(sats = 5n): ProposalToPublish {
  const { script } = makeGroup(2, MEMBERS, EVRMORE_MAINNET);
  const inputs = [{ txid: 'aa'.repeat(32), vout: 0 }, { txid: 'bb'.repeat(32), vout: 1 }];
  const { rawHex } = serializeSignedTx(unsignedTx(inputs, [{ valueSats: sats, scriptPubKey: p2shOutputScript(script) }]));
  return {
    id: proposalIdOf(rawHex),
    blockchain: WALLET.blockchain,
    p2shAddress: WALLET.p2shAddress,
    partialTxHex: rawHex,
    proposerPubkey: ANN.hex,
    description: 'rent',
    signatures: [
      { [ANN.hex]: 'aa00', [BOB.hex]: 'bb00' },
      { [ANN.hex]: 'aa01', [BOB.hex]: 'bb01' },
    ],
    threshold: 2,
    createdAt: '2026-03-04T05:06:07.000Z',
    participantPubkeys: MEMBERS,
  };
}
const PAYMENT = payment();
const UNSIGNED = { ...PAYMENT, signatures: [{}, {}], rejectorPubkeys: [] };

/** The notes these letters become once `writer` has signed them. */
const wrote = (writer: FakeKey, letters: Draft[], createdAt = 100): Opened[] =>
  letters.map(({ kind, content }) => ({ kind, writer: writer.hex.slice(2), createdAt, content }));
/** The one of them `reader` is given. */
const to = (reader: FakeKey, letters: Draft[]) => letters.filter((l) => l.to === reader.hex);
/** `letters`, each saying `change` of what it said. */
const saying = (letters: Draft[], change: object) => letters.map((l) => ({ ...l, content: JSON.stringify({ ...JSON.parse(l.content), ...change }) }));
const said = (letter: Draft) => JSON.parse(letter.content) as Record<string, unknown>;

const body = (writer = ANN, p = PAYMENT, createdAt = 100) => wrote(writer, to(CAT, paymentLetters(p)), createdAt);
const signature = (writer: FakeKey, p = PAYMENT, createdAt = 100) => wrote(writer, to(CAT, signatureLetters(p, writer.hex)), createdAt);
const no = (writer: FakeKey, of = writer) => wrote(writer, to(CAT, noLetters(PAYMENT.id, MEMBERS, of.hex)));

describe('1. there and back', () => {
  it('a shared wallet is the same one, its proposer the member who wrote the note', () => {
    for (const writer of [ANN, CAT]) {
      expect(walletsFrom(wrote(writer, to(BOB, walletLetters(WALLET))))).toEqual([{ ...WALLET, proposerPubkey: writer.hex }]);
    }
    const [letter] = walletLetters(WALLET);
    expect(letter).toMatchObject({ kind: KIND.SHARED_WALLET, name: WALLET.p2shAddress });
    expect(Object.keys(said(letter))).toEqual(['v', 'blockchain', 'p2shAddress', 'threshold', 'participantPubkeys', 'createdAt']);
    expect(said(letter).v).toBe(1);
  });

  it('a payment has the same body, and both signatures on every input', () => {
    expect(paymentsFrom([...body(), ...signature(ANN), ...signature(BOB)])).toEqual([{ ...PAYMENT, rejectorPubkeys: [] }]);
    const letters = [paymentLetters(PAYMENT)[0], signatureLetters(PAYMENT, BOB.hex)[0], noLetters(PAYMENT.id, MEMBERS, BOB.hex)[0]];
    expect(letters.map((l) => [l.kind, l.name])).toEqual([
      [KIND.SHARED_PAYMENT, PAYMENT.id],
      [KIND.SHARED_SIGNATURE, PAYMENT.id],
      [KIND.SHARED_NO, PAYMENT.id],
    ]);
    expect(said(letters[0])).not.toHaveProperty('signatures');
    expect(said(letters[1])).toEqual({ v: 1, id: PAYMENT.id, pubkey: BOB.hex, signatures: ['bb00', 'bb01'] });
    expect(said(letters[2])).toEqual({ v: 1, id: PAYMENT.id, pubkey: BOB.hex });
  });

  it("a member's no comes back on the payment, once though it arrives twice", () => {
    expect(paymentsFrom([...body(), ...no(BOB), ...no(BOB)])).toEqual([{ ...UNSIGNED, rejectorPubkeys: [BOB.hex] }]);
  });
});

describe('2. a copy for the writer', () => {
  it.each([
    ['a shared wallet', walletLetters(WALLET)],
    ['a payment', paymentLetters(PAYMENT)],
    ['a signature', signatureLetters(PAYMENT, ANN.hex)],
    ['a no', noLetters(PAYMENT.id, MEMBERS, ANN.hex)],
  ])('%s is written once for every member, its writer too', (_, letters) => {
    expect(letters.map((l) => l.to)).toEqual(MEMBERS);
    expect(letters.map((l) => l.to)).toContain(ANN.hex);
  });
});

describe('3. a signature counts only from the key that wrote the note', () => {
  it("one a member wrote under another member's key is dropped, and so is such a no", () => {
    const forged = wrote(ANN, to(CAT, signatureLetters(PAYMENT, BOB.hex)));
    expect(paymentsFrom([...body(), ...forged, ...no(ANN, BOB)])).toEqual([UNSIGNED]);
  });
});

describe('4. someone who is not a member adds nothing', () => {
  const eves = { ...PAYMENT, signatures: [{ [EVE.hex]: 'ee00' }, { [EVE.hex]: 'ee01' }] };

  it('no payment, whether it names the members as they are or itself among them', () => {
    expect(paymentsFrom(wrote(EVE, paymentLetters(PAYMENT)))).toEqual([]);
    // The keys it names do not give the shared wallet's address.
    const among = { ...PAYMENT, participantPubkeys: [EVE.hex, ...MEMBERS], proposerPubkey: EVE.hex };
    expect(paymentsFrom(wrote(EVE, paymentLetters(among)))).toEqual([]);
  });

  it('no signature and no no', () => {
    const theirs = [...wrote(EVE, signatureLetters({ ...eves, participantPubkeys: [EVE.hex] }, EVE.hex)), ...wrote(EVE, noLetters(PAYMENT.id, [CAT.hex], EVE.hex))];
    expect(paymentsFrom([...body(), ...theirs])).toEqual([UNSIGNED]);
  });

  it('no shared wallet in the members, and one they made with my key is theirs to tell', () => {
    expect(walletsFrom(wrote(EVE, walletLetters(WALLET)))).toEqual([]);
    const theirs = recordOf(2, [EVE.hex, BOB.hex], EVE.hex);
    expect(walletsFrom(wrote(EVE, to(BOB, walletLetters(theirs))))).toEqual([theirs]);
  });
});

describe("5. each member's signature is a note of its own", () => {
  it('two that arrive both stand, in whatever order, and a member’s newer one takes their own earlier one’s place', () => {
    const both = PAYMENT.signatures;
    expect(paymentsFrom([...signature(BOB), ...body(), ...signature(ANN)])[0].signatures).toEqual(both);
    const again = { ...PAYMENT, signatures: [{ [BOB.hex]: 'cc00' }, { [BOB.hex]: 'cc01' }] };
    expect(paymentsFrom([...signature(BOB, again, 200), ...body(), ...signature(ANN), ...signature(BOB)])[0].signatures).toEqual([
      { [ANN.hex]: 'aa00', [BOB.hex]: 'cc00' },
      { [ANN.hex]: 'aa01', [BOB.hex]: 'cc01' },
    ]);
  });
});

describe('6. one signature for each input', () => {
  it.each([[['bb00']], [['bb00', 'bb01', 'bb02']]])('a note with %j on a payment of two is dropped', (signatures) => {
    const wrong = wrote(BOB, saying(to(CAT, signatureLetters(PAYMENT, BOB.hex)), { signatures }));
    expect(paymentsFrom([...body(), ...wrong])).toEqual([UNSIGNED]);
  });

  it('a signer who has not signed every input has nothing to say', () => {
    const half = { ...PAYMENT, signatures: [PAYMENT.signatures[0], { [ANN.hex]: 'aa01' }] };
    expect(signatureLetters(half, BOB.hex)).toEqual([]);
    expect(signatureLetters(PAYMENT, CAT.hex)).toEqual([]);
  });
});

describe('7. a note that cannot be read is dropped alone', () => {
  const broken = (note: Opened): Opened[] => [
    { ...note, content: 'not JSON' },
    { ...note, content: 'null' },
    { ...note, content: JSON.stringify({ ...JSON.parse(note.content), v: 2 }) },
  ];
  const changed = (note: Opened, change: object): Opened => ({ ...note, content: JSON.stringify({ ...JSON.parse(note.content), ...change }) });

  it('of the shared wallets', () => {
    const [good] = wrote(ANN, to(BOB, walletLetters(WALLET)));
    const bad = [...broken(good), changed(good, { threshold: 4 }), changed(good, { participantPubkeys: 'all of us' }), changed(good, { createdAt: 'today' })];
    expect(walletsFrom([...bad, good])).toEqual([WALLET]);
  });

  it('of the payments', () => {
    // Older than the good one and the proposer's own too: any of these, not dropped, would be the body read.
    const [good] = body();
    const older = { ...good, createdAt: 1 };
    const bad = [
      ...broken(older),
      changed(older, { description: 'x'.repeat(2001) }),
      changed(older, { partialTxHex: 'beef' }),
      // Other bytes under this payment's id.
      changed(older, { partialTxHex: payment(6n).partialTxHex }),
      changed(older, { blockchain: 'evrmore_elsewhere' }),
    ];
    expect(paymentsFrom([...bad, good])).toEqual([UNSIGNED]);
  });

  it('of the signatures and the noes', () => {
    const [sig] = signature(BOB);
    const [refusal] = no(BOB);
    const bad = [...broken(sig), ...broken(refusal), changed(sig, { signatures: ['bb00', 'not hex'] }), changed(sig, { signatures: null }), changed(refusal, { pubkey: 7 })];
    expect(paymentsFrom([...body(), ...bad, ...signature(ANN)])).toEqual([
      { ...UNSIGNED, signatures: [{ [ANN.hex]: 'aa00' }, { [ANN.hex]: 'aa01' }] },
    ]);
  });
});

describe('8. any member may tell a payment again', () => {
  const theirWords = { ...PAYMENT, description: 'as Bob tells it' };

  it('it is read, its proposer the member who wrote it', () => {
    expect(paymentsFrom(body(BOB))).toEqual([{ ...UNSIGNED, proposerPubkey: BOB.hex }]);
  });

  it("the proposer's own note is the one read, though another member's is older", () => {
    expect(paymentsFrom([...body(BOB, theirWords, 1), ...body(ANN, PAYMENT, 2)])).toEqual([UNSIGNED]);
  });

  it("of two that are not the proposer's, the older", () => {
    const read = paymentsFrom([...body(CAT, PAYMENT, 2), ...body(BOB, theirWords, 1)]);
    expect(read).toEqual([{ ...UNSIGNED, proposerPubkey: BOB.hex, description: 'as Bob tells it' }]);
  });
});
