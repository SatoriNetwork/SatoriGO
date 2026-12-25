/**
 * @vitest-environment jsdom
 *
 * THE RECOVERY SURFACE (the app-password design notes §13).
 *
 * These screens hand out, and accept, things that open a wallet without its
 * password. So the tests here are mostly about what must be SAID and what must
 * NOT be reachable:
 *
 *   * the code is shown once, and the screen showing it says plainly that it is
 *     a second key rather than a convenience;
 *   * "Done" is not available until the user says they wrote it down;
 *   * a restore names, by name, the wallets it would destroy, BEFORE the button
 *     that destroys them;
 *   * merge is offered only when the service says the two sides share a record;
 *   * nothing at all is offered without an app password to recover to.
 *
 * The store is a module singleton, so its actions are replaced per test and
 * restored afterwards.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../services/chain/liveWallet', () => {
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    activeWalletFamily() {
      return 'utxo';
    }
    evmChainKey() {
      return null;
    }
    async exists() {
      return true;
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
    getProvider() {
      return {};
    }
    lock() {}
    async hasAppPassword() {
      return true;
    }
    async hasRecoveryCode() {
      return false;
    }
    appUnlocked() {
      return false;
    }
    lockApp() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});

vi.mock('../../services/prices', () => ({
  fetchPrices: async () => ({}),
}));

vi.mock('../../services/clipboard', async (original) => ({
  ...(await original<typeof import('../../services/clipboard')>()),
  copyText: vi.fn(async () => true),
}));

import { RecoverySettings, RestorePanel, AppRecoverPanel, backupFileAccept } from './LiveRecovery';
import { copyText } from '../../services/clipboard';
import { useLiveStore } from '../../store/liveStore';
import type { BackupPreview, WalletSummary } from '../../services/chain/liveWallet';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import { privateKeyToDerived } from '../../services/chain/keys';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import * as saveFile from '../../services/saveFile';

const state = () => useLiveStore.getState();

const CODE = 'K7QM-4T1B-9XYZ-2WVT-5N3P-8HJD-6RSG-QM4A';

const realActions = {
  createRecoveryCode: state().createRecoveryCode,
  removeRecoveryCode: state().removeRecoveryCode,
  unlockWithRecoveryCode: state().unlockWithRecoveryCode,
  exportBackup: state().exportBackup,
  readBackupFile: state().readBackupFile,
  applyRestore: state().applyRestore,
  cancelRestore: state().cancelRestore,
};

/** An entry of the wallet list, as the preview names it: the file's, or this device's. */
function entry(id: string, over: Partial<WalletSummary> = {}): WalletSummary {
  return {
    id,
    name: id,
    network: 'mainnet',
    createdAt: 1,
    active: false,
    kind: 'seed',
    address: '',
    passwordless: true,
    family: 'utxo',
    ...over,
  };
}

function preview(over: Partial<BackupPreview> = {}): BackupPreview {
  return {
    createdAt: '2026-08-26T10:00:00.000Z',
    wallets: [entry('w-1', { name: 'My savings' })],
    losing: [],
    gaining: [entry('w-1', { name: 'My savings' })],
    alreadyHere: [],
    canMerge: false,
    deviceEmpty: true,
    hasAppPassword: false,
    hasRecoveryCode: false,
    records: 'some',
    bringsMore: false,
    ...over,
  };
}

function seed(over: Partial<ReturnType<typeof state>> = {}) {
  useLiveStore.setState({
    appPasswordSet: true,
    recoveryCodeSet: false,
    createRecoveryCode: vi.fn(async () => ({ ok: true as const, code: CODE })),
    removeRecoveryCode: vi.fn(async () => ({ ok: true })),
    unlockWithRecoveryCode: vi.fn(async () => ({ ok: true })),
    exportBackup: vi.fn(async () => ({
      ok: true as const,
      text: '{}',
      fileName: 'satori-go-backup-2026-08-26.json',
    })),
    readBackupFile: vi.fn(async () => ({ ok: true as const, preview: preview() })),
    applyRestore: vi.fn(async () => ({ ok: true })),
    cancelRestore: vi.fn(() => {}),
    ...over,
  });
}

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  // jsdom has neither, and the download helper uses both.
  if (!URL.createObjectURL) {
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();
  }
});

afterEach(() => {
  useLiveStore.setState({ ...realActions, appPasswordSet: false, recoveryCodeSet: false, wallets: [] });
  cleanup();
  vi.restoreAllMocks();
});

/** What the box a recovery phrase is typed into tells the keyboard (LiveOnboarding.tsx): a code opens
 *  every wallet, so its boxes tell it the same, and the keyboard neither learns nor offers one. */
function expectUnlearned(box: HTMLElement) {
  expect(box.getAttribute('spellcheck')).toBe('false');
  expect(box.getAttribute('autocomplete')).toBe('off');
  expect(box.getAttribute('autocorrect')).toBe('off');
  expect(box.getAttribute('autocapitalize')).toBe('off');
}

/** What an attempt ends in is said by the form: neither emptied field is marked as the one at fault. */
function expectFormsLine(words: RegExp) {
  const line = screen.getByRole('alert');
  expect(line.textContent).toMatch(words);
  expect(line.closest('.field')).toBeNull();
  for (const id of ['live-rec-backup-pw', 'live-rec-backup-pw2']) {
    expect(screen.getByTestId(id).getAttribute('aria-invalid')).toBe('false');
  }
}

// ---------------------------------------------------------------------------
// The section as a whole
// ---------------------------------------------------------------------------

describe('recovery settings: what is offered', () => {
  it('offers nothing to recover to without an app password, and says why', () => {
    seed({ appPasswordSet: false });
    render(<RecoverySettings />);
    expect(screen.getByTestId('live-rec-needs-app-password')).toBeTruthy();
    expect(screen.queryByTestId('live-rec-code-card')).toBeNull();
    expect(screen.queryByTestId('live-rec-backup-card')).toBeNull();
  });

  it('always states the floor: no code, no file, no reset we could send', () => {
    seed();
    render(<RecoverySettings />);
    const note = screen.getByTestId('live-rec-phrase-note').textContent ?? '';
    expect(note).toMatch(/recovery phrase/i);
    // The promise nobody can make must not be implied by omission.
    expect(note).toMatch(/no reset we could send/i);
  });

  // A wallet of one key, a shared wallet's records and a payment channel come back by the file alone.
  it('does not call the backup file the only thing that survives losing the device, nor a phrase its equal: a phrase brings back one wallet', () => {
    seed();
    render(<RecoverySettings />);
    const card = screen.getByTestId('live-rec-backup-card').textContent ?? '';
    expect(card).not.toMatch(/only thing/i);
    expect(card).not.toMatch(/so does/i);
    expect(card).toContain('A recovery phrase brings back one wallet.');
  });

  it('reads Off before a code exists and On after', () => {
    seed();
    const { unmount } = render(<RecoverySettings />);
    expect(screen.getByTestId('live-rec-code-chip').textContent).toBe('Off');
    unmount();
    seed({ recoveryCodeSet: true });
    render(<RecoverySettings />);
    expect(screen.getByTestId('live-rec-code-chip').textContent).toBe('On');
  });
});

// ---------------------------------------------------------------------------
// Making a code
// ---------------------------------------------------------------------------

describe('recovery settings: the code', () => {
  it('asks for the app password, then shows the code once', async () => {
    seed();
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-code-open'));
    fireEvent.change(screen.getByTestId('live-rec-code-pw'), { target: { value: 'app-pw' } });
    fireEvent.click(screen.getByTestId('live-rec-code-create'));

    await waitFor(() => expect(screen.getByTestId('live-rec-code-value')).toBeTruthy());
    expect(screen.getByTestId('live-rec-code-value').textContent).toBe(CODE);
    expect(state().createRecoveryCode).toHaveBeenCalledWith('app-pw');
  });

  it('never splits a group of the code across two lines: it may wrap only between groups', async () => {
    seed();
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-code-open'));
    fireEvent.change(screen.getByTestId('live-rec-code-pw'), { target: { value: 'app-pw' } });
    fireEvent.click(screen.getByTestId('live-rec-code-create'));

    await waitFor(() => expect(screen.getByTestId('live-rec-code-value')).toBeTruthy());
    const code = screen.getByTestId('live-rec-code-value');
    // break-all cuts anywhere. Without it a line ends at a hyphen, and `anywhere` cuts
    // inside a group only where one group alone is wider than the card.
    expect(code.style.wordBreak).toBe('');
    expect(code.style.overflowWrap).toBe('anywhere');
    expect(code.textContent).toBe(CODE);
  });

  it('says the code is a second key to the wallet, on the screen that hands it over', async () => {
    seed();
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-code-open'));
    fireEvent.change(screen.getByTestId('live-rec-code-pw'), { target: { value: 'app-pw' } });
    fireEvent.click(screen.getByTestId('live-rec-code-create'));

    await waitFor(() => expect(screen.getByTestId('live-rec-code-shown')).toBeTruthy());
    const shown = screen.getByTestId('live-rec-code-shown').textContent ?? '';
    expect(shown).toMatch(/without your password/i);
    expect(shown).toMatch(/not be shown again/i);
    // Copying it must go through the SECRET path (auto-clearing clipboard), the
    // same one the seed-phrase reveal uses: this code opens the wallet alone.
    expect(screen.getByTestId('live-rec-code-copy')).toBeTruthy();
    expect(shown).toMatch(/clipboard clears itself/i);
  });

  it('copies the code from a tap on the words, not only on the icon beside them', async () => {
    seed();
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-code-open'));
    fireEvent.change(screen.getByTestId('live-rec-code-pw'), { target: { value: 'app-pw' } });
    fireEvent.click(screen.getByTestId('live-rec-code-create'));

    fireEvent.click(await screen.findByText('Copy it (the clipboard clears itself)'));
    expect(copyText).toHaveBeenCalledWith(CODE, expect.any(Number), { secret: true });
  });

  it('will not let the user leave until they say they wrote it down', async () => {
    seed();
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-code-open'));
    fireEvent.change(screen.getByTestId('live-rec-code-pw'), { target: { value: 'app-pw' } });
    fireEvent.click(screen.getByTestId('live-rec-code-create'));

    await waitFor(() => expect(screen.getByTestId('live-rec-code-done')).toBeTruthy());
    const done = screen.getByTestId('live-rec-code-done') as HTMLButtonElement;
    expect(done.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('live-rec-code-saved'));
    expect((screen.getByTestId('live-rec-code-done') as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the failure and never a code', async () => {
    seed({
      createRecoveryCode: vi.fn(async () => ({ ok: false as const, error: 'Incorrect app password.' })),
    });
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-code-open'));
    fireEvent.change(screen.getByTestId('live-rec-code-pw'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByTestId('live-rec-code-create'));

    await waitFor(() => expect(screen.getByText('Incorrect app password.')).toBeTruthy());
    expect(screen.queryByTestId('live-rec-code-value')).toBeNull();
  });

  it('warns that a replacement kills the old code, and offers removal', () => {
    seed({ recoveryCodeSet: true });
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-code-open'));
    expect(screen.getByTestId('live-rec-code-form').textContent).toMatch(
      /stops the old one from working/i,
    );
    expect(screen.getByTestId('live-rec-code-remove')).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// The backup file
// ---------------------------------------------------------------------------

describe('recovery settings: saving a backup', () => {
  it('refuses a short password and a mismatch before calling anything', async () => {
    seed();
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-backup-open'));
    fireEvent.change(screen.getByTestId('live-rec-backup-pw'), { target: { value: 'short' } });
    fireEvent.change(screen.getByTestId('live-rec-backup-pw2'), { target: { value: 'short' } });
    fireEvent.click(screen.getByTestId('live-rec-backup-save'));
    await waitFor(() => expect(screen.getByText(/at least 8 characters/i)).toBeTruthy());
    expect(state().exportBackup).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('live-rec-backup-pw'), { target: { value: 'long enough' } });
    fireEvent.change(screen.getByTestId('live-rec-backup-pw2'), { target: { value: 'different!!' } });
    fireEvent.click(screen.getByTestId('live-rec-backup-save'));
    await waitFor(() => expect(screen.getByText(/do not match/i)).toBeTruthy());
    expect(state().exportBackup).not.toHaveBeenCalled();
  });

  it('says the file password is NOT the app password, and that nobody can open it without it', async () => {
    seed();
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-backup-open'));
    expect(screen.getByTestId('live-rec-backup-form').textContent).toMatch(
      /not your app password/i,
    );

    fireEvent.change(screen.getByTestId('live-rec-backup-pw'), { target: { value: 'a good file password' } });
    fireEvent.change(screen.getByTestId('live-rec-backup-pw2'), { target: { value: 'a good file password' } });
    fireEvent.click(screen.getByTestId('live-rec-backup-save'));

    await waitFor(() => expect(screen.getByTestId('live-rec-backup-saved')).toBeTruthy());
    const saved = screen.getByTestId('live-rec-backup-saved').textContent ?? '';
    expect(saved).toMatch(/satori-go-backup-2026-08-26\.json/);
    expect(saved).toMatch(/including us/i);
  });

  it("says when the old version's shared wallets may not be in the file, and only then", async () => {
    vi.spyOn(saveFile, 'saveTextFile').mockResolvedValue({ name: 'backup.json' });
    const save = async (oldVersionMissed: boolean) => {
      seed({
        exportBackup: vi.fn(async () => ({ ok: true as const, text: '{}', fileName: 'backup.json', oldVersionMissed })),
      });
      render(<RecoverySettings />);
      fireEvent.click(screen.getByTestId('live-rec-backup-open'));
      fireEvent.change(screen.getByTestId('live-rec-backup-pw'), { target: { value: 'a good file password' } });
      fireEvent.change(screen.getByTestId('live-rec-backup-pw2'), { target: { value: 'a good file password' } });
      fireEvent.click(screen.getByTestId('live-rec-backup-save'));
      await waitFor(() => expect(screen.getByTestId('live-rec-backup-saved')).toBeTruthy());
      return screen.queryByTestId('live-rec-backup-old-missed')?.textContent ?? null;
    };
    expect(await save(true)).toBe(
      "The old version's shared wallets and payment channels may not all be in this file: the phone could not bring over all it kept.",
    );
    cleanup();
    expect(await save(false)).toBeNull();
  });

  it.each([
    ['in the extension', false, 'Saved as backup.json. Keep it somewhere other than this computer,'],
    ['on the iPhone, whose sheet lets the name be changed', true, 'Saved as backup.json, or the name you gave it. Keep it somewhere other than this phone,'],
  ])('names the file %s', async (_, native, sentence) => {
    vi.spyOn(saveFile, 'saveTextFile').mockResolvedValue({ name: 'backup.json' });
    seed();
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-backup-open'));
    fireEvent.change(screen.getByTestId('live-rec-backup-pw'), { target: { value: 'a good file password' } });
    fireEvent.change(screen.getByTestId('live-rec-backup-pw2'), { target: { value: 'a good file password' } });
    vi.stubGlobal('__NATIVE__', native);
    try {
      fireEvent.click(screen.getByTestId('live-rec-backup-save'));
      await waitFor(() => expect(screen.getByTestId('live-rec-backup-saved')).toBeTruthy());
      expect(screen.getByTestId('live-rec-backup-saved').textContent).toContain(sentence);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // The apps' two other answers (saveFile.ts): the sheet or the dialog closed, and a write that failed.
  it.each([
    ['closed without saving', () => Promise.resolve(false as const)],
    ['not written', () => Promise.reject(new Error('disk full'))],
  ])('never says saved for a file %s', async (_, answer) => {
    const save = vi.spyOn(saveFile, 'saveTextFile').mockImplementation(answer);
    seed();
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-backup-open'));
    fireEvent.change(screen.getByTestId('live-rec-backup-pw'), { target: { value: 'a good file password' } });
    fireEvent.change(screen.getByTestId('live-rec-backup-pw2'), { target: { value: 'a good file password' } });
    fireEvent.click(screen.getByTestId('live-rec-backup-save'));

    await waitFor(() => expect(screen.getByText(/backup file was not saved/i)).toBeTruthy());
    expect(save).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('live-rec-backup-saved')).toBeNull();
    expectFormsLine(/backup file was not saved/i);
  });

  it("says why the file could not be made as the form's line, over two emptied fields", async () => {
    seed({ exportBackup: vi.fn(async () => ({ ok: false as const, error: 'The wallets could not be read.' })) });
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-backup-open'));
    fireEvent.change(screen.getByTestId('live-rec-backup-pw'), { target: { value: 'a good file password' } });
    fireEvent.change(screen.getByTestId('live-rec-backup-pw2'), { target: { value: 'a good file password' } });
    fireEvent.click(screen.getByTestId('live-rec-backup-save'));

    await waitFor(() => expect(screen.getByText('The wallets could not be read.')).toBeTruthy());
    expectFormsLine(/could not be read/);
  });

  it("takes the last attempt's line away at the next press", async () => {
    vi.spyOn(saveFile, 'saveTextFile').mockResolvedValue(false);
    seed();
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-backup-open'));
    const press = (password: string) => {
      fireEvent.change(screen.getByTestId('live-rec-backup-pw'), { target: { value: password } });
      fireEvent.change(screen.getByTestId('live-rec-backup-pw2'), { target: { value: password } });
      fireEvent.click(screen.getByTestId('live-rec-backup-save'));
    };
    press('a good file password');
    await waitFor(() => expect(screen.getByText(/backup file was not saved/i)).toBeTruthy());

    press('short');
    await waitFor(() => expect(screen.getByText(/at least 8 characters/i)).toBeTruthy());
    expect(screen.queryByText(/backup file was not saved/i)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Restoring
// ---------------------------------------------------------------------------

describe('recovery settings: restoring', () => {
  async function openPreview(p: BackupPreview, over: Parameters<typeof seed>[0] = {}) {
    seed({ readBackupFile: vi.fn(async () => ({ ok: true as const, preview: p })), ...over });
    // With no app password this build's Settings offers no restore, the phone app's does: the panel alone.
    if (over.appPasswordSet === false) render(<RestorePanel onDone={() => {}} />);
    else {
      render(<RecoverySettings />);
      fireEvent.click(screen.getByTestId('live-rec-restore-open'));
    }
    const input = screen.getByTestId('live-rec-restore-file') as HTMLInputElement;
    const file = new File(['{}'], 'backup.json', { type: 'application/json' });
    // jsdom's File has no .text() in every version; give it one.
    Object.defineProperty(file, 'text', { value: async () => '{}' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByTestId('live-rec-restore-pw')).toBeTruthy());
    fireEvent.change(screen.getByTestId('live-rec-restore-pw'), { target: { value: 'file-pw' } });
    fireEvent.click(screen.getByTestId('live-rec-restore-read'));
    await waitFor(() => expect(screen.getByTestId('live-rec-restore-preview')).toBeTruthy());
  }

  it('says when the file was saved, before what it holds, and nothing where the file does not say', async () => {
    const createdAt = '2026-08-26T10:00:00.000Z';
    await openPreview(preview({ createdAt }));
    const said = new Date(createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    const shown = screen.getByTestId('live-rec-restore-preview').textContent ?? '';
    expect(shown).toContain(`This file was saved on ${said}.`);
    expect(shown.indexOf(said)).toBeLessThan(shown.indexOf('This backup holds'));
    // The date is outside what the file password seals, so a file can lack it or hold anything there.
    for (const bad of ['', 'not a date', undefined, null]) {
      cleanup();
      await openPreview(preview({ createdAt: bad as unknown as string }));
      expect(screen.queryByTestId('live-rec-restore-saved')).toBeNull();
    }
  });

  it('NAMES the wallets a replace would destroy, before the button that does it', async () => {
    await openPreview(
      preview({
        deviceEmpty: false,
        losing: [entry('w-9', { name: 'Only here' }), entry('w-8', { name: 'Also only here' })],
      }),
    );
    const warning = screen.getByTestId('live-rec-restore-losing').textContent ?? '';
    expect(warning).toMatch(/Only here/);
    expect(warning).toMatch(/Also only here/);
    expect(screen.getByTestId('live-rec-restore-replace').textContent).toMatch(/Replace everything/);
  });

  it('calls the restore a Restore when there is nothing here to lose', async () => {
    await openPreview(preview({ deviceEmpty: true, losing: [] }));
    expect(screen.queryByTestId('live-rec-restore-losing')).toBeNull();
    expect(screen.getByTestId('live-rec-restore-replace').textContent).toMatch(/^Restore$/);
  });

  it('offers merge only when the service says the two sides share a record', async () => {
    const two = [entry('w-2', { name: 'Two' }), entry('w-3', { name: 'Three' })];
    // A different app password: the file has one, and it is not this phone's.
    await openPreview(preview({ canMerge: false, gaining: two, deviceEmpty: false, hasAppPassword: true }));
    expect(screen.queryByTestId('live-rec-restore-merge')).toBeNull();
    // And explains the refusal rather than leaving one button unexplained.
    expect(screen.getByTestId('live-rec-restore-preview').textContent).toMatch(
      /different app password/i,
    );
    cleanup();

    await openPreview(preview({ canMerge: true, wallets: two, gaining: two, deviceEmpty: false }));
    expect(screen.getByTestId('live-rec-restore-merge').textContent).toMatch(/Add 2 missing/);
  });

  it('offers no merge where there is no wallet yet: adding there would land nowhere', async () => {
    // Two files with no app password count as sharing a record, so the service allows the merge.
    await openPreview(preview({ canMerge: true, deviceEmpty: true, losing: [] }));
    expect(screen.queryByTestId('live-rec-restore-merge')).toBeNull();
    expect(screen.getByTestId('live-rec-restore-replace').textContent).toMatch(/^Restore$/);
  });

  it('offers no Add where the file holds no wallet the phone lacks', async () => {
    await openPreview(preview({ canMerge: true, gaining: [], deviceEmpty: false }));
    expect(screen.queryByTestId('live-rec-restore-merge')).toBeNull();
    expect(screen.getByTestId('live-rec-restore-replace').textContent).toBe('Replace everything');
  });

  it('offers Add with no wallet missing where the file brings more addresses or records', async () => {
    await openPreview(preview({ canMerge: true, gaining: [], alreadyHere: ['w-1'], deviceEmpty: false, bringsMore: true }));
    expect(screen.getByTestId('live-rec-restore-merge').textContent).toBe('Add what is missing');
    fireEvent.click(screen.getByTestId('live-rec-restore-merge'));
    await waitFor(() => expect(state().applyRestore).toHaveBeenCalledWith('merge'));
    cleanup();
    // Not where adding is refused, nor where there is no wallet to add to.
    for (const no of [{ canMerge: false, deviceEmpty: false }, { canMerge: true, deviceEmpty: true }]) {
      await openPreview(preview({ ...no, gaining: [], bringsMore: true }));
      expect(screen.queryByTestId('live-rec-restore-merge')).toBeNull();
      cleanup();
    }
  });

  it('applies the mode that was clicked', async () => {
    await openPreview(preview({ canMerge: true, deviceEmpty: false }));
    fireEvent.click(screen.getByTestId('live-rec-restore-merge'));
    await waitFor(() => expect(state().applyRestore).toHaveBeenCalledWith('merge'));
  });

  // A WALLET IS COUNTED AS THE PERSON COUNTS IT, as on the app password screen (walletsBySecret.ts):
  // the move from Magic gives each phrase and key a second entry, on Ravencoin.
  // A phrase of BIP39's own test vectors, and a key made up for tests: each one's address on Evrmore
  // and on Ravencoin.
  const PHRASE = ['EWEUJKE86ckaDtogr2HMirk9hDdjGvWeqP', 'RNMktFGuGVGEJba2WMGxpF6PgqbCT7Ajp6'];
  const OTHER = ['EMc6LdHEHRtTLRZgPQEJoEtUonJbX2D9Ew', 'RDjNvZL1TJQ7R8L23jDutdEioQG4eTC38V'];
  const key = Uint8Array.from({ length: 32 }, (_, i) => 0x51 + 3 * i);
  const KEY = [EVRMORE_MAINNET, RAVENCOIN_MAINNET].map((chain) => privateKeyToDerived(key, chain, true).address);
  const withCopy = (id: string, name: string, [evrmore, ravencoin]: string[], over: Partial<WalletSummary> = {}) => [
    entry(id, { name, address: evrmore, ...over }),
    entry(`${id}-rvn`, { name: `${name} (Ravencoin)`, network: 'ravencoin-mainnet', address: ravencoin, ...over }),
  ];
  const rows = () => screen.getAllByTestId('live-rec-restore-wallet').map((r) => [...r.childNodes].map((n) => n.textContent));
  const said = () => screen.getByTestId('live-rec-restore-preview').textContent ?? '';

  it('a phrase and a single key, each with its Ravencoin entry, are two wallets, a row each with both networks', async () => {
    await openPreview(preview({ wallets: [...withCopy('w-1', 'Wallet 1', PHRASE), ...withCopy('w-3', 'Key', KEY, { kind: 'pk' })] }));
    expect(said()).toContain('This backup holds 2 wallets:');
    expect(rows()).toEqual([
      ['Wallet 1', 'Evrmore, Ravencoin'],
      ['Key', 'Evrmore, Ravencoin'],
    ]);
  });

  it('keeps every name the person gave: an entry renamed since, and a second account of the same phrase', async () => {
    const [evrmore, ravencoin] = withCopy('w-1', 'Wallet 1', PHRASE);
    await openPreview(preview({ wallets: [evrmore, { ...ravencoin, name: 'Spending' }] }));
    expect(said()).toContain('This backup holds 1 wallet:');
    expect(rows()).toEqual([['Wallet 1, Spending', 'Evrmore, Ravencoin']]);
    cleanup();

    const account = (id: string, name: string, address: string) =>
      entry(id, { name, address, network: 'evm', family: 'evm', seedGroup: '0x3e27BD2d6aA596E118b2fBb12A381513Ac044841' });
    await openPreview(
      preview({
        wallets: [
          account('w-1', 'Savings', '0x3e27BD2d6aA596E118b2fBb12A381513Ac044841'),
          account('w-2', 'Account 2', '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'),
        ],
      }),
    );
    expect(rows()).toEqual([['Savings, Account 2', 'EVM']]);
  });

  // A second account kept on several chains is an entry on each, all of one name, each at an address of
  // its own: here account 2 of the words of BIP39's first test vector.
  const SECOND = {
    mainnet: 'EQhtkokCfZWVHdPCdZ3Wor3m6BWjitLMvd',
    'bitcoin-mainnet': 'bc1qku0qh0mc00y8tk0n65x2tqw4trlspak0fnjmfz',
    'litecoin-mainnet': 'ltc1q6he42udnkdx2m5dctfyjs2z9xl76xcdshd5htt',
    'dogecoin-mainnet': 'DEiUcV7xvCRdpQmsW3i8T9EVsb7zeiUQRt',
  };
  const second = (network: keyof typeof SECOND, over: Partial<WalletSummary> = {}) =>
    entry(`acc-${network}`, { name: 'Account 2', network, address: SECOND[network], account: 1, seedId: 'one', ...over });
  const vector = (network: string, name = 'Vector') => entry(`v-${network}`, { name, network, seedId: 'one' });
  const losingLine = () => screen.getByTestId('live-rec-restore-losing').textContent ?? '';

  it('says each name of a wallet once, with no address, where a second account is kept on several chains', async () => {
    const wallet = [
      vector('mainnet'),
      vector('bitcoin-mainnet', 'Vector (Bitcoin)'),
      second('mainnet'),
      second('bitcoin-mainnet'),
      second('litecoin-mainnet', { name: 'Spending' }),
      second('dogecoin-mainnet'),
    ];
    await openPreview(preview({ wallets: wallet, deviceEmpty: false }));
    // Two accounts are counted on the preview's line; what a Replace removes is still named.
    expect(rows()).toEqual([['Vector, 2 accounts', 'Evrmore, Bitcoin, Litecoin, Dogecoin']]);
    cleanup();

    await openPreview(preview({ losing: wallet, deviceEmpty: false }));
    expect(losingLine()).toContain('this device: Vector, 2 accounts. ');
  });

  it('tells two wallets of one name apart by the first entry of it, also where one keeps that name on several chains', async () => {
    const several = [second('bitcoin-mainnet'), second('litecoin-mainnet')];
    const other = [second('mainnet', { seedId: 'two' })];
    await openPreview(preview({ wallets: [...several, ...other], deviceEmpty: false }));
    expect(rows()).toEqual([
      ['Account 2 (bc1qku…\u2060jmfz)', 'Bitcoin, Litecoin'],
      ['Account 2 (EQhtko…\u2060LMvd)', 'Evrmore'],
    ]);
    cleanup();

    await openPreview(preview({ losing: [...several, ...other], deviceEmpty: false }));
    expect(losingLine()).toContain('this device: Account 2 (bc1qku…\u2060jmfz); Account 2 (EQhtko…\u2060LMvd). ');
    cleanup();

    // The same where one of the two is in the file and the other goes.
    await openPreview(preview({ wallets: several, losing: other, deviceEmpty: false }));
    expect(rows()).toEqual([['Account 2 (bc1qku…\u2060jmfz)', 'Bitcoin, Litecoin']]);
    expect(losingLine()).toContain('this device: Account 2 (EQhtko…\u2060LMvd). ');
  });

  it('gives each of two wallets of one name its address where their accounts are counted', async () => {
    const counted = (seedId: string, network: 'mainnet' | 'bitcoin-mainnet') => [
      entry(`${seedId}-0`, { name: 'Vector', seedId, network, address: SECOND[network] }),
      entry(`${seedId}-1`, { name: 'Account 2', seedId, network, account: 1 }),
    ];
    await openPreview(preview({ wallets: counted('one', 'mainnet'), losing: counted('two', 'bitcoin-mainnet'), deviceEmpty: false }));
    expect(rows()).toEqual([['Vector (EQhtko…\u2060LMvd), 2 accounts', 'Evrmore']]);
    expect(losingLine()).toContain('this device: Vector (bc1qku…\u2060jmfz), 2 accounts. ');
  });

  it('says a wallet a Replace removes as it says one of the file, so 21 accounts go as one wallet', async () => {
    const accounts = Array.from({ length: 21 }, (_, i) =>
      entry(`a-${i}`, { name: i ? `Account ${i + 1}` : 'Wallet 1', network: 'evm', family: 'evm', seedId: 'one', hdIndex: i }),
    );
    await openPreview(preview({ deviceEmpty: false, losing: [...accounts, entry('k-1', { name: 'Key wallet', kind: 'pk' })] }));
    expect(losingLine()).toContain('Replacing removes these wallets from this device: Wallet 1, 21 accounts; Key wallet. ');
  });

  // Before the first unlock an older version's entry has no mark to say whose it is.
  it('keeps each entry it cannot tie to a wallet on a row of its own, told apart by its address', async () => {
    const unmarked = { seedId: undefined };
    await openPreview(
      preview({
        wallets: [vector('mainnet'), second('bitcoin-mainnet', unmarked), second('litecoin-mainnet', unmarked)],
        deviceEmpty: false,
      }),
    );
    expect(rows()).toEqual([
      ['Vector', 'Evrmore'],
      ['Account 2 (bc1qku…\u2060jmfz)', 'Bitcoin'],
      ['Account 2 (ltc1q6…\u20605htt)', 'Litecoin'],
    ]);
  });

  // WHICH PASSWORD EACH WALLET WILL ASK, said before the button, from what the file itself holds.
  const opens = () => screen.queryAllByTestId('live-rec-restore-opens').map((e) => e.textContent);
  const ownWords = () => screen.queryByTestId('live-rec-restore-own-pw')?.textContent;
  const keyWords = () => screen.getByTestId('live-rec-restore-key').querySelector('p')!.textContent;
  const OWN = 'A wallet with its own password keeps it. It is the password the wallet had when you saved this backup, not the file password.';
  const own = { passwordless: false };
  const underApp = { passwordless: false, appProtected: true };

  it('says which password each wallet of the file will ask, and that its own is not the file password', async () => {
    await openPreview(preview({ wallets: [entry('w-1', own), entry('w-2', own), entry('w-3')] }), { appPasswordSet: false });
    expect(opens()).toEqual(['Opens with its own password', 'Opens with its own password', 'Opens with no password']);
    expect(ownWords()).toBe(OWN);
    const said = screen.getByTestId('live-rec-restore-preview').textContent ?? '';
    expect(said.indexOf(OWN)).toBeLessThan(said.lastIndexOf('Restore'));
  });

  it('says nothing of an own password where no wallet of the file has one', async () => {
    await openPreview(preview({ wallets: [entry('w-1'), entry('w-2', underApp)], hasAppPassword: true }), { appPasswordSet: false });
    expect(opens()).toEqual(['Opens with no password', 'Opens with the app password']);
    expect(ownWords()).toBeUndefined();
  });

  it('says these wallets open with the app password only where all of them do', async () => {
    await openPreview(preview({ wallets: [entry('w-1', underApp), entry('w-2', underApp)], hasAppPassword: true }), { appPasswordSet: false });
    expect(keyWords()).toBe('These wallets open with the app password you had when you saved this backup. It is not the file password.');
    cleanup();

    await openPreview(preview({ wallets: [entry('w-1', underApp), entry('w-2', own)], hasAppPassword: true }), { appPasswordSet: false });
    expect(keyWords()).toBe('Type the app password you had when you saved this backup. It is not the file password.');
    expect(opens()).toEqual(['Opens with the app password', 'Opens with its own password']);
    expect(ownWords()).toBe(OWN);
  });

  it('says so where one wallet is kept partly under the app password and partly under its own', async () => {
    const wallets = [entry('w-1', { ...underApp, seedId: 'one' }), entry('w-1-rvn', { ...own, seedId: 'one', network: 'ravencoin-mainnet' })];
    await openPreview(preview({ wallets, hasAppPassword: true }), { appPasswordSet: false });
    expect(opens()).toEqual(['Part opens with the app password, part with its own password']);
    expect(ownWords()).toBe(OWN);
  });

  it('counts the accounts of a wallet on its line rather than naming each, so two wallets read as two', async () => {
    const accounts = Array.from({ length: 21 }, (_, i) =>
      entry(`a-${i}`, { name: i ? `Account ${i + 1}` : 'Wallet 1', network: 'evm', family: 'evm', seedId: 'one', hdIndex: i }),
    );
    await openPreview(preview({ wallets: [...accounts, entry('k-1', { name: 'Key wallet', kind: 'pk' })] }), { appPasswordSet: false });
    const lines = screen.getAllByTestId('live-rec-restore-wallet').map((r) => [...r.childNodes].map((n) => n.textContent));
    expect(lines).toEqual([
      ['Wallet 1, 21 accounts', 'EVM'],
      ['Key wallet', 'Evrmore'],
    ]);
  });

  // WHAT "REPLACE EVERYTHING" REPLACES, said before it, where there are wallets here.
  const replaces = () => screen.queryByTestId('live-rec-restore-replaces')?.textContent;
  const REPLACES =
    "Replace everything puts the file's wallets and their passwords in place of the ones on this device. Shared wallets and payment channels of wallets that stay are kept, and any in the file are added. Contacts and settings stay as they are.";

  it('says before "Replace everything" what is replaced and what stays, and that nothing is lost where the file has every wallet here', async () => {
    await openPreview(preview({ deviceEmpty: false }));
    expect(replaces()).toBe(`${REPLACES} Every wallet on this device is in the file, so none is lost.`);
    const said = screen.getByTestId('live-rec-restore-preview').textContent ?? '';
    expect(said.indexOf(REPLACES)).toBeLessThan(said.lastIndexOf('Replace everything'));
    cleanup();

    await openPreview(preview({ deviceEmpty: false, losing: [entry('w-9', { name: 'Only here' })] }));
    expect(replaces()).toBe(REPLACES);
    cleanup();

    await openPreview(preview(), { appPasswordSet: false });
    expect(replaces()).toBeUndefined();
  });

  it('counts what it would add by wallet too', async () => {
    const both = withCopy('w-1', 'Wallet 1', PHRASE);
    await openPreview(preview({ canMerge: true, deviceEmpty: false, wallets: both, gaining: both }));
    expect(screen.getByTestId('live-rec-restore-merge').textContent).toBe('Add 1 missing');
  });

  it('counts as missing no wallet whose key is here, and still offers the chain of it that is not', async () => {
    const [one, two] = [withCopy('w-1', 'Wallet 1', PHRASE), withCopy('w-3', 'Wallet 2', OTHER)];
    const known = one.map((w) => w.id);
    await openPreview(preview({ canMerge: true, deviceEmpty: false, wallets: [...one, ...two], gaining: [one[1], ...two], alreadyHere: known }));
    expect(screen.getByTestId('live-rec-restore-merge').textContent).toBe('Add 1 missing');
    cleanup();

    await openPreview(preview({ canMerge: true, deviceEmpty: false, wallets: one, gaining: [one[1]], alreadyHere: known }));
    expect(screen.getByTestId('live-rec-restore-merge').textContent).toBe('Add what is missing');
  });

  it('says where the form was, once a restore is done, how many wallets from the file are on this device', async () => {
    // Two wallets in three entries: counted as the preview above the button counts them.
    const wallets = [...withCopy('w-1', 'Wallet 1', PHRASE), entry('w-3', { name: 'Key', kind: 'pk', address: KEY[0] })];
    const done = () => screen.queryByTestId('live-rec-restored');
    for (const button of ['live-rec-restore-replace', 'live-rec-restore-merge']) {
      await openPreview(preview({ wallets, gaining: wallets, canMerge: true, deviceEmpty: false }));
      fireEvent.click(screen.getByTestId(button));
      await waitFor(() => expect(done()?.textContent).toBe('Restored: 2 wallets from the file are now on this device.'));
      cleanup();
    }
    // Nothing is said of a restore left.
    await openPreview(preview({ deviceEmpty: false }));
    fireEvent.click(screen.getByTestId('live-rec-restore-cancel'));
    expect(done()).toBeNull();
    cleanup();
    // One wallet is said as one, and the line goes when a form is opened again.
    await openPreview(preview({ deviceEmpty: false }));
    fireEvent.click(screen.getByTestId('live-rec-restore-replace'));
    await waitFor(() => expect(done()?.textContent).toBe('Restored: 1 wallet from the file is now on this device.'));
    fireEvent.click(screen.getByTestId('live-rec-backup-open'));
    expect(done()).toBeNull();
  });

  it('names what a replace removes by wallet, and an entry that goes alone by its own name', async () => {
    const warning = () => screen.getByTestId('live-rec-restore-losing').textContent ?? '';
    await openPreview(preview({ deviceEmpty: false, losing: withCopy('w-3', 'Wallet 2', OTHER) }));
    expect(warning()).toContain('Replacing removes this wallet from this device: Wallet 2. ');
    expect(warning()).toContain('if you cannot re-import it ');
    cleanup();

    await openPreview(preview({ deviceEmpty: false, losing: [...withCopy('w-1', 'Wallet 1', PHRASE), ...withCopy('w-3', 'Wallet 2', OTHER)] }));
    expect(warning()).toContain('Replacing removes these wallets from this device: Wallet 1; Wallet 2. ');
    cleanup();

    // Only the Ravencoin entry goes: Wallet 1 itself stays, so it is not the one named.
    await openPreview(preview({ deviceEmpty: false, losing: [withCopy('w-1', 'Wallet 1', PHRASE)[1]] }));
    expect(warning()).toContain('this device: Wallet 1 (Ravencoin). ');
  });

  // A single imported key never had a recovery phrase: named one, the warning sends the person looking for it.
  it('names what brings the wallets a replace removes back: a phrase, a private key, or either', async () => {
    const phrase = withCopy('w-1', 'Wallet 1', PHRASE);
    const single = withCopy('w-3', 'Key', KEY, { kind: 'pk' });
    for (const [losing, words] of [
      [phrase, 'if you cannot re-import it from its recovery phrase.'],
      [single, 'if you cannot re-import it from its private key.'],
      [[...phrase, ...single], 'if you cannot re-import them from their recovery phrases or private keys.'],
      [[...single, entry('w-5', { name: 'Another key', kind: 'pk' })], 'if you cannot re-import them from their private keys.'],
    ] as const) {
      await openPreview(preview({ deviceEmpty: false, losing: [...losing] }));
      expect(screen.getByTestId('live-rec-restore-losing').textContent).toContain(`Save a backup first ${words}`);
      cleanup();
    }
  });

  // WHERE THERE IS NO WALLET (the first screen). Nothing can be lost and there
  // is no lock screen to fall back to, so what the file's wallets open with is
  // asked here, before the restore, and the restore ends in the open wallet.

  it('restores a backup that has no app password at once', async () => {
    await openPreview(preview({ deviceEmpty: true, hasAppPassword: false }));
    expect(screen.queryByTestId('live-rec-restore-app-pw')).toBeNull();
    fireEvent.click(screen.getByTestId('live-rec-restore-replace'));
    await waitFor(() => expect(state().applyRestore).toHaveBeenCalledWith('replace'));
  });

  it('asks for the app password of the backup before it restores, and says it is not the file password', async () => {
    await openPreview(preview({ deviceEmpty: true, hasAppPassword: true }));
    expect(screen.getByTestId('live-rec-restore-key').textContent).toMatch(/app password you had when you saved this backup/i);
    expect(screen.getByTestId('live-rec-restore-key').textContent).toMatch(/not the file password/i);
    const restore = screen.getByTestId('live-rec-restore-replace') as HTMLButtonElement;
    expect(restore.textContent).toMatch(/^Restore$/);
    expect(restore.disabled).toBe(true);
    expect(state().applyRestore).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('live-rec-restore-app-pw'), { target: { value: 'the-app-password' } });
    fireEvent.click(restore);

    await waitFor(() =>
      expect(state().applyRestore).toHaveBeenCalledWith('replace', { password: 'the-app-password' }),
    );
  });

  it('says a wrong app password restored nothing, and asks again with the field empty', async () => {
    await openPreview(preview({ deviceEmpty: true, hasAppPassword: true }), {
      applyRestore: vi.fn(async () => ({ ok: false, error: 'Wrong app password. Nothing was restored.' })),
    });
    fireEvent.change(screen.getByTestId('live-rec-restore-app-pw'), { target: { value: 'not-it' } });
    fireEvent.click(screen.getByTestId('live-rec-restore-replace'));

    await waitFor(() => expect(screen.getByText('Wrong app password. Nothing was restored.')).toBeTruthy());
    expect((screen.getByTestId('live-rec-restore-app-pw') as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('live-rec-restore-preview')).toBeTruthy();
  });

  it('says so when the backup has no recovery code, and offers none', async () => {
    await openPreview(preview({ deviceEmpty: true, hasAppPassword: true, hasRecoveryCode: false }));
    expect(screen.queryByTestId('live-rec-restore-use-code')).toBeNull();
    expect(screen.getByTestId('live-rec-restore-key').textContent).toMatch(/no recovery code/i);
    expect(screen.getByTestId('live-rec-restore-key').textContent).toMatch(/recovery phrase/i);
  });

  it('keeps the code typed for a restore out of what the keyboard learns', async () => {
    await openPreview(preview({ deviceEmpty: true, hasAppPassword: true, hasRecoveryCode: true }));
    fireEvent.click(screen.getByTestId('live-rec-restore-use-code'));
    expectUnlearned(screen.getByTestId('live-rec-restore-code'));
  });

  it('takes the recovery code with a NEW password, and refuses a short or mistyped one before restoring', async () => {
    await openPreview(preview({ deviceEmpty: true, hasAppPassword: true, hasRecoveryCode: true }));
    fireEvent.click(screen.getByTestId('live-rec-restore-use-code'));
    expect(screen.queryByTestId('live-rec-restore-app-pw')).toBeNull();
    const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
    type('live-rec-restore-code', CODE);

    type('live-rec-restore-new-pw', 'short');
    type('live-rec-restore-new-pw2', 'short');
    fireEvent.click(screen.getByTestId('live-rec-restore-replace'));
    expect(screen.getByText(/at least 8 characters/i)).toBeTruthy();

    type('live-rec-restore-new-pw', 'a-new-password');
    type('live-rec-restore-new-pw2', 'a-new-passwerd');
    fireEvent.click(screen.getByTestId('live-rec-restore-replace'));
    expect(screen.getByText('The two passwords do not match.')).toBeTruthy();
    expect(state().applyRestore).not.toHaveBeenCalled();

    type('live-rec-restore-new-pw2', 'a-new-password');
    fireEvent.click(screen.getByTestId('live-rec-restore-replace'));
    await waitFor(() =>
      expect(state().applyRestore).toHaveBeenCalledWith('replace', { code: CODE, newPassword: 'a-new-password' }),
    );
  });

  it('says what the file does not carry where the file is all there will be, and only there', async () => {
    await openPreview(preview({ deviceEmpty: true }));
    const note = screen.getByTestId('live-rec-restore-not-carried').textContent ?? '';
    expect(note).toMatch(/contacts/i);
    expect(note).toMatch(/settings/i);
    // What it does hold beside the wallets is said, and not said to be missing.
    expect(note).toContain('The file holds your wallets, with their shared wallets and payment channels.');
    expect(note).not.toMatch(/wallets only/i);
    cleanup();

    // None of either in it: neither is named, as if the person should have one.
    await openPreview(preview({ deviceEmpty: true, records: 'none' }));
    expect(screen.getByTestId('live-rec-restore-not-carried').textContent).toBe(
      'The file holds your wallets only. Contacts, settings and anything else you added by hand, like a token, are not in it.',
    );
    cleanup();

    // A file that holds no lists of them, from an earlier version or saved today by
    // the extension: said, where a person would else see every wallet back and not
    // know a channel or a shared wallet is gone. It does not say the file is old.
    await openPreview(preview({ deviceEmpty: true, records: 'before' }));
    expect(screen.getByTestId('live-rec-restore-not-carried').textContent).toBe(
      'The file holds your wallets only. Shared wallets and payment channels are not in it. Nor are contacts, settings or anything else you added by hand, like a token.',
    );
    cleanup();

    await openPreview(preview({ deviceEmpty: false }));
    expect(screen.queryByTestId('live-rec-restore-not-carried')).toBeNull();
  });

  it('says what else the file brings before adding it to the wallets here', async () => {
    await openPreview(preview({ deviceEmpty: true }));
    const onNewPhone = screen.getByTestId('live-rec-restore-not-carried').textContent;
    cleanup();
    // Under the same app password, Add brings what a new phone would get.
    await openPreview(preview({ deviceEmpty: false, canMerge: true, hasAppPassword: true }));
    expect(screen.getByTestId('live-rec-restore-merge')).toBeTruthy();
    expect(screen.getByTestId('live-rec-restore-not-carried').textContent).toBe(onNewPhone);
    cleanup();

    // Nothing else in it, or nothing to add: nothing to say.
    for (const over of [{ records: 'none' as const }, { records: 'before' as const }, { gaining: [] }]) {
      await openPreview(preview({ deviceEmpty: false, canMerge: true, ...over }));
      expect(screen.queryByTestId('live-rec-restore-not-carried')).toBeNull();
      cleanup();
    }
  });

  it('says what Add will not bring as their own, where the file has no app password', async () => {
    await openPreview(preview({ deviceEmpty: false, canMerge: true, hasAppPassword: false }));
    const note = screen.getByTestId('live-rec-restore-not-carried').textContent ?? '';
    expect(note).toContain('Add does not put shared wallets on your list: you keep each one yourself.');
    expect(note).toContain('Their names, and payments under way, do not come.');
    cleanup();

    // A new phone takes the whole file.
    await openPreview(preview({ deviceEmpty: true, hasAppPassword: false }));
    expect(screen.getByTestId('live-rec-restore-not-carried').textContent).not.toMatch(/your list/);
  });

  it("says that Add takes none of the old version's own lists, where the file holds them", async () => {
    const said = "Nor do shared wallets of the old version that this app never listed.";
    await openPreview(preview({ deviceEmpty: false, canMerge: true, hasAppPassword: false, oldVersion: true }));
    expect(screen.getByTestId('live-rec-restore-not-carried').textContent).toContain(said);
    cleanup();

    // None in the file, or Add takes all of it: nothing of an old version is said.
    for (const over of [{ hasAppPassword: false }, { hasAppPassword: true, oldVersion: true }]) {
      await openPreview(preview({ deviceEmpty: false, canMerge: true, ...over }));
      expect(screen.getByTestId('live-rec-restore-not-carried').textContent).not.toMatch(/old version/);
      cleanup();
    }
  });

  // A replace writes the file's app password over the one here, or takes it away. So on a phone with
  // wallets too it is proved before the write, and what the app opens with after is said before the button.
  it('asks for the app password of the backup before it replaces wallets that are here, and none before Add', async () => {
    const both = preview({ deviceEmpty: false, canMerge: true, hasAppPassword: true, losing: [entry('w-9', { name: 'Only here' })] });
    await openPreview(both);
    const replace = () => screen.getByTestId('live-rec-restore-replace') as HTMLButtonElement;
    expect(replace().disabled).toBe(true);
    fireEvent.change(screen.getByTestId('live-rec-restore-app-pw'), { target: { value: 'the-app-password' } });
    fireEvent.click(replace());
    await waitFor(() => expect(state().applyRestore).toHaveBeenCalledWith('replace', { password: 'the-app-password' }));
    cleanup();

    // Add is offered only under this phone's own app password: it takes none, typed or not.
    await openPreview(both);
    expect((screen.getByTestId('live-rec-restore-merge') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(screen.getByTestId('live-rec-restore-app-pw'), { target: { value: 'half-typed' } });
    fireEvent.click(screen.getByTestId('live-rec-restore-merge'));
    await waitFor(() => expect(state().applyRestore).toHaveBeenCalledWith('merge'));
  });

  async function textBefore(p: Partial<BackupPreview>, appPasswordSet: boolean, useCode = false) {
    await openPreview(preview({ deviceEmpty: false, ...p }), { appPasswordSet });
    if (useCode) fireEvent.click(screen.getByTestId('live-rec-restore-use-code'));
    const text = screen.getByTestId('live-rec-restore-preview').textContent ?? '';
    cleanup();
    return text;
  }

  it('says, before a replace, that the app will then open with the app password of the backup', async () => {
    const file = { hasAppPassword: true, hasRecoveryCode: true };
    expect(await textBefore(file, true)).toContain('After replacing, the app opens with it, not with the one you use now.');
    // The same app password as here, or none here: there is no other to name.
    for (const [same, here] of [[true, true], [false, false]]) {
      const text = await textBefore({ ...file, canMerge: same }, here);
      expect(text).toContain('After replacing, the app opens with it.');
      expect(text).not.toContain('you use now');
    }
    expect(await textBefore(file, true, true)).toContain('After replacing, the app opens with the new password.');
    // With no wallet here nothing is replaced.
    expect(await textBefore({ ...file, deviceEmpty: true }, false)).not.toContain('replacing');
  });

  it('says, before a replace, that a backup with no app password takes away the one in use', async () => {
    const gone = 'This backup has no app password, so replacing takes yours away: after it, the app opens without one.';
    expect(await textBefore({ hasAppPassword: false }, true)).toContain(gone);
    expect(await textBefore({ hasAppPassword: false }, false)).not.toContain(gone);
    expect(await textBefore({ hasAppPassword: true }, true)).not.toContain(gone);
    // Nor is such a file said to have a different one, where Add is not offered for it.
    expect(await textBefore({ hasAppPassword: false, canMerge: false }, true)).not.toContain('a different app password');
  });

  it('says so when the picker is closed with nothing chosen, and keeps a file that was chosen before', async () => {
    seed();
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-restore-open'));
    const input = screen.getByTestId('live-rec-restore-file');

    fireEvent(input, new Event('cancel', { bubbles: true }));
    expect(screen.getByText('No file was chosen.')).toBeTruthy();

    const file = new File(['{}'], 'backup.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => '{}' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByTestId('live-rec-restore-pw')).toBeTruthy());
    expect(screen.queryByText('No file was chosen.')).toBeNull();
    fireEvent(input, new Event('cancel', { bubbles: true }));
    expect(screen.queryByText('No file was chosen.')).toBeNull();
    expect(screen.getByTestId('live-rec-restore-pick').textContent).toBe('backup.json');
  });

  it('drops the decoded backup when the user backs out', async () => {
    await openPreview(preview());
    fireEvent.click(screen.getByTestId('live-rec-restore-cancel'));
    expect(state().cancelRestore).toHaveBeenCalled();
  });

  it('offers every file in the phone app, where a backup that came by mail or a chat has another type', () => {
    // Greyed out by the filter, a backup could not be chosen at all, with nothing said.
    expect(backupFileAccept(true)).toBeUndefined();
    expect(backupFileAccept(false)).toBe('application/json,.json');
    seed();
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-restore-open'));
    expect(screen.getByTestId('live-rec-restore-file').getAttribute('accept')).toBe('application/json,.json');
  });

  it('reports a wrong file password without revealing anything', async () => {
    seed({
      readBackupFile: vi.fn(async () => ({
        ok: false as const,
        error: 'Wrong password for this backup file.',
      })),
    });
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-restore-open'));
    const file = new File(['{}'], 'backup.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => '{}' });
    fireEvent.change(screen.getByTestId('live-rec-restore-file'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByTestId('live-rec-restore-pw')).toBeTruthy());
    fireEvent.change(screen.getByTestId('live-rec-restore-pw'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByTestId('live-rec-restore-read'));

    await waitFor(() =>
      expect(screen.getByText('Wrong password for this backup file.')).toBeTruthy(),
    );
    expect(screen.queryByTestId('live-rec-restore-preview')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The route from the lock screen
// ---------------------------------------------------------------------------

describe('forgot password: the panel behind the lock screen', () => {
  it('offers the code only when there is one, and says so when there is not', () => {
    seed({ recoveryCodeSet: false });
    render(<AppRecoverPanel onBack={() => {}} />);
    expect((screen.getByTestId('live-recover-use-code') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('live-recover-menu').textContent).toContain('No recovery code is set on this device.');
  });

  it.each([
    ['phrases only', ['seed', 'seed'], 'recovery phrases'],
    ['a single key among them', ['seed', 'pk'], 'recovery phrases or private keys'],
    ['single keys only', ['pk'], 'private keys'],
  ] as const)('names what brings the wallets back, with %s', (_case, kinds, from) => {
    seed({ wallets: kinds.map((kind, i) => ({ id: `w-${i}`, kind })) as ReturnType<typeof state>['wallets'] });
    render(<AppRecoverPanel onBack={() => {}} />);
    expect(screen.getByTestId('live-recover-menu').textContent).toContain(
      `your wallets can only be brought back from their ${from}, on a fresh install.`,
    );
  });

  it('does not offer a destructive reset (§13.10)', () => {
    seed({ recoveryCodeSet: true });
    render(<AppRecoverPanel onBack={() => {}} />);
    const menu = screen.getByTestId('live-recover-menu').textContent ?? '';
    expect(menu).not.toMatch(/erase|wipe|delete everything/i);
    // What it says instead: the honest floor.
    expect(menu).toMatch(/nothing we can reset for you/i);
  });

  it('keeps the code typed here out of what the keyboard learns', () => {
    seed({ recoveryCodeSet: true });
    render(<AppRecoverPanel onBack={() => {}} />);
    fireEvent.click(screen.getByTestId('live-recover-use-code'));
    expectUnlearned(screen.getByTestId('live-recover-code-input'));
  });

  it('takes a code and a NEW password, and refuses to skip the password', async () => {
    seed({ recoveryCodeSet: true });
    render(<AppRecoverPanel onBack={() => {}} />);
    fireEvent.click(screen.getByTestId('live-recover-use-code'));
    fireEvent.change(screen.getByTestId('live-recover-code-input'), { target: { value: CODE } });
    fireEvent.change(screen.getByTestId('live-recover-new-pw'), { target: { value: 'short' } });
    fireEvent.change(screen.getByTestId('live-recover-new-pw2'), { target: { value: 'short' } });
    fireEvent.click(screen.getByTestId('live-recover-submit'));
    await waitFor(() => expect(screen.getByText(/at least 8 characters/i)).toBeTruthy());
    expect(state().unlockWithRecoveryCode).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('live-recover-new-pw'), { target: { value: 'a new password' } });
    fireEvent.change(screen.getByTestId('live-recover-new-pw2'), { target: { value: 'a new password' } });
    fireEvent.click(screen.getByTestId('live-recover-submit'));
    await waitFor(() =>
      expect(state().unlockWithRecoveryCode).toHaveBeenCalledWith(CODE, 'a new password'),
    );
  });

  it('clears the typed passwords when the code turns out to be wrong', async () => {
    seed({
      recoveryCodeSet: true,
      unlockWithRecoveryCode: vi.fn(async () => ({
        ok: false,
        error: 'That recovery code is not the one for this wallet.',
      })),
    });
    render(<AppRecoverPanel onBack={() => {}} />);
    fireEvent.click(screen.getByTestId('live-recover-use-code'));
    fireEvent.change(screen.getByTestId('live-recover-code-input'), { target: { value: CODE } });
    fireEvent.change(screen.getByTestId('live-recover-new-pw'), { target: { value: 'a new password' } });
    fireEvent.change(screen.getByTestId('live-recover-new-pw2'), { target: { value: 'a new password' } });
    fireEvent.click(screen.getByTestId('live-recover-submit'));

    await waitFor(() => expect(screen.getByText(/not the one for this wallet/i)).toBeTruthy());
    expect((screen.getByTestId('live-recover-new-pw') as HTMLInputElement).value).toBe('');
  });
});

describe('forgot password: a backup file', () => {
  it('has one way back with a file open, and it leaves nothing held', async () => {
    seed({ readBackupFile: vi.fn(async () => ({ ok: true as const, preview: preview() })) });
    render(<AppRecoverPanel onBack={() => {}} />);
    fireEvent.click(screen.getByTestId('live-recover-use-file'));
    const file = new File(['{}'], 'backup.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => '{}' });
    fireEvent.change(screen.getByTestId('live-rec-restore-file'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByTestId('live-rec-restore-pw')).toBeTruthy());
    fireEvent.change(screen.getByTestId('live-rec-restore-pw'), { target: { value: 'file-pw' } });
    fireEvent.click(screen.getByTestId('live-rec-restore-read'));
    await waitFor(() => expect(screen.getByTestId('live-rec-restore-preview')).toBeTruthy());

    expect(screen.queryByTestId('live-rec-restore-cancel')).toBeNull();
    fireEvent.click(screen.getByTestId('live-recover-file-back'));
    expect(screen.getByTestId('live-recover-menu')).toBeTruthy();
    expect(state().cancelRestore).toHaveBeenCalled();
  });
});

describe('recovery settings: restore preview names the chains', () => {
  it('shows chain display names, never the raw network ids', async () => {
    seed({
      readBackupFile: vi.fn(async () => ({
        ok: true as const,
        preview: preview({
          wallets: [
            entry('w-1', { name: 'My savings', address: 'E1' }),
            entry('w-2', { name: 'My XMR', network: 'xmr:mainnet', family: 'monero', address: '4x' }),
            entry('w-3', { name: 'Accounts', network: 'evm', family: 'evm', address: '0x1' }),
          ],
        }),
      })),
    });
    render(<RecoverySettings />);
    fireEvent.click(screen.getByTestId('live-rec-restore-open'));
    const input = screen.getByTestId('live-rec-restore-file') as HTMLInputElement;
    const file = new File(['{}'], 'backup.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => '{}' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByTestId('live-rec-restore-pw')).toBeTruthy());
    fireEvent.change(screen.getByTestId('live-rec-restore-pw'), { target: { value: 'file-pw' } });
    fireEvent.click(screen.getByTestId('live-rec-restore-read'));
    await waitFor(() => expect(screen.getByTestId('live-rec-restore-preview')).toBeTruthy());
    expect(screen.getByTestId('live-rec-restore-net-w-1').textContent).toBe('Evrmore');
    expect(screen.getByTestId('live-rec-restore-net-w-2').textContent).toBe('Monero');
    expect(screen.getByTestId('live-rec-restore-net-w-3').textContent).toBe('EVM');
    expect(screen.getByTestId('live-rec-restore-preview').textContent).not.toContain('xmr:mainnet');
  });
});
