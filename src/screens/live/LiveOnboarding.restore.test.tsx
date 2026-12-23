/**
 * @vitest-environment jsdom
 *
 * The first screen's way back in from a backup file: one quiet action after
 * create and import, leading to the SAME restore panel Settings and the lock
 * screen use (LiveRecovery.test.tsx has what that panel says and does).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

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

const realCancelRestore = useLiveStore.getState().cancelRestore;

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  useLiveStore.setState({ pendingMnemonic: null, addingWallet: false, cancelRestore: vi.fn() });
});

afterEach(() => {
  useLiveStore.setState({ addingWallet: false, cancelRestore: realCancelRestore });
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

  it('is not offered when a wallet is being added to an app that has some', () => {
    useLiveStore.setState({ addingWallet: true });
    render(<LiveOnboarding />);
    expect(screen.queryByTestId('live-choose-restore')).toBeNull();
  });
});
