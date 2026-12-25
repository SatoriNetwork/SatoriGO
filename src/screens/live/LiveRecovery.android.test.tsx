/**
 * @vitest-environment jsdom
 *
 * THE ANDROID APP: a person who said "Not now" has no app password, and can still save a backup
 * file of their wallets. A recovery code stays for an app password: it is a way back to one.
 * Every other build: LiveRecovery.test.tsx.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/** What the shell answers about the old version's files on this phone. */
const magic = vi.hoisted(() => ({
  kept: vi.fn<() => Promise<{ status: string }>>(async () => ({ status: 'none' })),
  read: vi.fn(async () => ({ status: 'done' })),
}));

/** What the phone's save answers (saveFile.ts). */
const share = vi.hoisted(() => vi.fn<() => Promise<false | { name: string | null }>>());

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  isAndroid: true,
  nativeShareFile: share,
  nativePhoneLock: async () => 'passed',
  nativeMagicKeys: { kept: magic.kept, read: magic.read, finish: async () => {} },
}));

import { AppRecoverPanel, RecoverySettings } from './LiveRecovery';
import { useLiveStore } from '../../store/liveStore';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  // Neither panel has the keys read to ask whether there are any.
  expect(magic.read).not.toHaveBeenCalled();
});

describe('recovery with no app password', () => {
  it('offers the backup file, and says the code needs an app password', () => {
    useLiveStore.setState({ appPasswordSet: false });
    render(<RecoverySettings />);
    expect(screen.getByTestId('live-rec-code-needs-password').textContent).toBe(
      'A recovery code needs an app password: one password for all the wallets on this phone, not the password of one wallet. You can set one in Settings, Security.',
    );
    expect(screen.queryByTestId('live-rec-code-card')).toBeNull();
    expect(screen.getByTestId('live-rec-backup-card')).toBeTruthy();
    // Nothing about a forgotten password to someone who has none.
    expect(screen.queryByTestId('live-rec-phrase-note')).toBeNull();
  });

  it('saves the file under its own password, and says what it opens', async () => {
    const exportBackup = vi.fn(async () => ({ ok: false as const, error: 'stopped here' }));
    useLiveStore.setState({ appPasswordSet: false, exportBackup });
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-backup-open'));
    const form = screen.getByTestId('live-rec-backup-form').textContent;
    expect(form).toMatch(/Anyone who has the file and this password has your wallets\./);
    expect(form).not.toMatch(/app password/i);
    fireEvent.change(screen.getByTestId('live-rec-backup-pw'), { target: { value: 'a long enough password' } });
    fireEvent.change(screen.getByTestId('live-rec-backup-pw2'), { target: { value: 'a long enough password' } });
    fireEvent.click(screen.getByTestId('live-rec-backup-save'));
    await waitFor(() => expect(exportBackup).toHaveBeenCalledWith('a long enough password'));
  });

  it('with an app password, reads as before: the code, the file and the note', () => {
    useLiveStore.setState({ appPasswordSet: true });
    render(<RecoverySettings />);
    expect(screen.getByTestId('live-rec-code-card')).toBeTruthy();
    expect(screen.getByTestId('live-rec-phrase-note')).toBeTruthy();
    expect(screen.queryByTestId('live-rec-code-needs-password')).toBeNull();
  });
  it.each([
    ['no app password', false, 'live-rec-code-needs-password'],
    ['an app password', true, 'live-rec-code-open'],
  ])('keeps its cards apart by one rule for the screen, with %s', (_, appPasswordSet, inFirst) => {
    useLiveStore.setState({ appPasswordSet });
    render(<RecoverySettings />);
    const first = screen.getByTestId(inFirst).closest<HTMLElement>('.card')!;
    const backup = screen.getByTestId('live-rec-backup-card');
    // jsdom lays nothing out: the gap is `.stack`'s (global.css), for every child of the one list.
    expect(first.parentElement!.className).toBe('stack');
    expect(first.nextElementSibling).toBe(backup);
    expect([first.getAttribute('style'), backup.getAttribute('style')]).toEqual([null, null]);
  });
});

describe('the saved backup, by name', () => {
  /** Saves a backup in the app, and reads what the screen says of it. */
  const saved = async (answer: { name: string | null }) => {
    vi.stubGlobal('__NATIVE__', true);
    share.mockResolvedValue(answer);
    const exportBackup = vi.fn(async () => ({ ok: true as const, text: '{}', fileName: 'satori-go-backup-2026-08-26.json' }));
    useLiveStore.setState({ appPasswordSet: false, exportBackup });
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-backup-open'));
    fireEvent.change(screen.getByTestId('live-rec-backup-pw'), { target: { value: 'a long enough password' } });
    fireEvent.change(screen.getByTestId('live-rec-backup-pw2'), { target: { value: 'a long enough password' } });
    fireEvent.click(screen.getByTestId('live-rec-backup-save'));
    await waitFor(() => expect(screen.getByTestId('live-rec-backup-saved')).toBeTruthy());
    return screen.getByTestId('live-rec-backup-saved').querySelector('p')!.textContent;
  };
  const REST =
    ' Keep it somewhere other than this phone, and remember the password you just chose: without it the file cannot be opened by anyone, including us.';

  it('is the name Android saved it under, and only that one', async () => {
    // A file of the name asked was there already: Android made a second one.
    expect(await saved({ name: 'satori-go-backup-2026-08-26 (1).json' })).toBe(
      `Saved as satori-go-backup-2026-08-26 (1).json.${REST}`,
    );
  });

  it('is left out where Android does not say it', async () => {
    expect(await saved({ name: null })).toBe(`Saved.${REST}`);
  });
});

describe('forgot the password, on a phone that may have had the old version', () => {
  const KEPT = 'Do not uninstall this app or clear its data: that would delete what the old version kept on this phone.';
  const floor = () => screen.getByTestId('live-recover-floor').textContent;
  /** The panel, once the phone has answered. */
  const forgot = async () => {
    useLiveStore.setState({ wallets: [] });
    await act(async () => {
      render(<AppRecoverPanel onBack={() => {}} />);
    });
  };

  it.each(['kept', 'lost', 'failed'])('says first not to uninstall it, and sends nobody to a fresh install (%s)', async (status) => {
    magic.kept.mockResolvedValue({ status });
    await forgot();
    const menu = screen.getByTestId('live-recover-menu');
    expect(screen.getByTestId('live-recover-keep').textContent).toBe(KEPT);
    expect(menu.firstElementChild).toBe(screen.getByTestId('live-recover-keep'));
    expect(floor()).toContain('on another phone.');
    expect(menu.textContent).not.toContain('fresh install');
  });

  // Not knowing yet is not knowing that it had none. The warning is right to say early: a fresh install would
  // take the old version's keys. What is left with none of the ways is not: one may still be here.
  it.each([
    ['kept', 'With none of these', 'on another phone.', true],
    ['none', 'With neither', 'on a fresh install.', false],
  ])('warns at once, and counts the ways only once the phone has answered (%s)', async (status, count, where, third) => {
    let answer!: (a: { status: string }) => void;
    magic.kept.mockReturnValue(new Promise((done) => (answer = done)));
    await forgot();
    expect(screen.getByTestId('live-recover-keep').textContent).toBe(KEPT);
    expect(screen.queryByTestId('live-recover-floor')).toBeNull();
    await act(async () => answer({ status }));
    expect(floor()).toContain(`${count}, your wallets`);
    expect(floor()).toContain(where);
    expect(screen.queryByTestId('live-recover-old-version') !== null).toBe(third);
  });

  it('says it where the phone could not be asked', async () => {
    magic.kept.mockRejectedValue(new Error('no answer'));
    await forgot();
    expect(screen.getByTestId('live-recover-keep')).toBeTruthy();
    expect(floor()).toContain('on another phone.');
  });

  it('says what it said before on a phone that never had it', async () => {
    magic.kept.mockResolvedValue({ status: 'none' });
    await forgot();
    expect(screen.queryByTestId('live-recover-keep')).toBeNull();
    expect(floor()).toContain('on a fresh install.');
  });
});
