/**
 * @vitest-environment jsdom
 *
 * WHAT THE FIRST SCREEN SAYS BETWEEN THE PRESS AND THE END. The store reads the wallet list again before it
 * answers the press, and the offer drawn over that list said that zero of the wallets had no password. Every
 * commit of the page is recorded here, from the press until the end's page, the wallet or a lock screen stands.
 * The real app over the real store and wallet service; the phone's lock and biometric are the test's own, and
 * the biometric answers slowly, as a phone does.
 */
import { Profiler } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativeHaptic: () => undefined,
  nativePhoneLock: async () => 'passed',
  nativeBiometric: {
    kind: async () => 'fingerprint',
    save: async () => {},
    has: async () => false,
    read: async () => ({ value: null, outcome: 'cancelled' }),
    removeAll: () => new Promise<void>((done) => setTimeout(done, 100)),
  },
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { LiveApp } from './LiveApp';
import { liveService, useLiveStore } from '../../store/liveStore';
import { LiveWalletService } from '../../services/chain/liveWallet';
import type { ElectrumClient } from '../../services/chain/electrumTypes';
import { forgetPhoneLock } from '../../services/phoneLock';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const LETTER = 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above';
const APP_PW = 'one app password for all';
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

/** One wallet with no password, or two, the second in use. */
const worlds: Record<'one' | 'two', unknown> = { one: null, two: null };
beforeAll(async () => {
  const made = new MemoryStorageAdapter();
  setStorageForTests(made);
  const svc = new LiveWalletService(offline);
  await svc.import(WORDS, '', 'mainnet', 'Walk');
  worlds.one = structuredClone(await made.get('liveWallets'));
  await svc.import(LETTER, '', 'mainnet', 'Letter');
  worlds.two = structuredClone(await made.get('liveWallets'));
}, 120_000);

const store = () => useLiveStore.getState();

/** What one commit of the page shows: all its text; and, where the offer stands, what it says of the wallets
 *  and whether Set is at work on it. */
interface Drawn {
  text: string;
  offer: { says: string; atWork: boolean } | null;
}
let drawn: Drawn[] = [];
function record() {
  const offer = document.querySelector('[data-testid="live-force-app-password"]');
  const part = (id: string) => offer?.querySelector(`[data-testid="${id}"]`)?.textContent ?? '';
  drawn.push({
    text: document.body.textContent ?? '',
    offer: offer && {
      says: `${part('live-force-app-password-why')} | ${part('live-force-app-password-wallets')}`,
      atWork: !!offer.querySelector('[data-testid="live-force-app-pw-submit"] .spinner'),
    },
  });
}

beforeEach(() => {
  forgetPhoneLock();
  vi.stubGlobal('__NATIVE__', true);
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor() {
        throw new Error('no network in unit tests');
      }
    },
  );
});
afterEach(() => {
  cleanup();
  store().lock();
  store().stopAutoRefresh();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useLiveStore.setState({ phase: 'boot', wallets: [], activeWalletId: null, error: null, appUnlocked: false, appPasswordSet: false });
});

/** The app at a launch with its offer, and what the offer says. Recording begins with what is returned. */
async function offered(world: keyof typeof worlds) {
  const at = new MemoryStorageAdapter();
  await at.set('liveWallets', structuredClone(worlds[world]));
  setStorageForTests(at);
  useLiveStore.setState({ phase: 'boot', wallets: [], activeWalletId: null, error: null, appUnlocked: false });
  render(
    <Profiler id="app" onRender={record}>
      <LiveApp />
    </Profiler>,
  );
  await screen.findByTestId('live-force-app-password');
  await act(() => new Promise<void>((done) => setTimeout(done, 100)));
  drawn = [];
  record();
  return drawn[0]!.offer!.says;
}

function pressSet() {
  fireEvent.change(screen.getByTestId('live-force-app-pw-new'), { target: { value: APP_PW } });
  fireEvent.change(screen.getByTestId('live-force-app-pw-confirm'), { target: { value: APP_PW } });
  fireEvent.click(screen.getByTestId('live-force-app-pw-submit'));
}
const after = () => act(() => new Promise<void>((done) => setTimeout(done, 300)));

const said = () => drawn.map((d) => d.text).join('\n');
/** The offer's words in each commit that has it, and each once. */
const offers = () => [...new Set(drawn.flatMap((d) => (d.offer ? [d.offer.says] : [])))];
const noneFalse = () => {
  expect(said()).not.toContain('Zero of your');
  expect(said()).not.toContain('Wallets with no password: .');
};
/** Every commit of the offer from the first that shows Set at work has it still at work: it never stands idle
 *  again before the screen is gone. */
const neverIdleAgain = () => {
  const offerCommits = drawn.flatMap((d) => (d.offer ? [d.offer.atWork] : []));
  const from = offerCommits.indexOf(true);
  expect(from).toBeGreaterThanOrEqual(0);
  expect(offerCommits.slice(from)).not.toContain(false);
};
const listNow = async () => (await liveService().listWallets()).map((w) => [w.name, !!w.appProtected, !!w.passwordless]);

describe.each(['one', 'two'] as const)('"Not now" with %s wallet(s)', (world) => {
  it('says of the wallets what it said at the press, until the wallet stands', async () => {
    const atPress = await offered(world);
    fireEvent.click(screen.getByTestId('live-force-app-pw-not-now'));
    await waitFor(() => expect(store().phase).toBe('ready'));
    await after();
    expect(offers()).toEqual([atPress]);
    noneFalse();
  });
});

describe('Set on the first screen', () => {
  it('two wallets: the offer speaks of them as at the press until the end page stands', async () => {
    const atPress = await offered('two');
    pressSet();
    await screen.findByTestId('live-force-app-password-done', undefined, { timeout: 20_000 });
    await after();
    expect(offers()).toEqual([atPress]);
    noneFalse();
    neverIdleAgain();
    expect(await listNow()).toEqual([
      ['Walk', true, false],
      ['Letter', true, false],
    ]);
  });

  it('one wallet: straight in, the offer at work with the same words until the wallet stands', async () => {
    const atPress = await offered('one');
    pressSet();
    await waitFor(() => expect(store().phase).toBe('ready'), { timeout: 20_000 });
    await after();
    expect(offers()).toEqual([atPress]);
    noneFalse();
    neverIdleAgain();
    expect(screen.queryByTestId('live-force-app-password')).not.toBeInTheDocument();
    expect(liveService().isUnlocked()).toBe(true);
    expect(await listNow()).toEqual([['Walk', true, false]]);
  });

  /** The phone refuses the store's read `times` over, from the moment the password is written. */
  function refuseReadsOnceWritten(times: number) {
    const real = liveService().setAppPassword.bind(liveService());
    vi.spyOn(liveService(), 'setAppPassword').mockImplementationOnce(async (...args) => {
      const written = await real(...args);
      const asked = vi.spyOn(liveService(), 'hasAppPassword');
      for (let i = 0; i < times; i++) asked.mockRejectedValueOnce(new Error('The phone could not read.'));
      return written;
    });
  }

  it.each([1, 2])('one wallet, the hand-over refused %i time(s): the end page says it is set, and Continue opens', async (times) => {
    const atPress = await offered('one');
    refuseReadsOnceWritten(times);
    pressSet();
    const end = await screen.findByTestId('live-force-app-password-done', undefined, { timeout: 20_000 });
    await after();
    expect(end).toHaveTextContent('Your app password is set');
    expect(end).toHaveTextContent(/Walk\S? is protected by it now/);
    expect(offers()).toEqual([atPress]);
    noneFalse();
    neverIdleAgain();
    // Each refusal but the first is a press that leaves the page as it is.
    for (let i = 1; i < times; i++) {
      fireEvent.click(screen.getByTestId('live-force-app-password-continue'));
      await after();
      expect(screen.getByTestId('live-force-app-password-continue')).toBeEnabled();
      expect(store().phase).toBe('force-app-password');
    }
    fireEvent.click(screen.getByTestId('live-force-app-password-continue'));
    await waitFor(() => expect(store().phase).toBe('ready'));
    expect(liveService().isUnlocked()).toBe(true);
    expect(await listNow()).toEqual([['Walk', true, false]]);
  });

  it('refused with nothing written: the offer again, as at the press, and pressable', async () => {
    const atPress = await offered('two');
    vi.spyOn(liveService(), 'setAppPassword').mockResolvedValueOnce(false);
    pressSet();
    await screen.findByTestId('live-force-app-pw-error');
    expect(offers()).toEqual([atPress]);
    noneFalse();
    expect(screen.getByTestId('live-force-app-pw-submit')).toBeEnabled();
    expect(drawn.at(-1)!.offer!.atWork).toBe(false);
  });

  it('a move that fails part way: the offer again, true to the list as it is now', async () => {
    const atPress = await offered('two');
    const inner = liveService() as unknown as { migrateEntryToAppKey: (...args: unknown[]) => Promise<void> };
    const real = inner.migrateEntryToAppKey.bind(inner);
    vi.spyOn(inner, 'migrateEntryToAppKey')
      .mockImplementationOnce(real)
      .mockRejectedValueOnce(new Error('The phone could not write.'));
    pressSet();
    await screen.findByTestId('live-force-app-pw-error', undefined, { timeout: 20_000 });
    await after();
    noneFalse();
    const last = drawn.at(-1)!.offer!;
    expect(offers()).toEqual([atPress, last.says]);
    expect(last.says).toContain('One of your two wallets opens with no password at all.');
    expect(last.says).toContain('Wallet with no password: Letter.');
    expect(last.atWork).toBe(false);
  });

  it.each([
    ['one', [['Walk', true, false]]],
    ['two', [['Walk', true, false], ['Letter', true, false]]],
  ] as const)('%s wallet(s), every one moved and then a failure: no offer over a list with none left', async (world, moved) => {
    const atPress = await offered(world);
    const real = liveService().migratePasswordlessWallets.bind(liveService());
    vi.spyOn(liveService(), 'migratePasswordlessWallets').mockImplementationOnce(async () => {
      await real();
      throw new Error('The phone could not read.');
    });
    pressSet();
    await waitFor(
      () => expect(world === 'one' ? store().phase === 'ready' : !!screen.queryByTestId('live-force-app-password-done')).toBe(true),
      { timeout: 20_000 },
    );
    await after();
    expect(offers()).toEqual([atPress]);
    noneFalse();
    expect(await listNow()).toEqual(moved);
  });

  // One wallet alone: the screen goes straight on to the hand-over. With two it hands over at Continue only, and
  // Continue goes with the screen.
  it('one wallet, a lock while it moves: the app lock stands, and the hand-over opens nothing', async () => {
    const atPress = await offered('one');
    const finish = store().finishForcedAppPassword;
    let handOver: Promise<void> | undefined;
    useLiveStore.setState({ finishForcedAppPassword: () => (handOver = finish()) });
    const real = liveService().migratePasswordlessWallets.bind(liveService());
    vi.spyOn(liveService(), 'migratePasswordlessWallets').mockImplementationOnce(async () => {
      const moved = await real();
      store().lock();
      return moved;
    });
    pressSet();
    await screen.findByTestId('live-app-lock', undefined, { timeout: 20_000 });
    // To the end of the hand-over: one that opens anything derives a key first, and says so only then.
    await waitFor(() => expect(handOver).toBeDefined(), { timeout: 20_000 });
    await act(() => handOver!);
    expect(offers()).toEqual([atPress]);
    noneFalse();
    expect(store().phase).toBe('app-locked');
    expect(store().error).toBeNull();
    expect(liveService().isUnlocked()).toBe(false);
    expect(liveService().appUnlocked()).toBe(false);
    expect(screen.getByTestId('live-app-lock')).toBeInTheDocument();
  });
});
