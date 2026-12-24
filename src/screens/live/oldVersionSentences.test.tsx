/**
 * @vitest-environment jsdom
 *
 * On a phone that can still bring in the old version's keys, whoever can unlock it can bring those wallets in
 * past the app password. What the screens say of the app password is true there, and on every other phone
 * each word is as it was.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MagicKeptAnswer } from '../../platform/types';

/** `first`: answers given once each, before `answer` is all it says. */
const phone = vi.hoisted(() => ({
  answer: { status: 'kept' } as MagicKeptAnswer,
  first: [] as MagicKeptAnswer[],
  read: vi.fn(async () => ({ status: 'done' as const })),
}));
vi.mock('#platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#platform-native')>()),
  nativeMagicKeys: { kept: async () => phone.first.shift() ?? phone.answer, read: phone.read, finish: async () => {} },
}));
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));

import { LiveForceAppPassword } from './LiveForceAppPassword';
import { NavProvider } from './LiveNav';
import { AppRecoverPanel, RecoverySettings } from './LiveRecovery';
import { LiveSettings } from './LiveSettings';
import type { WalletSummary } from '../../services/chain/liveWallet';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { useLiveStore } from '../../store/liveStore';

const WALLET = {
  id: 'w-0',
  name: 'Wallet 1',
  network: 'mainnet',
  createdAt: 1,
  active: true,
  kind: 'seed',
  address: 'EXfUwzGUCJp3AjmxqRVKV8DnpJhTGiuGqU',
  passwordless: true,
  family: 'utxo',
} as WalletSummary;

/** Draws, and waits for the phone's answer. */
async function show(screenOf: React.ReactElement): Promise<void> {
  render(screenOf);
  await act(async () => new Promise<void>((done) => setTimeout(done, 0)));
}
const text = (testid?: string) => (testid ? screen.getByTestId(testid) : document.body).textContent ?? '';

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  useLiveStore.setState({ wallets: [WALLET], activeWalletId: 'w-0', appPasswordSet: false, appUnlocked: false, recoveryCodeSet: false });
});
afterEach(() => {
  cleanup();
  // None of these screens has the keys read to ask whether there are any.
  expect(phone.read).not.toHaveBeenCalled();
  useLiveStore.setState(useLiveStore.getInitialState(), true);
});

/** The phone that can bring the old version's keys in, moved or still to move. */
const HAS: MagicKeptAnswer[] = [{ status: 'kept' }];
/** Those that cannot, or do not say: no old version, keys that can never be opened, an answer that failed. */
const HAS_NOT: MagicKeptAnswer[] = [{ status: 'none' }, { status: 'lost' }, { status: 'failed' }];

const FIXES_OLD = 'An app password fixes that. It encrypts it on this device, and Satori GO asks for it when it opens.';
const FIXES_NEW =
  'With an app password, Satori GO asks for it when it opens, and this wallet is encrypted on this device. ' +
  "Whoever can unlock this phone can still bring in the old version's wallets again.";
const LOST_OLD = 'If you lose this password, the wallets it protects can only be restored from their recovery phrases.';
const LOST_NEW =
  "If you lose this password, the old version's wallets can be brought in again on this phone. " +
  'Any other wallet it protects can only be restored from its recovery phrase.';
const NOTE_OLD = "With no code and no backup file, a forgotten password leaves only each wallet's recovery phrase.";
const NOTE_NEW =
  "With no code and no backup file, a forgotten password still lets you bring in the old version's wallets again on this phone. " +
  'Any other wallet needs its recovery phrase.';
const FLOOR = 'your wallets can only be brought back from their recovery phrases, on';

describe('the offer of an app password', () => {
  for (const answer of HAS) {
    it(`says what stays open where the phone has the old keys (${answer.status})`, async () => {
      phone.answer = answer;
      await show(<LiveForceAppPassword />);
      expect(text('live-force-app-password')).toContain(`${FIXES_NEW} Nothing about your coins`);
      expect(text('live-force-app-password')).not.toContain('fixes that');
      expect(text('live-force-app-password-warning')).toBe(`${LOST_NEW} You can change it later in Settings, but you cannot take it off again.`);
    });
  }
  for (const answer of HAS_NOT) {
    it(`is as it was where it has none to bring (${answer.status})`, async () => {
      phone.answer = answer;
      await show(<LiveForceAppPassword />);
      expect(text('live-force-app-password')).toContain(`${FIXES_OLD} Nothing about your coins`);
      expect(text('live-force-app-password')).not.toContain('Whoever can unlock');
      expect(text('live-force-app-password-warning')).toBe(`${LOST_OLD} You can change it later in Settings, but you cannot take it off again.`);
    });
  }
});

describe('Settings, setting the app password', () => {
  for (const [answers, words] of [[HAS, LOST_NEW], [HAS_NOT, LOST_OLD]] as const) {
    for (const answer of answers) {
      it(`says what losing it costs (${answer.status})`, async () => {
        phone.answer = answer;
        render(
          <NavProvider value={{ tab: 'assets', section: 'settings', openTab: () => {}, openSettings: () => {} }}>
            <LiveSettings onBack={() => {}} onOpenAddressBook={() => {}} />
          </NavProvider>,
        );
        fireEvent.click(screen.getByTestId('live-settings-row-security'));
        fireEvent.click(screen.getByTestId('live-app-password-open'));
        await act(async () => new Promise<void>((done) => setTimeout(done, 0)));
        expect(text('live-app-password-warning').trim()).toBe(words);
      });
    }
  }
});

describe('the recovery page\'s note', () => {
  for (const answer of HAS) {
    it(`names the old version's wallets where the phone has their keys (${answer.status})`, async () => {
      phone.answer = answer;
      await show(<RecoverySettings />);
      expect(text('live-rec-phrase-note')).toContain(`${NOTE_NEW} Nothing about your password`);
    });
  }
  for (const answer of HAS_NOT) {
    it(`is as it was where it has none to bring (${answer.status})`, async () => {
      phone.answer = answer;
      await show(<RecoverySettings />);
      expect(text('live-rec-phrase-note')).toContain(`${NOTE_OLD} Nothing about your password`);
    });
  }
});

describe('under "Forgot your password?"', () => {
  for (const answer of HAS) {
    it(`counts the three ways (${answer.status})`, async () => {
      phone.answer = answer;
      await show(<AppRecoverPanel onBack={() => {}} />);
      expect(text('live-recover-floor')).toContain(`With none of these, ${FLOOR} another phone.`);
    });
  }
  for (const [answer, where] of [[HAS_NOT[0], 'a fresh install'], [HAS_NOT[1], 'another phone'], [HAS_NOT[2], 'another phone']] as const) {
    it(`counts two where there are two (${answer.status})`, async () => {
      phone.answer = answer;
      await show(<AppRecoverPanel onBack={() => {}} />);
      expect(text('live-recover-floor')).toContain(`With neither, ${FLOOR} ${where}.`);
    });
  }

  // The words and the button under them go by one answer: asked apart, one could fail and the other not.
  it('offers the third way wherever it counts it', async () => {
    phone.answer = { status: 'kept' };
    phone.first = [{ status: 'failed' }];
    await show(<AppRecoverPanel onBack={() => {}} />);
    expect(text('live-recover-floor')).toContain(`With none of these, ${FLOOR} another phone.`);
    expect(screen.queryByTestId('live-recover-old-version')).not.toBeNull();
  });
});
