/**
 * @vitest-environment jsdom
 *
 * The wallet's question, asked once for an account: turn Satori on for it? It names the account, says what Yes
 * does and what it does not allow, and answers only by its two buttons.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { pressPhoneBack } from '../../test/pressBack';
import { SatoriKeysSheet, type SatoriKeysSheetProps } from './SatoriKeysSheet';

const ADDR = '0x1111111111111111111111111111111111111111';

const yes = vi.fn();
const no = vi.fn();

function sheet(props: Partial<SatoriKeysSheetProps> = {}) {
  return <SatoriKeysSheet name="Savings" address={ADDR} busy={false} error="" onYes={yes} onNo={no} {...props} />;
}

const yesButton = () => screen.getByRole('button', { name: 'Turn on' });
const noButton = () => screen.getByRole('button', { name: 'Not now' });
/** The first second, in which the yes takes no press. */
const wait = (ms = 1000) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  yes.mockClear();
  no.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the sheet that turns Satori on for an account', () => {
  it('names the account and says what Yes does, and what it does not allow', () => {
    render(sheet());
    const words = screen.getByTestId('satori-keys-sheet').textContent;
    expect(words).toContain('Savings');
    expect(words).toContain('0x11111111…11111111');
    expect(words).toContain('Turn Satori on for this account?');
    expect(words).toContain('Satori makes two keys of its own from this account, so they come back when you restore your wallet.');
    expect(words).toContain('They stay on this phone, so Satori can predict while the app is closed.');
    expect(words).toContain('This does not let Satori move the money in your wallet.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('answers yes by Turn on, and no by Not now and by the phone’s Back', () => {
    render(sheet());
    wait();
    fireEvent.click(yesButton());
    expect(yes).toHaveBeenCalledTimes(1);
    expect(no).not.toHaveBeenCalled();
    fireEvent.click(noButton());
    pressPhoneBack();
    expect(no).toHaveBeenCalledTimes(2);
    expect(yes).toHaveBeenCalledTimes(1);
  });

  // The sheet comes up as the Satori tab is chosen, which can be under a finger already on its way down.
  it('takes no yes in its first second, and no at once', () => {
    render(sheet());
    wait(999);
    fireEvent.click(yesButton());
    expect(yes).not.toHaveBeenCalled();
    fireEvent.click(noButton());
    expect(no).toHaveBeenCalledTimes(1);
    wait(1);
    fireEvent.click(yesButton());
    expect(yes).toHaveBeenCalledTimes(1);
  });

  it('counts its first second again where it comes to show another account', () => {
    const { rerender } = render(sheet());
    wait();
    rerender(sheet({ address: '0x' + '22'.repeat(20) }));
    fireEvent.click(yesButton());
    expect(yes).not.toHaveBeenCalled();
    wait();
    fireEvent.click(yesButton());
    expect(yes).toHaveBeenCalledTimes(1);
  });

  it('takes no press while busy, the phone’s Back included', () => {
    const { rerender } = render(sheet());
    wait();
    rerender(sheet({ busy: true }));
    expect(yesButton()).toBeDisabled();
    expect(noButton()).toBeDisabled();
    expect(yesButton().querySelector('.spinner')).not.toBeNull();
    fireEvent.click(yesButton());
    fireEvent.click(noButton());
    pressPhoneBack();
    expect(yes).not.toHaveBeenCalled();
    expect(no).not.toHaveBeenCalled();
  });

  it('shows the error it is given, and can be answered again', () => {
    render(sheet({ error: 'Satori could not be turned on. Try again.' }));
    wait();
    expect(screen.getByRole('alert')).toHaveTextContent('Satori could not be turned on. Try again.');
    fireEvent.click(yesButton());
    expect(yes).toHaveBeenCalledTimes(1);
  });
});
