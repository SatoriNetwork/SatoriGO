/**
 * @vitest-environment jsdom
 *
 * A mistake on the two import forms: the line says which mistake it was, and goes once the box is changed.
 * The real forms, store and wallet service, offline, over BIP39's own vectors.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LiveOnboarding } from './LiveOnboarding';
import { liveService, useLiveStore } from '../../store/liveStore';
import { evrmoreAddressOfWords } from '../../services/magicImport';
import { fresh, WORDS_A, WORDS_B } from '../../test/wordsStore';

const byId = (id: string) => screen.getByTestId(id);
const type = (id: string, value: string) => fireEvent.change(byId(id), { target: { value } });
const line = () => screen.queryByRole('alert')?.textContent ?? null;
const invalid = () => byId('live-import-input').getAttribute('aria-invalid');

const { importWallet } = useLiveStore.getState();

beforeEach(async () => {
  await fresh();
});

afterEach(() => {
  cleanup();
  useLiveStore.setState({ importWallet });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** "Import recovery phrase" with these words in the box and no password, the button pressed. */
function send(words: string) {
  render(<LiveOnboarding />);
  fireEvent.click(screen.getByRole('button', { name: 'Import recovery phrase' }));
  type('live-import-input', words);
  fireEvent.click(byId('live-no-password'));
  fireEvent.click(byId('passwordless-ack'));
  fireEvent.click(byId('live-import-submit'));
}

/** The store's import, stood in for before the form is drawn. The form begins it at the press or not at all. An
 *  import takes seconds, so that no wallet is open yet says nothing of one on its way. */
function watchImport() {
  const begun = vi.fn(async () => {});
  useLiveStore.setState({ importWallet: begun });
  return begun;
}

/** The first address of the wallet the form opened. */
async function opened() {
  await waitFor(() => expect(liveService().isUnlocked()).toBe(true), { timeout: 20_000 });
  return liveService().getAddress(0);
}

const abandon = (n: number) => Array(n).fill('abandon').join(' ');

describe('a recovery phrase that is refused says which mistake it was', () => {
  it('names a word that is not a recovery word, on the screen only', () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => vi.spyOn(console, k));
    send(`${abandon(11)} abuot`);
    expect(line()).toBe('"abuot" is not a recovery word. Check its spelling.');
    expect(invalid()).toBe('true');
    expect(JSON.stringify(logs.flatMap((s) => s.mock.calls))).not.toContain('abuot');
  });

  it('says how many words were read when that is no length a phrase has', () => {
    send(`${abandon(10)} about`);
    expect(line()).toBe('That is 11 words. A recovery phrase has 12, 15, 18, 21 or 24.');
    cleanup();
    send('abandon');
    expect(line()).toBe('That is 1 word. A recovery phrase has 12, 15, 18, 21 or 24.');
    cleanup();
    send('   ');
    expect(line()).toBe('Recovery phrase must be 12, 15, 18, 21 or 24 words.');
  });

  it('says to check the words and their order when each is right and together they fail', () => {
    send(abandon(12));
    expect(line()).toBe(
      'These words do not make a phrase together. Check each word against what you wrote down, and their order.',
    );
  });
});

describe('words copied with commas or as a numbered list', () => {
  const words = WORDS_B.split(' ');

  it.each([
    ['commas', words.join(',')],
    ['commas and spaces', words.join(', ')],
    ['semicolons', words.join('; ')],
    ['"1." with a comma after each word', words.map((w, i) => `${i + 1}. ${w}`).join(', ')],
    ['"1." on each line', words.map((w, i) => `${i + 1}. ${w}`).join('\n')],
    ['"1)" with no space after', words.map((w, i) => `${i + 1})${w}`).join(' ')],
    ['bare numbers', words.map((w, i) => `${i + 1} ${w}`).join('\n')],
  ])('are read as the words they hold: %s', async (_, typed) => {
    send(typed);
    expect(await opened()).toBe(evrmoreAddressOfWords(WORDS_B));
  });

  // A sheet that shows the words in columns is copied row by row: 1, 7, 2, 8. The numbers say where each goes.
  it.each([
    ['two columns', [1, 7, 2, 8, 3, 9, 4, 10, 5, 11, 6, 12]],
    ['three columns', [1, 5, 9, 2, 6, 10, 3, 7, 11, 4, 8, 12]],
  ])('are read in the order of their numbers, whatever order they were copied in: %s', async (_, copied) => {
    send(copied.map((n) => `${n}. ${words[n - 1]}`).join('\n'));
    expect(await opened()).toBe(evrmoreAddressOfWords(WORDS_B));
  });

  const each = (mark: (word: string, i: number) => string) => words.map(mark).join(' ');

  // What stands around a number is no part of it.
  it.each([
    ['"(1)"', each((w, i) => `(${i + 1}) ${w}`)],
    ['"#1"', each((w, i) => `#${i + 1} ${w}`)],
    ['"[1]"', each((w, i) => `[${i + 1}] ${w}`)],
    ['"1 -"', each((w, i) => `${i + 1} - ${w}`)],
    ['"1-"', each((w, i) => `${i + 1}- ${w}`)],
    ['"(1)" with no space after', each((w, i) => `(${i + 1})${w}`)],
    ['"(1)" in two columns', [1, 7, 2, 8, 3, 9, 4, 10, 5, 11, 6, 12].map((n) => `(${n}) ${words[n - 1]}`).join('\n')],
  ])('are read whatever stands around each number: %s', async (_, typed) => {
    send(typed);
    expect(await opened()).toBe(evrmoreAddressOfWords(WORDS_B));
  });

  // The keyboard has a row of numbers: a digit inside a word is a slip of spelling, not a number of a list.
  it.each([
    ['in a phrase with no numbers', `${abandon(11)} ab8lity`, 'ab8lity'],
    ['in a numbered list', each((w, i) => `${i + 1}. ${i === 4 ? 'ab8lity' : w}`), 'ab8lity'],
    ['at the end of each word', each((w, i) => `${w}${i + 1}`), 'legal1'],
    ['where two columns ran together', words.slice(0, 6).map((w, i) => `${i + 1}. ${w}${i + 7}.${words[i + 6]}`).join('\n'), 'legal7.worth'],
  ])('name the word that holds a digit: %s', (_, typed, wrong) => {
    const begun = watchImport();
    send(typed);
    expect(line()).toBe(`"${wrong}" is not a recovery word. Check its spelling.`);
    expect(begun).not.toHaveBeenCalled();
  });

  it.each([
    ['a number twice', each((w, i) => `${i === 3 ? 3 : i + 1}. ${w}`)],
    ['a number missing', each((w, i) => `${i < 3 ? i + 1 : i + 2}. ${w}`)],
    ['only some words numbered', each((w, i) => (i % 3 ? w : `${i + 1}. ${w}`))],
    ['the first word with none', each((w, i) => (i ? `${i}. ${w}` : w))],
    ['the last word with none', each((w, i) => (i < 11 ? `${i + 1}. ${w}` : w))],
    ['numbers from 0', each((w, i) => `${i}. ${w}`)],
    ['two words after one number', each((w, i) => (i % 2 ? w : `${i / 2 + 1}. ${w}`))],
    ['each number after its word', each((w, i) => `${w} ${i + 1}`)],
    ['a word with a digit where a number should be', each((w, i) => `${i < 11 ? `${i + 1}.` : 'ab12'} ${w}`)],
    ['a number where its word should be', `${words.slice(0, 10).map((w, i) => `${i + 1}. ${w}`).join(' ')} 11. 12.`],
  ])('are refused when the numbers cannot be read, and no number is called a misspelt word: %s', (_, typed) => {
    const begun = watchImport();
    send(typed);
    expect(line()).toBe(
      'The numbers here cannot be read as 1, 2, 3 and so on, one for each word. Type the words in order, without numbers.',
    );
    expect(invalid()).toBe('true');
    expect(begun).not.toHaveBeenCalled();
  });
});

describe('the red line goes when the box it is about is changed', () => {
  it('under the recovery phrase', () => {
    send(`${abandon(11)} abuot`);
    expect(line()).not.toBeNull();
    type('live-import-input', WORDS_A);
    expect(line()).toBeNull();
    expect(invalid()).toBe('false');
  });

  it('under the private key, for an empty box and for a key that does not read', () => {
    render(<LiveOnboarding />);
    fireEvent.click(byId('live-choose-pk'));
    fireEvent.click(byId('live-pk-submit'));
    expect(line()).toBe('Enter a private key (WIF or hex).');
    type('live-pk-input', 'not a key');
    expect(line()).toBeNull();
    fireEvent.click(byId('live-pk-submit'));
    expect(line()).toMatch(/does[^ ]* look like a valid private key/);
    type('live-pk-input', 'not a key either');
    expect(line()).toBeNull();
  });
});
