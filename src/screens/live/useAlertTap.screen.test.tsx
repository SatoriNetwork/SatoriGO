/**
 * @vitest-environment jsdom
 *
 * A tapped notice at the lock screen. The app, its store, the lock screen, the wallet service and its
 * records are the real ones: the phone (its notice and its own lock) is stood in, and so is Home.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PhoneLockAnswer } from '../../platform/types';

const phone = vi.hoisted(() => ({
  notice: null as { walletId: string; to?: 'channels' } | null,
  tap: null as (() => void) | null,
  /** How many times the phone's own lock was asked. */
  asked: 0,
  /** What a key derivation waits for: a test holds an Unlock under way by it. */
  derivation: Promise.resolve(),
  /** The passwords behind the fingerprint, and what its prompt waits for. */
  saved: new Map<string, string>(),
  finger: Promise.resolve(),
}));

vi.mock('@noble/hashes/scrypt', async (original) => {
  const actual = await original<typeof import('@noble/hashes/scrypt')>();
  return {
    ...actual,
    scryptAsync: async (...args: Parameters<typeof actual.scryptAsync>) => {
      await phone.derivation;
      return actual.scryptAsync(...args);
    },
  };
});

vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativeHaptic: () => undefined,
  nativeBiometric: {
    kind: async () => 'fingerprint',
    save: async (slot: string, password: string) => void phone.saved.set(slot, password),
    has: async (slot: string) => phone.saved.has(slot),
    read: async (slot: string) => {
      const value = phone.saved.get(slot)!;
      await phone.finger;
      return { value };
    },
    removeAll: async () => phone.saved.clear(),
  },
  nativePhoneLock: async (): Promise<PhoneLockAnswer> => {
    phone.asked++;
    return 'passed';
  },
  nativeAlerts: {
    opened: async () => {
      const { notice } = phone;
      phone.notice = null;
      return notice;
    },
    onTap: (listener: () => void) => {
      phone.tap = listener;
      return () => {
        phone.tap = null;
      };
    },
  },
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('../../services/alerts/app', () => ({ joinAlerts: () => () => undefined, inFront: () => undefined }));
vi.mock('./LiveHome', async () => {
  const { useLiveStore } = await import('../../store/liveStore');
  return { LiveHome: () => <p>home of {useLiveStore((s) => s.wallets.find((w) => w.id === s.activeWalletId)?.name)}</p> };
});
vi.mock('./LiveChainTools', async () => {
  const { useLiveStore } = await import('../../store/liveStore');
  return {
    LiveChainTools: ({ open }: { open?: string }) => (
      <p>
        {open} of {useLiveStore((s) => s.wallets.find((w) => w.id === s.activeWalletId)?.name)}
      </p>
    ),
  };
});

import { LiveApp } from './LiveApp';
import { liveService, useLiveStore } from '../../store/liveStore';
import { LiveWalletService } from '../../services/chain/liveWallet';
import type { ElectrumClient } from '../../services/chain/electrumTypes';
import { forgetPhoneLock } from '../../services/phoneLock';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const THIRD_WORDS = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';

const offline = {
  connect: async () => {},
  isConnected: () => false,
  endpoint: () => 'wss://fake',
  close: () => {},
  request: async () => {
    throw new Error('no network in unit tests');
  },
  setPoolChain: () => {},
} as unknown as ElectrumClient;

/** Walk and Doge each on a password of its own, Phone on none. */
const made = new MemoryStorageAdapter();
const ids: Record<string, string> = {};
let records: Record<string, unknown>;

beforeAll(async () => {
  setStorageForTests(made);
  const svc = new LiveWalletService(offline);
  await svc.import(WORDS, 'Walk-pw', 'mainnet', 'Walk');
  await svc.import(OTHER_WORDS, 'Doge-pw', 'mainnet', 'Doge');
  await svc.import(THIRD_WORDS, '', 'mainnet', 'Phone');
  for (const w of await svc.listWallets()) ids[w.name] = w.id;
  // "Not now" was said to the app password, which is what leaves a wallet to the phone's lock.
  records = { liveWallets: await made.get('liveWallets'), appPasswordOfferDeclined: true };
}, 120_000);

const store = () => useLiveStore.getState();
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 100))));

beforeEach(() => {
  phone.notice = null;
  phone.asked = 0;
  phone.derivation = Promise.resolve();
  phone.saved.clear();
  phone.finger = Promise.resolve();
  forgetPhoneLock();
});

afterEach(() => {
  cleanup();
  store().lock();
  store().stopAutoRefresh();
  vi.unstubAllGlobals();
  useLiveStore.setState({ phase: 'boot', wallets: [], activeWalletId: null, error: null, appUnlocked: false });
});

/** The app as it starts, `last` the wallet that was open. */
async function launch(last: 'Walk' | 'Doge' | 'Phone', and: Record<string, unknown> = {}) {
  const storage = new MemoryStorageAdapter();
  for (const [key, value] of Object.entries({ ...records, ...and })) await storage.set(key, structuredClone(value));
  setStorageForTests(storage);
  liveService().adoptWallet(ids[last]);
  render(<LiveApp />);
  await waitFor(() => expect(['locked', 'ready']).toContain(store().phase));
  await settle();
}

/** What the person has in front of them, with any complaint of a password on it. */
function shown() {
  const lock = screen.queryByTestId('live-lock-selected');
  const page = lock
    ? `lock of ${within(lock).getByText(/^(Walk|Doge|Phone)$/).textContent}`
    : screen.queryByText(/ of (Walk|Doge|Phone)$/)?.textContent;
  return screen.queryByText(/Incorrect password/) ? `${page}, called a wrong password` : page;
}

/** A notice tapped with the app in front. */
async function tapped(name: string, to?: 'channels') {
  phone.notice = { walletId: ids[name], to };
  await act(async () => phone.tap?.());
  await settle();
}

async function picked(name: string) {
  fireEvent.click(screen.getByTestId('live-lock-change'));
  fireEvent.click(within(screen.getByTestId('live-lock-wallets')).getByText(name));
  await settle();
}

function typed(password: string) {
  const input = screen.getByTestId('live-unlock');
  fireEvent.change(input, { target: { value: password } });
  fireEvent.submit(input.closest('form')!);
}

/** Types it, and waits for the wallet it opens to have been open. */
async function unlocked(password: string) {
  let open = false;
  const stop = useLiveStore.subscribe((s) => void (open ||= s.phase === 'ready'));
  await act(async () => void typed(password));
  await waitFor(() => expect(open).toBe(true));
  stop();
  await settle();
}

describe('A notice of the wallet whose lock already stands', () => {
  it('leaves a wallet picked there afterwards to the person', async () => {
    await launch('Doge');
    await tapped('Doge');
    expect(shown()).toBe('lock of Doge');
    await picked('Walk');
    await unlocked('Walk-pw');
    expect(shown()).toBe('home of Walk');
  });

  it('opens its page after its password', async () => {
    await launch('Doge');
    await tapped('Doge', 'channels');
    await unlocked('Doge-pw');
    expect(shown()).toBe('channels of Doge');
  });
});

describe("A notice of a wallet with a password, where the last one opens by the phone's lock", () => {
  it("asks for its password alone, not the phone's lock first", async () => {
    phone.notice = { walletId: ids.Doge };
    await launch('Phone');
    expect(shown()).toBe('lock of Doge');
    expect(phone.asked, "times the phone's own lock was asked").toBe(0);
    await unlocked('Doge-pw');
    expect(shown()).toBe('home of Doge');
    expect(phone.asked).toBe(0);
  });
});

describe('A notice tapped while an Unlock is under way', () => {
  it.each([
    ['the password is right', 'Walk-pw'],
    ['the password is wrong', 'not-it'],
  ])("lands on the named wallet's lock, one password: %s", async (_case, password) => {
    await launch('Walk');
    let go = () => {};
    phone.derivation = new Promise<void>((done) => (go = done));
    await act(async () => void typed(password));
    await tapped('Doge');
    await act(async () => go());
    await settle();
    await settle();
    expect(shown()).toBe('lock of Doge');
    await unlocked('Doge-pw');
    expect(shown()).toBe('home of Doge');
  });
});

describe('A notice tapped while the fingerprint is asked', () => {
  it("leaves the password it hands over untried at the named wallet's lock, and saved", async () => {
    vi.stubGlobal('__NATIVE__', true);
    const slot = `wallet:${ids.Walk}`;
    phone.saved.set(slot, 'Walk-pw');
    let touch = () => {};
    phone.finger = new Promise<void>((done) => (touch = done));
    await launch('Walk', { biometricUnlock: true });
    await tapped('Doge');
    await act(async () => touch());
    await settle();
    await settle();
    expect(shown()).toBe('lock of Doge');
    expect([...phone.saved.keys()]).toEqual([slot]);
  });
});
