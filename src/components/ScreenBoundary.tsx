// The Android app's one error boundary, round the whole app (main.tsx). Without it a screen that throws while
// it is drawn leaves the page empty, and a person who sees only dark may uninstall, which deletes their keys.
// It stands by itself: no store, setting or wallet service, and nothing of the error, whose message may hold an
// address. It keeps, sends and logs nothing, and only a press reloads.
// Where it comes at every open (the vault's key gone, its files still there) nothing here opens the wallets:
// the last sentence says what does.

import { Component, type ReactNode } from 'react';
import { appName } from '../platform/shell';
import { getAppVersion } from '../services/constants';
import { Button } from './Button';

export class ScreenBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="app-frame" data-testid="could-not-show" role="alert">
        <div className="lock-screen">
          <h2 style={{ marginBottom: 14 }}>This screen could not be shown</h2>
          <p style={{ marginBottom: 10 }}>Nothing was deleted.</p>
          <p className="text-dim" style={{ marginBottom: 18 }}>
            Do not uninstall the app or clear its data: that would delete your wallets.
          </p>
          <Button block onClick={() => window.location.reload()}>
            Open again
          </Button>
          <p className="text-dim" style={{ fontSize: 12, marginTop: 14 }}>
            If this comes back every time, your recovery phrase, private key or backup file opens your wallets on
            another phone.
          </p>
          <p className="text-faint" style={{ fontSize: 11, marginTop: 14 }}>
            {appName()} v{getAppVersion()}
          </p>
        </div>
      </div>
    );
  }
}
