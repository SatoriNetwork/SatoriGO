import { beforeEach, describe, expect, it } from 'vitest';
import { parseMagicRecords, readMagicRecords } from './magicRecords';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from './storage';

// Records in the order and the shapes Magic's toJson writes them (channel.dart, multisig.dart,
// multisig_transaction.dart, p2sh_utxo.dart). Every key, address and id here is made up.
const KEY_A = `02${'a1'.repeat(32)}`;
const KEY_B = `03${'b2'.repeat(32)}`;
const TXID = 'cd'.repeat(32);
const WHEN = '2026-03-04T05:06:07.123456';

type Json = Record<string, unknown>;

const coin = (more: Json = {}): Json => ({ txid: TXID, vout: 1, valueSats: 150000000, confirmedHeight: 900001, symbol: null, ...more });

const channel = (more: Json = {}): Json => ({
  blockchain: 'evrmore_mainnet',
  myRole: 'sender',
  senderPubkey: KEY_A,
  receiverPubkey: KEY_B,
  senderAddress: 'Esender',
  receiverAddress: 'Ereceiver',
  timeoutBlocks: null,
  timeoutMinutes: 1440,
  utxos: [coin(), coin({ vout: 2, valueSats: 5, confirmedHeight: null, symbol: 'SATORI' })],
  fundingTxid: TXID,
  fundingVout: 1,
  fundingValueSats: 150000000,
  fundingConfirmedHeight: 900001,
  latestCommitmentHex: '0200ff',
  latestSenderSigsHex: ['3045aa83', '3044bb83'],
  offeredAmounts: { EVR: 100, SATORI: 2 },
  remainderSats: 149999000,
  createdAt: WHEN,
  hidden: false,
  ...more,
});

const multisig = (more: Json = {}): Json => ({
  blockchain: 'evrmore_mainnet',
  participantPubkeys: [KEY_A, KEY_B],
  threshold: 2,
  label: 'Family 家族 Zoë 🚀 "savings" \\ 1',
  utxos: [coin()],
  createdAt: WHEN,
  hidden: true,
  ...more,
});

const transaction = (more: Json = {}): Json => ({
  id: 'ab'.repeat(32),
  p2shAddress: 'eShared',
  blockchain: 'evrmore_mainnet',
  partialTxHex: '020001',
  proposerPubkey: KEY_A,
  description: 'rent',
  signatures: [{ [KEY_A]: '3045aa01' }, { [KEY_A]: '3045cc01', [KEY_B]: '3044dd01' }],
  threshold: 2,
  createdAt: WHEN,
  rejectorPubkeys: [KEY_B],
  dismissed: true,
  terminalAt: '2026-03-05T00:00:00.000',
  broadcastTxid: TXID,
  ...more,
});

const CHANNELS = 'channels:evrmore_mainnet';
const MULTISIGS = 'multisigs:evrmore_mainnet';
const TRANSACTIONS = 'multisigTransactions:evrmore_mainnet';

/** One list as Magic stores it: name to record. */
const list = (records: Json) => JSON.stringify(records);
const parse = (values: Record<string, string>, unreadable: string[] = []) => parseMagicRecords({ values, unreadable });
const oneChannel = (more: Json) => parse({ [CHANNELS]: list({ eChan: channel(more) }) });

describe("Magic's records", () => {
  it('reads a channel with every field a person could need', () => {
    expect(parse({ [CHANNELS]: list({ eChan: channel() }) })).toEqual({
      channels: [
        {
          chainId: 'evrmore-mainnet',
          address: 'eChan',
          myRole: 'sender',
          senderPubkey: KEY_A,
          receiverPubkey: KEY_B,
          senderAddress: 'Esender',
          receiverAddress: 'Ereceiver',
          timeoutBlocks: null,
          timeoutMinutes: 1440,
          utxos: [
            { txid: TXID, vout: 1, valueSats: 150000000n, confirmedHeight: 900001, symbol: null },
            { txid: TXID, vout: 2, valueSats: 5n, confirmedHeight: null, symbol: 'SATORI' },
          ],
          latestCommitmentHex: '0200ff',
          latestSenderSigsHex: ['3045aa83', '3044bb83'],
          offeredAmounts: { EVR: 100n, SATORI: 2n },
          remainderSats: 149999000n,
          createdAt: WHEN,
          hidden: false,
        },
      ],
      multisigs: [],
      transactions: [],
      unread: [],
    });
  });

  it('reads a multisig, its label in any alphabet', () => {
    expect(parse({ [MULTISIGS]: list({ eShared: multisig() }) }).multisigs).toEqual([
      {
        chainId: 'evrmore-mainnet',
        address: 'eShared',
        participantPubkeys: [KEY_A, KEY_B],
        threshold: 2,
        label: 'Family 家族 Zoë 🚀 "savings" \\ 1',
        utxos: [{ txid: TXID, vout: 1, valueSats: 150000000n, confirmedHeight: 900001, symbol: null }],
        createdAt: WHEN,
        hidden: true,
      },
    ]);
  });

  it('reads a waiting transaction with the signatures of each input', () => {
    const fields = transaction();
    delete fields.blockchain;
    expect(parse({ [TRANSACTIONS]: list({ ['ab'.repeat(32)]: transaction() }) }).transactions).toEqual([
      { chainId: 'evrmore-mainnet', ...fields },
    ]);
  });

  it('puts each list on its chain', () => {
    const records = parse({
      'channels:evrmore_testnet': list({ t: channel({ blockchain: 'evrmore_testnet' }) }),
      'channels:ravencoin_mainnet': list({ r: channel({ blockchain: 'ravencoin_mainnet' }) }),
      'multisigs:ravencoin_mainnet': list({ m: multisig({ blockchain: 'ravencoin_mainnet' }) }),
    });
    expect(records.channels.map((c) => [c.address, c.chainId])).toEqual([
      ['t', 'evrmore-testnet'],
      ['r', 'ravencoin-mainnet'],
    ]);
    expect(records.multisigs[0].chainId).toBe('ravencoin-mainnet');
    expect(records.unread).toEqual([]);
  });

  it('keeps an amount over 2^53 to the last sat', () => {
    // As Dart writes a 64-bit int: in full. JSON.stringify cannot, so the digits are put in by hand.
    const text = list({ eChan: channel({ utxos: [coin({ valueSats: '#v' })], offeredAmounts: { BIG: '#o' }, remainderSats: '#r' }) })
      .replace('"#v"', '2100000000000000001')
      .replace('"#o"', '9223372036854775807')
      .replace('"#r"', '9007199254740993');
    const [read] = parse({ [CHANNELS]: text }).channels;
    expect(read.utxos[0].valueSats).toBe(2100000000000000001n);
    expect(read.offeredAmounts).toEqual({ BIG: 9223372036854775807n });
    expect(read.remainderSats).toBe(9007199254740993n);
  });

  it('leaves digits inside text as they are', () => {
    const label = '12345678901234567890 and "98765432109876543210" \\"11111111111111111111';
    const text = list({ '22222222222222222222': multisig({ label }) });
    const [read] = parse({ [MULTISIGS]: text }).multisigs;
    expect(read.label).toBe(label);
    expect(read.address).toBe('22222222222222222222');
  });

  it.each(['\u0000int:not a number', '\u0000int:12', '\u0000int:12345678901234567890', '\u0000int'])(
    'reads text that looks like a mark of its own exactly as written: %j',
    (text) => {
      const records = parse({
        [TRANSACTIONS]: list({ a: transaction({ description: text }), b: transaction() }),
        [MULTISIGS]: list({ c: multisig({ label: text }), d: multisig() }),
      });
      expect(records.unread).toEqual([]);
      expect(records.transactions.map((t) => t.description)).toEqual([text, 'rent']);
      expect(records.multisigs.map((m) => m.label)).toEqual([text, 'Family 家族 Zoë 🚀 "savings" \\ 1']);
    },
  );

  // A signature map's keys come from other people, so an object can be made to look like the mark.
  it.each(['3045ab01', '12'])('leaves a map that looks like the mark a map: %s', (sig) => {
    const forged = { '\u0000int': sig };
    const records = parse({ [TRANSACTIONS]: list({ a: transaction({ signatures: [forged] }), b: transaction() }) });
    expect(records.unread).toEqual([]);
    expect(records.transactions.map((x) => x.signatures[0])).toEqual([forged, { [KEY_A]: '3045aa01' }]);
  });

  it('takes a remainder below zero, which Magic can write when its fee did not settle', () => {
    expect(oneChannel({ remainderSats: -500 }).channels[0].remainderSats).toBe(-500n);
  });

  it('reads an older channel: its one coin and its one amount in fields of their own', () => {
    const old = channel({ payAmountSats: 700, payAssetSymbol: 'SATORI' });
    for (const newer of ['utxos', 'offeredAmounts', 'hidden']) delete old[newer];
    const [read] = parse({ [CHANNELS]: list({ eChan: old }) }).channels;
    expect(read.utxos).toEqual([{ txid: TXID, vout: 1, valueSats: 150000000n, confirmedHeight: 900001, symbol: null }]);
    expect(read.offeredAmounts).toEqual({ SATORI: 700n });
    expect(read.hidden).toBe(false);
  });

  it("names the chain's own coin EVR when an old amount names no asset, and none for no amount", () => {
    expect(oneChannel({ offeredAmounts: null, payAmountSats: 700 }).channels[0].offeredAmounts).toEqual({ EVR: 700n });
    expect(oneChannel({ offeredAmounts: null, payAmountSats: 0 }).channels[0].offeredAmounts).toEqual({});
    expect(oneChannel({ offeredAmounts: null }).channels[0].offeredAmounts).toEqual({});
  });

  it('takes the coin of its own fields when the list is empty, and not beside a list', () => {
    expect(oneChannel({ utxos: [] }).channels[0].utxos).toHaveLength(1);
    expect(oneChannel({ utxos: [], fundingTxid: null }).channels[0].utxos).toEqual([]);
    expect(oneChannel({ utxos: [], fundingVout: null }).channels[0].utxos).toEqual([]);
    expect(oneChannel({ utxos: [], fundingValueSats: null }).channels[0].utxos).toEqual([]);
    expect(oneChannel({ fundingTxid: 'ee'.repeat(32) }).channels[0].utxos.map((u) => u.txid)).toEqual([TXID, TXID]);
  });

  const OPTIONAL = {
    [CHANNELS]: [channel, ['timeoutBlocks', 'timeoutMinutes', 'utxos', 'latestCommitmentHex', 'latestSenderSigsHex', 'offeredAmounts', 'remainderSats', 'hidden']],
    [MULTISIGS]: [multisig, ['label', 'utxos', 'hidden']],
    [TRANSACTIONS]: [transaction, ['description', 'rejectorPubkeys', 'dismissed', 'terminalAt', 'broadcastTxid']],
  } as const;

  it.each(Object.entries(OPTIONAL))('%s: a field that may be empty, null or left out, keeps the record', (name, [make, fields]) => {
    for (const field of fields) {
      const without = make();
      delete without[field];
      for (const record of [make({ [field]: null }), without]) {
        const records = parse({ [name]: list({ x: record }) });
        expect(records.unread, field).toEqual([]);
        expect([...records.channels, ...records.multisigs, ...records.transactions], field).toHaveLength(1);
      }
    }
  });

  it('gives an empty field as Magic reads it', () => {
    const bare = parse({
      [CHANNELS]: list({ c: channel({ latestCommitmentHex: null, latestSenderSigsHex: null, remainderSats: null, hidden: null }) }),
      [MULTISIGS]: list({ m: multisig({ label: null, utxos: null }) }),
      [TRANSACTIONS]: list({ t: transaction({ description: null, rejectorPubkeys: null, dismissed: null, terminalAt: null, broadcastTxid: null }) }),
    });
    expect(bare.channels[0]).toMatchObject({ latestCommitmentHex: null, latestSenderSigsHex: null, remainderSats: null, hidden: false });
    expect(bare.multisigs[0]).toMatchObject({ label: null, utxos: [] });
    expect(bare.transactions[0]).toMatchObject({ description: null, rejectorPubkeys: [], dismissed: false, terminalAt: null, broadcastTxid: null });
  });

  const REQUIRED = {
    [CHANNELS]: [channel, ['blockchain', 'myRole', 'senderPubkey', 'receiverPubkey', 'senderAddress', 'receiverAddress', 'createdAt']],
    [MULTISIGS]: [multisig, ['blockchain', 'participantPubkeys', 'threshold', 'createdAt']],
    [TRANSACTIONS]: [transaction, ['blockchain', 'id', 'p2shAddress', 'partialTxHex', 'proposerPubkey', 'signatures', 'threshold', 'createdAt']],
  } as const;

  it.each(Object.entries(REQUIRED))('%s: without a field it must have, that one record is named and the others stay', (name, [make, fields]) => {
    for (const field of fields) {
      const without = make();
      delete without[field];
      for (const record of [make({ [field]: null }), without]) {
        const records = parse({ [name]: list({ good: make(), bad: record, more: make() }) });
        expect(records.unread, field).toEqual([expect.objectContaining({ name: 'bad', why: 'field', field })]);
        expect([...records.channels, ...records.multisigs, ...records.transactions], field).toHaveLength(2);
      }
    }
  });

  it.each([
    [CHANNELS, channel, 'blockchain', 'ravencoin_mainnet'],
    [CHANNELS, channel, 'myRole', 'both'],
    [CHANNELS, channel, 'senderPubkey', 7],
    [CHANNELS, channel, 'timeoutBlocks', '90'],
    [CHANNELS, channel, 'timeoutMinutes', 1.5],
    [CHANNELS, channel, 'timeoutMinutes', -1],
    [CHANNELS, channel, 'utxos', {}],
    [CHANNELS, channel, 'utxos', [null], 'utxos'],
    [CHANNELS, channel, 'utxos', [coin({ txid: null })], 'txid'],
    [CHANNELS, channel, 'utxos', [coin({ vout: -1 })], 'vout'],
    // Magic writes every amount as a number: text is not one.
    [CHANNELS, channel, 'utxos', [coin({ valueSats: '100' })], 'valueSats'],
    [CHANNELS, channel, 'utxos', [coin({ valueSats: 1.5 })], 'valueSats'],
    [CHANNELS, channel, 'utxos', [coin({ valueSats: -1 })], 'valueSats'],
    [CHANNELS, channel, 'utxos', [coin({ valueSats: 1e300 })], 'valueSats'],
    [CHANNELS, channel, 'utxos', [coin({ confirmedHeight: '9' })], 'confirmedHeight'],
    [CHANNELS, channel, 'utxos', [coin({ symbol: 1 })], 'symbol'],
    [CHANNELS, channel, 'latestCommitmentHex', 5],
    [CHANNELS, channel, 'latestSenderSigsHex', 'aa'],
    [CHANNELS, channel, 'latestSenderSigsHex', ['aa', null]],
    [CHANNELS, channel, 'offeredAmounts', ['EVR']],
    [CHANNELS, channel, 'offeredAmounts', { EVR: '1' }],
    [CHANNELS, channel, 'offeredAmounts', { EVR: -1 }],
    [CHANNELS, channel, 'remainderSats', '1'],
    [CHANNELS, channel, 'hidden', 'no'],
    [MULTISIGS, multisig, 'participantPubkeys', KEY_A],
    [MULTISIGS, multisig, 'participantPubkeys', [KEY_A, 2]],
    [MULTISIGS, multisig, 'threshold', '2'],
    [MULTISIGS, multisig, 'label', 2],
    [TRANSACTIONS, transaction, 'signatures', {}],
    [TRANSACTIONS, transaction, 'signatures', [null]],
    [TRANSACTIONS, transaction, 'signatures', [{ [KEY_A]: 1 }]],
    [TRANSACTIONS, transaction, 'rejectorPubkeys', [1]],
    [TRANSACTIONS, transaction, 'dismissed', 'yes'],
    [TRANSACTIONS, transaction, 'broadcastTxid', 1],
  ] as const)('%s: a %s of the wrong shape drops only that record', (name, make, field, value, said?: string) => {
    const records = parse({ [name]: list({ bad: make({ [field]: value }), good: make() }) });
    expect(records.unread).toEqual([expect.objectContaining({ name: 'bad', why: 'field', field: said ?? field })]);
    expect([...records.channels, ...records.multisigs, ...records.transactions]).toHaveLength(1);
  });

  it('says which list and which chain an unread record was in', () => {
    const records = parse({
      [CHANNELS]: list({ eChan: channel({ myRole: null }) }),
      [MULTISIGS]: list({ eShared: multisig({ threshold: null }) }),
      [TRANSACTIONS]: list({ tx: transaction({ id: null }) }),
    });
    expect(records.unread).toEqual([
      { kind: 'channel', chain: 'evrmore_mainnet', chainId: 'evrmore-mainnet', name: 'eChan', why: 'field', field: 'myRole' },
      { kind: 'multisig', chain: 'evrmore_mainnet', chainId: 'evrmore-mainnet', name: 'eShared', why: 'field', field: 'threshold' },
      { kind: 'transaction', chain: 'evrmore_mainnet', chainId: 'evrmore-mainnet', name: 'tx', why: 'field', field: 'id' },
    ]);
  });

  it('names a copy the phone could not open, and reads the rest', () => {
    const records = parse({ [MULTISIGS]: list({ eShared: multisig() }) }, [CHANNELS, 'multisigTransactions:ravencoin_mainnet']);
    expect(records.multisigs).toHaveLength(1);
    expect(records.unread).toEqual([
      { kind: 'channel', chain: 'evrmore_mainnet', chainId: 'evrmore-mainnet', name: null, why: 'locked' },
      { kind: 'transaction', chain: 'ravencoin_mainnet', chainId: 'ravencoin-mainnet', name: null, why: 'locked' },
    ]);
  });

  it.each(['{"eChan":', 'null', '[]', '"text"', '5'])('names a list whose text is %s as damaged, and reads the rest', (text) => {
    const records = parse({ [CHANNELS]: text, [MULTISIGS]: list({ eShared: multisig() }) });
    expect(records.multisigs).toHaveLength(1);
    expect(records.unread).toEqual([{ kind: 'channel', chain: 'evrmore_mainnet', chainId: 'evrmore-mainnet', name: null, why: 'damaged' }]);
  });

  it('names a record that is no record', () => {
    const records = parse({ [CHANNELS]: list({ a: null, b: 'x', c: channel() }) });
    expect(records.channels).toHaveLength(1);
    expect(records.unread.map((u) => [u.name, u.why])).toEqual([
      ['a', 'damaged'],
      ['b', 'damaged'],
    ]);
  });

  it('names what is on a chain this wallet does not have', () => {
    const records = parse({ 'channels:ravencoin_testnet': list({ x: channel({ blockchain: 'ravencoin_testnet' }) }) });
    expect(records.channels).toEqual([]);
    expect(records.unread).toEqual([{ kind: 'channel', chain: 'ravencoin_testnet', chainId: null, name: 'x', why: 'chain' }]);
  });

  it('finds nothing in an empty list or an empty store', () => {
    const none = { channels: [], multisigs: [], transactions: [], unread: [] };
    expect(parse({})).toEqual(none);
    expect(parse({ [CHANNELS]: '', [MULTISIGS]: '{}' })).toEqual(none);
  });

  it('reads 500 records, naming the ones that are broken', () => {
    const many = Object.fromEntries(
      Array.from({ length: 500 }, (_, i) => [`eChan${i}`, channel(i % 100 === 7 ? { createdAt: 0 } : { remainderSats: i })]),
    );
    const records = parse({ [CHANNELS]: list(many) });
    expect(records.channels).toHaveLength(495);
    expect(records.channels.at(-1)).toMatchObject({ address: 'eChan499', remainderSats: 499n });
    expect(records.unread.map((u) => u.name)).toEqual(['eChan7', 'eChan107', 'eChan207', 'eChan307', 'eChan407']);
  });
});

describe('reading them from the phone', () => {
  it('parses what the phone gives', async () => {
    const source = { read: async () => ({ values: { [MULTISIGS]: list({ eShared: multisig() }) }, unreadable: [CHANNELS] }) };
    const records = await readMagicRecords(source);
    expect(records.multisigs.map((m) => m.address)).toEqual(['eShared']);
    expect(records.unread.map((u) => u.why)).toEqual(['locked']);
  });

  it('is nothing outside the Android app', async () => {
    expect(await readMagicRecords()).toEqual({ channels: [], multisigs: [], transactions: [], unread: [] });
  });

  it('fails, rather than say there is nothing, when the phone cannot be asked', async () => {
    const source = { read: () => Promise.reject(new Error('Could not read what Magic kept')) };
    await expect(readMagicRecords(source)).rejects.toThrow('Could not read');
  });
});

describe('beside the copies a restore brought to the phone', () => {
  beforeEach(() => {
    setStorageForTests(new MemoryStorageAdapter());
  });

  const brought = (...rows: unknown[]) => getStorage().set('oldVersionCopies', rows);
  const phone = (values: Record<string, string>, unreadable: string[] = []) => ({ read: async () => ({ values, unreadable }) });

  it("reads both, each record once, the phone's own first", async () => {
    await brought(
      {
        [MULTISIGS]: list({ eShared: multisig({ label: 'From the file' }), eOther: multisig({ label: 'Only there' }) }),
        [CHANNELS]: list({ eChan: channel({ hidden: true }) }),
        [TRANSACTIONS]: list({ 'tx-1': transaction({ id: 'tx-1', description: 'From the file' }) }),
      },
      { [MULTISIGS]: list({ eOther: multisig({ label: 'Later' }), eThird: multisig({ label: 'Third' }) }) },
    );
    const records = await readMagicRecords(
      phone({
        [MULTISIGS]: list({ eShared: multisig({ label: 'Own' }) }),
        [CHANNELS]: list({ eChan: channel({ hidden: false }) }),
        [TRANSACTIONS]: list({ 'tx-1': transaction({ id: 'tx-1', description: 'Own' }) }),
      }),
    );
    expect(records.multisigs.map((m) => [m.address, m.label])).toEqual([
      ['eShared', 'Own'],
      ['eOther', 'Only there'],
      ['eThird', 'Third'],
    ]);
    expect(records.channels.map((c) => [c.address, c.hidden])).toEqual([['eChan', false]]);
    expect(records.transactions.map((t) => [t.id, t.description])).toEqual([['tx-1', 'Own']]);
    expect(records.unread).toEqual([]);
  });

  it('MONEY: gives with a channel what the other copies have of it, and nothing with one no other has', async () => {
    const copy = (hex: string, more: object = {}) => list({ eChan: channel({ latestCommitmentHex: hex, ...more }) });
    await brought({ [CHANNELS]: copy('02', { hidden: true }) }, { [CHANNELS]: list({ eChan: channel({ latestCommitmentHex: '03' }), eAlone: channel() }) }, {
      'channels:ravencoin_mainnet': list({ eChan: channel({ blockchain: 'ravencoin_mainnet' }) }),
    });
    const { channels } = await readMagicRecords(phone({ [CHANNELS]: copy('01') }));
    expect(channels.map((c) => [c.chainId, c.address, c.latestCommitmentHex])).toMatchObject([
      ['evrmore-mainnet', 'eChan', '01'],
      ['evrmore-mainnet', 'eAlone', expect.anything()],
      ['ravencoin-mainnet', 'eChan', expect.anything()],
    ]);
    expect(channels[0].hidden).toBe(false);
    expect(channels.map((c) => c.others?.map((o) => o.latestCommitmentHex))).toEqual([['02', '03'], undefined, undefined]);
  });

  it('keeps the chains apart', async () => {
    await brought({ 'multisigs:ravencoin_mainnet': list({ eShared: multisig({ blockchain: 'ravencoin_mainnet' }) }) });
    const records = await readMagicRecords(phone({ [MULTISIGS]: list({ eShared: multisig() }) }));
    expect(records.multisigs.map((m) => m.chainId)).toEqual(['evrmore-mainnet', 'ravencoin-mainnet']);
  });

  it('does not call unread what another copy could read, and says a gap once', async () => {
    await brought(
      { [MULTISIGS]: list({ eShared: multisig(), eBroken: multisig({ threshold: 'two' }) }) },
      { [MULTISIGS]: list({ eBroken: multisig({ threshold: 'two' }) }) },
    );
    const records = await readMagicRecords(phone({ [MULTISIGS]: list({ eShared: multisig({ threshold: 'two' }) }) }, [CHANNELS]));
    expect(records.multisigs.map((m) => m.address)).toEqual(['eShared']);
    expect(records.unread.map((u) => [u.kind, u.name, u.why])).toEqual([
      ['channel', null, 'locked'],
      ['multisig', 'eBroken', 'field'],
    ]);
  });

  it('takes a row of anything for what it is: nothing, or a list that cannot be read', async () => {
    await brought(5, 'text', null, [], { [MULTISIGS]: 7, 'other:evrmore_mainnet': '{}', constructor: 'x' }, { [TRANSACTIONS]: '{{' });
    const records = await readMagicRecords(phone({}));
    expect(records.multisigs).toEqual([]);
    expect(records.transactions).toEqual([]);
    expect(records.unread.map((u) => [u.kind, u.name, u.why])).toEqual([
      ['multisig', null, 'damaged'],
      ['transaction', null, 'damaged'],
    ]);
  });

  it("reads them when the phone cannot be asked, and says each of the phone's own lists could not be opened", async () => {
    await brought({ [MULTISIGS]: list({ eShared: multisig() }) });
    const records = await readMagicRecords({ read: () => Promise.reject(new Error('Could not read')) });
    expect(records.multisigs.map((m) => m.address)).toEqual(['eShared']);
    expect(records.unread.filter((u) => u.chainId === 'evrmore-mainnet').map((u) => [u.kind, u.name, u.why])).toEqual([
      ['channel', null, 'locked'],
      ['multisig', null, 'locked'],
      ['transaction', null, 'locked'],
    ]);
  });
});
