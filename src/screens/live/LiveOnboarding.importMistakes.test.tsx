/**
 * @vitest-environment jsdom
 *
 * A mistake on the two import forms: the line says which mistake it was, and goes once the box is changed.
 * The real forms, store and wallet service, offline, over BIP39's own vectors.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LiveOnboarding } from './LiveOnboarding';
import { liveService } from '../../store/liveStore';
import { evrmoreAddressOfWords } from '../../services/magicImport';
import { fresh, WORDS_A, WORDS_B } from '../../test/wordsStore';

const byId = (id: string) => screen.getByTestId(id);
const type = (id: string, value: string) => fireEvent.change(byId(id), { target: { value } });
const line = () => screen.queryByRole('alert')?.textContent ?? null;
const invalid = () => byId('live-import-input').getAttribute('aria-invalid');

beforeEach(async () => {
  await fresh();
});

afterEach(() => {
  cleanup();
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
    ['"1." on each line', words.map((w, i) => `${i + 1}. ${w}`).join('\n')],
    ['"1)" with no space after', words.map((w, i) => `${i + 1})${w}`).join(' ')],
    ['bare numbers', words.map((w, i) => `${i + 1} ${w}`).join('\n')],
  ])('are read as the words they hold: %s', async (_, typed) => {
    send(typed);
    expect(await opened()).toBe(evrmoreAddressOfWords(WORDS_B));
  });

  // Two columns copied row by row give 1, 7, 2, 8: dropping the numbers would take the words in that order.
  it('keep a number that is out of count, so the words are never taken in another order', () => {
    const rows = [0, 6, 1, 7, 2, 8, 3, 9, 4, 10, 5, 11];
    send(rows.map((i) => `${i + 1}. ${WORDS_A.split(' ')[i]}`).join(' '));
    expect(line()).toBe('"7." is not a recovery word. Check its spelling.');
    expect(liveService().isUnlocked()).toBe(false);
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
