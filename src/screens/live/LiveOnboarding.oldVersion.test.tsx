/**
 * @vitest-environment jsdom
 *
 * "Bring in the old version's wallets again", where a wallet is added: only on a phone where the old
 * version kept something. What it then does: App.oldVersion.test.tsx.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

/** `read` null: no plugin, as in a browser or an extension. */
const phone = vi.hoisted(() => ({ read: null as null | (() => Promise<{ status: string }>) }));

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  get nativeMagicKeys() {
    return phone.read && { read: phone.read, finish: async () => {} };
  },
}));

import { LiveOnboarding } from './LiveOnboarding';
import { useLiveStore } from '../../store/liveStore';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const BUTTON = "Bring in the old version's wallets again";

beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));
afterEach(cleanup);

async function choose(addingWallet: boolean) {
  useLiveStore.setState({ pendingMnemonic: null, addingWallet });
  await act(async () => {
    render(<LiveOnboarding />);
  });
  return screen.queryByRole('button', { name: BUTTON });
}

describe.each([
  ['a person adding a wallet', true],
  ['one who has none left, on the first screen', false],
])('for %s', (_who, adding) => {
  it.each(['done', 'found', 'lost', 'failed'])('is there where the old version kept something (%s)', async (status) => {
    phone.read = async () => ({ status });
    expect(await choose(adding)).not.toBeNull();
  });

  it('is there where the phone could not be asked', async () => {
    phone.read = async () => Promise.reject(new Error('no answer'));
    expect(await choose(adding)).not.toBeNull();
  });

  it('is not there on a phone that never had it', async () => {
    phone.read = async () => ({ status: 'none' });
    expect(await choose(adding)).toBeNull();
  });

  it('is not there before the phone has answered', async () => {
    phone.read = () => new Promise(() => {});
    expect(await choose(adding)).toBeNull();
  });

  it('is not there in a browser or an extension', async () => {
    phone.read = null;
    expect(await choose(adding)).toBeNull();
  });
});
