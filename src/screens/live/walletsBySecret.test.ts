import { describe, expect, it } from 'vitest';
import type { WalletSummary } from '../../services/chain/liveWallet';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import { pubkeyToP2pkhAddress } from '../../services/chain/keys';
import { walletsBySecret } from './walletsBySecret';

/** Wallet `i` of words as the list holds it: on Evrmore and on Ravencoin, both paid to one key. */
function onBoth(i: number): WalletSummary[] {
  // Stands for the words' public key: an address is a hash of whatever these bytes are.
  const key = new Uint8Array(33);
  new DataView(key.buffer).setUint32(1, i);
  return [EVRMORE_MAINNET, RAVENCOIN_MAINNET].map((net) => ({
    id: `${i} ${net.displayName}`,
    name: `Wallet ${i}`,
    network: net === EVRMORE_MAINNET ? 'mainnet' : 'ravencoin-mainnet',
    createdAt: i,
    active: false,
    kind: 'seed',
    address: pubkeyToP2pkhAddress(key, net),
    passwordless: false,
    family: 'utxo',
  }));
}

describe('a long list counted', () => {
  // Both screens that count wallets do so on every draw. Reading both addresses
  // again for each pair, 1000 wallets held a screen for about a minute.
  it('counts 1000 wallets of words, each on two chains, in seconds', () => {
    const wallets = Array.from({ length: 1000 }, (_, i) => onBoth(i)).flat();
    const before = process.cpuUsage();
    const counted = walletsBySecret(wallets);
    // The process's own time, not the clock's: a busy machine stretches it far less.
    const spent = process.cpuUsage(before);
    expect(counted.map((entries) => entries.map((w) => w.id))).toEqual(
      Array.from({ length: 1000 }, (_, i) => [`${i} Evrmore`, `${i} Ravencoin`]),
    );
    expect((spent.user + spent.system) / 1e6).toBeLessThan(10);
  });
});

describe('a single key held in both forms', () => {
  // Both forms have the key's one mark, and each is written down as its own WIF.
  it('is two wallets to write down, whichever entry stands first', () => {
    const [one, two] = [33, 65].map((bytes) => {
      const key = new Uint8Array(bytes).fill(1); // stands for the public key in that form
      return [EVRMORE_MAINNET, RAVENCOIN_MAINNET].map((net): WalletSummary => ({
        ...onBoth(1)[0],
        id: `${bytes} ${net.displayName}`,
        network: net === EVRMORE_MAINNET ? 'mainnet' : 'ravencoin-mainnet',
        kind: 'pk',
        seedId: 'kk',
        address: pubkeyToP2pkhAddress(key, net),
      }));
    });
    const evm: WalletSummary = { ...one[0], id: 'evm', family: 'evm', network: 'evm', address: '0x' + '1'.repeat(40) };
    const ids = (wallets: WalletSummary[]) => walletsBySecret(wallets).map((entries) => entries.map((w) => w.id));
    expect(ids([...one, ...two])).toEqual([['33 Evrmore', '33 Ravencoin'], ['65 Evrmore', '65 Ravencoin']]);
    expect(ids([evm, ...two, ...one])).toEqual([['evm', '65 Evrmore', '65 Ravencoin'], ['33 Evrmore', '33 Ravencoin']]);
  });
});
