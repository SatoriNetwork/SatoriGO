/**
 * @vitest-environment jsdom
 *
 * Two sets of words under one name, through the store and the screens that count wallets: the password
 * screen's cards, what a Replace of a backup says goes, adding it back, and removing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('../../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => await import('../../services/chain/evm'),
}));

import { add, enable, fresh, to, WORDS_A, WORDS_B, WORDS_C } from '../../test/wordsStore';
import { walletsBySecret } from './walletsBySecret';
import { shortAccountAddress } from './walletGroups';
import { LiveForceAppPassword } from './LiveForceAppPassword';
import { RestorePanel } from './LiveRecovery';

afterEach(cleanup);

const names = (groups: { name: string }[][]) => groups.map((g) => g.map((w) => w.name).join(', '));

/** B made first, A second, both "Savings"; A then adds Bitcoin. `bPassword` is B's own. */
async function bThenA(bPassword = '') {
  const s = await fresh();
  await s().importWallet(WORDS_B, bPassword, 'Savings', 'mainnet');
  await s().loadWallets();
  const b = s().activeWalletId;
  const a = await add(s, WORDS_A, 'Savings');
  const aBtc = await enable(s, a, 'bitcoin-mainnet');
  return { s, b, a, aBtc };
}

describe('how wallets are counted (Settings, password screen, backup list)', () => {
  it('B first in the list: A\'s Bitcoin is counted with A, not with B', async () => {
    const { s } = await bThenA();
    expect(names(walletsBySecret(s().wallets))).toEqual(['Savings', 'Savings, Savings (Bitcoin)']);
  }, 120_000);

  it('A kept on Base only and B on Evrmore are two wallets, each with its own words to show', async () => {
    const s = await fresh();
    await add(s, WORDS_B, 'Savings');
    await add(s, WORDS_A, 'Savings', 'evm:base');
    await s().loadWallets();
    await onScreen(s);
    render(<LiveForceAppPassword />);
    expect(screen.queryAllByTestId(/^live-force-app-password-reveal-/), 'one button to show words for each set').toHaveLength(2);
    const shownBy = async (i: number) => {
      cleanup();
      render(<LiveForceAppPassword />);
      fireEvent.click(screen.getAllByTestId(/^live-force-app-password-reveal-/)[i]);
      return (await screen.findByTestId('live-reveal-output')).textContent ?? '';
    };
    const shown = [await shownBy(0), await shownBy(1)];
    expect([shown.some((t) => t.includes('abandon')), shown.some((t) => t.includes('legal'))]).toEqual([true, true]);
  }, 120_000);

  it('with a password on B\'s and none on A\'s, the one button shows A\'s words, on a sheet that names A by its address', async () => {
    const { s, a } = await bThenA('b has its own password');
    await onScreen(s);
    render(<LiveForceAppPassword />);
    const buttons = screen.getAllByTestId(/^live-force-app-password-reveal-/);
    expect(buttons.map((x) => x.textContent)).toEqual(['Show my recovery phrase first']);
    fireEvent.click(buttons[0]);
    const shown = (await screen.findByTestId('live-reveal-output')).textContent ?? '';
    expect([shown.includes('abandon'), shown.includes('legal')]).toEqual([true, false]);
    const address = shortAccountAddress(s().wallets.find((w) => w.id === a)!.address);
    expect(document.body.textContent).toContain(`Recovery phrase of "Savings" (${address}). Write it down`);
  }, 120_000);
});

async function onScreen(s: Awaited<ReturnType<typeof fresh>>) {
  const { useLiveStore } = await import('../../store/liveStore');
  useLiveStore.setState({ phase: 'force-app-password', wallets: s().wallets });
}

describe('the backup file', () => {
  it('Replace says on the screen that two wallets go, and names both', async () => {
    const s = await fresh();
    await add(s, WORDS_C, 'Kept');
    const file = await s().exportBackup('file password');
    if (!file.ok) throw new Error(file.error);
    await add(s, WORDS_B, 'Savings');
    await add(s, WORDS_A, 'Savings', 'evm:base');
    render(<RestorePanel onDone={() => {}} />);
    const picked = new File([file.text], 'backup.json', { type: 'application/json' });
    Object.defineProperty(picked, 'text', { value: async () => file.text });
    const short = (network: string) => shortAccountAddress(s().wallets.find((w) => w.name === 'Savings' && w.network === network)!.address);
    const shown = [short('mainnet'), short('evm')].map(whole);
    fireEvent.change(screen.getByTestId('live-rec-restore-file'), { target: { files: [picked] } });
    fireEvent.change(await screen.findByTestId('live-rec-restore-pw'), { target: { value: 'file password' } });
    fireEvent.click(screen.getByTestId('live-rec-restore-read'));
    const losing = await screen.findByTestId('live-rec-restore-losing', undefined, { timeout: 60_000 });
    expect(losing.textContent).toContain('these wallets');
    expect(losing.querySelector('strong')!.textContent).toBe(`Savings (${shown[0]}); Savings (${shown[1]})`);
  }, 120_000);

  it('Replace names what goes as two wallets when two go', async () => {
    const s = await fresh();
    await add(s, WORDS_C, 'Kept');
    const file = await s().exportBackup('file password');
    if (!file.ok) throw new Error(file.error);
    await add(s, WORDS_B, 'Savings');
    await add(s, WORDS_A, 'Savings', 'evm:base');
    const read = await s().readBackupFile(file.text, 'file password');
    if (!read.ok) throw new Error('not read');
    expect(names(walletsBySecret(read.preview.losing))).toEqual(['Savings', 'Savings']);
  }, 120_000);

  it('Add puts back every entry of both, by id and address, whatever the names', async () => {
    const { s, b, a, aBtc } = await bThenA();
    const file = await s().exportBackup('file password');
    if (!file.ok) throw new Error(file.error);
    await s().removeWallet(aBtc);
    await s().loadWallets();
    const read = await s().readBackupFile(file.text, 'file password');
    if (!read.ok) throw new Error('not read');
    expect(read.preview.gaining.map((w) => w.id)).toEqual([aBtc]);
    expect((await s().applyRestore('merge')).ok).toBe(true);
    await s().loadWallets();
    expect(s().wallets.map((w) => w.id).sort()).toEqual([a, aBtc, b].sort());
  }, 120_000);
});

/** The restore preview of `file`, as the screen shows it: a line each wallet, and what a Replace removes. */
async function previewOf(file: string) {
  render(<RestorePanel onDone={() => {}} />);
  const picked = new File([file], 'backup.json', { type: 'application/json' });
  Object.defineProperty(picked, 'text', { value: async () => file });
  fireEvent.change(screen.getByTestId('live-rec-restore-file'), { target: { files: [picked] } });
  fireEvent.change(await screen.findByTestId('live-rec-restore-pw'), { target: { value: 'file password' } });
  fireEvent.click(screen.getByTestId('live-rec-restore-read'));
  await screen.findByTestId('live-rec-restore-preview', undefined, { timeout: 60_000 });
  const lines = screen.getAllByTestId('live-rec-restore-wallet');
  const losing = screen.queryByTestId('live-rec-restore-losing');
  return {
    held: lines.map((line) => line.firstChild!.textContent),
    lost: losing?.querySelector('strong')!.textContent,
    // Whether a name with no space breaks inside its box, in each place one is named.
    wraps: [...lines, ...(losing ? [losing] : [])].map((el) => el.style.overflowWrap),
  };
}

async function fileOf(s: Awaited<ReturnType<typeof fresh>>) {
  const file = await s().exportBackup('file password');
  if (!file.ok) throw new Error(file.error);
  return file.text;
}

/** A short address as the preview writes it: joined after its dots, so no line breaks inside it. */
const whole = (short: string) => short.replace('…', '…\u2060');
const shortOf = (s: Awaited<ReturnType<typeof fresh>>, id: string) => whole(shortAccountAddress(s().wallets.find((w) => w.id === id)!.address));

describe('the restore preview and two wallets of one name', () => {
  it('lists each with its address, and a name nobody shares as it is', async () => {
    const s = await fresh();
    await add(s, WORDS_C, 'Kept');
    const b = await add(s, WORDS_B, 'Savings');
    const a = await add(s, WORDS_A, 'Savings');
    const { held } = await previewOf(await fileOf(s));
    expect(held).toEqual(['Kept', `Savings (${shortOf(s, b)})`, `Savings (${shortOf(s, a)})`]);
  }, 120_000);

  it('gives the address of the entry whose name is shown', async () => {
    const s = await fresh();
    const a = await add(s, WORDS_A, 'Savings');
    const aBtc = await enable(s, a, 'bitcoin-mainnet');
    await s().renameWallet(aBtc, 'Holiday');
    const b = await add(s, WORDS_B, 'Holiday');
    const { held } = await previewOf(await fileOf(s));
    expect(held).toEqual([`Savings, Holiday (${shortOf(s, aBtc)})`, `Holiday (${shortOf(s, b)})`]);
  }, 120_000);

  it('one the file holds and one a Replace removes, under one name, are not taken for one', async () => {
    let s = await fresh();
    const b = await add(s, WORDS_B, 'Savings');
    const file = await fileOf(s);
    const inFile = shortOf(s, b);
    s = await fresh();
    const a = await add(s, WORDS_A, 'Savings');
    const { held, lost, wraps } = await previewOf(file);
    expect(held).toEqual([`Savings (${inFile})`]);
    expect(lost).toBe(`Savings (${shortOf(s, a)})`);
    expect(wraps).toEqual(['anywhere', 'anywhere']);
  }, 120_000);
});

describe('removing', () => {
  it('removing B takes B\'s entry and no other', async () => {
    const { s, b, a, aBtc } = await bThenA();
    await to(s, b);
    await s().removeWallet(b);
    await s().loadWallets();
    expect(s().wallets.map((w) => w.id).sort()).toEqual([a, aBtc].sort());
  }, 120_000);

  it('A\'s Evrmore removed: A\'s Bitcoin is still not counted with B', async () => {
    const s = await fresh();
    const a = await add(s, WORDS_A, 'Savings');
    await enable(s, a, 'bitcoin-mainnet');
    await add(s, WORDS_B, 'Savings');
    await s().removeWallet(a);
    await s().loadWallets();
    expect(walletsBySecret(s().wallets)).toHaveLength(2);
  }, 120_000);
});

// Which wallets the lock screen says it of: those a restore brought, until each is opened.
describe('the wallets a restore brought', () => {
  it('are those of the file after a Replace, each dropped once it is opened', async () => {
    const s = await fresh();
    const { useLiveStore } = await import('../../store/liveStore');
    await s().importWallet(WORDS_C, 'own password of c', 'Kept', 'mainnet');
    await s().loadWallets();
    const kept = s().activeWalletId!;
    const file = await fileOf(s);
    await add(s, WORDS_B, 'Since');
    expect((await s().readBackupFile(file, 'file password')).ok).toBe(true);
    expect((await s().applyRestore('replace')).ok).toBe(true);
    expect(useLiveStore.getState().restoredWallets).toEqual([kept]);
    expect(await useLiveStore.getState().unlock('own password of c')).toBe(true);
    expect(useLiveStore.getState().restoredWallets).toEqual([]);
  }, 120_000);

  it('are only the added ones after an Add', async () => {
    const s = await fresh();
    const { useLiveStore } = await import('../../store/liveStore');
    await add(s, WORDS_C, 'Kept');
    const b = await add(s, WORDS_B, 'Extra');
    const file = await fileOf(s);
    await s().removeWallet(b);
    await s().loadWallets();
    expect((await s().readBackupFile(file, 'file password')).ok).toBe(true);
    expect((await s().applyRestore('merge')).ok).toBe(true);
    expect(useLiveStore.getState().restoredWallets).toEqual([b]);
  }, 120_000);

  it('are still those of an earlier Replace after an Add', async () => {
    const s = await fresh();
    const { useLiveStore } = await import('../../store/liveStore');
    await add(s, WORDS_C, 'Kept');
    const kept = s().activeWalletId;
    const first = await fileOf(s);
    const b = await add(s, WORDS_B, 'Extra');
    const second = await fileOf(s);
    expect((await s().readBackupFile(first, 'file password')).ok).toBe(true);
    expect((await s().applyRestore('replace')).ok).toBe(true);
    await s().loadWallets();
    expect((await s().readBackupFile(second, 'file password')).ok).toBe(true);
    expect((await s().applyRestore('merge')).ok).toBe(true);
    expect(useLiveStore.getState().restoredWallets).toEqual([kept, b]);
  }, 120_000);
});
