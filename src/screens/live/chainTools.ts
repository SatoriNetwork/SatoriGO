// The tools only some chains have (what an asset chain can do beyond sending
// and receiving), as one list. Each row says which chains it is for, and Home
// shows the way to the page only on a chain that has a row, so no other wallet
// sees any of it. A row marked androidOnly is there in the Android app alone.
//
// To add a tool: write its screen, then add its row to CHAIN_TOOLS.

import type { ComponentType } from 'react';
import { Coins, HandCoins, Users, type LucideIcon } from 'lucide-react';
import { CHANNEL_CHAINS } from '../../store/channels';
import { activeChainTarget, activeFamily } from '../../store/liveStore';
import { evmChainKeyOf } from '../../store/evmChains';
import { networkFor, type ChainId } from '../../services/chain/chainParams';
import { isAndroid } from '#platform-native';
import { LiveChannels } from './LiveChannels';
import { LiveMintAsset } from './LiveMintAsset';
import { LiveSharedWallets } from './safe/LiveSharedWallets';
import { GROUP_CHAINS } from './group/groups';
import { LiveGroups } from './group/LiveGroups';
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
  /** Offered in the Android app alone, the one it is proved in. */
  androidOnly?: boolean;
  screen: ComponentType<ChainToolProps>;
}

/** What the row of a shared wallet says, whichever kind the chain has: one name on every chain. */
const SHARED_WALLETS = { title: 'Shared wallets', desc: 'Several people must sign to spend', icon: Users };

export const CHAIN_TOOLS: ChainTool[] = [
  {
    id: 'mint',
    title: 'Create an asset',
    desc: 'A token of your own, under a name you choose',
    icon: Coins,
    chains: MINT_CHAINS,
    androidOnly: true,
    screen: LiveMintAsset,
  },
  {
    id: 'safes',
    ...SHARED_WALLETS,
    chains: [],
    // The keys of SAFE_CHAINS (services/chain/evm/safe.ts), which a build without the EVM engine may not import: a test holds them equal.
    evmChains: ['base', 'ethereum', 'bsc', 'avalanche', 'robinhood'],
    androidOnly: true,
    screen: LiveSharedWallets,
  },
  {
    id: 'groups',
    ...SHARED_WALLETS,
    chains: GROUP_CHAINS,
    androidOnly: true,
    screen: LiveGroups,
  },
  {
    id: 'channels',
    title: 'Payment channels',
    desc: 'Pay someone a little at a time, or be paid that way',
    icon: HandCoins,
    chains: CHANNEL_CHAINS,
    androidOnly: true,
    screen: LiveChannels,
  },
];

/** The tools of the chain on screen that work here: none on any other chain or wallet family. */
export function activeChainTools(): readonly ChainTool[] {
  if (activeFamily() === 'evm') {
    const key = evmChainKeyOf(activeChainTarget());
    return CHAIN_TOOLS.filter((tool) => key !== null && tool.evmChains?.includes(key) && (!tool.androidOnly || isAndroid));
  }
  if (activeFamily() !== 'utxo') return [];
  const { chainId } = networkFor(activeChainTarget() as ChainId);
  return CHAIN_TOOLS.filter((tool) => tool.chains.includes(chainId) && (!tool.androidOnly || isAndroid));
}
