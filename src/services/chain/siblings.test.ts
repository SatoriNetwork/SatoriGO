import { describe, expect, it } from 'vitest';
import { BITCOIN_MAINNET, EVRMORE_MAINNET, RAVENCOIN_MAINNET, type EvrmoreNetwork } from './chainParams';
import { deriveAddress, mnemonicToSeed } from './keys';
import { sameWordsByAddress, siblingName, withoutChainTag } from './siblings';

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
    expect(sameWordsByAddress(evrmore, await wallet(WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet'))).toBe(true);
    expect(sameWordsByAddress(evrmore, await wallet(OTHER_WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet'))).toBe(false);
    expect(sameWordsByAddress(await wallet(OTHER_WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet'), evrmore)).toBe(false);
  });

  it('cannot tell where the two do not come from the same path', async () => {
    const evrmore = await wallet(WORDS, EVRMORE_MAINNET, 'mainnet');
    const ravencoin = await wallet(WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet');
    // Another coin type, and another account of the same words.
    expect(sameWordsByAddress(evrmore, await wallet(WORDS, BITCOIN_MAINNET, 'bitcoin-mainnet'))).toBeNull();
    expect(sameWordsByAddress(evrmore, await wallet(WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet', 1))).toBeNull();
    // A single key, another kind of chain, an address not kept or not an address.
    expect(sameWordsByAddress(evrmore, { ...ravencoin, kind: 'pk' })).toBeNull();
    expect(sameWordsByAddress(evrmore, { ...ravencoin, family: 'evm' })).toBeNull();
    expect(sameWordsByAddress(evrmore, { ...ravencoin, address: '' })).toBeNull();
    expect(sameWordsByAddress(evrmore, { ...ravencoin, address: 'not an address' })).toBeNull();
  });

  it('tells two further accounts of the words as it tells the first', async () => {
    const second = await wallet(WORDS, EVRMORE_MAINNET, 'mainnet', 1);
    expect(sameWordsByAddress(second, await wallet(WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet', 1))).toBe(true);
    expect(sameWordsByAddress(second, await wallet(OTHER_WORDS, RAVENCOIN_MAINNET, 'ravencoin-mainnet', 1))).toBe(false);
  });
});
