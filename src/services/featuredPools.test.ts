import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_FEATURED_POOLS,
  fetchFeaturedPools,
  parseFeaturedPools,
} from './featuredPools';

const GATEWAY = 'https://gateway.example';
const A = '0x' + 'a1'.repeat(20);
const B = '0x' + 'b2'.repeat(20);
const C = '0x' + 'c3'.repeat(20);

function okJson(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('parseFeaturedPools', () => {
  it('keeps well-formed addresses in document order, lowercased', () => {
    expect(parseFeaturedPools({ pools: [B.toUpperCase().replace('0X', '0x'), A] })).toEqual([B, A]);
  });

  it('drops duplicates (case-insensitively) and keeps the first position', () => {
    expect(parseFeaturedPools({ pools: [A, B, A.toUpperCase().replace('0X', '0x')] })).toEqual([A, B]);
  });

  it('skips anything that is not a 0x-prefixed 40-hex string', () => {
    const doc = {
      pools: [
        42,
        null,
        { address: A },
        'pool-alias',
        A.slice(0, 41),
        A + '00',
        '0x' + 'zz'.repeat(20),
        ' ' + A,
        A.slice(2),
        C,
      ],
    };
    expect(parseFeaturedPools(doc)).toEqual([C]);
  });

  it('keeps at most ten', () => {
    const many = Array.from({ length: 15 }, (_, i) => '0x' + i.toString(16).padStart(40, '0'));
    const out = parseFeaturedPools({ pools: many });
    expect(out).toHaveLength(MAX_FEATURED_POOLS);
    expect(out).toEqual(many.slice(0, 10));
  });

  it('returns an empty list for a malformed document', () => {
    expect(parseFeaturedPools(null)).toEqual([]);
    expect(parseFeaturedPools('nope')).toEqual([]);
    expect(parseFeaturedPools([A])).toEqual([]);
    expect(parseFeaturedPools({ pools: A })).toEqual([]);
    expect(parseFeaturedPools({})).toEqual([]);
  });
});

describe('fetchFeaturedPools', () => {
  it('GETs <gateway>/staking/featured and parses the answer', async () => {
    const spy = vi.fn(async (_url: unknown, _init?: RequestInit) => okJson({ pools: [A, 'junk', B] }));
    vi.stubGlobal('fetch', spy);
    expect(await fetchFeaturedPools(GATEWAY)).toEqual([A, B]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe(`${GATEWAY}/staking/featured`);
  });

  it('makes no request and returns an empty list when the build has no gateway', async () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    expect(await fetchFeaturedPools('')).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it('returns an empty list on a non-OK status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ pools: [A] }) })));
    expect(await fetchFeaturedPools(GATEWAY)).toEqual([]);
  });

  it('returns an empty list when fetch throws', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network down'); }));
    expect(await fetchFeaturedPools(GATEWAY)).toEqual([]);
  });

  it('returns an empty list when the body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } })));
    expect(await fetchFeaturedPools(GATEWAY)).toEqual([]);
  });

  it('gives up after the timeout and returns an empty list', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    }));
    const pending = fetchFeaturedPools(GATEWAY, 5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await pending).toEqual([]);
    expect(signal?.aborted).toBe(true);
  });
});
