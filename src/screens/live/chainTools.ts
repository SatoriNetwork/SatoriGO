// The tools only some chains have (what an asset chain can do beyond sending
// and receiving), as one list. Each row says which chains it is for, and Home
// shows the way to the page only on a chain that has a row, so no other wallet
// sees any of it.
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
  /** The chains it is offered on. */
  chains: readonly ChainId[];
  screen: ComponentType<ChainToolProps>;
}

export const CHAIN_TOOLS: ChainTool[] = [];

/** The tools of the chain on screen: none on any other chain or wallet family. */
export function activeChainTools(): readonly ChainTool[] {
  if (activeFamily() !== 'utxo') return [];
  const { chainId } = networkFor(activeChainTarget() as ChainId);
  return CHAIN_TOOLS.filter((tool) => tool.chains.includes(chainId));
}
