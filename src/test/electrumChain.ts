// What a test's server answers when a client asks which chain it holds: a header, whose bytes 4..36 are the
// hash of the block before it.
import { networkFor, type ChainId } from '../services/chain/chainParams';

/** A header built on the block `hash`, written as blockchain.block.header gives it. */
export const headerAfter = (hash: string): string => `00000020${hash.match(/../g)!.reverse().join('')}${'0'.repeat(88)}`;

/** The header at `height` (the one after the chain's first block, or after its split) as `chain`'s own
 *  server has it. */
export function chainHeader(chain: ChainId | 'mainnet', height: number): string {
  const net = networkFor(chain as ChainId);
  return headerAfter(net.splitBlock && height === net.splitBlock.height + 1 ? net.splitBlock.hash : net.genesisHash);
}

/** For a fake socket whose test is about something else: answers the chain question by itself, as an Evrmore
 *  server does. True when `data` was that question. */
export function answeredChain(data: string, reply: (frame: string) => void): boolean {
  const { id, method, params } = JSON.parse(data);
  if (method !== 'blockchain.block.header') return false;
  queueMicrotask(() => reply(JSON.stringify({ jsonrpc: '2.0', id, result: chainHeader('mainnet', params[0]) })));
  return true;
}
