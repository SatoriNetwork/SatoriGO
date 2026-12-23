/**
 * @vitest-environment jsdom
 *
 * The screen that moves Magic's keys in, state by state. The moving itself is services/magicImport.ts
 * (tested there with the real wallet service); here the wallet service is a stand-in.
 */

import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LiveMagicImport } from './LiveMagicImport';
import { evrmoreAddressOfWords, type MagicTarget } from '../../services/magicImport';
import { deriveAddress, encodeWif, mnemonicToSeed } from '../../services/chain/keys';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import type { MagicKeysAnswer } from '../../platform/types';
import type { WalletSummary } from '../../services/chain/liveWallet';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const LEGAL = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
// A third of BIP39's own vectors, for the count of three.
const ZOO = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
const ADDRESSES: Record<string, string> = {
  [LETTER]: evrmoreAddressOfWords(LETTER),
  [LEGAL]: evrmoreAddressOfWords(LEGAL),
  [ZOO]: evrmoreAddressOfWords(ZOO),
};
/** The words' Ravencoin wallet, which the move makes beside each: its address as the wallet derives it. */
const onRavencoin = async (words: string) => deriveAddress(await mnemonicToSeed(words), RAVENCOIN_MAINNET, 0, 0, 0).address;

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
    import: vi.fn(async (words: string, _password?: string, network?: string) => {
      if (failing.includes(words)) throw new Error('no room');
      const address = network === 'ravencoin-mainnet' ? await onRavencoin(words) : ADDRESSES[words];
      wallets.forEach((w) => (w.active = false));
      wallets.push({ id: `w${wallets.length}`, passwordless: true, kind: 'seed', family: 'utxo', address, active: true } as WalletSummary);
    }),
    importPrivateKey: vi.fn(async () => undefined),
    listWallets: vi.fn(async () => [...wallets]),
    removeWallet: vi.fn(async () => undefined),
    switchWallet: vi.fn(async (id: string) => {
      wallets.forEach((w) => (w.active = w.id === id));
    }),
    hasAppPassword: vi.fn(async () => false),
    appUnlocked: vi.fn(() => false),
    unlockApp: vi.fn(async (password: string) => password === 'the app password'),
    unlock: vi.fn(async () => true),
    getAddress: vi.fn(() => wallets.find((w) => w.active)!.address),
    adoptWallet: vi.fn((id: string) => {
      wallets.forEach((w) => (w.active = w.id === id));
    }),
    lock: vi.fn(),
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

beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));
afterEach(cleanup);

describe('LiveMagicImport', () => {
  it.each(['none', 'done'] as const)('goes straight on when the answer is %s, writing nothing', async (status) => {
    const keys = keysAnswering({ status });
    const { onDone } = show(keys);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(keys.finish).not.toHaveBeenCalled();
    expect(screen.getByTestId('live-magic-import-reading')).toBeTruthy();
  });

  it('says "All 3 checked" of three: only two are "Both"', async () => {
    show(keysAnswering(found([LETTER, LEGAL, ZOO])));
    await screen.findByText("All 3 checked. Magic's copies stay on your phone.");
    expect(text()).not.toContain('Both checked');
  });

  it('lists what Magic held, moves it once, and Continue says it is over', async () => {
    const keys = keysAnswering(found([LETTER, LEGAL]));
    const { service } = walletService();
    const make = service.import.getMockImplementation()!;
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    service.import.mockImplementation(async (words, ...rest) => {
      if (words === LEGAL) await held;
      await make(words, ...rest);
    });
    const { onDone } = show(keys, service);
    // Continue says it is over for good: not offered while a key is still to move.
    await screen.findByText('Checked');
    expect(screen.queryByText('Continue')).toBeNull();
    release();
    await screen.findByText("Both checked. Magic's copies stay on your phone.");
    expect(text()).toContain('We found 2 wallets from Magic');
    for (const part of ['Wallet 1', 'Wallet 2', ADDRESSES[LETTER], ADDRESSES[LEGAL]]) expect(text()).toContain(part);
    expect(text()).not.toContain('winner');
    expect(keys.read).toHaveBeenCalledTimes(1);
    // Each wallet, and its Ravencoin one.
    expect(service.import).toHaveBeenCalledTimes(4);
    expect(keys.finish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Continue'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(keys.finish).toHaveBeenCalledTimes(1);
  });

  it('says it in the singular, and finds again what an earlier run made', async () => {
    const { service, wallets } = walletService();
    wallets.push({ id: 'old', kind: 'seed', family: 'utxo', address: ADDRESSES[LETTER], active: true } as WalletSummary);
    show(keysAnswering(found([LETTER])), service);
    await screen.findByText("Checked. Magic's copy stays on your phone.");
    expect(text()).toContain('We found 1 wallet from Magic');
    // Only its Ravencoin wallet was still to make.
    expect(service.import.mock.calls.map((call) => call[2])).toEqual(['ravencoin-mainnet']);
  });

  it('shows the one not moved, and that more could not be read', async () => {
    show(keysAnswering(found([LETTER, LEGAL], { unreadable: ['wifs'] })), walletService([LEGAL]).service);
    await screen.findByText('1 of 2 checked.');
    expect(text()).toContain('Not moved.');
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
    expect(text()).toContain('no wallet was made');
    expect(text()).toContain('wrote down');
    expect(service.import).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Continue'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(keys.finish).not.toHaveBeenCalled();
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

/** One open of the app: the screen shown until it is left, by itself or by its button. */
async function open(keys: ReturnType<typeof keysAnswering>, service: ReturnType<typeof walletService>['service']) {
  cleanup();
  const { onDone } = show(keys, service);
  const shown = () => screen.queryByTestId(/^live-magic-import-(found|lost|failed|password)$/);
  await waitFor(() => expect(onDone.mock.calls.length > 0 || screen.queryByText('Continue') || screen.queryByText('Skip for now')).toBeTruthy());
  const seen = shown()?.getAttribute('data-testid')?.replace('live-magic-import-', '') ?? 'nothing';
  const leave = async (button: string) => {
    fireEvent.click(screen.getByText(button));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  };
  return { seen, leave };
}

describe('over only when everything Magic held is in', () => {
  const both = () => keysAnswering(found([LETTER, LEGAL]));

  it('a wallet not moved is not final, and the next open moves it and says so', async () => {
    const failing = [LEGAL];
    const { service, wallets } = walletService(failing);
    const keys = both();
    let at = await open(keys, service);
    expect(at.seen).toBe('found');
    await at.leave('Continue');
    expect(keys.finish).not.toHaveBeenCalled();
    failing.length = 0; // room on the disk again
    at = await open(keys, service);
    expect(at.seen).toBe('found');
    expect(text()).toContain('Both checked.');
    expect(wallets.map((w) => w.address)).toEqual([ADDRESSES[LETTER], await onRavencoin(LETTER), ADDRESSES[LEGAL], await onRavencoin(LEGAL)]);
    await at.leave('Continue');
    expect(keys.finish).toHaveBeenCalledTimes(1);
  });

  it('says nothing at a later open where nothing changed, and leaves the wallet in use as it was', async () => {
    const { service, wallets } = walletService([LEGAL]);
    wallets.push({ id: 'mine', kind: 'seed', family: 'utxo', address: 'Emine', active: true } as WalletSummary);
    const keys = both();
    await (await open(keys, service)).leave('Continue');
    await service.switchWallet('mine');
    service.import.mockClear();
    expect((await open(keys, service)).seen).toBe('nothing');
    // It did look again, and nothing came of it.
    expect(service.import).toHaveBeenCalledTimes(1);
    expect(wallets.find((w) => w.active)?.id).toBe('mine');
    expect(keys.finish).not.toHaveBeenCalled();
  });

  it('does not bring back a wallet the person removed', async () => {
    const { service, wallets } = walletService([LEGAL]);
    const keys = both();
    await (await open(keys, service)).leave('Continue');
    wallets.length = 0;
    expect((await open(keys, service)).seen).toBe('nothing');
    expect(wallets).toEqual([]);
  });

  it('leaves no form to press while a later open moves behind the password', async () => {
    const { service } = walletService([LEGAL]);
    const keys = both();
    await (await open(keys, service)).leave('Continue');
    service.hasAppPassword.mockResolvedValue(true);
    service.appUnlocked.mockReturnValue(false);
    expect((await open(keys, service)).seen).toBe('password');
    service.import.mockClear();
    service.import.mockImplementation(() => new Promise<void>(() => undefined));
    fireEvent.change(screen.getByTestId('live-magic-password'), { target: { value: 'the app password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await waitFor(() => expect(service.import).toHaveBeenCalledTimes(1));
    // A second press would start a second run, which takes away what the first one made.
    expect(screen.queryByRole('button', { name: 'Unlock' })).toBeNull();
    expect(screen.queryByText('Skip for now')).toBeNull();
  });

  it('is not final while something Magic held could not be read', async () => {
    const keys = keysAnswering(found([LETTER], { unreadable: ['wifs'] }));
    const { service } = walletService();
    await (await open(keys, service)).leave('Continue');
    expect((await open(keys, service)).seen).toBe('nothing');
    expect(keys.finish).not.toHaveBeenCalled();
  });

  it("is not final while this app's copy of Magic's channels is not made, and becomes so once it is, without a word", async () => {
    const keys = keysAnswering(found([LETTER], { copied: false }), found([LETTER], { copied: false }), found([LETTER]));
    const { service } = walletService();
    await (await open(keys, service)).leave('Continue');
    expect((await open(keys, service)).seen).toBe('nothing');
    expect(keys.finish).not.toHaveBeenCalled();
    expect((await open(keys, service)).seen).toBe('nothing');
    expect(keys.finish).toHaveBeenCalledTimes(1);
  });

  it("with nothing left to move and the copy of Magic's channels not made, is not final, and says nothing", async () => {
    const keys = keysAnswering(found([], { copied: false }), found([], { copied: false }), found([]));
    const { service } = walletService();
    expect((await open(keys, service)).seen).toBe('nothing');
    expect(keys.finish).not.toHaveBeenCalled();
    // Asked again at the next open.
    expect((await open(keys, service)).seen).toBe('nothing');
    expect(keys.read).toHaveBeenCalledTimes(2);
    expect(keys.finish).not.toHaveBeenCalled();
    expect((await open(keys, service)).seen).toBe('nothing');
    expect(keys.finish).toHaveBeenCalledTimes(1);
  });

  it('one unlucky open does not settle "lost": the keys come over when they open', async () => {
    const keys = keysAnswering({ status: 'lost' }, { status: 'lost' }, found([LETTER]));
    const { service } = walletService();
    let at = await open(keys, service);
    expect(at.seen).toBe('lost');
    await at.leave('Continue');
    expect((await open(keys, service)).seen).toBe('nothing');
    at = await open(keys, service);
    expect(at.seen).toBe('found');
    await at.leave('Continue');
    expect(keys.finish).toHaveBeenCalledTimes(1);
  });

  it('after Skip on "could not be read", looks again at each open and speaks up once it reads them', async () => {
    const keys = keysAnswering({ status: 'failed' }, { status: 'failed' }, found([LETTER]));
    const { service } = walletService();
    await (await open(keys, service)).leave('Skip for now');
    expect((await open(keys, service)).seen).toBe('nothing');
    expect((await open(keys, service)).seen).toBe('found');
  });

  it('with an app password, asks at a later open only while a key is still waiting', async () => {
    const { service } = walletService([LEGAL]);
    const keys = both();
    await (await open(keys, service)).leave('Continue');
    // The app has its password now, not yet typed at this open.
    service.hasAppPassword.mockResolvedValue(true);
    expect((await open(keys, service)).seen).toBe('password');

    const unreadable = keysAnswering(found([LETTER], { unreadable: ['wifs'] }));
    setStorageForTests(new MemoryStorageAdapter());
    service.hasAppPassword.mockResolvedValue(false);
    await (await open(unreadable, service)).leave('Continue');
    service.hasAppPassword.mockResolvedValue(true);
    expect((await open(unreadable, service)).seen).toBe('nothing');
  });
});

/** The stand-in makes nothing of a single key, so this one is not moved. */
const WIF = encodeWif(new Uint8Array(32).fill(7), EVRMORE_MAINNET, true);
const withAKey = () => keysAnswering(found([], { values: { wifs: JSON.stringify([WIF]) } }));

describe('what each end says', () => {
  /** What happened is on the screen; this is the rest: nothing is gone, what not to do, and the way on. */
  const kept = () => {
    expect(text()).toContain("Nothing of Magic's was deleted.");
    expect(text()).toContain('Do not uninstall this app or clear its data');
    expect(text()).toMatch(/tries again|looks again|asked again/);
  };

  it('a key that was not moved, with not a word about words on it', async () => {
    show(withAKey());
    await screen.findByText('0 of 1 checked.');
    const card = screen.getByTestId('live-magic-wallet-wif-0').textContent;
    expect(card).toContain('Not moved.');
    expect(card).not.toMatch(/words/i);
    kept();
  });

  it('something Magic held that could not be read', async () => {
    show(keysAnswering(found([LETTER], { unreadable: ['wifs'] })));
    await screen.findByTestId('live-magic-import-summary');
    expect(text()).toContain('could not be read');
    kept();
  });

  it('keys that cannot be opened, giving no reason it does not know', async () => {
    show(keysAnswering({ status: 'lost' }));
    await screen.findByTestId('live-magic-import-lost');
    expect(text()).toContain('cannot be opened');
    expect(text()).not.toMatch(/lock key|backup/i);
    kept();
  });

  it('keys that could not be read just now', async () => {
    show(keysAnswering({ status: 'failed' }));
    await screen.findByTestId('live-magic-import-failed');
    kept();
  });

  it('the app password, which may be skipped; a later open says why it asks', async () => {
    const { service } = walletService();
    service.hasAppPassword.mockResolvedValue(true);
    await open(withAKey(), service);
    kept();
    expect(text()).not.toContain('still waiting');
    cleanup();
    // Told once that it was not moved; the next open asks in order to try again.
    service.hasAppPassword.mockResolvedValue(false);
    await (await open(withAKey(), service)).leave('Continue');
    service.hasAppPassword.mockResolvedValue(true);
    expect((await open(withAKey(), service)).seen).toBe('password');
    expect(text()).toContain('still waiting');
  });

  it('nothing of the sort once everything is in', async () => {
    show(keysAnswering(found([LETTER])));
    await screen.findByTestId('live-magic-import-summary');
    expect(text()).not.toContain('uninstall');
  });
});
