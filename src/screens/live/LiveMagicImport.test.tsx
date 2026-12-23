/**
 * @vitest-environment jsdom
 *
 * The screen that moves Magic's keys in, state by state. The moving itself is services/magicImport.ts
 * (tested there with the real wallet service); here the wallet service is a stand-in.
 */

import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LiveMagicImport } from './LiveMagicImport';
import { evmAddressOfKey, evrmoreAddressOfWif, evrmoreAddressOfWords, writeMagicNote, type MagicTarget } from '../../services/magicImport';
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
    import: vi.fn(async (words: string, _password?: string, network?: string, _name?: string, _passphrase?: string, told?: { onSaved?: (id: string) => void }) => {
      if (failing.includes(words)) throw new Error('no room');
      const address = network === 'ravencoin-mainnet' ? await onRavencoin(words) : ADDRESSES[words];
      wallets.forEach((w) => (w.active = false));
      const id = `w${wallets.length}`;
      wallets.push({ id, passwordless: true, kind: 'seed', family: 'utxo', address, active: true } as WalletSummary);
      told?.onSaved?.(id);
    }),
    importPrivateKey: vi.fn(async (_key?: string, _password?: string, _network?: string, _name?: string, _told?: { onSaved?: (id: string) => void }) => undefined),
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

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  // The screen is only ever on the phone, where the app calls itself "Satori".
  document.documentElement.dataset.native = 'true';
});
afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.native;
});

describe('LiveMagicImport', () => {
  it.each(['none', 'done'] as const)('goes straight on when the answer is %s, writing nothing', async (status) => {
    const keys = keysAnswering({ status });
    const { onDone } = show(keys);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(keys.finish).not.toHaveBeenCalled();
    expect(screen.getByTestId('live-magic-import-reading')).toBeTruthy();
  });

  it('says "All 3 wallets" of three: only two are "Both"', async () => {
    show(keysAnswering(found([LETTER, LEGAL, ZOO])));
    await screen.findByText("All 3 wallets are now in the new version. The old version's copies stay on your phone.");
    expect(text()).not.toContain('Both wallets');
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
    await screen.findByText("Both wallets are now in the new version. The old version's copies stay on your phone.");
    expect(text()).toContain('We found 2 wallets from the old version');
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
    await screen.findByText("Your wallet is now in the new version. The old version's copy stays on your phone.");
    expect(text()).toContain('We found 1 wallet from the old version');
    // Only its Ravencoin wallet was still to make.
    expect(service.import.mock.calls.map((call) => call[2])).toEqual(['ravencoin-mainnet']);
  });

  it('shows the one not moved, and that more could not be read', async () => {
    show(keysAnswering(found([LETTER, LEGAL], { unreadable: ['wifs'] })), walletService([LEGAL]).service);
    await screen.findByText('1 of 2 wallets is now in the new version.');
    expect(text()).toContain('Not moved.');
    expect(screen.getByTestId('live-magic-import-warning').textContent).toContain('could not be read');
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
    await screen.findByText("Your wallet is now in the new version. The old version's copy stays on your phone.");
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
    expect(text()).toContain('We found 1 wallet from the old version');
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
    expect(text()).toContain('Both wallets are now in the new version.');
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
    expect(text()).toContain('Nothing was deleted.');
    expect(text()).toContain('Do not uninstall this app or clear its data');
    expect(text()).toMatch(/tries again|looks again|asked again/);
  };

  it('a key that was not moved, with not a word about words on it', async () => {
    show(withAKey());
    await screen.findByText('This wallet is not in the new version yet.');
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
    expect(text()).not.toContain('Not everything from the old version is in yet.');
    cleanup();
    // Told once that it was not moved; the next open asks in order to try again.
    service.hasAppPassword.mockResolvedValue(false);
    await (await open(withAKey(), service)).leave('Continue');
    service.hasAppPassword.mockResolvedValue(true);
    expect((await open(withAKey(), service)).seen).toBe('password');
    expect(text()).toContain('Not everything from the old version is in yet.');
  });

  const UNREAD = "Some of the old version's keys could not be read, so a wallet may be missing here.";
  const KEPT = "Nothing was deleted. Do not uninstall this app or clear its data: that would delete what the old version kept.";
  const UNCOPIED = 'Your shared wallets and payment channels, if you have any, could not be copied yet.';
  const AGAIN = 'The app tries again each time it opens.';
  const WAY_ON = `${AGAIN} If you wrote down the words or key of one that is missing, you can also add it yourself in the wallet.`;

  const uncopied = { copied: false };
  it.each([
    ['one not moved', found([LETTER, LEGAL]), [LEGAL], KEPT, WAY_ON],
    ['none moved', found([LETTER, LEGAL]), [LETTER, LEGAL], KEPT, WAY_ON],
    ['every listed one in, and something unreadable', found([LETTER, LEGAL], { unreadable: ['wifs'] }), [], `${UNREAD} ${KEPT}`, WAY_ON],
    ['one not moved, and something unreadable', found([LETTER, LEGAL], { unreadable: ['wifs'] }), [LEGAL], `${UNREAD} ${KEPT}`, WAY_ON],
    // No wallet is missing here, so no word on adding one by hand.
    ['every one in, the copy not made', found([LETTER, LEGAL], uncopied), [], `${UNCOPIED} ${KEPT}`, AGAIN],
    ['one not moved, the copy not made', found([LETTER, LEGAL], uncopied), [LEGAL], `${UNCOPIED} ${KEPT}`, WAY_ON],
    ['something unreadable, the copy not made', found([LETTER, LEGAL], { ...uncopied, unreadable: ['wifs'] }), [], `${UNREAD} ${UNCOPIED} ${KEPT}`, WAY_ON],
  ])('warns right under the result, above the wallets, and says it once: %s', async (_end, answer, failing, words, under) => {
    show(keysAnswering(answer), walletService(failing).service);
    const result = await screen.findByTestId('live-magic-import-summary');
    const warning = screen.getByTestId('live-magic-import-warning');
    expect(warning.textContent).toBe(words);
    expect(warning.className).toBe('banner warning');
    expect(result.nextElementSibling).toBe(warning);
    expect(warning.nextElementSibling).toBe(screen.getByTestId('live-magic-wallet-words-0'));
    expect(text().split('Do not uninstall')).toHaveLength(2);
    expect(screen.getByText(under)).toBeTruthy();
    expect(text().includes('wrote down')).toBe(under === WAY_ON);
    expect(text()).not.toContain('Magic held more');
  });

  it.each([
    ['one wallet', found([LETTER])],
    ['two wallets, the copy made', found([LETTER, LEGAL], { copied: true })],
  ])('nothing of the sort once everything is in: %s', async (_how, answer) => {
    show(keysAnswering(answer));
    await screen.findByTestId('live-magic-import-summary');
    expect(screen.queryByTestId('live-magic-import-warning')).toBeNull();
    expect(text()).not.toMatch(/uninstall|could not be read|tries again/);
  });
});

describe('says it is working while it works', () => {
  /** A stand-in whose imports wait to be let through, one at a time. */
  const held = () => {
    const { service } = walletService();
    const make = service.import.getMockImplementation()!;
    const waiting: (() => void)[] = [];
    service.import.mockImplementation(async (...args) => {
      await new Promise<void>((go) => waiting.push(go));
      await make(...args);
    });
    const next = async () => {
      await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
      await act(async () => waiting.shift()!());
    };
    return { service, waiting, next };
  };
  const working = () => screen.queryByTestId('live-magic-import-working')?.textContent ?? null;

  it('counts the wallets above the rows, then says it is finishing, then nothing', async () => {
    const { service, next } = held();
    show(keysAnswering(found([LETTER, LEGAL])), service);
    await waitFor(() => expect(working()).toBe('Still working. 0 of 2 wallets done.'));
    const firstRow = screen.getByTestId('live-magic-wallet-words-0');
    expect(screen.getByTestId('live-magic-import-working').compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await next();
    await waitFor(() => expect(working()).toBe('Still working. 1 of 2 wallets done.'));
    await next(); // the first one's Ravencoin wallet
    await next(); // the second wallet: every row has its result, its Ravencoin one is still to make
    await waitFor(() => expect(working()).toBe('Still working. Finishing up.'));
    await next();
    await screen.findByTestId('live-magic-import-summary');
    expect(working()).toBeNull();
  });

  it('a later open says under the spinner that it is looking again', async () => {
    await writeMagicNote({ in: ['words-0'], told: 'something else' });
    const { service, waiting, next } = held();
    show(keysAnswering(found([LETTER, LEGAL])), service);
    await waitFor(() => expect(waiting.length).toBe(1));
    expect(screen.getByTestId('live-magic-import-reading').textContent).toBe("Looking for the old version's wallets again.");
    await next();
    await next();
    await screen.findByTestId('live-magic-import-summary');
    expect(text()).not.toContain('again.');
  });

  it('not a word before anything is known: every new person starts on this spinner', async () => {
    const keys = keysAnswering({ status: 'none' });
    keys.read.mockImplementation(() => new Promise<MagicKeysAnswer>(() => undefined));
    show(keys);
    await waitFor(() => expect(keys.read).toHaveBeenCalled());
    expect(screen.getByTestId('live-magic-import-reading').textContent).toBe('');
  });
});

describe('says where the wallets are, once the move has ended', () => {
  const RAVENCOIN =
    'In the old version one wallet showed both Evrmore and Ravencoin. The addresses listed here are the Evrmore ones. To see your Ravencoin wallet, tap Evrmore at the top of the home screen, then tap Ravencoin.';
  const summary = async () => (await screen.findByTestId('live-magic-import-summary')).textContent;
  const ravencoin = () => screen.queryByTestId('live-magic-import-ravencoin')?.textContent ?? null;
  /** A stand-in that does make a wallet of a single key. */
  const takingAKey = () => {
    const { service, wallets } = walletService();
    service.importPrivateKey.mockImplementation(async (_key, _password, _network, _name, told) => {
      wallets.forEach((w) => (w.active = false));
      const id = `w${wallets.length}`;
      wallets.push({ id, passwordless: true, kind: 'pk', family: 'utxo', address: evrmoreAddressOfWif(WIF), active: true } as WalletSummary);
      told?.onSaved?.(id);
      return undefined;
    });
    return service;
  };

  it.each([
    [[LETTER], "Your wallet is now in the new version. The old version's copy stays on your phone."],
    [[LETTER, LEGAL], "Both wallets are now in the new version. The old version's copies stay on your phone."],
    [[LETTER, LEGAL, ZOO], "All 3 wallets are now in the new version. The old version's copies stay on your phone."],
  ])('everything in: they are in Satori now and Magic keeps its copies', async (phrases, words) => {
    show(keysAnswering(found(phrases)));
    expect(await summary()).toBe(words);
  });

  /** Is the line above the first wallet's card: the answer is read before the list, not under it. */
  const aboveTheCards = (testid: string) =>
    !!(screen.getByTestId(testid).compareDocumentPosition(screen.getByTestId('live-magic-wallet-words-0')) & Node.DOCUMENT_POSITION_FOLLOWING);

  it.each([
    ['all moved', found([LETTER, LEGAL]), []],
    ['some not moved', found([LETTER, LEGAL]), [LEGAL]],
    ['none moved', found([LETTER, LEGAL]), [LETTER, LEGAL]],
    ['more that could not be read', found([LETTER, LEGAL], { unreadable: ['wifs'] }), []],
  ])('the result stands above the cards: %s', async (_end, answer, failing) => {
    show(keysAnswering(answer), walletService(failing).service);
    await screen.findByTestId('live-magic-import-summary');
    expect(aboveTheCards('live-magic-import-summary')).toBe(true);
  });

  it('something turns beside the line while it works, and not beside the result', async () => {
    let go: () => void = () => undefined;
    const { service } = walletService();
    service.import.mockImplementation(() => new Promise<undefined>((done) => (go = () => done(undefined))));
    show(keysAnswering(found([LETTER])), service);
    const line = await screen.findByTestId('live-magic-import-working');
    expect(line.querySelector('.spinner')).not.toBeNull();
    await act(async () => go());
    expect((await screen.findByTestId('live-magic-import-summary')).querySelector('.spinner')).toBeNull();
  });

  it('some not moved: how many are in, and that the other is still on the phone and tried again', async () => {
    show(keysAnswering(found([LETTER, LEGAL, ZOO])), walletService([LEGAL]).service);
    expect(await summary()).toBe('2 of 3 wallets are now in the new version.');
    expect(screen.getByTestId('live-magic-wallet-words-1').textContent).toContain('Not moved. It is still on your phone.');
    expect(text()).toContain('Nothing was deleted.');
    expect(text()).toContain('The app tries again each time it opens.');
    expect(text()).not.toMatch(/All 3|Both/);
  });

  it('none moved: not a word of being in Satori', async () => {
    show(keysAnswering(found([LETTER, LEGAL])), walletService([LETTER, LEGAL]).service);
    expect(await summary()).toBe('None of these wallets is in the new version yet.');
    expect(text()).not.toContain('now in the new version');
    expect(text()).toContain('The app tries again each time it opens.');
    expect(ravencoin()).toBeNull();
  });

  it('a single key that is in: the old version showed it on Ravencoin too', async () => {
    show(withAKey(), takingAKey());
    expect(await summary()).toBe("Your wallet is now in the new version. The old version's copy stays on your phone.");
    expect(ravencoin()).toBe(RAVENCOIN);
  });

  it('a wallet of words that is in: Ravencoin is a wallet of its own here', async () => {
    show(keysAnswering(found([LETTER])));
    await summary();
    expect(ravencoin()).toBe(RAVENCOIN);
  });

  it('says so of the wallet of words also when a single key beside it was not moved', async () => {
    show(keysAnswering(found([], { values: { mnemonics: JSON.stringify([LETTER]), wifs: JSON.stringify([WIF]) } })));
    expect(await summary()).toBe('1 of 2 wallets is now in the new version.');
    expect(ravencoin()).toBe(RAVENCOIN);
  });

  it('says it of a single key that is in when the wallet of words beside it was not moved', async () => {
    const service = takingAKey();
    service.import.mockRejectedValue(new Error('no room'));
    show(keysAnswering(found([], { values: { mnemonics: JSON.stringify([LETTER]), wifs: JSON.stringify([WIF]) } })), service);
    expect(await summary()).toBe('1 of 2 wallets is now in the new version.');
    expect(ravencoin()).toBe(RAVENCOIN);
  });

  it("not a word about Ravencoin of Daily's key alone: the old version kept it for Base only", async () => {
    // Made up for this test.
    const key = `0x${'07'.repeat(32)}`;
    const { service, wallets } = walletService();
    service.importPrivateKey.mockImplementation(async (_key, _password, _network, _name, told) => {
      wallets.push({ id: 'daily', passwordless: true, kind: 'pk', family: 'evm', address: evmAddressOfKey(key), active: true } as WalletSummary);
      told?.onSaved?.('daily');
      return undefined;
    });
    show(keysAnswering(found([], { values: { 'daily.evmPrivateKey': key } })), service);
    expect(await summary()).toBe("Your wallet is now in the new version. The old version's copy stays on your phone.");
    expect(text()).not.toContain('Ravencoin');
  });

  it('not a word about Ravencoin when the only key was not moved', async () => {
    show(withAKey());
    expect(await summary()).toBe('This wallet is not in the new version yet.');
    expect(text()).not.toContain('Ravencoin');
  });

  it.each([
    ['one wallet, the copy not made', found([LETTER], { copied: false }), 'Your wallet is now in the new version.'],
    ['two, something unreadable', found([LETTER, LEGAL], { unreadable: ['wifs'] }), 'Both wallets are now in the new version.'],
    ['three, the copy not made', found([LETTER, LEGAL, ZOO], { copied: false }), 'All 3 wallets are now in the new version.'],
  ])('beside the warning, which says nothing was deleted, the result does not say it again: %s', async (_end, answer, words) => {
    show(keysAnswering(answer));
    expect(await summary()).toBe(words);
  });

  it.each(['lost', 'failed'] as const)('says nothing of it when the keys are %s', async (status) => {
    show(keysAnswering({ status }));
    await screen.findByTestId(`live-magic-import-${status}`);
    expect(text()).not.toMatch(/in the new version|Ravencoin/);
    expect(screen.queryByTestId('live-magic-import-summary')).toBeNull();
  });

  it('says nothing of it before the move has ended: at the app password, and while a wallet is still being checked', async () => {
    const locked = walletService().service;
    locked.hasAppPassword.mockResolvedValue(true);
    show(keysAnswering(found([LETTER])), locked);
    await screen.findByTestId('live-magic-import-password');
    expect(text()).not.toMatch(/in the new version|Ravencoin/);
    cleanup();

    const { service } = walletService();
    const make = service.import.getMockImplementation()!;
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    service.import.mockImplementation(async (words, ...rest) => {
      if (words === LEGAL) await held;
      await make(words, ...rest);
    });
    show(keysAnswering(found([LETTER, LEGAL])), service);
    await screen.findByText('Checked');
    expect(text()).not.toMatch(/in the new version|Ravencoin|uninstall/);
    release();
    expect(await summary()).toBe("Both wallets are now in the new version. The old version's copies stay on your phone.");
  });
});

describe('the old version, never "Magic": the app these people had called itself Satori', () => {
  const heading = () => screen.getByRole('heading').textContent;
  const clean = () => expect(text()).not.toMatch(/magic/i);
  const locked = () => {
    const { service } = walletService();
    service.hasAppPassword.mockResolvedValue(true);
    return service;
  };
  /** A stand-in whose imports never come back: the screen stays at work. */
  const atWork = () => {
    const { service } = walletService();
    service.import.mockImplementation(() => new Promise<void>(() => undefined));
    return service;
  };

  it.each([
    ['one in', found([LETTER]), []],
    ['two in', found([LETTER, LEGAL]), []],
    ['one of two', found([LETTER, LEGAL]), [LEGAL]],
    ['none of two', found([LETTER, LEGAL]), [LETTER, LEGAL]],
    ['the only one not in', found([LETTER]), [LETTER]],
    ['something unreadable', found([LETTER], { unreadable: ['wifs'] }), []],
    ['the copy not made', found([LETTER], { copied: false }), []],
  ])('at the end: %s', async (_end, answer, failing) => {
    show(keysAnswering(answer), walletService(failing).service);
    await screen.findByTestId('live-magic-import-summary');
    clean();
  });

  it.each([
    ['lost', "The old version's keys cannot be opened"],
    ['failed', "The old version's keys could not be read right now"],
  ] as const)('when the keys are %s', async (status, words) => {
    show(keysAnswering({ status }));
    await screen.findByTestId(`live-magic-import-${status}`);
    expect(heading()).toBe(words);
    if (status === 'lost')
      expect(text()).toContain("The old version's keys are on this phone but cannot be opened, so no wallet was made from them.");
    clean();
  });

  const ASKS = "Your app password protects your wallets. Enter it to move the old version's wallets in under it.";

  it('at the app password, at the first look', async () => {
    show(keysAnswering(found([LETTER, LEGAL])), locked());
    await screen.findByTestId('live-magic-import-password');
    expect(heading()).toBe('We found 2 wallets from the old version');
    expect(screen.getByText(ASKS)).toBeTruthy();
    clean();
  });

  it('at the app password, at a later open', async () => {
    await writeMagicNote({ in: ['words-0'], told: 'earlier' });
    show(keysAnswering(found([LETTER, LEGAL, ZOO])), locked());
    await screen.findByTestId('live-magic-import-password');
    expect(screen.getByText(`Not everything from the old version is in yet. ${ASKS}`)).toBeTruthy();
    clean();
  });

  it('while it works', async () => {
    show(keysAnswering(found([LETTER])), atWork());
    await screen.findByTestId('live-magic-import-working');
    clean();
  });

  it('while a later open looks again', async () => {
    await writeMagicNote({ in: [], told: 'earlier' });
    const service = atWork();
    show(keysAnswering(found([LETTER])), service);
    await waitFor(() => expect(service.import).toHaveBeenCalled());
    expect(screen.getByTestId('live-magic-import-reading').textContent).toBe("Looking for the old version's wallets again.");
    clean();
  });
});
