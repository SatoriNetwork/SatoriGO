// THE DEV SERVER'S STAND-IN PHONE, so Settings > Phone data can be walked in a browser:
// `?native=36,24&phone=<state>`, the states in SCENES below. `#phone=<state>` changes the state
// without reloading, which would lose the dev server's wallet. vite.config.ts points
// `#platform-native` here only while it serves, so no build carries this file. Without `?native`
// there is no phone, as in the extension. With it the page is the Android app's. "Open settings" acts as the person allowing everything
// there and coming back. Settings > Notifications likewise: `&alerts=<state>`, the states in ALERTS.
// The phone's own lock answers `&lock=<answer>` (passed when not said, none, cancelled, failed).

import type {
  AlertsStatus,
  NativeAlerts,
  NativeCamera,
  NativeHaptic,
  NativePhoneData,
  NativePhoneLock,
  NativeSatoriKeys,
  NativeSatoriPage,
  NativeScanQr,
  PermissionAnswer,
  PhoneDataPermissions,
  PhoneDataProblem,
  PhoneDataStatus,
  PhoneLockAnswer,
} from './types';

export * from './native.off';

const CODE = 'owntracks:///config?inline=fake-phone';

interface Scene {
  status?: Partial<PhoneDataStatus>;
  /** What is allowed already. */
  perms?: Partial<PhoneDataPermissions>;
  /** What asking answers; 'granted' when not said. */
  answers?: Partial<PhoneDataPermissions>;
  /** What asking for the camera answers, likewise. */
  cameraAnswer?: PermissionAnswer;
  /** What the camera gives, one a scan, the last one again after that. */
  scans?: (string | null)[];
}

const ALL: PhoneDataPermissions = { location: 'granted', notifications: 'granted', background: 'granted' };
const minutesAgo = (n: number) => Date.now() - n * 60_000;
const running = (more: Partial<PhoneDataStatus> = {}): Scene => ({
  status: { paired: true, host: 'ingest.satorinet.io', on: true, lastSent: minutesAgo(3), ...more },
  perms: ALL,
});
const stuck = (problem: PhoneDataProblem) => running({ problem, waiting: 2 });
const SCENES: Record<string, () => Scene> = {
  // Not paired: flip the switch.
  new: () => ({}),
  'wrong-code': () => ({ scans: ['not the code', CODE] }),
  cancel: () => ({ scans: [null, CODE] }),
  'camera-off': () => ({ cameraAnswer: 'denied' }),
  'camera-refused': () => ({ cameraAnswer: 'prompt-with-rationale' }),
  'no-location': () => ({ answers: { location: 'denied' } }),
  'location-refused': () => ({ answers: { location: 'prompt-with-rationale' } }),
  'no-notifications': () => ({ answers: { notifications: 'denied' } }),
  'while-in-use': () => ({ answers: { background: 'denied' } }),
  // Paired.
  off: () => running({ on: false }),
  first: () => running({ lastSent: null }),
  on: () => running(),
  yesterday: () => running({ lastSent: minutesAgo(26 * 60), waiting: 3 }),
  'scan-again': () => stuck('scan-again'),
  'no-permission': () => ({ ...stuck('no-permission'), perms: { ...ALL, location: 'prompt' } }),
  'notifications-off': () => ({ ...running(), perms: { ...ALL, notifications: 'prompt-with-rationale' } }),
  'location-off': () => stuck('location-off'),
  'not-started': () => stuck('not-started'),
  'no-network': () => stuck('no-network'),
  'server-busy': () => stuck('server-busy'),
  'server-refused': () => stuck('server-refused'),
  'no-service': () => ({ status: { locationService: false } }),
};

function fakePhone(scene: Scene): { phone: NativePhoneData; scan: NativeScanQr; camera: NativeCamera } {
  const status: PhoneDataStatus = {
    paired: false,
    host: null,
    on: false,
    lastSent: null,
    waiting: 0,
    problem: null,
    locationService: true,
    ...scene.status,
  };
  const perms: PhoneDataPermissions = {
    location: 'prompt',
    notifications: 'prompt',
    background: 'prompt',
    ...scene.perms,
  };
  let cameraAllowed = scene.perms === ALL;
  let cameraAnswer = scene.cameraAnswer ?? 'granted';
  let scans = scene.scans ?? [CODE];
  const now = async () => ({ ...status });
  const hostOf = async (code: string) => {
    if (code !== CODE) throw new Error('This is not the code your neuron shows');
    return 'ingest.satorinet.io';
  };
  const phone: NativePhoneData = {
    hostOf,
    pair: async (code) => {
      Object.assign(status, { paired: true, host: await hostOf(code), problem: null });
      return now();
    },
    start: async () => {
      status.on = true;
      if (status.problem === 'no-permission' || status.problem === 'not-started') status.problem = null;
      return now();
    },
    stop: async () => {
      status.on = false;
      return now();
    },
    forget: async () => {
      Object.assign(status, { paired: false, host: null, on: false, lastSent: null, waiting: 0, problem: null });
      return now();
    },
    status: now,
    permissions: async () => ({ ...perms }),
    request: async (permission) => {
      perms[permission] = scene.answers?.[permission] ?? 'granted';
      return { ...perms };
    },
    openSettings: async () => {
      Object.assign(perms, ALL);
      cameraAllowed = true;
      cameraAnswer = 'granted';
      scans = [CODE];
      if (status.problem === 'no-permission' || status.problem === 'not-started') status.problem = null;
      setTimeout(() => window.dispatchEvent(new Event('satori-resume')), 1500);
    },
  };
  const scan: NativeScanQr = async () => {
    cameraAllowed ||= cameraAnswer === 'granted';
    if (!cameraAllowed) {
      throw Object.assign(new Error('Camera access is off.'), { camera: cameraAnswer === 'denied' ? 'settings' : 'ask' });
    }
    return scans.length > 1 ? scans.shift()! : scans[0]!;
  };
  return { phone, scan, camera: { allowed: async () => cameraAllowed, openSettings: phone.openSettings } };
}

/** The alerts' switch: what the shell says, and whether the phone refuses notifications when asked. */
const ALERTS: Record<string, () => { status?: Partial<AlertsStatus>; refuses?: boolean }> = {
  // Off: flip the switch.
  new: () => ({}),
  refused: () => ({ refuses: true }),
  first: () => ({ status: { on: true, allowed: true } }),
  on: () => ({ status: { on: true, allowed: true, lastRun: minutesAgo(4), answered: true } }),
  'no-answer': () => ({ status: { on: true, allowed: true, lastRun: minutesAgo(4) } }),
  // On, and not one account the phone can look at.
  nothing: () => ({ status: { on: true, allowed: true, watched: 0 } }),
  // Notifications turned off for the app in the phone's settings.
  'turned-off': () => ({ status: { on: true, lastRun: minutesAgo(40), answered: true } }),
};

function fakeAlerts(scene: { status?: Partial<AlertsStatus>; refuses?: boolean }): NativeAlerts {
  const status: AlertsStatus = { on: false, allowed: false, lastRun: null, answered: false, watched: null, ...scene.status };
  const now = async () => ({ ...status });
  return {
    set: async (on) => {
      Object.assign(status, { on, lastRun: null, answered: false, watched: null });
      return now();
    },
    status: now,
    ask: async () => {
      status.allowed = !scene.refuses;
    },
    openSettings: async () => {
      status.allowed = true;
      setTimeout(() => window.dispatchEvent(new Event('satori-resume')), 1500);
    },
    watch: async () => undefined,
    watching: async () => null,
    shown: async () => undefined,
    opened: async () => null,
    onTap: () => () => undefined,
  };
}

const query = () => new URLSearchParams(location.search);
const said = (name: string) => new URLSearchParams(location.hash.slice(1)).get(name) ?? query().get(name) ?? 'new';
const make = () => fakePhone((SCENES[said('phone')] ?? SCENES.new!)());
const makeAlerts = () => fakeAlerts((ALERTS[said('alerts')] ?? ALERTS.new!)());

let fake = typeof location === 'undefined' || query().get('native') === null ? null : make();

/** The stand-in is an Android phone, so what the Android app alone has is there to be walked. */
export const isAndroid = fake !== null;

export const nativePhoneData: NativePhoneData | null = fake && { ...fake.phone };
export const nativeAlerts: NativeAlerts | null = fake && makeAlerts();
export const nativeScanQr: NativeScanQr = async (instructions) => (fake ? fake.scan(instructions) : null);
export const nativeCamera: NativeCamera = {
  allowed: async () => (fake ? fake.camera.allowed() : false),
  openSettings: async () => fake?.camera.openSettings(),
};
export const nativeHaptic: NativeHaptic = () => undefined;
const LOCK: PhoneLockAnswer[] = ['none', 'cancelled', 'failed'];
export const nativePhoneLock: NativePhoneLock | null = fake && (async () => LOCK.find((answer) => answer === said('lock')) ?? 'passed');

// The stand-in phone's Satori section is the site's page (below): it keeps no keys of React Native's section.
export const nativeSatoriKeys: NativeSatoriKeys | null = null;

// The Satori page's stand-in, for a test that drives it (scripts/satori-page-smoke.mjs): while the wallet
// listens, `window.satoriPageSays(text, origin)` is the page speaking, and what the wallet answers goes
// to `window.satoriPageHears(text)`, which the test puts there.
type SatoriPageWindow = Window & {
  satoriPageSays?: (text: string, origin: string) => void;
  satoriPageHears?: (text: string) => void;
};
export const nativeSatoriPage: NativeSatoriPage | null = fake && {
  onMessage(listener) {
    const w = window as SatoriPageWindow;
    w.satoriPageSays = listener;
    return () => {
      if (w.satoriPageSays === listener) delete w.satoriPageSays;
    };
  },
  send: (text) => (window as SatoriPageWindow).satoriPageHears?.(text),
  // No web view here to put anywhere: the page is the test's own.
  show: () => undefined,
  hide: () => undefined,
  cover: async () => undefined,
  onLoad: () => () => undefined,
  onWallet: () => () => undefined,
  reload: () => undefined,
};

if (fake) {
  window.addEventListener('hashchange', () => {
    fake = make();
    Object.assign(nativePhoneData!, fake.phone);
    Object.assign(nativeAlerts!, makeAlerts());
    window.dispatchEvent(new Event('satori-resume'));
  });
}
