// A store written before the marks, through its first unlock, with an app password, with none, and
// with a password on each wallet: the network list then opens each set of words' own wallets only.
import { describe, expect, it, vi } from 'vitest';
import type { WalletEntry } from '../services/chain/liveWallet';
import { getStorage } from '../services/storage';
import { filled, fresh, settle, WORDS_A, WORDS_B } from '../test/wordsStore';
import { walletOnChain } from './liveStore';

vi.mock('../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chain/engine')>();
  return { ...actual, loadEvmModules: async () => await import('../services/chain/evm') };
});

const APP_PW = 'one password for the whole wallet';
type S = Awaited<ReturnType<typeof fresh>>;
type Stored = { wallets: WalletEntry[]; rev: number };
const stored = async () => (await getStorage().get<Stored>('liveWallets'))!;

/** A on Evrmore, Bitcoin and Base; B on Evrmore and Litecoin; one name. Ids by 'A base' and the like. */
async function twoOld(mode: 'none' | 'own' | 'app') {
  const s = await fresh();
  const password = mode === 'none' ? '' : mode === 'own' ? 'own password' : 'entry password';
  const id: Record<string, string> = {};
  const made = async (name: string, words: string, network: string) => {
    await s().importWallet(words, password, 'Savings', network as never);
    await s().loadWallets();
    id[name] = s().activeWalletId;
  };
  await made('B', WORDS_B, 'mainnet');
  await made('B ltc', WORDS_B, 'litecoin-mainnet');
  await made('A btc', WORDS_A, 'bitcoin-mainnet');
  await made('A base', WORDS_A, 'evm:base');
  await made('A', WORDS_A, 'mainnet');
  if (mode === 'app') {
    expect(await s().setAppPassword(APP_PW)).toMatchObject({ ok: true });
    for (const each of Object.values(id)) {
      await s().switchWallet(each);
      await s().unlock(password); // moves it under the app password
    }
    await s().switchWallet(id.A);
  }
  await filled();
  const store = JSON.parse(JSON.stringify(await stored())) as Stored;
  for (const w of store.wallets) delete w.seedId;
  s().lock();
  await getStorage().set('liveWallets', { ...store, rev: store.rev + 1 });
  await s().loadWallets();
  return { s, id, password };
}

async function marked(s: S, ids: string[]) {
  const missing = () => s().wallets.filter((w) => ids.includes(w.id) && !w.seedId).length;
  for (let i = 0; i < 1000 && missing() > 0; i++) await settle(20);
  expect(missing()).toBe(0);
}

/** What the network list would open on `chain` with the wallet `from` on screen. */
const onChain = (s: S, from: string, chain: string) =>
  walletOnChain(s().wallets.map((w) => ({ ...w, active: w.id === from })), chain)?.id ?? null;

describe('an old store through its first unlock', () => {
  it.each(['none', 'own', 'app'] as const)('passwords: %s', async (mode) => {
    const { s, id, password } = await twoOld(mode);
    if (mode === 'app') await s().unlockApp(APP_PW);
    else await s().unlock(password);
    await marked(s, [id.A, id['A btc'], id['A base']]);
    expect(onChain(s, id.A, 'bitcoin-mainnet')).toBe(id['A btc']);
    expect(onChain(s, id.A, 'evm:base')).toBe(id['A base']);
    // B has a Litecoin wallet and A has none: A is offered Add, and B none of A's.
    expect(onChain(s, id.A, 'litecoin-mainnet')).toBeNull();
    expect(onChain(s, id.B, 'bitcoin-mainnet')).toBeNull();
    expect(onChain(s, id.B, 'evm:base')).toBeNull();
    if (mode === 'own') {
      await s().switchWallet(id.B);
      await s().unlock(password);
      await marked(s, [id.B, id['B ltc']]);
    } else await marked(s, [id.B, id['B ltc']]);
    expect(onChain(s, id.B, 'litecoin-mainnet')).toBe(id['B ltc']);
    expect(onChain(s, id['A btc'], 'evrmore-mainnet')).toBe(id.A);
  }, 180_000);
});
