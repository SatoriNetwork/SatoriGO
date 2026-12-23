import { act, fireEvent, screen } from '@testing-library/react';
import { expect, vi } from 'vitest';
import { installBackButton } from '../services/phoneGestures';

installBackButton(document, window);

/** The phone's Back, as MainActivity asks it. It must be taken: what the page does not take, Android answers by
 *  sending the app to the background. */
export function pressPhoneBack(): void {
  // jsdom lays nothing out, so every element would count as hidden.
  const laidOut = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const press = new Event('satori-back', { cancelable: true });
  act(() => void window.dispatchEvent(press));
  laidOut.mockRestore();
  expect(press.defaultPrevented).toBe(true);
}

/** Each Back a person has on a screen: the arrow, the button that says Back where there is one, and the phone's. */
export function pressEveryBack(): void {
  const word = screen.queryByText('Back', { selector: 'button' });
  fireEvent.click(screen.getByLabelText('Back'));
  if (word) fireEvent.click(word);
  pressPhoneBack();
}

/** An answer the network has not given yet, and the two ways it comes. */
export function unanswered<T>() {
  let sent!: (value: T) => void;
  let refused!: (err: Error) => void;
  const answer = new Promise<T>((resolve, reject) => {
    sent = resolve;
    refused = reject;
  });
  return { answer, sent, refused };
}
