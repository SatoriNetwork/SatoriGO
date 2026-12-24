/**
 * @vitest-environment jsdom
 *
 * On Android a screen that throws while it is drawn leaves words on the page, not an empty one: the real root
 * (main.tsx) and app. What the app handles itself keeps its own screen, and the iPhone and the extension keep
 * the root they had.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';

const phone = vi.hoisted(() => ({ android: false, read: vi.fn() }));

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  get isAndroid() {
    return phone.android;
  },
  get nativeMagicKeys() {
    return phone.android ? { read: phone.read, kept: vi.fn(), finish: vi.fn() } : null;
  },
}));

/** What an error's message might hold, and the page must never show. */
const IN_THE_ERROR = 'an-address-in-the-message';
function Broken(): never {
  throw new Error(IN_THE_ERROR);
}

const reload = vi.fn();
// Vitest fails a run on a window error nobody listens for, and React raises one for an error a boundary catches too.
const heard = (e: Event) => e.preventDefault();
const long = { timeout: 10_000 };

/** The app as it starts: main.tsx, on the Android phone, the iPhone or in the extension. */
async function open(on: 'android' | 'iphone' | 'extension') {
  phone.android = on === 'android';
  if (on !== 'extension') document.documentElement.dataset.native = 'true';
  document.body.innerHTML = '<div id="root"></div>';
  await import('./main');
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('location', { ...window.location, reload });
  window.addEventListener('error', heard);
  // React says every error it catches, or does not, on the console.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  window.removeEventListener('error', heard);
  vi.doUnmock('./screens/live/LiveMagicImport');
  vi.doUnmock('./screens/live/LiveApp');
  reload.mockReset();
  phone.read.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.native;
});

describe('the Android app', () => {
  it.each([
    ['the move, on the first open', () => vi.doMock('./screens/live/LiveMagicImport', () => ({ LiveMagicImport: Broken }))],
    ['the wallet, with nothing to move', () => vi.doMock('./screens/live/LiveApp', () => ({ LiveApp: Broken }))],
  ])('%s throws while drawn: the page says so, and one press opens the app again', async (_where, breakIt) => {
    phone.read.mockResolvedValue({ status: 'none' });
    breakIt();
    await open('android');

    const page = await screen.findByTestId('could-not-show', {}, long);
    expect(page.textContent).toContain('This screen could not be shown');
    expect(page.textContent).toContain('Nothing was deleted.');
    expect(page.textContent).toContain('Do not uninstall the app or clear its data: that would delete your wallets.');
    // For the one who sees it at every open, where the vault's key is gone: the way to their wallets.
    expect(page.textContent).toContain('If this comes back every time, your recovery phrase, private key or backup file opens your wallets on another phone.');
    expect(page.textContent).toContain(`Satori v${__APP_VERSION__}`);
    expect(document.body.textContent).not.toContain(IN_THE_ERROR);
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open again' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a read of the old keys that is refused keeps the move's own screen", async () => {
    phone.read.mockRejectedValue(new Error(IN_THE_ERROR));
    await open('android');

    const own = await screen.findByTestId('live-magic-import-failed', {}, long);
    expect(own.textContent).toContain("The old version's keys could not be read right now");
    expect(screen.queryByTestId('could-not-show')).toBeNull();
    expect(document.body.textContent).not.toContain(IN_THE_ERROR);
  });
});

// Last: an error nothing catches can leave work in React's test queue.
describe('the root elsewhere is as it was', () => {
  it.each(['iphone', 'extension'] as const)('%s: a screen that throws is not caught, and the page is empty', async (on) => {
    vi.doMock('./screens/live/LiveApp', () => ({ LiveApp: Broken }));
    // With nothing to catch it, React takes the whole tree down and hands the error to whoever drew: act, here.
    await expect(async () => {
      await act(() => open(on));
      await act(() => new Promise((r) => setTimeout(r, 500)));
    }).rejects.toThrow(IN_THE_ERROR);
    expect(screen.queryByTestId('could-not-show')).toBeNull();
    expect(document.getElementById('root')!.childElementCount).toBe(0);
  });
});
