// The store's list and "Add", while the wallet service marks entries behind them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveWalletService, type WalletEntry } from '../services/chain/liveWallet';
import { getStorage } from '../services/storage';
import { add, fresh, settle, to, WORDS_A, WORDS_B, WORDS_C } from '../test/wordsStore';

type Stored = { wallets: WalletEntry[]; rev: number };
const stored = async () => (await getStorage().get<Stored>('liveWallets'))!;

/** The stored wallets as a version from before the mark left them. */
async function unmarked(change?: (w: WalletEntry[]) => void) {
  const store = JSON.parse(JSON.stringify(await stored())) as Stored;
  for (const w of store.wallets) delete w.seedId;
  change?.(store.wallets);
  await getStorage().set('liveWallets', { ...store, rev: store.rev + 1 });
}

afterEach(() => vi.restoreAllMocks());

describe('seed ids written behind the screen', () => {
  it('are in the list as soon as they are written, with no tap and no reload', async () => {
    const s = await fresh();
    const first = await add(s, WORDS_A, 'A');
    await add(s, WORDS_B, 'B');
    await add(s, WORDS_C, 'C');
    await to(s, first);
    await unmarked();
    await s().loadWallets();
    expect(s().wallets.map((w) => w.seedId)).toEqual([undefined, undefined, undefined]);
    await s().unlock('');
    for (let i = 0; i < 1000 && !s().wallets.every((w) => w.seedId); i++) await settle(20);
    expect(s().wallets.every((w) => !!w.seedId)).toBe(true);
  }, 60_000);

  it('"Add" asks whether the network is there only once the fill has ended, of the list as it then is', async () => {
    const s = await fresh();
    await add(s, WORDS_A, 'A');
    await s().enableChain('bitcoin-mainnet', '');
    let release!: () => void;
    const filled = new Promise<void>((r) => (release = r));
    vi.spyOn(LiveWalletService.prototype, 'seedIdsSettled').mockReturnValue(filled);
    let answer: unknown;
    void s().enableChain('bitcoin-mainnet', '').then((r) => (answer = r));
    await settle(150);
    expect(answer).toBeUndefined();
    await unmarked((w) => (w[0].name = 'Written meanwhile'));
    release();
    await vi.waitFor(() => expect(answer).toMatchObject({ ok: false }));
    expect(s().wallets[0].name).toBe('Written meanwhile');
  }, 60_000);
});
