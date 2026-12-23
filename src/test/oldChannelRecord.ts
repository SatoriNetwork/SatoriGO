// A payment channel's record as the old version of the app writes it (its Channel.toJson), for the tests of what this one
// reads of it.

import { bytesToHex } from '@noble/hashes/utils';
import { readChannelScript, type Commitment } from '../services/chain/channel';
import type { ChainNetwork } from '../services/chain/chainParams';
import { pubkeyToAddress } from '../services/chain/keys';
import { p2shAddress } from '../services/chain/p2sh';

export interface OldChannel {
  script: Uint8Array;
  /** The lock it was made with, in days. */
  days: number;
  coins: readonly { txid: string; vout: number; value: bigint | string; height?: number }[];
  /** The newest payment on it, when there is one. */
  payment?: Commitment | null;
}

/** The record under its address, as the list it is kept in has it; `more` in place of what it would say. */
export function oldChannelRecord(net: ChainNetwork, { script, days, coins, payment }: OldChannel, more: object = {}): Record<string, object> {
  const { senderPubkey, receiverPubkey } = readChannelScript(script)!;
  return {
    [p2shAddress(script, net)]: {
      blockchain: net.chainId.replace('-', '_'),
      myRole: 'sender',
      senderPubkey: bytesToHex(senderPubkey),
      receiverPubkey: bytesToHex(receiverPubkey),
      senderAddress: pubkeyToAddress(senderPubkey, net),
      receiverAddress: pubkeyToAddress(receiverPubkey, net),
      timeoutBlocks: null,
      timeoutMinutes: days * 1440,
      utxos: coins.map(({ txid, vout, value, height }) => ({ txid, vout, valueSats: Number(value), confirmedHeight: height ?? null, symbol: null })),
      fundingTxid: null,
      fundingVout: null,
      fundingValueSats: null,
      fundingConfirmedHeight: null,
      latestCommitmentHex: payment?.partialTxHex ?? null,
      latestSenderSigsHex: payment?.senderSigs ?? null,
      offeredAmounts: {},
      remainderSats: null,
      createdAt: '2026-02-03T04:05:06.000',
      hidden: false,
      ...more,
    },
  };
}
