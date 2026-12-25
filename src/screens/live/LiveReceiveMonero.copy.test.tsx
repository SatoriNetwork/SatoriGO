/**
 * @vitest-environment jsdom
 *
 * Monero Receive while the open wallet has not yet listed its addresses (it answers at the scan's first
 * pause): the screen shows the address Home shows, and Copy never copies nothing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MoneroWalletHost } from '../../services/chain/monero/scanner';

const hoisted = vi.hoisted(() => ({
  state: { address: '', activeWalletId: 'w1', monero: { chain: null, host: null as MoneroWalletHost | null } },
}));

vi.mock('../../store/liveStore', () => ({
  useLiveStore: (selector: (s: typeof hoisted.state) => unknown) => selector(hoisted.state),
}));

import { LiveReceiveMonero } from './LiveReceiveMonero';
import { NavProvider, type NavContextValue } from './LiveNav';
import { useUiStore } from '../../store/uiStore';

const NAV: NavContextValue = { tab: 'assets', section: 'home', openTab: vi.fn(), openSettings: vi.fn() };
const writeText = vi.fn(async () => {});

const byId = (id: string) => screen.getByTestId(id);
const press = async () => {
  fireEvent.click(byId('live-xmr-receive-copy'));
  await new Promise((r) => setTimeout(r, 0));
};

/** The screen over a wallet whose list of addresses has not come. */
function open(address: string, activeWalletId = 'w1') {
  Object.assign(hoisted.state, { address, activeWalletId });
  hoisted.state.monero.host = { walletId: 'w1', subaddresses: () => new Promise(() => {}) } as unknown as MoneroWalletHost;
  render(
    <NavProvider value={NAV}>
      <LiveReceiveMonero onBack={vi.fn()} />
    </NavProvider>,
  );
}

beforeEach(() => {
  writeText.mockClear();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  useUiStore.setState({ toasts: [] });
});
afterEach(cleanup);

describe('Monero Receive before the address list is there', () => {
  it('shows the address Home shows, and Copy copies it', async () => {
    open('4primaryAddress');
    expect(byId('live-xmr-receive-address').textContent).toBe('4primaryAddress');
    await waitFor(() => expect(byId('live-xmr-receive-qr').querySelector('svg, canvas, img')).not.toBeNull());
    await press();
    expect(writeText).toHaveBeenCalledWith('4primaryAddress');
    expect(byId('live-xmr-receive-copy').textContent).toBe('Copied');
  });

  it.each([
    ['there is no address yet', '', 'w1'],
    ['the address in hand is another wallet\'s', '4otherWallet', 'w2'],
  ])('when %s, a press writes nothing and says nothing, and no blank card is drawn', async (_, address, active) => {
    open(address, active);
    await press();
    expect(writeText).not.toHaveBeenCalled();
    expect(byId('live-xmr-receive-copy').textContent).toBe('Copy address');
    expect(useUiStore.getState().toasts).toEqual([]);
    expect(byId('live-xmr-receive-address').textContent).toBe('Loading…');
    expect(screen.queryByTestId('live-xmr-receive-qr')).toBeNull();
  });
});
