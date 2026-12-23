/**
 * @vitest-environment jsdom
 *
 * The Satori tab where it is the site itself: where the page is put, what the
 * app says while it opens or cannot, and Back.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { NativeSatoriPage, SatoriPageLoad } from '../../platform/types';
import { NavProvider } from '../live/LiveNav';
import { SatoriSite, satoriSiteTab } from './SatoriSite';

// A shell with the site's view, as the Android app is: the tests' own platform has none.
const shellView = vi.hoisted(() => ({}));
vi.mock('#platform-native', async (original) => ({ ...(await original<object>()), nativeSatoriPage: shellView }));

let tell: (load: SatoriPageLoad) => void;
const openTab = vi.fn();
const page = {
  onMessage: vi.fn(),
  send: vi.fn(),
  show: vi.fn(),
  hide: vi.fn(),
  cover: vi.fn(),
  reload: vi.fn(),
  onLoad: vi.fn((listener: (load: SatoriPageLoad) => void) => {
    tell = listener;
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
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('the Satori tab as the site', () => {
  it('puts the page above the app’s bottom bar, in the app’s dark, and takes it away when left', () => {
    const view = draw();
    expect(page.show).toHaveBeenLastCalledWith({ top: 0, bottom: 70, dark: true });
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

  it('ends where the bar comes to rest, though the screen is still sliding in as it is put', () => {
    slidingIn(10);
    render(tab());
    expect(page.show).toHaveBeenLastCalledWith({ top: 0, bottom: 70, dark: true });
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
    expect(page.show).toHaveBeenLastCalledWith({ top: 0, bottom: 110, dark: true });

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
    expect(page.show).toHaveBeenCalledWith({ top: 0, bottom: 70, dark: true });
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
