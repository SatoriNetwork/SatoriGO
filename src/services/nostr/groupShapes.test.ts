// The shape of a shared wallet's record and of a payment's (groupShapes.ts): what is read, and what never is.

import { describe, expect, it } from 'vitest';
import { readGroup, readProposal, type ProposalToPublish } from './groupShapes';
import type { GroupRecord } from '../chain/multisig';

const ME = '02' + 'ab'.repeat(32);
const OTHER = '03' + 'cd'.repeat(32);
const THIRD = '02' + 'ef'.repeat(32);
const ADDRESS = 'eHNUGzw8ZG9PGC8gKtnneyMaQXQTtAUm98';
const ID = '5c'.repeat(32);
/** `count` different public keys. */
const keys = (count: number) => Array.from({ length: count }, (_, i) => '02' + (i + 1).toString(16).padStart(2, '0').repeat(32));

const GROUP: GroupRecord = {
  blockchain: 'evrmore_mainnet',
  p2shAddress: ADDRESS,
  threshold: 2,
  participantPubkeys: [ME, OTHER, THIRD],
  proposerPubkey: ME,
  createdAt: '2026-12-22T10:11:12.345Z',
};

const PROPOSAL: ProposalToPublish = {
  id: ID,
  blockchain: 'evrmore_mainnet',
  p2shAddress: ADDRESS,
  partialTxHex: '02000000aabb',
  proposerPubkey: ME,
  description: 'rent',
  signatures: [{ [ME]: '3044aa01' }, { [ME]: '3044bb01' }],
  threshold: 2,
  createdAt: '2026-12-22T10:11:12.345Z',
  participantPubkeys: [ME, OTHER, THIRD],
};
const STORED = { ...PROPOSAL, rejectorPubkeys: [] as string[] };

const upper = (hex: string) => hex.toUpperCase();
const without = (record: object, field: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== field));

/** Each is what one field must never be, in a group and in a proposal alike. */
const BROKEN_SHARED: [string, unknown][] = [
  ['blockchain', undefined],
  ['blockchain', 7],
  ['blockchain', 'x'.repeat(33)],
  ['blockchain', 'evrmore mainnet'],
  ['p2shAddress', undefined],
  ['p2shAddress', '../../channel/commitment/x'],
  ['threshold', undefined],
  ['threshold', 0],
  ['threshold', 1.5],
  ['threshold', '2'],
  ['threshold', 17],
  ['threshold', Number.NaN],
  ['proposerPubkey', undefined],
  ['proposerPubkey', '04' + 'ab'.repeat(32)],
  ['createdAt', undefined],
  ['createdAt', 'yesterday'],
  ['createdAt', 1_800_000_000],
  ['createdAt', `2026-12-22T10:11:12.${'1'.repeat(100)}`],
];
const BROKEN_GROUP: [string, unknown][] = [
  ...BROKEN_SHARED,
  ['threshold', 4], // more than its three members
  ['participantPubkeys', undefined],
  ['participantPubkeys', ME],
  ['participantPubkeys', []],
  ['participantPubkeys', [ME, 5]],
  ['participantPubkeys', [ME, 'abc']],
  ['participantPubkeys', keys(17)],
];
const BROKEN_PROPOSAL: [string, unknown][] = [
  ...BROKEN_SHARED,
  ['id', undefined],
  ['id', '5c'.repeat(31)],
  ['id', 'zz'.repeat(32)],
  ['partialTxHex', undefined],
  ['partialTxHex', ''],
  ['partialTxHex', 'abc'],
  ['partialTxHex', 'ab'.repeat(100_001)],
  ['description', 7],
  ['description', 'a'.repeat(2001)],
  ['signatures', undefined],
  ['signatures', {}],
  ['signatures', []],
  ['signatures', Array(701).fill({})],
  ['signatures', [null]],
  ['signatures', [[]]],
  ['signatures', [['3044aa01']]],
  ['signatures', [{ [ME]: 5 }]],
  ['signatures', [{ [ME]: 'xyz' }]],
  ['signatures', [{ [ME]: '304' }]],
  ['signatures', [{ [ME]: 'ab'.repeat(76) }]],
  ['signatures', [{ nobody: '3044aa01' }]],
  ['signatures', [{ [upper(OTHER)]: '3044aa01' }]], // a key over a signature is in lowercase
  ['signatures', [Object.fromEntries(keys(17).map((key) => [key, '3044aa01']))]],
  ['participantPubkeys', ME],
  ['participantPubkeys', [ME, null]],
  ['participantPubkeys', keys(17)],
  ['rejectorPubkeys', 'all'],
  ['rejectorPubkeys', [7]],
  ['rejectorPubkeys', keys(17)],
];

describe("a shared wallet's record", () => {
  it('is read as its fields and nothing else, hex in lowercase, the keys in their order', () => {
    const given = { ...GROUP, participantPubkeys: [upper(THIRD), ME, OTHER], proposerPubkey: upper(ME), label: 'mine' };
    expect(readGroup(given)).toEqual({ ...GROUP, participantPubkeys: [THIRD, ME, OTHER] });
  });

  it('is not read with a field that is not what it must be', () => {
    for (const bad of [null, 'text', []]) expect(readGroup(bad), String(bad)).toBeNull();
    for (const [field, value] of BROKEN_GROUP) {
      expect.soft(readGroup({ ...GROUP, [field]: value }), `${field} ${String(value)}`).toBeNull();
    }
  });

  it('may have sixteen keys, which Magic can make', () => {
    const sixteen = { ...GROUP, threshold: 16, participantPubkeys: keys(16) };
    expect(readGroup(sixteen)).toEqual(sixteen);
  });

  it('may give its time as Magic writes it, without a zone', () => {
    const magic = { ...GROUP, createdAt: '2026-12-22T10:11:12.345678' };
    expect(readGroup(magic)).toEqual(magic);
  });
});

describe("a payment's record", () => {
  it('is read as its fields and nothing else, hex in lowercase', () => {
    const given = {
      ...STORED,
      id: upper(ID),
      partialTxHex: upper(STORED.partialTxHex),
      proposerPubkey: upper(ME),
      signatures: [{ [ME]: upper('3044aa01') }, { [ME]: upper('3044bb01') }],
      participantPubkeys: STORED.participantPubkeys.map(upper),
      rejectorPubkeys: [upper(OTHER)],
      dismissed: 'yes',
    };
    expect(readProposal(given)).toEqual({ ...STORED, rejectorPubkeys: [OTHER] });
  });

  it('is not read with a field that is not what it must be', () => {
    for (const bad of [null, 'text', []]) expect(readProposal(bad), String(bad)).toBeNull();
    for (const [field, value] of BROKEN_PROPOSAL) {
      expect.soft(readProposal({ ...STORED, [field]: value }), `${field} ${String(value).slice(0, 40)}`).toBeNull();
    }
  });

  it('may be of the largest sizes', () => {
    const big = {
      ...STORED,
      threshold: 16,
      description: 'a'.repeat(2000),
      partialTxHex: 'ab'.repeat(100_000),
      signatures: [Object.fromEntries(keys(16).map((key) => [key, 'ab'.repeat(75)])), ...Array(699).fill({})],
      participantPubkeys: keys(16),
      rejectorPubkeys: keys(16),
    };
    expect(readProposal(big)).toEqual(big);
  });

  it('has the fields an older record leaves out read as empty', () => {
    const old = ['description', 'participantPubkeys', 'rejectorPubkeys'].reduce<object>(without, STORED);
    expect(readProposal(old)).toEqual({ ...STORED, description: null, participantPubkeys: [] });
  });
});
