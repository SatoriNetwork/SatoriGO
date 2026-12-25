/**
 * @vitest-environment jsdom
 *
 * A RECOVERY CODE BEING MADE OR REMOVED HOLDS ITS SCREEN, until it ends. Left in that second, a new code is
 * saved that was never shown, and one written down before no longer opens the wallet. The Android app, the
 * whole of it, with the real store and wallet service; the phone's lock and the servers are stand-ins.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/** What the Android shell was told about the secure window, and when it answers. */
const shell = vi.hoisted(() => ({ told: [] as boolean[], answers: Promise.resolve() }));
vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativePhoneLock: async () => 'passed',
  nativeSecureWindow: (on: boolean) => {
    shell.told.push(on);
    return shell.answers;
  },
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
import { laidOut, pressPhoneBack, unanswered } from '../../test/pressBack';

// Real scrypt, several times a test: see recovery.test.ts.
vi.setConfig({ testTimeout: 180_000 });

const real = useLiveStore.getState();

afterEach(() => {
  useLiveStore.setState({ createRecoveryCode: real.createRecoveryCode, removeRecoveryCode: real.removeRecoveryCode });
  useLiveStore.getState().stopAutoRefresh();
  cleanup();
});

const PASSWORD = 'the app password';
const shown = (id: string) => screen.findByTestId(id, undefined, { timeout: 60_000 });
const press = async (id: string) => fireEvent.click(await shown(id));
const there = (id: string) => screen.queryByTestId(id) !== null;

/** A press on a page that is laid out: a held Back is seen only there. */
const click = (element: () => HTMLElement) => () => laidOut(() => fireEvent.click(element()));
const byId = (id: string) => click(() => screen.getByTestId(id));
const arrow = click(() => screen.getByRole('button', { name: 'Back' }));

/** Each way off the code's panel: off the screen, or to another panel of it. */
const WAYS = {
  "the section's arrow": arrow,
  "the phone's Back": pressPhoneBack,
  'the Wallet tab': byId('live-tab-assets'),
  'the Activity tab': byId('live-tab-activity'),
  'the Settings tab': byId('live-settings-btn'),
  'the Satori tab': byId('live-tab-network'),
  "the code's own button": byId('live-rec-code-open'),
  'Save a backup': byId('live-rec-backup-open'),
  'Restore': byId('live-rec-restore-open'),
};

function pressEachAndStay(still: string) {
  for (const [way, go] of Object.entries(WAYS)) {
    go();
    expect(there(still), `${still} after ${way}`).toBe(true);
  }
}

/** Settings > Recovery > the code's panel, a password typed. With `code`, one was made before. */
async function atTheCode({ code = false, typed = PASSWORD } = {}) {
  const s = await fresh();
  await declineOffer();
  await s().importWallet(WORDS_A, '', 'Savings', 'mainnet');
  expect((await s().setAppPassword(PASSWORD)).ok).toBe(true);
  if (code) expect((await s().createRecoveryCode(PASSWORD)).ok).toBe(true);
  await s().loadWallets();
  render(<LiveApp />);
  await press('live-settings-btn');
  await press('live-settings-row-recovery');
  await press('live-rec-code-open');
  fireEvent.change(await shown('live-rec-code-pw'), { target: { value: typed } });
}

/** The store's answer, held until `end` is called. */
function holdTheStore() {
  const { answer, sent } = unanswered<void>();
  useLiveStore.setState({
    createRecoveryCode: (password) => answer.then(() => real.createRecoveryCode(password)),
    removeRecoveryCode: (password) => answer.then(() => real.removeRecoveryCode(password)),
  });
  return () => sent();
}

/** The code is drawn, and the screen can be left again. */
async function codeShownThenLeft() {
  expect((await shown('live-rec-code-value')).textContent).toMatch(/^\w{4}(-\w{4})+$/);
  expect(shell.told.at(-1)).toBe(true);
  arrow();
  expect(there('live-settings')).toBe(true);
  await waitFor(() => expect(shell.told.at(-1)).toBe(false));
}

describe('the recovery code holds its screen', () => {
  it('while it is made: not left by the arrow, Back, a tab or a button of the screen, and then shown', async () => {
    await atTheCode();
    const end = holdTheStore();
    await press('live-rec-code-create');

    pressEachAndStay('live-rec-code-form');

    end();
    await codeShownThenLeft();
  });

  it('while the window is being made secure, the code saved and not yet drawn', async () => {
    await atTheCode();
    const window_ = unanswered<void>();
    shell.answers = window_.answer;
    try {
      await press('live-rec-code-create');
      await waitFor(() => expect(there('live-rec-code-form')).toBe(false), { timeout: 60_000 });
      expect(there('live-rec-code-shown')).toBe(false);

      pressEachAndStay('live-rec-code-card');

      window_.sent();
      await codeShownThenLeft();
    } finally {
      window_.sent();
      shell.answers = Promise.resolve();
    }
  });

  it('while it is removed, and no longer once it is', async () => {
    await atTheCode({ code: true });
    const end = holdTheStore();
    await press('live-rec-code-remove');

    pressEachAndStay('live-rec-code-form');

    end();
    await waitFor(() => expect(there('live-rec-code-form')).toBe(false), { timeout: 60_000 });
    expect(screen.getByTestId('live-rec-code-chip').textContent).toBe('Off');
    arrow();
    expect(there('live-settings')).toBe(true);
  });

  it('a making refused for a wrong password lets go: the words on the page, and the arrow leaves', async () => {
    await atTheCode({ typed: 'not the password' });
    const end = holdTheStore();
    await press('live-rec-code-create');
    arrow();
    expect(there('live-rec-code-form'), 'held while it is checked').toBe(true);

    end();
    await screen.findByText('Incorrect app password.', undefined, { timeout: 60_000 });
    arrow();
    expect(there('live-settings')).toBe(true);
  });

  it('a removal refused for a wrong password lets go: the words on the page, and a tab leaves', async () => {
    await atTheCode({ code: true, typed: 'not the password' });
    const end = holdTheStore();
    await press('live-rec-code-remove');
    byId('live-tab-assets')();
    expect(there('live-rec-code-form'), 'held while it is checked').toBe(true);

    end();
    await screen.findByText('Incorrect app password.', undefined, { timeout: 60_000 });
    byId('live-tab-assets')();
    expect(there('live-settings-view-recovery')).toBe(false);
  });
});
