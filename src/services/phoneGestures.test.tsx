// @vitest-environment jsdom
import { useEffect } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, cleanup } from '@testing-library/react';
import { ConfirmModal, Modal } from '../components/Modal';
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

describe('installBackButton (Android Back, asked for by MainActivity)', () => {
  beforeAll(() => installBackButton(document, window));
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  /** jsdom lays nothing out, so every element would count as hidden. */
  const onScreen = () => vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);

  /** What MainActivity evaluates: true when the page took the Back. */
  const back = () => !window.dispatchEvent(new Event('satori-back', { cancelable: true }));

  it("presses the screen's own Back control and answers that it did", () => {
    onScreen();
    const clicked = vi.fn();
    render(<button type="button" aria-label="Back" onClick={clicked}>‹</button>);
    expect(back()).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it('answers that it did not on a screen with no Back, and Android leaves the app', () => {
    onScreen();
    render(<button type="button">Send</button>);
    expect(back()).toBe(false);
  });

  it('closes a dialog that has no Back control, as a tap beside it does, and never presses the Back behind it', () => {
    onScreen();
    const behind = vi.fn();
    const cancel = vi.fn();
    const confirm = vi.fn();
    render(
      <>
        <button type="button" aria-label="Back" onClick={behind}>‹</button>
        <ConfirmModal title="Remove?" description="Sure?" confirmLabel="Remove" cancelLabel="Cancel" onConfirm={confirm} onCancel={cancel} />
      </>,
    );
    expect(back()).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(behind).not.toHaveBeenCalled();
  });

  it('keeps the app where it is on a dialog that refuses to close while busy', () => {
    onScreen();
    const behind = vi.fn();
    render(
      <>
        <button type="button" aria-label="Back" onClick={behind}>‹</button>
        <Modal title="Working" onClose={() => undefined}>
          <button type="button" disabled>Back</button>
        </Modal>
      </>,
    );
    expect(back()).toBe(true);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(behind).not.toHaveBeenCalled();
  });

  it('closes the dialog on top of two', () => {
    onScreen();
    const under = vi.fn();
    const over = vi.fn();
    render(
      <>
        <Modal title="Under" onClose={under}>one</Modal>
        <Modal title="Over" onClose={over}>two</Modal>
      </>,
    );
    expect(back()).toBe(true);
    expect(over).toHaveBeenCalledTimes(1);
    expect(under).not.toHaveBeenCalled();
  });

  /** A menu as the app writes them: a document listener that takes Escape and says so. */
  function Menu({ onClose }: { onClose(): void }) {
    useEffect(() => {
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        onClose();
      };
      document.addEventListener('keydown', onKey);
      return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);
    return <div>menu</div>;
  }

  it('closes what closes on Escape before anything else', () => {
    onScreen();
    const behind = vi.fn();
    const closed = vi.fn();
    render(
      <>
        <button type="button" aria-label="Back" onClick={behind}>‹</button>
        <Menu onClose={closed} />
      </>,
    );
    expect(back()).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(behind).not.toHaveBeenCalled();
  });

  it('gives an open field its Escape first (a name being edited)', () => {
    onScreen();
    const behind = vi.fn();
    const cancelled = vi.fn();
    render(
      <>
        <button type="button" aria-label="Back" onClick={behind}>‹</button>
        <input
          aria-label="name"
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            cancelled();
          }}
        />
      </>,
    );
    screen.getByLabelText('name').focus();
    expect(back()).toBe(true);
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(behind).not.toHaveBeenCalled();
  });

  it('with a modal that has its own Back, presses that one', () => {
    onScreen();
    const behind = vi.fn();
    const inside = vi.fn();
    render(
      <>
        <button type="button" aria-label="Back" onClick={behind}>‹</button>
        <Modal title="Step 2" onClose={vi.fn()}>
          <button type="button" onClick={inside}>Back</button>
        </Modal>
      </>,
    );
    expect(back()).toBe(true);
    expect(inside).toHaveBeenCalledTimes(1);
    expect(behind).not.toHaveBeenCalled();
  });
});
