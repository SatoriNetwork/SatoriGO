// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PasswordField } from './TextField';

afterEach(cleanup);

function Screen({ onConfirm, disabled = false, onOther }: { onConfirm: () => void; disabled?: boolean; onOther?: () => void }) {
  return (
    <div>
      <PasswordField
        label="Password"
        showLabel="Show"
        hideLabel="Hide"
        testId="pw"
        enterClicks={onOther ? ['confirm', 'other'] : 'confirm'}
        defaultValue="x"
      />
      <button type="button" data-testid="confirm" disabled={disabled} onClick={onConfirm}>
        Confirm
      </button>
      {onOther && (
        <button type="button" data-testid="other" onClick={onOther}>
          Other
        </button>
      )}
    </div>
  );
}

describe('PasswordField enterClicks', () => {
  it('Enter presses the named button once', () => {
    const onConfirm = vi.fn();
    render(<Screen onConfirm={onConfirm} />);
    fireEvent.keyDown(screen.getByTestId('pw'), { key: 'Enter' });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('does nothing while the button is disabled: the keyboard cannot confirm what the mouse cannot', () => {
    const onConfirm = vi.fn();
    render(<Screen onConfirm={onConfirm} disabled />);
    fireEvent.keyDown(screen.getByTestId('pw'), { key: 'Enter' });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('a disabled first button does not let Enter fall through to the next one in the list', () => {
    const onConfirm = vi.fn();
    const onOther = vi.fn();
    render(<Screen onConfirm={onConfirm} onOther={onOther} disabled />);
    fireEvent.keyDown(screen.getByTestId('pw'), { key: 'Enter' });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onOther).not.toHaveBeenCalled();
  });

  it('a held Enter, an IME Enter and Enter with a modifier are ignored; other keys too', () => {
    const onConfirm = vi.fn();
    render(<Screen onConfirm={onConfirm} />);
    const pw = screen.getByTestId('pw');
    fireEvent.keyDown(pw, { key: 'Enter', repeat: true });
    fireEvent.keyDown(pw, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(pw, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(pw, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(pw, { key: 'a' });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('without enterClicks Enter is left alone (a field inside a form submits the form itself)', () => {
    const onSubmit = vi.fn((e: { preventDefault(): void }) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <PasswordField label="Password" showLabel="Show" hideLabel="Hide" testId="pw2" />
      </form>,
    );
    const notPrevented = fireEvent.keyDown(screen.getByTestId('pw2'), { key: 'Enter' });
    expect(notPrevented).toBe(true);
  });
});

describe('PasswordField eye', () => {
  const field = () => screen.getByTestId<HTMLInputElement>('pw');
  const eye = () => screen.getByTestId('pw-toggle');

  it('a press shows or hides the text and leaves the focus in the field', async () => {
    const user = userEvent.setup();
    render(<Screen onConfirm={vi.fn()} />);
    await user.click(field());
    await user.click(eye());
    expect(field().type).toBe('text');
    expect(document.activeElement).toBe(field());
    await user.click(eye());
    expect(field().type).toBe('password');
    expect(document.activeElement).toBe(field());
  });

  it('the caret stays where it was, though the browser moves it to the start when the type changes', async () => {
    const user = userEvent.setup();
    render(<Screen onConfirm={vi.fn()} />);
    await user.type(field(), 'abc');
    field().setSelectionRange(2, 2);
    // Chromium does this on a change of type; jsdom does not.
    const input = field();
    const set = input.setAttribute.bind(input);
    vi.spyOn(input, 'setAttribute').mockImplementation((name, value) => {
      set(name, value);
      if (name === 'type') input.setSelectionRange(0, 0);
    });
    await user.click(eye());
    expect(input.type).toBe('text');
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 2]);
  });

  it('Tab reaches the eye, and Enter or Space there shows and hides', async () => {
    const user = userEvent.setup();
    render(<Screen onConfirm={vi.fn()} />);
    await user.click(field());
    await user.tab();
    expect(document.activeElement).toBe(eye());
    await user.keyboard('{Enter}');
    expect(field().type).toBe('text');
    await user.keyboard(' ');
    expect(field().type).toBe('password');
    expect(document.activeElement).toBe(eye());
  });
});
