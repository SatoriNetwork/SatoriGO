// The ABI words the EVM encoders and decoders are made of, as hex. Used inside
// this folder only, so index.ts does not export them.

import { isEvmAddress } from './keys';

export const WORD_HEX = 64;

export function uintWord(value: bigint): string {
  if (value < 0n || value >= 1n << 256n) throw new Error('abi: value does not fit uint256');
  return value.toString(16).padStart(WORD_HEX, '0');
}

export function addressHex(value: string, label: string): string {
  if (!isEvmAddress(value)) throw new Error(`abi: ${label} is not an address`);
  return value.slice(2).toLowerCase();
}

export function addressWord(value: string, label: string): string {
  return addressHex(value, label).padStart(WORD_HEX, '0');
}

/** ABI `bytes`: a length word, then the bytes right-padded to a whole word. */
export function bytesTail(hex: string): string {
  const length = hex.length / 2;
  return uintWord(BigInt(length)) + hex.padEnd(Math.ceil(length / 32) * WORD_HEX, '0');
}

export function strip(hex: string): string {
  return hex.startsWith('0x') ? hex.slice(2) : hex;
}

export function words(returnData: unknown, atLeast: number, label: string): string {
  if (typeof returnData !== 'string' || !/^0x[0-9a-fA-F]*$/.test(returnData)) {
    throw new Error(`abi: ${label} is not hex`);
  }
  const body = returnData.slice(2);
  if (body.length < atLeast * WORD_HEX) throw new Error(`abi: ${label} is too short`);
  return body;
}
