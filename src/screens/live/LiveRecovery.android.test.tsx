/**
 * @vitest-environment jsdom
 *
 * THE ANDROID APP: a person who said "Not now" has no app password, and can still save a backup
 * file of their wallets. A recovery code stays for an app password: it is a way back to one.
 * Every other build: LiveRecovery.test.tsx.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativePhoneLock: async () => 'passed',
}));

import { RecoverySettings } from './LiveRecovery';
import { useLiveStore } from '../../store/liveStore';

afterEach(cleanup);

describe('recovery with no app password', () => {
  it('offers the backup file, and says the code needs an app password', () => {
    useLiveStore.setState({ appPasswordSet: false });
    render(<RecoverySettings />);
    expect(screen.getByTestId('live-rec-code-needs-password').textContent).toBe(
      'A recovery code needs an app password. You can set one in Settings, Security.',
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
});
