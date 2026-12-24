/**
 * @vitest-environment jsdom
 *
 * A SITE'S REQUEST NEVER PAYS A SHARED WALLET'S ADDRESS.
 *
 * The refusal is the approval screen's own, so the wallet service here pays
 * whatever it is handed. It is held where each kind of send is built: by the
 * unlocked wallet the hosting page lends, and by the one the approval unlocks
 * itself. The same request to an ordinary address is built and reviewed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { base58check } from '@scure/base';
import { sha256 } from '@noble/hashes/sha256';

let pendingRequest: Record<string, unknown> = {};
const built: unknown[][] = [];

vi.mock('../../services/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/storage')>();
  const wallet = { id: 'w-1', name: 'Wallet 1', address: 'EXfUwzGUCJp3AjmxqRVKV8DnpJhTGiuGqU', network: 'mainnet', vault: { version: 1 } };
  return {
    ...actual,
    getStorage: () => ({
      get: async (key: string) => (key === 'liveWallets' ? { activeId: 'w-1', wallets: [wallet] } : undefined),
      set: async () => {},
      remove: async () => {},
      keys: async () => [],
    }),
  };
});

vi.mock('../../services/chain/network', () => ({
  applyAllStoredElectrumServers: async () => {},
  isGatewayElectrumUrl: () => false,
}));

vi.mock('../../services/chain/electrumClient', () => ({
  createElectrumClient: () => ({ connect: async () => {}, close: () => {} }),
  ELECTRUM_CLOSED: 'electrum-closed',
  ELECTRUM_NOT_CONNECTED: 'electrum-not-connected',
}));

vi.mock('../../services/chain/liveWallet', () => {
  class LiveWalletService {
    adoptWallet() {}
    async unlock() {
      return true;
    }
    lockApp() {}
    network() {
      return 'mainnet';
    }
    async buildEvrSend(to: string, amountSats: bigint) {
      built.push([to, amountSats]);
      return { amountSats, feeSats: 1000n };
    }
    async buildAssetSend(to: string, assetName: string, amountSats: bigint) {
      built.push([to, assetName, amountSats]);
      return { assetName, amountSats, feeSats: 1000n };
    }
  }
  return { LiveWalletService };
});

import { DappApproval, type DappHostSession } from './DappApproval';
import { LiveWalletService } from '../../services/chain/liveWallet';
import { EVRMORE_MAINNET } from '../../services/chain/chainParams';
import { isValidAddress } from '../../services/chain/keys';
import type { ElectrumClient } from '../../services/chain/electrumTypes';

/** The same twenty bytes behind either version: only the kind of address differs. */
const addressOf = (version: number) => base58check(sha256).encode(new Uint8Array([version, ...new Uint8Array(20).fill(0x11)]));
const SHARED = addressOf(EVRMORE_MAINNET.scriptHash);
const ORDINARY = addressOf(EVRMORE_MAINNET.pubKeyHash);

const REFUSED = 'The site sent an unsupported Evrmore address. Only standard addresses this wallet can pay to are accepted.';

beforeEach(() => {
  built.length = 0;
  vi.stubGlobal('chrome', {
    storage: { session: { get: async (key: string) => ({ [key]: pendingRequest }) } },
    runtime: { sendMessage: async () => {} },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The site asks, the user taps Review, and the screen answers with a refusal or with a review. */
async function ask(method: string, params: Record<string, unknown>, lent: boolean) {
  pendingRequest = { id: 'req-1', tabId: 7, origin: 'https://satorisignals.app', method, params, walletId: 'w-1' };
  const session: DappHostSession = {
    service: new LiveWalletService({} as ElectrumClient),
    unlocked: true,
    activeWalletId: 'w-1',
    sendNeedsPassword: false,
    verifyPassword: async () => true,
  };
  render(lent ? <DappApproval requestId="req-1" hosted session={session} onDone={() => {}} /> : <DappApproval requestId="req-1" />);
  const review = await screen.findByTestId('dapp-approve');
  // Only the wallet the approval unlocks itself asks for a password first.
  expect(screen.queryByTestId('dapp-password') === null).toBe(lent);
  fireEvent.click(review);
  await waitFor(() => expect(screen.queryByTestId('dapp-error') ?? screen.queryByTestId('dapp-confirm')).not.toBeNull());
}

describe.each([
  { by: 'the unlocked wallet the hosting page lends', lent: true },
  { by: 'the wallet the approval unlocks itself', lent: false },
])('a send a site asks for, built by $by', ({ lent }) => {
  describe.each([
    { method: 'sendEvr', asset: {}, named: [] },
    { method: 'sendAsset', asset: { asset: 'SATORI' }, named: ['SATORI'] },
  ])('by $method', ({ method, asset, named }) => {
    it("to a shared wallet's address: refused, with no review and nothing built", async () => {
      expect(SHARED.startsWith('e') && isValidAddress(SHARED, EVRMORE_MAINNET)).toBe(true);
      await ask(method, { to: SHARED, amount: 1, ...asset }, lent);
      expect(screen.queryByTestId('dapp-error')?.textContent).toBe(REFUSED);
      expect(screen.queryByTestId('dapp-confirm')).toBeNull();
      expect(built).toEqual([]);
    });

    it('to an ordinary address: built, and its review opens', async () => {
      await ask(method, { to: ORDINARY, amount: 1, ...asset }, lent);
      expect(screen.queryByTestId('dapp-error')).toBeNull();
      expect(screen.getByTestId('dapp-confirm')).toBeTruthy();
      expect(built).toEqual([[ORDINARY, ...named, 100_000_000n]]);
    });
  });
});
