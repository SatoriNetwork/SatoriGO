// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { unanswered } from '../../test/pressBack';
import { useSending } from './useSending';

afterEach(cleanup);

function Screen({ run }: { run: () => Promise<void> }) {
  const { sending, send } = useSending();
  return (
    <button type="button" onClick={() => void send(run).catch(() => {})}>
      {sending ? 'sending' : 'ready'}
    </button>
  );
}

it.each(['sent', 'refused'] as const)('is sending from the press till it is %s, once however often it is pressed, and can then be pressed again', async (end) => {
  const node = unanswered<void>();
  const run = vi.fn(() => node.answer);
  render(<Screen run={run} />);
  const button = screen.getByRole('button');

  act(() => {
    // Both before the screen is drawn again: a double tap.
    button.click();
    button.click();
  });
  expect(button.textContent).toBe('sending');
  expect(run).toHaveBeenCalledTimes(1);

  await act(async () => (end === 'sent' ? node.sent() : node.refused(new Error('no'))));
  expect(button.textContent).toBe('ready');
  await act(async () => void fireEvent.click(button));
  expect(run).toHaveBeenCalledTimes(2);
});
