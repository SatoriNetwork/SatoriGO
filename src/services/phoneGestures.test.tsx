// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, cleanup } from '@testing-library/react';
import { PasswordField } from '../components/TextField';
import { findBackButton, installBackButton, installReturnClosesKeyboard } from './phoneGestures';

const shown = () => true;

describe('Return closes the keyboard (native app)', () => {
  beforeAll(() => installReturnClosesKeyboard(document));
  afterEach(cleanup);

  it('gives a field with no hint of its own the "done" key, and keeps one that has a hint', () => {
    render(
      <>
        <input data-testid="plain" />
        <input data-testid="unlock" enterKeyHint="go" />
      </>,
    );
    fireEvent.focusIn(screen.getByTestId('plain'));
    fireEvent.focusIn(screen.getByTestId('unlock'));
    expect(screen.getByTestId('plain').getAttribute('enterkeyhint')).toBe('done');
    expect(screen.getByTestId('unlock').getAttribute('enterkeyhint')).toBe('go');
  });

  it('Return in a send password closes the keyboard and does NOT press Broadcast', () => {
    vi.useFakeTimers();
    const broadcast = vi.fn();
    render(
      <>
        <PasswordField label="Password" showLabel="Show" hideLabel="Hide" testId="pw" enterClicks="live-broadcast" />
        <button type="button" data-testid="live-broadcast" onClick={broadcast}>Broadcast</button>
      </>,
    );
    const field = screen.getByTestId('pw');
    field.focus();
    fireEvent.focusIn(field);
    fireEvent.keyDown(field, { key: 'Enter' });
    vi.runAllTimers();
    expect(broadcast).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(field);
    vi.useRealTimers();
  });

  it('Return in a form field does not submit the form', () => {
    const submit = vi.fn((e: Event) => e.preventDefault());
    render(
      <form onSubmit={(e) => submit(e.nativeEvent)}>
        <input data-testid="amount" />
      </form>,
    );
    const field = screen.getByTestId('amount');
    fireEvent.focusIn(field);
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true); // what stops the browser's implicit submit
  });

  it('leaves Return alone in a field that asks for "go" (unlock)', () => {
    render(<input data-testid="unlock" enterKeyHint="go" />);
    const field = screen.getByTestId('unlock');
    fireEvent.focusIn(field);
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe('findBackButton (swipe back)', () => {
  afterEach(cleanup);

  it('finds the arrow labelled Back', () => {
    render(
      <>
        <button type="button" aria-label="Settings">S</button>
        <button type="button" aria-label="Back" data-testid="arrow">‹</button>
      </>,
    );
    expect(findBackButton(document, shown)).toBe(screen.getByTestId('arrow'));
  });

  it('falls back to a button that says Back (onboarding)', () => {
    render(
      <>
        <button type="button">Continue</button>
        <button type="button" data-testid="word">Back</button>
      </>,
    );
    expect(findBackButton(document, shown)).toBe(screen.getByTestId('word'));
  });

  it('finds nothing on a screen with no Back, or a disabled one', () => {
    render(<button type="button" aria-label="Back" disabled>‹</button>);
    expect(findBackButton(document, shown)).toBeNull();
  });

  it('while a modal is open, only a Back inside it counts', () => {
    render(
      <>
        <button type="button" aria-label="Back">page back</button>
        <div className="overlay">
          <div role="dialog" aria-modal="true">
            <button type="button">Close</button>
          </div>
        </div>
      </>,
    );
    expect(findBackButton(document, shown)).toBeNull();
  });
});

describe('installBackButton (Android Back)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  /** jsdom lays nothing out, so every element would count as hidden. */
  const onScreen = () => vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);

  function install() {
    let press: () => void = () => undefined;
    const minimize = vi.fn();
    installBackButton(document, { onBack: (h) => (press = h), minimize });
    return { press: () => press(), minimize };
  }

  it("presses the screen's own Back control", () => {
    onScreen();
    const clicked = vi.fn();
    render(<button type="button" aria-label="Back" onClick={clicked}>‹</button>);
    const { press, minimize } = install();
    press();
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(minimize).not.toHaveBeenCalled();
  });

  it('puts the app in the background on a screen with no Back', () => {
    onScreen();
    render(<button type="button">Send</button>);
    const { press, minimize } = install();
    press();
    expect(minimize).toHaveBeenCalledTimes(1);
  });
});
