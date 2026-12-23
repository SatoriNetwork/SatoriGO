// Bringing SATORI off the keys of old Evrmore addresses: the calldata of its three transactions,
// all of them sent and paid by the open account, and the permit each key signs for its own.
//
//   claimAirdropForMany(users)       mints to each user what the airdrop owes it, and to nobody else
//   permit(owner, spender, value..)  ERC-2612: the owner's signature lets `spender` take `value`
//   transferFrom(owner, to, value)   takes it
//
// The permit's domain is made here, from the token's own address and Base's chain id. A node or a
// server that named another would have a key sign for another contract.

import { hexToBytes } from '@noble/hashes/utils';
import { SATORI_BASE_TOKEN } from '../../assetNotes';
import { addressWord, strip, uintWord } from './abi';
import type { TypedData } from './typedData';

/** Pinned, and proven against selector(<signature>) in satoriSweep.test.ts. */
export const SATORI_SWEEP_SELECTORS = Object.freeze({
  claimAirdropForMany: '0xe4174832', // claimAirdropForMany(address[])
  permit: '0xd505accf', // permit(address,address,uint256,uint256,uint8,bytes32,bytes32)
  transferFrom: '0x23b872dd', // transferFrom(address,address,uint256)
  nonces: '0x7ecebe00', // nonces(address)
  hasParticipated: '0xb4fb3ee3', // hasParticipated(address)
  getCurrentBlockTimestamp: '0x0f28c97d', // getCurrentBlockTimestamp(), on Multicall3
});

const BASE_CHAIN_ID = 8453;
/** r, s and v, in hex. */
const SIGNATURE_RE = /^0x[0-9a-fA-F]{128}(1b|1c)$/;

/** What a key agrees to, but for who may take it: signSatoriPermit fills that in. */
export interface SatoriPermit {
  owner: string;
  value: bigint;
  /** The token's own count of the owner's permits. */
  nonce: bigint;
  /** Seconds, by the chain's clock. */
  deadline: bigint;
}

export function satoriPermitTypedData(spender: string, permit: SatoriPermit): TypedData {
  return {
    types: {
      Permit: [
        { name: 'owner', type: 'address' },
        { name: 'spender', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
      ],
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
    },
    primaryType: 'Permit',
    domain: { name: 'Satori', version: '1', chainId: BASE_CHAIN_ID, verifyingContract: SATORI_BASE_TOKEN },
    message: { owner: permit.owner, spender, value: permit.value, nonce: permit.nonce, deadline: permit.deadline },
  };
}

const call = (selector: string, ...parts: string[]): Uint8Array => hexToBytes(selector.slice(2) + parts.join(''));

export function encodeClaimAirdropForMany(users: readonly string[]): Uint8Array {
  return call(
    SATORI_SWEEP_SELECTORS.claimAirdropForMany,
    uintWord(32n),
    uintWord(BigInt(users.length)),
    ...users.map((user) => addressWord(user, 'user')),
  );
}

export function encodeSatoriPermit(spender: string, permit: SatoriPermit, signature: string): Uint8Array {
  if (!SIGNATURE_RE.test(signature)) throw new Error('satoriSweep: not a 65-byte signature');
  const rsv = strip(signature);
  return call(
    SATORI_SWEEP_SELECTORS.permit,
    addressWord(permit.owner, 'owner'),
    addressWord(spender, 'spender'),
    uintWord(permit.value),
    uintWord(permit.deadline),
    uintWord(BigInt(`0x${rsv.slice(128)}`)),
    rsv.slice(0, 128),
  );
}

export function encodeTransferFrom(owner: string, to: string, value: bigint): Uint8Array {
  return call(SATORI_SWEEP_SELECTORS.transferFrom, addressWord(owner, 'owner'), addressWord(to, 'to'), uintWord(value));
}

export const encodePermitNonces = (owner: string): string => SATORI_SWEEP_SELECTORS.nonces + addressWord(owner, 'owner');

/** Whether an address has staked or predicted: the token then reports its every receipt to the hub. */
export const encodeHasParticipated = (user: string): string => SATORI_SWEEP_SELECTORS.hasParticipated + addressWord(user, 'user');
