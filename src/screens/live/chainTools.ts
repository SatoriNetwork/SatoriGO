// The tools only some chains have (what an asset chain can do beyond sending
// and receiving), as one list. Home shows the way to it only on a chain that
// has them and only while the list has a row, so no other wallet sees any of it.
//
// To add a tool: write its screen, then add its row to CHAIN_TOOLS.

import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';
import { activeChainTarget, activeFamily } from '../../store/liveStore';
import { networkFor, type ChainId } from '../../services/chain/chainParams';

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
  screen: ComponentType<ChainToolProps>;
}

export const CHAIN_TOOLS: ChainTool[] = [];

const TOOL_CHAINS: readonly ChainId[] = ['evrmore-mainnet', 'evrmore-testnet', 'ravencoin-mainnet'];

/** The tools of the chain on screen: none on any other chain or wallet family. */
export function activeChainTools(): readonly ChainTool[] {
  if (activeFamily() !== 'utxo') return [];
  const { chainId } = networkFor(activeChainTarget() as ChainId);
  return TOOL_CHAINS.includes(chainId) ? CHAIN_TOOLS : [];
}
