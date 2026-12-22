import { afterEach, describe, expect, it, vi } from 'vitest';
import { gatewayFetch, type PhoneHttp, type PhoneRequest } from '../../platform/nativeFetch';
import {
  SATORI_RELAY_URL,
  commitmentOf,
  commitmentsFor,
  groupsFor,
  proposalsFor,
  publishCommitment,
  publishGroup,
  publishProposal,
  rejectProposal,
  removeCommitment,
  removeProposal,
  type ProposalToPublish,
  type RelayGroup,
} from './satoriRelay';

const SENDER = '02' + '11'.repeat(32);
const RECEIVER = '03' + '22'.repeat(32);
const ADDRESS = 'eHNUGzw8ZG9PGC8gKtnneyMaQXQTtAUm98';
const RECORD = {
  p2shAddress: ADDRESS,
  senderPubkey: SENDER,
  receiverPubkey: RECEIVER,
  partialTxHex: '02000000',
  senderSigs: ['30440220aa022055bb83'],
};

type Call = { url: string; method: string; body: unknown };

/** A relay that answers every request with `answer` as its body. */
function relay(answer: string, status = 200): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(answer, { status });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('publishing a commitment', () => {
  const offer = { ...RECORD, offeredAmounts: { EVR: 150_000_000n, SATORIEVR: 5n }, remainderSats: 250n, fee: 7n };

  it("posts the record Magic's receiver reads, the old single-amount fields included", async () => {
    const calls = relay('{"ok":true}');
    await publishCommitment(offer);
    expect(calls).toEqual([
      {
        url: `${SATORI_RELAY_URL}/channel/commitment`,
        method: 'POST',
        body: {
          ...RECORD,
          offeredAmounts: { EVR: 150_000_000, SATORIEVR: 5 },
          payAmountSats: 150_000_000,
          assetSymbol: 'SATORIEVR',
          remainderSats: 250,
          fee: 7,
          format: 2,
        },
      },
    ]);
  });

  it('a payment of coins alone names no asset', async () => {
    const calls = relay('{"ok":true}');
    await publishCommitment({ ...offer, offeredAmounts: { EVR: 3n } });
    expect(calls[0].body).not.toHaveProperty('assetSymbol');
  });

  it('always carries the format the relay asks for, a number', async () => {
    const calls = relay('{"ok":true}');
    const stale = { ...offer, format: 1 };
    await publishCommitment(stale);
    await publishCommitment({ ...offer, offeredAmounts: { EVR: 3n } });
    expect(calls.map((call) => (call.body as { format?: unknown }).format)).toEqual([2, 2]);
  });

  it('is not taken as done unless the relay says so', async () => {
    relay('{"error":"no"}', 400);
    await expect(publishCommitment(offer)).rejects.toMatchObject({ kind: 'refused' });
    // A server that failed may still have stored it.
    relay('<html>Bad gateway</html>', 502);
    await expect(publishCommitment(offer)).rejects.toMatchObject({ kind: 'unreachable' });
    relay('<html>captive portal</html>');
    await expect(publishCommitment(offer)).rejects.toMatchObject({ kind: 'answer' });
    relay('{}');
    await expect(publishCommitment(offer)).rejects.toMatchObject({ kind: 'answer' });
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(publishCommitment(offer)).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('gives up on a silent relay', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    );
    const done = expect(publishCommitment(offer)).rejects.toMatchObject({ kind: 'unreachable' });
    await vi.advanceTimersByTimeAsync(30_000);
    await done;
  });
});

describe("a receiver's commitments", () => {
  it('asks for all the keys at once and returns only the fields a transaction is checked with', async () => {
    const calls = relay(JSON.stringify([{ ...RECORD, offeredAmounts: { EVR: 999 }, remainderSats: 1, fee: 1, timestamp: 5 }]));
    expect(await commitmentsFor([RECEIVER])).toEqual([RECORD]);
    expect(calls).toEqual([
      { url: `${SATORI_RELAY_URL}/channel/commitments/batch`, method: 'POST', body: { receiverPubkeys: [RECEIVER] } },
    ]);
  });

  it('drops each record that is not one, and keeps the good ones', async () => {
    const bad = [
      null,
      'text',
      { ...RECORD, p2shAddress: '../../multisig/transaction/x' },
      { ...RECORD, senderPubkey: '04' + '11'.repeat(32) },
      { ...RECORD, receiverPubkey: '02' + '33'.repeat(32) }, // not a key that was asked about
      { ...RECORD, partialTxHex: '020000000' },
      { ...RECORD, partialTxHex: 'ab'.repeat(200_000) },
      { ...RECORD, senderSigs: [] },
      { ...RECORD, senderSigs: ['zz'.repeat(20)] },
      { ...RECORD, senderSigs: 'aa' },
    ];
    relay(JSON.stringify([...bad, RECORD]));
    expect(await commitmentsFor([RECEIVER])).toEqual([RECORD]);
  });

  it('asks nothing with no keys', async () => {
    const calls = relay('[]');
    expect(await commitmentsFor([])).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('never reads a broken or oversized answer as "nothing offered"', async () => {
    relay('{"error":"x"}');
    await expect(commitmentsFor([RECEIVER])).rejects.toMatchObject({ kind: 'answer' });
    relay(`[${' '.repeat(9_000_000)}]`);
    await expect(commitmentsFor([RECEIVER])).rejects.toMatchObject({ kind: 'answer' });
  });
});

describe("one channel's commitment", () => {
  it('is null when the relay holds none', async () => {
    const calls = relay('null');
    expect(await commitmentOf(ADDRESS)).toBeNull();
    expect(calls[0]).toMatchObject({ url: `${SATORI_RELAY_URL}/channel/commitment/${ADDRESS}`, method: 'GET' });
    relay('');
    expect(await commitmentOf(ADDRESS)).toBeNull();
  });

  it('refuses a record of another channel', async () => {
    relay(JSON.stringify({ ...RECORD, p2shAddress: 'eZZZGzw8ZG9PGC8gKtnneyMaQXQTtAUm98' }));
    await expect(commitmentOf(ADDRESS)).rejects.toMatchObject({ kind: 'answer' });
  });

  it('is removed by its address', async () => {
    const calls = relay('{"ok":true}');
    await removeCommitment(ADDRESS);
    expect(calls).toEqual([{ url: `${SATORI_RELAY_URL}/channel/commitment/${ADDRESS}`, method: 'DELETE', body: undefined }]);
  });
});

describe("through the phone's own HTTP, since the relay lists no web origin", () => {
  it('carries the post and reads back the answer as the relay wrote it', async () => {
    const seen: PhoneRequest[] = [];
    const answers = ['{"ok":true}', JSON.stringify([RECORD]), ''];
    const http: PhoneHttp = async (request) => {
      seen.push(request);
      const body = Buffer.from(answers.shift() ?? '').toString('base64');
      return { status: 200, headers: { 'content-type': 'application/json' }, body };
    };
    const page = vi.fn();
    vi.stubGlobal('fetch', gatewayFetch(SATORI_RELAY_URL, page as unknown as typeof fetch, http));
    await publishCommitment({ ...RECORD, offeredAmounts: { EVR: 1n }, remainderSats: 0n, fee: 0n });
    expect(await commitmentsFor([RECEIVER])).toEqual([RECORD]);
    expect(await commitmentOf(ADDRESS)).toBeNull();
    expect(page).not.toHaveBeenCalled();
    expect(seen[0]).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' } });
    expect(JSON.parse(Buffer.from(seen[0].body ?? '', 'base64').toString())).toMatchObject({ p2shAddress: ADDRESS });
  });
});

// ---------------------------------------------------------------------------
// Shared wallets
// ---------------------------------------------------------------------------

const ME = '02' + 'ab'.repeat(32);
const OTHER = '03' + 'cd'.repeat(32);
const THIRD = '02' + 'ef'.repeat(32);
const STRANGER = '03' + '99'.repeat(32);
const ID = '5c'.repeat(32);
/** `count` different public keys. */
const keys = (count: number) => Array.from({ length: count }, (_, i) => '02' + (i + 1).toString(16).padStart(2, '0').repeat(32));

const GROUP: RelayGroup = {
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
const shout = (map: Record<string, string>) => Object.fromEntries(Object.entries(map).map(([k, v]) => [upper(k), upper(v)]));
const without = (record: object, field: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== field));

/** Each is what one field must never be, in a group and in a proposal alike. */
const BROKEN_SHARED: [string, unknown][] = [
  ['blockchain', undefined],
  ['blockchain', 7],
  ['blockchain', 'x'.repeat(33)],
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
  ['signatures', [['3044aa01']]],
  ['signatures', [{ [ME]: 5 }]],
  ['signatures', [{ [ME]: 'xyz' }]],
  ['signatures', [{ [ME]: '304' }]],
  ['signatures', [{ [ME]: 'ab'.repeat(76) }]],
  ['signatures', [{ nobody: '3044aa01' }]],
  ['signatures', [Object.fromEntries(keys(17).map((key) => [key, '3044aa01']))]],
  ['participantPubkeys', ME],
  ['participantPubkeys', [ME, null]],
  ['participantPubkeys', keys(17)],
];

describe('registering a shared wallet', () => {
  it('posts the fields Magic reads and nothing else, hex in lowercase, the keys in their order', async () => {
    const calls = relay('{"ok":true}');
    await publishGroup({
      ...GROUP,
      participantPubkeys: [upper(THIRD), ME, OTHER],
      proposerPubkey: upper(ME),
      label: 'mine',
    } as RelayGroup);
    expect(calls).toEqual([
      {
        url: `${SATORI_RELAY_URL}/multisig/address`,
        method: 'POST',
        body: { ...GROUP, participantPubkeys: [THIRD.toLowerCase(), ME, OTHER] },
      },
    ]);
  });

  it('sends nothing Magic could not read, which would cost a member their whole list', async () => {
    const calls = relay('{"ok":true}');
    for (const [field, value] of BROKEN_GROUP) {
      await expect(publishGroup({ ...GROUP, [field]: value }), `${field} ${String(value)}`).rejects.toThrow('not a shared wallet');
    }
    expect(calls).toEqual([]);
  });

  it('is not taken as done unless the relay says so', async () => {
    relay('{}');
    await expect(publishGroup(GROUP)).rejects.toMatchObject({ kind: 'answer' });
    relay('{"error":"no"}', 400);
    await expect(publishGroup(GROUP)).rejects.toMatchObject({ kind: 'refused' });
  });
});

describe('the shared wallets of my keys', () => {
  it('asks for all the keys at once', async () => {
    const calls = relay(JSON.stringify([{ ...GROUP, label: 'theirs', utxos: 'junk' }]));
    expect(await groupsFor([upper(ME), STRANGER])).toEqual([GROUP]);
    expect(calls).toEqual([
      { url: `${SATORI_RELAY_URL}/multisig/addresses/batch`, method: 'POST', body: { pubkeys: [ME, STRANGER] } },
    ]);
  });

  it('drops each record that is not one, alone, and keeps the good ones', async () => {
    const bad = [
      null,
      'text',
      [],
      ...BROKEN_GROUP.map(([field, value]) => ({ ...GROUP, [field]: value })),
      { ...GROUP, participantPubkeys: [OTHER, THIRD], proposerPubkey: ME }, // I am not in it
    ];
    relay(JSON.stringify([...bad, GROUP]));
    expect(await groupsFor([ME])).toEqual([GROUP]);
  });

  it('reads a wallet of sixteen keys, which Magic can make, and no more', async () => {
    const sixteen = { ...GROUP, threshold: 16, participantPubkeys: keys(16) };
    relay(JSON.stringify([sixteen]));
    expect(await groupsFor([keys(16)[15]])).toEqual([sixteen]);
  });

  it('reads hex in any case and gives it in lowercase', async () => {
    relay(JSON.stringify([{ ...GROUP, participantPubkeys: [upper(ME), OTHER, THIRD], proposerPubkey: upper(ME) }]));
    expect(await groupsFor([ME])).toEqual([GROUP]);
  });

  it("reads the time as Magic writes it, without a zone", async () => {
    const magic = { ...GROUP, createdAt: '2026-12-22T10:11:12.345678' };
    relay(JSON.stringify([magic]));
    expect(await groupsFor([ME])).toEqual([magic]);
  });

  it('asks nothing with no keys', async () => {
    const calls = relay('[]');
    expect(await groupsFor([])).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('never reads a broken answer, or none, as "no wallets"', async () => {
    for (const answer of ['{"error":"x"}', 'null', '', '<html></html>', `[${' '.repeat(9_000_000)}]`]) {
      relay(answer);
      await expect(groupsFor([ME])).rejects.toMatchObject({ kind: 'answer' });
    }
    relay('<html>Bad gateway</html>', 502);
    await expect(groupsFor([ME])).rejects.toMatchObject({ kind: 'unreachable' });
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(groupsFor([ME])).rejects.toMatchObject({ kind: 'unreachable' });
  });
});

describe('publishing a proposal, or a signature on it', () => {
  it('posts all the fields Magic reads and gives back the merged record', async () => {
    const merged = { ...STORED, signatures: [{ [ME]: '3044aa01', [OTHER]: '3044cc01' }, { [ME]: '3044bb01' }] };
    const calls = relay(JSON.stringify(merged));
    const answer = await publishProposal({
      ...PROPOSAL,
      id: upper(ID),
      partialTxHex: upper(PROPOSAL.partialTxHex),
      proposerPubkey: upper(ME),
      signatures: PROPOSAL.signatures.map(shout),
      participantPubkeys: PROPOSAL.participantPubkeys.map(upper),
      dismissed: 'yes',
      rejectorPubkeys: [STRANGER],
    } as ProposalToPublish);
    expect(answer).toEqual(merged);
    expect(calls).toEqual([
      { url: `${SATORI_RELAY_URL}/multisig/transaction`, method: 'POST', body: STORED },
    ]);
  });

  it('says null for no description', async () => {
    const calls = relay(JSON.stringify({ ...STORED, description: null }));
    await publishProposal({ ...PROPOSAL, description: null });
    expect(calls[0].body).toHaveProperty('description', null);
  });

  it('sends nothing Magic could not read, and no proposal that names no members', async () => {
    const calls = relay(JSON.stringify(STORED));
    for (const [field, value] of [...BROKEN_PROPOSAL, ['participantPubkeys', []], ['participantPubkeys', undefined]] as const) {
      await expect(publishProposal({ ...PROPOSAL, [field]: value }), `${field} ${String(value).slice(0, 40)}`).rejects.toThrow(
        'not a proposal',
      );
    }
    expect(calls).toEqual([]);
  });

  it('refuses a merged answer about another proposal, or none', async () => {
    for (const answer of [JSON.stringify({ ...STORED, id: '6d'.repeat(32) }), '{"ok":true}', 'null', '', '[]']) {
      relay(answer);
      await expect(publishProposal(PROPOSAL), answer).rejects.toMatchObject({ kind: 'answer' });
    }
    relay('', 503);
    await expect(publishProposal(PROPOSAL)).rejects.toMatchObject({ kind: 'unreachable' });
    relay('{"error":"no"}', 400);
    await expect(publishProposal(PROPOSAL)).rejects.toMatchObject({ kind: 'refused' });
  });
});

describe('the proposals of my keys', () => {
  it('asks for all the keys at once', async () => {
    const calls = relay(JSON.stringify([{ ...STORED, dismissed: true, terminalAt: 'junk' }]));
    expect(await proposalsFor([upper(ME), STRANGER])).toEqual([STORED]);
    expect(calls).toEqual([
      { url: `${SATORI_RELAY_URL}/multisig/transactions/batch`, method: 'POST', body: { pubkeys: [ME, STRANGER] } },
    ]);
  });

  it('drops each record that is not one, alone, and keeps the good ones', async () => {
    const bad = [
      null,
      'text',
      [],
      ...BROKEN_PROPOSAL.map(([field, value]) => ({ ...STORED, [field]: value })),
      { ...STORED, signatures: [{ [upper(OTHER)]: '3044aa01' }] }, // Magic finds a signature by the key as written
      { ...STORED, rejectorPubkeys: 'all' },
      { ...STORED, rejectorPubkeys: [7] },
      { ...STORED, rejectorPubkeys: keys(17) },
    ];
    relay(JSON.stringify([...bad, STORED]));
    expect(await proposalsFor([ME])).toEqual([STORED]);
  });

  it('keeps one at the largest sizes', async () => {
    const big = {
      ...STORED,
      threshold: 16,
      description: 'a'.repeat(2000),
      partialTxHex: 'ab'.repeat(100_000),
      signatures: [Object.fromEntries(keys(16).map((key) => [key, 'ab'.repeat(75)])), ...Array(699).fill({})],
      participantPubkeys: keys(16),
      rejectorPubkeys: keys(16),
    };
    relay(JSON.stringify([big]));
    expect(await proposalsFor([keys(16)[0]])).toEqual([big]);
  });

  it('reads the fields an older record leaves out as empty', async () => {
    const old = ['description', 'participantPubkeys', 'rejectorPubkeys'].reduce<object>(without, STORED);
    relay(JSON.stringify([old]));
    expect(await proposalsFor([ME])).toEqual([{ ...STORED, description: null, participantPubkeys: [] }]);
  });

  it('keeps a record that names a key of mine anywhere, and drops one that names none', async () => {
    const nobody = { ...STORED, proposerPubkey: OTHER, participantPubkeys: [OTHER, THIRD], signatures: [{ [OTHER]: '3044aa01' }] };
    const mine = [
      { ...nobody, id: '01'.repeat(32), participantPubkeys: [OTHER, ME] },
      { ...nobody, id: '02'.repeat(32), proposerPubkey: ME },
      { ...nobody, id: '03'.repeat(32), signatures: [{}, { [ME]: '3044aa01' }] },
      { ...nobody, id: '04'.repeat(32), rejectorPubkeys: [ME] },
    ];
    relay(JSON.stringify([nobody, ...mine]));
    expect(await proposalsFor([ME])).toEqual(mine);
  });

  it("keeps one that names no members, though no key of mine is on it: the relay files it by its wallet's address", async () => {
    // Magic before 16 June 2026 wrote them so.
    const old = { ...without(STORED, 'participantPubkeys'), proposerPubkey: OTHER, signatures: [{ [OTHER]: '3044aa01' }] };
    relay(JSON.stringify([old]));
    expect(await proposalsFor([ME])).toEqual([{ ...old, participantPubkeys: [], rejectorPubkeys: [] }]);
  });

  it('asks nothing with no keys', async () => {
    const calls = relay('[]');
    expect(await proposalsFor([])).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('never reads a broken answer, or none, as "nothing to sign"', async () => {
    for (const answer of ['{"error":"x"}', 'null', '']) {
      relay(answer);
      await expect(proposalsFor([ME])).rejects.toMatchObject({ kind: 'answer' });
    }
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(proposalsFor([ME])).rejects.toMatchObject({ kind: 'unreachable' });
  });
});

describe('saying no to a proposal, and removing one', () => {
  it('posts my key to the proposal and gives back the merged record', async () => {
    const merged = { ...STORED, rejectorPubkeys: [OTHER] };
    const calls = relay(JSON.stringify(merged));
    expect(await rejectProposal(ID, upper(OTHER))).toEqual(merged);
    expect(calls).toEqual([
      { url: `${SATORI_RELAY_URL}/multisig/transaction/${ID}/reject`, method: 'POST', body: { rejectorPubkey: OTHER } },
    ]);
  });

  it('is not done on an answer about another, or when the relay holds no such proposal', async () => {
    relay(JSON.stringify({ ...STORED, id: '6d'.repeat(32) }));
    await expect(rejectProposal(ID, OTHER)).rejects.toMatchObject({ kind: 'answer' });
    relay('{"error":"Not found"}', 404);
    await expect(rejectProposal(ID, OTHER)).rejects.toMatchObject({ kind: 'refused' });
  });

  it('sends no key or id that is not one', async () => {
    const calls = relay(JSON.stringify(STORED));
    await expect(rejectProposal(ID, 'me')).rejects.toThrow('not a proposal');
    await expect(rejectProposal(ID, 5 as unknown as string)).rejects.toThrow('not a proposal');
    await expect(rejectProposal('..', OTHER)).rejects.toThrow('not a proposal');
    await expect(removeProposal('..')).rejects.toThrow('not a proposal');
    expect(calls).toEqual([]);
  });

  it('removes by the id, and only when the relay says so', async () => {
    const calls = relay('{"ok":true}');
    await removeProposal(ID);
    expect(calls).toEqual([{ url: `${SATORI_RELAY_URL}/multisig/transaction/${ID}`, method: 'DELETE', body: undefined }]);
    relay('{}');
    await expect(removeProposal(ID)).rejects.toMatchObject({ kind: 'answer' });
  });
});
