/**
 * @vitest-environment jsdom
 *
 * The screen that moves Magic's keys in, state by state. The moving itself is services/magicImport.ts
 * (tested there with the real wallet service); here the wallet service is a stand-in.
 */

import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LiveMagicImport } from './LiveMagicImport';
import { evrmoreAddressOfWords, type MagicTarget } from '../../services/magicImport';
import type { MagicKeysAnswer } from '../../platform/types';
import type { WalletSummary } from '../../services/chain/liveWallet';

const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const LEGAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const ADDRESSES: Record<string, string> = { [LETTER]: evrmoreAddressOfWords(LETTER), [LEGAL]: evrmoreAddressOfWords(LEGAL) };

const found = (phrases: string[], extra: Partial<Extract<MagicKeysAnswer, { status: 'found' }>> = {}): MagicKeysAnswer => ({
  status: 'found',
  values: { mnemonics: JSON.stringify(phrases) },
  unreadable: [],
  ...extra,
});

function keysAnswering(...answers: MagicKeysAnswer[]) {
  let i = 0;
  return {
    read: vi.fn(async () => answers[Math.min(i++, answers.length - 1)]),
    finish: vi.fn(async () => undefined),
  };
}

function walletService(failing: string[] = []) {
  const wallets: WalletSummary[] = [];
  const service = {
    import: vi.fn(async (words: string) => {
      if (failing.includes(words)) throw new Error('no room');
      wallets.push({ id: `w${wallets.length}`, family: 'utxo', address: ADDRESSES[words], active: false } as WalletSummary);
    }),
    importPrivateKey: vi.fn(async () => undefined),
    listWallets: vi.fn(async () => [...wallets]),
    removeWallet: vi.fn(async () => undefined),
    switchWallet: vi.fn(async () => undefined),
    hasAppPassword: vi.fn(async () => false),
    appUnlocked: vi.fn(() => false),
    unlockApp: vi.fn(async (password: string) => password === 'the app password'),
    unlock: vi.fn(async () => true),
  };
  return { wallets, service: service as typeof service & MagicTarget };
}

function show(keys: ReturnType<typeof keysAnswering>, service = walletService().service) {
  const onDone = vi.fn();
  // StrictMode as main.tsx has it: its doubled effect must not move the keys twice.
  render(
    <StrictMode>
      <LiveMagicImport keys={keys} onDone={onDone} service={service} />
    </StrictMode>,
  );
  return { onDone };
}

const text = () => document.body.textContent ?? '';

afterEach(cleanup);

describe('LiveMagicImport', () => {
  it.each(['none', 'done'] as const)('goes straight on when the answer is %s, writing nothing', async (status) => {
    const keys = keysAnswering({ status });
    const { onDone } = show(keys);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(keys.finish).not.toHaveBeenCalled();
    expect(screen.getByTestId('live-magic-import-reading')).toBeTruthy();
  });

  it('lists what Magic held, moves it once, and Continue says it is over', async () => {
    const keys = keysAnswering(found([LETTER, LEGAL]));
    const { service } = walletService();
    const make = service.import.getMockImplementation()!;
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    service.import.mockImplementation(async (words) => {
      if (words === LEGAL) await held;
      await make(words);
    });
    const { onDone } = show(keys, service);
    // Continue says it is over for good: not offered while a key is still to move.
    await screen.findByText('Checked');
    expect(screen.queryByText('Continue')).toBeNull();
    release();
    await screen.findByText("All 2 checked. Magic's copies stay on your phone.");
    expect(text()).toContain('We found 2 wallets from Magic');
    for (const part of ['Wallet 1', 'Wallet 2', ADDRESSES[LETTER], ADDRESSES[LEGAL]]) expect(text()).toContain(part);
    expect(text()).not.toContain('winner');
    expect(keys.read).toHaveBeenCalledTimes(1);
    expect(service.import).toHaveBeenCalledTimes(2);
    expect(keys.finish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Continue'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(keys.finish).toHaveBeenCalledTimes(1);
  });

  it('says it in the singular, and finds again what an earlier run made', async () => {
    const { service, wallets } = walletService();
    wallets.push({ id: 'old', family: 'utxo', address: ADDRESSES[LETTER], active: true } as WalletSummary);
    show(keysAnswering(found([LETTER])), service);
    await screen.findByText("Checked. Magic's copy stays on your phone.");
    expect(text()).toContain('We found 1 wallet from Magic');
    expect(service.import).not.toHaveBeenCalled();
  });

  it('shows the one not moved, and that more could not be read', async () => {
    show(keysAnswering(found([LETTER, LEGAL], { unreadable: ['wifs'] })), walletService([LEGAL]).service);
    await screen.findByText('1 of 2 checked.');
    expect(text()).toContain('Not moved. Your words are safe, enter them by hand.');
    expect(screen.getByTestId('live-magic-import-more').textContent).toContain('could not be read');
  });

  it('goes on even when the marker cannot be written', async () => {
    const keys = keysAnswering(found([LETTER]));
    keys.finish.mockRejectedValue(new Error('disk full'));
    const { onDone } = show(keys);
    fireEvent.click(await screen.findByText('Continue'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it('marks it over at once when Magic held no key', async () => {
    const keys = keysAnswering(found([]));
    const { onDone } = show(keys);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(keys.finish).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['its lock key is gone', { status: 'lost' } as MagicKeysAnswer],
    ['nothing in it can be read', found([], { values: { mnemonics: '{broken' } })],
  ])('says plainly when %s, and creates nothing', async (_why, answer) => {
    const keys = keysAnswering(answer);
    const { service } = walletService();
    const { onDone } = show(keys, service);
    await screen.findByTestId('live-magic-import-lost');
    expect(text()).toContain('lock key');
    expect(text()).toContain('no wallet was created');
    expect(text()).toContain('written-down words');
    expect(service.import).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Continue'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(keys.finish).toHaveBeenCalledTimes(1);
  });

  it('offers to try again when the plugin says failed, and then moves them', async () => {
    const keys = keysAnswering({ status: 'failed' }, found([LETTER]));
    show(keys);
    fireEvent.click(await screen.findByText('Try again'));
    await screen.findByText("Checked. Magic's copy stays on your phone.");
    expect(keys.read).toHaveBeenCalledTimes(2);
  });

  it('asks again when the wallet service cannot be read', async () => {
    const { service } = walletService();
    service.listWallets.mockRejectedValue(new Error('storage'));
    show(keysAnswering(found([LETTER])), service);
    await screen.findByTestId('live-magic-import-failed');
  });

  it('Skip goes on without marking it over', async () => {
    const keys = keysAnswering({ status: 'failed' });
    const { onDone } = show(keys);
    fireEvent.click(await screen.findByText('Skip for now'));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(keys.finish).not.toHaveBeenCalled();
  });

  it('asks for the app password first when one is set, and makes nothing before it', async () => {
    const { service } = walletService();
    service.hasAppPassword.mockResolvedValue(true);
    const keys = keysAnswering(found([LETTER]));
    show(keys, service);
    await screen.findByTestId('live-magic-import-password');
    expect(text()).toContain('We found 1 wallet from Magic');
    expect(service.import).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('live-magic-password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByText('Incorrect password. Try again.');
    expect(service.import).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('live-magic-password'), { target: { value: 'the app password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByTestId('live-magic-import-summary');
    expect(service.import).toHaveBeenCalledTimes(1);
  });

  it('Skip at the app password makes nothing and does not mark it over', async () => {
    const { service } = walletService();
    service.hasAppPassword.mockResolvedValue(true);
    const keys = keysAnswering(found([LETTER]));
    const { onDone } = show(keys, service);
    await screen.findByTestId('live-magic-import-password');
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(service.import).not.toHaveBeenCalled();
    expect(keys.finish).not.toHaveBeenCalled();
  });
});
