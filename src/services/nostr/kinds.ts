// The kinds of note this wallet writes on Nostr relays, one table for everyone. All are addressable
// (NIP-01, 30000-39999): the newest one writer wrote under one `d` replaces the one before. The network
// already has 34600 to 34603, 34609, 34610 and 25050 for its own notes.

export const KIND = {
  /** A channel's payment: the payer's half-signed spend, to the one paid. */
  CHANNEL_PAYMENT: 34620,
  /** A shared wallet: its keys and how many must sign, to a member. */
  SHARED_WALLET: 34621,
  /** A shared wallet's payment waiting for signatures, to a member. */
  SHARED_PAYMENT: 34622,
  /** One member's signature on such a payment. */
  SHARED_SIGNATURE: 34623,
  /** One member's no to such a payment. */
  SHARED_NO: 34624,
} as const;

export type Kind = (typeof KIND)[keyof typeof KIND];

export const KINDS: readonly Kind[] = Object.values(KIND);

/** NIP-09: a writer takes its own notes back. */
export const DELETION = 5;
