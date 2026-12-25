/**
 * @vitest-environment jsdom
 *
 * An app password set in Settings, where wallets have no password (they came from the old app and "Not now" was
 * said): every one of them goes under it at once, the page says what moved, and the wallet that was open stays
 * open. The whole app, the real store over the real wallet service and real scrypt; the phone and the servers
 * are stand-ins.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const hoisted = vi.hoisted(() => ({
  /** Coins by script hash, the transactions they are outputs of, and what was sent. */
  coins: new Map<string, { tx_hash: string; tx_pos: number; height: number; value: number }[]>(),
  raws: new Map<string, string>(),
  sent: [] as string[],
  /** The fingerprint store's saved passwords. */
  saved: new Map<string, string>(),
}));

vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativePhoneLock: async () => 'passed',
  nativeBiometric: {
    kind: async () => 'fingerprint',
    save: async (slot: string, password: string) => void hoisted.saved.set(slot, password),
    has: async (slot: string) => hoisted.saved.has(slot),
    keepWallets: async () => {},
    removeAll: async () => hoisted.saved.clear(),
  },
}));

vi.mock('../../services/chain/electrumClient', async (original) => {
  const { scriptedClient, served } = await import('../../test/scriptedServer');
  return {
    ...(await original<typeof import('../../services/chain/electrumClient')>()),
    createElectrumClient: () =>
      scriptedClient(async (method, params = []) => {
        if (method === 'blockchain.transaction.broadcast') {
          const { txid } = await import('../../services/chain/txBuilder');
          hoisted.sent.push(params[0] as string);
          return txid(params[0] as string);
        }
        return served(method, params, hoisted.coins.get(params[0] as string) ?? [], hoisted.raws);
      }),
  };
});

vi.mock('../../services/prices', async (original) => (await import('../../test/scriptedServer')).withNoPrices(await original<object>()));
vi.mock('../../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => await import('../../services/chain/evm'),
}));

import { bytesToHex } from '@noble/hashes/utils';
import { LiveApp } from './LiveApp';
import { LiveSettings } from './LiveSettings';
import { LiveForceAppPassword } from './LiveForceAppPassword';
import { NavProvider } from './LiveNav';
import { shortAccountAddress } from './walletGroups';
import { fresh, to, add, WORDS_A, WORDS_B } from '../../test/wordsStore';
import { holdBack, openWallets, ownPasswordWallet, recordOf } from '../../test/oldAppWallets';
import { coherentUtxos } from '../../test/prevout';
import { laidOut, pressPhoneBack, unanswered } from '../../test/pressBack';
import { declineOffer } from '../../services/phoneLock';
import { addressToScript, scriptToElectrumScripthash } from '../../services/chain/keys';
import { liveService, useLiveStore } from '../../store/liveStore';

vi.setConfig({ testTimeout: 180_000 });

const APP_PW = 'one password for the whole wallet';
const RECIPIENT = 'Ef4EiYqL2C8LN6Y8AcV1shGFv6MV8hHCgF';
const state = () => useLiveStore.getState();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  state().stopAutoRefresh();
  cleanup();
  hoisted.coins.clear();
  hoisted.raws.clear();
  hoisted.sent.length = 0;
  hoisted.saved.clear();
});

const WAIT = { timeout: 60_000 };
const shown = (id: string) => screen.findByTestId(id, undefined, WAIT);
const press = async (id: string) => fireEvent.click(await shown(id));
const there = (id: string) => screen.queryByTestId(id) !== null;
const text = (id: string) => screen.getByTestId(id).textContent;
const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const click = (element: () => HTMLElement) => () => laidOut(() => fireEvent.click(element()));
const byId = (id: string) => click(() => screen.getByTestId(id));
const arrow = click(() => screen.getByRole('button', { name: 'Back' }));

const NAV = { tab: 'assets' as const, section: 'settings' as const, openTab: () => {}, openSettings: () => {} };

/** Settings, Security, on its own. */
async function security() {
  render(
    <NavProvider value={NAV}>
      <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
    </NavProvider>,
  );
  await press('live-settings-row-security');
}

/** The whole app, the offer answered "Not now" before, at Settings, Security. */
async function app() {
  render(<LiveApp />);
  await press('live-settings-btn');
  await press('live-settings-row-security');
}

async function fillIn() {
  await press('live-app-password-open');
  type('live-app-pw-new', APP_PW);
  type('live-app-pw-confirm', APP_PW);
}
async function setIt() {
  await fillIn();
  fireEvent.click(screen.getByTestId('live-app-pw-submit'));
}
const done = () => shown('live-app-pw-success');

const addressOf = (id: string) => state().wallets.find((w) => w.id === id)!.address;
const named = (name: string, id: string) => `"${name}" (${shortAccountAddress(addressOf(id))})`;

describe('before the press, the card says where the wallets will be', () => {
  const NONE = 'A wallet with no password goes under it as soon as you set it.';
  it.each([
    ['only wallets with no password', true, false, `One password opens every wallet. ${NONE}`],
    ['only wallets with their own', false, true, 'One password opens every wallet. To move a wallet over, first set an app password.'],
    ['both', true, true, `One password opens every wallet. ${NONE} To move one with its own password, first set an app password.`],
  ])('%s', async (_, open, own, sentence) => {
    const s = await fresh();
    await declineOffer();
    if (open) await add(s, WORDS_A, 'Savings');
    if (own) await ownPasswordWallet(s);
    await security();
    expect(text('live-app-password-state')).toBe(sentence);
    fireEvent.click(screen.getByTestId('live-app-password-open'));
    expect(text('live-app-password-state'), 'with the form open').toBe(sentence);
  });
});

describe('after the press, the page says what the offer says', () => {
  it('two moved by name, namesakes told apart, one with its own password and one that could not be moved', async () => {
    const s = await fresh();
    await declineOffer();
    // Made first, so that another wallet is the open one: the open wallet's own record is written by its scan.
    const own = await ownPasswordWallet(s);
    const ids = await openWallets(s);
    const before = await recordOf(own);
    holdBack(ids.savingsB);
    const [a, b] = [named('Savings', ids.savingsA), named('Savings', ids.savingsB)];
    await app();
    await setIt();
    await done();

    expect(text('live-force-app-password-protected')).toBe(
      `Four wallets are protected by it now: Savings (${shortAccountAddress(addressOf(ids.savingsA))}), Paper, Mining and Base.`,
    );
    expect(a).not.toBe(b);
    expect(text('live-force-app-password-still-own')).toBe(
      '"Old" still has its own password. To move it to your app password too, enter your app password first, then open it.',
    );
    expect(text('live-force-app-password-both')).toBe(
      'Until then you need both: your app password to open Satori GO, and that password for that wallet. Forgetting the app password does not lock you out of that wallet.',
    );
    expect(text('live-force-app-password-kept')).toBe(
      `${b} could not be moved and still opens with no password. Satori GO offers to move it again the next time it is opened.`,
    );
    expect(document.body.textContent).not.toContain('App password set. To move a wallet over');
    expect(text('live-app-password-chip')).toBe('On');
    expect(await recordOf(own)).toBe(before);

    // The lock screen counts the two that open without the app password.
    act(() => state().lock());
    expect((await shown('live-app-lock-unmoved')).querySelector('p')!.textContent).toBe(
      '2 wallets have not moved to your app password yet and open without it.',
    );
  });

  it('is not said again after a visit elsewhere in Settings, where the list can change', async () => {
    const s = await fresh();
    await declineOffer();
    await add(s, WORDS_A, 'Savings');
    await app();
    await setIt();
    await done();
    arrow();
    await press('live-settings-row-security');
    expect(text('live-app-password-chip')).toBe('On');
    expect(there('live-app-pw-success')).toBe(false);
  });

  it('a move that fails once the password is written: the card reads On and names what still opens with no password', async () => {
    const s = await fresh();
    await declineOffer();
    await add(s, WORDS_A, 'Savings');
    await add(s, WORDS_B, 'Spending');
    await app();
    vi.spyOn(liveService(), 'migratePasswordlessWallets').mockRejectedValueOnce(new Error('the phone did not answer'));
    await setIt();
    await done();
    expect(text('live-app-password-chip')).toBe('On');
    expect(there('live-app-pw-error')).toBe(false);
    expect(there('live-app-pw-new')).toBe(false);
    expect(text('live-force-app-password-kept')).toBe(
      'Two wallets could not be moved and still open with no password: Savings and Spending. Satori GO offers to move them again the next time they are opened.',
    );
  });
});

describe('the wallet that is open while it is moved', () => {
  it('stays open, sends with no more asked, shows its phrase for the app password, takes a network, and opens by the app password', async () => {
    const s = await fresh();
    await declineOffer();
    const ids = await openWallets(s);
    await to(s, ids.savingsA);
    const mine = addressOf(ids.savingsA);
    const hash = scriptToElectrumScripthash(addressToScript(mine));
    const coin = { tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1, value: 5_00000000 };
    hoisted.coins.set(hash, coherentUtxos([coin], hoisted.raws, bytesToHex(addressToScript(mine))));
    const listed = () => state().wallets.map((w) => [w.id, w.name, w.address]);
    const addresses = () => state().addresses.map((a) => a.address);

    render(<LiveApp />);
    /** To the last step before a send, and what it asks. */
    const review = async () => {
      await press('live-tab-assets');
      await press('live-send');
      await screen.findByTestId('live-fee-amount', undefined, WAIT);
      type('live-send-to', RECIPIENT);
      type('live-send-amount', '1');
      fireEvent.click(screen.getByRole('button', { name: /Review transaction/i }));
      await shown('live-send-review');
      return { password: there('live-send-password'), tick: there('live-arm-checkbox') };
    };
    const askedBefore = await review();
    expect(askedBefore).toEqual({ password: false, tick: false });
    // Out of the send: the arrow goes to its form, and again to Home.
    fireEvent.click(screen.getByLabelText('Back'));
    fireEvent.click(screen.getByLabelText('Back'));

    await press('live-settings-btn');
    await press('live-settings-row-security');
    const [wallets, mineBefore] = [listed(), addresses()];
    await setIt();
    await done();
    expect([state().phase, state().activeWalletId, state().address]).toEqual(['ready', ids.savingsA, mine]);
    expect([listed(), addresses()]).toEqual([wallets, mineBefore]);
    await waitFor(() => expect(state().canEnableChainWithoutPassword, 'a network is added with no field').toBe(true));

    // Its phrase now asks the app password, and is the same words.
    await press('live-reveal-seed');
    expect(there('live-reveal-output')).toBe(false);
    type('live-reveal-password', APP_PW);
    fireEvent.click(screen.getByTestId('live-reveal-submit'));
    expect((await shown('live-reveal-output')).textContent).toContain('abandon');
    fireEvent.click(screen.getByTestId('live-reveal-hide'));

    // Sending asks what it asked before, and the send goes out.
    expect(await review()).toEqual(askedBefore);
    fireEvent.click(screen.getByTestId('live-broadcast'));
    await waitFor(() => expect(hoisted.sent).toHaveLength(1), WAIT);

    // A network is added to it with nothing typed.
    await act(async () => expect(await state().enableChain('bitcoin-mainnet', '')).toEqual({ ok: true }));
    await act(async () => to(s, ids.savingsA));

    // Locked, the app password opens it with nothing else asked.
    act(() => state().lock());
    fireEvent.change(await shown('live-app-unlock'), { target: { value: APP_PW } });
    expect(there('live-app-lock-unmoved'), 'no way round the app password is left').toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await waitFor(() => expect(state().phase).toBe('ready'), WAIT);
    expect([state().activeWalletId, state().address]).toEqual([ids.savingsA, mine]);
  });
});

describe('the page is held while it works', () => {
  it('not left by the arrow, Back, a tab or a button of the screen, and then says what moved', async () => {
    const s = await fresh();
    await declineOffer();
    await add(s, WORDS_A, 'Savings');
    const { answer, sent } = unanswered<void>();
    const svc = liveService();
    const move = svc.migratePasswordlessWallets.bind(svc);
    const moving = vi.spyOn(svc, 'migratePasswordlessWallets').mockImplementation(() => answer.then(move));
    await app();
    await setIt();
    await waitFor(() => expect(moving).toHaveBeenCalled(), WAIT);

    // The password is written: On, and the form is still the one that was pressed, not the one that changes it.
    expect(text('live-app-password-chip')).toBe('On');
    expect(there('live-app-pw-current')).toBe(false);
    expect(text('live-app-pw-submit')).toContain('Set app password');

    const WAYS = {
      "the section's arrow": arrow,
      "the phone's Back": pressPhoneBack,
      'the Wallet tab': byId('live-tab-assets'),
      'the Activity tab': byId('live-tab-activity'),
      'the Settings tab': byId('live-settings-btn'),
      'the Satori tab': byId('live-tab-network'),
      'the way to Recovery': byId('live-security-to-recovery'),
      "the form's Cancel": byId('live-app-pw-cancel'),
    };
    for (const [way, go] of Object.entries(WAYS)) {
      go();
      expect(there('live-app-pw-submit'), `the form after ${way}`).toBe(true);
    }

    sent();
    await done();
    arrow();
    expect(there('live-app-password-card')).toBe(false);
  });
});

describe('every saved fingerprint password is forgotten, by Settings and by the offer', () => {
  const saved = async () => {
    vi.stubGlobal('__NATIVE__', true);
    const { getStorage } = await import('../../services/storage');
    await getStorage().set('biometricUnlock', true);
    hoisted.saved.set('wallet:one', 'x').set('app', 'y');
  };

  it('set in Settings', async () => {
    const s = await fresh();
    await declineOffer();
    await add(s, WORDS_A, 'Savings');
    await saved();
    expect((await state().setAppPassword(APP_PW)).ok).toBe(true);
    expect([...hoisted.saved.keys()]).toEqual([]);
  });

  it('set at the offer', async () => {
    const s = await fresh();
    await add(s, WORDS_A, 'Savings');
    await saved();
    useLiveStore.setState({ phase: 'force-app-password' });
    render(<LiveForceAppPassword />);
    type('live-force-app-pw-new', APP_PW);
    type('live-force-app-pw-confirm', APP_PW);
    fireEvent.click(screen.getByTestId('live-force-app-pw-submit'));
    await waitFor(() => expect(state().phase).toBe('ready'), WAIT);
    expect([...hoisted.saved.keys()]).toEqual([]);
  });
});
