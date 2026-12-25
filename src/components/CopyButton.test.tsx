/**
 * @vitest-environment jsdom
 *
 * Copy never copies nothing, on any screen: an empty value would take away what the person had there.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CopyButton } from './CopyButton';
import { useUiStore } from '../store/uiStore';

afterEach(cleanup);

describe('CopyButton with nothing to copy', () => {
  it.each([
    ['the icon', undefined],
    ['the worded button', 'Copy address'],
  ])('%s cannot be pressed, writes nothing and says nothing', async (_, text) => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    useUiStore.setState({ toasts: [] });
    render(<CopyButton value="" label="Copy address" text={text} />);
    const button = screen.getByRole('button', { name: 'Copy address' }) as HTMLButtonElement;
    fireEvent.click(button);
    await new Promise((r) => setTimeout(r, 0));
    expect(writeText).not.toHaveBeenCalled();
    expect(useUiStore.getState().toasts).toEqual([]);
    expect(button.disabled).toBe(true);
  });
});
