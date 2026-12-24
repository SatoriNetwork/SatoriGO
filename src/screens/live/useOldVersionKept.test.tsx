/**
 * @vitest-environment jsdom
 *
 * Whether the old version kept keys on this phone is asked of `kept`, which opens nothing, and never of `read`,
 * which hands every key to the page. The screens that ask: LiveOnboarding.oldVersion, LiveRecovery.android and
 * oldVersionSentences.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { MagicKeptAnswer } from '../../platform/types';

const phone = vi.hoisted(() => ({
  kept: vi.fn<() => Promise<MagicKeptAnswer>>(),
  read: vi.fn(async () => ({ status: 'done' as const })),
}));
vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativeMagicKeys: { kept: phone.kept, read: phone.read, finish: async () => {} },
}));

import { useOldVersionKept } from './useOldVersionKept';

afterEach(() => {
  cleanup();
  expect(phone.read).not.toHaveBeenCalled();
});

async function asked(sure: boolean): Promise<boolean | null> {
  const { result } = renderHook(() => useOldVersionKept({ sure }));
  await act(async () => new Promise<void>((done) => setTimeout(done, 0)));
  return result.current;
}

describe.each([
  ['none', false, false],
  ['kept', true, true],
  ['lost', true, false],
  ['failed', true, false],
] as const)('a phone that answers %s', (status, unsure, sure) => {
  it(`is a ${unsure} where not sure and a ${sure} where sure`, async () => {
    phone.kept.mockResolvedValue({ status });
    expect([await asked(false), await asked(true)]).toEqual([unsure, sure]);
  });
});

it('a call that fails is a yes where not sure and a no where sure', async () => {
  phone.kept.mockRejectedValue(new Error('no answer'));
  expect([await asked(false), await asked(true)]).toEqual([true, false]);
});

it('says nothing before the phone has answered', async () => {
  phone.kept.mockReturnValue(new Promise(() => {}));
  expect([await asked(false), await asked(true)]).toEqual([null, null]);
});
