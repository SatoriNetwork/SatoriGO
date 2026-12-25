/**
 * @vitest-environment jsdom
 *
 * THE SETTINGS TAB, FROM A PAGE UNDER SETTINGS, SHOWS SETTINGS' FIRST PAGE, as the arrow does from a
 * section. The Android app, the whole of it, with the real store and wallet service; the phone's lock
 * and the servers are stand-ins. That the tab is held while a restore is written is
 * LiveApp.restoreTold.test.tsx's.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/** What the Android shell was told about the secure window. */
const told = vi.hoisted((): boolean[] => []);
vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativePhoneLock: async () => 'passed',
  nativeSecureWindow: async (on: boolean) => void told.push(on),
}));

// Servers that hold nothing.
vi.mock('../../services/chain/electrumClient', async (original) => {
  const { scriptedClient, served } = await import('../../test/scriptedServer');
  return {
    ...(await original<typeof import('../../services/chain/electrumClient')>()),
    createElectrumClient: () => scriptedClient(async (method, params = []) => served(method, params)),
  };
});

vi.mock('../../services/prices', async (original) => (await import('../../test/scriptedServer')).withNoPrices(await original<object>()));

import { LiveApp } from './LiveApp';
import { fresh, WORDS_A } from '../../test/wordsStore';
import { declineOffer } from '../../services/phoneLock';
import { useLiveStore } from '../../store/liveStore';
import { laidOut } from '../../test/pressBack';

// Real scrypt, several times a test: see recovery.test.ts.
vi.setConfig({ testTimeout: 180_000 });

afterEach(() => {
  useLiveStore.getState().stopAutoRefresh();
  cleanup();
});

const shown = (id: string) => screen.findByTestId(id, undefined, { timeout: 60_000 });
const press = async (id: string) => fireEvent.click(await shown(id));
const there = (id: string) => screen.queryByTestId(id) !== null;
/** The bottom bar's own button, on a page that is laid out: a held Back is seen only there. */
const tapSettingsTab = () => laidOut(() => fireEvent.click(screen.getByTestId('live-settings-btn')));

async function settingsOfOneWallet(appPassword = '') {
  const s = await fresh();
  await declineOffer();
  await s().importWallet(WORDS_A, '', 'Savings', 'mainnet');
  if (appPassword) expect((await s().setAppPassword(appPassword)).ok).toBe(true);
  await s().loadWallets();
  render(<LiveApp />);
  await press('live-settings-btn');
  await shown('live-settings');
}

describe('a tap on the Settings tab, on a page under Settings', () => {
  it('from a section: shows Settings\' first page', async () => {
    await settingsOfOneWallet();
    await press('live-settings-row-wallets');
    await shown('live-settings-view-wallets');

    tapSettingsTab();

    expect(there('live-settings-view-wallets'), 'still on Wallets').toBe(false);
    expect(there('live-settings')).toBe(true);
  });

  it('from the recovery code, deeper than a section: the first page, the code gone and the window no longer secure', async () => {
    const PASSWORD = 'the app password';
    await settingsOfOneWallet(PASSWORD);
    await press('live-settings-row-recovery');
    await press('live-rec-code-open');
    fireEvent.change(await shown('live-rec-code-pw'), { target: { value: PASSWORD } });
    await press('live-rec-code-create');
    const code = (await shown('live-rec-code-value')).textContent!;
    expect(code).toMatch(/^\w{4}(-\w{4})+$/);
    expect(told.at(-1)).toBe(true);

    tapSettingsTab();

    expect(document.body.textContent).not.toContain(code);
    expect(there('live-settings')).toBe(true);
    await waitFor(() => expect(told.at(-1)).toBe(false));
    // Recovery opened again is as it is after its arrow: the panel closed, no code.
    await press('live-settings-row-recovery');
    await shown('live-rec-code-open');
    expect(there('live-rec-code-shown')).toBe(false);
  });
});
