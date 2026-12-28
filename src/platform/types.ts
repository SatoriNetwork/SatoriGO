// Shapes shared by the native app's platform layer (`#platform-native`) and the
// code that uses it. This file imports nothing, so anything may import it
// without pulling a native module into an extension build.

/** A flat string store: what the secure store and the plain preferences both are, seen
 *  from the web view. Values are opaque strings (the storage adapter JSON
 *  encodes them); a missing key reads as null.
 *
 *  A read that FAILS must reject. It must never answer null: for the vault
 *  keys "could not read" and "nothing stored" lead to opposite screens, and
 *  mistaking the first for the second would offer onboarding over a wallet
 *  that is still there. */
export interface StringStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

/** A GET answered by the phone's own HTTP stack, outside the web view, so the
 *  host's CORS headers do not matter. `data` is the parsed JSON body, or the
 *  raw text when the body is not JSON. Rejects only when no answer came. */
export type NativeGetJson = (url: string, timeoutMs: number) => Promise<{ status: number; data: unknown }>;

/** The biometry a device has and has enrolled. The first three are the iPhone's; Android says which
 *  sensor the phone has when it has just one kind, and "biometrics" when it has more. */
export type BiometryKind = 'faceID' | 'touchID' | 'opticID' | 'fingerprint' | 'face' | 'biometrics';

/** Saved passwords readable only after Face ID or Touch ID (SecureVaultPlugin.swift), or a fingerprint
 *  or face on Android (SecureVaultPlugin.kt). */
export interface BiometricStore {
  /** null when there is no enrolled biometry (or no passcode). */
  kind(): Promise<BiometryKind | null>;
  save(key: string, value: string): Promise<void>;
  /** Whether an item exists. Never shows a prompt. */
  has(key: string): Promise<boolean>;
  /** Shows the system prompt. `gone` means there is no readable item any more. */
  read(key: string, reason: string): Promise<{ value: string } | { value: null; outcome: 'cancelled' | 'failed' | 'gone' }>;
  /** Deletes the saved password of every wallet (a `wallet:` slot) but those in `kept`. The app's stays. */
  keepWallets(kept: string[]): Promise<void>;
  removeAll(): Promise<void>;
}

/** What the phone's own lock said (SecureVaultPlugin.kt, `phoneLock`): 'none' on a phone that has no lock at all. */
export type PhoneLockAnswer = 'passed' | 'none' | 'cancelled' | 'failed';

/** Asks the phone's own lock: a fingerprint or face, or its PIN, pattern or password. The prompt is titled `reason`. */
export type NativePhoneLock = (reason: string) => Promise<PhoneLockAnswer>;

/** What saving a file came to: false when the user closed the share sheet or save dialog instead.
 *  Else it was saved (the iPhone: or sent), and `name` is what to call the file by: null where
 *  Android saved it and did not say under what name. */
export type SavedFile = false | { name: string | null };

/** Puts a text file where the user chooses: the iPhone's share sheet (FileSharePlugin.swift),
 *  Android's save dialog (FileSavePlugin.kt). Rejects when it could not be written. */
export type NativeShareFile = (fileName: string, text: string) => Promise<SavedFile>;

/** The phone's clipboard (ClipboardPlugin.swift, WalletClipboardPlugin.kt). A copy with
 *  `clearAfterSeconds` above 0 is cleared then: by iOS itself, staying on this device, or by
 *  the Android app's timer, which clears a clipboard it cannot read (another app in front) whatever
 *  is on it, and takes nothing back if the app was killed before the time (ClipboardTimer.kt). */
export interface NativeClipboard {
  copy(text: string, clearAfterSeconds: number): Promise<void>;
  clear(): Promise<void>;
}

/** The camera QR scanner; `instructions` is what it says over the picture. Answers the code's text, or null when the user closed
 *  the scanner; rejects when it cannot scan.
 *
 *  Android asks for the camera first, and a rejection for it says in `camera` what is left to do: `ask`, Android still
 *  shows its prompt; `settings`, only its Settings allow it now. `readBehind`: the screen holds nothing of the wallet,
 *  so the prompt is shown over it uncovered, its words read behind. */
export type NativeScanQr = (instructions?: string, options?: { readBehind?: boolean }) => Promise<string | null>;
export type CameraRefusal = 'ask' | 'settings';

/** The camera after a refusal: whether it is allowed now (nothing is asked), and the app's page in Android's Settings. */
export interface NativeCamera {
  allowed(): Promise<boolean>;
  openSettings(): Promise<void>;
}

/** Magic's keys on this phone, read at each open until the move is over
 *  (platforms/android/.../MagicKeysPlugin.kt): the Android app is an update of Magic, so Magic's files
 *  and lock key are in its own storage. `values` are Magic's secure-storage
 *  entries by Magic's key names; `unreadable` names the keys that were there and could not be opened.
 *  `copied: false`: the app's own copy of Magic's channels and multisigs is not all made yet (tried again
 *  at the next read), so the move is not over.
 *  `none`: no Magic data; `done`: already moved; `lost`: its lock key is not on this phone; `failed`: could not
 *  be read right now (ask again). Nothing here ever changes Magic's files. */
export type MagicKeysAnswer =
  | { status: 'none' | 'done' | 'lost' | 'failed' }
  | { status: 'found'; values: Record<string, string>; unreadable: string[]; copied?: boolean };

/** What [NativeMagicKeys.kept] answers, from Magic's files and from whether its lock key is on this phone, with nothing
 *  opened. `none`: no keys of Magic's; `kept`: keys, and the lock key is there; `lost`: keys, and no lock key;
 *  `failed`: could not be told. */
export interface MagicKeptAnswer {
  status: 'none' | 'kept' | 'lost' | 'failed';
}

export interface NativeMagicKeys {
  /** `again`: the person asked for them once more, so they are read though the move is over. */
  read(again?: boolean): Promise<MagicKeysAnswer>;
  /** Are there keys of Magic's here at all? For a screen that only has to know: no value comes with the answer. */
  kept(): Promise<MagicKeptAnswer>;
  /** The moving is over: do not offer it again. */
  finish(): Promise<void>;
}

/** What Magic kept of channels, multisigs and their waiting transactions, from the sealed copies
 *  (platforms/android/.../MagicRecordsPlugin.kt): `values` is the JSON Magic wrote, by Magic's name for each list
 *  (`channels:<chain>`); `unreadable` names the lists it cannot give: a copy that would not open, or a list
 *  there is no copy of yet. A kind alone (`channels`) is that list of every chain. */
export interface MagicCopies {
  values: Record<string, string>;
  unreadable: string[];
}

export interface NativeMagicRecords {
  read(): Promise<MagicCopies>;
}

/** Why the location is not reaching the neuron (platforms/android/.../phonedata/PhoneData.kt). */
export type PhoneDataProblem =
  /** The code kept here is no longer taken: scan the neuron's code again. */
  | 'scan-again'
  | 'no-location-service'
  /** Precise location is not allowed. */
  | 'no-permission'
  /** The phone's location is off. */
  | 'location-off'
  /** Android would not run the sending in the background. */
  | 'not-started'
  /** The last point got no answer, one that asks to try later, or a refusal (403). It is kept. */
  | 'no-network'
  | 'server-busy'
  | 'server-refused';

export interface PhoneDataStatus {
  paired: boolean;
  /** Where the points go. */
  host: string | null;
  /** The switch. */
  on: boolean;
  /** When a point was last taken by the server, in unix milliseconds. */
  lastSent: number | null;
  /** Points on the phone still to send. */
  waiting: number;
  problem: PhoneDataProblem | null;
  /** Whether this phone has Google's location service, without which nothing is sent. */
  locationService: boolean;
}

export type PermissionAnswer = 'granted' | 'denied' | 'prompt' | 'prompt-with-rationale';

/** What sending the location needs, asked for in this order; `background` is "all the time".
 *  `denied` of the first two: Android will not ask again. */
export interface PhoneDataPermissions {
  location: PermissionAnswer;
  notifications: PermissionAnswer;
  background: PermissionAnswer;
}

/** The person's location, sent to their own neuron (platforms/android/.../phonedata): the Android app only. */
export interface NativePhoneData {
  /** Where the text of a neuron's QR code would send to, the host whole, to ask the person before `pair`.
   *  Keeps nothing; rejects for any other text. */
  hostOf(code: string): Promise<string>;
  /** Takes the text of the neuron's QR code; rejects for any other text. */
  pair(code: string): Promise<PhoneDataStatus>;
  /** Turns the switch on. */
  start(): Promise<PhoneDataStatus>;
  /** Turns it off and keeps the pairing. */
  stop(): Promise<PhoneDataStatus>;
  /** Deletes the code and the points waiting. */
  forget(): Promise<PhoneDataStatus>;
  status(): Promise<PhoneDataStatus>;
  permissions(): Promise<PhoneDataPermissions>;
  request(permission: keyof PhoneDataPermissions): Promise<PhoneDataPermissions>;
  /** The app's page in the phone's Settings, for a permission the phone no longer asks about. */
  openSettings(): Promise<void>;
}

/** Turns the window secure, or back: while secure no screenshot or screen recording takes it (Android's
 *  FLAG_SECURE). Resolves once the shell has set it. */
export type NativeSecureWindow = (on: boolean) => Promise<void>;

/** The theme the page shows, told to the shell, which paints the status and navigation bars by it (Android). `canvas` is global.css's `--bg`. */
export type NativePageTheme = (theme: { dark: boolean; canvas: string }) => void;

/** A short tap of the phone's haptic engine. */
export type NativeHaptic = (kind: 'tap' | 'success' | 'error') => void;

/** The launch animation of the app (LaunchView.swift): `ready` says the first
 *  screen is drawn, so it may leave; `settled` resolves once it is gone. */
export interface NativeLaunch {
  ready(): void;
  settled(): Promise<void>;
}

/** What the Android shell says of its alerts (platforms/android/.../alerts/Alerts.kt). */
export interface AlertsStatus {
  on: boolean;
  /** False where the phone would show no notice. */
  allowed: boolean;
  /** Unix milliseconds: when a run last ended. */
  lastRun: number | null;
  /** Whether a server answered in that run. */
  answered: boolean;
  /** How many accounts it keeps to look at. Null until the open app has told it what to watch. */
  watched: number | null;
}

/** A tool of the wallet's that a tap on a notice opens, by its id in screens/live/chainTools.ts. */
export type AlertPlace = 'channels' | 'groups';

export interface NativeAlerts {
  /** The switch. On runs a first look at once, off forgets all that was kept. */
  set(on: boolean): Promise<AlertsStatus>;
  status(): Promise<AlertsStatus>;
  /** Asks Android to allow notifications, where it still asks. `status` says what came of it. */
  ask(): Promise<void>;
  /** The app's page in the phone's Settings, for notifications Android no longer asks about. */
  openSettings(): Promise<void>;
  /** What the check is to look at, as JSON, and its accounts' keys. */
  watch(json: string, keys: string[]): Promise<void>;
  /** The watch as the shell last kept it, or null. */
  watching(): Promise<string | null>;
  /** What the open app has shown the person of one account, as JSON. */
  shown(key: string, json: string): Promise<void>;
  /** The wallet of a notice just tapped, and where in it the tap goes (not said: its first page), told once. */
  opened(): Promise<{ walletId: string; to?: AlertPlace } | null>;
  /** Calls as a notice is tapped with the app already in front (under the shade), where no return to the
   *  front follows: `opened` has the tap. Returns the way to stop. */
  onTap(listener: () => void): () => void;
}

/** An account's Satori keys as the phone keeps them (SatoriKeysStore.kt): its alias and Nostr secret (64 hex each),
 *  and the link the wallet signed for the alias at `created` (unix seconds). */
export interface SatoriKeysEntry {
  address: string;
  name: string;
  alias: string;
  nostr: string;
  link: { message: string; signature: string };
  created: number;
}

/** The Satori keys on the phone (SatoriKeysPlugin.kt), for the Android app's React Native section, which only
 *  reads them: the wallet writes them. */
export interface NativeSatoriKeys {
  /** Whether this build's Satori section is React Native's (the shell's switch). */
  on(): Promise<boolean>;
  /** The addresses Satori is on for, in lower case. */
  list(): Promise<string[]>;
  /** The account's entry, in place of any it had. A refusal's message says why, for the person. */
  put(entry: SatoriKeysEntry): Promise<void>;
  /** The name of the account's entry, where it has one: nothing else of it changes. */
  rename(address: string, name: string): Promise<void>;
  /** Off for the account: its entry goes. */
  remove(address: string): Promise<void>;
  /** Every entry goes: the app's reset. */
  removeAll(): Promise<void>;
}

/** How the Satori page stands: on its way, on the screen, not to be had (no network, the site down),
 *  stopped with the process that drew it, to be loaded again only when asked, or closed for a day's run made
 *  out of sight, to be made anew at the next `show`. */
export type SatoriPageLoad = 'loading' | 'shown' | 'failed' | 'stopped' | 'closed';

/** The Satori page, which the Android app shows in a web view of its own with the wallet connected to it
 *  (services/satoriPage): what its relay says, the way back to it, and where it is. */
export interface NativeSatoriPage {
  /** Each text the page's relay sends, with the web view's own word on the origin it came from, never the
   *  text's. Returns the way to stop. */
  onMessage(listener: (text: string, origin: string) => void): () => void;
  /** An answer or an event, as JSON text, to the page. */
  send(text: string): void;
  /** Put the page on the screen: from `top` CSS px below its upper edge to `bottom` above its lower one, light or
   *  dark as the app is. While it draws a bar of its own it goes on to `edge` above the lower one instead, over the
   *  app's bar: the shell does that itself, at the page's word. The first time loads it. */
  show(place: { top: number; bottom: number; edge: number; dark: boolean }): void;
  /** Off the screen and at rest, with what it had kept. */
  hide(): void;
  /** Out of the way while the wallet asks the person something over the app. With `on`, it settles once the
   *  view is gone, at once where none is on the screen; an asking overtaken first never settles. */
  cover(on: boolean): Promise<void>;
  /** How the page stands, told at each change. Returns the way to stop. */
  onLoad(listener: (load: SatoriPageLoad) => void): () => void;
  /** The Wallet button in the page's bar was pressed. Returns the way to stop. */
  onWallet(listener: () => void): () => void;
  /** Once more, after it could not be had. */
  reload(): void;
}
