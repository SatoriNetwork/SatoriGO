/**
 * @vitest-environment jsdom
 *
 * The first screen's way back in from a backup file: one quiet action after
 * create and import, leading to the SAME restore panel Settings and the lock
 * screen use (LiveRecovery.test.tsx has what that panel says and does).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../services/chain/liveWallet', () => {
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    async exists() {
      return false;
    }
    async listWallets() {
      return [];
    }
    activeWalletId() {
      return null;
    }
    isUnlocked() {
      return false;
    }
    activeWalletFamily() {
      return 'utxo';
    }
    evmChainKey() {
      return null;
    }
    getProvider() {
      return {};
    }
    lock() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});

import { LiveOnboarding } from './LiveOnboarding';
import { useLiveStore } from '../../store/liveStore';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { pressPhoneBack } from '../../test/pressBack';

const realCancelRestore = useLiveStore.getState().cancelRestore;
const realReadBackupFile = useLiveStore.getState().readBackupFile;
const realApplyRestore = useLiveStore.getState().applyRestore;

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  useLiveStore.setState({ pendingMnemonic: null, addingWallet: false, cancelRestore: vi.fn() });
});

afterEach(() => {
  useLiveStore.setState({ addingWallet: false, cancelRestore: realCancelRestore, readBackupFile: realReadBackupFile, applyRestore: realApplyRestore });
  cleanup();
  vi.restoreAllMocks();
});

describe('first screen: restore from a backup file', () => {
  it('is the last and the quiet one of the ways in', () => {
    render(<LiveOnboarding />);
    const buttons = screen.getAllByRole('button');
    const restore = screen.getByTestId('live-choose-restore');
    expect(buttons[buttons.length - 1]).toBe(restore);
    expect(restore).toHaveTextContent(/^Restore from a backup file$/);
    expect(restore.className).toContain('btn-ghost');
  });

  it('leads to the restore panel that is there already, and Back returns with nothing held', () => {
    render(<LiveOnboarding />);
    fireEvent.click(screen.getByTestId('live-choose-restore'));

    // The panel itself, by its own ids, not a second one like it.
    expect(screen.getByTestId('live-rec-restore-form')).toBeInTheDocument();
    expect(screen.getByTestId('live-rec-restore-pick')).toHaveTextContent('Choose a backup file');
    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('Restore from a backup file');
    expect(screen.queryByTestId('live-choose-restore')).toBeNull();

    fireEvent.click(screen.getByTestId('live-restore-file-back'));
    expect(screen.getByTestId('live-choose-restore')).toBeInTheDocument();
    expect(screen.queryByTestId('live-rec-restore-form')).toBeNull();
    // A file opened and then left is not kept.
    expect(useLiveStore.getState().cancelRestore).toHaveBeenCalled();
  });

  it('asks for the file with no name for the app, which is called otherwise on a phone', () => {
    render(<LiveOnboarding />);
    fireEvent.click(screen.getByTestId('live-choose-restore'));
    const words = screen.getByTestId('live-restore-file').textContent ?? '';
    expect(words).toContain('Choose the backup file you saved. You will need the password you gave it.');
    expect(words).not.toMatch(/Satori/);
  });

  /** The first screen, a backup file opened on it, ready to be restored. */
  async function openFile() {
    const preview = {
      createdAt: '2026-08-26T10:00:00.000Z',
      wallets: [
        { id: 'a', name: 'Savings', network: 'mainnet', createdAt: 1, active: false, kind: 'seed' as const, address: 'EXaddr', passwordless: false, family: 'utxo' as const },
      ],
      losing: [],
      gaining: [],
      alreadyHere: [],
      canMerge: false,
      bringsMore: false,
      deviceEmpty: true,
      hasAppPassword: false,
      hasRecoveryCode: false,
      records: 'none' as const,
    };
    useLiveStore.setState({ readBackupFile: vi.fn(async () => ({ ok: true as const, preview })) });
    render(<LiveOnboarding />);
    fireEvent.click(screen.getByTestId('live-choose-restore'));
    const file = new File(['{}'], 'backup.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => '{}' });
    fireEvent.change(screen.getByTestId('live-rec-restore-file'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByTestId('live-rec-restore-pw')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('live-rec-restore-pw'), { target: { value: 'file-pw' } });
    fireEvent.click(screen.getByTestId('live-rec-restore-read'));
    await waitFor(() => expect(screen.getByTestId('live-rec-restore-preview')).toBeInTheDocument());
  }

  it('has one way back with a file open, and it leaves nothing held', async () => {
    await openFile();

    expect(screen.queryByTestId('live-rec-restore-cancel')).toBeNull();
    fireEvent.click(screen.getByTestId('live-restore-file-back'));
    expect(screen.getByTestId('live-choose-restore')).toBeInTheDocument();
    expect(useLiveStore.getState().cancelRestore).toHaveBeenCalled();
  });

  // Left mid-write, the first screen offers the old version's wallets while the file's are still coming in.
  it('is not left while the restore is being written: its Back is off and the phone\'s does nothing', async () => {
    let written = () => {};
    const writing = new Promise<void>((done) => (written = done));
    useLiveStore.setState({ applyRestore: vi.fn(async () => writing.then(() => ({ ok: true as const }))) });
    await openFile();

    fireEvent.click(screen.getByTestId('live-rec-restore-replace'));
    const back = screen.getByTestId('live-restore-file-back');
    expect(back).toBeDisabled();
    pressPhoneBack();
    expect(screen.getByTestId('live-rec-restore-preview')).toBeInTheDocument();
    expect(useLiveStore.getState().cancelRestore).not.toHaveBeenCalled();
    await act(async () => written());
    expect(screen.getByTestId('live-choose-restore')).toBeInTheDocument();
  });

  it('can be left again where the restore could not be written', async () => {
    useLiveStore.setState({ applyRestore: vi.fn(async () => ({ ok: false as const, error: 'Could not write the restore.' })) });
    await openFile();

    await act(async () => void fireEvent.click(screen.getByTestId('live-rec-restore-replace')));
    expect(screen.getByText('Could not write the restore.')).toBeInTheDocument();
    expect(screen.getByTestId('live-restore-file-back')).toBeEnabled();
  });

  it('is not offered when a wallet is being added to an app that has some', () => {
    useLiveStore.setState({ addingWallet: true });
    render(<LiveOnboarding />);
    expect(screen.queryByTestId('live-choose-restore')).toBeNull();
  });
});
