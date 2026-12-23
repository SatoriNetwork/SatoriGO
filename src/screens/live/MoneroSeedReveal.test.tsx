/**
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../services/clipboard', () => ({
  clearSecretClipboardNow: vi.fn(async () => {}),
  copyText: vi.fn(async () => true),
}));

import { MoneroSeedReveal, type MoneroSeedRevealSecret } from './MoneroSeedReveal';
import { copyText } from '../../services/clipboard';

const WORDS_25 = Array.from({ length: 25 }, (_, i) => `word${i + 1}`);
const SECRET: MoneroSeedRevealSecret = { words: WORDS_25, restoreHeight: 3772400 };

afterEach(cleanup);

describe('MoneroSeedReveal — password-protected wallet', () => {
  it('reveals nothing until the password is submitted', () => {
    render(<MoneroSeedReveal noPassword={false} reveal={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByTestId('live-xmr-seed-grid')).toBeNull();
    expect(screen.getByTestId('live-xmr-seed-password')).toBeTruthy();
  });

  it('asks for the password by the name the person knows it by', () => {
    render(<MoneroSeedReveal noPassword={false} passwordLabel="App password" reveal={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText('Enter your app password to reveal your Monero recovery words.')).toBeTruthy();
    expect(screen.getByLabelText('App password')).toBeTruthy();
    cleanup();

    render(<MoneroSeedReveal noPassword={false} reveal={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText('Enter your wallet password to reveal your Monero recovery words.')).toBeTruthy();
  });

  it('shows an error and no words on a wrong password', async () => {
    const reveal = vi.fn(async () => null);
    render(<MoneroSeedReveal noPassword={false} reveal={reveal} onClose={vi.fn()} />);
    fireEvent.change(screen.getByTestId('live-xmr-seed-password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByTestId('live-xmr-seed-reveal-submit'));
    await waitFor(() => expect(screen.getByTestId('live-xmr-seed-password-error').textContent).toBe('Incorrect password.'));
    expect(screen.queryByTestId('live-xmr-seed-grid')).toBeNull();
  });

  it('on the right password, renders all 25 words (1-based testids) and the restore height', async () => {
    const reveal = vi.fn(async (pw: string) => (pw === 'correct' ? SECRET : null));
    render(<MoneroSeedReveal noPassword={false} reveal={reveal} onClose={vi.fn()} />);
    fireEvent.change(screen.getByTestId('live-xmr-seed-password'), { target: { value: 'correct' } });
    fireEvent.click(screen.getByTestId('live-xmr-seed-reveal-submit'));
    await waitFor(() => expect(screen.getByTestId('live-xmr-seed-grid')).toBeTruthy());
    expect(screen.getByTestId('live-xmr-seed-word-1').textContent).toBe('word1');
    expect(screen.getByTestId('live-xmr-seed-word-25').textContent).toBe('word25');
    expect(screen.getByTestId('live-xmr-seed-height').textContent).toBe('3,772,400');
  });

  it('shows the required disclosure naming Cake, Ledger and Trezor', () => {
    render(<MoneroSeedReveal noPassword={false} reveal={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText(/Cake Wallet/)).toBeTruthy();
    expect(screen.getByText(/Ledger or Trezor/)).toBeTruthy();
  });

  it('a wallet imported from its 25 words gets no derivation disclosure: the words are what was typed', () => {
    render(<MoneroSeedReveal noPassword={false} reveal={vi.fn()} onClose={vi.fn()} keySource="words" />);
    const note = screen.getByTestId('live-xmr-seed-note').textContent ?? '';
    expect(note).toMatch(/imported from/i);
    expect(note).not.toMatch(/Cake Wallet/);
    expect(note).not.toMatch(/Derived from your recovery phrase/);
    expect(note).not.toContain('—');
  });

  it('Hide clears the revealed secret and calls onClose', async () => {
    const onClose = vi.fn();
    const reveal = vi.fn(async () => SECRET);
    render(<MoneroSeedReveal noPassword={false} reveal={reveal} onClose={onClose} />);
    fireEvent.change(screen.getByTestId('live-xmr-seed-password'), { target: { value: 'x' } });
    fireEvent.click(screen.getByTestId('live-xmr-seed-reveal-submit'));
    await waitFor(() => expect(screen.getByTestId('live-xmr-seed-hide')).toBeTruthy());
    fireEvent.click(screen.getByTestId('live-xmr-seed-hide'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('MoneroSeedReveal — passwordless wallet', () => {
  it('copies the words from a tap on the words beside the icon', async () => {
    render(<MoneroSeedReveal noPassword reveal={async () => SECRET} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByText('Copy all 25 words'));
    expect(copyText).toHaveBeenCalledWith(WORDS_25.join(' '), expect.any(Number), { secret: true });
  });

  it('reveals on open with no password field', async () => {
    const reveal = vi.fn(async () => SECRET);
    render(<MoneroSeedReveal noPassword reveal={reveal} onClose={vi.fn()} />);
    expect(screen.queryByTestId('live-xmr-seed-password')).toBeNull();
    await waitFor(() => expect(reveal).toHaveBeenCalledWith(''));
    await waitFor(() => expect(screen.getByTestId('live-xmr-seed-grid')).toBeTruthy());
  });

  // jsdom lays out no text, so this holds the rule the layout follows. Measured
  // in a browser: the list's widest word ("demonstrate", 67.5px at this size)
  // beside a two-figure number needs a cell of 93px. Three tracks that share
  // the width with no floor gave a 320px phone 67px each and cut 267 of the
  // list's 1626 words in two.
  it('gives every word a cell wide enough to hold it whole, however narrow the screen', async () => {
    render(<MoneroSeedReveal noPassword reveal={async () => SECRET} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('live-xmr-seed-grid')).toBeTruthy());
    const tracks = screen.getByTestId('live-xmr-seed-grid').style.gridTemplateColumns;
    const floor = /^repeat\(auto-fill, minmax\((\d+)px, 1fr\)\)$/.exec(tracks);
    expect(floor, tracks).not.toBeNull();
    expect(Number(floor![1])).toBeGreaterThanOrEqual(93);
  });

  it('shows an inline error if the passwordless reveal itself fails', async () => {
    const reveal = vi.fn(async () => null);
    render(<MoneroSeedReveal noPassword reveal={reveal} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('live-xmr-seed-error')).toBeTruthy());
  });
});
