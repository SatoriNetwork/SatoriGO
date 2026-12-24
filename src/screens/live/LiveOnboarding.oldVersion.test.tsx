/**
 * @vitest-environment jsdom
 *
 * "Bring in the old version's wallets again", where a wallet is added or the first one is made: on a phone where
 * the old version kept something, or that could not say. And the forms beside it are not left while their wallet
 * is being written. What the button then does: App.oldVersion.test.tsx.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

/** `kept` null: no plugin, as in a browser or an extension. */
const phone = vi.hoisted(() => ({
  kept: null as null | (() => Promise<{ status: string }>),
  read: vi.fn(async () => ({ status: 'done' })),
}));

vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  get nativeMagicKeys() {
    return phone.kept && { kept: phone.kept, read: phone.read, finish: async () => {} };
  },
}));

import { LiveOnboarding } from './LiveOnboarding';
import { useLiveStore } from '../../store/liveStore';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { pressPhoneBack } from '../../test/pressBack';

const BUTTON = "Bring in the old version's wallets again";

beforeEach(() => setStorageForTests(new MemoryStorageAdapter()));
afterEach(() => {
  cleanup();
  // The keys are not read to ask whether there are any.
  expect(phone.read).not.toHaveBeenCalled();
});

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
  it.each(['kept', 'lost', 'failed'])('is there where the old version kept something (%s)', async (status) => {
    phone.kept = async () => ({ status });
    expect(await choose(adding)).not.toBeNull();
  });

  it('is there where the phone could not be asked', async () => {
    phone.kept = async () => Promise.reject(new Error('no answer'));
    expect(await choose(adding)).not.toBeNull();
  });

  it('is not there on a phone that never had it', async () => {
    phone.kept = async () => ({ status: 'none' });
    expect(await choose(adding)).toBeNull();
  });

  it('is not there before the phone has answered', async () => {
    phone.kept = () => new Promise(() => {});
    expect(await choose(adding)).toBeNull();
  });

  it('is not there in a browser or an extension', async () => {
    phone.kept = null;
    expect(await choose(adding)).toBeNull();
  });
});

// A form left mid-write lets the button be pressed, and the wallet then lands in the middle of the move.
describe('a form is not left while its wallet is being written', () => {
  const real = useLiveStore.getState();
  afterEach(() => useLiveStore.setState(real, true));

  const open = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });

  it.each([
    ['createWallet', 'Create new wallet', 'live-create', () => {}],
    ['importWallet', 'Import recovery phrase', 'live-import', () => type('live-import-input', 'abandon '.repeat(11) + 'about')],
    ['importPrivateKeyWallet', 'Import private key', 'live-pk-import', () => type('live-pk-input', '07'.repeat(32))],
  ] as const)('%s: its Back is off and the phone\'s does nothing', async (action, row, form, fill) => {
    phone.kept = null;
    let written = () => {};
    const writing = new Promise<void>((done) => (written = done));
    useLiveStore.setState({ [action]: vi.fn(() => writing) });
    await choose(true);
    open(row);
    fill();
    fireEvent.click(screen.getByTestId('live-no-password'));
    fireEvent.click(screen.getByTestId('passwordless-ack'));
    fireEvent.click(screen.getByTestId(`${form === 'live-pk-import' ? 'live-pk' : form}-submit`));
    expect(useLiveStore.getState()[action]).toHaveBeenCalled();
    const back = screen.getByRole('button', { name: 'Back' });
    expect(back).toBeDisabled();
    pressPhoneBack();
    expect(screen.getByTestId(form)).toBeInTheDocument();
    await act(async () => written());
    expect(back).toBeEnabled();
  });
});
