// What a backup carries beside the wallets (backupRecords.ts): which keys, and
// what a restore does where the file's rows meet the phone's own.
//
// The rows here are shaped as the stores write them and are never read by the
// code under test beyond what its lines name, so most carry a marker field no
// store has: it must come back with the rest.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({ on: false }));

vi.mock('./engine', () => ({
  // The payment a text is, without its signatures: what is before the '|'.
  loadEvmModules: async () =>
    engine.on
      ? { readSafeShare: (text: string) => (text.startsWith('pay:') ? { ok: true, hash: text.split('|')[0] } : { ok: false }) }
      : null,
}));

import { MemoryStorageAdapter } from '../storage';
import { putBackRecords, readRecords, recordsAddTo, recordsOf } from './backupRecords';

const FIRST_KEY = `02${'ab'.repeat(32)}`;
const GROUP = 'eHNUGzw8ZG9PGC8gKtnneyMaQXQTtAUm98';
const SAFE = '0x00000000000000000000000000000000000000aa';

const commitment = (n: number) => ({ partialTxHex: `0200${n}`, senderSigs: [`sig${n}`] });

/** One list of each kind, under a key of the form its store gives it. */
function everyKind(): Record<string, unknown[]> {
  return {
    [`groupList:evrmore-mainnet:${FIRST_KEY}`]: [
      { record: { p2shAddress: GROUP, threshold: 2, participantPubkeys: ['a', 'b', 'c'] }, from: 'here', name: 'Family', marker: 1 },
    ],
    [`groupPayments:evrmore-mainnet:${FIRST_KEY}:${GROUP}`]: [
      { record: { id: 'p-1', partialTxHex: '0100', signatures: [{ a: 'sig-a' }] }, no: ['b'], sent: { txid: 't', unsure: true, at: 5 } },
    ],
    [`channels:evrmore-mainnet:${FIRST_KEY}`]: [
      {
        script: '63ab',
        hidden: false,
        createdAt: '2026-12-01T00:00:00.000Z',
        commitments: [commitment(2), commitment(1)],
        coins: [{ txid: 'c1', vout: 0, value: '5000' }],
        unpublished: true, lastNote: 1_800_000_000,
      },
    ],
    'safeList:base': [{ address: SAFE, name: 'Team', added: true, owners: ['0x01', '0x02'], threshold: 2 }],
    safeNew: [{ chainKey: 'base', txid: '0xnew', address: SAFE, owners: ['0x01'], threshold: 1, at: 7 }],
    [`safePayments:base:${SAFE}`]: [{ share: 'pay:1|sigA', sending: { txid: '0xs', unsure: false, from: '0x01', at: 9 } }],
  };
}

async function phoneWith(values: Record<string, unknown>) {
  const storage = new MemoryStorageAdapter();
  for (const [key, value] of Object.entries(values)) await storage.set(key, value);
  return storage;
}

async function all(storage: MemoryStorageAdapter): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const key of await storage.keys()) out[key] = await storage.get(key);
  return out;
}

beforeEach(() => {
  engine.on = false;
});

describe('backup records: which keys', () => {
  it('takes the rows of every store that keeps a wallet\'s money, whole, and nothing else', async () => {
    const mine = everyKind();
    const storage = await phoneWith({
      ...mine,
      liveWallets: { wallets: [], activeId: '' },
      addressBook: [{ name: 'Ann', address: 'E1' }],
      requirePasswordToSend: true,
      // Names that only begin like a line's.
      channelsSeen: [{ script: 'x' }],
      safeNewer: [{ txid: 'x' }],
    });
    expect(await readRecords(storage)).toEqual(mine);
  });

  it('carries a list as it is stored, and no key that holds none', async () => {
    const storage = await phoneWith({ 'safeList:base': [], safeNew: 'not a list', 'channels:w:c': [{ script: 's', extra: { deep: [1] } }] });
    expect(await readRecords(storage)).toEqual({ 'channels:w:c': [{ script: 's', extra: { deep: [1] } }] });
  });

  it('takes from a file only the keys a line names: no other key of it is ever written', async () => {
    const storage = new MemoryStorageAdapter();
    const file = {
      ...everyKind(),
      liveWallets: [{ wallets: [] }],
      requirePasswordToSend: [false],
      'channelsSeen:x': [{ script: 'x' }],
    };
    expect(Object.keys(recordsOf(file)).sort()).toEqual(Object.keys(everyKind()).sort());
    await putBackRecords(storage, file as never);
    expect(await all(storage)).toEqual(everyKind());
  });

  it('reads no records in what is not records', () => {
    for (const junk of [undefined, null, 'text', 7, ['a'], { 'channels:w:c': 'not a list' }, { 'channels:w:c': [] }]) {
      expect(recordsOf(junk)).toEqual({});
    }
  });
});

describe('backup records: put back', () => {
  it('on a phone with none, every record is back whole', async () => {
    const storage = new MemoryStorageAdapter();
    await putBackRecords(storage, everyKind());
    expect(await all(storage)).toEqual(everyKind());
  });

  it('changes nothing when it is run again', async () => {
    const storage = new MemoryStorageAdapter();
    await putBackRecords(storage, everyKind());
    const set = vi.spyOn(storage, 'set');
    await putBackRecords(storage, everyKind());
    expect(set).not.toHaveBeenCalled();
    expect(await all(storage)).toEqual(everyKind());
  });

  it('leaves out of a list what is no row', async () => {
    const storage = new MemoryStorageAdapter();
    await putBackRecords(storage, {
      'safeList:base': [null, 'text', 7, { name: 'no address' }, { address: 5 }, { address: SAFE, owners: [], threshold: 1 }],
    } as never);
    expect(await storage.get('safeList:base')).toEqual([{ address: SAFE, owners: [], threshold: 1 }]);
  });

  it('where a row is on the phone already, the phone\'s own stays as it is, and the others are added after it', async () => {
    const groups = `groupList:evrmore-mainnet:${FIRST_KEY}`;
    const payments = `groupPayments:evrmore-mainnet:${FIRST_KEY}:${GROUP}`;
    const here: Record<string, unknown[]> = {
      [groups]: [{ record: { p2shAddress: GROUP }, from: 'here', name: 'Renamed since', hidden: true }],
      [payments]: [{ record: { id: 'p-1', signatures: [{ a: 'sig-a', b: 'sig-b' }] }, sent: { txid: 't', unsure: false, at: 9 } }],
      // An address is the same one however its letters are cased.
      'safeList:base': [{ address: SAFE.toUpperCase().replace('0X', '0x'), name: 'Mine', owners: ['0x01'], threshold: 1 }],
      safeNew: [{ chainKey: 'base', txid: '0xnew', address: SAFE, owners: ['0x01'], threshold: 1, done: 'made' }],
    };
    const storage = await phoneWith(here);
    const file = everyKind();
    file[groups].push({ record: { p2shAddress: 'eOther', threshold: 1, participantPubkeys: ['a'] }, from: 'relay', name: 'Second', marker: 2 });
    file[payments].push({ record: { id: 'p-2', partialTxHex: '0101', signatures: [{}] }, no: [], sent: { txid: 'u', unsure: true, at: 6 } });
    await putBackRecords(storage, file);

    expect(await storage.get(groups)).toEqual([here[groups][0], file[groups][1]]);
    expect(await storage.get(payments)).toEqual([here[payments][0], file[payments][1]]);
    expect(await storage.get('safeList:base')).toEqual(here['safeList:base']);
    expect(await storage.get('safeNew')).toEqual(here.safeNew);
  });

  it('a Safe payment is the same one whatever signatures its text carries', async () => {
    engine.on = true;
    const key = `safePayments:base:${SAFE}`;
    const storage = await phoneWith({ [key]: [{ share: 'pay:1|sigA,sigB' }] });
    await putBackRecords(storage, { [key]: [{ share: 'pay:1|sigA' }, { share: 'pay:2|sigA' }, { share: 'unreadable' }] });
    expect(await storage.get(key)).toEqual([{ share: 'pay:1|sigA,sigB' }, { share: 'pay:2|sigA' }, { share: 'unreadable' }]);
  });

  it('a store that writes at the same moment does not undo it', async () => {
    const key = `groupList:evrmore-mainnet:${FIRST_KEY}`;
    const storage = await phoneWith({ [key]: [{ record: { p2shAddress: 'eHere' }, from: 'here' }] });
    // The store read its list before the restore wrote, and writes it back after, once.
    const set = storage.set.bind(storage);
    let raced = false;
    vi.spyOn(storage, 'set').mockImplementation(async (k, value) => {
      await set(k, value);
      if (raced) return;
      raced = true;
      await set(k, [{ record: { p2shAddress: 'eHere' }, from: 'here', name: 'Named meanwhile' }]);
    });
    await putBackRecords(storage, everyKind());
    expect(await storage.get(key)).toEqual([
      { record: { p2shAddress: 'eHere' }, from: 'here', name: 'Named meanwhile' },
      everyKind()[key][0],
    ]);
  });

  it('a payment a store writes while the file\'s rows are being read is not written over', async () => {
    const key = `channels:evrmore-mainnet:${FIRST_KEY}`;
    const mine = (over: object) => ({ script: '63ab', hidden: false, createdAt: 'x', commitments: [commitment(1)], coins: [], ...over });
    const storage = await phoneWith({ [key]: [mine({})] });
    // Right after the restore reads the list, the payer signs a payment.
    const get = storage.get.bind(storage);
    let raced = false;
    vi.spyOn(storage, 'get').mockImplementation(async (k) => {
      const value = await get(k);
      if (!raced) {
        raced = true;
        await storage.set(key, [mine({ commitments: [commitment(2), commitment(1)] })]);
      }
      return value as never;
    });
    await putBackRecords(storage, { [key]: [mine({}), mine({ script: '63cd' })] });
    expect(await storage.get(key)).toEqual([mine({ commitments: [commitment(2), commitment(1)] }), mine({ script: '63cd' })]);
  });
});

describe('backup records: a channel that is on the phone and in the file', () => {
  const key = `channels:evrmore-mainnet:${FIRST_KEY}`;
  const row = (over: object) => ({ script: '63ab', hidden: false, createdAt: '2026-12-01T00:00:00.000Z', commitments: [], coins: [], ...over });

  it('an OLD file changes nothing of a channel that has moved on', async () => {
    const movedOn = [
      // The payer's: two more payments signed since, the newest not yet with the relay.
      row({
        commitments: [commitment(3), commitment(2), commitment(1)],
        coins: [{ txid: 'c1', vout: 0, value: '5000', spent: true }, { txid: 'c2', vout: 1, value: '900' }],
        unpublished: true, lastNote: 1_800_000_000,
        hidden: true,
      }),
      // The receiver's: the old payment let go for one that pays no less.
      row({ script: '63cd', commitments: [commitment(8)] }),
    ];
    const storage = await phoneWith({ [key]: movedOn });
    await putBackRecords(storage, {
      [key]: [
        row({ commitments: [commitment(1)], coins: [{ txid: 'c1', vout: 0, value: '5000' }], unpublished: true, lastNote: 1_800_000_000 }),
        row({ script: '63cd', commitments: [commitment(7)] }),
      ],
    });
    const after = (await storage.get<ReturnType<typeof row>[]>(key))!;
    // The payer's row is as it was, to the letter: its payments, its coins, what waits for the relay.
    expect(after[0]).toEqual(movedOn[0]);
    // The receiver still holds the newer payment, first: the older one behind it takes nothing from it.
    expect(after[1]).toEqual({ ...movedOn[1], commitments: [commitment(8), commitment(7)] });
  });

  it('a NEWER file brings the payments the phone does not know, behind its own, and nothing else of the row', async () => {
    const mine = row({
      commitments: [commitment(1)],
      coins: [{ txid: 'c1', vout: 0, value: '5000' }],
      unpublished: true, lastNote: 1_800_000_000,
    });
    const storage = await phoneWith({ [key]: [mine] });
    await putBackRecords(storage, {
      [key]: [row({ commitments: [commitment(3), commitment(2), commitment(1)], coins: [{ txid: 'c9', vout: 0, value: '1' }], hidden: true })],
    });
    expect(await storage.get(key)).toEqual([{ ...mine, commitments: [commitment(1), commitment(3), commitment(2)] }]);
  });

  it('MONEY: a payment the phone has under broken signatures does not keep the signed one of the file out', async () => {
    const broken = { ...commitment(2), senderSigs: [] };
    const storage = await phoneWith({ [key]: [{ script: 's', commitments: [broken, commitment(1)] }] });
    await putBackRecords(storage, { [key]: [{ script: 's', commitments: [commitment(2), commitment(1)] }] });
    expect(await storage.get(key)).toEqual([{ script: 's', commitments: [broken, commitment(1), commitment(2)] }]);
  });

  it('a payer told to sign no more stays told, from either side', async () => {
    const storage = await phoneWith({ [key]: [row({ commitments: [commitment(1)] }), row({ script: '63ef', noMore: true })] });
    await putBackRecords(storage, { [key]: [row({ commitments: [commitment(1)], noMore: true }), row({ script: '63ef' })] });
    const after = (await storage.get<{ noMore?: true }[]>(key))!;
    expect(after.map((r) => r.noMore)).toEqual([true, true]);
  });

  it('one the person kept on either side is kept, and one kept on neither stays as it was; run again it changes nothing', async () => {
    const apart = { unkept: true as const };
    const here = [row({}), row({ script: '63cd', ...apart }), row({ script: '63ef', ...apart })];
    const file = [row(apart), row({ script: '63cd' }), row({ script: '63ef', ...apart }), row({ script: '6301', ...apart })];
    const storage = await phoneWith({ [key]: here });
    for (let again = 0; again < 2; again++) {
      await putBackRecords(storage, { [key]: file });
      expect(await storage.get(key)).toEqual([row({}), row({ script: '63cd' }), row({ script: '63ef', ...apart }), row({ script: '6301', ...apart })]);
      expect(await recordsAddTo(await readRecords(storage), { [key]: file })).toBe(false);
    }
  });

  it('which key of the wallet it is on is known when either side knew it', async () => {
    const storage = await phoneWith({ [key]: [row({}), row({ script: '63cd', key: '02aa' })] });
    await putBackRecords(storage, { [key]: [row({ key: '02bb' }), row({ script: '63cd' })] });
    expect((await storage.get<{ key?: string }[]>(key))!.map((r) => r.key)).toEqual(['02bb', '02aa']);
  });

  it('a file\'s row that cannot be read leaves the phone\'s own as it is', async () => {
    const mine = row({ commitments: [commitment(1)] });
    const storage = await phoneWith({ [key]: [mine] });
    await putBackRecords(storage, { [key]: [{ script: '63ab', commitments: 'not a list' }] });
    expect(await storage.get(key)).toEqual([mine]);
  });
});
