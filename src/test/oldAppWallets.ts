// The wallets of someone who came from the old app and said "Not now": several with no password, two of them of
// one name, one with a password of its own. In the real store over the real service. BIP39's own vectors, and a
// private key made up for the tests. The test file mocks the EVM engine in (loadEvmModules).
import { expect } from 'vitest';
import { base58check } from '@scure/base';
import { sha256 } from '@noble/hashes/sha256';
import { getStorage } from '../services/storage';
import { isVaultRecordV2, type StoredVaultRecord } from '../services/chain/vault';
import { add, enable, to, WORDS_A, WORDS_B, WORDS_C, type fresh } from './wordsStore';

export const WORDS_D = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
export const WORDS_OWN = 'ozone drill grab fiber curtain grace pudding thank cruise elder eight picnic';
export const OWN_PW = 'a password of its own';
export const WIF = base58check(sha256).encode(Uint8Array.from([0x80, ...new Uint8Array(32).fill(0x2b), 1]));

type S = Awaited<ReturnType<typeof fresh>>;

/** Two sets of words both called "Savings", a private key, an Evrmore wallet with its Ravencoin side and an EVM
 *  wallet with two accounts: none has a password. */
export async function openWallets(s: S) {
  const savingsA = await add(s, WORDS_A, 'Savings');
  const savingsB = await add(s, WORDS_B, 'Savings');
  await s().importPrivateKeyWallet(WIF, '', 'Paper', 'mainnet');
  await s().loadWallets();
  const paper = s().activeWalletId;
  const mining = await add(s, WORDS_C, 'Mining');
  const miningRvn = await enable(s, mining, 'ravencoin-mainnet');
  const base = await add(s, WORDS_D, 'Base', 'evm:base');
  await to(s, base);
  await s().addEvmAccount();
  await s().loadWallets();
  const base2 = s().activeWalletId;
  expect(base2).not.toBe(base);
  return { savingsA, savingsB, paper, mining, miningRvn, base, base2 };
}

/** One more, with a password of its own. */
export async function ownPasswordWallet(s: S, name = 'Old') {
  await s().importWallet(WORDS_OWN, OWN_PW, name, 'mainnet');
  await s().loadWallets();
  return s().activeWalletId;
}

/** From now on the phone will not write the wallet `id` under the app password: it cannot be moved. */
export function holdBack(id: string): void {
  const storage = getStorage();
  const set = storage.set.bind(storage);
  storage.set = async (key, value) => {
    const wallets = (value as { wallets?: { id: string; vault: StoredVaultRecord }[] } | null)?.wallets;
    if (wallets?.some((w) => w.id === id && isVaultRecordV2(w.vault))) throw new Error('the phone would not write it');
    await set(key, value);
  };
}

/** The record of the wallet `id` as it lies in storage. */
export async function recordOf(id: string): Promise<string> {
  const stored = await getStorage().get<{ wallets: { id: string }[] }>('liveWallets');
  return JSON.stringify(stored!.wallets.find((w) => w.id === id));
}
