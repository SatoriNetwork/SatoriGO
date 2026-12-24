// A shared wallet and its payments between members' phones (groupRelay.ts), with the layer's own sealing and the
// relays in memory. The keys are made here.

import { secp256k1 } from '@noble/curves/secp256k1';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { EVRMORE_MAINNET } from '../chain/chainParams';
import { makeGroup, proposalIdOf } from '../chain/multisig';
import { p2shOutputScript } from '../chain/p2sh';
import { serializeSignedTx, unsignedTx } from '../chain/txBuilder';
import { fakeKey, flood, recordOf, writtenBy, type FakeKey } from '../../test/fakeGroups';
import { fakeRelays, publish } from '../../test/fakeRelays';
import { fits, groupsFor, proposalsFor, publishGroup, publishProposal } from './groupRelay';
import { walletLetters } from './groupNotes';
import type { ProposalToPublish } from './groupShapes';
import type { GroupRecord } from '../chain/multisig';
import { KIND } from './kinds';
import { nameOnRelays, sealNote } from './note';

vi.mock('./relays', async () => await import('../../test/fakeRelays'));

const ANN = fakeKey('ann');
const BOB = fakeKey('bob');
const CAT = fakeKey('cat');
const EVE = fakeKey('eve');

const WALLET: GroupRecord = recordOf(2, [ANN.hex, BOB.hex, CAT.hex], ANN.hex);
const MEMBERS = WALLET.participantPubkeys;

/** A payment from a shared wallet, signed by nobody. */
function payment(inputs = 2, wallet = WALLET, proposer = ANN): ProposalToPublish {
  const { script } = makeGroup(wallet.threshold, wallet.participantPubkeys, EVRMORE_MAINNET);
  const spent = Array.from({ length: inputs }, (_, i) => ({ txid: i.toString(16).padStart(64, 'a'), vout: 0 }));
  const { rawHex } = serializeSignedTx(unsignedTx(spent, [{ valueSats: 5n, scriptPubKey: p2shOutputScript(script) }]));
  return {
    id: proposalIdOf(rawHex),
    blockchain: wallet.blockchain,
    p2shAddress: wallet.p2shAddress,
    partialTxHex: rawHex,
    proposerPubkey: proposer.hex,
    description: 'the rent for May',
    signatures: spent.map(() => ({})),
    threshold: wallet.threshold,
    createdAt: '2026-03-04T05:06:07.000Z',
    participantPubkeys: wallet.participantPubkeys,
  };
}

/** A made-up signature, as long as a real one. */
const mark = (key: FakeKey, input: number) => `${key.hex.slice(2, 10)}${input.toString(16).padStart(4, '0')}`.padEnd(144, '0');
/** `proposal` with the signature of each of `keys` on every input. */
const signed = (proposal: ProposalToPublish, ...keys: FakeKey[]): ProposalToPublish => ({
  ...proposal,
  signatures: proposal.signatures.map((held, i) => ({ ...held, ...Object.fromEntries(keys.map((k) => [k.hex, mark(k, i)])) })),
});
const read = async (mine: FakeKey[] = [CAT]) => (await proposalsFor(WALLET, mine)).payments;
/** Who wrote each note of `kind` the relays hold. */
const writers = (kind: number) => fakeRelays.notes().filter((n) => n.kind === kind).map((n) => n.pubkey);
const three = (key: FakeKey) => Array.from({ length: 3 }, () => nameOnRelays(key.hex));

beforeEach(() => fakeRelays.reset());

describe('the keys that open the notes of a read', () => {
  it('are one a writer, however many its notes, and are worked out again by the next read', async () => {
    for (const inputs of [1, 2, 3]) {
      await publishProposal(signed(payment(inputs), ANN), [ANN], []);
      await publishProposal(signed(payment(inputs), ANN, BOB), [BOB], []);
    }
    const keys = vi.spyOn(secp256k1, 'getSharedSecret');
    onTestFinished(() => keys.mockRestore());
    expect(await read()).toHaveLength(3);
    expect(keys).toHaveBeenCalledTimes(2);
    await read();
    expect(keys).toHaveBeenCalledTimes(4);
  });
});

describe('1. a shared wallet is found by its members, with their own keys alone', () => {
  it('Bob and Cat find the one Ann made, and Eve finds nothing', async () => {
    await publishGroup(WALLET, [EVE, ANN]);
    for (const member of [ANN, BOB, CAT]) expect(await groupsFor([member])).toEqual({ groups: [WALLET], cut: false });
    expect(await groupsFor([EVE])).toEqual({ groups: [], cut: false });
  });

  it('one of no key of mine is not written', async () => {
    await expect(publishGroup(WALLET, [EVE])).rejects.toThrow('not a member');
    expect(fakeRelays.calls).toEqual([]);
  });

  it('keys Magic wrote in capitals are the same members', async () => {
    await publishGroup({ ...WALLET, participantPubkeys: MEMBERS.map((k) => k.toUpperCase()) }, [ANN]);
    expect((await groupsFor([BOB])).groups).toEqual([WALLET]);
  });

  it('says when a relay had more for my keys than it gives at once: a wallet may be behind a stranger’s notes', async () => {
    fakeRelays.given(writtenBy(ANN.hex, walletLetters(WALLET)));
    expect(await groupsFor([BOB])).toEqual({ groups: [WALLET], cut: false });
    fakeRelays.given(flood(BOB.hex));
    expect(await groupsFor([BOB])).toEqual({ groups: [], cut: true });
  });
});

describe('a read of payments says whether it is all there is', () => {
  const said = async () => {
    const { payments, whole } = await proposalsFor(WALLET, [CAT]);
    return { payments: payments.length, whole };
  };

  it('all of it; a relay that does not answer; a relay that stops short', async () => {
    await publishProposal(signed(payment(), ANN), [ANN], []);
    expect(await said()).toEqual({ payments: 1, whole: true });
    fakeRelays.silent = true;
    expect(await said()).toEqual({ payments: 0, whole: false });
    fakeRelays.silent = false;
    fakeRelays.stopsAfter = 1;
    expect(await said()).toMatchObject({ whole: false });
  });

  it('not with no key of a member: no relay is asked, though a payment is there', async () => {
    await publishProposal(payment(), [ANN], []);
    fakeRelays.calls.length = 0;
    expect(await proposalsFor(WALLET, [EVE])).toEqual({ payments: [], whole: false });
    expect(fakeRelays.calls).toEqual([]);
  });
});

describe('what is to oneself is written last, so that a phone cut off while telling tells it all again', () => {
  /** Who each note of the one write is to, in the order written. */
  const toWhom = () => {
    const [call, more] = fakeRelays.calls;
    if (more || !('publish' in call)) throw new Error('one write');
    return call.publish.map((note) => note.tags.find((tag) => tag[0] === 'p')![1]);
  };
  /** Every note to another comes before every one to a key of `mine`, and each member is written to. */
  const othersFirst = (mine: FakeKey[], count: number) => {
    const own = mine.map((key) => nameOnRelays(key.hex));
    const order = toWhom().map((to) => own.includes(to));
    expect(order).toHaveLength(count);
    expect(order).toEqual([...order].sort((a, b) => Number(a) - Number(b)));
    expect(new Set(toWhom())).toEqual(new Set(MEMBERS.map(nameOnRelays)));
  };

  // Each member in turn: whatever order the keys stand in, one of them is not last in it.
  it.each([ANN, BOB, CAT])('a shared wallet, a payment, its signature and a no', async (me) => {
    await publishGroup(WALLET, [me]);
    othersFirst([me], 3);
    fakeRelays.reset();
    await publishProposal(signed(payment(), me), [me], [me.hex]);
    othersFirst([me], 9);
  });

  it('two keys of mine: everything to either of them comes after everything to the third member', async () => {
    for (const mine of [[ANN, BOB], [BOB, CAT], [CAT, ANN]]) {
      fakeRelays.reset();
      await publishProposal(signed(payment(), ...mine), mine, mine.map((key) => key.hex));
      othersFirst(mine, 15);
      fakeRelays.reset();
      await publishGroup(WALLET, mine);
      othersFirst(mine, 3);
    }
  });
});

describe('2. two members sign', () => {
  const ann = () => publishProposal(signed(payment(), ANN), [ANN], []);
  const bob = () => publishProposal(signed(payment(), BOB), [BOB], []);

  it.each([
    ['Ann first', async () => void (await ann(), await bob())],
    ['Bob first', async () => void (await bob(), await ann())],
    ['both at once', async () => void (await Promise.all([ann(), bob()]))],
  ])('both signatures are on every input, %s', async (_, sign) => {
    await sign();
    const [found, ...more] = await read();
    expect(more).toEqual([]);
    expect(found).toEqual({ ...signed(payment(), ANN, BOB), rejectorPubkeys: [] });
  });
});

describe('a relay that is behind', () => {
  afterEach(() => vi.useRealTimers());

  /** The notes Ann's phone writes `minute` past the hour, its signature on every input being `signature`. */
  async function written(signature: string, minute: number) {
    vi.setSystemTime(new Date(Date.UTC(2026, 2, 4, 5, minute)));
    const paid = payment();
    await publishProposal({ ...paid, signatures: paid.signatures.map(() => ({ [ANN.hex]: signature })) }, [ANN], []);
    const notes = fakeRelays.notes();
    fakeRelays.reset();
    return notes;
  }

  it.each(['older', 'newer'] as const)("a member's newer signatures stand, when the one behind holds the %s", async (behind) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const notes = { older: await written('aa00', 1), newer: await written('bb00', 2) };
    await publish(notes[behind === 'older' ? 'newer' : 'older']);
    fakeRelays.behind = notes[behind];
    expect((await read())[0].signatures).toEqual([{ [ANN.hex]: 'bb00' }, { [ANN.hex]: 'bb00' }]);
  });
});

describe('3. a phone writes only its own signature', () => {
  it("Ann's phone holds Bob's too, and no note is written for his key", async () => {
    await publishProposal(signed(payment(), ANN, BOB), [ANN], []);
    expect(writers(KIND.SHARED_SIGNATURE)).toEqual(three(ANN));
    expect((await read())[0].signatures).toEqual(signed(payment(), ANN).signatures);
  });
});

describe('4. each key writes its own, for a wallet that holds two of the members’ keys', () => {
  it('both signatures count', async () => {
    await publishProposal(signed(payment(), ANN, BOB), [ANN, BOB], []);
    expect((await read())[0].signatures).toEqual(signed(payment(), ANN, BOB).signatures);
  });

  it("the payment is written by the proposer's key when it is mine, else by my first member key", async () => {
    await publishProposal(payment(2, WALLET, BOB), [ANN, BOB], []);
    expect(writers(KIND.SHARED_PAYMENT)).toEqual(three(BOB));
    fakeRelays.reset();
    await publishProposal(payment(2, WALLET, CAT), [EVE, BOB, ANN], []);
    expect(writers(KIND.SHARED_PAYMENT)).toEqual(three(BOB));
    expect(await read()).toMatchObject([{ proposerPubkey: BOB.hex }]);
  });
});

describe('5. a stranger cannot reach the payments', () => {
  it('only the members are asked about, so nothing else comes back', async () => {
    await publishProposal(payment(), [ANN], []);
    fakeRelays.calls.length = 0;
    expect(await read()).toHaveLength(1);
    expect(fakeRelays.calls).toEqual([
      { read: { kinds: [KIND.SHARED_PAYMENT, KIND.SHARED_SIGNATURE, KIND.SHARED_NO], to: [CAT.hex], from: MEMBERS } },
    ]);
  });

  it('a wallet with none of the member keys asks nothing', async () => {
    expect(await read([EVE])).toEqual([]);
    expect(fakeRelays.calls).toEqual([]);
  });
});

describe('6. payments of one shared wallet', () => {
  it('one of another with the same members does not come out', async () => {
    const other = recordOf(3, MEMBERS, ANN.hex);
    await publishProposal(payment(2, other), [ANN], []);
    await publishProposal(payment(), [ANN], []);
    expect((await read()).map((p) => p.p2shAddress)).toEqual([WALLET.p2shAddress]);
  });

  it('one comes out however many notes its members wrote after it', async () => {
    const proposal = payment();
    await publishProposal(proposal, [ANN], []);
    // Newer, and none of them a payment: more than a relay gives to one question.
    const at = Math.floor(Date.now() / 1000);
    fakeRelays.given(
      Array.from({ length: 600 }, (_, i) =>
        sealNote({ kind: KIND.SHARED_NO, name: `later ${i}`, to: CAT.hex, content: 'x', at: at + 1 + i }, BOB.privateKey),
      ),
    );
    expect((await read()).map((p) => p.id)).toEqual([proposal.id]);
  });
});

describe('7. whether it fits', () => {
  it('a payment of 100 inputs does', () => {
    expect(fits(payment(100))).toBe(true);
  });

  it('one of 300 does not: its note would, and the signatures on it would not', async () => {
    await publishProposal(payment(300), [ANN], []);
    await expect(publishProposal(signed(payment(300), ANN), [ANN], [])).rejects.toMatchObject({ kind: 'too-large' });
    expect(fits(payment(300))).toBe(false);
  });

  it('one of 600 does not', () => {
    expect(fits(payment(600))).toBe(false);
  });
});

describe('8. a no', () => {
  it('is written only by my own key, and comes back on the payment', async () => {
    await publishProposal(payment(), [ANN], [ANN.hex, BOB.hex]);
    expect(writers(KIND.SHARED_NO)).toEqual(three(ANN));
    expect((await read())[0].rejectorPubkeys).toEqual([ANN.hex]);
  });
});

describe('9. nothing stands in the clear', () => {
  it('no address, id, transaction, words or key of a script', async () => {
    const paid = signed(payment(), ANN);
    await publishGroup(WALLET, [ANN]);
    await publishProposal(paid, [ANN], [ANN.hex]);
    const there = JSON.stringify(fakeRelays.notes());
    expect(fakeRelays.notes()).toHaveLength(12);
    for (const secret of [WALLET.p2shAddress, paid.id, paid.partialTxHex, paid.description!, mark(ANN, 0), ...MEMBERS]) {
      expect(there).not.toContain(secret);
    }
  });
});

describe('10. what the relays do not do is told as they tell it', () => {
  it.each([
    ['down', 'unreachable'],
    ['refusing', 'refused'],
  ] as const)('%s: %s', async (fault, kind) => {
    fakeRelays[fault] = true;
    await expect(publishGroup(WALLET, [ANN])).rejects.toMatchObject({ kind });
    await expect(publishProposal(payment(), [ANN], [])).rejects.toMatchObject({ kind });
  });

  it('and a read that nothing answered is not an empty one', async () => {
    fakeRelays.down = true;
    await expect(groupsFor([ANN])).rejects.toMatchObject({ kind: 'unreachable' });
    await expect(read()).rejects.toMatchObject({ kind: 'unreachable' });
  });
});

describe('payments come in the order they were made', () => {
  it('oldest first, in whatever order the relays give their notes', async () => {
    const made = (inputs: number, minute: number): ProposalToPublish => ({ ...payment(inputs), createdAt: `2026-03-04T05:0${minute}:00.000Z` });
    for (const proposal of [made(1, 3), made(2, 1), made(3, 2)]) await publishProposal(proposal, [ANN], []);
    expect((await read()).map((p) => p.createdAt.slice(14, 16))).toEqual(['01', '02', '03']);
  });
});
