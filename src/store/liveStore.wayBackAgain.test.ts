// What the page before the press past a forgotten app password says can be added again (canBeAddedAgain,
// services/magicWayBack.ts), done as it says: the network list and "Add account" give the very addresses back.
import { describe, expect, it, vi } from 'vitest';
import { isVaultRecordV2 } from '../services/chain/vault';
import type { LiveWalletsStore } from '../services/chain/liveWallet';
import { planMagicImport, runMagicImport } from '../services/magicImport';
import { bringBackPastPassword, canBeAddedAgain, leftBehind } from '../services/magicWayBack';
import { getStorage } from '../services/storage';
import { enable, fresh, store, to, WORDS_B, WORDS_C } from '../test/wordsStore';

vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
}));

type S = Awaited<ReturnType<typeof fresh>>;

const onScreen = async (s: S) => {
  await s().loadWallets();
  return s().wallets.find((w) => w.id === s().activeWalletId)!;
};

describe('past a forgotten app password, what the page says can be added again', () => {
  it('comes back at its own address: a network of the words from the network list, a second account by "Add account"', async () => {
    const s = await fresh();
    const { liveService } = await store();
    // Daily's words are others: their Base wallet is no reason the network list would not add the first's.
    const items = planMagicImport({ mnemonics: JSON.stringify([WORDS_C]), 'daily.evmMnemonic': WORDS_B }).items;
    await runMagicImport(liveService(), items);
    await s().init();
    await s().loadWallets();
    const first = s().wallets.find((w) => w.network === 'mainnet')!;
    await enable(s, first.id, 'evm:base');
    const base = await onScreen(s);
    expect(await s().addEvmAccount()).toMatchObject({ ok: true });
    const second = await onScreen(s);
    await to(s, first.id);
    expect(await s().setAppPassword('a password since forgotten')).toMatchObject({ ok: true });
    await liveService().migratePasswordlessWallets();
    expect((await getStorage().get<LiveWalletsStore>('liveWallets'))!.wallets.every((w) => isVaultRecordV2(w.vault))).toBe(true);
    s().lock();
    liveService().lockApp();

    const wallets = await liveService().listWallets();
    const split = await canBeAddedAgain(leftBehind(items, wallets), items, wallets);
    expect(split.lost).toEqual([]);
    expect(split.again.map(({ wallet, of }) => [wallet.id, of])).toEqual([
      [base.id, { name: first.name, address: first.address }],
      [second.id, { name: first.name, address: first.address }],
    ]);
    expect((await bringBackPastPassword(liveService(), items)).end).toBe('done');

    // As at a launch.
    s().leaveWallet();
    await s().init();
    await s().loadWallets();
    expect(s().wallets.map((w) => w.address)).not.toContain(base.address);
    const named = s().wallets.find((w) => w.name === first.name && w.network === 'mainnet')!;
    await enable(s, named.id, 'evm:base');
    expect((await onScreen(s)).address).toBe(base.address);
    expect(await s().addEvmAccount()).toMatchObject({ ok: true });
    expect((await onScreen(s)).address).toBe(second.address);
  }, 300_000);
});
