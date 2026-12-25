/**
 * @vitest-environment jsdom
 *
 * The screen that moves Magic's keys in, state by state. The moving itself is services/magicImport.ts
 * (tested there too); here the wallet service is a stand-in (`walletService`), or the real one where a test makes
 * a `new LiveWalletService` or takes the page's own.
 */

import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LiveMagicImport } from './LiveMagicImport';
import { evmAddressOfKey, evrmoreAddressOfWif, evrmoreAddressOfWords, magicTold, planMagicImport, runMagicImport, writeMagicNote, type MagicTarget } from '../../services/magicImport';
import { deriveAddress, encodeWif, mnemonicToSeed, parsePrivateKey, privateKeyToDerived } from '../../services/chain/keys';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import type { MagicKeysAnswer } from '../../platform/types';
import type { WalletSummary } from '../../services/chain/liveWallet';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { LiveWalletService } from '../../services/chain/liveWallet';
import type { ElectrumClient } from '../../services/chain/electrumTypes';
import { setBiometricUnlockEnabled } from '../../services/biometricUnlock';
import { liveService, useLiveStore } from '../../store/liveStore';
import { LiveApp } from './LiveApp';

/** The phone's fingerprint check, where a test says the phone has one: the password it gives, or null for a
 *  check the person closed. */
const fingerprint = vi.hoisted(() => ({ check: null as null | (() => Promise<string | null>) }));

vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativeBiometric: {
    kind: async () => (fingerprint.check ? 'fingerprint' : null),
    has: async () => !!fingerprint.check,
    read: async () => {
      const value = await fingerprint.check!();
      return value === null ? { value, outcome: 'cancelled' } : { value };
    },
    save: async () => undefined,
    removeAll: async () => undefined,
  },
}));

// The wallet the screen hands over to, in the tests that go that far: servers that hold nothing.
vi.mock('../../services/chain/electrumClient', async (original) => {
  const { scriptedClient, served } = await import('../../test/scriptedServer');
  return {
    ...(await original<typeof import('../../services/chain/electrumClient')>()),
    createElectrumClient: () => scriptedClient(async (method, params = []) => served(method, params)),
  };
});
vi.mock('../../services/prices', async (original) => (await import('../../test/scriptedServer')).withNoPrices(await original<object>()));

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
    kept: vi.fn(async () => ({ status: 'kept' as const })),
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
    lockApp: vi.fn(),
    get storage() {
      return getStorage();
    },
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
  const shown = text();
  cleanup();
  delete document.documentElement.dataset.native;
  // Never "Magic": the app these people had called itself Satori.
  expect(shown).not.toMatch(/magic/i);
});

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

  it('goes on even when the marker cannot be written', async () => {
    const keys = keysAnswering(found([LETTER]));
    keys.finish.mockRejectedValue(new Error('disk full'));
    const { onDone } = show(keys);
    fireEvent.click(await screen.findByText('Continue'));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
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

describe('a wallet that got in and is here no more: removed, or replaced by a backup file', () => {
  const REMOVED =
    'The wallet at this address was removed, or a backup file took its place. The app does not add it back by itself. ' +
    "To bring it back, tap “Add wallet”, then “Bring in the old version's wallets again”.";
  const row = (i: number) => screen.getByTestId(`live-magic-wallet-words-${i}`).textContent;
  const summary = () => screen.getByTestId('live-magic-import-summary').textContent;

  it('is said not to be in, and not counted, at the next look with news; it is not made again, and the move can be over', async () => {
    const failing = [LEGAL];
    const { service, wallets } = walletService(failing);
    const keys = keysAnswering(found([LETTER, LEGAL]));
    await (await open(keys, service)).leave('Continue');
    wallets.length = 0; // the person removed what got in
    failing.length = 0;
    const at = await open(keys, service);
    expect(at.seen).toBe('found');
    expect(summary()).toBe('1 of 2 wallets is now in the new version.');
    expect(row(0)).toContain(REMOVED);
    expect(row(0)).not.toContain('Checked');
    expect(row(1)).toContain('Checked');
    expect(wallets.map((w) => w.address)).toEqual([ADDRESSES[LEGAL], await onRavencoin(LEGAL)]);
    await at.leave('Continue');
    expect(keys.finish).toHaveBeenCalledTimes(1);
  });

  it('alone is no news and no obstacle: the move is over at the next open, with no screen', async () => {
    const keys = keysAnswering(found([LETTER], { copied: false }), found([LETTER]));
    const { service, wallets } = walletService();
    await (await open(keys, service)).leave('Continue');
    wallets.length = 0;
    expect((await open(keys, service)).seen).toBe('nothing');
    expect(keys.finish).toHaveBeenCalledTimes(1);
    expect(wallets).toEqual([]);
  });

  it('with no wallet left in the app, names the button alone to bring it back', async () => {
    // News of another kind brings the screen: something is now unreadable.
    const keys = keysAnswering(found([LETTER]), found([LETTER], { unreadable: ['wifs'] }));
    const { service, wallets } = walletService();
    keys.finish.mockRejectedValue(new Error('disk full')); // so the next open looks again
    await (await open(keys, service)).leave('Continue');
    wallets.length = 0;
    await open(keys, service);
    expect(row(0)).toContain("To bring it back, tap “Bring in the old version's wallets again”.");
  });

  it.each([
    [[LETTER], 'This wallet is not in the new version.'],
    [[LETTER, LEGAL], 'None of these wallets is in the new version.'],
  ])('is not said to be coming: no "yet" of %#', async (phrases, words) => {
    // News of another kind brings the screen: something is now unreadable.
    const keys = keysAnswering(found(phrases), found(phrases, { unreadable: ['wifs'] }));
    const { service, wallets } = walletService();
    keys.finish.mockRejectedValue(new Error('disk full')); // so the next open looks again
    await (await open(keys, service)).leave('Continue');
    wallets.length = 0;
    expect((await open(keys, service)).seen).toBe('found');
    expect(summary()).toBe(words);
    expect(text()).not.toContain('Ravencoin');
  });
});

const NO_RAVENCOIN = 'Its Ravencoin wallet could not be made yet.';

describe('a Ravencoin wallet that could not be made is made at a later open', () => {
  const offline = () =>
    ({ connect: async () => {}, isConnected: () => false, endpoint: () => 'wss://fake', close: () => {}, setPoolChain: () => {} }) as unknown as ElectrumClient;

  /** The phone's disk, running full once it holds `room` wallets, or refusing the Ravencoin ones alone. */
  class Filling extends MemoryStorageAdapter {
    room = Infinity;
    noRavencoin = false;
    /** Full, it takes nothing at all, the screen's own note included; or no wallet more. */
    nothing = false;
    async set(key: string, value: unknown) {
      const list = key === 'liveWallets' ? (value as { wallets: { network: string }[] }).wallets : null;
      const more = !!list && (list.length > this.room || (this.noRavencoin && list.some((w) => w.network === 'ravencoin-mainnet')));
      if (more) this.full = this.nothing;
      if (more || this.full) throw new Error('no space left');
      await super.set(key, value);
    }
    full = false;
  }

  /** One open of the app with the wallet service itself. What the screen said, then Continue. */
  async function openReal(keys: ReturnType<typeof keysAnswering>) {
    cleanup();
    const { onDone } = show(keys, new LiveWalletService(offline()) as never);
    await waitFor(() => expect(onDone.mock.calls.length > 0 || screen.queryByText('Continue') !== null).toBe(true), { timeout: 100_000 });
    const rows = screen.queryAllByTestId(/^live-magic-wallet-/).map((row) => row.lastElementChild!.textContent);
    const summary = screen.queryByTestId('live-magic-import-summary')?.textContent ?? null;
    const shown = text();
    if (summary !== null) {
      fireEvent.click(screen.getByText('Continue'));
      await waitFor(() => expect(onDone).toHaveBeenCalled());
    }
    return { rows, summary, shown };
  }
  const addresses = async () => (await new LiveWalletService(offline()).listWallets()).map((w) => w.address);
  const WIF_KEY = encodeWif(new Uint8Array(32).fill(7), EVRMORE_MAINNET, true);

  it('one wallet: said so, not over, and no word of a Ravencoin wallet to see until it is there', async () => {
    const disk = new Filling();
    setStorageForTests(disk);
    const keys = keysAnswering(found([LETTER]));
    disk.noRavencoin = true;
    let at = await openReal(keys);
    expect(at.rows).toEqual([`Checked. ${NO_RAVENCOIN}`]);
    expect(at.summary).toBe('Your wallet is now in the new version.');
    expect(at.shown).toContain('Nothing was deleted.');
    expect(at.shown).toContain('The app tries again each time it opens.');
    expect(at.shown).not.toMatch(/wrote down|To see your Ravencoin wallet|failed/);
    expect(keys.finish).not.toHaveBeenCalled();
    // Still no room: nothing new to tell.
    expect((await openReal(keys)).summary).toBeNull();
    disk.noRavencoin = false;
    at = await openReal(keys);
    expect(at.rows).toEqual(['Checked']);
    expect(at.shown).toContain('To see your Ravencoin wallet');
    expect(keys.finish).toHaveBeenCalledTimes(1);
    expect(await addresses()).toEqual([ADDRESSES[LETTER], await onRavencoin(LETTER)]);
  }, 180_000);

  it.each([
    ['it takes no wallet more', false],
    ['it takes nothing at all', true],
  ])('several wallets, the disk full from the middle on (%s), then free: each wallet once, on both chains', async (_how, nothing) => {
    const disk = new Filling();
    setStorageForTests(disk);
    disk.room = 3;
    disk.nothing = nothing;
    const keys = keysAnswering(found([], { values: { mnemonics: JSON.stringify([LETTER, LEGAL]), wifs: JSON.stringify([WIF_KEY]) } }));
    let at = await openReal(keys);
    expect(at.rows).toEqual(['Checked', `Checked. ${NO_RAVENCOIN}`, 'Not moved. It is still on your phone.']);
    expect(at.summary).toBe('2 of 3 wallets are now in the new version.');
    expect(keys.finish).not.toHaveBeenCalled();
    disk.room = Infinity;
    disk.full = false;
    at = await openReal(keys);
    expect(at.rows).toEqual(['Checked', 'Checked', 'Checked']);
    expect(at.summary).toBe("All 3 wallets are now in the new version. The old version's copies stay on your phone.");
    expect(keys.finish).toHaveBeenCalledTimes(1);
    const here = await addresses();
    expect(here).toHaveLength(6);
    expect(new Set(here).size).toBe(6);
    for (const words of [LETTER, LEGAL]) expect(here).toEqual(expect.arrayContaining([ADDRESSES[words], await onRavencoin(words)]));
    expect(here).toContain(evrmoreAddressOfWif(WIF_KEY));
  }, 180_000);

  it('a wallet removed while its Ravencoin one was owed stays removed: nothing is made, and nothing told', async () => {
    const owing = [true];
    const { service, wallets } = walletService();
    const make = service.import.getMockImplementation()!;
    service.import.mockImplementation(async (words, password, network, ...rest) => {
      if (network === 'ravencoin-mainnet' && owing[0]) throw new Error('no room');
      await make(words, password, network, ...rest);
    });
    const keys = keysAnswering(found([LETTER]));
    await (await open(keys, service)).leave('Continue');
    owing[0] = false;
    wallets.length = 0; // the person removed it
    service.import.mockClear();
    expect((await open(keys, service)).seen).toBe('nothing');
    expect(service.import).not.toHaveBeenCalled();
    expect(wallets).toEqual([]);
    // Nothing is left to do for it.
    expect(keys.finish).toHaveBeenCalledTimes(1);
  });

  it('is still owed after an open where the keys could not be read', async () => {
    const owing = [true];
    const { service, wallets } = walletService();
    const make = service.import.getMockImplementation()!;
    service.import.mockImplementation(async (words, password, network, ...rest) => {
      if (network === 'ravencoin-mainnet' && owing[0]) throw new Error('no room');
      await make(words, password, network, ...rest);
    });
    const keys = keysAnswering(found([LETTER]), { status: 'failed' }, found([LETTER]));
    await (await open(keys, service)).leave('Continue');
    expect(keys.finish).not.toHaveBeenCalled();
    await (await open(keys, service)).leave('Skip for now');
    owing[0] = false;
    expect((await open(keys, service)).seen).toBe('found');
    expect(wallets.map((w) => w.address)).toEqual([ADDRESSES[LETTER], await onRavencoin(LETTER)]);
  });

  describe("a single key that is the first key of a wallet of words says which wallet it is in", () => {
    const firstKeyOf = async (words: string) => deriveAddress(await mnemonicToSeed(words), EVRMORE_MAINNET, 0, 0, 0).wif;

    it('at the first look and at a later one, naming that wallet; a key at an address of its own says "Checked" and no more', async () => {
      const values = {
        mnemonics: JSON.stringify([LEGAL, LETTER]),
        wifs: JSON.stringify([await firstKeyOf(LETTER), WIF_KEY]),
        walletNames: JSON.stringify({ [LETTER]: 'Savings' }),
      };
      // Something unreadable at first, so the next open has news and shows its rows.
      const keys = keysAnswering(found([], { values, unreadable: ['channels'] }), found([], { values }));
      const rows = ['Checked', 'Checked', 'Checked. Its key is in “Savings”.', 'Checked'];
      expect((await openReal(keys)).rows).toEqual(rows);
      expect((await openReal(keys)).rows).toEqual(rows);
    }, 180_000);

    it('also while its Ravencoin wallet is owed, and once that is made', async () => {
      const disk = new Filling();
      setStorageForTests(disk);
      const keys = keysAnswering(found([], { values: { mnemonics: JSON.stringify([LETTER]), wifs: JSON.stringify([await firstKeyOf(LETTER)]) } }));
      disk.noRavencoin = true;
      expect((await openReal(keys)).rows).toEqual([`Checked. ${NO_RAVENCOIN}`, `Checked. Its key is in “Wallet 1”. ${NO_RAVENCOIN}`]);
      disk.noRavencoin = false;
      expect((await openReal(keys)).rows).toEqual(['Checked', 'Checked. Its key is in “Wallet 1”.']);
    }, 180_000);

    it('but not while that wallet is not in', async () => {
      const disk = new Filling();
      setStorageForTests(disk);
      const key = await firstKeyOf(LETTER);
      // Typed in by hand on both chains, then no room for the words.
      for (const network of ['mainnet', 'ravencoin-mainnet'] as const) await new LiveWalletService(offline()).importPrivateKey(key, '', network);
      disk.room = 2;
      const keys = keysAnswering(found([], { values: { mnemonics: JSON.stringify([LETTER]), wifs: JSON.stringify([key]) } }));
      expect((await openReal(keys)).rows).toEqual(['Not moved. It is still on your phone.', 'Checked']);
    }, 180_000);
  });
});

describe('a wallet the person typed in themselves, under a password of its own', () => {
  const OWN = 'Already here, under the password you gave it.';
  const row = () => screen.getByTestId('live-magic-wallet-words-0').lastElementChild!.textContent;
  /** LETTER's Evrmore wallet, not ours to open. */
  const typed = () => {
    const made = walletService();
    made.wallets.push({ id: 'typed', passwordless: false, kind: 'seed', family: 'utxo', address: ADDRESSES[LETTER], active: true } as WalletSummary);
    return made;
  };

  it('is said to be here, never "Checked"', async () => {
    const { service } = typed();
    show(keysAnswering(found([LETTER])), service);
    await screen.findByTestId('live-magic-import-summary');
    expect(row()).toBe(OWN);
    expect(screen.getByTestId('live-magic-wallet-words-0').lastElementChild!.className).toBe('text-dim');
    expect(text()).not.toContain('Checked');
  });

  it('is said so also while its Ravencoin wallet is owed, and at a later open', async () => {
    const owing = [true];
    const { service } = typed();
    const make = service.import.getMockImplementation()!;
    service.import.mockImplementation(async (words, password, network, ...rest) => {
      if (owing[0]) throw new Error('no room');
      await make(words, password, network, ...rest);
    });
    const keys = keysAnswering(found([LETTER]));
    const at = await open(keys, service);
    expect(row()).toBe(`${OWN} ${NO_RAVENCOIN}`);
    expect(screen.getByTestId('live-magic-wallet-words-0').lastElementChild!.className).toBe('banner warning');
    await at.leave('Continue');
    owing[0] = false;
    expect((await open(keys, service)).seen).toBe('found');
    expect(row()).toBe(OWN);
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
    service.importPrivateKey.mockImplementation(async (_key, _password, network, _name, told) => {
      wallets.forEach((w) => (w.active = false));
      const id = `w${wallets.length}`;
      const { privateKey, compressed } = parsePrivateKey(WIF);
      const address = network === 'ravencoin-mainnet' ? privateKeyToDerived(privateKey, RAVENCOIN_MAINNET, compressed).address : evrmoreAddressOfWif(WIF);
      wallets.push({ id, passwordless: true, kind: 'pk', family: 'utxo', address, active: true } as WalletSummary);
      told?.onSaved?.(id);
      return undefined;
    });
    return service;
  };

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

  it('says so of the wallet of words also when a single key beside it was not moved', async () => {
    show(keysAnswering(found([], { values: { mnemonics: JSON.stringify([LETTER]), wifs: JSON.stringify([WIF]) } })));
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

  const TOGETHER =
    "The old version could show all your wallets together, on Evrmore and Ravencoin at once. Here the home screen shows one wallet on one network at a time. To see your other wallets, tap the wallet's name at the top of the home screen. To see a wallet on Ravencoin, tap Evrmore at the top, then tap Ravencoin. The addresses listed here are the Evrmore ones.";
  const DAILY = 'Satori Daily is on Base. To see it, tap Evrmore at the top of the home screen, then Base, and open it there.';
  const others = () => screen.queryByTestId('live-magic-import-others')?.textContent ?? null;
  /** Phrases, and a Daily key made up for this test, which the stand-in takes. */
  const withDaily = (...phrases: string[]) => {
    const key = `0x${'07'.repeat(32)}`;
    const { service, wallets } = walletService();
    service.importPrivateKey.mockImplementation(async (_key, _password, _network, _name, told) => {
      wallets.forEach((w) => (w.active = false));
      wallets.push({ id: 'daily', passwordless: true, kind: 'pk', family: 'evm', address: evmAddressOfKey(key), active: true } as WalletSummary);
      told?.onSaved?.('daily');
      return undefined;
    });
    show(keysAnswering(found([], { values: { mnemonics: JSON.stringify(phrases), 'daily.evmPrivateKey': key } })), service);
  };

  it('two wallets in: the old version could show them together, here home shows one, and where the other is', async () => {
    show(keysAnswering(found([LETTER, LEGAL])));
    await summary();
    expect(ravencoin()).toBe(TOGETHER);
    expect(others()).toBeNull();
  });

  it('of two, one not moved: not a word of the others', async () => {
    show(keysAnswering(found([LETTER, LEGAL])), walletService([LEGAL]).service);
    await summary();
    expect(ravencoin()).toBe(RAVENCOIN);
    expect(others()).toBeNull();
  });

  it("one wallet of words and Satori Daily: where Daily is, which the wallet's name does not list", async () => {
    withDaily(LETTER);
    await summary();
    expect(ravencoin()).toBe(RAVENCOIN);
    expect(others()).toBe(`The home screen shows one wallet at a time. ${DAILY}`);
  });

  it('two wallets of words and Satori Daily: both ways are said', async () => {
    withDaily(LETTER, LEGAL);
    await summary();
    expect(ravencoin()).toBe(TOGETHER);
    expect(others()).toBe(DAILY);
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
  const locked = () => {
    const { service } = walletService();
    service.hasAppPassword.mockResolvedValue(true);
    return service;
  };
  it.each([
    ['lost', "The old version's keys cannot be opened"],
    ['failed', "The old version's keys could not be read right now"],
  ] as const)('when the keys are %s', async (status, words) => {
    show(keysAnswering({ status }));
    await screen.findByTestId(`live-magic-import-${status}`);
    expect(heading()).toBe(words);
    if (status === 'lost')
      expect(text()).toContain("The old version's keys are on this phone but cannot be opened, so no wallet was made from them.");
  });

  /** The keys were read: what failed is the moving, and the screen says no other. */
  const moving = async () => {
    await screen.findByTestId('live-magic-import-failed');
    expect(heading()).toBe('The wallets could not be moved in right now');
    expect(text()).toContain('Try again now, or skip: the app tries again each time it opens.');
    expect(text()).not.toContain('once it can read them');
  };

  it('when the app password cannot be tried', async () => {
    const service = locked();
    service.unlockApp.mockRejectedValue(new Error('no'));
    show(keysAnswering(found([LETTER, LEGAL])), service);
    fireEvent.change(await screen.findByTestId('live-magic-password'), { target: { value: 'a password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await moving();
  });

  it('when the move itself fails', async () => {
    const { service } = walletService();
    service.listWallets.mockRejectedValue(new Error('no'));
    show(keysAnswering(found([LETTER, LEGAL])), service);
    await moving();
  });

  const ASKS = "Your app password protects your wallets. Enter it to move the old version's wallets in under it.";

  it('at the app password, at the first look', async () => {
    show(keysAnswering(found([LETTER, LEGAL])), locked());
    await screen.findByTestId('live-magic-import-password');
    expect(heading()).toBe('We found 2 wallets from the old version');
    expect(screen.getByText(ASKS)).toBeTruthy();
  });

  it('at the app password, at a later open', async () => {
    await writeMagicNote({ in: ['words-0'], told: 'earlier' });
    show(keysAnswering(found([LETTER, LEGAL, ZOO])), locked());
    await screen.findByTestId('live-magic-import-password');
    expect(screen.getByText(`Not everything from the old version is in yet. ${ASKS}`)).toBeTruthy();
  });
});

describe('asked for again (the button where a wallet is added)', () => {
  const offline = () => ({ connect: async () => {}, isConnected: () => false, endpoint: () => 'wss://fake', close: () => {}, setPoolChain: () => {} }) as unknown as ElectrumClient;
  const real = () => new LiveWalletService(offline());
  /** The phone's plugin: once marked over, it reads only when asked again. */
  function phone(...answers: MagicKeysAnswer[]) {
    const keys = keysAnswering(...answers);
    const read = keys.read;
    let over = false;
    return {
      read: vi.fn(async (again?: boolean): Promise<MagicKeysAnswer> => (over && !again ? { status: 'done' } : read())),
      kept: keys.kept,
      finish: vi.fn(async () => {
        over = true;
      }),
    };
  }
  /** One showing of the screen, until it asks something of the person or leaves by itself. */
  async function visit(keys: ReturnType<typeof phone>, again: boolean, service: MagicTarget & Pick<LiveWalletService, 'lockApp'> = real()) {
    cleanup();
    const onDone = vi.fn();
    render(<LiveMagicImport keys={keys} onDone={onDone} service={service} again={again} />);
    await waitFor(() => expect(onDone.mock.calls.length > 0 || screen.queryByText('Continue') || screen.queryByText('Try again') || screen.queryByTestId('live-magic-password')).toBeTruthy(), { timeout: 60_000 });
    const seen = screen.queryByTestId(/^live-magic-import-(found|lost|failed|password)$/)?.getAttribute('data-testid')?.replace('live-magic-import-', '') ?? 'nothing';
    const leave = async (button = 'Continue') => {
      fireEvent.click(screen.getByText(button));
      await waitFor(() => expect(onDone).toHaveBeenCalled());
    };
    return { seen, leave };
  }
  const names = async () => (await real().listWallets()).map((w) => w.name);
  const remove = async (name: string) => real().removeWallet((await real().listWallets()).find((w) => w.name === name)!.id);
  const ALL = ['Wallet 1', 'Wallet 1 (Ravencoin)', 'Wallet 2', 'Wallet 2 (Ravencoin)'];
  const LEFT = ['Wallet 1', 'Wallet 1 (Ravencoin)'];
  const removeSecond = async () => {
    await remove('Wallet 2');
    await remove('Wallet 2 (Ravencoin)');
  };

  it('reads though the move is over, brings a removed wallet back, and after it an ordinary open brings back nothing', async () => {
    const keys = phone(found([LETTER, LEGAL]));
    await (await visit(keys, false)).leave();
    await removeSecond();
    expect((await visit(keys, false)).seen).toBe('nothing');
    expect(await names()).toEqual(LEFT);
    const back = await visit(keys, true);
    expect(back.seen).toBe('found');
    expect(text()).toContain("Both wallets are now in the new version. The old version's copies stay on your phone.");
    expect(await names()).toEqual(ALL);
    await back.leave();
    expect(keys.read.mock.calls.map(([again]) => !!again)).toEqual([false, false, true]);
    await removeSecond();
    expect((await visit(keys, false)).seen).toBe('nothing');
    expect(await names()).toEqual(LEFT);
  }, 180_000);

  it('brings back also where the move is not over and was told of, and what is removed after stays removed', async () => {
    // The app's copy of the channels is never made, so the move is never over.
    const keys = phone(found([LETTER, LEGAL], { copied: false }));
    await (await visit(keys, false)).leave();
    await removeSecond();
    const back = await visit(keys, true);
    expect(back.seen).toBe('found');
    expect(await names()).toEqual(ALL);
    await back.leave();
    await removeSecond();
    expect((await visit(keys, false)).seen).toBe('nothing');
    expect(await names()).toEqual(LEFT);
    expect(keys.finish).not.toHaveBeenCalled();
  }, 180_000);

  it('keeps what it brought in, so that removed again it stays removed, though the move was not over for it', async () => {
    const failing = [LEGAL];
    const { service, wallets } = walletService(failing);
    // The app's copy of the channels is never made, so every open looks again.
    const keys = phone(found([LETTER, LEGAL], { copied: false }));
    await (await visit(keys, false, service)).leave();
    failing.length = 0;
    await (await visit(keys, true, service)).leave();
    wallets.length = 0; // removed, all of them
    expect((await visit(keys, false, service)).seen).toBe('nothing');
    expect(wallets).toEqual([]);
  });

  it('asks the app password where the app is not unlocked, though an ordinary open would have nothing to ask for', async () => {
    const { service } = walletService();
    service.hasAppPassword.mockResolvedValue(true);
    await writeMagicNote({ in: ['words-0'], told: 'before' });
    const keys = phone(found([LETTER]));
    service.listWallets.mockResolvedValue([{ id: 'w0', kind: 'seed', family: 'utxo', address: ADDRESSES[LETTER], passwordless: false, appProtected: false, active: true } as WalletSummary]);
    const at = await visit(keys, true, service);
    expect(at.seen).toBe('password');
    expect(text()).not.toContain('Not everything from the old version is in yet.');
    expect(text()).not.toContain('next time the app opens');
    expect(text()).toContain('Nothing was deleted.');
    await at.leave('Cancel');
    expect(service.import).not.toHaveBeenCalled();
    expect(keys.finish).not.toHaveBeenCalled();
  });

  it.each(['lost', 'failed'] as const)('says "%s" though an earlier open said it, and promises no later try', async (status) => {
    await writeMagicNote({ in: [], told: status });
    const at = await visit(phone({ status }), true);
    expect(at.seen).toBe(status);
    expect(text()).not.toMatch(/each time it opens/);
    if (status === 'lost') return at.leave();
    await at.leave('Cancel');
  });

  it('with a wallet not moved, says to press the button again, not that the app tries by itself', async () => {
    const { service } = walletService([LEGAL]);
    await visit(phone(found([LETTER, LEGAL])), true, service);
    // The app had no wallet when the screen came: the run made one.
    expect(text()).toContain("To try again, tap “Add wallet”, then “Bring in the old version's wallets again”.");
    expect(text()).not.toContain('each time it opens');
  });

  it('with no wallet moved and none in the app, names the button alone', async () => {
    const { service } = walletService([LETTER]);
    await visit(phone(found([LETTER])), true, service);
    expect(text()).toContain("To try again, tap “Bring in the old version's wallets again”.");
  });

  it.each([
    [0, "To try again, tap “Bring in the old version's wallets again”."],
    [1, "To try again, tap “Add wallet”, then “Bring in the old version's wallets again”."],
  ])('where the keys cannot be opened (wallets in the app: %i), says what to tap', async (count, sentence) => {
    const { service, wallets } = walletService();
    if (count) wallets.push({ id: 'w0', address: ADDRESSES[ZOO] } as WalletSummary);
    await visit(phone({ status: 'lost' }), true, service);
    expect(text()).toContain(sentence);
  });

  it('says so where the old version kept no wallet', async () => {
    const keys = phone(found([]));
    const at = await visit(keys, true);
    expect(at.seen).toBe('found');
    expect(screen.getByRole('heading').textContent).toBe('The old version kept no wallets on this phone');
    expect(screen.queryByTestId('live-magic-import-summary')).toBeNull();
    await at.leave();
  });
});

describe("left (another app, the screen off), and pressed while the password is checked", () => {
  const APP_PASSWORD = 'the app password';
  const slow = { timeout: 60_000 };
  const state = () => useLiveStore.getState();

  afterEach(async () => {
    state().stopAutoRefresh();
    await act(async () => state().lock());
    useLiveStore.setState(useLiveStore.getInitialState(), true);
    Reflect.deleteProperty(document, 'visibilityState');
    fingerprint.check = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Left or come back to, as the web view tells it. */
  function left(gone: boolean) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (gone ? 'hidden' : 'visible') });
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
  }
  const typePassword = () => fireEvent.change(screen.getByTestId('live-magic-password'), { target: { value: APP_PASSWORD } });
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  /** The first open as App has it: this screen, then the wallet, both on the page's own wallet service. */
  function FirstOpen({ keys }: { keys: ReturnType<typeof keysAnswering> }) {
    const [done, setDone] = useState(false);
    return done ? <LiveApp /> : <LiveMagicImport keys={keys} onDone={() => setDone(true)} />;
  }

  /** A later open with an app password: the first of the old version's two wallets is in, the other waits.
   *  The screen asks the password, which is typed. */
  async function laterOpen() {
    await runMagicImport(liveService(), planMagicImport({ mnemonics: JSON.stringify([LETTER]) }).items);
    expect(await liveService().setAppPassword(APP_PASSWORD)).toBe(true);
    liveService().lockApp();
    render(
      <StrictMode>
        <FirstOpen keys={keysAnswering(found([LETTER, LEGAL]))} />
      </StrictMode>,
    );
    await screen.findByTestId('live-magic-import-password', {}, slow);
    typePassword();
  }

  /** Holds the move at the wallet it has to make, until `release`; `fails`: it then cannot be made. */
  function holdTheRun(fails = false) {
    const make = liveService().import.bind(liveService());
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    const made = vi.spyOn(liveService(), 'import').mockImplementation(async (...args) => {
      await held;
      if (fails) throw new Error('no room');
      return make(...args);
    });
    return { made, release: () => release() };
  }

  const lockScreen = () => waitFor(() => expect(state().phase).toBe('app-locked'), slow);

  it('left on its result, the app is locked: the page stays, and Continue leads to the lock screen', async () => {
    await laterOpen();
    press('Unlock');
    await screen.findByTestId('live-magic-import-summary', {}, slow);
    expect(liveService().appUnlocked()).toBe(true);
    left(true);
    expect(liveService().appUnlocked()).toBe(false);
    left(false);
    expect(text()).toContain('Both wallets are now in the new version.');
    press('Continue');
    await lockScreen();
  }, 180_000);

  it.each([
    ['gone and back while it goes', 'run', true],
    ['gone as it ends', 'run', false],
    ['gone and back while the password was still being checked', 'check', true],
  ])('left during a run, it is not cut: it says its result, and then the app is locked (%s)', async (_how, during, back) => {
    await laterOpen();
    const run = holdTheRun();
    press('Unlock');
    if (during === 'check') {
      expect(liveService().appUnlocked()).toBe(false);
      left(true);
      left(false);
    }
    await waitFor(() => expect(run.made).toHaveBeenCalled(), slow);
    if (during === 'run') {
      left(true);
      if (back) left(false);
    }
    // Nothing is locked while the run goes.
    expect(liveService().appUnlocked()).toBe(true);
    run.release();
    await waitFor(() => expect(text()).toContain('Both wallets are now in the new version.'), slow);
    await waitFor(() => expect(liveService().appUnlocked()).toBe(false));
    press('Continue');
    await lockScreen();
  }, 180_000);

  it('left during a run with nothing new to tell, the app is locked as the screen goes', async () => {
    const { items } = planMagicImport({ mnemonics: JSON.stringify([LETTER, LEGAL]) });
    // The second wallet cannot be made, and the person was told so at an earlier open.
    await writeMagicNote({ in: ['words-0'], told: magicTold(items, { 'words-0': 'already', 'words-1': 'not-moved' }, []) });
    await laterOpen();
    const run = holdTheRun(true);
    press('Unlock');
    await waitFor(() => expect(run.made).toHaveBeenCalled(), slow);
    left(true);
    left(false);
    run.release();
    await lockScreen();
    expect(liveService().appUnlocked()).toBe(false);
  }, 180_000);

  it('with no app password held, left and come back, Continue goes on as today', async () => {
    const keys = keysAnswering(found([LETTER]));
    const { service } = walletService();
    const { onDone } = show(keys, service);
    await screen.findByTestId('live-magic-import-summary');
    left(true);
    left(false);
    press('Continue');
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(keys.finish).toHaveBeenCalledTimes(1);
    expect(service.lockApp).not.toHaveBeenCalled();
  });

  /** The screen at a later open, the password's check held until `answer`. */
  async function checking() {
    const { service } = walletService();
    service.hasAppPassword.mockResolvedValue(true);
    let answer: (ok: boolean) => void = () => undefined;
    service.unlockApp.mockImplementation(() => new Promise<boolean>((done) => (answer = done)));
    const { onDone } = show(keysAnswering(found([LETTER])), service);
    await screen.findByTestId('live-magic-import-password');
    const skip = () => screen.getByRole('button', { name: 'Skip for now' });
    return { service, onDone, skip, answer: (ok: boolean) => act(async () => answer(ok)) };
  }

  it('"Skip for now" cannot be pressed while the typed password is being checked', async () => {
    const at = await checking();
    typePassword();
    press('Unlock');
    expect(at.skip()).toBeDisabled();
    fireEvent.click(at.skip());
    expect(at.onDone).not.toHaveBeenCalled();
    await at.answer(false);
    expect(at.skip()).toBeEnabled();
  });

  it("nor while the fingerprint's check is up, or what it gave is being checked", async () => {
    vi.stubGlobal('__NATIVE__', true);
    await setBiometricUnlockEnabled(true);
    let finger: (value: string | null) => void = () => undefined;
    const asked = vi.fn(() => new Promise<string | null>((done) => (finger = done)));
    fingerprint.check = asked;
    const at = await checking();
    // Asked once by itself as the screen comes.
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    expect(at.skip()).toBeDisabled();
    await act(async () => finger(null));
    expect(at.skip()).toBeEnabled();
    fireEvent.click(screen.getByTestId('live-biometric-unlock'));
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
    expect(at.skip()).toBeDisabled();
    await act(async () => finger(APP_PASSWORD));
    await waitFor(() => expect(at.service.unlockApp).toHaveBeenCalledTimes(1));
    expect(at.skip()).toBeDisabled();
    fireEvent.click(at.skip());
    expect(at.onDone).not.toHaveBeenCalled();
    await at.answer(false);
    await waitFor(() => expect(at.skip()).toBeEnabled());
  });
});
