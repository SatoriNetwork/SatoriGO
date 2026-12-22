import { afterEach, describe, expect, it, vi } from 'vitest';
import { gatewayFetch, type NativeHttp, type NativeHttpRequest } from '../../platform/nativeFetch';
import { SATORI_RELAY_URL, commitmentOf, commitmentsFor, publishCommitment, removeCommitment } from './satoriRelay';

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
  it('carries the post and reads back an answer the phone had already parsed', async () => {
    const seen: NativeHttpRequest[] = [];
    const answers: unknown[] = [{ ok: true }, [RECORD], null];
    const http: NativeHttp = async (request) => {
      seen.push(request);
      return { status: 200, headers: { 'content-type': 'application/json' }, data: answers.shift() };
    };
    const page = vi.fn();
    vi.stubGlobal('fetch', gatewayFetch(SATORI_RELAY_URL, page as unknown as typeof fetch, http));
    await publishCommitment({ ...RECORD, offeredAmounts: { EVR: 1n }, remainderSats: 0n, fee: 0n });
    expect(await commitmentsFor([RECEIVER])).toEqual([RECORD]);
    expect(await commitmentOf(ADDRESS)).toBeNull();
    expect(page).not.toHaveBeenCalled();
    expect(seen[0]).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' } });
    expect(JSON.parse(seen[0].data ?? '')).toMatchObject({ p2shAddress: ADDRESS });
  });
});
