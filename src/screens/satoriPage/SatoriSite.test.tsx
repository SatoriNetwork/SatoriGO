/**
 * @vitest-environment jsdom
 *
 * The Satori tab's own screen: where the section is put, what the app says while it starts or once it has
 * stopped, Back, and the section's way back to the wallet.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { NativeSatoriSection, SatoriSectionLoad } from '../../platform/types';
import { NavProvider } from '../live/LiveNav';
import { useSettingsStore } from '../../store/settingsStore';
import { SatoriSite } from './SatoriSite';

let tell: (load: SatoriSectionLoad) => void;
let asksWallet: () => void;
const openTab = vi.fn();
const section = {
  show: vi.fn(),
  hide: vi.fn(),
  cover: vi.fn(async () => undefined),
  reload: vi.fn(),
  onLoad: vi.fn((listener: (load: SatoriSectionLoad) => void) => {
    tell = listener;
    return () => undefined;
  }),
  onWallet: vi.fn((listener: () => void) => {
    asksWallet = listener;
    return () => undefined;
  }),
  onRequest: vi.fn(() => () => undefined),
  onRequestDropped: vi.fn(() => () => undefined),
  answer: vi.fn(async () => undefined),
} satisfies NativeSatoriSection;

const tab = () => (
  <NavProvider value={{ tab: 'network', section: 'home', openTab, openSettings: vi.fn() }}>
    <SatoriSite section={section} />
  </NavProvider>
);
const draw = () => render(tab());
const back = () => {
  const e = new Event('satori-back', { cancelable: true });
  act(() => void window.dispatchEvent(e));
  return e.defaultPrevented;
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  useSettingsStore.setState((s) => ({ settings: { ...s.settings, theme: 'dark' } }));
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('the Satori tab', () => {
  it('puts the section on, clear of the phone’s own room, in the app’s dark, and takes it away when left', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const style = this.getAttribute('style') ?? '';
      return { top: 0, height: style.includes('--safe-top') ? 24 : style.includes('--safe-bottom') ? 34 : 0 } as DOMRect;
    });
    const view = draw();
    expect(section.show).toHaveBeenLastCalledWith({ top: 24, edge: 34, dark: true });
    expect(section.hide).not.toHaveBeenCalled();
    view.unmount();
    expect(section.hide).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('puts it again when the screen changes size', () => {
    draw();
    section.show.mockClear();
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(section.show).toHaveBeenCalledTimes(1);
  });

  // The phone in the dark, with the wallet following it; `goLight` is Android changing it in place, which neither
  // resizes the window nor changes a setting.
  const phoneInTheDark = () => {
    let dark = true;
    const heard = new Set<() => void>();
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return dark;
      },
      addEventListener: (_: string, fn: () => void) => heard.add(fn),
      removeEventListener: (_: string, fn: () => void) => heard.delete(fn),
    }));
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, theme: 'system' } }));
    return {
      goLight: () => {
        dark = false;
        act(() => [...heard].forEach((fn) => fn()));
      },
    };
  };

  it('tells the section when the phone goes light under the system theme, while it stands', () => {
    const phone = phoneInTheDark();
    const view = draw();
    phone.goLight();
    expect(section.show).toHaveBeenLastCalledWith({ top: 0, edge: 0, dark: false });
    view.unmount();
    section.show.mockClear();
    phone.goLight();
    expect(section.show).not.toHaveBeenCalled(); // or it would come back over another screen
  });

  it('says it is opening, and once it stopped says so and asks for it anew only when told to', () => {
    draw();
    expect(screen.getByTestId('satori-site').textContent).toContain('Opening Satori');
    act(() => tell('stopped'));
    expect(screen.getByTestId('satori-site').textContent).toContain('Satori stopped last time.');
    section.show.mockClear();
    expect(section.reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // The shell hears it is asked for, then where to put it: a view that is gone is made there.
    expect(section.reload.mock.invocationCallOrder[0]).toBeLessThan(section.show.mock.invocationCallOrder[0]);
    expect(section.show).toHaveBeenCalledWith({ top: 0, edge: 0, dark: true });
    act(() => tell('loading'));
    expect(screen.getByTestId('satori-site').textContent).toContain('Opening Satori');
  });

  it('Back leaves the tab, unless something over it took it', () => {
    draw();
    expect(back()).toBe(true);
    expect(openTab).toHaveBeenCalledWith('assets');
    openTab.mockClear();
    const e = new Event('satori-back', { cancelable: true });
    e.preventDefault();
    act(() => void window.dispatchEvent(e));
    expect(openTab).not.toHaveBeenCalled();
  });

  it('the section’s Wallet button opens the Wallet tab', () => {
    draw();
    expect(openTab).not.toHaveBeenCalled();
    act(() => asksWallet());
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(openTab).toHaveBeenCalledWith('assets');
  });
});

// A slow start: nothing is said until the section's first screen is drawn.
describe('a section that is long in coming', () => {
  let visibility: DocumentVisibilityState;
  const appIs = (state: DocumentVisibilityState) => {
    visibility = state;
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
  };
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  const tryAgain = () => screen.queryByRole('button', { name: 'Try again' });
  const says = () => screen.getByTestId('satori-site').textContent;

  beforeEach(() => {
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('offers to try again after ten seconds; a press asks for it again and the wait starts over', () => {
    draw();
    wait(9_999);
    expect(tryAgain()).toBeNull();
    wait(1);
    expect(tryAgain()).not.toBeNull();
    expect(says()).toContain('Opening Satori');
    expect(section.reload).not.toHaveBeenCalled();

    fireEvent.click(tryAgain()!);
    expect(section.reload).toHaveBeenCalledTimes(1);
    // The shell tells the state only when it changes: asked again while it loads, it says nothing.
    expect(tryAgain()).toBeNull();
    wait(9_999);
    expect(tryAgain()).toBeNull();
    wait(1);
    fireEvent.click(tryAgain()!);
    expect(section.reload).toHaveBeenCalledTimes(2);
  });

  it('takes the button away when the section arrives late, and asks for nothing', () => {
    draw();
    wait(10_000);
    expect(tryAgain()).not.toBeNull();
    act(() => tell('shown'));
    expect(tryAgain()).toBeNull();
    wait(60_000);
    expect(tryAgain()).toBeNull();
    expect(section.reload).not.toHaveBeenCalled();
    // It starts anew: that wait is counted from its start.
    act(() => tell('loading'));
    wait(9_999);
    expect(tryAgain()).toBeNull();
    wait(1);
    expect(tryAgain()).not.toBeNull();
  });

  it('counts nothing while the app or the tab is left', () => {
    const view = draw();
    wait(6_000);
    appIs('hidden');
    expect(vi.getTimerCount()).toBe(0);
    wait(60_000);
    appIs('visible');
    wait(9_999);
    expect(tryAgain()).toBeNull();
    wait(1);
    expect(tryAgain()).not.toBeNull();

    fireEvent.click(tryAgain()!);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
