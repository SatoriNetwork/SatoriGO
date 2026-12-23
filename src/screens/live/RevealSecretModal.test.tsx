/**
 * @vitest-environment jsdom
 *
 * HOW THE SECRET'S BOX WRAPS, BY KIND.
 *
 * A recovery phrase is words a person copies onto paper: a word cut in two at
 * the end of a line ("husba" / "nd") gets written down as two, and the phrase
 * then restores nothing. A private key is one long string with no place to
 * break, so it must break anywhere or it runs out of its box.
 *
 * jsdom lays out no text, so this holds the rule the layout follows (the
 * style, by kind), not the lines themselves.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
vi.mock('../../services/clipboard', async (original) => ({
  ...(await original<typeof import('../../services/clipboard')>()),
  copyText: vi.fn(async () => true),
}));

import { RevealSecretModal, type RevealKind } from './RevealSecretModal';
import { copyText } from '../../services/clipboard';

// BIP39's own published test vectors, 12 and 24 words.
const WORDS_12 = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const WORDS_24 =
  'letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic bless';
// Not a key of anything: sixty-four hex characters of filler.
const KEY = '0123456789abcdef'.repeat(4);

async function shownBox(kind: RevealKind, secret: string): Promise<HTMLElement> {
  render(<RevealSecretModal kind={kind} noPassword reveal={async () => secret} onClose={() => {}} />);
  await waitFor(() => expect(screen.getByTestId('live-reveal-output').textContent).toBe(secret));
  return screen.getByTestId('live-reveal-output');
}

afterEach(cleanup);

describe('the box a secret is shown in', () => {
  it.each([
    ['12 words', WORDS_12],
    ['24 words', WORDS_24],
  ])('breaks a recovery phrase of %s only between words', async (_name, words) => {
    const box = await shownBox('seed', words);
    // Nothing that lets a line end inside a word that fits on a line.
    expect(['', 'normal']).toContain(box.style.wordBreak);
    // And a string too long for any line still stays inside the box.
    expect(box.style.overflowWrap).toBe('anywhere');
  });

  it('copies the secret from a tap on the word Copy, not only on the icon beside it', async () => {
    await shownBox('seed', WORDS_12);
    fireEvent.click(screen.getByText('Copy'));
    expect(copyText).toHaveBeenCalledWith(WORDS_12, expect.any(Number), { secret: true });
  });

  it('asks for the password by the name the person knows it by', () => {
    render(<RevealSecretModal kind="seed" noPassword={false} passwordLabel="App password" reveal={async () => null} onClose={() => {}} />);
    expect(screen.getByText('Enter your app password to reveal your recovery phrase.')).toBeTruthy();
    expect(screen.getByLabelText('App password')).toBeTruthy();
    cleanup();

    // A wallet with a password of its own, as it always read.
    render(<RevealSecretModal kind="key" noPassword={false} reveal={async () => null} onClose={() => {}} />);
    expect(screen.getByText('Enter your wallet password to reveal your private key.')).toBeTruthy();
    expect(screen.getByLabelText('Wallet password')).toBeTruthy();
  });

  it('still breaks a private key anywhere, so it stays inside the box', async () => {
    const box = await shownBox('key', KEY);
    expect(box.style.wordBreak).toBe('break-all');
  });
});
