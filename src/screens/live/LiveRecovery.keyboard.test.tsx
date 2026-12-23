/**
 * @vitest-environment jsdom
 *
 * "Save a backup" with the phone's keyboard up: the field being typed in is kept in view, as on the app
 * password screen (LiveForceAppPassword.test.tsx), so no half of it lies under the tab bar.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RecoverySettings } from './LiveRecovery';
import { useLiveStore } from '../../store/liveStore';

const scrolled = vi.fn();
const realScroll = Element.prototype.scrollIntoView;

beforeEach(() => {
  document.documentElement.dataset.native = 'true';
  Element.prototype.scrollIntoView = scrolled;
  scrolled.mockClear();
  useLiveStore.setState({ appPasswordSet: true });
  render(<RecoverySettings />);
  fireEvent.click(screen.getByTestId('live-rec-backup-open'));
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.native;
  Element.prototype.scrollIntoView = realScroll;
});

describe("saving a backup with the phone's keyboard up", () => {
  it('keeps each field being typed in, its name with it, in view as the keys come up', () => {
    const first = screen.getByTestId('live-rec-backup-pw');
    const second = screen.getByTestId('live-rec-backup-pw2');

    first.focus();
    expect(scrolled.mock.calls).toEqual([[{ block: 'center' }]]);
    const block = scrolled.mock.contexts[0] as HTMLElement;
    expect(block.textContent).toContain('File password');
    expect(block.contains(first)).toBe(true);
    expect(block.contains(second)).toBe(false);
    // The keys take a moment to come up, and the page gets its room only then.
    fireEvent(window, new Event('resize'));
    expect(scrolled).toHaveBeenCalledTimes(2);
    expect(scrolled.mock.contexts[1]).toBe(block);

    second.focus();
    const other = scrolled.mock.contexts[2] as HTMLElement;
    expect(other.contains(second)).toBe(true);
    expect(other.contains(first)).toBe(false);

    // No field in use: the page is left where the person put it.
    second.blur();
    scrolled.mockClear();
    fireEvent(window, new Event('resize'));
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("does not scroll at the eye's focus, which would move the eye from under the finger", () => {
    screen.getByTestId('live-rec-backup-pw-toggle').focus();
    fireEvent(window, new Event('resize'));
    expect(scrolled).not.toHaveBeenCalled();
  });
});
