// The bottom tab bar, shared by EVERY wallet screen.
//
// It used to live inside LiveHome, so it vanished the moment you opened Settings (or
// Send, or an asset), stranding you with only a Back arrow. It is now a component
// that each screen renders, fed by a context that LiveApp provides, so no screen has
// to thread navigation props through its own props.
//
// It is deliberately NOT rendered on the lock or onboarding screens: there is no
// wallet to navigate yet.
import { createContext, useContext } from 'react';
import { AlertTriangle, History, Settings, Wallet } from 'lucide-react';

import { BrandLogo } from '../../components/BrandLogo';
import { backHeld } from '../../services/phoneGestures';
import { useLiveStore } from '../../store/liveStore';
import { useSiteBar } from '../satoriPage/tabFront';
import { useShownUnread } from './foldedActivity';

/** Which of the home screen's inner tabs is showing. */
export type HomeTab = 'assets' | 'network' | 'activity';

/** Where in the wallet we are, for the purpose of highlighting a tab. */
export type NavSection = 'home' | 'settings' | 'other';

export interface NavContextValue {
  tab: HomeTab;
  section: NavSection;
  /** Go to the home screen and show this tab. */
  openTab(tab: HomeTab): void;
  openSettings(): void;
}

const NavContext = createContext<NavContextValue | null>(null);

export const NavProvider = NavContext.Provider;

export function useNav(): NavContextValue {
  const ctx = useContext(NavContext);
  if (!ctx) throw new Error('useNav used outside a NavProvider');
  return ctx;
}

/** `onSettings` is what the Settings tab does on a page under Settings, where `openSettings` asks
 *  for the view already shown and so changes nothing. */
export function LiveNav({ onSettings }: { onSettings?(): void }) {
  const { tab, section, openTab, openSettings } = useNav();
  const unreadActivity = useShownUnread();
  // A server that ANSWERED and refused one of this wallet's addresses ("history
  // too large"). It has to be said out loud somewhere: the wallet is online, the
  // balance is right, and Activity is silently and permanently incomplete —
  // which reads as a broken wallet unless we explain it. The strip rides above
  // the tab bar, so it reaches the user from every screen the bar appears on
  // rather than only from the one tab that happens to show the list.
  const historyIssue = useLiveStore((s) => s.historyIssue);
  const siteBar = useSiteBar();

  // A tab is only "current" while we are actually on the home screen; from Settings,
  // no home tab is selected.
  const onHome = section === 'home';
  // The Satori site draws a bar of its own on the Satori tab, with the way back to the wallet: one bar at a time.
  if (siteBar && onHome && tab === 'network') return null;

  // A screen that waits for the answer to what it sent disables its Back: a tab does not leave it either.
  const unlessHeld = (go: () => void) => () => {
    if (!backHeld(document)) go();
  };

  return (
    <>
      {historyIssue && (
        <div
          data-testid="live-history-warning"
          role="status"
          title={historyIssue.serverMessage}
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 7,
            padding: '7px 11px',
            borderTop: '1px solid var(--border)',
            background: 'var(--warning-bg)',
            color: 'var(--text-dim)',
            fontSize: 11,
            lineHeight: 1.35,
          }}
        >
          <AlertTriangle size={13} color="var(--warning)" style={{ flex: '0 0 auto', marginTop: 1 }} />
          <span>{historyIssue.message}</span>
        </div>
      )}
      <nav className="bottom-nav" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={onHome && tab === 'assets'}
          className="nav-item"
          onClick={unlessHeld(() => openTab('assets'))}
          data-testid="live-tab-assets"
        >
          <Wallet size={19} />
          Wallet
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={onHome && tab === 'activity'}
          className="nav-item"
          onClick={unlessHeld(() => openTab('activity'))}
          data-testid="live-tab-activity"
          style={{ position: 'relative' }}
        >
          <span style={{ position: 'relative', display: 'inline-flex' }}>
            <History size={19} />
            {unreadActivity > 0 && (
              <span
                data-testid="live-activity-badge"
                aria-label={`${unreadActivity} new`}
                style={{
                  position: 'absolute',
                  /* Beside the icon's corner, not over its face (1.6.6): "9+"
                     used to cover half the clock. */
                  top: -6,
                  left: '100%',
                  marginLeft: -6,
                  minWidth: 15,
                  height: 15,
                  padding: '0 3px',
                  borderRadius: 8,
                  background: 'var(--danger)',
                  color: '#fff',
                  fontSize: 9,
                  fontWeight: 700,
                  lineHeight: '15px',
                  textAlign: 'center',
                  boxShadow: '0 0 0 2px var(--bg)',
                }}
              >
                {unreadActivity > 9 ? '9+' : unreadActivity}
              </span>
            )}
          </span>
          Activity
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'settings'}
          className="nav-item"
          onClick={unlessHeld(onSettings ?? openSettings)}
          data-testid="live-settings-btn"
        >
          <Settings size={19} />
          Settings
        </button>
        {/* Satori Network. Last in the row and labelled like its neighbours since
            1.6.4: a bare mark did not say it was a tab or where it led. */}
        <button
          type="button"
          role="tab"
          aria-selected={onHome && tab === 'network'}
          className="nav-item nav-item-mark"
          onClick={unlessHeld(() => openTab('network'))}
          data-testid="live-tab-network"
          aria-label="Satori Network"
          title="Satori Network"
        >
          <BrandLogo slot="satori" size={19} alt="" />
          Satori
        </button>
      </nav>
    </>
  );
}
