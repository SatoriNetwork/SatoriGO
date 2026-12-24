/**
 * @vitest-environment jsdom
 *
 * When the Android app's launch animation is told that a screen is drawn, on a start with the old version's move
 * before the wallet. The real root (main.tsx), app, store, wallet service and move; the phone's plugin and the
 * servers are stand-ins.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import type { MagicKeysAnswer } from './platform/types';

const hoisted = vi.hoisted(() => ({
  read: vi.fn<() => Promise<MagicKeysAnswer>>(),
  ready: vi.fn<() => void>(),
}));

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  isAndroid: true,
  nativeMagicKeys: { read: hoisted.read, kept: async () => ({ status: 'kept' }), finish: async () => {} },
  nativeLaunch: { ready: hoisted.ready, settled: async () => {} },
}));

// Servers that hold nothing.
vi.mock('./services/chain/electrumClient', async (original) => {
  const { scriptedClient, served } = await import('./test/scriptedServer');
  return {
    ...(await original<typeof import('./services/chain/electrumClient')>()),
    createElectrumClient: () => scriptedClient(async (method, params = []) => served(method, params)),
  };
});

vi.mock('./services/prices', async (original) => (await import('./test/scriptedServer')).withNoPrices(await original<object>()));

// A phrase BIP39 publishes among its test vectors.
const VALUES = { mnemonics: JSON.stringify(['letter advice cage absurd amount doctor acoustic avoid letter advice cage above']) };
const FOUND: MagicKeysAnswer = { status: 'found', values: VALUES, unreadable: [] };
const SCREENS = ['reading', 'found', 'password', 'failed'].map((view) => `live-magic-import-${view}`).concat('live-onboarding');

/** What was on the screen each time the animation was told that one is drawn. */
let said: string[] = [];
/** The phone's storage, the same across the app's module instances. */
let storage: import('./services/storage').KeyValueStorage;

/** main.tsx and every module afresh, as at a cold start. `before`: what the phone already holds. */
async function open(before?: () => Promise<void>): Promise<void> {
  vi.resetModules();
  const { MemoryStorageAdapter, setStorageForTests } = await import('./services/storage');
  storage ??= new MemoryStorageAdapter();
  setStorageForTests(storage);
  await before?.();
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    await import('./main');
  });
}

const shown = (testId: string) => screen.findByTestId(testId, {}, { timeout: 30_000 });
const phase = async () => (await import('./store/liveStore')).useLiveStore.getState().phase;
/** Longer than the two frames the word waits for. */
const frames = () => act(() => new Promise<void>((done) => setTimeout(done, 300)));

beforeEach(() => {
  vi.stubGlobal('__NATIVE__', true);
  said = [];
  storage = undefined as never;
  hoisted.read.mockReset();
  hoisted.ready.mockReset();
  hoisted.ready.mockImplementation(() => void said.push(SCREENS.find((id) => screen.queryByTestId(id)) ?? 'something else'));
});

afterEach(() => vi.unstubAllGlobals());

describe("the launch animation, on a start with the old version's move", () => {
  it.each([
    ['the wallets it found', 'found', async () => void hoisted.read.mockResolvedValue(FOUND)],
    ['the app password it asks for', 'password', async () => {
      hoisted.read.mockResolvedValue(FOUND);
      const { liveService } = await import('./store/liveStore');
      const { planMagicImport, runMagicImport } = await import('./services/magicImport');
      await runMagicImport(liveService(), planMagicImport(VALUES).items);
      expect(await liveService().setAppPassword('the app password')).toBe(true);
      liveService().lockApp();
    }],
    ['an end that needs the person', 'failed', async () => void hoisted.read.mockRejectedValue(new Error('refused'))],
  ])('is told of %s, the wallet not yet started', async (_what, view, before) => {
    await open(before);
    await shown(`live-magic-import-${view}`);

    await vi.waitFor(() => expect(said).toEqual([`live-magic-import-${view}`]), { timeout: 2_000 });
    expect(await phase()).toBe('boot');
  }, 120_000);

  // 'done': the move long over, which is nearly every start.
  it.each(['none', 'done'] as const)("says nothing while the old keys are read, and with '%s' the wallet's first screen says it", async (status) => {
    let answer!: (a: MagicKeysAnswer) => void;
    hoisted.read.mockReturnValue(new Promise((done) => (answer = done)));
    await open();
    await shown('live-magic-import-reading');
    await frames();
    expect(said).toEqual([]);

    await act(async () => answer({ status }));
    await shown('live-onboarding');
    await vi.waitFor(() => expect(said).toEqual(['live-onboarding']), { timeout: 2_000 });
  }, 120_000);
});
