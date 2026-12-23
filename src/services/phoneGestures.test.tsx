// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, cleanup } from '@testing-library/react';
import { Modal } from '../components/Modal';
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

  it('finds nothing while what lies over a screen is busy, though that screen has an arrow', () => {
    render(
      <>
        <button type="button" aria-label="Back">‹</button>
        <div data-back-held="true">asked by a site</div>
      </>,
    );
    expect(findBackButton(document, shown)).toBeNull();
  });

  it("on a site's request is its marked No, and nothing while that is held", () => {
    const view = render(
      <>
        <button type="button" aria-label="Back">‹</button>
        <button type="button" data-phone-back data-testid="no">Reject</button>
      </>,
    );
    expect(findBackButton(document, shown)).toBe(screen.getByTestId('no'));

    view.rerender(
      <>
        <button type="button" aria-label="Back">‹</button>
        <button type="button" data-phone-back data-testid="no" disabled>Reject</button>
      </>,
    );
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

  it("presses the screen's own Back, and on a screen with none leaves it to Android", () => {
    onScreen();
    const clicked = vi.fn();
    const view = render(<button type="button" aria-label="Back" onClick={clicked}>‹</button>);
    expect(back()).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);

    view.rerender(<button type="button">Send</button>);
    expect(back()).toBe(false);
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

  it('gives what closes on Escape its turn first, at the field with the focus (a name being edited)', () => {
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

  it('a Back that is held (a payment is out) is taken, and nothing is pressed or closed', () => {
    onScreen();
    const pressed = vi.fn();
    const view = render(
      <div onKeyDown={pressed}>
        <button type="button" aria-label="Back" disabled>‹</button>
        <button type="button" onClick={pressed}>Back</button>
      </div>,
    );
    expect(back()).toBe(true);

    // A site's request has no Back of its own: it marks itself held, over a page that has one.
    view.rerender(
      <>
        <button type="button" aria-label="Back" onClick={pressed}>‹</button>
        <div data-back-held="true">asked by a site</div>
      </>,
    );
    expect(back()).toBe(true);
    expect(pressed).not.toHaveBeenCalled();
  });

  it("a site's request is answered No ahead of all it covers: a held arrow, a field that closes on Escape, a dialog", () => {
    onScreen();
    const no = vi.fn();
    const covered = vi.fn();
    render(
      <>
        <button type="button" aria-label="Back" disabled>‹</button>
        <input aria-label="name" onKeyDown={(e) => { e.preventDefault(); covered(); }} />
        <Modal title="Under" onClose={covered}>one</Modal>
        <button type="button" data-phone-back onClick={no}>Reject</button>
      </>,
    );
    screen.getByLabelText('name').focus();
    expect(back()).toBe(true);
    expect(no).toHaveBeenCalledTimes(1);
    expect(covered).not.toHaveBeenCalled();
  });

  it("a site's No is the first marked one that is shown: one out of sight before it is not pressed", () => {
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      return (this.closest('[hidden]') ? [] : [{}]) as unknown as DOMRectList;
    });
    const outOfSight = vi.fn();
    const no = vi.fn();
    render(
      <>
        <div hidden>
          <button type="button" data-phone-back onClick={outOfSight}>Reject</button>
        </div>
        <button type="button" data-phone-back onClick={no}>Reject</button>
      </>,
    );
    expect(back()).toBe(true);
    expect(no).toHaveBeenCalledTimes(1);
    expect(outOfSight).not.toHaveBeenCalled();
  });

  it('a dialog over a screen that holds its Back still closes', () => {
    onScreen();
    const closed = vi.fn();
    render(
      <>
        <button type="button" aria-label="Back" disabled>‹</button>
        <Modal title="Over" onClose={closed}>one</Modal>
      </>,
    );
    expect(back()).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
