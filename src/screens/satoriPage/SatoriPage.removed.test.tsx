/**
 * @vitest-environment jsdom
 *
 * The wallet connected to the Satori tab is removed from the app: what the page can still ask of the
 * wallet, and what the page hears of it. The removal is the wallet's own. The keys the page was given
 * before it are the site's to keep, in its own storage: nothing here reaches them.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../../services/storage';
import { LiveWalletService } from '../../services/chain/liveWallet';
import { createElectrumClient } from '../../services/chain/electrumClient';
import type { NativeSatoriPage } from '../../platform/types';
import type { DappHostSession } from '../dapp/DappApproval';
import SatoriPageHost from './SatoriPageHost';
import { useStandsInFront } from './tabFront';

vi.mock('#worker-evm', async () => {
  const real = await import('../../services/chain/evm');
  return { loadWorkerEvm: async () => ({ ...real, createEvmProvider: () => ({ rpc: { call: vi.fn() } }) }) };
});

const ORIGIN = 'https://app.satorinet.io';
const GONE = '0x1111111111111111111111111111111111111111';
const LEFT = '0x2222222222222222222222222222222222222222';
const PAIR = { alias: 'a1'.repeat(32), nostr: 'b2'.repeat(32) };

interface Heard {
  id?: string;
  event?: string;
  result?: unknown;
  error?: { code: number; message: string };
}
function fakePage() {
  let listener: ((text: string, origin: string) => void) | null = null;
  const heard: Heard[] = [];
  const seam: NativeSatoriPage = {
    onMessage(fn) {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    send: (text) => void heard.push(JSON.parse(text)),
    cover: async () => undefined,
    show: () => undefined,
    hide: () => undefined,
    reload: () => undefined,
    onLoad: () => () => undefined,
    onWallet: () => () => undefined,
  };
  return {
    seam,
    heard,
    says: (id: string, method: string, params?: unknown) =>
      act(async () => listener?.(JSON.stringify({ id, method, params }), ORIGIN)),
  };
}

/** The app as it is open: on the wallet whose address is `address`. */
const session = (activeWalletId: string, address: string) =>
  ({
    service: { getAddress: () => address, satoriDerivedKeys: () => PAIR },
    unlocked: true,
    activeWalletId,
    sendNeedsPassword: false,
    verifyPassword: async () => true,
  }) as unknown as DappHostSession;

/** The tab's own screen, which says it is in front for as long as it is drawn: the person is on the tab. */
function OnTheTab() {
  useStandsInFront();
  return null;
}

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  await getStorage().set('liveWallets', {
    version: 1,
    activeId: 'w1',
    wallets: [
      { id: 'w1', name: 'Mine', address: GONE, family: 'evm', vault: { version: 1 } },
      { id: 'w2', name: 'Second', address: LEFT, family: 'evm', vault: { version: 1 } },
    ],
  });
  render(<OnTheTab />);
});
afterEach(() => cleanup());

describe('the connected wallet is removed', () => {
  it('the page is told nothing, and gets no account, signature, transaction or key of it again', async () => {
    const page = fakePage();
    const view = render(<SatoriPageHost page={page.seam} session={session('w1', GONE)} />);
    await page.says('c', 'eth_requestAccounts');
    // As a person does: once the button takes a press (a yes, after its first second).
    await waitFor(() => expect((screen.getByTestId('dapp-approve') as HTMLButtonElement).disabled).toBe(false), { timeout: 3000 });
    await act(async () => fireEvent.click(screen.getByTestId('dapp-approve')));
    await page.says('k', 'satori_derivedKeys', [GONE]);
    await waitFor(() => expect(page.heard).toHaveLength(2));
    expect(page.heard).toEqual([
      { id: 'c', result: [GONE] },
      { id: 'k', result: PAIR },
    ]);

    await act(async () => new LiveWalletService(createElectrumClient()).removeWallet('w1'));
    view.rerender(<SatoriPageHost page={page.seam} session={session('w2', LEFT)} />);
    expect(page.heard).toHaveLength(2); // no accountsChanged, no word of any kind

    await page.says('a', 'eth_accounts');
    await page.says('s', 'personal_sign', ['0x6869', GONE]);
    await page.says('t', 'eth_sendTransaction', [{ from: GONE, to: LEFT, value: '0x1' }]);
    await page.says('again', 'satori_derivedKeys', [GONE]);
    await waitFor(() => expect(page.heard).toHaveLength(6));
    expect(page.heard.slice(2)).toEqual([
      { id: 'a', result: [] },
      { id: 's', error: expect.objectContaining({ code: 4100 }) },
      { id: 't', error: expect.objectContaining({ code: 4100 }) },
      { id: 'again', error: expect.objectContaining({ code: 4100 }) },
    ]);
    expect(screen.queryByTestId('dapp-approval')).toBeNull();

    // What the site does before it signs: asks for the account. That offers the wallet now open.
    await page.says('r', 'eth_requestAccounts');
    await waitFor(() => expect(screen.getByTestId('dapp-wallet-name').textContent).toBe('Second'));
  });
});
