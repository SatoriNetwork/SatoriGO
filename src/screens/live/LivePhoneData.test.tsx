/**
 * @vitest-environment jsdom
 *
 * Settings > Phone data, through the rendered screen, with a stand-in for the phone.
 */

import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LivePhoneData } from './LivePhoneData';
import { nativeCamera } from '#platform-native';
import type {
  NativePhoneData,
  PhoneDataPermissions,
  PhoneDataProblem,
  PhoneDataStatus,
} from '../../platform/types';

const CODE = 'owntracks:///config?inline=abc';

vi.mock('#platform-native', () => ({
  nativeHaptic: vi.fn(),
  nativeScanQr: vi.fn(),
  nativeCamera: { allowed: vi.fn(async () => false), openSettings: vi.fn(async () => undefined) },
}));

/** What a scan rejects with where the camera is not allowed (native.ts). */
const noCamera = (left: 'ask' | 'settings') => Object.assign(new Error('Camera access is off for Satori.'), { camera: left });

interface Phone {
  status?: Partial<PhoneDataStatus>;
  perms?: Partial<PhoneDataPermissions>;
  /** What asking for each permission answers. */
  answers?: Partial<PhoneDataPermissions>;
  /** What the camera gives, one a scan. */
  scans?: (string | null | Error)[];
}

function fakePhone({ status = {}, perms = {}, answers = {}, scans = [CODE] }: Phone = {}) {
  const state: PhoneDataStatus = {
    paired: false,
    host: null,
    on: false,
    lastSent: null,
    waiting: 0,
    problem: null,
    locationService: true,
    ...status,
  };
  const granted: PhoneDataPermissions = {
    location: 'prompt',
    notifications: 'prompt',
    background: 'prompt',
    ...perms,
  };
  const asked: (keyof PhoneDataPermissions)[] = [];
  const now = async () => ({ ...state });
  const phone = {
    pair: vi.fn(async (code: string) => {
      if (code !== CODE) throw new Error('This is not the code your neuron shows');
      Object.assign(state, { paired: true, host: 'ingest.satorinet.io', problem: null });
      return now();
    }),
    start: vi.fn(async () => {
      state.on = true;
      return now();
    }),
    stop: vi.fn(async () => {
      state.on = false;
      return now();
    }),
    forget: vi.fn(async () => {
      Object.assign(state, { paired: false, host: null, on: false, lastSent: null, waiting: 0, problem: null });
      return now();
    }),
    status: vi.fn(now),
    permissions: vi.fn(async () => ({ ...granted })),
    request: vi.fn(async (permission: keyof PhoneDataPermissions) => {
      asked.push(permission);
      granted[permission] = answers[permission] ?? 'granted';
      return { ...granted };
    }),
    openSettings: vi.fn(async () => undefined),
  } satisfies NativePhoneData;
  let i = 0;
  const scan = vi.fn(async (_instructions?: string, _options?: { readBehind?: boolean }) => {
    const next = scans[Math.min(i++, scans.length - 1)];
    if (next instanceof Error) throw next;
    return next;
  });
  return { phone, scan, state, granted, asked };
}

const ALL = { location: 'granted', notifications: 'granted', background: 'granted' } as const;
const PAIRED = { paired: true, host: 'ingest.satorinet.io' };
const RUNNING = { ...PAIRED, on: true };

async function show(options: Phone = {}) {
  const fake = fakePhone(options);
  render(
    <StrictMode>
      <LivePhoneData phone={fake.phone} scan={fake.scan} />
    </StrictMode>,
  );
  await screen.findByTestId('live-phone-data');
  return fake;
}

const tap = async (name: RegExp | string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
};
const flip = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('switch', { name: 'Send my location to my neuron' }));
  });
};
/** The app coming back on screen. */
const comeBack = async () => {
  await act(async () => {
    window.dispatchEvent(new Event('satori-resume'));
  });
};
const text = () => screen.getByTestId('live-phone-data').textContent ?? '';
const isOn = () => screen.getByRole('switch').getAttribute('aria-checked') === 'true';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('turning it on', () => {
  it('says what is collected before anything is asked, with a yes and a no', async () => {
    const fake = await show();
    await flip();
    expect(text()).toMatch(/location/i);
    expect(text()).toMatch(/when the app is closed or not in use/);
    expect(text()).toMatch(/battery level, connection, speed and height/);
    expect(text()).toMatch(/server sees each point as it passes/);
    expect(text()).toMatch(/turn the switch off/i);
    expect(text()).toMatch(/Pub\/Sub.*Show my code/);
    expect(fake.asked).toEqual([]);
    expect(fake.scan).not.toHaveBeenCalled();

    await tap('No');
    expect(isOn()).toBe(false);
    expect(fake.asked).toEqual([]);
  });

  it('asks right after its words, then scans, says why before "all the time", and turns on', async () => {
    const fake = await show();
    await flip();
    await tap('Yes, send my location');
    // Google Play: nothing of ours stands between the words and the location prompt.
    const [location, notifications] = fake.phone.request.mock.invocationCallOrder;
    expect(notifications).toBeLessThan(fake.scan.mock.invocationCallOrder[0]!);
    expect(location).toBeLessThan(notifications!);
    expect(fake.phone.pair).toHaveBeenCalledWith(CODE);
    expect(fake.asked).toEqual(['location', 'notifications']);
    // Our words are read behind the camera's prompt: nothing of the wallet is on this screen.
    expect(fake.scan).toHaveBeenCalledWith('Point the camera at the code on your neuron', { readBehind: true });
    expect(text()).toMatch(/Allow all the time/);
    expect(fake.phone.start).not.toHaveBeenCalled();

    await tap('Continue');
    expect(fake.asked).toEqual(['location', 'notifications', 'background']);
    expect(fake.phone.start).toHaveBeenCalled();
    expect(isOn()).toBe(true);
    expect(text()).toContain('It is on. The first point can take a minute.');
    expect(text()).not.toContain('waiting');
  });

  it('is one tap when paired with location: no camera, and nothing refused before is asked again', async () => {
    const fake = await show({
      status: PAIRED,
      perms: { location: 'granted', notifications: 'prompt-with-rationale', background: 'denied' },
    });
    await flip();
    expect(fake.asked).toEqual([]);
    expect(fake.scan).not.toHaveBeenCalled();
    expect(isOn()).toBe(true);
  });

  it('takes a cancelled scan as no error, and shows where the code is', async () => {
    const fake = await show({ scans: [null, CODE] });
    await flip();
    await tap('Yes, send my location');
    expect(text()).toContain('On your neuron, open Pub/Sub and tap Show my code.');
    expect(screen.queryByRole('alert')).toBeNull();
    await tap('Scan the code');
    expect(text()).toMatch(/Allow all the time/);
    expect(fake.asked).toEqual(['location', 'notifications']);
  });

  it('says a wrong code is wrong and lets them scan again', async () => {
    const fake = await show({ scans: ['bitcoin:abc', CODE] });
    await flip();
    await tap('Yes, send my location');
    expect(screen.getByRole('alert')).toHaveTextContent('This is not the code your neuron shows');
    await tap('Scan the code');
    expect(fake.phone.pair).toHaveBeenLastCalledWith(CODE);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not repeat the scanner\'s words about addresses when it fails otherwise', async () => {
    await show({ scans: [new Error('The scanner could not read a code. Try again, or paste the address.')] });
    await flip();
    await tap('Yes, send my location');
    expect(screen.getByRole('alert')).toHaveTextContent('The camera could not read a code. Try again.');
  });
});

describe('refusals', () => {
  it('stays off without precise location, stops before the camera, and finishes once it is allowed in settings', async () => {
    const fake = await show({ answers: { location: 'denied' } });
    await flip();
    await tap('Yes, send my location');
    expect(isOn()).toBe(false);
    expect(fake.phone.start).not.toHaveBeenCalled();
    expect(fake.scan).not.toHaveBeenCalled();
    expect(fake.asked).toEqual(['location']);
    expect(text()).toContain('Satori needs your precise location');
    // Android will not ask again: the taps in settings are named, and no button asks.
    expect(text()).toContain('In settings, tap Permissions, then Location');
    expect(screen.queryByRole('button', { name: 'Allow location' })).toBeNull();
    await tap('Open settings');
    expect(fake.phone.openSettings).toHaveBeenCalled();

    Object.assign(fake.granted, { location: 'granted' });
    await comeBack();
    await waitFor(() => expect(text()).toMatch(/Allow all the time/));
    expect(fake.scan).toHaveBeenCalled();
    expect(fake.asked).toEqual(['location', 'notifications']);
  });

  it.each([
    ['"No"', () => tap('No')],
    ["Android's Back", () => act(async () => void fireEvent.keyDown(document.body, { key: 'Escape' }))],
  ])('%s to its words ends a turning on stopped at the location: allowed later, nothing starts', async (_name, no) => {
    const fake = await show({
      status: PAIRED,
      perms: { notifications: 'granted', background: 'granted' },
      answers: { location: 'prompt-with-rationale' },
    });
    await flip();
    await tap('Yes, send my location');
    await tap('Allow location');
    await no();

    Object.assign(fake.granted, { location: 'granted' });
    await comeBack();
    expect(fake.phone.start).not.toHaveBeenCalled();
    expect(isOn()).toBe(false);
  });

  // What the phone answers for one "Don't allow" (a prompt only closed answers `prompt`): Android
  // asks again after either, so nobody is sent to its Settings.
  it('asks again, after its words, where Android still would', async () => {
    const fake = await show({ status: PAIRED, answers: { location: 'prompt-with-rationale' } });
    await flip();
    await tap('Yes, send my location');
    expect(text()).toContain('Satori needs your precise location, so this is off.');
    expect(text()).not.toMatch(/settings/i);
    expect(screen.queryByRole('button', { name: 'Open settings' })).toBeNull();
    await tap('Allow location');
    expect(fake.asked).toEqual(['location']);
    await tap('Yes, send my location');
    expect(fake.asked).toEqual(['location', 'location']);
    expect(fake.phone.openSettings).not.toHaveBeenCalled();
  });

  it('says the camera is needed behind its words, and asks again where Android would', async () => {
    const fake = await show({ scans: [noCamera('ask'), CODE] });
    await flip();
    await tap('Yes, send my location');
    expect(text()).toContain('Satori needs your camera to scan the code.');
    expect(text()).not.toMatch(/settings/i);
    expect(screen.queryByRole('alert')).toBeNull();
    await tap('Scan the code');
    expect(fake.phone.pair).toHaveBeenCalledWith(CODE);
    expect(text()).not.toContain('needs your camera');
  });

  it('offers settings for a camera Android will not ask about, and scans by itself on the way back', async () => {
    const fake = await show({ scans: [noCamera('settings'), CODE] });
    await flip();
    await tap('Yes, send my location');
    expect(text()).toContain('In settings, tap Permissions, then Camera');
    expect(screen.queryByRole('button', { name: 'Scan the code' })).toBeNull();
    await tap('Open settings');
    expect(nativeCamera.openSettings).toHaveBeenCalled();

    await comeBack(); // without allowing: nothing changes
    expect(fake.scan).toHaveBeenCalledTimes(1);
    vi.mocked(nativeCamera.allowed).mockResolvedValueOnce(true);
    await comeBack();
    await waitFor(() => expect(text()).toMatch(/Allow all the time/));
    expect(fake.scan).toHaveBeenCalledTimes(2);
  });

  it('forgets the camera once they say not now', async () => {
    const fake = await show({ scans: [noCamera('settings'), CODE] });
    await flip();
    await tap('Yes, send my location');
    await tap('Not now');
    vi.mocked(nativeCamera.allowed).mockResolvedValueOnce(true);
    await comeBack();
    expect(fake.scan).toHaveBeenCalledTimes(1);
  });

  it('turns on without notifications and says what is missed', async () => {
    const fake = await show({ status: PAIRED, answers: { notifications: 'denied' } });
    await flip();
    await tap('Yes, send my location');
    await tap('Continue');
    expect(isOn()).toBe(true);
    expect(text()).toContain('Notifications are off');
    // Android will not ask again: the taps in settings are named, and no button asks.
    expect(text()).toContain('In settings, tap Notifications');
    expect(screen.queryByRole('button', { name: 'Allow notifications' })).toBeNull();
    await tap('Open settings');
    expect(fake.phone.openSettings).toHaveBeenCalled();

    await comeBack(); // without allowing: the notice stays
    expect(text()).toContain('Notifications are off');
    Object.assign(fake.granted, { notifications: 'granted' });
    await comeBack();
    expect(text()).not.toContain('Notifications are off');
  });

  it.each(['prompt', 'prompt-with-rationale'] as const)(
    'asks for notifications from their notice where Android still would (%s)',
    async (notifications) => {
      const fake = await show({ status: RUNNING, perms: { ...ALL, notifications } });
      expect(text()).toContain('Notifications are off');
      expect(text()).not.toMatch(/settings/i);
      expect(screen.queryByRole('button', { name: 'Open settings' })).toBeNull();
      await tap('Allow notifications');
      expect(fake.asked).toEqual(['notifications']);
      expect(text()).not.toContain('Notifications are off');
      expect(fake.phone.openSettings).not.toHaveBeenCalled();
    },
  );

  it('offers settings for notifications once the answer is that Android will not ask again', async () => {
    const fake = await show({
      status: RUNNING,
      perms: { ...ALL, notifications: 'prompt-with-rationale' },
      answers: { notifications: 'denied' },
    });
    await tap('Allow notifications');
    expect(text()).toContain('Notifications are off');
    expect(screen.queryByRole('button', { name: 'Allow notifications' })).toBeNull();
    await tap('Open settings');
    expect(fake.phone.openSettings).toHaveBeenCalled();
  });

  it('turns on with "while using the app" and says when it stops', async () => {
    const fake = await show({ status: PAIRED, answers: { background: 'denied' } });
    await flip();
    await tap('Yes, send my location');
    await tap('Continue');
    expect(isOn()).toBe(true);
    expect(text()).toMatch(/keeps sending after you leave the app/);
    expect(text()).toMatch(/phone restarts/);
    await tap('Allow all the time');
    expect(fake.phone.openSettings).toHaveBeenCalled();
  });

  it('turns on from "Not now" without asking for "all the time"', async () => {
    const fake = await show({ status: PAIRED });
    await flip();
    await tap('Yes, send my location');
    await tap('Not now');
    expect(fake.asked).toEqual(['location', 'notifications']);
    expect(isOn()).toBe(true);
    // Asking later says why first, as the first time did.
    await tap('Allow all the time');
    expect(text()).toMatch(/your location keeps going to your neuron with the app closed/);
    expect(fake.asked).toEqual(['location', 'notifications']);
    await tap('Continue');
    expect(fake.asked).toEqual(['location', 'notifications', 'background']);
  });
});

describe('while on', () => {
  const at = (days: number) => {
    const d = new Date();
    d.setDate(d.getDate() - days);
    d.setHours(12, 3, 0, 0);
    return d.getTime();
  };

  it('counts instead when something is wrong before the first point', async () => {
    await show({ status: { ...RUNNING, problem: 'no-network' }, perms: ALL });
    expect(text()).toContain('Nothing sent yet, 0 waiting');
    expect(text()).not.toContain('can take a minute');
  });

  it('says when the last point went and how many wait', async () => {
    await show({ status: { ...RUNNING, lastSent: at(0) }, perms: ALL });
    expect(text()).toMatch(/Last sent 12:03( PM)?, 0 waiting/);
    expect(text()).toContain('ingest.satorinet.io');
  });

  it('says the day too when it was not today', async () => {
    await show({ status: { ...RUNNING, lastSent: at(2), waiting: 3 }, perms: ALL });
    const day = new Date(at(2)).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    expect(text()).toContain(`Last sent ${day}, `);
    expect(text()).toContain('3 waiting');
  });

  it('stays fresh while open and when the app comes back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fake = await show({ status: RUNNING, perms: ALL });
    fake.state.waiting = 7;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(text()).toContain('7 waiting');
    fake.state.waiting = 8;
    await comeBack();
    expect(text()).toContain('8 waiting');
  });

  const lines: [PhoneDataProblem, string][] = [
    ['scan-again', 'no longer works'],
    ['no-permission', 'not allowed your precise location'],
    ['location-off', "No new points are taken: the phone's location is turned off"],
    ['not-started', 'Android stopped Satori'],
    ['no-network', 'No answer'],
    ['server-busy', 'could not take the last point'],
    ['server-refused', 'may also have reached its limit of 32 phones and other sources'],
  ];
  it.each(lines)('says what to do for %s', async (problem, words) => {
    await show({ status: { ...RUNNING, problem }, perms: ALL });
    expect(screen.getByTestId('live-phone-data-problem').textContent).toContain(words);
  });

  it('scans again from the refused code, without asking for anything', async () => {
    const fake = await show({ status: { ...RUNNING, problem: 'scan-again' }, perms: ALL });
    await tap('Scan again');
    expect(fake.phone.pair).toHaveBeenCalledWith(CODE);
    expect(screen.queryByTestId('live-phone-data-problem')).toBeNull();
    expect(fake.asked).toEqual([]);
  });

  it('pairs only, when scanning again with the switch off', async () => {
    const fake = await show({ status: PAIRED, perms: ALL });
    // Turned on and off again in this visit: a new code must not turn it back on.
    await flip();
    await flip();
    fake.state.problem = 'scan-again';
    await comeBack();
    await tap('Scan again');
    expect(fake.phone.pair).toHaveBeenCalled();
    expect(fake.phone.start).toHaveBeenCalledTimes(1);
    expect(isOn()).toBe(false);
  });

  it('says what is collected again before asking for location from its problem line', async () => {
    const fake = await show({
      status: { ...RUNNING, problem: 'no-permission' },
      perms: { ...ALL, location: 'prompt' },
    });
    expect(screen.getByTestId('live-phone-data-problem').textContent).toContain('sending starts again when you open Satori');
    await tap('Allow location');
    expect(fake.asked).toEqual([]);
    await tap('Yes, send my location');
    expect(fake.asked).toEqual(['location']);
    // Allowed now: the sending is started again.
    expect(fake.phone.start).toHaveBeenCalled();
  });

  it('opens settings from its problem line only where Android will not ask', async () => {
    const fake = await show({ status: { ...RUNNING, problem: 'no-permission' }, perms: { ...ALL, location: 'denied' } });
    expect(screen.getByTestId('live-phone-data-problem').textContent).toContain('In settings, tap Permissions, then Location');
    expect(screen.queryByRole('button', { name: 'Allow location' })).toBeNull();
    expect(screen.getByTestId('live-phone-data-problem').textContent).toContain('sending starts again when you open Satori');
    await tap('Open settings');
    expect(fake.phone.openSettings).toHaveBeenCalled();
  });

  it('tries again when Android would not run it', async () => {
    const fake = await show({ status: { ...RUNNING, problem: 'not-started' }, perms: ALL });
    await tap('Try again');
    expect(fake.phone.start).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Open settings' })).toBeInTheDocument();
  });
});

describe('off and forget', () => {
  it('keeps the pairing when turned off', async () => {
    const fake = await show({ status: RUNNING, perms: ALL });
    await flip();
    expect(fake.phone.stop).toHaveBeenCalled();
    expect(fake.phone.forget).not.toHaveBeenCalled();
    expect(isOn()).toBe(false);
    expect(screen.getByRole('button', { name: 'Forget this neuron' })).toBeInTheDocument();
  });

  it('asks before forgetting, and says the waiting points go too', async () => {
    const fake = await show({ status: { ...RUNNING, waiting: 4 }, perms: ALL });
    await tap('Forget this neuron');
    expect(screen.getByRole('dialog').textContent).toContain('4 points still waiting are deleted with it');
    await tap('Cancel');
    expect(fake.phone.forget).not.toHaveBeenCalled();
    await tap('Forget this neuron');
    await tap('Forget');
    expect(fake.phone.forget).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Forget this neuron' })).toBeNull();
  });

  it('offers no switch without Google\'s location service', async () => {
    await show({ status: { locationService: false } });
    expect(screen.queryByRole('switch')).toBeNull();
    expect(text()).toContain("Google's location service");
  });

  it('says so when the phone cannot be read, and reads again', async () => {
    const fake = fakePhone();
    fake.phone.status.mockRejectedValue(new Error('gone'));
    render(<LivePhoneData phone={fake.phone} scan={fake.scan} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not read');
    fake.phone.status.mockImplementation(async () => ({ ...fake.state }));
    await comeBack();
    expect(screen.getByRole('switch')).toBeInTheDocument();
  });
});

describe("Android's Back", () => {
  // phoneGestures.ts offers it as Escape first; taken, the screen's own Back control is not pressed.
  const back = async () => {
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => {
      document.body.dispatchEvent(escape);
    });
    return escape.defaultPrevented;
  };

  it('goes from our words to the switch, not out of Phone data', async () => {
    const fake = await show();
    await flip();
    expect(await back()).toBe(true);
    expect(screen.getByRole('switch')).toBeInTheDocument();
    expect(fake.asked).toEqual([]);
    // With nothing of ours open it is left to the screen's Back control.
    expect(await back()).toBe(false);
  });

  it('leaves "all the time" for the switch without turning it on', async () => {
    const fake = await show({ status: PAIRED });
    await flip();
    await tap('Yes, send my location');
    expect(await back()).toBe(true);
    expect(fake.phone.start).not.toHaveBeenCalled();
    expect(isOn()).toBe(false);
  });
});

// The address comes from the code that was scanned. Cut off at the screen's edge, a long one
// that only begins like Satori's own would read as it.
describe('the address it sends through', () => {
  it('wraps whole, however long', async () => {
    const host = `ingest.satorinet.io.${'a'.repeat(60)}.example`;
    await show({ status: { paired: true, host } });
    expect(screen.getByText(`Sends through ${host}`).style.wordBreak).toBe('break-all');
  });
});
