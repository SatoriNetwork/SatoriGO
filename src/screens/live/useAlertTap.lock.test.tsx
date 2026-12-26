/**
 * @vitest-environment jsdom
 *
 * A tapped notice leads to the lock of the wallet it names, never another wallet's: the app and its
 * store whole, the wallet service and the screens stood in for.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
  wallets: [] as Array<{ id: string; password: string; appProtected: boolean }>,
  activeId: '',
  appPassword: null as string | null,
  keyHeld: false,
  open: false,
  notice: null as { walletId: string; to?: 'channels' } | null,
  /** Each wallet whose lock stood: still there when no switch away from it was under way. */
  locks: [] as string[],
}));

vi.mock('../../services/chain/liveWallet', () => {
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    private locks = 0;
    lockCount() {
      return this.locks;
    }
    private active = () => h.wallets.find((w) => w.id === h.activeId);
    async exists() {
      return true;
    }
    async listWallets() {
      return h.wallets.map((w) => ({
        id: w.id,
        name: w.id,
        network: 'mainnet',
        createdAt: 1,
        active: w.id === h.activeId,
        kind: 'seed',
        address: 'EXfUwzGUCJp3AjmxqRVKV8DnpJhTGiuGqU',
        passwordless: false,
        family: 'utxo',
        appProtected: w.appProtected,
      }));
    }
    activeWalletId() {
      return h.activeId;
    }
    activeWalletFamily() {
      return 'utxo';
    }
    evmChainKey() {
      return null;
    }
    network() {
      return 'mainnet';
    }
    getProvider() {
      return {};
    }
    getAddress() {
      return 'EXfUwzGUCJp3AjmxqRVKV8DnpJhTGiuGqU';
    }
    async listAddresses() {
      return [];
    }
    async needsWiderScan() {
      return false;
    }
    async hasAppPassword() {
      return h.appPassword !== null;
    }
    async hasRecoveryCode() {
      return false;
    }
    async appPasswordRequired() {
      return false;
    }
    appUnlocked() {
      return h.keyHeld;
    }
    async unlockApp(password: string) {
      h.keyHeld = password === h.appPassword;
      return h.keyHeld;
    }
    isUnlocked() {
      return h.open;
    }
    async unlock(password: string) {
      const w = this.active()!;
      h.open = w.appProtected ? h.keyHeld : password === w.password;
      return h.open;
    }
    async switchWallet(id: string) {
      h.activeId = id;
      h.open = false;
    }
    lock() {
      h.open = false;
    }
    lockApp() {
      this.locks++;
      h.keyHeld = false;
      h.open = false;
    }
  }
  return { LiveWalletService, BroadcastGatedError };
});
vi.mock('../../services/prices', () => ({ fetchPrices: async () => ({}) }));
vi.mock('../../services/alerts/app', () => ({ joinAlerts: () => () => undefined, inFront: () => undefined }));
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  nativeAlerts: {
    opened: async () => {
      const { notice } = h;
      h.notice = null;
      return notice;
    },
    onTap: () => () => undefined,
  },
}));
vi.mock('./LiveLock', async () => {
  const { useEffect } = await import('react');
  const { useLiveStore } = await import('../../store/liveStore');
  return {
    LiveLock: () => {
      const wallet = useLiveStore((s) => s.activeWalletId);
      useEffect(() => {
        if (wallet && useLiveStore.getState().switchingTo === null) h.locks.push(wallet);
      }, [wallet]);
      return <p>lock of {wallet}</p>;
    },
  };
});
vi.mock('./LiveAppLock', () => ({ LiveAppLock: () => <p>app lock</p> }));
vi.mock('./LiveSwitching', () => ({ LiveSwitching: () => <p>switching</p> }));
vi.mock('./LiveHome', async () => {
  const { useLiveStore } = await import('../../store/liveStore');
  return { LiveHome: () => <p>home of {useLiveStore((s) => s.activeWalletId)}</p> };
});
vi.mock('./LiveChainTools', async () => {
  const { useLiveStore } = await import('../../store/liveStore');
  return {
    LiveChainTools: ({ open }: { open?: string }) => (
      <p>
        {open} of {useLiveStore((s) => s.activeWalletId)}
      </p>
    ),
  };
});

import { LiveApp } from './LiveApp';
import { useLiveStore } from '../../store/liveStore';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const store = () => useLiveStore.getState();
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 20))));

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  Object.assign(h, { activeId: 'Walk', appPassword: null, keyHeld: false, open: false, notice: null, locks: [] });
  useLiveStore.setState({ phase: 'boot', appPasswordSet: false, appUnlocked: false, activeWalletId: null, wallets: [] });
});

afterEach(() => {
  store().stopAutoRefresh();
  cleanup();
});

/** Walk, the last one open, and Doge: each on its own password unless moved to the app password. */
function wallets(moved: { Walk?: boolean; Doge?: boolean } = {}) {
  h.wallets = (['Walk', 'Doge'] as const).map((id) => ({ id, password: `${id}-pw`, appProtected: !!moved[id] }));
}

async function launch() {
  render(<LiveApp />);
  await settle();
}

async function typed(step: () => Promise<unknown>) {
  await act(async () => void (await step()));
  await settle();
}

describe('A tapped notice and the locks', () => {
  it.each([
    { to: undefined, page: 'home of Doge' },
    { to: 'channels' as const, page: 'channels of Doge' },
  ])('after the app password lands on the moved wallet it names: $page', async ({ to, page }) => {
    h.appPassword = 'app-pw';
    wallets({ Doge: true });
    h.notice = { walletId: 'Doge', to };
    await launch();
    expect(screen.getByText('app lock')).toBeTruthy();
    await typed(() => store().unlockApp('app-pw'));
    expect(screen.getByText(page)).toBeTruthy();
    expect(h.locks).toEqual([]);
  });

  it.each(['the tap starts the app', 'the app already shows a lock'])(
    "with no app password shows the named wallet's lock, one password: %s",
    async (when) => {
      wallets();
      if (when === 'the tap starts the app') h.notice = { walletId: 'Doge' };
      await launch();
      if (when !== 'the tap starts the app') {
        h.notice = { walletId: 'Doge' };
        await typed(async () => void window.dispatchEvent(new Event('satori-resume')));
        expect(h.locks.shift()).toBe('Walk'); // Up before anything was tapped.
      }
      expect(screen.getByText('lock of Doge')).toBeTruthy();
      expect(h.locks).toEqual(['Doge']);
      await typed(() => store().unlock('Doge-pw'));
      expect(screen.getByText('home of Doge')).toBeTruthy();
    },
  );

  it("after the app password shows the named wallet's own lock where it has not moved", async () => {
    h.appPassword = 'app-pw';
    wallets();
    h.notice = { walletId: 'Doge', to: 'channels' };
    await launch();
    await typed(() => store().unlockApp('app-pw'));
    expect(screen.getByText('lock of Doge')).toBeTruthy();
    expect(h.locks).toEqual(['Doge']);
    await typed(() => store().unlock('Doge-pw'));
    expect(screen.getByText('channels of Doge')).toBeTruthy();
  });

  it('is turned to once at a lock: a wallet picked there afterwards stays', async () => {
    wallets();
    h.notice = { walletId: 'Doge' };
    await launch();
    await typed(() => store().switchWallet('Walk'));
    await typed(() => store().unlock('Walk-pw'));
    expect(screen.getByText('home of Walk')).toBeTruthy();
  });
});
