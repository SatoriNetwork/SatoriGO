// SETTINGS > PHONE DATA (the Android app): the phone's location, sent to the person's neuron. The
// sending is the native service's (platforms/android/.../phonedata); this screen says what is
// collected, pairs with the neuron's code, asks for the permissions, switches it on and off and
// says how it goes.
//
// A permission said no to: `denied` means Android will not ask again (the plugin's Refusals.kt),
// and only then is the person sent to Android's Settings, with the taps named; otherwise the button
// asks. Either way, what was stopped goes on by itself once the permission is there. What each
// refusal leaves working follows from the service's code: without precise location nothing is sent; without "all the time" the service started here goes on after the app
// is left, and does not start again by itself after a restart or an update; without notifications
// it runs, unannounced.

import { useCallback, useEffect, useRef, useState } from 'react';
import { nativeHaptic, nativeScanQr } from '#platform-native';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/Modal';
import { Toggle } from '../../components/Toggle';
import type {
  NativePhoneData,
  NativeScanQr,
  PhoneDataPermissions,
  PhoneDataProblem,
  PhoneDataStatus,
} from '../../platform/types';

const SWITCH = 'Send my location to my neuron';
const WHERE = 'On your neuron, open Pub/Sub and tap Show my code.';
/** The taps in the page openSettings opens. */
const TAPS = {
  location: 'In settings, tap Permissions, then Location: allow it, with Use precise location on.',
  camera: 'In settings, tap Permissions, then Camera, then Allow only while using the app.',
};
/** What turning it on, or scanning, stopped at. */
type Needed = keyof typeof TAPS;
const UNREADABLE = 'Could not read the phone data on this phone.';

/** `no-location-service` takes the switch's place instead. */
const PROBLEMS: Record<Exclude<PhoneDataProblem, 'no-location-service'>, string> = {
  'scan-again': "The code on this phone no longer works. Scan your neuron's code again.",
  'no-permission': 'Nothing is sent: Satori is not allowed your precise location.',
  'location-off': "Nothing is sent: the phone's location is turned off. Swipe down from the top of the screen and turn Location on.",
  'not-started':
    'Nothing is sent: Android stopped Satori from running in the background. Tap Try again. If it comes back, open settings and set Battery to Unrestricted.',
  'no-network': 'No answer. Check the internet connection. Points wait on this phone and send by themselves.',
  'server-busy': 'The server could not take the last point. It waits on this phone and is sent again by itself.',
  'server-refused':
    'The server refused the last point, which waits on this phone. Try another network. Your neuron may also have reached its limit of 32 phones and other sources.',
};

const REFRESH_MS = 5000;

/** "12:03", with its day when that is not today. */
function when(at: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return time;
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`;
}

type Step = 'home' | 'consent' | 'code' | 'why';

export function LivePhoneData({ phone, scan = nativeScanQr }: { phone: NativePhoneData; scan?: NativeScanQr }) {
  const [status, setStatus] = useState<PhoneDataStatus | null>(null);
  const [perms, setPerms] = useState<PhoneDataPermissions | null>(null);
  const [step, setStep] = useState<Step>('home');
  /** Stopped at a permission that was not given, and goes on once it is. */
  const [blocked, setBlocked] = useState<Needed | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Whether a scan is part of turning it on, or only a new code. */
  const turningOn = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const [s, p] = await Promise.all([phone.status(), phone.permissions()]);
      setStatus(s);
      setPerms(p);
      setError((e) => (e === UNREADABLE ? null : e));
    } catch {
      setError(UNREADABLE);
    }
  }, [phone]);

  // The native side tells the page nothing, so it is asked: while open, and on coming back.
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
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    setStatus(await phone.start());
    setStep('home');
  };

  const allTheTime = async (p: PhoneDataPermissions) => {
    setPerms(p);
    if (p.background === 'prompt') return setStep('why');
    await start();
  };

  const pair = async () => {
    setBlocked(null);
    // Asked here, not by the scanner: refused there, it shows words of its own that send the person
    // to Android's Settings whether or not Android would ask again.
    let p = await phone.permissions();
    if (p.camera !== 'granted') p = await phone.request('camera');
    setPerms(p);
    if (p.camera !== 'granted') {
      setBlocked('camera');
      return setStep('code');
    }
    let code: string | null;
    try {
      code = await scan('Point the camera at the code on your neuron');
    } catch {
      setStep('code');
      // The scanner's own words are about wallet addresses.
      setError('The camera could not read a code. Try again.');
      return;
    }
    if (code === null) return setStep('code');
    setStep('home');
    try {
      setStatus(await phone.pair(code));
    } catch (err) {
      setStep('code');
      throw err;
    }
    nativeHaptic('success');
    if (turningOn.current) await allTheTime(await phone.permissions());
  };

  /** Turning it on, in order, skipping what is done or was refused before: location, notifications,
   *  the code, "all the time". Nothing stands between our words and the location prompt (Google Play). */
  const allow = async () => {
    let p = await phone.permissions();
    if (p.location !== 'granted') p = await phone.request('location');
    setPerms(p);
    if (p.location !== 'granted') {
      setBlocked('location');
      setStep('home');
      return;
    }
    if (p.notifications === 'prompt') p = await phone.request('notifications');
    setPerms(p);
    if (!status?.paired) return pair();
    await allTheTime(p);
  };

  // Allowed in the phone's Settings after all: finish what was begun.
  useEffect(() => {
    if (!blocked || perms?.[blocked] !== 'granted') return;
    setBlocked(null);
    void run(blocked === 'location' ? allow : pair);
    // `run`, `allow` and `pair` are new each render and must not start it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocked, perms]);

  // Android's Back, offered as Escape (phoneGestures.ts): from a step of ours to the switch.
  useEffect(() => {
    if (step === 'home') return;
    const back = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setError(null);
      // Leaving the code screen is "Not now"; our words lead back to what was behind them.
      if (step === 'code') setBlocked(null);
      setStep('home');
    };
    document.addEventListener('keydown', back);
    return () => document.removeEventListener('keydown', back);
  }, [step]);

  const onSwitch = (on: boolean) => {
    setBlocked(null);
    void run(async () => {
      if (!on) return setStatus(await phone.stop());
      turningOn.current = true;
      // Before a permission prompt stands what is collected (Google Play requires it).
      if (status?.paired && (await phone.permissions()).location === 'granted') await allow();
      else setStep('consent');
    });
  };

  const openSettings = () => void run(() => phone.openSettings());

  const action = (label: string, onClick: () => void, variant: 'primary' | 'secondary' = 'secondary') => (
    <Button block variant={variant} style={{ marginTop: 8 }} disabled={busy} onClick={onClick}>
      {label}
    </Button>
  );

  const alert = error && (
    <div className="banner danger" role="alert" style={{ marginTop: 10 }}>
      {error}
    </div>
  );

  const refused = (needed: Needed) => perms?.[needed] === 'denied';
  /** The one button for a permission that is missing. */
  const askOrSettings = (needed: Needed, label: string, ask: () => void) =>
    refused(needed) ? action('Open settings', openSettings, 'primary') : action(label, ask, 'primary');

  if (!status) return <>{alert}</>;

  if (step === 'consent') {
    return (
      <div data-testid="phone-data">
        <h3 style={{ margin: '4px 0 10px' }}>Send your location?</h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 6 }}>
          <p>
            Satori will collect this phone&apos;s location, also when the app is closed or not in use, with its battery level,
            connection, speed and height.
          </p>
          <p>
            It is for your neuron only. Satori&apos;s server locks each point so only your neuron can read it and passes it
            on. Only the newest one is kept on the way, still locked.
          </p>
          <p>To stop, turn the switch off here, or tap Turn off on the notification.</p>
          {!status.paired && <p className="text-dim">Next you scan your neuron&apos;s code. {WHERE}</p>}
        </div>
        {action('Yes, send my location', () => void run(allow), 'primary')}
        {action('No', () => setStep('home'))}
        {alert}
      </div>
    );
  }

  if (step === 'code') {
    return (
      <div data-testid="phone-data">
        <h3 style={{ margin: '4px 0 10px' }}>Scan your neuron&apos;s code</h3>
        <p>{WHERE}</p>
        {blocked === 'camera' && (
          <div className="banner warning" style={{ marginTop: 10 }}>
            {refused('camera')
              ? `Satori is not allowed your camera, so it cannot scan. ${TAPS.camera}`
              : 'Satori needs your camera to scan the code.'}
          </div>
        )}
        {alert}
        {askOrSettings('camera', 'Scan the code', () => void run(pair))}
        {action('Not now', () => {
          setBlocked(null);
          setError(null);
          setStep('home');
        })}
      </div>
    );
  }

  if (step === 'why') {
    return (
      <div data-testid="phone-data">
        <h3 style={{ margin: '4px 0 10px' }}>One more permission</h3>
        <p>
          So your location keeps going to your neuron with the app closed, also after a restart, choose &quot;Allow all the
          time&quot; on the next screen.
        </p>
        {action(
          'Continue',
          () =>
            void run(async () => {
              setPerms(await phone.request('background'));
              await start();
            }),
          'primary',
        )}
        {action('Not now', () => void run(start))}
        {alert}
      </div>
    );
  }

  const problem = status.problem === 'no-location-service' ? null : status.problem;
  const running = status.on && status.locationService;

  return (
    <div data-testid="phone-data">
      {/* The row has no sides, to line up with what is under it. */}
      {status.locationService ? (
        <div className="list-row" style={{ padding: 'var(--row-pad) 0', border: 0 }}>
          <span className="row-main">
            <span className="row-title" style={{ whiteSpace: 'normal' }}>{SWITCH}</span>
          </span>
          <Toggle checked={status.on} onChange={onSwitch} label={SWITCH} disabled={busy} />
        </div>
      ) : (
        <p>This phone does not have Google&apos;s location service (Google Play services), so it cannot send its location.</p>
      )}

      {running && (
        <p data-testid="phone-data-sent">
          {status.lastSent === null && status.waiting === 0 && !problem
            ? 'It is on. The first point can take a minute.'
            : `${status.lastSent === null ? 'Nothing sent yet' : `Last sent ${when(status.lastSent)}`}, ${status.waiting} waiting`}
        </p>
      )}

      {blocked === 'location' && !status.on && (
        <>
          <div className="banner warning" style={{ marginTop: 10 }}>
            Satori needs your precise location, so this is off.{refused('location') && ` ${TAPS.location}`}
          </div>
          {/* The words stand before the prompt here too. */}
          {askOrSettings('location', 'Allow location', () => setStep('consent'))}
        </>
      )}

      {problem && (
        <>
          <div className="banner warning" style={{ marginTop: 10 }} data-testid="phone-data-problem">
            {PROBLEMS[problem]}
            {problem === 'no-permission' && refused('location') && ` ${TAPS.location}`}
          </div>
          {problem === 'scan-again' &&
            action(
              'Scan again',
              () => {
                turningOn.current = false;
                void run(pair);
              },
              'primary',
            )}
          {problem === 'no-permission' && askOrSettings('location', 'Allow location', () => setStep('consent'))}
          {problem === 'not-started' && (
            <>
              {action('Try again', () => void run(start), 'primary')}
              {action('Open settings', openSettings)}
            </>
          )}
        </>
      )}

      {running && perms?.location === 'granted' && perms.background !== 'granted' && (
        <>
          <div className="banner info" style={{ marginTop: 10 }}>
            Allowed only while you use the app. It keeps sending after you leave the app, but stops if the phone restarts,
            Satori updates or Android closes it, until you open Satori again.
          </div>
          {action('Allow all the time', () => (perms.background === 'denied' ? openSettings() : setStep('why')))}
        </>
      )}

      {running && perms && perms.notifications !== 'granted' && (
        <>
          <div className="banner info" style={{ marginTop: 10 }}>
            Notifications are off. It still sends, but the phone shows no notice while it does, or when the code stops
            working.
          </div>
          {action('Open settings', openSettings)}
        </>
      )}

      {alert}

      {(status.paired || status.problem === 'scan-again') && (
        <div style={{ marginTop: 22 }}>
          {status.host && (
            <p className="text-faint" style={{ fontSize: 11, margin: 0 }}>
              Sends through {status.host}
            </p>
          )}
          {action('Forget this neuron', () => setForgetting(true))}
        </div>
      )}

      {forgetting && (
        <ConfirmModal
          title="Forget this neuron?"
          description={`This phone stops sending and deletes your neuron's code. ${waitingGone(status.waiting)}`}
          confirmLabel="Forget"
          cancelLabel="Cancel"
          danger
          onCancel={() => setForgetting(false)}
          onConfirm={() => {
            setForgetting(false);
            setBlocked(null);
            void run(async () => setStatus(await phone.forget()));
          }}
        />
      )}
    </div>
  );
}

function waitingGone(n: number): string {
  if (n === 0) return 'Any points still waiting are deleted with it.';
  return n === 1 ? '1 point still waiting is deleted with it.' : `${n} points still waiting are deleted with it.`;
}
