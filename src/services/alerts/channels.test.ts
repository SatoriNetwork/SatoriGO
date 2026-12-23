// Which payment channels of the kept list the check looks at: the payers it asks the relays about.
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { describe, expect, it } from 'vitest';
import type { Row } from '../../store/channels';
import { fakeKeys } from '../../test/fakeGroups';
import { channelScript } from '../chain/channel';
import { watchChannel } from './channels';

const [ME, ALICE, BOB, SPARE] = ['me', 'alice', 'bob', 'spare'].map((n) => fakeKeys(`alerts channel ${n}`)[0].hex);

const row = (payer: string, paid: string, more: Partial<Row> = {}, timeout = 100): Row => ({
  script: bytesToHex(channelScript({ senderPubkey: hexToBytes(payer), receiverPubkey: hexToBytes(paid), timeout })),
  from: 'relay',
  hidden: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  commitments: [],
  coins: [],
  ...more,
});
const read = (rows: Row[], own: string[] = []) => watchChannel(rows, ME, own);

describe('watchChannel: the payment channels the check looks at', () => {
  it('rule 1: takes the payer of each channel that pays this wallet, each once', () => {
    expect(read([row(ALICE, ME), row(BOB, ME), row(ALICE, ME, {}, 200)])).toEqual({ myKey: ME, payers: [ALICE, BOB].sort() });
    // However the key it is kept under is written.
    expect(watchChannel([row(ALICE, ME)], ME.toUpperCase(), [])?.payers).toEqual([ALICE]);
  });

  it('rule 1: a channel this wallet pays from tells nothing', () => {
    expect(read([row(ME, ALICE)])).toBeNull();
  });

  it('rule 1: a hidden channel does not count', () => {
    expect(read([row(ALICE, ME, { hidden: true })])).toBeNull();
    expect(read([row(ALICE, ME, { hidden: true }), row(BOB, ME)])?.payers).toEqual([BOB]);
  });

  it("rule 1: no key of any of the person's own wallets is a payer to be told of", () => {
    expect(read([row(SPARE, ME), row(ALICE, ME)], [SPARE])?.payers).toEqual([ALICE]);
    expect(read([row(SPARE, ME)], [SPARE])).toBeNull();
  });

  it('a row that is no channel is passed over', () => {
    const junk = [{ script: 'zz' }, { script: '00' }, { ...row(ALICE, ME), script: 'ab'.repeat(80) }] as Row[];
    expect(read(junk)).toBeNull();
    expect(read([...junk, row(BOB, ME)])?.payers).toEqual([BOB]);
  });
});
