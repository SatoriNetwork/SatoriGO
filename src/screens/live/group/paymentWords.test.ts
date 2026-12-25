import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import * as secp256k1 from '@noble/secp256k1';
import { describe, expect, it } from 'vitest';
import { ASSET_SATS, ipfsBytes, type Issue } from '../../../services/chain/assetIssue';
import type { AssetOnChain } from '../../../services/chain/assetIssuePlan';
import { EVRMORE_TESTNET as NET } from '../../../services/chain/chainParams';
import { pubkeyToP2pkhAddress } from '../../../services/chain/keys';
import { makeGroup, proposeIssue, proposeSpend, reviewProposal, type Review } from '../../../services/chain/multisig';
import { p2shAssetScript, p2shOutputScript, type P2shUtxo } from '../../../services/chain/p2sh';
import { serializeSignedTx, unsignedTx, type TxOut } from '../../../services/chain/txBuilder';
import type { GroupAsset, GroupPayment } from '../../../store/groupPayments';
import type { ReviewRow } from '../channelParts';
import { amountWords, reviewRows, SEND_FINAL, SIGN_FINAL, standsWords, tickWords, titleWords } from './paymentWords';

/** As far as the lines of a review read one. */
const signedBy = (signers: string[]) =>
  ({ outputs: [], feeSats: 1n, signers, group: { threshold: 3, pubkeys: ['a', 'b', 'c', 'd'] } }) as unknown as Review;
const signed = (signers: string[], mine?: string[]) => reviewRows(signedBy(signers), mine).find((r) => r.id === 'signed')?.value;

describe('who has signed, on a payment that exists', () => {
  it('says how many are needed and are there, and whether one of them is me', () => {
    expect(signed([], ['a'])).toBe('Needs 3 signatures, has 0');
    expect(signed(['a'], ['a'])).toBe('Needs 3 signatures, has 1: you');
    expect(signed(['a', 'b'], ['a'])).toBe('Needs 3 signatures, has 2: you and 1 other');
    expect(signed(['a', 'b', 'c'], ['a'])).toBe('Needs 3 signatures, has 3: you and 2 others');
    expect(signed(['b'], ['a'])).toBe('Needs 3 signatures, has 1: not you');
    // Two keys of one wallet, both among the members.
    expect(signed(['a', 'b'], ['a', 'b'])).toBe('Needs 3 signatures, has 2: you');
  });

  it('says one signature where one is needed', () => {
    const one = { ...signedBy(['b']), group: { threshold: 1, pubkeys: ['a', 'b'] } } as unknown as Review;
    expect(reviewRows(one, ['a']).find((r) => r.id === 'signed')?.value).toBe('Needs 1 signature, has 1: not you');
    expect(standsWords({ state: 'waiting', waits: false, review: { ...one, enough: true } } as unknown as GroupPayment)).toBe(
      'Needs 1 signature, has 1 · can be sent',
    );
  });

  it('is not said of a new one', () => {
    expect(signed([])).toBeUndefined();
  });
});

// What a member reads before signing is read here from the engine's own reading of a real proposal: the burn, the owner
// token and what is made are all outputs of it. The keys are made for this test.

const EVR = 100_000_000n;
const pubs = [0, 1, 2].map((i) => bytesToHex(secp256k1.getPublicKey(sha256(utf8ToBytes(`payment words test key ${i}`)), true)));
const trio = makeGroup(2, pubs, NET);
const elsewhere = pubkeyToP2pkhAddress(hexToBytes(pubs[0]), NET);
const QM = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
const TXID_TEXT = '0f'.repeat(32);

/** What a shared wallet that has made ABC holds: 700 EVR, the owner token and 10 of ABC, paid to it by one made-up
 *  transaction. */
function held() {
  const holdings: [bigint, string?][] = [[700n * EVR], [ASSET_SATS, 'ABC!'], [10n * ASSET_SATS, 'ABC']];
  const outputs: TxOut[] = holdings.map(([value, asset]) => ({
    valueSats: asset ? 0n : value,
    scriptPubKey: asset ? p2shAssetScript(trio.script, asset, value, NET) : p2shOutputScript(trio.script),
  }));
  const { rawHex, txid } = serializeSignedTx(unsignedTx([{ txid: '11'.repeat(32), vout: 0 }], outputs));
  const coins: P2shUtxo[] = holdings.map(([value, assetName], vout) => ({ txid, vout, valueSats: value, ...(assetName ? { assetName } : {}) }));
  return { coins, previous: new Map([[txid, rawHex]]) };
}

const common = { group: trio, satPerByte: 1100n, proposerPubkey: trio.pubkeys[0], createdAt: new Date('2026-01-02T03:04:05.000Z'), net: NET };

function asked(issue: Issue): Review {
  const { coins, previous } = held();
  return reviewProposal(trio, proposeIssue({ ...common, coins, issue }), previous, NET);
}

function paying(amount: bigint, asset?: string): Review {
  const { coins, previous } = held();
  return reviewProposal(trio, proposeSpend({ ...common, coins, to: elsewhere, asset, amount }), previous, NET);
}

const newOne = (name: string, over: Partial<Extract<Issue, { type: 'new' }>> = {}) =>
  asked({ type: 'new', name, amountSats: 1000n * ASSET_SATS, units: 2, reissuable: true, ...over });
const unique = () => newOne('ABC#tag-Ab', { amountSats: ASSET_SATS, units: 0, reissuable: false });
/** 500 more of ABC, which has 2 decimal places and 1,000 of them when it is asked. */
const change = (over: Partial<Extract<Issue, { type: 'reissue' }>> = {}) =>
  asked({ type: 'reissue', name: 'ABC', addSats: 500n * ASSET_SATS, units: 2, oldUnits: 2, supplySats: 1000n * ASSET_SATS, reissuable: true, ...over });
const lock = () => change({ addSats: 0n, reissuable: false });

const today = (over: Partial<AssetOnChain> = {}): GroupAsset => ({
  onChain: { units: 2, reissuable: true, supplySats: 1000n * ASSET_SATS, ...over },
  whyNot: null,
});
const NOT_SAID: GroupAsset = { onChain: null, whyNot: 'ABC could not be looked up. Check your connection and try again.' };

const lines = (rows: ReviewRow[]) => rows.map((r) => `${r.name}: ${r.value}`);
const line = (rows: ReviewRow[], name: string) => rows.find((r) => r.name === name)?.value;
/** The last lines of one that destroys `burn` EVR: the fee, and what of the 700 EVR stays. */
const cost = (review: Review, burn: bigint, arrives = true) => [
  `Destroyed for good: ${burn} EVR`,
  `Network fee: ${amountWords(review.feeSats)}`,
  ...(arrives ? ['Arrives in: The shared wallet'] : []),
  `Back to the shared wallet: ${amountWords((700n - burn) * EVR - review.feeSats)}`,
  'Must sign: 2 of 3 members',
];

describe('the lines of one that makes an asset', () => {
  it('a new one: what it is, what is destroyed, and only the EVR that comes back', () => {
    const review = newOne('NEWCOIN', { ipfs: ipfsBytes(QM)! });
    expect(review.feeSats).toBeLessThan(EVR / 10n);
    expect(lines(reviewRows(review))).toEqual([
      'Makes: NEWCOIN',
      'How many: 1,000',
      'Decimal places: 2',
      'Can be changed later: Yes: more can be made',
      'Owner token: NEWCOIN! comes with it. Keep it: whoever holds it can change NEWCOIN and make assets under it.',
      `IPFS: ${QM}`,
      ...cost(review, 500n),
    ]);
    expect(reviewRows(review).find((r) => r.name === 'IPFS')?.code).toBe(true);
    // Of a new one the chain only says whether the name is free.
    expect(reviewRows(review, undefined, { onChain: null, whyNot: null })).toEqual(reviewRows(review));
    expect(lines(reviewRows(review, [trio.pubkeys[0]], null)).at(-1)).toBe('Signed: Needs 2 signatures, has 0');
  });

  it('one under another: the token that is spent and comes back is not named', () => {
    const review = newOne('ABC/SUB', { units: 0, reissuable: false });
    expect(lines(reviewRows(review))).toEqual([
      'Makes: ABC/SUB',
      'How many: 1,000',
      'Decimal places: None: whole ones only',
      'Can be changed later: No: fixed for good',
      'Owner token: ABC/SUB! comes with it. Keep it: whoever holds it can make assets under ABC/SUB.',
      ...cost(review, 100n),
    ]);
  });

  it('names the owner token whole, however long the name', () => {
    const long = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ.123';
    expect(line(reviewRows(newOne(long)), 'Owner token')).toBe(
      `${long}! comes with it. Keep it: whoever holds it can change ${long} and make assets under it.`,
    );
  });

  it('a unique one is exactly one, and no owner token comes with it', () => {
    const review = unique();
    expect(lines(reviewRows(review))).toEqual(['Makes: ABC#tag-Ab', 'How many: Exactly one, for good', ...cost(review, 5n)]);
  });
});

describe('the lines of one that changes an asset', () => {
  it('more of it: what there is today and what there is after', () => {
    const review = change();
    expect(lines(reviewRows(review, undefined, today()))).toEqual([
      'Changes: ABC',
      'There are now: 1,000',
      'How many more: 500',
      'After this: 1,500',
      'Decimal places: 2',
      'Can be changed later: Yes',
      ...cost(review, 100n),
    ]);
  });

  it('counts from what the chain says now, not from what it said before', () => {
    const review = change();
    expect(line(reviewRows(review, undefined, today()), 'After this')).toBe('1,500');
    const later = reviewRows(review, undefined, today({ supplySats: 2000n * ASSET_SATS }));
    expect(line(later, 'There are now')).toBe('2,000');
    expect(line(later, 'After this')).toBe('2,500');
  });

  it('one locked: nothing arrives, and it says it was open to change', () => {
    const review = lock();
    expect(lines(reviewRows(review, undefined, today()))).toEqual([
      'Changes: ABC',
      'There are now: 1,000',
      'How many more: None',
      'After this: 1,000',
      'Decimal places: 2',
      'Can be changed later: No (was yes)',
      ...cost(review, 100n, false),
    ]);
  });

  it('new decimal places and a new text', () => {
    const review = change({ units: 4, ipfs: ipfsBytes(TXID_TEXT)! });
    const rows = reviewRows(review, undefined, today());
    expect(line(rows, 'Decimal places')).toBe('4 (was 2)');
    expect(line(rows, 'New IPFS')).toBe(TXID_TEXT);
    expect(line(reviewRows(review, undefined, today({ units: 0 })), 'Decimal places')).toBe('4 (was none)');
    // Left as they are: how many that is only the chain says.
    expect(line(reviewRows(change(), undefined, today({ units: 0 })), 'Decimal places')).toBe('None');
    expect(line(reviewRows(change({ ipfs: ipfsBytes(QM)! }), undefined, today()), 'New IPFS')).toBe(QM);
  });

  it.each<[string, GroupAsset | null | undefined]>([
    ['said nothing', NOT_SAID],
    ['was not asked, of one that is sent', null],
    ['was not given', undefined],
    // A change not in a block yet: the count is then what will be, or counts the change twice.
    ['has a change that is not in a block', today({ pending: true, supplySats: 1500n * ASSET_SATS, units: 6 })],
  ])('where the chain %s: the lines of the bytes alone, and no 0 for what is not known', (_, asset) => {
    const review = change();
    expect(lines(reviewRows(review, undefined, asset))).toEqual([
      'Changes: ABC',
      'How many more: 500',
      'Decimal places: As they are',
      'Can be changed later: Yes',
      ...cost(review, 100n),
    ]);
    expect(line(reviewRows(change({ units: 4 }), undefined, asset), 'Decimal places')).toBe('4');
  });
});

describe('the words of the tick', () => {
  const words = (review: Review, final = SIGN_FINAL) => tickWords(review, final);
  const SIGN = 'Once you sign, your signature cannot be taken back.';
  const SEND = 'What is sent cannot be taken back.';

  it('say what is destroyed and that it cannot be undone', () => {
    expect(words(newOne('NEWCOIN'))).toEqual({
      agree: `I understand that 500 EVR is destroyed for good and cannot be returned. ${SIGN}`,
      notice: `Making this asset destroys 500 EVR for good. It cannot be undone. ${SIGN}`,
    });
    expect(words(unique(), SEND_FINAL)).toEqual({
      agree: `I understand that 5 EVR is destroyed for good and cannot be returned. ${SEND}`,
      notice: `Making this asset destroys 5 EVR for good. It cannot be undone. ${SEND}`,
    });
    expect(words(change())).toEqual({
      agree: `I understand that 100 EVR is destroyed for good and cannot be returned. ${SIGN}`,
      notice: `This change destroys 100 EVR for good. It cannot be undone. ${SIGN}`,
    });
  });

  it.each([
    [SIGN_FINAL, SIGN],
    [SEND_FINAL, SEND],
  ])('of one that locks say that nobody can ever make more or change it (%s)', (final, said) => {
    expect(words(lock(), final)).toEqual({
      agree: `I understand that 100 EVR is destroyed for good and cannot be returned. After this nobody can ever make more of ABC, or change it. ${said}`,
      notice: `This change destroys 100 EVR for good. It cannot be undone. After this nobody can ever make more of ABC, or change it. ${said}`,
    });
  });

  it('say nothing that is only true of a payment', () => {
    for (const review of [newOne('NEWCOIN'), unique(), change(), lock()]) {
      for (const final of [SIGN_FINAL, SEND_FINAL]) expect(JSON.stringify(words(review, final))).not.toMatch(/paid|to whom|payment/i);
    }
  });
});

describe('the title, and where it stands', () => {
  it('names what is made or changed', () => {
    expect(titleWords(newOne('NEWCOIN'))).toBe('Makes NEWCOIN');
    expect(titleWords(unique())).toBe('Makes ABC#tag-Ab');
    expect(titleWords(change())).toBe('Changes ABC');
    expect(titleWords(paying(EVR))).toBeNull();
  });

  const stands = (enough: boolean, waits: boolean, asset: GroupAsset | null) =>
    standsWords({ state: 'waiting', waits, asset, review: { signers: ['a'], enough, group: trio } } as unknown as GroupPayment);

  it.each([
    [true, false],
    [false, true],
    [false, false],
  ])('one that cannot be done now says so (enough %s, waits %s)', (enough, waits) => {
    expect(stands(enough, waits, NOT_SAID)).toBe('Needs 2 signatures, has 1 · cannot be done now');
  });

  it('one that can is said as a payment is', () => {
    expect(stands(true, false, today())).toBe('Needs 2 signatures, has 1 · can be sent');
    expect(stands(false, true, today())).toBe('Needs 2 signatures, has 1 · waits for you');
    expect(stands(false, false, null)).toBe('Needs 2 signatures, has 1');
  });
});

describe('an ordinary payment, to the letter', () => {
  it('its lines', () => {
    const evr = paying(EVR);
    expect(lines(reviewRows(evr, [trio.pubkeys[0]]))).toEqual([
      'Pays: 1 EVR',
      `To: ${elsewhere}`,
      `Back to the shared wallet: ${amountWords(699n * EVR - evr.feeSats)}`,
      `Network fee: ${amountWords(evr.feeSats)}`,
      'Must sign: 2 of 3 members',
      'Signed: Needs 2 signatures, has 0',
    ]);
    const abc = paying(4n * ASSET_SATS, 'ABC');
    expect(lines(reviewRows(abc, undefined, null))).toEqual([
      'Pays: 4 ABC',
      `To: ${elsewhere}`,
      `Back to the shared wallet: ${amountWords(700n * EVR - abc.feeSats)}`,
      'Back to the shared wallet: 6 ABC',
      `Network fee: ${amountWords(abc.feeSats)}`,
      'Must sign: 2 of 3 members',
    ]);
  });

  it('its tick', () => {
    const one = paying(EVR);
    expect(tickWords(one, SIGN_FINAL)).toEqual({
      agree: 'I have checked what is paid and to whom. Once you sign, your signature cannot be taken back.',
      notice: 'Once you sign, your signature cannot be taken back.',
    });
    const two = { ...one, outputs: [...one.outputs, ...one.outputs] };
    expect(tickWords(two, SEND_FINAL)).toEqual({
      agree: 'This makes 2 payments. I have checked each one and its amount. What is sent cannot be taken back.',
      notice: 'This makes 2 payments. What is sent cannot be taken back.',
    });
  });
});
