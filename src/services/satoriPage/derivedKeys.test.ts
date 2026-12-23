// The Satori site's two keys for an account (derivedKeys.ts), pinned by one vector made with the
// site's own code (satori src/keys/derive.js, keysFromWallet), which the site's tests hold too.
// The private key is the first account of BIP-39's test words ("abandon" eleven times, "about"),
// published and worthless.

import { describe, expect, it, vi } from 'vitest';
import { HDKey } from '@scure/bip32';
import { hexToBytes } from '@noble/hashes/utils';
import { derivedKeysOf } from './derivedKeys';

const seeds: Uint8Array[] = [];
vi.mock('@scure/bip39', async (importOriginal) => {
  const real = await importOriginal<typeof import('@scure/bip39')>();
  return {
    ...real,
    mnemonicToSeedSync: (...args: Parameters<typeof real.mnemonicToSeedSync>) => {
      const seed = real.mnemonicToSeedSync(...args);
      seeds.push(seed);
      return seed;
    },
  };
});

const PRIVATE_KEY = '1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727';
const PAIR = {
  alias: '2659fd5925c4c94454eae5a9ec5cdc523d1bd6f841f321b6ca351fd678fd15a1',
  nostr: '17f289682721f8d486995246a0b49569f70d33c921327f7f2870bf3edb24a1aa',
};

describe('the keys the Satori site asks its wallet for', () => {
  it("are the ones the site makes itself for the same private key", () => {
    expect(derivedKeysOf(hexToBytes(PRIVATE_KEY))).toEqual(PAIR);
  });

  it('leave the key they were made from as it was: it is the caller’s to zero', () => {
    const key = hexToBytes(PRIVATE_KEY);
    derivedKeysOf(key);
    expect(key).toEqual(hexToBytes(PRIVATE_KEY));
  });

  it('leave nothing behind in the bytes made on the way: the seed, the master and both keys', () => {
    const made: Uint8Array[] = [];
    const nodes: HDKey[] = [];
    const keep = (node: HDKey) => {
      nodes.push(node);
      made.push(node.privateKey!);
      return node;
    };
    const fromMasterSeed = HDKey.fromMasterSeed.bind(HDKey);
    const derive = HDKey.prototype.derive;
    const master = vi.spyOn(HDKey, 'fromMasterSeed').mockImplementation((seed, versions) => keep(fromMasterSeed(seed, versions)));
    const child = vi.spyOn(HDKey.prototype, 'derive').mockImplementation(function (this: HDKey, path: string) {
      return keep(derive.call(this, path));
    });
    seeds.length = 0;
    try {
      derivedKeysOf(hexToBytes(PRIVATE_KEY));
    } finally {
      master.mockRestore();
      child.mockRestore();
    }
    expect(seeds).toHaveLength(1);
    expect(made).toHaveLength(3); // the master, the alias, the Nostr key
    for (const bytes of [...seeds, ...made]) expect(bytes.every((b) => b === 0)).toBe(true);
    for (const node of nodes) expect(node.privateKey).toBeNull();
  });
});
