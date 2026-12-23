// LiveWalletService.satoriDerivedKeys(): the Satori site's two keys for the OPEN account, by the
// site's rule (../satoriPage/derivedKeys.ts, where the vector is). Only the pair leaves the
// service, and the private key it was made from is zeroed. A single key, words with a passphrase
// and a second account each have their own pair.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hexToBytes } from '@noble/hashes/utils';

vi.mock('./engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./engine')>();
  return { ...actual, loadEvmModules: async () => await import('./evm') };
});

/** The private keys the service handed to the derivation, as the very buffers it made. */
const handed: Uint8Array[] = [];
const copies: Uint8Array[] = [];
vi.mock('../satoriPage/derivedKeys', async (importOriginal) => {
  const real = await importOriginal<typeof import('../satoriPage/derivedKeys')>();
  return {
    derivedKeysOf: (privateKey: Uint8Array) => {
      handed.push(privateKey);
      copies.push(privateKey.slice());
      return real.derivedKeysOf(privateKey);
    },
  };
});

import { LiveWalletService } from './liveWallet';
import { MemoryStorageAdapter, setStorageForTests } from '../storage';
import type { ElectrumClient } from './electrumTypes';

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PRIVATE_KEY_0 = '1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727';
const PAIR_0 = {
  alias: '2659fd5925c4c94454eae5a9ec5cdc523d1bd6f841f321b6ca351fd678fd15a1',
  nostr: '17f289682721f8d486995246a0b49569f70d33c921327f7f2870bf3edb24a1aa',
};
const PW = 'password123';

const offlineClient = {
  connect: async () => {},
  isConnected: () => false,
  endpoint: () => 'wss://fake',
  close: () => {},
  request: async () => {
    throw new Error('no network in unit tests');
  },
  setPoolChain: () => {},
} as unknown as ElectrumClient;

/** What the pair is by the rule, from the key the wallet itself shows for the open account. */
async function pairOfRevealed(svc: LiveWalletService) {
  const { derivedKeysOf } = await vi.importActual<typeof import('../satoriPage/derivedKeys')>('../satoriPage/derivedKeys');
  const hex = (await svc.revealPrivateKeyWif(PW))!;
  return derivedKeysOf(hexToBytes(hex.replace(/^0x/, '')));
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  handed.length = 0;
  copies.length = 0;
});

describe('the Satori keys of the open account', () => {
  it("are the pair of that account's private key, which is zeroed and not part of the answer", async () => {
    const svc = new LiveWalletService(offlineClient);
    await svc.import(WORDS, PW, 'mainnet', undefined, '', { family: 'evm' });
    expect(svc.satoriDerivedKeys()).toEqual(PAIR_0); // toEqual: the two and nothing else
    expect(copies).toEqual([hexToBytes(PRIVATE_KEY_0)]);
    expect(handed[0].every((b) => b === 0)).toBe(true);
    // The wallet's own copy is untouched: the same again.
    expect(svc.satoriDerivedKeys()).toEqual(PAIR_0);
  }, 30_000);

  it('a single key is that key, and stays whole in the wallet', async () => {
    const svc = new LiveWalletService(offlineClient);
    await svc.importPrivateKey(`0x${PRIVATE_KEY_0}`, PW, 'mainnet', 'One key', { family: 'evm' });
    expect(svc.satoriDerivedKeys()).toEqual(PAIR_0);
    expect(handed[0].every((b) => b === 0)).toBe(true);
    expect(svc.satoriDerivedKeys()).toEqual(PAIR_0);
  }, 30_000);

  it('a second account has its own pair', async () => {
    const svc = new LiveWalletService(offlineClient);
    await svc.import(WORDS, PW, 'mainnet', undefined, '', { family: 'evm' });
    const second = await svc.addEvmAccount('Account 2');
    await svc.switchWallet(second.id);
    const pair = svc.satoriDerivedKeys();
    expect(pair).toEqual(await pairOfRevealed(svc));
    expect(pair.alias).not.toBe(PAIR_0.alias);
    expect(pair.nostr).not.toBe(PAIR_0.nostr);
  }, 60_000);

  it('words with a passphrase have their own pair', async () => {
    const svc = new LiveWalletService(offlineClient);
    await svc.import(WORDS, PW, 'mainnet', undefined, 'TREZOR', { family: 'evm' });
    const pair = svc.satoriDerivedKeys();
    expect(pair).toEqual(await pairOfRevealed(svc));
    expect(pair.alias).not.toBe(PAIR_0.alias);
  }, 60_000);

  it('are not given by a locked wallet, nor for an account that is not EVM', async () => {
    const svc = new LiveWalletService(offlineClient);
    await svc.import(WORDS, PW, 'mainnet', undefined, '', { family: 'evm' });
    svc.lock();
    expect(() => svc.satoriDerivedKeys()).toThrow(/locked/);
    await svc.import(WORDS, PW, 'mainnet', 'Evrmore');
    expect(() => svc.satoriDerivedKeys()).toThrow('not-an-evm-wallet');
    expect(handed).toEqual([]);
  }, 60_000);
});
