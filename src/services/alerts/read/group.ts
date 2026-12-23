// A shared wallet (multisig) on Evrmore: of the payments the relay lists for it, those that wait for this wallet's
// signature. The relay takes anything from anyone, so nothing it says is believed: a signature counts once it
// verifies, and a payment as the engine reads it from its own bytes and the transactions it spends.
//
// One counts when another member has signed it (anyone can post one, only a member can sign it), the screen's rule
// says it waits for this wallet (waitsForKey), the engine can read it and its coins are unspent. A server that does
// not answer says nothing of any of them: the read fails.

import { networkFor, type ChainId } from '../../chain/chainParams';
import { electrumGetRawTx } from '../../chain/electrumClient';
import type { ElectrumClient } from '../../chain/electrumTypes';
import { readGroupRecord, relayChain, reviewFromChain, signersOf, spentCoins, waitsForKey, type Group } from '../../chain/multisig';
import type { RelayProposal } from '../../chain/satoriRelay';
import { saysNoSuchTransaction } from '../../chain/unansweredSend';
import { untold, type AccountState } from '../rule';
import type { WatchAccount } from '../watch';
import type { Read, ReadContext } from './types';

class Unanswered extends Error {}

export async function readGroup(
  account: WatchAccount,
  state: AccountState | undefined,
  client: ElectrumClient,
  proposals: (pubkeys: string[]) => Promise<RelayProposal[]>,
  ctx: ReadContext,
): Promise<Read> {
  const net = networkFor(account.chain as ChainId);
  const { threshold, pubkeys, myKeys, answered = {} } = account.group!;
  const listed = await ctx.first(proposals(myKeys));
  const address = account.addresses[0];
  const record = { blockchain: relayChain(net), p2shAddress: address, threshold, participantPubkeys: pubkeys };
  const known = readGroupRecord(record, myKeys, net);
  const byId = new Map(listed.filter((p) => p.p2shAddress === address).map((p) => [p.id, p]));

  const previousOf = async (id: string) => {
    try {
      if (!client.isConnected()) await client.connect();
      return await electrumGetRawTx(client, id);
    } catch (err) {
      if (saysNoSuchTransaction(err)) return null;
      throw new Unanswered();
    }
  };

  const waits = async (group: Group, p: RelayProposal): Promise<boolean> => {
    let review;
    try {
      // Asked of the payment's own bytes first: the chain is asked nothing of one that cannot count.
      const signers = signersOf(group, p);
      if (!signers.some((key) => !myKeys.includes(key))) return false;
      if (!waitsForKey(group, signers, [...p.rejectorPubkeys, ...(answered[p.id] ?? [])], myKeys)) return false;
      review = await reviewFromChain(group, p, previousOf, net);
    } catch (err) {
      if (err instanceof Unanswered) throw err;
      // Refused by the engine: it cannot be signed, so it waits for nobody.
      return false;
    }
    return (await spentCoins(client, review)).length === 0;
  };

  const ids: string[] = [];
  if (known?.kind === 'group') {
    for (const id of untold(state, [...byId.keys()])) if (await waits(known.group, byId.get(id)!)) ids.push(id);
  }
  return { reading: { kind: 'waiting', ids }, words: { chainName: net.displayName, coin: net.ticker } };
}
