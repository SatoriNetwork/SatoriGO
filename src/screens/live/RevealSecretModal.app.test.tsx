/**
 * @vitest-environment jsdom
 *
 * The reveal modal beyond how the secret wraps (RevealSecretModal.test.tsx):
 * the word Copy copies, and the password is asked for by the name the person
 * knows it by.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
vi.mock('../../services/clipboard', async (original) => ({
  ...(await original<typeof import('../../services/clipboard')>()),
  copyText: vi.fn(async () => true),
}));

import { RevealSecretModal } from './RevealSecretModal';
import { copyText } from '../../services/clipboard';

// BIP39's own published test vector.
const WORDS_12 = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

afterEach(cleanup);

describe('the reveal modal', () => {
  it('copies the secret from a tap on the word Copy, not only on the icon beside it', async () => {
    render(<RevealSecretModal kind="seed" noPassword reveal={async () => WORDS_12} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('live-reveal-output').textContent).toBe(WORDS_12));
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
});
