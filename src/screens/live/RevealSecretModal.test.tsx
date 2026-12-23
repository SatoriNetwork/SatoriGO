/**
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';

vi.mock('../../services/clipboard', () => ({
  clearSecretClipboardNow: vi.fn(async () => {}),
  copyText: vi.fn(async () => true),
}));

import { RevealSecretModal } from './RevealSecretModal';

const PHRASE = 'abandon ordinary ability able about above absent absorb abstract absurd abuse access';
const HEX_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

afterEach(cleanup);

async function revealed(kind: 'seed' | 'key', secret: string): Promise<HTMLElement> {
  render(<RevealSecretModal kind={kind} noPassword reveal={vi.fn(async () => secret)} onClose={vi.fn()} />);
  await waitFor(() => expect(screen.getByTestId('live-reveal-output')).toBeTruthy());
  return screen.getByTestId('live-reveal-output');
}

describe('RevealSecretModal output wrapping', () => {
  it('wraps a recovery phrase between words only, never inside one', async () => {
    const box = await revealed('seed', PHRASE);
    expect(box.textContent).toBe(PHRASE);
    expect(box.style.wordBreak).toBe('normal');
    expect(box.style.overflowWrap).toBe('anywhere');
  });

  it('lets a private key without spaces break at any character', async () => {
    const box = await revealed('key', HEX_KEY);
    expect(box.textContent).toBe(HEX_KEY);
    expect(box.style.wordBreak).toBe('break-all');
  });
});
