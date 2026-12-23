/**
 * @vitest-environment jsdom
 *
 * On a Receive screen the words "Copy address" are the button. As a caption beside
 * an icon they were what a finger took for one, and a tap on them did nothing.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const hoisted = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));

vi.mock('../../store/liveStore', () => {
  const useLiveStore = (selector: (s: typeof hoisted.state) => unknown) => selector(hoisted.state);
  useLiveStore.getState = () => hoisted.state;
  return { useLiveStore };
});
vi.mock('../../services/clipboard', () => ({ copyText: vi.fn(async () => true) }));

import { copyText } from '../../services/clipboard';
import { LiveReceiveMonero } from './LiveReceiveMonero';
import { LiveReceiveNeb } from './LiveReceiveNeb';
import { LiveReceiveTao } from './LiveReceiveTao';
import { LiveReceiveZcash } from './LiveReceiveZcash';
import { NavProvider, type NavContextValue } from './LiveNav';

const NAV: NavContextValue = { tab: 'assets', section: 'home', openTab: vi.fn(), openSettings: vi.fn() };
// Stands for each chain's address: the screen only has to hand on what it shows.
const ADDR = 'the-address-on-the-screen';

const wallet = (family: string) => ({ wallets: [{ id: 'w1', family, address: ADDR }], activeWalletId: 'w1' });
const host = {
  walletId: 'w1',
  primaryAddress: async () => ADDR,
  subaddresses: async () => [{ major: 0, minor: 0, address: ADDR, label: '', used: false }],
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the words "Copy address" copy the address', () => {
  it.each([
    ['Monero', LiveReceiveMonero, { monero: { chain: { displayName: 'Monero' }, host, sync: null } }],
    ['NEB', LiveReceiveNeb, wallet('neb')],
    ['Bittensor', LiveReceiveTao, wallet('tao')],
    ['Zcash', LiveReceiveZcash, { ...wallet('zcash'), zcash: { chain: { displayName: 'Zcash' } } }],
  ])('on the %s Receive screen', async (_chain, Screen, state) => {
    hoisted.state = state;
    render(
      <NavProvider value={NAV}>
        <Screen onBack={vi.fn()} />
      </NavProvider>,
    );
    // Monero reads its address first: until then there is nothing to copy.
    await screen.findByText(ADDR);
    fireEvent.click(screen.getByText('Copy address'));
    expect(copyText).toHaveBeenCalledWith(ADDR, expect.any(Number), { secret: undefined });
  });
});
