/**
 * @vitest-environment jsdom
 *
 * The Satori tab where it is the site itself: where the page is put, what the
 * app says while it opens or cannot, and Back.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { create } from 'zustand';
import type { NativeSatoriPage, SatoriPageLoad } from '../../platform/types';
import { LiveNav, NavProvider, type HomeTab } from '../live/LiveNav';
import { useSettingsStore } from '../../store/settingsStore';
import { SatoriSite, satoriSiteTab } from './SatoriSite';

// A shell with the site's view, as the Android app is: the tests' own platform has none.
const shellView = vi.hoisted(() => ({}));
// Whether this shell's section is React Native's (the satoriNative switch); off unless a test says.
const section = vi.hoisted(() => ({ on: vi.fn(async () => false) }));
vi.mock('#platform-native', async (original) => ({
  ...(await original<object>()),
  nativeSatoriPage: shellView,
  nativeSatoriKeys: section,
}));

let tell: (load: SatoriPageLoad) => void;
let asksWallet: () => void;
const openTab = vi.fn();
const page = {
  onMessage: vi.fn(),
  send: vi.fn(),
  show: vi.fn(),
  hide: vi.fn(),
  cover: vi.fn(async () => undefined),
  reload: vi.fn(),
  onLoad: vi.fn((listener: (load: SatoriPageLoad) => void) => {
    tell = listener;
    return () => undefined;
  }),
  onWallet: vi.fn((listener: () => void) => {
    asksWallet = listener;
    return () => undefined;
  }),
} satisfies NativeSatoriPage;

const rect = (top: number, height: number) => () => ({ top, height }) as DOMRect;
const draw = () => {
  const nav = document.body.appendChild(document.createElement('nav'));
  nav.className = 'bottom-nav';
  nav.getBoundingClientRect = rect(window.innerHeight - 70, 70);
  return render(
    <NavProvider value={{ tab: 'network', section: 'home', openTab, openSettings: vi.fn() }}>
      <SatoriSite page={page} />
    </NavProvider>,
  );
};
// The wallet's screen as it is just after an unlock: still sliding in, `slid` px below where it rests.
const slidingIn = (slid: number) => {
  const frame = document.body.appendChild(document.createElement('div'));
  frame.className = 'app-frame screen-enter';
  frame.getBoundingClientRect = rect(slid, window.innerHeight);
  const nav = frame.appendChild(document.createElement('nav'));
  nav.className = 'bottom-nav';
  nav.getBoundingClientRect = rect(window.innerHeight - 70 + slid, 70);
  return { frame, nav };
};
const tab = () => (
  <NavProvider value={{ tab: 'network', section: 'home', openTab, openSettings: vi.fn() }}>
    <SatoriSite page={page} />
  </NavProvider>
);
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

describe('the Satori tab as the site', () => {
  it('puts the page above the app’s bottom bar, in the app’s dark, and takes it away when left', () => {
    const view = draw();
    expect(page.show).toHaveBeenLastCalledWith({ top: 0, bottom: 70, edge: 0, dark: true });
    expect(page.hide).not.toHaveBeenCalled();
    view.unmount();
    expect(page.hide).toHaveBeenCalledTimes(1);
  });

  it('puts it again when the screen changes size', () => {
    draw();
    page.show.mockClear();
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(page.show).toHaveBeenCalledTimes(1);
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

  it('tells the native section when the phone goes light under the system theme, while it stands', async () => {
    const phone = phoneInTheDark();
    section.on.mockResolvedValueOnce(true);
    const view = draw();
    await act(async () => undefined);
    phone.goLight();
    expect(page.show).toHaveBeenLastCalledWith({ top: 0, bottom: 70, edge: 0, dark: false });
    view.unmount();
    page.show.mockClear();
    phone.goLight();
    expect(page.show).not.toHaveBeenCalled(); // or it would come back over another screen
  });

  it('leaves the website\u2019s view as it was when the phone goes light', async () => {
    const phone = phoneInTheDark();
    draw();
    await act(async () => undefined);
    page.show.mockClear();
    phone.goLight();
    expect(page.show).not.toHaveBeenCalled();
  });

  it('ends where the bar comes to rest, though the screen is still sliding in as it is put', () => {
    slidingIn(10);
    render(tab());
    expect(page.show).toHaveBeenLastCalledWith({ top: 0, bottom: 70, edge: 0, dark: true });
  });

  it('puts it above a warning that comes to ride on the bar while the tab is open', () => {
    let resized = () => undefined as void;
    let watched: Element | null = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(told: () => void) {
          resized = told;
        }
        observe(el: Element) {
          watched = el;
        }
        disconnect() {
          watched = null;
        }
      },
    );
    const { frame, nav } = slidingIn(0);
    const content = frame.insertBefore(document.createElement('div'), nav);
    const view = render(tab(), { container: content });
    expect(watched).toBe(content);

    const strip = frame.insertBefore(document.createElement('div'), nav);
    strip.dataset.testid = 'live-history-warning';
    strip.getBoundingClientRect = rect(window.innerHeight - 110, 40);
    act(() => resized());
    expect(page.show).toHaveBeenLastCalledWith({ top: 0, bottom: 110, edge: 0, dark: true });

    view.unmount();
    expect(watched).toBeNull();
  });

  it('says it is opening, and when it cannot, why and a way to try again', () => {
    draw();
    expect(screen.getByTestId('satori-site').textContent).toContain('Opening Satori');
    act(() => tell('failed'));
    expect(screen.getByTestId('satori-site').textContent).toContain('Satori could not be reached. If your connection is fine, try again in a moment.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(page.reload).toHaveBeenCalledTimes(1);
    act(() => tell('loading'));
    expect(screen.getByTestId('satori-site').textContent).toContain('Opening Satori');
  });

  it('says the page stopped last time, and asks for it anew only when told to', () => {
    draw();
    act(() => tell('stopped'));
    expect(screen.getByTestId('satori-site').textContent).toContain('The Satori page stopped last time.');
    page.show.mockClear();
    expect(page.reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    // The shell hears it is asked for, then where to put it: a view that is gone is made there.
    expect(page.reload.mock.invocationCallOrder[0]).toBeLessThan(page.show.mock.invocationCallOrder[0]);
    expect(page.show).toHaveBeenCalledWith({ top: 0, bottom: 70, edge: 0, dark: true });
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

  it('is open: where the shell has the site’s view, the tab is the site', () => {
    expect(satoriSiteTab).toBe(shellView);
  });
});

// The shell closes the view for the day's run while the app is left (Daily.kt). This screen is still up
// then, and its view is there again only once it is put.
describe('back in the app', () => {
  const comesBack = () => act(async () => void window.dispatchEvent(new Event('satori-resume')));

  it('the page is put anew, which makes one where it was closed for a run', async () => {
    draw();
    act(() => tell('shown'));
    act(() => tell('closed'));
    page.show.mockClear();
    await comesBack();
    expect(page.show).toHaveBeenCalledTimes(1);
    expect(page.show).toHaveBeenLastCalledWith({ top: 0, bottom: 70, edge: 0, dark: true });
    expect(page.reload).not.toHaveBeenCalled();
    expect(screen.queryByText('The Satori page stopped last time.')).toBeNull();
  });

  it('nothing is put where a lock due at the same return takes the screen', async () => {
    // As the wallet's own window does it (LiveApp.tsx): at the word itself, in its store.
    const lock = create(() => ({ locked: false }));
    const due = () => lock.setState({ locked: true });
    window.addEventListener('satori-resume', due); // heard first: it was listening before the tab was
    function Wallet() {
      const locked = lock((s) => s.locked);
      useEffect(() => () => window.removeEventListener('satori-resume', due), []);
      return locked ? null : tab();
    }
    render(<Wallet />);
    page.show.mockClear();
    await comesBack();
    expect(page.show).not.toHaveBeenCalled();
    expect(page.hide).toHaveBeenCalled();
  });
});

// The site draws a bar of its own on its Home, Game and the rest (and none on Setup, or while it loads).
// The shell's view then ends at the phone's edge, over the app's bar, at the site's word: the app's page is not
// waited for, so it gives both lower limits beforehand and keeps its own bar drawn, to be there as the view goes.
describe('one bar', () => {
  const SAFE = 34;
  const BAR = 70;

  // The phone's insets and the bar's height, which jsdom does not lay out.
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('bottom-nav')) return rect(window.innerHeight - BAR, BAR)();
      return rect(0, this.getAttribute('style')?.includes('--safe-bottom') ? SAFE : 0)();
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const wallet = (on: HomeTab) => (
    <NavProvider value={{ tab: on, section: 'home', openTab, openSettings: vi.fn() }}>
      <div className="app-frame">
        <div>{on === 'network' && <SatoriSite page={page} />}</div>
        <LiveNav />
      </div>
    </NavProvider>
  );

  it('gives the view the floor above its bar and the phone’s own, and keeps the bar drawn under the view', () => {
    render(wallet('network'));
    expect(page.show).toHaveBeenLastCalledWith({ top: 0, bottom: BAR, edge: SAFE, dark: true });
    act(() => tell('shown'));
    expect(screen.queryByRole('tablist')).not.toBeNull();
    expect(page.show).toHaveBeenLastCalledWith({ top: 0, bottom: BAR, edge: SAFE, dark: true });
  });

  it('tells what is asked over the tab how much room its bar takes', () => {
    document.documentElement.removeAttribute('style');
    render(wallet('network'));
    expect(document.documentElement.style.getPropertyValue('--satori-bar-room')).toBe(`${BAR}px`);
  });

  it('with no bar to measure, ends the page above the phone’s own room', () => {
    render(tab());
    expect(page.show).toHaveBeenLastCalledWith({ top: 0, bottom: SAFE, edge: SAFE, dark: true });
  });

  it('the site’s Wallet button opens the Wallet tab', () => {
    render(wallet('network'));
    expect(openTab).not.toHaveBeenCalled();
    act(() => asksWallet());
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(openTab).toHaveBeenCalledWith('assets');
  });
});

// A slow network: the web view says nothing for as long as the site does not answer.
describe('a page that is long in coming', () => {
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

  it('offers to try again after ten seconds; a press asks for the page again and the wait starts over', () => {
    draw();
    wait(9_999);
    expect(tryAgain()).toBeNull();
    wait(1);
    expect(tryAgain()).not.toBeNull();
    expect(says()).toContain('Opening Satori');
    expect(page.reload).not.toHaveBeenCalled();

    fireEvent.click(tryAgain()!);
    expect(page.reload).toHaveBeenCalledTimes(1);
    // The shell tells the state only when it changes: asked again while it loads, it says nothing.
    expect(tryAgain()).toBeNull();
    wait(9_999);
    expect(tryAgain()).toBeNull();
    wait(1);
    fireEvent.click(tryAgain()!);
    expect(page.reload).toHaveBeenCalledTimes(2);
  });

  it('takes the button away when the page arrives late, and asks for nothing', () => {
    draw();
    wait(10_000);
    expect(tryAgain()).not.toBeNull();
    act(() => tell('shown'));
    expect(tryAgain()).toBeNull();
    wait(60_000);
    expect(tryAgain()).toBeNull();
    expect(page.reload).not.toHaveBeenCalled();
    // The site loads itself anew: that wait is counted from its start.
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
