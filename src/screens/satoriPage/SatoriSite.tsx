// The Satori tab's own screen (Android): where the section (React Native, SatoriSectionPlugin.kt) is put, what the
// app says while it starts or once it has stopped, Back, and the section's way back to the wallet. The section draws
// everything else, over this; what the wallet asks of its own over it is SatoriPageHost's.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import type { NativeSatoriSection, SatoriSectionLoad } from '../../platform/types';
import { useSettingsStore } from '../../store/settingsStore';
import { useShownFor } from '../dapp/useFirstSecond';
import { useNav } from '../live/LiveNav';
import { useStandsInFront } from './tabFront';

/** How long the section is waited for before trying again is offered: past ten seconds a person no longer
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

export function SatoriSite({ section }: { section: NativeSatoriSection }) {
  const { openTab } = useNav();
  const theme = useSettingsStore((s) => s.settings.theme);
  const [load, setLoad] = useState<SatoriSectionLoad>('loading');
  // The shell tells only a change, so one asked for while still loading is counted by the asking.
  const [asked, setAsked] = useState(0);
  const slow = useShownFor(load === 'loading' ? `load ${asked}` : null, SLOW_MS);
  useStandsInFront();

  useEffect(() => section.onLoad(setLoad), [section]);
  // `openTab` is new at each drawing of the app: the section is listened to once.
  const open = useRef(openTab);
  useEffect(() => void (open.current = openTab), [openTab]);
  useEffect(() => section.onWallet(() => open.current('assets')), [section]);

  const put = useCallback(() => {
    const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    section.show({ top: inset('--safe-top'), edge: inset('--safe-bottom'), dark });
  }, [section, theme]);

  useEffect(() => {
    put();
    window.addEventListener('resize', put);
    return () => {
      window.removeEventListener('resize', put);
      section.hide();
    };
  }, [section, put]);

  // The section has the app's dark from `put` alone: under the system theme, the phone going light or dark is a
  // change of it too.
  useEffect(() => {
    if (theme !== 'system') return;
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    system.addEventListener('change', put);
    return () => system.removeEventListener('change', put);
  }, [theme, put]);

  // The section is asked for anew, then put: one that stopped has no view until it is.
  const again = () => {
    setAsked((n) => n + 1);
    section.reload();
    put();
  };

  // Back, once the section has nothing of its own to close (the shell asks that first), leaves the tab.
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
  // Behind the section's view, which covers this once it has something to show.
  return (
    <div className="result-screen" data-testid="satori-site">
      {load === 'stopped' ? (
        <>
          <div className="banner danger">Satori stopped last time.</div>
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
