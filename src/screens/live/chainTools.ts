// The tools only some chains have (what an asset chain can do beyond sending
// and receiving), as one list. Each row says which chains it is for, and Home
// shows the way to the page only on a chain that has a row, so no other wallet
// sees any of it. A row that needs the relay is there only where the relay
// answers, which is the Android app.
//
// To add a tool: write its screen, then add its row to CHAIN_TOOLS.

import type { ComponentType } from 'react';
import { Coins, Users, type LucideIcon } from 'lucide-react';
import { activeChainTarget, activeFamily } from '../../store/liveStore';
import { evmChainKeyOf } from '../../store/evmChains';
import { networkFor, type ChainId } from '../../services/chain/chainParams';
import { reachesRelay } from '#platform-native';
import { LiveMintAsset } from './LiveMintAsset';
import { LiveSharedWallets } from './safe/LiveSharedWallets';
import { MINT_CHAINS } from './mintAsset';

export interface ChainToolProps {
  /** Back to the list of tools. */
  onBack(): void;
}

export interface ChainTool {
  id: string;
  /** What the row says: the tool's name, and one line on what it does. */
  title: string;
  desc: string;
  icon: LucideIcon;
  /** The chains it is offered on. */
  chains: readonly ChainId[];
  /** The EVM networks it is offered on too, by chain key. */
  evmChains?: readonly string[];
  /** It works through the relay, so it is offered only where the relay answers. */
  needsRelay?: boolean;
  screen: ComponentType<ChainToolProps>;
}

export const CHAIN_TOOLS: ChainTool[] = [
  {
    id: 'mint',
    title: 'Create an asset',
    desc: 'A token of your own, under a name you choose',
    icon: Coins,
    chains: MINT_CHAINS,
    screen: LiveMintAsset,
  },
  {
    id: 'safes',
    title: 'Shared wallets',
    desc: 'Several people must sign to spend',
    icon: Users,
    chains: [],
    // The keys of SAFE_CHAINS (services/chain/evm/safe.ts), which a build without the EVM engine may not import: a test holds them equal.
    evmChains: ['base', 'ethereum', 'bsc', 'avalanche', 'robinhood'],
    screen: LiveSharedWallets,
  },
];

/** The tools of the chain on screen that work here: none on any other chain or wallet family. */
export function activeChainTools(): readonly ChainTool[] {
  if (activeFamily() === 'evm') {
    const key = evmChainKeyOf(activeChainTarget());
    return CHAIN_TOOLS.filter((tool) => key !== null && tool.evmChains?.includes(key) && (!tool.needsRelay || reachesRelay));
  }
  if (activeFamily() !== 'utxo') return [];
  const { chainId } = networkFor(activeChainTarget() as ChainId);
  return CHAIN_TOOLS.filter((tool) => tool.chains.includes(chainId) && (!tool.needsRelay || reachesRelay));
}
