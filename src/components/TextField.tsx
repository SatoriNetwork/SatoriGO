import {
  useId,
  useState,
  type ChangeEvent,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { flushSync } from 'react-dom';
import { Eye, EyeOff } from 'lucide-react';

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label?: string;
  error?: string;
  hint?: string;
  prefixEl?: ReactNode;
  suffixEl?: ReactNode;
  testId?: string;
  /** For a value too long for one line (an address): shown whole, wrapped in two rows, or in as many as given.
   *  Otherwise it works as the one-line box does: no line break stays in it, and Enter does what Enter does in a
   *  form's input (in the phone app that is closing the keyboard, services/phoneGestures.ts). */
  wrap?: boolean | number;
}

export function TextField({
  label,
  error,
  hint,
  prefixEl,
  suffixEl,
  testId,
  className,
  wrap,
  ...rest
}: TextFieldProps) {
  const id = useId();
  const input = { id, 'data-testid': testId, 'aria-invalid': !!error, ...rest };
  return (
    <div className={['field', className ?? ''].filter(Boolean).join(' ')}>
      {label && <label htmlFor={id}>{label}</label>}
      <div className={`control${error ? ' invalid' : ''}`}>
        {prefixEl}
        {wrap ? (
          <textarea
            {...(input as unknown as TextareaHTMLAttributes<HTMLTextAreaElement>)}
            rows={wrap === true ? 2 : wrap}
            className="mono"
            style={{ wordBreak: 'break-all' }}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            onChange={(e) => {
              // A pasted line break, as in a one-line box: dropped at the end, a space within.
              if (/[\r\n]/.test(e.target.value)) e.target.value = e.target.value.replace(/[\r\n]+$/, '').replace(/\r\n?|\n/g, ' ');
              rest.onChange?.(e as unknown as ChangeEvent<HTMLInputElement>);
            }}
            onKeyDown={(e) => {
              // Taken already: the phone app's Return, which closes the keyboard.
              if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.defaultPrevented) return;
              e.preventDefault();
              // Enter in a form's input presses its first submit button.
              Array.from(e.currentTarget.form?.elements ?? [])
                .find((el): el is HTMLButtonElement => el instanceof HTMLButtonElement && el.type === 'submit')
                ?.click();
            }}
          />
        ) : (
          <input {...input} />
        )}
        {suffixEl}
      </div>
      {error && <span className="error" role="alert">{error}</span>}
      {!error && hint && <span className="hint">{hint}</span>}
    </div>
  );
}

interface PasswordFieldProps extends Omit<TextFieldProps, 'type' | 'suffixEl'> {
  showLabel: string;
  hideLabel: string;
  /** Enter in this field presses the button with this data-testid (the first
   *  one of a list that is on screen). For a password that is NOT inside a
   *  <form>: the review step of a send, a claim, a dApp approval.
   *
   *  It CLICKS THE BUTTON rather than calling its handler, on purpose: whatever
   *  keeps that button disabled (the "I understand" tick not set, a send still
   *  being built, one already going out) keeps Enter from doing anything too,
   *  so the keyboard can never confirm what the mouse could not. */
  enterClicks?: string | string[];
}

/** The button Enter stands for, or null when it is absent or disabled. */
export function enterTarget(doc: Document, testIds: string | string[]): HTMLButtonElement | null {
  for (const id of Array.isArray(testIds) ? testIds : [testIds]) {
    const el = doc.querySelector(`[data-testid="${id}"]`);
    if (!el) continue;
    // The first one ON SCREEN decides, enabled or not: a disabled Confirm must
    // not let Enter fall through to some other button further down the list.
    return el instanceof HTMLButtonElement && !el.disabled ? el : null;
  }
  return null;
}

export function PasswordField({ showLabel, hideLabel, enterClicks, onKeyDown, ...rest }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(e);
    if (!enterClicks || e.defaultPrevented || e.key !== 'Enter') return;
    // A held key repeats: one press is one confirmation. An IME's Enter picks
    // a candidate, it does not submit.
    if (e.repeat || e.nativeEvent.isComposing || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    enterTarget(e.currentTarget.ownerDocument, enterClicks)?.click();
  };
  const toggle = (e: MouseEvent<HTMLButtonElement>) => {
    const field = e.currentTarget.previousElementSibling as HTMLInputElement;
    const { selectionStart, selectionEnd, selectionDirection } = field;
    flushSync(() => setVisible((v) => !v));
    if (field.ownerDocument.activeElement !== field) return;
    // The browser moves the caret to the start when the type changes, at its
    // next layout: lay out first, then put the caret back.
    void field.offsetWidth;
    field.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
  };
  return (
    <TextField
      type={visible ? 'text' : 'password'}
      autoComplete="off"
      spellCheck={false}
      autoCorrect="off"
      autoCapitalize="off"
      suffixEl={
        <button
          type="button"
          className="icon-btn"
          aria-label={visible ? hideLabel : showLabel}
          data-testid={rest.testId ? `${rest.testId}-toggle` : undefined}
          // A press leaves the focus in the field: on a phone, taking it puts
          // the keyboard away and the page drops from under the finger.
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggle}
        >
          {visible ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
      }
      {...rest}
      onKeyDown={handleKeyDown}
    />
  );
}
