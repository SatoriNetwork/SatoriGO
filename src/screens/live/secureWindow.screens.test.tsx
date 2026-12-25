/**
 * @vitest-environment jsdom
 *
 * Which screens ask for the secure window: those with a recovery phrase, a private key or the
 * recovery code on them, shown or being typed. Each lets go on every way out. The idle lock takes a
 * screen off the page (LiveApp draws the lock screen in its place), which is the unmount here.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

/** What the Android shell was told, and whether it has answered yet. */
const shell = vi.hoisted(() => {
  const s = {
    told: [] as boolean[],
    slow: false,
    answer: (): void => undefined,
    set: (on: boolean): Promise<void> => {
      s.told.push(on);
      return s.slow ? new Promise<void>((resolve) => (s.answer = resolve)) : Promise.resolve();
    },
  };
  return s;
});
vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativeSecureWindow: shell.set,
}));

vi.mock('../../services/chain/liveWallet', () => {
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    activeWalletFamily() {
      return 'utxo';
    }
    evmChainKey() {
      return null;
    }
    async exists() {
      return false;
    }
    async listWallets() {
      return [];
    }
    activeWalletId() {
      return null;
    }
    isUnlocked() {
      return false;
    }
    getProvider() {
      return {};
    }
    lock() {}
    async hasAppPassword() {
      return true;
    }
    async hasRecoveryCode() {
      return true;
    }
    appUnlocked() {
      return false;
    }
    lockApp() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { RevealSecretModal } from './RevealSecretModal';
import { MoneroSeedReveal } from './MoneroSeedReveal';
import { LiveImportMonero } from './LiveImportMonero';
import { LiveOnboarding } from './LiveOnboarding';
import { AppRecoverPanel, RecoverySettings } from './LiveRecovery';
import { useLiveStore } from '../../store/liveStore';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

// BIP39's own first test vector, and words that are no key at all.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const SHOWN = 'not-a-real-secret-shown-here';
const CODE = 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH';

const before = useLiveStore.getState();
let due: FrameRequestCallback[] = [];
/** Two frames: what a screen that left takes to be gone from the glass. */
const drawn = () => act(() => [0, 1].forEach(() => due.splice(0).forEach((draw) => draw(0))));
const settle = () => act(async () => undefined);
const click = (id: string) => fireEvent.click(screen.getByTestId(id));
const clickText = (text: string) => fireEvent.click(screen.getByRole('button', { name: text }));
const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const page = () => document.body.textContent ?? '';
/** The web view asks the keyboard for no suggestions over a box with autocomplete off (the Android app's SecretKeyboard). */
const asksNoSuggestions = (id: string) => screen.getByTestId(id).getAttribute('autocomplete') === 'off';

/** The window is secure now. */
const secure = () => shell.told.at(-1) === true;
/** Lets the screens that left be drawn over, then says the window is as before any of them. */
const letGo = () => {
  drawn();
  expect(shell.told.at(-1)).toBe(false);
};

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  shell.told = [];
  shell.slow = false;
  due = [];
  vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => due.push(draw));
});

afterEach(() => {
  cleanup();
  drawn();
  useLiveStore.setState(before, true);
  vi.unstubAllGlobals();
});

describe('a recovery phrase or private key shown (RevealSecretModal)', () => {
  const modal = (noPassword = false) =>
    render(<RevealSecretModal kind="seed" noPassword={noPassword} reveal={async () => SHOWN} onClose={() => undefined} />);
  const reveal = async () => {
    type('live-reveal-password', 'some password');
    click('live-reveal-submit');
    await settle();
  };

  it('asks only once there is a secret to show, and draws it only once the window is secure', async () => {
    shell.slow = true;
    modal();
    expect(shell.told).toEqual([]);
    await reveal();
    expect(shell.told).toEqual([true]);
    expect(page()).not.toContain(SHOWN);
    shell.answer();
    await settle();
    expect(screen.getByTestId('live-reveal-output').textContent).toBe(SHOWN);
  });

  it('lets go on Hide', async () => {
    modal();
    await reveal();
    expect(secure()).toBe(true);
    click('live-reveal-hide');
    letGo();
  });

  it('lets go when the screen is taken away', async () => {
    const view = modal(true);
    await settle();
    expect(page()).toContain(SHOWN);
    view.unmount();
    letGo();
  });
});

describe('Monero words shown (MoneroSeedReveal)', () => {
  const modal = () =>
    render(
      <MoneroSeedReveal
        noPassword
        reveal={async () => ({ words: ['notaword', 'norhere'], restoreHeight: 1 })}
        onClose={() => undefined}
      />,
    );

  it('draws the words only once the window is secure', async () => {
    shell.slow = true;
    modal();
    await settle();
    expect(shell.told).toEqual([true]);
    expect(page()).not.toContain('notaword');
    shell.answer();
    await settle();
    expect(page()).toContain('notaword');
  });

  it('lets go on Hide, and when the screen is taken away', async () => {
    modal();
    await settle();
    click('live-xmr-seed-hide');
    letGo();
    cleanup();
    const view = modal();
    await settle();
    expect(secure()).toBe(true);
    view.unmount();
    letGo();
  });
});

describe("a new wallet's phrase (onboarding)", () => {
  const made = () => useLiveStore.setState({ pendingMnemonic: PHRASE, pendingMnemonicHasPassphrase: false });

  it('is drawn only once the window is secure, held through the word check, and let go with the screen', async () => {
    shell.slow = true;
    made();
    render(<LiveOnboarding />);
    expect(shell.told).toEqual([true]);
    expect(page()).not.toContain('abandon');
    shell.answer();
    await settle();
    expect(screen.getByTestId('live-mnemonic').textContent).toContain('abandon');

    click('live-mnemonic-saved');
    clickText('I saved it, continue to wallet');
    expect(screen.getByTestId('live-mnemonic-verify')).toBeTruthy();
    drawn();
    expect(shell.told).toEqual([true]);

    act(() => useLiveStore.setState({ pendingMnemonic: null }));
    letGo();
  });

  it('follows a 25th word typed for it with the window never let go between the two', async () => {
    useLiveStore.setState({ createWallet: async () => made() });
    render(<LiveOnboarding />);
    clickText('Create new wallet');
    click('live-create-passphrase-optin');
    type('live-create-passphrase', 'a 25th word');
    type('live-create-passphrase-confirm', 'a 25th word');
    type('live-password', 'a long password');
    type('live-password-confirm', 'a long password');
    click('live-create-submit');
    await settle();
    drawn();
    expect(screen.getByTestId('live-mnemonic')).toBeTruthy();
    expect(shell.told).toEqual([true]);
  });
});

describe('a phrase or key being typed (onboarding)', () => {
  it('is not asked for by the first screen or by a new wallet with no 25th word', () => {
    render(<LiveOnboarding />);
    clickText('Create new wallet');
    expect(shell.told).toEqual([]);
  });

  it('holds while a 25th word can be typed for a new wallet', () => {
    render(<LiveOnboarding />);
    clickText('Create new wallet');
    click('live-create-passphrase-optin');
    expect(secure()).toBe(true);
    click('live-create-passphrase-optin');
    letGo();
    click('live-create-passphrase-optin');
    expect(secure()).toBe(true);
    clickText('Back');
    letGo();
  });

  it('holds on the recovery phrase form, until Back', () => {
    render(<LiveOnboarding />);
    clickText('Import recovery phrase');
    expect(secure()).toBe(true);
    clickText('Back');
    letGo();
  });

  it('holds on the private key form, until Back', () => {
    render(<LiveOnboarding />);
    click('live-choose-pk');
    expect(secure()).toBe(true);
    clickText('Back');
    letGo();
  });

  it('holds on the Monero words form, until it is taken away', () => {
    const view = render(<LiveImportMonero onBack={() => undefined} onImported={() => undefined} />);
    expect(secure()).toBe(true);
    view.unmount();
    letGo();
  });
});

describe('the recovery code', () => {
  const signedIn = (more = {}) =>
    useLiveStore.setState({
      appPasswordSet: true,
      recoveryCodeSet: true,
      createRecoveryCode: async () => ({ ok: true as const, code: CODE }),
      cancelRestore: () => undefined,
      ...more,
    });
  const make = async () => {
    click('live-rec-code-open');
    expect(shell.told).toEqual([]);
    type('live-rec-code-pw', 'some password');
    click('live-rec-code-create');
    await settle();
  };

  it('is drawn only once the window is secure, and let go on Done', async () => {
    shell.slow = true;
    signedIn();
    render(<RecoverySettings />);
    await make();
    expect(shell.told).toEqual([true]);
    expect(page()).not.toContain(CODE);
    shell.answer();
    await settle();
    expect(screen.getByTestId('live-rec-code-value').textContent).toBe(CODE);
    click('live-rec-code-saved');
    click('live-rec-code-done');
    letGo();
  });

  it('is let go where its panel is closed again', async () => {
    signedIn();
    render(<RecoverySettings />);
    await make();
    expect(secure()).toBe(true);
    click('live-rec-code-open');
    letGo();
  });

  it('holds while it is typed to open the locked app, until Back', () => {
    signedIn();
    render(<AppRecoverPanel onBack={() => undefined} />);
    expect(shell.told).toEqual([]);
    click('live-recover-use-code');
    expect(secure()).toBe(true);
    click('live-recover-code-back');
    letGo();
  });

  it('holds while it is typed in a restore, not while the app password is', async () => {
    signedIn({
      readBackupFile: async () => ({
        ok: true as const,
        preview: {
          createdAt: '2026-08-26T10:00:00.000Z',
          wallets: [
            { id: 'w-1', name: 'My savings', network: 'mainnet', createdAt: 1, active: false, kind: 'seed' as const, address: 'E1', passwordless: false, family: 'utxo' as const },
          ],
          losing: [],
          gaining: [],
          alreadyHere: [],
          canMerge: false,
          bringsMore: false,
          deviceEmpty: true,
          hasAppPassword: true,
          hasRecoveryCode: true,
          records: 'some' as const,
        },
      }),
    });
    render(<RecoverySettings />);
    click('live-rec-restore-open');
    const file = new File(['{}'], 'backup.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => '{}' });
    fireEvent.change(screen.getByTestId('live-rec-restore-file'), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByTestId('live-rec-restore-pw')).toBeTruthy());
    type('live-rec-restore-pw', 'file password');
    click('live-rec-restore-read');
    await waitFor(() => expect(screen.getByTestId('live-rec-restore-app-pw')).toBeTruthy());
    expect(shell.told).toEqual([]);

    click('live-rec-restore-use-code');
    expect(secure()).toBe(true);
    expect(asksNoSuggestions('live-rec-restore-code')).toBe(true);
    click('live-rec-restore-use-code');
    letGo();
    click('live-rec-restore-use-code');
    expect(secure()).toBe(true);
    click('live-rec-restore-cancel');
    letGo();
  });
});

describe('what a box on a screen with a secret asks of the keyboard', () => {
  it('asks for no suggestions where a phrase, a key or the recovery code is typed', () => {
    render(<LiveOnboarding />);
    clickText('Import recovery phrase');
    expect(asksNoSuggestions('live-import-input')).toBe(true);
    clickText('Back');
    click('live-choose-pk');
    expect(asksNoSuggestions('live-pk-input')).toBe(true);
    cleanup();
    render(<LiveImportMonero onBack={() => undefined} onImported={() => undefined} />);
    expect(asksNoSuggestions('live-xmr-import-words')).toBe(true);
    cleanup();
    useLiveStore.setState({ recoveryCodeSet: true, cancelRestore: () => undefined });
    render(<AppRecoverPanel onBack={() => undefined} />);
    click('live-recover-use-code');
    expect(asksNoSuggestions('live-recover-code-input')).toBe(true);
  });

  // A box that asks for none is given a keyboard that may type Latin letters alone.
  it("does not ask for none over a wallet's name, so that it can be typed in any script", () => {
    const asked: Record<string, boolean> = {};
    render(<LiveOnboarding />);
    clickText('Create new wallet');
    asked['new wallet'] = asksNoSuggestions('live-wallet-name');
    clickText('Back');
    clickText('Import recovery phrase');
    asked['recovery phrase'] = asksNoSuggestions('live-wallet-name');
    clickText('Back');
    click('live-choose-pk');
    asked['private key'] = asksNoSuggestions('live-wallet-name');
    cleanup();
    render(<LiveImportMonero onBack={() => undefined} onImported={() => undefined} />);
    asked['Monero words'] = asksNoSuggestions('live-xmr-import-name');
    expect(asked).toEqual({ 'new wallet': false, 'recovery phrase': false, 'private key': false, 'Monero words': false });
  });
});
