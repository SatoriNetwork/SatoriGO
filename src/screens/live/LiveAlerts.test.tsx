/**
 * @vitest-environment jsdom
 *
 * Settings > Notifications in the Android app: the one switch of the alerts, through the rendered
 * screen, with a stand-in for the phone.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LiveAlerts } from './LiveAlerts';
import type { AlertsStatus, NativeAlerts } from '../../platform/types';

/** What was asked of the phone and of the app, in order. */
const calls = vi.hoisted(() => [] as string[]);
vi.mock('../../services/alerts/app', () => ({
  writeWatch: async () => void calls.push('writeWatch'),
}));

const SWITCH = 'Notify me about money and shared wallets';
const WHAT_IS_TOLD = 'Money received, and shared wallet payments to sign or signed. Also while Satori is closed.';
const NOT_ALLOWED =
  'Satori is not allowed to show notifications on this phone, so this is off. In settings, tap Notifications, then turn them on, and "Money and shared wallets" with them.';
const NO_ANSWER = ', but no server answered. It looks again by itself.';
const HOW_OFTEN =
  'Android lets a closed app look about every 15 minutes at best. It looks less often while the phone sleeps, or when Satori has not been opened for days. Shared wallets on Base, Ethereum and similar networks are checked only every few hours.';
const MONERO = 'Monero is not watched: it cannot be read without its view key, which stays locked.';
const NOTHING_WATCHED = 'Nothing is watched.';
const FIRST_ADDRESS =
  'Open each of your wallets once after turning this on. Until then only its first address is watched.';

/** A phone whose prompt for notifications is answered as `asking` says. */
function fakePhone(start: Partial<AlertsStatus> = {}, asking: 'allowed' | 'refused' = 'allowed') {
  const state: AlertsStatus = { on: false, allowed: false, lastRun: null, answered: false, watched: null, ...start };
  const now = async () => ({ ...state });
  const alerts: NativeAlerts = {
    set: async (on) => {
      calls.push(`set(${on})`);
      state.on = on;
      if (!on) Object.assign(state, { lastRun: null, answered: false, watched: null });
      return now();
    },
    status: now,
    ask: async () => {
      calls.push('ask');
      if (asking === 'allowed') state.allowed = true;
    },
    openSettings: async () => void calls.push('openSettings'),
    watch: async () => undefined,
    watching: async () => null,
    shown: async () => undefined,
    opened: async () => null,
  };
  return { alerts, state };
}

async function show(start: Partial<AlertsStatus> = {}, asking: 'allowed' | 'refused' = 'allowed', monero = false) {
  const phone = fakePhone(start, asking);
  render(<LiveAlerts alerts={phone.alerts} monero={monero} />);
  await screen.findByRole('switch', { name: SWITCH });
  return phone;
}

const theSwitch = () => screen.getByRole('switch', { name: SWITCH });
const reads = () => theSwitch().getAttribute('aria-checked');
const text = () => screen.getByTestId('live-alerts').textContent ?? '';
const looked = () => screen.queryByTestId('live-alerts-looked')?.textContent ?? null;
const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
/** Today at 12:03, whenever the test runs. */
const today = new Date().setHours(12, 3, 0, 0);
const comeBack = () => window.dispatchEvent(new Event('satori-resume'));

afterEach(() => {
  cleanup();
  calls.length = 0;
});

describe('The alerts switch', () => {
  it('is off until it is turned on, and asks the phone for nothing by being shown', async () => {
    await show();
    expect(reads()).toBe('false');
    comeBack();
    await waitFor(() => expect(screen.queryByText(NOT_ALLOWED)).toBeNull());
    expect(calls).toEqual([]);
    expect(looked()).toBeNull();
  });

  it('turned on, asks for notifications, switches on, and only then writes what to watch', async () => {
    await show();
    fireEvent.click(theSwitch());
    await waitFor(() => expect(calls).toEqual(['ask', 'set(true)', 'writeWatch']));
    expect(reads()).toBe('true');
  });

  it('asks for nothing where notifications are allowed already', async () => {
    await show({ allowed: true });
    fireEvent.click(theSwitch());
    await waitFor(() => expect(calls).toEqual(['set(true)', 'writeWatch']));
  });

  it('refused, stays off and says so, with the way to the settings of the phone', async () => {
    await show({}, 'refused');
    fireEvent.click(theSwitch());
    expect((await screen.findByTestId('live-alerts-not-allowed')).textContent).toBe(NOT_ALLOWED);
    expect(calls).toEqual(['ask']);
    expect(reads()).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    await waitFor(() => expect(calls).toEqual(['ask', 'openSettings']));
  });

  it('goes on by itself once notifications are allowed in the settings of the phone', async () => {
    const phone = await show({}, 'refused');
    fireEvent.click(theSwitch());
    await screen.findByTestId('live-alerts-not-allowed');
    phone.state.allowed = true;
    comeBack();
    await waitFor(() => expect(calls).toEqual(['ask', 'set(true)', 'writeWatch']));
    expect(reads()).toBe('true');
    expect(screen.queryByTestId('live-alerts-not-allowed')).toBeNull();
  });

  it('does not read on while notifications are turned off for the app, and says so', async () => {
    const phone = await show({ on: true, allowed: false, lastRun: today, answered: true });
    expect(reads()).toBe('false');
    expect(screen.getByTestId('live-alerts-not-allowed').textContent).toBe(NOT_ALLOWED);
    expect(looked()).toBeNull();
    // Turned on again there: it was never switched off here.
    phone.state.allowed = true;
    comeBack();
    await waitFor(() => expect(reads()).toBe('true'));
    expect(screen.queryByTestId('live-alerts-not-allowed')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('on, says when it last looked', async () => {
    const phone = await show({ on: true, allowed: true, lastRun: today, answered: true });
    expect(looked()).toBe(`Last looked ${time(today)}`);
    // A look made while the screen is open shows when the person comes back to it.
    phone.state.lastRun = today + 60_000;
    comeBack();
    await waitFor(() => expect(looked()).toBe(`Last looked ${time(today + 60_000)}`));
  });

  it('on, says that it has not looked yet', async () => {
    await show({ on: true, allowed: true });
    expect(looked()).toBe('It has not looked yet.');
  });

  it('on, says when it looked and no server answered', async () => {
    await show({ on: true, allowed: true, lastRun: today, answered: false });
    expect(looked()).toBe(`Last looked ${time(today)}${NO_ANSWER}`);
  });

  it('on, says that nothing is watched where the phone keeps no account to look at, whatever a run left behind', async () => {
    await show({ on: true, allowed: true, watched: 0 });
    expect(looked()).toBe(NOTHING_WATCHED);
    cleanup();
    await show({ on: true, allowed: true, watched: 0, lastRun: today, answered: false }, 'allowed', true);
    expect(looked()).toBe(NOTHING_WATCHED);
    cleanup();
    await show({ watched: 0 });
    expect(text()).not.toContain(NOTHING_WATCHED);
  });

  it('on, does not say so before the phone is told what to watch, as on turning on, nor while it watches an account', async () => {
    await show({ allowed: true });
    fireEvent.click(theSwitch());
    await waitFor(() => expect(calls).toEqual(['set(true)', 'writeWatch']));
    expect(looked()).toBe('It has not looked yet.');
    cleanup();
    await show({ on: true, allowed: true, watched: 2 }, 'allowed', true);
    expect(looked()).toBe('It has not looked yet.');
  });

  it('turned off, switches off and does nothing else', async () => {
    await show({ on: true, allowed: true, lastRun: today, answered: true });
    fireEvent.click(theSwitch());
    await waitFor(() => expect(reads()).toBe('false'));
    expect(calls).toEqual(['set(false)']);
    expect(looked()).toBeNull();
  });

  it('says under it what it tells of', async () => {
    await show();
    const row = screen.getByText(SWITCH).closest<HTMLElement>('.list-row')!;
    expect(row.querySelector('.row-desc')!.textContent).toBe(WHAT_IS_TOLD);
  });

  it('stands in line with the words under it: its row has no room at its sides and no frame', async () => {
    await show();
    const row = screen.getByText(SWITCH).closest<HTMLElement>('.list-row')!;
    expect(row.getAttribute('style')).toBe('padding: var(--row-pad) 0; border: 0px;');
  });

  it('says how often a closed app can look, off and on', async () => {
    await show();
    expect(text()).toContain(HOW_OFTEN);
    cleanup();
    await show({ on: true, allowed: true });
    expect(text()).toContain(HOW_OFTEN);
  });

  it('says that until each wallet is opened only its first address is watched, off and on', async () => {
    await show();
    expect(text()).toContain(FIRST_ADDRESS);
    cleanup();
    await show({ on: true, allowed: true });
    expect(text()).toContain(FIRST_ADDRESS);
  });

  it('says that Monero is not watched, only to a person who has a Monero wallet', async () => {
    await show({}, 'allowed', true);
    expect(text()).toContain(MONERO);
    cleanup();
    await show();
    expect(text()).not.toContain('Monero');
  });

  it('says so when the phone does not take the switch', async () => {
    const phone = await show({ allowed: true });
    phone.alerts.set = async () => Promise.reject(new Error('not kept'));
    fireEvent.click(theSwitch());
    expect((await screen.findByRole('alert')).textContent).toBe('That did not work. Try again.');
    expect(reads()).toBe('false');
    expect(calls).toEqual([]);
  });
});
