import { describe, expect, it } from 'vitest';
import { BITCOIN_MAINNET, EVRMORE_MAINNET, RAVENCOIN_MAINNET, type EvrmoreNetwork } from './chainParams';
import { deriveAddress, mnemonicToSeed, privateKeyToDerived } from './keys';
import { sameSecretByAddress, secretMark, siblingName, withoutChainTag } from './siblings';

// Two of BIP39's own test vectors.
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

async function wallet(words: string, net: EvrmoreNetwork, network: string, account = 0) {
  const address = deriveAddress(await mnemonicToSeed(words), net, account, 0, 0).address;
  return { kind: 'seed', network, address, ...(account ? { account } : {}) };
}

describe("a sibling's name", () => {
  it('is the name with the chain after it, and comes off again', () => {
    expect(siblingName('Savings', 'Ravencoin')).toBe('Savings (Ravencoin)');
    expect(withoutChainTag('Savings (Ravencoin)', ['Ravencoin', 'RVN'])).toBe('Savings');
    expect(withoutChainTag('Savings (rvn)', ['Ravencoin', 'RVN'])).toBe('Savings');
  });

  it("leaves a name that only looks like one: another chain's, the person's own brackets, the tag alone", () => {
    expect(withoutChainTag('Savings (Ravencoin)', ['Evrmore', 'EVR'])).toBe('Savings (Ravencoin)');
    expect(withoutChainTag('Savings (old)', ['Ravencoin'])).toBe('Savings (old)');
    expect(withoutChainTag(' (Ravencoin)', ['Ravencoin'])).toBe(' (Ravencoin)');
  });
});

describe('the same words, told by two addresses', () => {
  it('yes for the words on Evrmore and on Ravencoin, no for other words there', async () => {
    const evrmore = await wallet(WORDS, EVRMORE_MAINNET, 'mainnet');
    expect(sameSecretByAddress(evrmore, await wallet(WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet'))).toBe(true);
    expect(sameSecretByAddress(evrmore, await wallet(OTHER_WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet'))).toBe(false);
    expect(sameSecretByAddress(await wallet(OTHER_WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet'), evrmore)).toBe(false);
  });

  it('cannot tell where the two do not come from the same path', async () => {
    const evrmore = await wallet(WORDS, EVRMORE_MAINNET, 'mainnet');
    const ravencoin = await wallet(WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet');
    // Another coin type, and another account of the same words.
    expect(sameSecretByAddress(evrmore, await wallet(WORDS, BITCOIN_MAINNET, 'bitcoin-mainnet'))).toBeNull();
    expect(sameSecretByAddress(evrmore, await wallet(WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet', 1))).toBeNull();
    // Another kind of chain, an address not kept or not an address.
    expect(sameSecretByAddress(evrmore, { ...ravencoin, family: 'evm' })).toBeNull();
    expect(sameSecretByAddress(evrmore, { ...ravencoin, address: '' })).toBeNull();
    expect(sameSecretByAddress(evrmore, { ...ravencoin, address: 'not an address' })).toBeNull();
  });

  it('tells two further accounts of the words as it tells the first', async () => {
    const second = await wallet(WORDS, EVRMORE_MAINNET, 'mainnet', 1);
    expect(sameSecretByAddress(second, await wallet(WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet', 1))).toBe(true);
    expect(sameSecretByAddress(second, await wallet(OTHER_WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet', 1))).toBe(false);
  });
});

// Two keys made up for these tests.
const KEY = Uint8Array.from({ length: 32 }, (_, i) => 0x51 + 3 * i);
const OTHER_KEY = Uint8Array.from({ length: 32 }, (_, i) => 0x17 + 5 * i);
const single = (key: Uint8Array, net: EvrmoreNetwork, network: string, compressed = true) => ({
  kind: 'pk',
  network,
  address: privateKeyToDerived(key, net, compressed).address,
});

describe('the same single key, told by two addresses', () => {
  it('yes for the key on Evrmore and on Ravencoin, no for another key there', () => {
    const evrmore = single(KEY, EVRMORE_MAINNET, 'mainnet');
    expect(sameSecretByAddress(evrmore, single(KEY, RAVENCOIN_MAINNET, 'ravencoin-mainnet'))).toBe(true);
    expect(sameSecretByAddress(single(KEY, RAVENCOIN_MAINNET, 'ravencoin-mainnet'), evrmore)).toBe(true);
    expect(sameSecretByAddress(evrmore, single(OTHER_KEY, RAVENCOIN_MAINNET, 'ravencoin-mainnet'))).toBe(false);
  });

  it('a key uncompressed is itself there, and is not the same key compressed', () => {
    const evrmore = single(KEY, EVRMORE_MAINNET, 'mainnet', false);
    expect(sameSecretByAddress(evrmore, single(KEY, RAVENCOIN_MAINNET, 'ravencoin-mainnet', false))).toBe(true);
    expect(sameSecretByAddress(evrmore, single(KEY, RAVENCOIN_MAINNET, 'ravencoin-mainnet'))).toBe(false);
  });

  it('tells it on a chain whose addresses have the other form too', () => {
    const evrmore = single(KEY, EVRMORE_MAINNET, 'mainnet');
    expect(single(KEY, BITCOIN_MAINNET, 'bitcoin-mainnet').address.startsWith('bc1q')).toBe(true);
    expect(sameSecretByAddress(evrmore, single(KEY, BITCOIN_MAINNET, 'bitcoin-mainnet'))).toBe(true);
    expect(sameSecretByAddress(single(OTHER_KEY, BITCOIN_MAINNET, 'bitcoin-mainnet'), evrmore)).toBe(false);
  });

  it("is never a wallet of words, at the words' first address either", async () => {
    const words = await wallet(WORDS, EVRMORE_MAINNET, 'mainnet');
    const there = await wallet(WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet');
    for (const theirs of [words, there]) {
      expect(sameSecretByAddress({ ...words, kind: 'pk' }, theirs)).toBe(false);
      expect(sameSecretByAddress(theirs, { ...there, kind: 'pk' })).toBe(false);
    }
  });

  it('cannot tell from an address that is not a key on its chain, or not kept, or on another kind of chain', () => {
    const evrmore = single(KEY, EVRMORE_MAINNET, 'mainnet');
    const ravencoin = single(KEY, RAVENCOIN_MAINNET, 'ravencoin-mainnet');
    expect(sameSecretByAddress(evrmore, { ...ravencoin, network: 'mainnet' })).toBeNull();
    expect(sameSecretByAddress(evrmore, { ...ravencoin, address: '' })).toBeNull();
    expect(sameSecretByAddress(evrmore, { ...ravencoin, address: 'not an address' })).toBeNull();
    expect(sameSecretByAddress(evrmore, { ...ravencoin, family: 'evm' })).toBeNull();
  });
});

describe('an address already read', () => {
  it('is not answered for an entry that has another by now, the same object written to', async () => {
    const words = await wallet(WORDS, EVRMORE_MAINNET, 'mainnet');
    const there = await wallet(WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet');
    const key = single(KEY, EVRMORE_MAINNET, 'mainnet');
    const its = single(KEY, RAVENCOIN_MAINNET, 'ravencoin-mainnet');
    expect([sameSecretByAddress(words, there), sameSecretByAddress(key, its)]).toEqual([true, true]);
    there.address = (await wallet(OTHER_WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet')).address;
    expect(sameSecretByAddress(words, there)).toBe(false);
    its.network = 'mainnet'; // a Ravencoin address is no Evrmore one
    expect(sameSecretByAddress(key, its)).toBeNull();
  });

  it('is read again for the same address and network under another kind, account or family', async () => {
    const words = await wallet(WORDS, EVRMORE_MAINNET, 'mainnet');
    const first = secretMark(words);
    expect(first).toContain("m/44'/175'/0'/0/0 ");
    expect(secretMark({ ...words, kind: 'pk' })).toMatch(/^pk /);
    expect(secretMark({ ...words, account: 1 })).toContain("m/44'/175'/1'/0/0 ");
    expect(secretMark({ ...words, family: 'evm' })).toBeNull();
    expect(secretMark(words)).toBe(first);
  });

  it('tells nothing the second time either, where it cannot be read: two alike are not thereby one', () => {
    for (const kind of ['seed', 'pk']) {
      const damaged = { kind, network: 'mainnet', address: 'not an address' };
      const alike = { ...damaged };
      expect([sameSecretByAddress(damaged, alike), sameSecretByAddress(damaged, alike)]).toEqual([null, null]);
      expect([secretMark(damaged), secretMark(damaged)]).toEqual([null, null]);
    }
  });
});

