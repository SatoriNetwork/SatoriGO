// Multicall3: many reads in one eth_call. A module of its own because the iPhone
// app has the reads and not the swap (uniswapV3.off.ts).

import { WORD_HEX, addressWord, bytesTail, strip, uintWord, words } from './abi';

/** The standard contract that runs many reads in one eth_call, at this one address
 *  on every chain the wallet swaps on (scripts/uniswap-probe.ts checks the code is
 *  there). READ ONLY: the wallet never sends a transaction to it, so it can never
 *  hold an allowance or move anything. */
export const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';

/** aggregate3((address,bool,bytes)[]), proven against its signature in multicall3.test.ts. */
export const AGGREGATE3_SELECTOR = '0x82ad56cb';

/** eth_call data for Multicall3.aggregate3: every call is allowed to fail, so
 *  one that fails does not lose the other answers. */
export function encodeAggregate3(calls: ReadonlyArray<{ to: string; data: string }>): string {
  const tuples = calls.map(
    (call) => addressWord(call.to, 'target') + uintWord(1n) + uintWord(96n) + bytesTail(strip(call.data)),
  );
  let offset = calls.length * 32;
  let heads = '';
  for (const tuple of tuples) {
    heads += uintWord(BigInt(offset));
    offset += tuple.length / 2;
  }
  return AGGREGATE3_SELECTOR + uintWord(32n) + uintWord(BigInt(calls.length)) + heads + tuples.join('');
}

/** aggregate3's answers in call order: the return data of each call, or null
 *  for one that failed. Throws unless there are exactly `count` of them and
 *  every one lies inside the data. */
export function decodeAggregate3(returnData: unknown, count: number): Array<string | null> {
  const body = words(returnData, 2, 'aggregate3 result');
  const size = body.length / 2;
  const at = (byte: number): number => {
    if (!Number.isInteger(byte) || byte < 0 || byte + 32 > size) throw new Error('multicall3: aggregate3 result is malformed');
    const value = BigInt(`0x${body.slice(byte * 2, byte * 2 + WORD_HEX)}`);
    if (value > BigInt(size)) throw new Error('multicall3: aggregate3 result is malformed');
    return Number(value);
  };
  const array = at(0);
  if (at(array) !== count) throw new Error('multicall3: aggregate3 answered a different number of calls');
  const start = array + 32;
  const out: Array<string | null> = [];
  for (let i = 0; i < count; i++) {
    const tuple = start + at(start + i * 32);
    const success = at(tuple);
    const data = tuple + at(tuple + 32);
    const length = at(data);
    if (data + 32 + length > size) throw new Error('multicall3: aggregate3 result is malformed');
    out.push(success === 1 ? `0x${body.slice((data + 32) * 2, (data + 32 + length) * 2)}` : null);
  }
  return out;
}
