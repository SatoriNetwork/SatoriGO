// The Satori tab as the Satori site itself, in the shell's web view of its own
// (Android): where that view is put (under the status bar, above the app's
// bottom bar; where the site draws a bar of its own, the shell takes it down to
// the phone's edge instead, over the app's), what the app says while it opens or
// cannot, Back, and the site's way back to the wallet. The site draws everything
// else; its requests of the wallet are SatoriPageHost's.

import { useCallback, useEffect, useRef, useState } from 'react';
import { nativeSatoriKeys, nativeSatoriPage } from '#platform-native';
import { Button } from '../../components/Button';
import type { NativeSatoriPage, SatoriPageLoad } from '../../platform/types';
import { useSettingsStore } from '../../store/settingsStore';
import { useShownFor } from '../dapp/useFirstSecond';
import { useNav } from '../live/LiveNav';
import { useStandsInFront } from './tabFront';

/** Whether the app's Satori tab is the site, where the shell has the view for it. */
export const SATORI_SITE_IN_TAB = true;

export const satoriSiteTab: NativeSatoriPage | null = SATORI_SITE_IN_TAB ? nativeSatoriPage : null;

/** How long a page is waited for before trying again is offered: past ten seconds a person no longer
 *  keeps their mind on a wait (Nielsen's limit). */
const SLOW_MS = 10_000;

/** One of the phone's insets (global.css), in CSS px. */
function inset(name: '--safe-top' | '--safe-bottom'): number {
  const probe = document.body.appendChild(document.createElement('div'));
  probe.style.cssText = `position:fixed;top:0;height:var(${name}, 0px)`;
  const height = probe.getBoundingClientRect().height || 0;
  probe.remove();
  return height;
}

/** Where the page goes, in CSS px: below the status bar's room, above the bottom bar (and above the
 *  strip that rides on it, when there is one), or, under a bar of its own, above the phone's own room.
 *  With no bar to measure (as a lock takes the screen), above the phone's own room. */
function place(): { top: number; bottom: number; edge: number } {
  const top = inset('--safe-top');
  const edge = inset('--safe-bottom');
  const floor = document.querySelector('[data-testid="live-history-warning"]') ?? document.querySelector('.bottom-nav');
  if (!floor) return { top, bottom: edge, edge };
  // Measured within the screen it stands on, which fills the window and may still be sliding in
  // (.screen-enter, after an unlock among others): where the bar is in it is where it comes to rest.
  const slid = floor.closest('.app-frame')?.getBoundingClientRect().top ?? 0;
  return { top, bottom: window.innerHeight - (floor.getBoundingClientRect().top - slid), edge };
}

export function SatoriSite({ page }: { page: NativeSatoriPage }) {
  const { openTab } = useNav();
  const theme = useSettingsStore((s) => s.settings.theme);
  const [load, setLoad] = useState<SatoriPageLoad>('loading');
  const behind = useRef<HTMLDivElement>(null);
  // The shell tells only a change, so a page asked for while still loading is counted by the asking.
  const [asked, setAsked] = useState(0);
  const slow = useShownFor(load === 'loading' ? `load ${asked}` : null, SLOW_MS);

  useStandsInFront();

  useEffect(() => page.onLoad(setLoad), [page]);

  // `openTab` is new at each drawing of the app: the page is listened to once.
  const open = useRef(openTab);
  useEffect(() => void (open.current = openTab), [openTab]);
  useEffect(() => page.onWallet(() => open.current('assets')), [page]);

  const put = useCallback(() => {
    const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const at = place();
    // What is asked over the tab ends above the bar until the view is out of its way (SatoriPageHost).
    document.documentElement.style.setProperty('--satori-bar-room', `${at.bottom}px`);
    page.show({ ...at, dark });
  }, [page, theme]);

  useEffect(() => {
    put();
    window.addEventListener('resize', put);
    // The warning above the bar (LiveNav) comes and goes while the tab is open, and the room the
    // screen leaves the tab changes with it.
    const room = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(put);
    if (behind.current?.parentElement) room?.observe(behind.current.parentElement);
    return () => {
      room?.disconnect();
      window.removeEventListener('resize', put);
      page.hide();
    };
  }, [page, put]);

  // The section, where it is React Native's, has the app's dark from `put` alone: under the system theme,
  // the phone going light or dark is a change of it too. The website's view is left as it was.
  useEffect(() => {
    if (theme !== 'system') return;
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    let current = true;
    void nativeSatoriKeys?.on().then(
      (on) => void (current && on && system.addEventListener('change', put)),
      () => undefined,
    );
    return () => {
      current = false;
      system.removeEventListener('change', put);
    };
  }, [theme, put]);

  // The page is asked for anew, then put: one that stopped has no view until it is.
  const again = () => {
    setAsked((n) => n + 1);
    page.reload();
    put();
  };

  // The shell closes the view for a day's run made while the app is left, this screen still up: put anew at
  // each return, which makes one. By an effect, so that a lock due at the same return takes this screen
  // first and no page is made behind it.
  const [returns, setReturns] = useState(0);
  useEffect(() => {
    const back = () => setReturns((n) => n + 1);
    window.addEventListener('satori-resume', back);
    return () => window.removeEventListener('satori-resume', back);
  }, []);
  useEffect(() => {
    if (returns) put();
  }, [returns, put]);

  // Back, once the page has nothing of its own to go back to (the shell asks that first), leaves the tab.
  useEffect(() => {
    const back = (e: Event) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      openTab('assets');
    };
    window.addEventListener('satori-back', back);
    return () => window.removeEventListener('satori-back', back);
  }, [openTab]);

  const tryAgain = (
    <Button variant="secondary" onClick={again}>
      Try again
    </Button>
  );

  // Behind the page's view, which covers this once it has something to show.
  return (
    <div ref={behind} className="result-screen" data-testid="satori-site">
      {load === 'failed' || load === 'stopped' ? (
        <>
          <div className="banner danger">
            {load === 'stopped' ? 'The Satori page stopped last time.' : 'Satori could not be reached. If your connection is fine, try again in a moment.'}
          </div>
          {tryAgain}
        </>
      ) : (
        <>
          <span className="spinner lg" style={{ color: 'var(--accent)' }} />
          <p className="text-dim">Opening Satori…</p>
          {slow && tryAgain}
        </>
      )}
    </div>
  );
}
