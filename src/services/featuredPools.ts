// Featured Satori staking pools, read from the Satori GO gateway.
//
// ONE GET to `<gateway>/staking/featured`, answered as
//   { "pools": ["0x<40 hex>", ...] }
// in the order the pools are to be shown. The staking screen places the open
// pools whose address is in this list above the rest of the list and marks each
// of them "Featured" (see sortPoolsForDisplay in satoriPool.ts); nothing else
// about such a pool changes.
//
// The request carries no address and no user data: it is the same document for
// every wallet. A build with no gateway makes no request and has no featured
// pools.
//
// Parsing is strict and the read NEVER throws: anything that is not a 0x-prefixed
// 40-hex string is dropped, and any failure (no gateway, network error, timeout,
// non-OK status, malformed body) is an empty list, so the pool list renders
// exactly as it would without this read.

import { GATEWAY_URL, gatewayHeaders } from './gateway';

/** Most featured addresses kept from one document; the rest are dropped. */
export const MAX_FEATURED_POOLS = 10;

/** How long the read may take before it is abandoned (ms). */
export const FEATURED_POOLS_TIMEOUT_MS = 5_000;

const POOL_ADDRESS_RE = /^0x[0-9a-f]{40}$/i;

/**
 * The gateway document -> the featured addresses, lowercased, deduplicated, in
 * the document's order, at most MAX_FEATURED_POOLS. Any entry that is not a
 * pool address is skipped; a malformed document yields an empty list.
 */
export function parseFeaturedPools(json: unknown): string[] {
  const raw = json && typeof json === 'object' ? (json as { pools?: unknown }).pools : undefined;
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string' || !POOL_ADDRESS_RE.test(entry)) continue;
    const address = entry.toLowerCase();
    if (out.includes(address)) continue;
    out.push(address);
    if (out.length >= MAX_FEATURED_POOLS) break;
  }
  return out;
}

/**
 * Read the featured pool list. Never throws and never rejects: an empty list on
 * a build without a gateway (no request is made), a missing fetch, a non-OK
 * response, a timeout or any other error.
 */
export async function fetchFeaturedPools(
  gateway: string = GATEWAY_URL,
  timeoutMs: number = FEATURED_POOLS_TIMEOUT_MS,
): Promise<string[]> {
  if (typeof fetch === 'undefined' || !gateway) return [];
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller?.abort();
      resolve(null);
    }, timeoutMs);
  });
  try {
    const read = (async () => {
      const res = await fetch(`${gateway}/staking/featured`, {
        headers: gatewayHeaders(undefined, gateway),
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) return [];
      return parseFeaturedPools(await res.json());
    })();
    // The race also bounds a body that stalls after the headers arrived.
    return (await Promise.race([read, timedOut])) ?? [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
