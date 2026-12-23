// SETTINGS > NOTIFICATIONS (the Android app): one switch. On, the phone looks while the app is
// closed for money received and for news of a shared wallet or a payment channel, and shows a notice
// of each. The looking is the shell's job and the check's (platforms/android/.../alerts,
// src/services/alerts); this screen switches it on and off, says how often a closed app can look,
// and when it last did.
//
// Android's permission for notifications is asked for when the switch is turned on, and at no other
// moment. The switch reads on only while a notice could be shown: refused at the prompt, or turned
// off for the app in the phone's settings later, it reads off and says where to allow them. "Last
// looked" is how a person sees a check that has quietly stopped.

import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../components/Button';
import { Toggle } from '../../components/Toggle';
import { writeWatch } from '../../services/alerts/app';
import { when } from './LivePhoneData';
import type { AlertsStatus, NativeAlerts } from '../../platform/types';

const SWITCH = 'Notify me about money and shared wallets';
const WHAT_IS_TOLD = 'Money received, and shared wallet payments to sign or signed. Also while Satori is closed.';
/** The taps in the page openSettings opens. The quoted name is the notices' own category there (strings.xml). */
const TAPS = 'In settings, tap Notifications, then turn them on, and "Money and shared wallets" with them.';
const UNREADABLE = 'Could not read the alerts on this phone.';
/** In place of when it last looked: with no account to look at, whatever the reason, the shell runs nothing. */
const NOTHING_WATCHED = 'Nothing is watched.';
const NOTE = { fontSize: 11, margin: '10px 2px 0', lineHeight: 1.5 };

const REFRESH_MS = 5000;

function looked(status: AlertsStatus): string {
  if (status.lastRun === null) return 'It has not looked yet.';
  const last = `Last looked ${when(status.lastRun)}`;
  return status.answered ? last : `${last}, but no server answered. It looks again by itself.`;
}

interface LiveAlertsProps {
  alerts: NativeAlerts;
  /** The person has a Monero wallet. */
  monero: boolean;
}

export function LiveAlerts({ alerts, monero }: LiveAlertsProps) {
  const [status, setStatus] = useState<AlertsStatus | null>(null);
  /** Turning it on stopped at the phone's no, and goes on once notifications are allowed. */
  const [refused, setRefused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setStatus(await alerts.status());
      setError((e) => (e === UNREADABLE ? null : e));
    } catch {
      setError(UNREADABLE);
    }
  }, [alerts]);

  // The shell sends the page no events, so it is asked: while open, and on coming back.
  useEffect(() => {
    void refresh();
    const again = () => void refresh();
    const timer = setInterval(again, REFRESH_MS);
    window.addEventListener('satori-resume', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      clearInterval(timer);
      window.removeEventListener('satori-resume', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [refresh]);

  /** One thing at a time; a failure is said, not lost. */
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch {
      setError('That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const turnOn = async () => {
    let now = await alerts.status();
    if (!now.allowed) {
      await alerts.ask();
      now = await alerts.status();
    }
    setRefused(!now.allowed);
    if (!now.allowed) return setStatus(now);
    // Off, the shell keeps nothing it is given: on first, then what to watch.
    setStatus(await alerts.set(true));
    await writeWatch();
  };

  // Allowed in the phone's settings after all: finish what was begun.
  useEffect(() => {
    if (refused && status?.allowed) void run(turnOn);
    // `run` and `turnOn` are new each render and must not start it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refused, status?.allowed]);

  const onSwitch = (on: boolean) =>
    void run(async () => {
      if (on) return turnOn();
      setRefused(false);
      setStatus(await alerts.set(false));
    });

  const alert = error && (
    <div className="banner danger" role="alert" style={{ marginTop: 10 }}>
      {error}
    </div>
  );

  if (!status) return <>{alert}</>;

  const on = status.on && status.allowed;

  return (
    <div data-testid="live-alerts">
      <div className="list-row" style={{ padding: 'var(--row-pad) 0', border: 0 }}>
        <span className="row-main">
          <span className="row-title" style={{ whiteSpace: 'normal' }}>{SWITCH}</span>
          <span className="row-desc">{WHAT_IS_TOLD}</span>
        </span>
        <Toggle checked={on} onChange={onSwitch} label={SWITCH} disabled={busy} />
      </div>

      {on && (
        <p data-testid="live-alerts-looked" style={{ margin: '10px 2px 0' }}>
          {status.watched === 0 ? NOTHING_WATCHED : looked(status)}
        </p>
      )}

      {!status.allowed && (refused || status.on) && (
        <>
          <div className="banner warning" style={{ marginTop: 10 }} data-testid="live-alerts-not-allowed">
            Satori is not allowed to show notifications on this phone, so this is off. {TAPS}
          </div>
          <Button block variant="secondary" style={{ marginTop: 8 }} disabled={busy} onClick={() => void run(() => alerts.openSettings())}>
            Open settings
          </Button>
        </>
      )}

      {alert}

      <p className="text-faint" style={NOTE}>
        Open each of your wallets once after turning this on. Until then only its first address is watched.
      </p>
      <p className="text-faint" style={NOTE}>
        Android lets a closed app look about every 15 minutes at best. It looks less often while the phone sleeps, or when
        Satori has not been opened for days. Shared wallets on Base, Ethereum and similar networks are checked only every
        few hours.
      </p>
      {monero && (
        <p className="text-faint" style={NOTE}>
          Monero is not watched: it cannot be read without its view key, which stays locked.
        </p>
      )}
    </div>
  );
}
