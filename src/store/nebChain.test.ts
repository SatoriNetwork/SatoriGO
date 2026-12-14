import { describe, it, expect } from 'vitest';
import { NEB_TARGET, isNebChainTarget, NEB_CHAIN, NEB_HOMEPAGE, nebExplorerTxUrl } from './nebChain';

describe('NEB_TARGET / isNebChainTarget', () => {
  it('is the fixed target string', () => {
    expect(NEB_TARGET).toBe('neb:mainnet');
  });
  it('recognises only the exact target', () => {
    expect(isNebChainTarget('neb:mainnet')).toBe(true);
    expect(isNebChainTarget('tao:mainnet')).toBe(false);
    expect(isNebChainTarget('neb:testnet')).toBe(false);
    expect(isNebChainTarget(undefined)).toBe(false);
    expect(isNebChainTarget(null)).toBe(false);
    expect(isNebChainTarget('')).toBe(false);
  });
});

describe('NEB_CHAIN', () => {
  it('carries the design constants', () => {
    expect(NEB_CHAIN.key).toBe('neb');
    expect(NEB_CHAIN.displayName).toBe('NEB');
    expect(NEB_CHAIN.nativeTicker).toBe('NEB');
    expect(NEB_CHAIN.nativeDecimals).toBe(8);
    expect(NEB_CHAIN.homepage).toBe(NEB_HOMEPAGE);
    expect(NEB_HOMEPAGE).toBe('https://neuralenginebyte.org');
    expect(NEB_CHAIN.explorerTxUrl).toBeNull();
    expect(NEB_CHAIN.nodeSets).toEqual(['main']);
    expect(NEB_CHAIN.defaultNodeSet).toBe('main');
    expect(NEB_CHAIN.young).toBe(true);
    expect(NEB_CHAIN.recentlyAdded).toBe(true);
  });
  it('has no explorer link until one is confirmed', () => {
    expect(nebExplorerTxUrl('abc')).toBeNull();
  });
});
