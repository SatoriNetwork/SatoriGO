/**
 * @vitest-environment jsdom
 *
 * What a first user meets on the forms that take or show recovery words.
 *
 * Words pasted from a notes app arrive with capitals and spare spaces. They are the same words and
 * open the same wallet; the passphrase (25th word) and the password are secrets to the letter.
 * The real form, store and wallet service, offline, over BIP39's own vectors.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LiveOnboarding } from './LiveOnboarding';
import { LiveImportMonero } from './LiveImportMonero';
import { liveService, useLiveStore } from '../../store/liveStore';
import { readPhrase } from '../../services/chain/keys';
import { evrmoreAddressOfWords } from '../../services/magicImport';
import { spendKeyToLegacyWords } from '../../services/chain/monero/mnemonic';
import { fresh, WORDS_A, WORDS_B } from '../../test/wordsStore';

/** A phrase as a notes app gives it back: capitals, and spaces, tabs and line breaks around and between. */
const asPasted = (words: string) =>
  `\n  ${words
    .split(' ')
    .map((w, i) => (i % 3 === 0 ? w.toUpperCase() : i % 3 === 1 ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' \t\n\u00a0')}  \n`;

beforeEach(async () => {
  await fresh();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const byId = (id: string) => screen.getByTestId(id);
const type = (id: string, value: string) => fireEvent.change(byId(id), { target: { value } });

/** The first screen's "Import recovery phrase" (the one form that takes words: import and restore alike),
 *  filled and sent, then the first address of the wallet it opened. */
async function importOnForm(words: string, opts: { password?: string; passphrase?: string } = {}) {
  await fresh();
  cleanup();
  render(<LiveOnboarding />);
  fireEvent.click(screen.getByRole('button', { name: 'Import recovery phrase' }));
  type('live-import-input', words);
  if (opts.passphrase !== undefined) type('live-import-passphrase', opts.passphrase);
  if (opts.password === undefined) {
    fireEvent.click(byId('live-no-password'));
    fireEvent.click(byId('passwordless-ack'));
  } else {
    type('live-password', opts.password);
    type('live-password-confirm', opts.password);
  }
  fireEvent.click(byId('live-import-submit'));
  await waitFor(() => expect(liveService().isUnlocked()).toBe(true), { timeout: 20_000 });
  return liveService().getAddress(0);
}

describe('recovery words with capitals and spare spaces', () => {
  it('open on the form the wallet their lower-case form opens', async () => {
    for (const words of [WORDS_A, WORDS_B]) {
      const address = await importOnForm(asPasted(words));
      expect(address).toBe(evrmoreAddressOfWords(words));
    }
  });

  it('open the same wallet at the service behind the form', async () => {
    await liveService().import(asPasted(WORDS_B), '', 'mainnet');
    expect(liveService().getAddress(0)).toBe(evrmoreAddressOfWords(WORDS_B));
  });

  it('are kept lower-case, one space between, so "Show recovery phrase" shows them as the list has them', async () => {
    await importOnForm(asPasted(WORDS_B), { password: 'PassWord123' });
    expect(await liveService().revealMnemonic('PassWord123')).toBe(WORDS_B);
  });

  it('leave the password to the letter: its capitals still count', async () => {
    await importOnForm(asPasted(WORDS_A), { password: 'PassWord123' });
    liveService().lock();
    expect(await liveService().unlock('password123')).toBe(false);
    expect(await liveService().unlock('PassWord123')).toBe(true);
  });

  it('leave the passphrase to the letter: its capitals and spaces make another wallet', async () => {
    const exact = await importOnForm(asPasted(WORDS_A), { passphrase: 'Trezor ' });
    expect(await importOnForm(WORDS_A, { passphrase: 'Trezor ' })).toBe(exact);
    const none = evrmoreAddressOfWords(WORDS_A);
    for (const other of ['trezor ', 'Trezor']) {
      const address = await importOnForm(WORDS_A, { passphrase: other });
      expect(address).not.toBe(exact);
      expect(address).not.toBe(none);
    }
  });

  it('are lower-cased by no language\'s rules: with the phone in Turkish "I" still reads as "i"', () => {
    const inPhonesLanguage = String.prototype.toLocaleLowerCase;
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (this: string) {
      return inPhonesLanguage.call(this, 'tr-TR');
    });
    expect('WINNER'.toLocaleLowerCase()).not.toBe('winner');
    expect(readPhrase(WORDS_B.toUpperCase())).toBe(WORDS_B);
  });

  // A wallet the old version holds was opened from its words as they stand there: not a typing slip.
  it('are not rewritten where the old version already holds them', () => {
    expect(() => evrmoreAddressOfWords(WORDS_A.toUpperCase())).toThrow('not a recovery phrase');
  });

  it('are read on the 25-word Monero box too', () => {
    const words = spendKeyToLegacyWords(new Uint8Array(32).fill(1)).join(' ');
    render(<LiveImportMonero onBack={() => {}} onImported={() => {}} />);
    type('live-xmr-import-words', asPasted(words));
    expect(byId('live-xmr-import-words-hint').textContent).toBe('25 words, checksum verified.');
  });
});

describe('a list pasted into the 25-word Monero box', () => {
  const words = spendKeyToLegacyWords(new Uint8Array(32).fill(1));
  /** The box filled with `typed` and the form sent, with a height and a password. The wallet is not made. */
  function sendMonero(typed: string) {
    const sent = vi.spyOn(liveService(), 'importMoneroWallet').mockResolvedValue({ id: 'new' } as never);
    render(<LiveImportMonero onBack={() => {}} onImported={() => {}} />);
    type('live-xmr-import-words', typed);
    type('live-xmr-import-height', '100');
    type('live-xmr-import-password', 'PassWord123');
    type('live-xmr-import-password-confirm', 'PassWord123');
    const hint = byId('live-xmr-import-words-hint').textContent;
    fireEvent.click(byId('live-xmr-import-submit'));
    return { sent, hint };
  }

  // Two columns copied row by row: 1, 14, 2, 15, ... 25, 13.
  it('is read in the order of its numbers', async () => {
    const rows = words.map((_, i) => (i % 2 ? 13 + (i - 1) / 2 : i / 2));
    const { sent, hint } = sendMonero(rows.map((n) => `${n + 1}. ${words[n]}`).join(' '));
    expect(hint).toBe('25 words, checksum verified.');
    await waitFor(() => expect(sent).toHaveBeenCalledWith(words.join(' '), 100, undefined, 'PassWord123'));
  });

  const slipped = words.map((w, i) => (i === 3 ? 'ab8ey' : w));
  it.each([
    ['with no numbers', slipped.join(' ')],
    ['in a numbered list', slipped.map((w, i) => `${i + 1}. ${w}`).join(' ')],
  ])('names the word that holds a digit, not the checksum: %s', (_, typed) => {
    const said = '"ab8ey" is not a recovery word. Check its spelling.';
    const { sent, hint } = sendMonero(typed);
    expect(hint).toBe(said);
    expect(byId('live-xmr-import-words-error').textContent).toBe(said);
    expect(sent).not.toHaveBeenCalled();
  });

  // A label pasted with the phrase, a slip in a part of it: the word is the mistake to name, whatever the count.
  it.each([
    ['a label pasted with the 25', ['mnemonic:', ...words], 'mnemonic:'],
    ['a misspelt word in a short paste', ['abvey', ...words.slice(0, 12)], 'abvey'],
  ])('names a word that is none of Monero\'s before it counts the words: %s', (_, typed, wrong) => {
    const { sent, hint } = sendMonero(typed.join(' '));
    expect(hint).toBe(`${typed.length} of 25 words.`);
    expect(byId('live-xmr-import-words-error').textContent).toBe(`"${wrong}" is not a recovery word. Check its spelling.`);
    expect(sent).not.toHaveBeenCalled();
  });

  // A comma list is read as on the phrase box, numbered or not.
  it('with commas and no numbers is read as the words it holds', async () => {
    const { sent, hint } = sendMonero(words.join(','));
    expect(hint).toBe('25 words, checksum verified.');
    await waitFor(() => expect(sent).toHaveBeenCalledWith(words.join(' '), 100, undefined, 'PassWord123'));
  });

  it('is refused by its numbers when they cannot be read, not by a count of words', () => {
    const said =
      'The numbers here cannot be read as 1, 2, 3 and so on, one for each word. Type the words in order, without numbers.';
    const { sent, hint } = sendMonero(words.map((w, i) => `${i === 3 ? 3 : i + 1}. ${w}`).join(' '));
    expect(hint).toBe(said);
    expect(byId('live-xmr-import-words-error').textContent).toBe(said);
    expect(sent).not.toHaveBeenCalled();
  });
});

describe('what the forms say', () => {
  const boxSays = () => byId('live-no-password').querySelector('strong')!.textContent;

  it('the box that leaves the password out says Create on a new wallet and Import on an import', () => {
    render(<LiveOnboarding />);
    fireEvent.click(screen.getByRole('button', { name: 'Create new wallet' }));
    expect(boxSays()).toBe('Create without a password (less secure)');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import recovery phrase' }));
    expect(boxSays()).toBe('Import without a password (less secure)');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import private key' }));
    expect(boxSays()).toBe('Import without a password (less secure)');
  });

  it('the new wallet form is headed by what it does', () => {
    render(<LiveOnboarding />);
    fireEvent.click(screen.getByRole('button', { name: 'Create new wallet' }));
    expect(byId('live-create').querySelector('h3')!.textContent).toBe('Create a wallet');
  });

  it('the new wallet form says the phrase comes next, not that it is shown once', () => {
    render(<LiveOnboarding />);
    fireEvent.click(screen.getByRole('button', { name: 'Create new wallet' }));
    const said = byId('live-create').textContent;
    // The network named is the build's default one.
    expect(said).toMatch(/A new wallet will be created on the real \w+ mainnet\. You will see your recovery phrase next\. Write it down\./);
    expect(said).not.toContain('shown once');
  });

  const onThePhraseScreen = (hasPassphrase: boolean) => {
    useLiveStore.setState({ pendingMnemonic: WORDS_A, pendingMnemonicHasPassphrase: hasPassphrase });
    render(<LiveOnboarding />);
    return byId('live-mnemonic-warning');
  };

  it('the phrase screen says where the words are shown again, and to write them down now', () => {
    const warning = onThePhraseScreen(false);
    expect(warning.querySelector('strong')!.textContent).toBe('Write this down now. It is the ONLY backup.');
    expect(warning.querySelector('span')!.textContent).toBe(
      'Settings, under Security, can show it again only while you can still open this wallet here. Anyone with this phrase controls your funds.',
    );
  });

  it('with a passphrase it says Settings shows the phrase again and never the passphrase', () => {
    const warning = onThePhraseScreen(true);
    expect(warning.querySelector('strong')!.textContent).toBe('This phrase alone will NOT restore this wallet.');
    expect(warning.querySelector('span')!.textContent).toBe(
      'You set a BIP39 passphrase, so restoring needs the phrase and that passphrase together. Write both down now. Settings, under Security, can show the phrase again, but never the passphrase. Nobody, including us, can recover either one for you. Anyone with both controls your funds.',
    );
  });
});
