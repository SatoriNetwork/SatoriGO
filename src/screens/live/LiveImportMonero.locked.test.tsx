/**
 * @vitest-environment jsdom
 */

// The app locks while the words are being sealed: nothing is saved, and the person is told, on the screen they are
// left looking at. The real store and the real service.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../services/chain/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/chain/engine')>()),
  loadMoneroModules: async () => ({ ...(await import('../../services/chain/monero')), deleteMoneroCache: async () => {} }),
}));

import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { liveService, useLiveStore } from '../../store/liveStore';
import { LiveAppLock } from './LiveAppLock';
import { LiveImportMonero } from './LiveImportMonero';

const SENTENCE = 'The app locked before this Monero wallet was saved. Unlock and import it again.';
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
// The Monero words of PHRASE (the Monero design's own test row, as in liveWallet.monero.test.ts).
const WORDS =
  'subtly emerge cucumber wield jester neutral echo guide problems hiding necklace tapestry offend tell erase ugly envy turnip click iguana pebbles idols listen nail cucumber';
const APP_PW = 'one password for the whole wallet';

/** As LiveApp chooses between the two: the app password's screen takes any page's place. */
function Host() {
  const phase = useLiveStore((s) => s.phase);
  return phase === 'app-locked' ? <LiveAppLock /> : <LiveImportMonero onBack={vi.fn()} onImported={vi.fn()} />;
}

/** Does `then` while the words are being encrypted. */
function whileSealing(then: () => void): void {
  const real = crypto.subtle.encrypt.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, 'encrypt').mockImplementationOnce((...args) => {
    const answer = real(...args);
    then();
    return answer;
  });
}

function typeAndSubmit(): void {
  render(<Host />);
  fireEvent.change(screen.getByTestId('live-xmr-import-words'), { target: { value: WORDS } });
  fireEvent.change(screen.getByTestId('live-xmr-import-height'), { target: { value: '3772358' } });
  fireEvent.click(screen.getByTestId('live-xmr-import-submit'));
}

const names = async () => (await liveService().listWallets()).map((w) => w.name);

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  await liveService().import(PHRASE, 'wallet-password-one', 'mainnet', 'First');
  expect(await liveService().setAppPassword(APP_PW)).toBe(true);
  useLiveStore.setState({ phase: 'ready', appPasswordSet: true, appUnlocked: true, error: null });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('LiveImportMonero, the app locked before the wallet was saved', () => {
  it('says so on the lock screen, until the password is typed', async () => {
    whileSealing(() => useLiveStore.getState().lock());
    typeAndSubmit();
    expect(await screen.findByText(SENTENCE)).toBeTruthy();
    expect(screen.getByTestId('live-app-lock')).toBeTruthy();
    expect(await names()).toEqual(['First']);

    fireEvent.change(screen.getByTestId('live-app-unlock'), { target: { value: APP_PW } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    });
    await waitFor(() => expect(useLiveStore.getState().phase).not.toBe('app-locked'));
    expect(useLiveStore.getState().error).toBeNull();
    expect(screen.queryByText(SENTENCE)).toBeNull();
  }, 60_000);

  it('says so in the form where the page still stands', async () => {
    whileSealing(() => liveService().lockApp());
    typeAndSubmit();
    expect((await screen.findByTestId('live-xmr-import-error')).textContent).toContain(SENTENCE);
    expect(useLiveStore.getState().error).toBeNull();
    expect(await names()).toEqual(['First']);
  }, 60_000);
});
