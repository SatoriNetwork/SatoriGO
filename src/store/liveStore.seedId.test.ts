// The store's list, while the wallet service marks entries behind it.
import { describe, expect, it } from 'vitest';
import type { WalletEntry } from '../services/chain/liveWallet';
import { getStorage } from '../services/storage';
import { add, filled, fresh, settle, to, WORDS_A, WORDS_B, WORDS_C } from '../test/wordsStore';

type Stored = { wallets: WalletEntry[]; rev: number };
const stored = async () => (await getStorage().get<Stored>('liveWallets'))!;

/** The stored wallets as a version from before the mark left them. */
async function unmarked() {
  await filled();
  const store = JSON.parse(JSON.stringify(await stored())) as Stored;
  for (const w of store.wallets) delete w.seedId;
  await getStorage().set('liveWallets', { ...store, rev: store.rev + 1 });
}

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
});
