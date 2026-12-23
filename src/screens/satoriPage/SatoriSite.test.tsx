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
const back = () => {
  const e = new Event('satori-back', { cancelable: true });
  act(() => void window.dispatchEvent(e));
  return e.defaultPrevented;
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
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

  it('says it is opening, and when it cannot, why and a way to try again', () => {
    draw();
    expect(screen.getByTestId('satori-site').textContent).toContain('Opening Satori');
    act(() => tell('failed'));
    expect(screen.getByTestId('satori-site').textContent).toContain('Satori could not be reached. Check your connection.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(page.reload).toHaveBeenCalledTimes(1);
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

  it('is shut: no build shows it yet', () => {
    expect(satoriSiteTab).toBeNull();
  });
});
