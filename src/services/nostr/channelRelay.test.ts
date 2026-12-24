// What a channel's payment is on the relays (channelRelay.ts), over the real notes and relays in memory
// (test/fakeRelays.ts). What the store makes of it is channels.test.ts. The keys are made here.

import { secp256k1 } from '@noble/curves/secp256k1';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

vi.mock('./relays', () => import('../../test/fakeRelays'));

import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { fakeKey, junkNote } from '../../test/fakeGroups';
import { fakeRelays, publish } from '../../test/fakeRelays';
import { openNote } from '../../test/openNote';
import { EVRMORE_MAINNET, EVRMORE_TESTNET, RAVENCOIN_MAINNET } from '../chain/chainParams';
import { channelScript, signCommitment, timeoutOfDays, type ChannelCoin } from '../chain/channel';
import { p2shAddress } from '../chain/p2sh';
import { fits, paymentsFor, publishPayment, type ChannelPayment, type PaidFrom } from './channelRelay';
import { NostrError } from './errors';
import { KIND } from './kinds';
import { sealNote, type Mine, type Note } from './note';

const COIN = 100_000_000n;
const NET = EVRMORE_MAINNET;
const PAYER = fakeKey('payer');
const RECEIVER = fakeKey('receiver');
const STRANGER = fakeKey('stranger');

const scriptOf = (payer: Mine, receiver: Mine, days = 30) =>
  channelScript({ senderPubkey: payer.publicKey, receiverPubkey: receiver.publicKey, timeout: timeoutOfDays(days) });
const coinsOf = (count: number): ChannelCoin[] =>
  Array.from({ length: count }, (_, i) => ({ txid: (i + 1).toString(16).padStart(64, '0'), vout: 0, valueSats: 10n * COIN, height: 5 }));
/** A payment of 3 coins on a channel of `count` coins of 10. */
function payment(payer = PAYER, receiver = RECEIVER, count = 1, days = 30): ChannelPayment {
  const script = scriptOf(payer, receiver, days);
  const { commitment } = signCommitment({ script, net: NET }, { coins: coinsOf(count), known: [], pay: { coin: 3n * COIN, assets: {} }, senderKey: payer.privateKey });
  return { script: bytesToHex(script), ...commitment };
}
const PAYMENT = payment();
/** A date a relay takes: it has none far ahead of its clock, nor years old. */
const AT = Math.floor(Date.now() / 1000) - 1000;
const addressOf = ({ script }: ChannelPayment) => p2shAddress(hexToBytes(script), NET);
/** What a note says of a payment. */
const saying = (p: ChannelPayment, change: object = {}) => JSON.stringify({ v: 1, blockchain: 'evrmore_mainnet', ...p, ...change });
/** A note of `content` from `writer`, on the relays under `name`. */
const write = (content: string, name: string, writer: Mine = PAYER, to = RECEIVER) =>
  publish([sealNote({ kind: KIND.CHANNEL_PAYMENT, name, to: to.hex, content }, writer.privateKey)]);
const read = async (mine: Mine, channels: PaidFrom[] = [], net = NET) => (await paymentsFor(net, mine, channels)).payments;
/** The channel of [PAYMENT], known to the one it pays. */
const ON: PaidFrom = { payer: PAYER.hex, address: addressOf(PAYMENT) };
const dOf = (note: Note) => note.tags.find(([tag]) => tag === 'd')![1];

beforeEach(() => fakeRelays.reset());

describe('a payment', () => {
  it('comes to the one who is paid and back to its payer as it was, with the time it was given, and to nobody else', async () => {
    await publishPayment(PAYMENT, AT, NET, PAYER);
    for (const who of [RECEIVER, PAYER]) expect(await read(who)).toEqual([{ ...PAYMENT, at: AT }]);
    expect(await read(STRANGER)).toEqual([]);
  });

  it('takes the place of the one before on its channel, and of no other channel', async () => {
    const other = payment(PAYER, RECEIVER, 1, 60);
    const next = payment(PAYER, RECEIVER, 2);
    for (const [i, p] of [PAYMENT, other, next].entries()) await publishPayment(p, AT + i, NET, PAYER);
    expect((await read(RECEIVER)).map((p) => p.script).sort()).toEqual([PAYMENT.script, other.script].sort());
    expect(await read(RECEIVER)).toContainEqual({ ...next, at: AT + 2 });
  });

  it('stands in no part of its note in the clear: no script, address, transaction, signature, chain or 33-byte key', async () => {
    await publishPayment(PAYMENT, AT, NET, PAYER);
    const [note] = fakeRelays.notes();
    const { sig, id, ...rest } = note;
    const text = JSON.stringify(rest).toLowerCase();
    const secrets = [PAYMENT.script, addressOf(PAYMENT), PAYMENT.partialTxHex, ...PAYMENT.senderSigs, 'evrmore', 'script', 'blockchain', PAYER.hex, RECEIVER.hex];
    for (const secret of secrets) expect(text).not.toContain(secret.toLowerCase());
    // Nor as the base64 the sealed text is written in.
    const bytes = Buffer.from(note.content, 'base64');
    for (const secret of [PAYMENT.script, PAYMENT.partialTxHex]) {
      expect(bytes.includes(Buffer.from(secret, 'hex'))).toBe(false);
      expect(bytes.includes(Buffer.from(secret))).toBe(false);
    }
    expect([sig, id].join()).not.toContain(PAYMENT.script);
  });
});

describe('a channel nothing was paid on', () => {
  const { script } = PAYMENT;

  it('is its script alone, to the one it is for and back to its payer, and to nobody else', async () => {
    await publishPayment({ script }, AT, NET, PAYER);
    for (const who of [RECEIVER, PAYER]) expect(await read(who)).toEqual([{ script, at: AT }]);
    expect(await read(STRANGER)).toEqual([]);
  });

  it('and the first payment takes its place', async () => {
    await publishPayment({ script }, AT, NET, PAYER);
    await publishPayment(PAYMENT, AT + 1, NET, PAYER);
    expect(await read(RECEIVER)).toEqual([{ ...PAYMENT, at: AT + 1 }]);
  });
});

describe('that no more can be paid on a channel', () => {
  const { script } = PAYMENT;

  it.each([['a payment', PAYMENT], ['the script alone', { script }]])('goes with %s, and comes back to its payer', async (_, said) => {
    await publishPayment({ ...said, noMore: true }, AT, NET, PAYER);
    expect(await read(PAYER)).toEqual([{ ...said, noMore: true, at: AT }]);
    expect(JSON.stringify(fakeRelays.notes())).not.toContain('noMore');
  });

  it.each([['a payment', PAYMENT], ['the script alone', { script }]])('without it the note of %s says what it did before there was one', async (_, said) => {
    await publishPayment(said, AT, NET, PAYER);
    expect(openNote(fakeRelays.notes()[0], PAYER.privateKey)).toBe(JSON.stringify({ v: 1, blockchain: 'evrmore_mainnet', ...said }));
    expect(await read(PAYER)).toEqual([{ ...said, at: AT }]);
  });

  it.each([false, null, 1, 'true', {}, []])('%j is no such word, and what the note says beside it counts', async (noMore) => {
    await write(saying(PAYMENT, { noMore }), addressOf(PAYMENT));
    expect(await read(PAYER)).toEqual([{ ...PAYMENT, at: expect.any(Number) }]);
  });
});

describe('a note that does not count is dropped alone', () => {
  const theirs = payment(STRANGER, RECEIVER);
  it.each<[string, () => Promise<void>]>([
    ['its script names another payer than its writer', () => write(saying(theirs), addressOf(theirs))],
    ["a stranger's, saying the payment of a payer I know", () => write(saying(PAYMENT), addressOf(PAYMENT), STRANGER)],
    ['the one paid by its script is not me', () => write(saying(payment(PAYER, STRANGER)), 'another')],
    ['of another chain', () => write(saying(PAYMENT, { blockchain: 'evrmore_testnet' }), 'another')],
    ['of no chain', () => write(saying(PAYMENT, { blockchain: undefined }), 'another')],
    ['of another version', () => write(saying(PAYMENT, { v: 2 }), 'another')],
    ['not JSON', () => write('a payment, I promise', 'another')],
    ['nothing', () => write('null', 'another')],
    ['a script that is no channel', () => write(saying(PAYMENT, { script: '51' }), 'another')],
    ['a script that is no hex', () => write(saying(PAYMENT, { script: 'zz' }), 'another')],
    ['a script in capitals, which would be a second channel', () => write(saying(PAYMENT, { script: PAYMENT.script.toUpperCase() }), 'another')],
    ['a transaction that is no hex', () => write(saying(PAYMENT, { partialTxHex: 7 }), 'another')],
    ['signatures that are none', () => write(saying(PAYMENT, { senderSigs: 'ab' }), 'another')],
    ['a transaction without its signatures', () => write(saying(PAYMENT, { senderSigs: undefined }), 'another')],
    ['signatures without their transaction', () => write(saying(PAYMENT, { partialTxHex: undefined }), 'another')],
    ['a payment said to be nothing', () => write(saying(PAYMENT, { partialTxHex: null, senderSigs: null }), 'another')],
    ['a signature that is no hex', () => write(saying(PAYMENT, { senderSigs: [null] }), 'another')],
  ])('%s', async (_, bad) => {
    await bad();
    expect(fakeRelays.notes()).toHaveLength(1);
    expect(await read(RECEIVER, [ON])).toEqual([]);
    await publishPayment(PAYMENT, AT, NET, PAYER);
    expect(await read(RECEIVER, [ON])).toEqual([{ ...PAYMENT, at: AT }]);
  });

  it('and none is taken on another chain than its own', async () => {
    await publishPayment(PAYMENT, AT, NET, PAYER);
    for (const net of [EVRMORE_TESTNET, RAVENCOIN_MAINNET]) expect(await read(RECEIVER, [], net)).toEqual([]);
  });
});

it("a stranger's note never makes me the payer of a channel", async () => {
  for (const receiver of [STRANGER, PAYER]) {
    const mine = payment(RECEIVER, receiver);
    await write(saying(mine), addressOf(mine), STRANGER);
    await write(saying(mine, { partialTxHex: undefined, senderSigs: undefined }), `the script alone, to ${receiver.hex}`, STRANGER);
  }
  expect(fakeRelays.notes()).toHaveLength(4);
  expect(await read(RECEIVER)).toEqual([]);
  // Written with my key it is mine.
  await publishPayment(payment(RECEIVER, PAYER), AT, NET, RECEIVER);
  expect(await read(RECEIVER)).toHaveLength(1);
});

describe('the keys that name the notes of a read and open them', () => {
  it('are one a writer, however many its channels, and are worked out again by the next read', async () => {
    const channels = [10, 20, 30].map((days) => payment(PAYER, RECEIVER, 1, days));
    for (const each of channels) await publishPayment(each, AT, NET, PAYER);
    const keys = vi.spyOn(secp256k1, 'getSharedSecret');
    onTestFinished(() => keys.mockRestore());
    expect(await read(RECEIVER, channels.map((each) => ({ ...ON, address: addressOf(each) })))).toHaveLength(3);
    expect(keys).toHaveBeenCalledTimes(1);
    await read(RECEIVER);
    expect(keys).toHaveBeenCalledTimes(2);
  });
});

describe('what the relays are asked', () => {
  it('for a channel I know by the name of its note, for its payer by itself, for anyone, and for my own', async () => {
    await publishPayment(PAYMENT, AT, NET, PAYER);
    const d = dOf(fakeRelays.notes()[0]);
    fakeRelays.calls = [];
    await read(RECEIVER, [ON]);
    const kinds = [KIND.CHANNEL_PAYMENT];
    expect(fakeRelays.calls).toHaveLength(4);
    expect(fakeRelays.calls).toEqual(
      expect.arrayContaining([
        { read: { kinds, to: [RECEIVER.hex], named: [{ from: PAYER.hex, d }] } },
        { read: { kinds, to: [RECEIVER.hex], from: [PAYER.hex] } },
        { read: { kinds, to: [RECEIVER.hex] } },
        { read: { kinds, from: [RECEIVER.hex] } },
      ]),
    );
  });

  it('and it is said whether a relay answered each read, and whether every relay did', async () => {
    await publishPayment(PAYMENT, AT, NET, PAYER);
    const payments = [{ ...PAYMENT, at: AT }];
    expect(await paymentsFor(NET, RECEIVER, [ON])).toEqual({ payments, answered: true, whole: true, cut: false });
    fakeRelays.behind = fakeRelays.notes();
    fakeRelays.silent = true;
    expect(await paymentsFor(NET, RECEIVER, [ON])).toEqual({ payments, answered: true, whole: false, cut: false });
    fakeRelays.down = true;
    expect(await paymentsFor(NET, RECEIVER, [ON])).toEqual({ payments: [], answered: false, whole: false, cut: false });
  });

  it.each([1, 2, 3, 4])('read %i of the four unanswered: what the others bring is there, it is not said to be answered, and it is whole all the same unless the channel was asked for by that one', async (unanswered) => {
    await publishPayment(PAYMENT, AT, NET, PAYER);
    fakeRelays.calls = [];
    let byName = false;
    fakeRelays.onCall = (call) => {
      if (fakeRelays.calls.length !== unanswered) return;
      byName = 'read' in call && !!call.read.named;
      throw new NostrError('unreachable');
    };
    const got = await paymentsFor(NET, RECEIVER, [ON]);
    expect(got).toEqual({ payments: [{ ...PAYMENT, at: AT }], answered: false, whole: !byName, cut: false });
    expect(fakeRelays.calls).toHaveLength(4);
  });
});

describe('more than a relay gives to one question', () => {
  /** `count` notes to the one paid, each newer than the payment and none of them one. */
  const newer = (count: number, writer: Mine, to = RECEIVER) =>
    fakeRelays.given(
      Array.from({ length: count }, (_, i) =>
        sealNote({ kind: KIND.CHANNEL_PAYMENT, name: `note ${i}`, to: to.hex, content: 'x', at: AT + 1 + i }, writer.privateKey),
      ),
    );

  it('of a stranger’s notes leaves it whole, where the payer is known, and says it was cut', async () => {
    await publishPayment(PAYMENT, AT, NET, PAYER);
    newer(499, STRANGER);
    expect(await paymentsFor(NET, RECEIVER, [])).toEqual({ payments: [{ ...PAYMENT, at: AT }], answered: true, whole: true, cut: true });
    newer(500, STRANGER);
    expect(await paymentsFor(NET, RECEIVER, [ON])).toEqual({ payments: [{ ...PAYMENT, at: AT }], answered: true, whole: true, cut: true });
    // A payer not known is behind them, and that is all there is to tell.
    expect(await paymentsFor(NET, RECEIVER, [])).toEqual({ payments: [], answered: true, whole: true, cut: true });
  });

  it('is said of what anyone wrote to this key alone: not of what it wrote itself, nor of a relay that is silent', async () => {
    newer(500, RECEIVER, PAYER);
    expect(await paymentsFor(NET, RECEIVER, [ON])).toEqual({ payments: [], answered: true, whole: true, cut: false });
    fakeRelays.reset();
    fakeRelays.silent = true;
    expect(await paymentsFor(NET, RECEIVER, [ON])).toEqual({ payments: [], answered: true, whole: false, cut: false });
    // The one that answers is full.
    newer(500, STRANGER);
    fakeRelays.behind = fakeRelays.notes();
    expect(await paymentsFor(NET, RECEIVER, [])).toMatchObject({ answered: true, cut: true });
  });

  // Until a channel was asked for by the name of its note, 500 others of its payer hid it, and it was not whole.
  it('of the payer’s own IS whole, to the one paid, who has the payment, and to the payer', async () => {
    await publishPayment(PAYMENT, AT, NET, PAYER);
    newer(500, PAYER);
    expect(await paymentsFor(NET, RECEIVER, [ON])).toEqual({ payments: [{ ...PAYMENT, at: AT }], answered: true, whole: true, cut: true });
    expect(await paymentsFor(NET, PAYER, [])).toMatchObject({ answered: true, whole: true });
  });

  describe('MONEY: puts out no payment on a channel I know, whoever wrote it and under whatever name', () => {
    const others = [1, 2, 3].map((i) => fakeKey(`other payer ${i}`));
    const theirs = others.map((key) => payment(key, RECEIVER));
    const known = [ON, ...theirs.map((each, i) => ({ payer: others[i].hex, address: addressOf(each) }))];
    const junk = (from: string, names: string[], at: number) => junkNote(from, RECEIVER.hex, names, at, KIND.CHANNEL_PAYMENT);
    const nameOf = (address: string, writer: Mine) =>
      dOf(sealNote({ kind: KIND.CHANNEL_PAYMENT, name: address, to: RECEIVER.hex, content: 'x' }, writer.privateKey));
    const [mine, ...names] = known.map(({ address }, i) => nameOf(address, [PAYER, ...others][i]));

    beforeEach(async () => {
      await publishPayment(PAYMENT, AT, NET, PAYER);
      // Whoever is asked for by its key alone, or by none, is behind these.
      fakeRelays.given(Array.from({ length: 500 }, (_, i) => junk(others[0].hex, [`note ${i}`], AT + 1000 + i)));
    });
    const comes = async () => expect(await paymentsFor(NET, RECEIVER, known)).toMatchObject({ payments: [{ ...PAYMENT, at: AT }], whole: true });

    it('500 fresh keys, each under the name of its note', async () => {
      fakeRelays.given(Array.from({ length: 500 }, (_, i) => junk(fakeKey(`fresh ${i}`).hex, [mine], AT + 1 + i)));
      await comes();
    });

    it('the payers of my other channels, one note each under every other’s name', async () => {
      const all = [mine, ...names];
      for (const [i, key] of others.entries()) fakeRelays.given(all.flatMap((name, n) => (n === i + 1 ? [] : [junk(key.hex, [name], AT + 1 + n)])));
      await comes();
    });

    it('one of them, 500 notes of a fresh name each and this one’s after it', async () => {
      fakeRelays.given(Array.from({ length: 500 }, (_, i) => junk(others[0].hex, [`fresh ${i}`, mine], AT + 1 + i)));
      await comes();
    });
  });
});

describe('what else is asked, beside the channels that are named', () => {
  const to = [RECEIVER.hex];
  const kinds = [KIND.CHANNEL_PAYMENT];
  const other = fakeKey('another who pays').hex;
  const asked = async (also?: Parameters<typeof paymentsFor>[3]) => {
    fakeRelays.calls = [];
    const got = await paymentsFor(NET, RECEIVER, [ON], also);
    return { got, also: fakeRelays.calls.flatMap((call) => ('read' in call && !call.read.named ? [call.read] : [])) };
  };

  it('is all there is, of the payers of those channels, unless it is said', async () => {
    const all = [{ kinds, to }, { kinds, from: to }, { kinds, to, from: [ON.payer] }];
    const { also } = await asked();
    expect(also).toHaveLength(3);
    expect(also).toEqual(expect.arrayContaining(all));
  });

  it('is what is said and no more: the notes of others whom I name, what anyone wrote, my own, or nothing', async () => {
    expect((await asked({ payers: [other], anyone: false, own: false })).also).toEqual([{ kinds, to, from: [other] }]);
    expect((await asked({ payers: [], own: false })).also).toEqual([{ kinds, to }]);
    expect((await asked({ payers: [], anyone: false })).also).toEqual([{ kinds, from: to }]);
    await publishPayment(PAYMENT, AT, NET, PAYER);
    // The channel that is named comes all the same, and what was not asked is not said to be missing.
    expect(await asked({ payers: [], anyone: false, own: false })).toEqual({
      got: { payments: [{ ...PAYMENT, at: AT }], answered: true, whole: true, cut: false },
      also: [],
    });
  });
});

describe('more channels than one question holds', () => {
  const MANY = 23;
  const days = Array.from({ length: MANY }, (_, i) => i + 1);
  const all = days.map((each) => payment(PAYER, RECEIVER, 1, each));
  const known = all.map((each) => ({ ...ON, address: addressOf(each) }));
  const byName = () => fakeRelays.calls.flatMap((call) => ('read' in call && call.read.named ? [call.read.named] : []));

  beforeEach(async () => {
    for (const each of all) await publishPayment(each, AT, NET, PAYER);
    fakeRelays.calls = [];
  });

  it('are asked for in several, each channel once, no more than ten to one and four of them at a time', async () => {
    const lots = Array.from({ length: 61 }, (_, i) => ({ ...ON, address: `channel ${i}` }));
    let [out, most] = [0, 0];
    fakeRelays.onCall = async (call) => {
      if (!('read' in call) || !call.read.named) return;
      most = Math.max(most, (out += 1));
      await new Promise((done) => setTimeout(done));
      out -= 1;
    };
    await paymentsFor(NET, RECEIVER, lots);
    expect(byName().map((named) => named.length)).toEqual([10, 10, 10, 10, 10, 10, 1]);
    expect(new Set(byName().flat().map(({ d }) => d)).size).toBe(61);
    expect(most).toBe(4);
  });

  it('and it is whole only where each of those was answered, by every relay', async () => {
    // Nothing else brings them: the payer wrote as much as a relay gives since.
    fakeRelays.given(Array.from({ length: 500 }, (_, i) => junkNote(PAYER.hex, RECEIVER.hex, [`note ${i}`], AT + 1 + i, KIND.CHANNEL_PAYMENT)));
    const got = await paymentsFor(NET, RECEIVER, known);
    expect(got).toMatchObject({ answered: true, whole: true });
    expect(got.payments.map((p) => p.script).sort()).toEqual(all.map((p) => p.script).sort());
    for (const which of [0, 1, 2]) {
      fakeRelays.calls = [];
      fakeRelays.onCall = (call) => {
        if ('read' in call && call.read.named && byName().length === which + 1) throw new NostrError('unreachable');
      };
      const part = await paymentsFor(NET, RECEIVER, known);
      expect(part).toMatchObject({ answered: false, whole: false });
      expect(part.payments).toHaveLength(MANY - [10, 10, 3][which]);
    }
  });
});

describe('the size of a note', () => {
  it('is judged before a payment is signed: one that fits is taken, one coin more is not', async () => {
    const enough = (count: number) => fits(PAYMENT.script, payment(PAYER, RECEIVER, count).partialTxHex, NET);
    let [most, over] = [1, 400];
    expect([enough(most), enough(over)]).toEqual([true, false]);
    while (over - most > 1) {
      const middle = Math.floor((most + over) / 2);
      if (enough(middle)) most = middle;
      else over = middle;
    }
    await publishPayment(payment(PAYER, RECEIVER, most), AT, NET, PAYER);
    expect(await read(RECEIVER)).toHaveLength(1);
    // With the longest signatures there can be, it is too large at one coin more.
    const long = { ...payment(PAYER, RECEIVER, over), senderSigs: Array<string>(over).fill('00'.repeat(73)) };
    await expect(publishPayment(long, AT + 1, NET, PAYER)).rejects.toMatchObject({ kind: 'too-large' });
  });
});
