/**
 * @vitest-environment jsdom
 *
 * THE FORCED APP-PASSWORD SETUP SCREEN (the app-password design notes §12).
 *
 * The screen a user meets when a wallet on this device opens with NO password
 * and there is no app password to protect it with. It is the only screen in the
 * wallet with no way out but forward, so most of what is asserted here is what
 * it must NOT have: no skip, no cancel, no Escape, no route to any other screen.
 *
 * And the thing that makes forcing defensible: the backup is offered BEFORE the
 * password is taken, it works with nothing typed, it names exactly the wallets
 * whose phrase stops being reachable, and it comes back to the setup step.
 *
 * The wallet service is stubbed (this screen talks to no chain) and the store's
 * actions are replaced per test and restored after, because the store is a
 * module singleton.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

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
      return true;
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
      return false;
    }
    async appPasswordRequired() {
      return false;
    }
    appUnlocked() {
      return false;
    }
    lockApp() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});

vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { LiveForceAppPassword } from './LiveForceAppPassword';
import { useLiveStore } from '../../store/liveStore';
import type { WalletSummary } from '../../services/chain/liveWallet';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { installReturnClosesKeyboard } from '../../services/phoneGestures';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import { privateKeyToDerived } from '../../services/chain/keys';

const state = () => useLiveStore.getState();

/** First addresses of different words: wallets of different words never share one. */
const ADDRESSES = [
  'EXfUwzGUCJp3AjmxqRVKV8DnpJhTGiuGqU',
  'EL5C8gr3BSLizPgcinprrGYaNAsA5smB7b',
  'EVf6sUdDHjMJEPKUymozVg4DwUxRk6mLnq',
  'EYZhaVizvG6eLxRDrgUemvoMBkqANCD1tt',
];

function wallet(over: Partial<WalletSummary> & { id: string }): WalletSummary {
  return {
    name: 'My Evrmore',
    network: 'mainnet',
    createdAt: 1,
    active: false,
    kind: 'seed',
    address: ADDRESSES[(Number(over.id.replace(/\D/g, '')) - 1) % ADDRESSES.length],
    passwordless: false,
    family: 'utxo',
    ...over,
  } as WalletSummary;
}

const realActions = {
  setAppPassword: state().setAppPassword,
  finishForcedAppPassword: state().finishForcedAppPassword,
  revealPasswordlessBackup: state().revealPasswordlessBackup,
};

function seed(wallets: WalletSummary[], over: Partial<ReturnType<typeof state>> = {}) {
  useLiveStore.setState({
    wallets,
    activeWalletId: wallets[0]?.id ?? null,
    phase: 'force-app-password',
    appPasswordSet: false,
    appUnlocked: false,
    error: null,
    setAppPassword: vi.fn(async () => ({
      ok: true,
      migrated: wallets.filter((w) => w.passwordless).map((w) => w.id),
      kept: [] as string[],
    })),
    // As the real one, which leaves this screen's phase: a phase left standing is a handover that was refused.
    finishForcedAppPassword: vi.fn(async () => useLiveStore.setState({ phase: 'ready' })),
    revealPasswordlessBackup: vi.fn(async (id: string) => ({
      kind: 'seed' as const,
      secret: `phrase of ${wallets.find((w) => w.id === id)?.name ?? '?'}`,
    })),
    ...over,
  });
}

/** One passwordless wallet, nothing else. */
function single() {
  seed([wallet({ id: 'w-1', name: 'Open Wallet', passwordless: true, active: true })]);
}

/** TWO with no password and TWO with their own: a mixed install. */
function mixed() {
  seed([
    wallet({ id: 'w-1', name: 'Open One', passwordless: true, active: true }),
    wallet({ id: 'w-2', name: 'Guarded One' }),
    wallet({ id: 'w-3', name: 'Open Two', passwordless: true }),
    wallet({ id: 'w-4', name: 'Guarded Two' }),
  ]);
}

const text = () => screen.getByTestId('live-force-app-password').textContent ?? '';

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
});

afterEach(() => {
  useLiveStore.setState({ ...realActions, wallets: [], activeWalletId: null, error: null });
  cleanup();
});

// ---------------------------------------------------------------------------
// What it says
// ---------------------------------------------------------------------------

describe('the blocking screen', () => {
  it('explains what is wrong, what it costs, and what fixes it', async () => {
    single();
    render(<LiveForceAppPassword />);
    const body = text();
    expect(body).toMatch(/opens with no password at all/i);
    expect(body).toMatch(/anyone who can use this computer/i);
    expect(body).toMatch(/spend from it/i);
    expect(body).toMatch(/An app password fixes that/i);
    // The existing sentences from the Settings setup screen, verbatim in meaning.
    expect(body).toMatch(/can only be restored from their recovery phrases/i);
    expect(body).toMatch(/You can change it later in Settings, but you cannot take it off again\./);
    expect(body).not.toMatch(/not supported|this release/i);
  });

  it('counts correctly for ONE wallet and for the mixed install', async () => {
    single();
    render(<LiveForceAppPassword />);
    expect(text()).toMatch(/Your wallet opens with no password at all/i);
    expect(text()).not.toMatch(/of your/i);
    cleanup();

    mixed();
    render(<LiveForceAppPassword />);
    // Two of four, not "your wallet".
    expect(text()).toMatch(/Two of your four wallets open with no password at all/i);
    expect(text()).toMatch(/Open One and Open Two/);
    // And it says the guarded ones are not being changed.
    expect(text()).toMatch(/Two wallets already have their own passwords and are not changed here/i);
    expect(text()).not.toMatch(/Guarded One/);
  });

  it('says "Both" of two wallets, never "All two"', () => {
    seed([
      wallet({ id: 'w-1', name: 'Wallet 1', passwordless: true, active: true }),
      wallet({ id: 'w-2', name: 'Wallet 2', passwordless: true }),
    ]);
    render(<LiveForceAppPassword />);
    expect(text()).toMatch(/Both of your wallets open with no password at all\./);
    expect(text()).not.toMatch(/All two/i);
    cleanup();

    seed(['w-1', 'w-2', 'w-3'].map((id) => wallet({ id, name: id, passwordless: true })));
    render(<LiveForceAppPassword />);
    expect(text()).toMatch(/All three of your wallets open with no password at all\./);
  });

  it('says what it is doing while the password is being set, which takes seconds on a phone', async () => {
    let done: () => void = () => {};
    single();
    useLiveStore.setState({
      setAppPassword: vi.fn(
        () => new Promise<{ ok: boolean; migrated: string[]; kept: string[] }>((resolve) => {
          done = () => resolve({ ok: true, migrated: ['w-1'], kept: [] });
        }),
      ),
    });
    render(<LiveForceAppPassword />);
    expect(screen.queryByTestId('live-force-app-pw-busy')).toBeNull();
    fireEvent.change(screen.getByTestId('live-force-app-pw-new'), { target: { value: 'a long enough password' } });
    fireEvent.change(screen.getByTestId('live-force-app-pw-confirm'), { target: { value: 'a long enough password' } });
    fireEvent.click(screen.getByTestId('live-force-app-pw-submit'));
    await waitFor(() => expect(screen.getByTestId('live-force-app-pw-busy')).toHaveTextContent(/Encrypting your wallet with this password/));
    done();
    await waitFor(() => expect(state().finishForcedAppPassword).toHaveBeenCalled());
  });

  it('uses no em-dash anywhere', () => {
    mixed();
    render(<LiveForceAppPassword />);
    expect(text()).not.toContain('—');
  });
});

// ---------------------------------------------------------------------------
// Forced means forced
// ---------------------------------------------------------------------------

describe('there is no way around it', () => {
  it('offers no skip, no cancel, no "later" and no close', () => {
    mixed();
    render(<LiveForceAppPassword />);
    for (const label of [/skip/i, /^cancel$/i, /later/i, /^close$/i, /not now/i, /remind/i]) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }
    // Exactly one submit, and it is the password.
    expect(screen.getByTestId('live-force-app-pw-submit')).toBeTruthy();
  });

  it('Escape does nothing: the screen is still there', () => {
    single();
    render(<LiveForceAppPassword />);
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByTestId('live-force-app-password')).toBeTruthy();
    expect(state().phase).toBe('force-app-password');
  });

  it('refuses a password that is too short, or that does not match, without calling the store', async () => {
    single();
    render(<LiveForceAppPassword />);
    const submit = screen.getByTestId('live-force-app-pw-submit');

    fireEvent.change(screen.getByTestId('live-force-app-pw-new'), { target: { value: 'short' } });
    fireEvent.click(submit);
    await waitFor(() => expect(screen.getByTestId('live-force-app-pw-error').textContent).toMatch(/at least/i));
    expect(state().setAppPassword).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('live-force-app-pw-new'), {
      target: { value: 'a long enough password' },
    });
    fireEvent.change(screen.getByTestId('live-force-app-pw-confirm'), {
      target: { value: 'a different password' },
    });
    fireEvent.click(submit);
    await waitFor(() => expect(screen.getByTestId('live-force-app-pw-error').textContent).toMatch(/do not match/i));
    expect(state().setAppPassword).not.toHaveBeenCalled();
  });

  it('stays put and says why when the store refuses', async () => {
    single();
    useLiveStore.setState({
      setAppPassword: vi.fn(async () => ({
        ok: false,
        error: 'Another window changed your wallets. Nothing was changed, please try again.',
        migrated: [],
        kept: [],
      })),
    });
    render(<LiveForceAppPassword />);
    fireEvent.change(screen.getByTestId('live-force-app-pw-new'), { target: { value: 'a long enough password' } });
    fireEvent.change(screen.getByTestId('live-force-app-pw-confirm'), { target: { value: 'a long enough password' } });
    fireEvent.click(screen.getByTestId('live-force-app-pw-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('live-force-app-pw-error').textContent).toMatch(/Nothing was changed/i),
    );
    expect(screen.getByTestId('live-force-app-password')).toBeTruthy();
    expect(state().finishForcedAppPassword).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The backup, offered before it is taken away
// ---------------------------------------------------------------------------

describe('show my recovery phrase first', () => {
  it('reveals with NO password and comes back to the setup step', async () => {
    single();
    render(<LiveForceAppPassword />);
    expect(screen.getByTestId('live-force-app-password-reveal-0').textContent).toMatch(
      /Show my recovery phrase first/i,
    );

    fireEvent.click(screen.getByTestId('live-force-app-password-reveal-0'));
    // No password field anywhere in the reveal: there is nothing to ask for yet.
    await waitFor(() => expect(screen.getByTestId('live-reveal-output').textContent).toBe('phrase of Open Wallet'));
    expect(screen.queryByTestId('live-reveal-password')).toBeNull();
    // The SAME warning the wallet's own reveal screen has always carried.
    expect(screen.getByTestId('live-reveal-modal').textContent).toMatch(/Never share this/i);

    fireEvent.click(screen.getByTestId('live-reveal-hide'));
    await waitFor(() => expect(screen.queryByTestId('live-reveal-modal')).toBeNull());
    // Back on the setup step, with the password still to set.
    expect(screen.getByTestId('live-force-app-pw-submit')).toBeTruthy();
    expect(state().phase).toBe('force-app-password');
  });

  it('stays reachable while the password is being typed', async () => {
    single();
    render(<LiveForceAppPassword />);
    fireEvent.change(screen.getByTestId('live-force-app-pw-new'), { target: { value: 'a long enough password' } });
    // The offer is not a step that gets consumed: it is still right there.
    expect(screen.getByTestId('live-force-app-password-reveal-0')).toBeTruthy();
    fireEvent.click(screen.getByTestId('live-force-app-password-reveal-0'));
    await waitFor(() => expect(screen.getByTestId('live-reveal-output')).toBeTruthy());
  });

  it('offers exactly the passwordless wallets, and never one whose password was not typed', async () => {
    mixed();
    render(<LiveForceAppPassword />);
    const buttons = screen.getAllByTestId(/^live-force-app-password-reveal-/);
    expect(buttons).toHaveLength(2);
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Open One: show recovery phrase',
      'Open Two: show recovery phrase',
    ]);
    // Nothing anywhere offers to show a guarded wallet's phrase.
    expect(text()).not.toMatch(/Guarded One: show/);

    fireEvent.click(buttons[1]);
    await waitFor(() => expect(screen.getByTestId('live-reveal-output').textContent).toBe('phrase of Open Two'));
    expect(state().revealPasswordlessBackup).toHaveBeenCalledWith('w-3');
  });

  it('says PRIVATE KEY for an imported-key wallet, which has no recovery phrase', async () => {
    seed([wallet({ id: 'w-1', name: 'Satori Key', passwordless: true, kind: 'pk', active: true })]);
    render(<LiveForceAppPassword />);
    expect(screen.getByTestId('live-force-app-password-reveal-0').textContent).toMatch(
      /Show my private key first/i,
    );
    expect(text()).toMatch(/see the private key of this wallet without typing anything/i);
    expect(text()).not.toMatch(/see the recovery phrase of this wallet/i);
  });

  // A single key has no recovery phrase: the two sentences that say what the backup is name the
  // key too where one is listed, and nowhere else.
  const unchanged = () => /Nothing about your coins, addresses[^.]*\./.exec(text())?.[0];
  const restoredFrom = () => /can only be restored from their [^.]*\./.exec(text())?.[0];
  const phrase = (n: number) => wallet({ id: `w-${n}`, name: `Wallet ${n}`, passwordless: true });
  const key = (n: number) => wallet({ id: `w-${n}`, name: `Key ${n}`, kind: 'pk', passwordless: true });

  it.each([
    ['one phrase', [phrase(1)], 'addresses or recovery phrase', 'recovery phrases'],
    ['two phrases', [phrase(1), phrase(2)], 'addresses or recovery phrases', 'recovery phrases'],
    ['a phrase and a single key', [phrase(1), key(2)], 'addresses, recovery phrase or private key', 'recovery phrases or private keys'],
    ['a single key alone', [key(1)], 'addresses or private key', 'private keys'],
    // The key has a password of its own, so it is not listed and not spoken of.
    ['a phrase beside a key that is not listed', [phrase(1), { ...key(2), passwordless: false }], 'addresses or recovery phrase', 'recovery phrases'],
  ])('names what is listed, with %s', (_case, wallets, what, from) => {
    seed(wallets);
    render(<LiveForceAppPassword />);
    expect(unchanged()).toBe(`Nothing about your coins, ${what} changes.`);
    expect(restoredFrom()).toBe(`can only be restored from their ${from}.`);
  });
});

// ---------------------------------------------------------------------------
// What the user is told afterwards
// ---------------------------------------------------------------------------

describe('after the password is set', () => {
  async function setIt() {
    fireEvent.change(screen.getByTestId('live-force-app-pw-new'), { target: { value: 'a long enough password' } });
    fireEvent.change(screen.getByTestId('live-force-app-pw-confirm'), { target: { value: 'a long enough password' } });
    fireEvent.click(screen.getByTestId('live-force-app-pw-submit'));
  }

  it('a single-wallet install goes straight in with no extra step', async () => {
    single();
    render(<LiveForceAppPassword />);
    await setIt();
    await waitFor(() => expect(state().finishForcedAppPassword).toHaveBeenCalled());
    expect(screen.queryByTestId('live-force-app-password-done')).toBeNull();
  });

  it('THE MIXED INSTALL IS TOLD PLAINLY WHAT IT NOW HAS TO REMEMBER', async () => {
    mixed();
    render(<LiveForceAppPassword />);
    await setIt();
    await waitFor(() => expect(screen.getByTestId('live-force-app-password-done')).toBeTruthy());

    expect(screen.getByTestId('live-force-app-password-protected').textContent).toMatch(
      /Two wallets are protected by it now: Open One and Open Two\./,
    );
    const still = screen.getByTestId('live-force-app-password-still-own').textContent ?? '';
    expect(still).toMatch(/Two wallets still have their own password: Guarded One and Guarded Two\./);
    expect(still).toMatch(/To move one to your app password too, enter your app password first, then open that wallet\./i);
    // MORE to remember, not less, and said before they meet it at a lock screen.
    const both = screen.getByTestId('live-force-app-password-both').textContent ?? '';
    expect(both).toMatch(/you need both/i);
    // And the property that makes forcing safe, stated where it matters.
    expect(both).toMatch(/Forgetting the app password does not lock you out of those wallets/i);

    // Nothing has opened yet: Continue is the door.
    expect(state().finishForcedAppPassword).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('live-force-app-password-continue'));
    await waitFor(() => expect(state().finishForcedAppPassword).toHaveBeenCalled());
  });

  it('speaks of one password for one wallet with a password of its own, and of "those" for two', async () => {
    seed([
      wallet({ id: 'w-1', name: 'Open One', passwordless: true, active: true }),
      wallet({ id: 'w-2', name: 'Guarded One' }),
    ]);
    render(<LiveForceAppPassword />);
    await setIt();
    await waitFor(() => expect(screen.getByTestId('live-force-app-password-both')).toBeTruthy());
    expect(screen.getByTestId('live-force-app-password-both').textContent).toMatch(/and that password for that wallet\. /);
    expect(screen.getByTestId('live-force-app-password-still-own').textContent).toMatch(
      /To move it to your app password too, enter your app password first, then open it\./,
    );
    cleanup();

    mixed();
    render(<LiveForceAppPassword />);
    await setIt();
    await waitFor(() => expect(screen.getByTestId('live-force-app-password-both')).toBeTruthy());
    expect(screen.getByTestId('live-force-app-password-both').textContent).toMatch(/and those passwords for those wallets\. /);
  });

  it('names a wallet that could not be moved rather than pretending it was', async () => {
    seed(
      [
        wallet({ id: 'w-1', name: 'Open One', passwordless: true, active: true }),
        wallet({ id: 'w-2', name: 'Stuck', passwordless: true }),
      ],
      {
        setAppPassword: vi.fn(async () => ({
          ok: true,
          migrated: ['w-1'],
          kept: ['w-2'],
        })),
      },
    );
    render(<LiveForceAppPassword />);
    await setIt();
    await waitFor(() => expect(screen.getByTestId('live-force-app-password-kept')).toBeTruthy());
    expect(screen.getByTestId('live-force-app-password-kept').textContent).toMatch(
      /"Stuck" could not be moved and still opens with no password/,
    );
  });
});

// ---------------------------------------------------------------------------
// A wallet and its copies on other chains are one wallet
// ---------------------------------------------------------------------------

describe('wallets are counted by their words or key, not by entry', () => {
  // Two phrases of BIP39's own test vectors: each one's first address on Evrmore and on Ravencoin,
  // which pay to the same key (services/chain/siblings.ts).
  const LETTER = { evrmore: 'EWEUJKE86ckaDtogr2HMirk9hDdjGvWeqP', ravencoin: 'RNMktFGuGVGEJba2WMGxpF6PgqbCT7Ajp6' };
  const ABANDON = { evrmore: 'EMc6LdHEHRtTLRZgPQEJoEtUonJbX2D9Ew', ravencoin: 'RDjNvZL1TJQ7R8L23jDutdEioQG4eTC38V' };

  /** A wallet of words and the copy the move from Magic makes beside it. */
  function withCopy(n: number, name: string, words: typeof LETTER, over: Partial<WalletSummary> = {}): WalletSummary[] {
    return [
      wallet({ id: `w-${n}`, name, address: words.evrmore, passwordless: true, ...over }),
      wallet({ id: `w-${n + 1}`, name: `${name} (Ravencoin)`, network: 'ravencoin-mainnet', address: words.ravencoin, passwordless: true, ...over }),
    ];
  }
  const buttons = () => screen.getAllByTestId(/^live-force-app-password-reveal-\d+$/).map((b) => b.textContent);
  const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
  /** What the sheet of the i-th button says it is showing. The sheet is closed again. */
  const sheet = async (i: number) => {
    fireEvent.click(screen.getByTestId(`live-force-app-password-reveal-${i}`));
    const hide = await screen.findByRole('button', { name: 'Hide' });
    const said = screen.getByText(/Write it down before you set the app password/).textContent;
    fireEvent.click(hide);
    return said?.replace(' Write it down before you set the app password.', '');
  };
  const setIt = async () => {
    fireEvent.change(screen.getByTestId('live-force-app-pw-new'), { target: { value: 'a long enough password' } });
    fireEvent.change(screen.getByTestId('live-force-app-pw-confirm'), { target: { value: 'a long enough password' } });
    fireEvent.click(screen.getByTestId('live-force-app-pw-submit'));
  };
  const said = (part: string) => screen.getByTestId(`live-force-app-password-${part}`).textContent;

  it('two wallets of words with their Ravencoin copies are two wallets, each with one backup to show', async () => {
    seed([...withCopy(1, 'Wallet 1', LETTER), ...withCopy(3, 'Wallet 2', ABANDON)]);
    render(<LiveForceAppPassword />);
    expect(text()).toMatch(/Both of your wallets open with no password at all\./);
    expect(text()).toMatch(/Wallets with no password: Wallet 1 and Wallet 2\./);
    expect(text()).not.toMatch(/Ravencoin|four/i);
    expect(buttons()).toEqual(['Wallet 1: show recovery phrase', 'Wallet 2: show recovery phrase']);
    // The second button shows the second wallet's own words.
    fireEvent.click(screen.getByTestId('live-force-app-password-reveal-1'));
    await waitFor(() => expect(state().revealPasswordlessBackup).toHaveBeenCalledWith('w-3'));
    expect(await screen.findByText(/Recovery phrase of "Wallet 2"/)).toBeTruthy();
    cleanup();

    // The summary after the password is set counts the same way.
    seed([...withCopy(1, 'Wallet 1', LETTER), ...withCopy(3, 'Wallet 2', ABANDON)]);
    render(<LiveForceAppPassword />);
    await setIt();
    await waitFor(() =>
      expect(screen.getByTestId('live-force-app-password-protected')).toHaveTextContent(
        'Two wallets are protected by it now: Wallet 1 and Wallet 2.',
      ),
    );
    expect(screen.getByTestId('live-force-app-password-done').textContent).not.toMatch(/Ravencoin|Four/i);
  });

  it('one wallet with its copy is one wallet, and goes straight in once the password is set', async () => {
    seed(withCopy(1, 'Wallet 1', LETTER));
    render(<LiveForceAppPassword />);
    expect(text()).toMatch(/Your wallet opens with no password at all\./);
    expect(text()).toMatch(/Wallet with no password: Wallet 1\./);
    expect(buttons()).toEqual(['Show my recovery phrase first']);
    await setIt();
    await waitFor(() => expect(state().finishForcedAppPassword).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('live-force-app-password-done')).toBeNull();
  });

  it('two phrases of the same name stay two, each with its own words to show', async () => {
    seed([...withCopy(1, 'Main', LETTER), ...withCopy(3, 'Main', ABANDON)]);
    render(<LiveForceAppPassword />);
    expect(text()).toMatch(/Both of your wallets open with no password at all\./);
    expect(buttons()).toEqual(['Main (EWEUJK…WeqP): show recovery phrase', 'Main (EMc6Ld…D9Ew): show recovery phrase']);
    fireEvent.click(screen.getByTestId('live-force-app-password-reveal-0'));
    await waitFor(() => expect(state().revealPasswordlessBackup).toHaveBeenCalledWith('w-1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Hide' }));
    fireEvent.click(screen.getByTestId('live-force-app-password-reveal-1'));
    await waitFor(() => expect(state().revealPasswordlessBackup).toHaveBeenCalledWith('w-3'));
  });

  // Two keys made up for tests: each one's address on Evrmore and on Ravencoin.
  const keyOn = (first: number, step: number) => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => first + step * i);
    return {
      evrmore: privateKeyToDerived(key, EVRMORE_MAINNET, true).address,
      ravencoin: privateKeyToDerived(key, RAVENCOIN_MAINNET, true).address,
    };
  };

  it('one phrase and one single key from Magic, each with its Ravencoin entry, are two wallets', async () => {
    seed([...withCopy(1, 'Wallet 1', LETTER), ...withCopy(3, 'Key', keyOn(0x51, 3), { kind: 'pk' })]);
    render(<LiveForceAppPassword />);
    expect(text()).toMatch(/Both of your wallets open with no password at all\./);
    expect(buttons()).toEqual(['Wallet 1: show recovery phrase', 'Key: show private key']);
    fireEvent.click(screen.getByTestId('live-force-app-password-reveal-1'));
    await waitFor(() => expect(state().revealPasswordlessBackup).toHaveBeenCalledWith('w-3'));
  });

  it('a single key on Evrmore and the same key on Ravencoin are one wallet, whatever the two are named', () => {
    const [evrmore, ravencoin] = withCopy(1, 'Key', keyOn(0x51, 3), { kind: 'pk' });
    seed([evrmore, { ...ravencoin, name: 'Renamed since' }]);
    render(<LiveForceAppPassword />);
    expect(text()).toMatch(/Your wallet opens with no password at all\./);
    expect(buttons()).toEqual(['Show my private key first']);
  });

  it('two different single keys stay two, though named alike, and so do keys whose addresses cannot tell', () => {
    const evm = (n: number, address: string) =>
      wallet({ id: `w-${n}`, name: 'Key', kind: 'pk', network: 'evm', family: 'evm', address, passwordless: true });
    seed([
      ...withCopy(1, 'Key', keyOn(0x51, 3), { kind: 'pk' }),
      ...withCopy(3, 'Key', keyOn(0x17, 5), { kind: 'pk' }),
      evm(5, '0x3e27BD2d6aA596E118b2fBb12A381513Ac044841'),
      evm(6, '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'),
    ]);
    render(<LiveForceAppPassword />);
    expect(text()).toMatch(/All four of your wallets open with no password at all\./);
    expect(buttons()).toEqual(
      [keyOn(0x51, 3).evrmore, keyOn(0x17, 5).evrmore, '0x3e27BD2d6aA596E118b2fBb12A381513Ac044841', '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'].map(
        (address) => `Key (${short(address)}): show private key`,
      ),
    );
  });

  it('a phrase and the single key at that phrase\'s first address are two wallets', () => {
    seed([
      ...withCopy(1, 'Wallet 1', LETTER),
      wallet({ id: 'w-3', name: 'Wallet 1', kind: 'pk', address: LETTER.evrmore, passwordless: true }),
    ]);
    render(<LiveForceAppPassword />);
    expect(text()).toMatch(/Both of your wallets open with no password at all\./);
    // One address for both: what tells them apart is what each button shows.
    expect(buttons()).toEqual(['Wallet 1 (EWEUJK…WeqP): show recovery phrase', 'Wallet 1 (EWEUJK…WeqP): show private key']);
    cleanup();

    // Where the addresses cannot tell (EVM), a key listed before a phrase named like it stays its own.
    const evm = (n: number, kind: 'pk' | 'seed', address: string) =>
      wallet({ id: `w-${n}`, name: 'Main', kind, network: 'evm', family: 'evm', address, passwordless: true });
    seed([evm(1, 'pk', '0x3e27BD2d6aA596E118b2fBb12A381513Ac044841'), evm(2, 'seed', '0x9858EfFD232B4033E47d90003D41EC34EcaEda94')]);
    render(<LiveForceAppPassword />);
    expect(buttons()).toEqual(['Main (0x3e27…4841): show private key', 'Main (0x9858…da94): show recovery phrase']);
  });

  it('a single key is a wallet of its own, whatever it is named', () => {
    seed([
      ...withCopy(1, 'Wallet 1', LETTER),
      wallet({ id: 'w-3', name: 'Wallet 1', kind: 'pk', passwordless: true }),
      // Monero from its own 25 words: of no other wallet's words either.
      { ...wallet({ id: 'w-4', name: 'Wallet 1', passwordless: true, family: 'monero' }), moneroKeySource: 'words' } as WalletSummary,
    ]);
    render(<LiveForceAppPassword />);
    expect(text()).toMatch(/All three of your wallets open with no password at all\./);
    expect(buttons()).toEqual([
      'Wallet 1 (EWEUJK…WeqP): show recovery phrase',
      // The two made here stand at the list's made-up addresses.
      `Wallet 1 (${short(ADDRESSES[2])}): show private key`,
      `Wallet 1 (${short(ADDRESSES[3])}): show recovery phrase`,
    ]);
    expect(text()).toMatch(/recovery phrase or private key/);
  });

  // The old version let two wallets have one name. Two buttons and two sheets then read alike, and a person
  // could write one phrase down twice and never have the other.
  it('tells two listed wallets of one name apart by their address, on the button and on the sheet', async () => {
    const key = keyOn(0x51, 3);
    seed([...withCopy(1, 'Wallet 5', LETTER), ...withCopy(3, 'Wallet 5', key, { kind: 'pk' }), ...withCopy(5, 'Savings', ABANDON)]);
    render(<LiveForceAppPassword />);
    expect(buttons()).toEqual([
      'Wallet 5 (EWEUJK…WeqP): show recovery phrase',
      `Wallet 5 (${short(key.evrmore)}): show private key`,
      'Savings: show recovery phrase',
    ]);
    expect(await sheet(0)).toBe('Recovery phrase of "Wallet 5" (EWEUJK…WeqP).');
    expect(await sheet(1)).toBe(`Private key of "Wallet 5" (${short(key.evrmore)}).`);
    expect(await sheet(2)).toBe('Recovery phrase of "Savings".');
  });

  it('where only the Ravencoin entry opens with no password it names the wallet, and the Evrmore one names its own password, told apart from a namesake', async () => {
    const [evrmore, ravencoin] = withCopy(3, 'Main', ABANDON);
    seed([...withCopy(1, 'Main', LETTER), { ...evrmore, passwordless: false }, ravencoin]);
    render(<LiveForceAppPassword />);
    expect(buttons()).toEqual(['Main (EWEUJK…WeqP): show recovery phrase', 'Main (Ravencoin): show recovery phrase']);
    expect(said('wallets')).toBe(
      'Wallets with no password: Main (EWEUJK…WeqP) and Main (Ravencoin). "Main" (EMc6Ld…D9Ew) already has its own password and is not changed here.',
    );
    expect(await sheet(1)).toBe('Recovery phrase of "Main (Ravencoin)".');
    expect(state().revealPasswordlessBackup).toHaveBeenLastCalledWith('w-4');
    await setIt();
    await screen.findByTestId('live-force-app-password-done');
    expect(said('protected')).toBe('Two wallets are protected by it now: Main (EWEUJK…WeqP) and Main (Ravencoin).');
    expect(said('still-own')).toContain('"Main" (EMc6Ld…D9Ew) still has its own password.');
  });

  it('a name a wallet shares only with its own Ravencoin entry shows no address', async () => {
    const [evrmore, ravencoin] = withCopy(1, 'Main', LETTER);
    seed([evrmore, { ...ravencoin, name: 'Main' }, ...withCopy(3, 'Savings', ABANDON)]);
    render(<LiveForceAppPassword />);
    expect(buttons()).toEqual(['Main: show recovery phrase', 'Savings: show recovery phrase']);
    expect(await sheet(0)).toBe('Recovery phrase of "Main".');
  });

  it('a name shared with a wallet that is not listed shows its address too, on the button and on the sheet', async () => {
    seed([...withCopy(1, 'Main', LETTER), ...withCopy(3, 'Main', ABANDON, { passwordless: false }), wallet({ id: 'w-5', name: 'Savings', passwordless: true })]);
    render(<LiveForceAppPassword />);
    expect(buttons()).toEqual(['Main (EWEUJK…WeqP): show recovery phrase', 'Savings: show recovery phrase']);
    expect(await sheet(0)).toBe('Recovery phrase of "Main" (EWEUJK…WeqP).');
  });

  it('a wallet whose address is not known yet stands with its name alone, no empty brackets', () => {
    seed([...withCopy(1, 'Main', LETTER), wallet({ id: 'w-3', name: 'Main', kind: 'pk', address: '', passwordless: true })]);
    render(<LiveForceAppPassword />);
    expect(buttons()).toEqual(['Main (EWEUJK…WeqP): show recovery phrase', 'Main: show private key']);
  });

  it('a wallet whose every entry has a password of its own is counted once among those not changed', () => {
    seed([...withCopy(1, 'Guarded', LETTER, { passwordless: false }), ...withCopy(3, 'Open', ABANDON)]);
    render(<LiveForceAppPassword />);
    expect(text()).toMatch(/One of your two wallets opens with no password at all\./);
    expect(text()).toMatch(/"Guarded" already has its own password and is not changed here\./);
    expect(buttons()).toEqual(['Show my recovery phrase first']);
  });

  it('names the one entry of a wallet that could not be moved, and does not call that wallet protected', async () => {
    seed([...withCopy(1, 'Wallet 1', LETTER), ...withCopy(3, 'Wallet 2', ABANDON)], {
      setAppPassword: vi.fn(async () => ({
        ok: true,
        migrated: ['w-1', 'w-3', 'w-4'],
        kept: ['w-2'],
      })),
    });
    render(<LiveForceAppPassword />);
    await setIt();
    await waitFor(() => expect(screen.getByTestId('live-force-app-password-kept')).toBeTruthy());
    expect(screen.getByTestId('live-force-app-password-protected')).toHaveTextContent(/^"Wallet 2" is protected by it now\.$/);
    expect(screen.getByTestId('live-force-app-password-kept')).toHaveTextContent(
      '"Wallet 1 (Ravencoin)" could not be moved and still opens with no password.',
    );
  });

  // One name twice on this screen reads as a fault, and says nothing of which wallet is meant: in one sentence,
  // or in two that then seem to contradict each other. A name two of its wallets have never stands bare.
  /** The password is set, and the move could not take the entries `kept`. */
  const afterTheMove = async (wallets: WalletSummary[], kept: string[] = []) => {
    const migrated = wallets.filter((w) => w.passwordless && !kept.includes(w.id)).map((w) => w.id);
    seed(wallets, { setAppPassword: vi.fn(async () => ({ ok: true, migrated, kept })) });
    render(<LiveForceAppPassword />);
    await setIt();
    await screen.findByTestId('live-force-app-password-done');
  };
  /** A wallet that opens with nothing and one that keeps its own password, both "Wallet 5". */
  const oneOfEach = () => [...withCopy(1, 'Wallet 5', LETTER), ...withCopy(3, 'Wallet 5', ABANDON, { passwordless: false })];

  it('the sentence above the card tells two wallets of one name apart, and no other name', () => {
    seed([...withCopy(1, 'Wallet 5', LETTER), ...withCopy(3, 'Wallet 5', ABANDON), wallet({ id: 'w-5', name: 'Savings', passwordless: true })]);
    render(<LiveForceAppPassword />);
    expect(said('wallets')).toBe('Wallets with no password: Wallet 5 (EWEUJK…WeqP), Wallet 5 (EMc6Ld…D9Ew) and Savings.');
  });

  it('above the card: a wallet that keeps its own password and its namesake each show their address', () => {
    seed(oneOfEach());
    render(<LiveForceAppPassword />);
    expect(said('wallets')).toBe(
      'Wallet with no password: Wallet 5 (EWEUJK…WeqP). "Wallet 5" (EMc6Ld…D9Ew) already has its own password and is not changed here.',
    );
  });

  it('after the password: the one protected and its namesake that keeps its own password each show their address', async () => {
    await afterTheMove(oneOfEach());
    expect(said('protected')).toBe('"Wallet 5" (EWEUJK…WeqP) is protected by it now.');
    expect(said('still-own')).toContain('"Wallet 5" (EMc6Ld…D9Ew) still has its own password.');
  });

  it('after the password: of two wallets of one name, the one that moved and the one that did not each show their address', async () => {
    await afterTheMove([...withCopy(1, 'Wallet 5', LETTER), ...withCopy(3, 'Wallet 5', ABANDON)], ['w-1']);
    expect(said('protected')).toBe('"Wallet 5" (EMc6Ld…D9Ew) is protected by it now.');
    expect(said('kept')).toContain('"Wallet 5" (EWEUJK…WeqP) could not be moved and still opens with no password.');
  });

  it('after the password: the wallets said to be protected are told apart where two have one name', async () => {
    await afterTheMove([...withCopy(1, 'Wallet 5', LETTER), ...withCopy(3, 'Wallet 5', ABANDON), wallet({ id: 'w-5', name: 'Savings', passwordless: true })]);
    expect(said('protected')).toBe(
      'Three wallets are protected by it now: Wallet 5 (EWEUJK…WeqP), Wallet 5 (EMc6Ld…D9Ew) and Savings.',
    );
  });

  it('after the password: so are those that keep a password of their own', async () => {
    await afterTheMove([
      wallet({ id: 'w-1', name: 'Open', passwordless: true }),
      ...withCopy(2, 'Main', LETTER, { passwordless: false }),
      ...withCopy(4, 'Main', ABANDON, { passwordless: false }),
      wallet({ id: 'w-6', name: 'Spare' }),
    ]);
    expect(said('still-own')).toContain(
      'Three wallets still have their own password: Main (EWEUJK…WeqP), Main (EMc6Ld…D9Ew) and Spare.',
    );
  });

  it('after the password: two wallets of one name that could not be moved are told apart, each by the address its button showed', async () => {
    // It is the Ravencoin entry of each that stayed: the address is the wallet's, as on its button.
    await afterTheMove(
      [...withCopy(1, 'Wallet 5', LETTER), ...withCopy(3, 'Wallet 5', ABANDON), wallet({ id: 'w-5', name: 'Savings', passwordless: true })],
      ['w-2', 'w-4', 'w-5'],
    );
    expect(said('kept')).toContain(
      'Three wallets could not be moved and still open with no password: Wallet 5 (Ravencoin) (EWEUJK…WeqP), Wallet 5 (Ravencoin) (EMc6Ld…D9Ew) and Savings.',
    );
  });

  it("after the password: a wallet's own Ravencoin entry of the same name is not another wallet", async () => {
    const [evrmore, ravencoin] = withCopy(1, 'Main', LETTER);
    await afterTheMove([evrmore, { ...ravencoin, name: 'Main' }], ['w-1', 'w-2']);
    expect(said('kept')).toContain('still open with no password: Main and Main.');
  });

  // One wallet as it is counted can have an entry that opens with nothing and one with a password of its own: words
  // brought in by hand under a password, and the Ravencoin entry the move from Magic made of them, with none.
  /** "Mine", with its own password, and the open "Wallet 2 (Ravencoin)" of the same words. */
  const mineAndItsCopy = (): WalletSummary[] => {
    const [evrmore, ravencoin] = withCopy(3, 'Wallet 2', ABANDON);
    return [{ ...evrmore, name: 'Mine', passwordless: false }, ravencoin];
  };
  /** The same with "Wallet 1", in the order the list has them. */
  const beside = () => {
    const [mine, copy] = mineAndItsCopy();
    return [mine, ...withCopy(1, 'Wallet 1', LETTER), copy];
  };

  it('a wallet with an entry that opens with nothing is called by that entry: in the list, on its button and sheet, and as protected', async () => {
    seed(beside());
    render(<LiveForceAppPassword />);
    expect(said('wallets')).toContain('Wallets with no password: Wallet 2 (Ravencoin) and Wallet 1.');
    expect(buttons()).toEqual(['Wallet 2 (Ravencoin): show recovery phrase', 'Wallet 1: show recovery phrase']);
    expect(await sheet(0)).toBe('Recovery phrase of "Wallet 2 (Ravencoin)".');
    expect(state().revealPasswordlessBackup).toHaveBeenLastCalledWith('w-4');
    await setIt();
    await screen.findByTestId('live-force-app-password-done');
    expect(said('protected')).toBe('Two wallets are protected by it now: Wallet 2 (Ravencoin) and Wallet 1.');
  });

  it("the address beside such a name is that entry's", () => {
    const [, namesake] = withCopy(1, 'Wallet 2', LETTER);
    seed([...mineAndItsCopy(), namesake]);
    render(<LiveForceAppPassword />);
    expect(buttons()).toEqual([
      'Wallet 2 (Ravencoin) (RDjNvZ…C38V): show recovery phrase',
      'Wallet 2 (Ravencoin) (RNMktF…Ajp6): show recovery phrase',
    ]);
  });

  it("a wallet with an entry that has its own password is said to have it, by that entry's name, before and after", async () => {
    seed(beside());
    render(<LiveForceAppPassword />);
    expect(said('wallets')).toContain('"Mine" already has its own password and is not changed here.');
    await setIt();
    await screen.findByTestId('live-force-app-password-done');
    expect(said('still-own')).toBe(
      '"Mine" still has its own password. To move it to your app password too, enter your app password first, then open it.',
    );
    expect(said('both')).toContain('Forgetting the app password does not lock you out of that wallet.');
  });

  it('it is said also where the entry listed first is the open one', () => {
    const [evrmore, ravencoin] = withCopy(1, 'Wallet 1', LETTER);
    seed([evrmore, { ...ravencoin, name: 'Kept', passwordless: false }, ...withCopy(3, 'Wallet 2', ABANDON)]);
    render(<LiveForceAppPassword />);
    expect(said('wallets')).toBe(
      'Wallets with no password: Wallet 1 and Wallet 2. "Kept" already has its own password and is not changed here.',
    );
  });

  it('one wallet with an entry that keeps its own password is not let straight in: it is told first', async () => {
    seed(mineAndItsCopy());
    render(<LiveForceAppPassword />);
    await setIt();
    await screen.findByTestId('live-force-app-password-done');
    expect(state().finishForcedAppPassword).not.toHaveBeenCalled();
  });

  // The old app's "Savings", and the same words added by hand on Ravencoin under that name and a password: one
  // wallet, said twice on this screen, so the address tells the two entries apart.
  it("a wallet's open entry and its own-password entry of one name each show their address, before and after", async () => {
    const [evrmore, ravencoin] = withCopy(3, 'Savings', ABANDON);
    seed([evrmore, { ...ravencoin, name: 'Savings', passwordless: false }]);
    render(<LiveForceAppPassword />);
    expect(said('wallets')).toBe(
      'Wallet with no password: Savings (EMc6Ld…D9Ew). "Savings" (RDjNvZ…C38V) already has its own password and is not changed here.',
    );
    expect(await sheet(0)).toBe('Recovery phrase of "Savings" (EMc6Ld…D9Ew).');
    await setIt();
    await screen.findByTestId('live-force-app-password-done');
    expect(said('protected')).toBe('"Savings" (EMc6Ld…D9Ew) is protected by it now.');
    expect(said('still-own')).toContain('"Savings" (RDjNvZ…C38V) still has its own password.');
  });
});

// ---------------------------------------------------------------------------
// Typing it on a phone
// ---------------------------------------------------------------------------

describe("with the phone's keyboard up", () => {
  const scrolled = vi.fn();
  const realScroll = Element.prototype.scrollIntoView;

  beforeEach(() => {
    // The phone app's own rule for Return (main.tsx): a field that says nothing gets "done", which
    // only closes the keys.
    installReturnClosesKeyboard(document);
    document.documentElement.dataset.native = 'true';
    Element.prototype.scrollIntoView = scrolled;
    scrolled.mockClear();
  });

  afterEach(() => {
    delete document.documentElement.dataset.native;
    Element.prototype.scrollIntoView = realScroll;
  });

  it('the tick goes from the first field to the second, and from the second it sets the password', async () => {
    single();
    render(<LiveForceAppPassword />);
    const first = screen.getByTestId('live-force-app-pw-new');
    const second = screen.getByTestId('live-force-app-pw-confirm');
    first.focus();
    expect(first).toHaveAttribute('enterkeyhint', 'next');
    // Taken by the screen: half a form is not sent, and the keys stay up.
    expect(fireEvent.keyDown(first, { key: 'Enter' })).toBe(false);
    expect(document.activeElement).toBe(second);

    expect(second).toHaveAttribute('enterkeyhint', 'go');
    // Left to the browser, which sends the form the field is in: not closed as a "done" is.
    expect(fireEvent.keyDown(second, { key: 'Enter' })).toBe(true);
    expect(second.closest('form')).toBe(first.closest('form'));
    fireEvent.change(first, { target: { value: 'a long enough password' } });
    fireEvent.change(second, { target: { value: 'a long enough password' } });
    fireEvent.submit(second.closest('form')!);
    await waitFor(() => expect(state().setAppPassword).toHaveBeenCalledWith('a long enough password'));
  });

  it('keeps the field being typed in, and the line under it, in view as the keys come up', () => {
    single();
    render(<LiveForceAppPassword />);
    const first = screen.getByTestId('live-force-app-pw-new');
    const second = screen.getByTestId('live-force-app-pw-confirm');

    first.focus();
    expect(scrolled.mock.calls).toEqual([[{ block: 'center' }]]);
    const block = scrolled.mock.contexts[0] as HTMLElement;
    expect(block.contains(first)).toBe(true);
    expect(block.contains(second)).toBe(false);
    // The strength line is part of what is kept in view.
    fireEvent.change(first, { target: { value: 'abc' } });
    expect(block.textContent).toMatch(/Password strength/);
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

  it("scrolls at a field's focus and never at its eye's, which would move the eye from under the finger", () => {
    single();
    render(<LiveForceAppPassword />);
    for (const field of ['live-force-app-pw-new', 'live-force-app-pw-confirm']) {
      screen.getByTestId(field).focus();
      expect(scrolled).toHaveBeenCalledTimes(1);
      scrolled.mockClear();
      screen.getByTestId(`${field}-toggle`).focus();
      // Nor as the keys go down under it.
      fireEvent(window, new Event('resize'));
      expect(scrolled).not.toHaveBeenCalled();
    }
  });

  it('brings a refusal into view, where the keys would hide it', async () => {
    single();
    render(<LiveForceAppPassword />);
    fireEvent.change(screen.getByTestId('live-force-app-pw-new'), { target: { value: 'abc' } });
    fireEvent.submit(screen.getByTestId('live-force-app-pw-new').closest('form')!);
    const error = await screen.findByTestId('live-force-app-pw-error');
    await waitFor(() => expect(scrolled.mock.contexts).toContain(error));
  });

  it('moves nothing by itself in the extension, where there are no keys to make room for', () => {
    delete document.documentElement.dataset.native;
    single();
    render(<LiveForceAppPassword />);
    screen.getByTestId('live-force-app-pw-new').focus();
    fireEvent(window, new Event('resize'));
    expect(scrolled).not.toHaveBeenCalled();
  });
});

describe('the blocking screen names the app', () => {
  it('Satori GO in the extension, Satori in the phone app', () => {
    single();
    render(<LiveForceAppPassword />);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Set a password for Satori GO');
    expect(document.querySelector('.brand-title')).toHaveTextContent(/^Satori GO$/);
    cleanup();

    document.documentElement.dataset.native = 'true';
    try {
      single();
      render(<LiveForceAppPassword />);
      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^Set a password for Satori$/);
      expect(document.querySelector('.brand-title')).toHaveTextContent(/^Satori$/);
      expect(text()).not.toContain('Satori GO');
    } finally {
      delete document.documentElement.dataset.native;
    }
  });
});
