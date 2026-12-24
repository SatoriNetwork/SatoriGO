// SETTINGS > PHONE DATA (the Android app): the phone's location, sent to the person's neuron. The
// sending is the native service's (platforms/android/.../phonedata); this screen says what is
// collected, pairs with the neuron's code, asks for the permissions, switches it on and off and
// says how it goes. A scanned code is whoever made it's, so the address it sends to is shown, and the
// person says yes to it, before the code is kept.
//
// Location or notifications said no to: `denied` means Android will not ask again (the app's
// Refusals.kt), and only then is the person sent to Android's Settings for it, with the taps named;
// otherwise the button asks. Either way, what was stopped goes on once the permission is there and
// the app is on screen, with no further tap. The camera's part is the whole app's (CameraRefused.tsx). What each
// refusal leaves working follows from the service's code: without precise location nothing is sent; without "all the time" the service
// started here goes on after the app is left, and does not start again by itself after a restart or
// an update; without notifications it runs, unannounced.

import { useCallback, useEffect, useRef, useState } from 'react';
import { nativeHaptic, nativeScanQr } from '#platform-native';
import { Button } from '../../components/Button';
import { ConfirmModal } from '../../components/Modal';
import { Toggle } from '../../components/Toggle';
import { CameraRefused, cameraRefusal, useCameraRefusal } from './CameraRefused';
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
const LOCATION_TAPS = 'In settings, tap Permissions, then Location: allow it, with Use precise location on.';
const NOTIFICATION_TAPS = 'In settings, tap Notifications, then turn them on.';
/** Android tells a stopped service nothing of a permission given: opening the app starts it. */
const RESUMES = 'Once it is allowed, sending starts again when you open Satori.';
const UNREADABLE = 'Could not read the phone data on this phone.';

/** `no-location-service` takes the switch's place instead. */
const PROBLEMS: Record<Exclude<PhoneDataProblem, 'no-location-service'>, string> = {
  'scan-again': "The code on this phone no longer works. Scan your neuron's code again.",
  'no-permission': 'Nothing is sent: Satori is not allowed your precise location.',
  'location-off': "No new points are taken: the phone's location is turned off. Swipe down from the top of the screen and turn Location on.",
  'not-started':
    'Nothing is sent: Android stopped Satori from running in the background. Tap Try again. If it comes back, open settings and set Battery to Unrestricted.',
  'no-network': 'No answer. Check the internet connection. Points wait on this phone and send by themselves.',
  'server-busy': 'The server could not take the last point. It waits on this phone and is sent again by itself.',
  'server-refused':
    'The server refused the last point, which waits on this phone. Try switching between Wi-Fi and mobile data. Your neuron may also have reached its limit of 32 phones and other sources.',
};

const REFRESH_MS = 5000;

/** The shell sends the page no events, so it is asked: at once, while open, and on coming back. */
export function useAskedWhileOpen(refresh: () => Promise<void>): void {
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
}

export function when(at: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return time;
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`;
}

/** Said before the code is deleted: by Forget here, and by removing the last wallet (LiveSettings). */
export const STOPS_AND_DELETES = "This phone stops sending your location and deletes your neuron's code";

/** A code is kept on this phone, one that still works or not: there is something to forget. */
export const isSetUp = (s: PhoneDataStatus): boolean => s.paired || s.problem === 'scan-again';

type Step = 'home' | 'consent' | 'code' | 'where' | 'why';

interface LivePhoneDataProps {
  phone: NativePhoneData;
  scan?: NativeScanQr;
}

export function LivePhoneData({ phone, scan = nativeScanQr }: LivePhoneDataProps) {
  const [status, setStatus] = useState<PhoneDataStatus | null>(null);
  const [perms, setPerms] = useState<PhoneDataPermissions | null>(null);
  const [step, setStep] = useState<Step>('home');
  /** The code just scanned, and where it sends to, while the person is asked about it. */
  const [scanned, setScanned] = useState<{ code: string; host: string } | null>(null);
  /** Turning it on stopped at the location, and goes on once it is given. */
  const [blocked, setBlocked] = useState(false);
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

  useAskedWhileOpen(refresh);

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

  /** A scan, up to the question about where its code sends to. */
  const pair = async () => {
    setBlocked(false);
    setCamera(null);
    let code: string | null;
    try {
      // Nothing of the wallet is on these screens: our words are read behind the camera's prompt.
      code = await scan('Point the camera at the code on your neuron', { readBehind: true });
    } catch (err) {
      setStep('code');
      const refusal = cameraRefusal(err);
      // The scanner's own words are about wallet addresses.
      if (refusal) setCamera(refusal);
      else setError('The camera could not read a code. Try again.');
      return;
    }
    if (code === null) return setStep('code');
    try {
      setScanned({ code, host: await phone.hostOf(code) });
    } catch (err) {
      setStep('code');
      throw err;
    }
    setStep('where');
  };

  /** Yes to that address: the code is kept. */
  const keep = async (code: string) => {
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

  /** Turning it on. Nothing may stand between our words and the location prompt (Google Play). */
  const allow = async () => {
    let p = await phone.permissions();
    if (p.location !== 'granted') p = await phone.request('location');
    setPerms(p);
    if (p.location !== 'granted') {
      setBlocked(true);
      setStep('home');
      return;
    }
    if (p.notifications === 'prompt') p = await phone.request('notifications');
    setPerms(p);
    if (!status?.paired) return pair();
    await allTheTime(p);
  };

  const [camera, setCamera] = useCameraRefusal(() => void run(pair));

  // Allowed in the phone's Settings after all: finish what was begun.
  useEffect(() => {
    if (!blocked || perms?.location !== 'granted') return;
    setBlocked(false);
    void run(allow);
    // `run` and `allow` are new each render and must not start it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocked, perms]);

  /** From a step of ours to the switch: the words' "No", the code screen's "Not now", and Android's Back.
   *  Nothing that was stopped goes on by itself after one. */
  const leaveStep = useCallback(() => {
    setError(null);
    setCamera(null);
    setBlocked(false);
    setStep('home');
  }, [setCamera]);

  // Android's Back, offered as Escape (phoneGestures.ts).
  useEffect(() => {
    if (step === 'home') return;
    const back = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      leaveStep();
    };
    document.addEventListener('keydown', back);
    return () => document.removeEventListener('keydown', back);
  }, [step, leaveStep]);

  const onSwitch = (on: boolean) => {
    setBlocked(false);
    setCamera(null);
    void run(async () => {
      if (!on) return setStatus(await phone.stop());
      turningOn.current = true;
      // What is collected is said before the location is asked for (Google Play requires it).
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

  const noAsking = perms?.location === 'denied';
  const locationButton = () =>
    noAsking ? action('Open settings', openSettings, 'primary') : action('Allow location', () => setStep('consent'), 'primary');

  if (!status) return <>{alert}</>;

  if (step === 'consent') {
    return (
      <div data-testid="live-phone-data">
        <h3 style={{ margin: '4px 0 10px' }}>Send your location?</h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 6 }}>
          <p>
            Satori will collect this phone&apos;s location, also when the app is closed or not in use, with its battery level,
            connection, speed and height.
          </p>
          <p>
            It goes to your neuron. Satori&apos;s server sees each point as it passes through, locks it and sends it on. Only
            the newest one is kept on the way, locked, and we never open it.
          </p>
          <p>To stop, turn the switch off here, or tap Turn off on the notification.</p>
          {!status.paired && <p className="text-dim">Next you scan your neuron&apos;s code. {WHERE}</p>}
        </div>
        {action('Yes, send my location', () => void run(allow), 'primary')}
        {action('No', leaveStep)}
        {alert}
      </div>
    );
  }

  if (step === 'code') {
    return (
      <div data-testid="live-phone-data">
        <h3 style={{ margin: '4px 0 10px' }}>Scan your neuron&apos;s code</h3>
        <p>{WHERE}</p>
        {alert}
        {camera ? (
          <CameraRefused
            refused={camera}
            askLabel="Scan the code"
            onAsk={() => void run(pair)}
            variant="primary"
            disabled={busy}
          />
        ) : (
          action('Scan the code', () => void run(pair), 'primary')
        )}
        {action('Not now', leaveStep)}
      </div>
    );
  }

  if (step === 'where' && scanned) {
    return (
      <div data-testid="live-phone-data">
        <h3 style={{ margin: '4px 0 10px' }}>Send your location to this address?</h3>
        <p>The code you scanned sends it to:</p>
        <p data-testid="live-phone-data-host" style={{ fontWeight: 600, margin: '8px 0', wordBreak: 'break-all' }}>
          {scanned.host}
        </p>
        <p style={{ marginBottom: 6 }}>
          A neuron&apos;s code normally shows ingest.satorinet.io. If you see another address and did not set your neuron to
          use it, tap No.
        </p>
        {action('Yes, send it there', () => void run(() => keep(scanned.code)), 'primary')}
        {action('No', leaveStep)}
        {alert}
      </div>
    );
  }

  if (step === 'why') {
    return (
      <div data-testid="live-phone-data">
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
    <div data-testid="live-phone-data">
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

      {status.locationService && !isSetUp(status) && (
        <p className="text-dim">This needs a Satori neuron that you run, and its code. {WHERE}</p>
      )}

      {running && (
        <p data-testid="live-phone-data-sent">
          {status.lastSent === null && status.waiting === 0 && !problem
            ? 'It is on. The first point can take a minute.'
            : `${status.lastSent === null ? 'Nothing sent yet' : `Last sent ${when(status.lastSent)}`}, ${status.waiting} waiting`}
        </p>
      )}

      {blocked && !status.on && (
        <>
          <div className="banner warning" style={{ marginTop: 10 }}>
            Satori needs your precise location, so this is off.{noAsking && ` ${LOCATION_TAPS}`}
          </div>
          {/* The words stand before the prompt here too. */}
          {locationButton()}
        </>
      )}

      {problem && (
        <>
          <div className="banner warning" style={{ marginTop: 10 }} data-testid="live-phone-data-problem">
            {PROBLEMS[problem]}
            {problem === 'no-permission' && `${noAsking ? ` ${LOCATION_TAPS}` : ''} ${RESUMES}`}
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
          {problem === 'no-permission' && locationButton()}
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
            working.{perms.notifications === 'denied' && ` ${NOTIFICATION_TAPS}`}
          </div>
          {perms.notifications === 'denied'
            ? action('Open settings', openSettings)
            : action('Allow notifications', () => void run(async () => setPerms(await phone.request('notifications'))))}
        </>
      )}

      {alert}

      {isSetUp(status) && (
        <div style={{ marginTop: 22 }}>
          {status.host && (
            <p className="text-faint" style={{ fontSize: 11, margin: 0, wordBreak: 'break-all' }}>
              Sends through {status.host}
            </p>
          )}
          {action('Forget this neuron', () => setForgetting(true))}
        </div>
      )}

      {forgetting && (
        <ConfirmModal
          title="Forget this neuron?"
          description={`${STOPS_AND_DELETES}. ${waitingGone(status.waiting)}`}
          confirmLabel="Forget"
          cancelLabel="Cancel"
          danger
          onCancel={() => setForgetting(false)}
          onConfirm={() => {
            setForgetting(false);
            setBlocked(false);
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
