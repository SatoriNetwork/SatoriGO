// What "Open and protect it" makes of a wallet that had no password of its own: opened by the app password, and set
// to send without one. In the real store over the real service, so what a page is then answered is the wallet's own.
import { expect } from 'vitest';
import type { useLiveStore } from '../store/liveStore';

export const APP_PW = 'one password for the whole wallet';

export async function openAndProtect(store: typeof useLiveStore): Promise<void> {
  const state = () => store.getState();
  expect((await state().setAppPassword(APP_PW)).ok).toBe(true);
  state().lock();
  expect(await state().unlockApp(APP_PW)).toBe(true);
  await state().unlock('', { migrate: true });
  await state().loadWallets();
  expect(state().wallets.find((w) => w.id === state().activeWalletId)).toMatchObject({ appProtected: true, noSendPassword: true });
}
